import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { ConfigError, loadConfig } from './config.js';
import { classifyError, createApp, createRateLimiter } from './index.js';
import { requestGeneratedImageUrl } from './cogview.js';

test('uncertain retained image presence is not called an upstream failure or renewed generation', () => {
  const result = classifyError(Object.assign(new Error('private pixel observation'), { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING' }));
  assert.equal(result.error, 'image_review_presence_pending'); assert.equal(result.retryable, false);
  assert.match(result.detail, /疑似物件/u); assert.match(result.detail, /不会重复生图或重置原预算/u);
  assert.doesNotMatch(result.detail, /上游|private pixel|本回合没有/u);
});
import { spendGenerationBudget } from './generation-budget.js';

const silentLogger = {
  error() {},
  log() {},
  warn() {},
};

test('真实本机 HTTP：模拟供应商400/1301得到422和被挡镜头，恢复只读只找原件、不发第二次生图',async()=>{
  let posts=0,replays=0;
  const app=createApp({serveWeb:false,runtimeConfig:makeConfig(),logger:silentLogger,services:{
    buildSceneImages:()=>requestGeneratedImageUrl({prompt:'private prompt',slot:1},{apiKey:'private-key',
      cooldown:{ready:async()=>{},defer:()=>assert.fail('no cooldown')},fetchRequest:async()=>{
        posts++;return new Response(JSON.stringify({error:{code:'1301',message:'private response'}}),{status:400});}}),
    replayRetainedSceneImages:async()=>{replays++;return [];},
  }});
  const op='isolated-refusal-http',body=JSON.stringify({currentLevel:{slug:'level-test'},
    currentScene:{narrative:'原候选',generationOperationId:op}});
  await withServer(app,async base=>{
    const headers={'Content-Type':'application/json','X-Generation-Operation':op};
    const url=base+'/api/images/regenerate-scene';
    const first=await fetch(url,{method:'POST',headers,body});assert.equal(first.status,422);
    const out=await first.json();assert.equal(out.error,'image_generation_content_blocked');assert.equal(out.imageSlot,1);
    assert.equal(out.reason,'content_policy_blocked');assert.equal(out.providerStatus,400);assert.equal(out.providerCode,'1301');
    assert.equal(out.retryable,false);assert.equal(out.retryAfterMs,undefined);
    assert.match(out.detail,/内容审核.*第2张配图/u);assert.doesNotMatch(JSON.stringify(out),/private|暂时繁忙|质量未通过|认证/u);
    const next=await fetch(url,{method:'POST',headers:{...headers,'X-Read-Only-Generation-Result':'1'},body});
    assert.equal(next.status,409);assert.equal((await next.json()).error,'image_retained_result_unavailable');
  });
  assert.deepEqual([posts,replays],[1,1]);
});

test('生成图GET只读取本地原件，不以显示请求补下载或重生', async () => {
  const id = 'a'.repeat(40); const bytes = Buffer.from('offline-route-pixel-fixture');
  let reads = 0;
  const app = createApp({ runtimeConfig: makeConfig(), logger: silentLogger, services: {
    readGeneratedImageAsset: async (requested, options) => {
      reads++; assert.equal(requested, id); assert.deepEqual(options, { localOnly: true });
      return { buffer: bytes, contentType: 'image/png' };
    },
  } });
  await withServer(app, async base => {
    const response = await fetch(`${base}/api/images/generated/${id}`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  });
  assert.equal(reads, 1);
});

test('图片服务HTTP200的过载不是坏图，公开分类保留安全原因与预算内可重试性', () => {
  for (const code of ['IMAGE_REVIEW_UNAVAILABLE', 'IMAGE_GENERATION_UNAVAILABLE']) {
    const result = classifyError({ code, status: 200, providerCode: '1305',
      reason: 'provider_overloaded', retryable: true, retryAfterMs: 10000 });
    assert.equal(result.retryable, true);
    assert.equal(result.providerStatus, 200);
    assert.equal(result.providerCode, '1305');
    assert.equal(result.reason, 'provider_overloaded');
    assert.equal(result.retryAfterMs, 10000);
    assert.doesNotMatch(result.detail, /质量未通过/u);
    const auth = classifyError({ code, status: 200, providerCode: '1000', reason: 'authorization_failed', retryable: false });
    assert.equal(auth.retryable, false);
    const quota = classifyError({ code, status: 429, reason: 'quota_limit', retryable: true });
    assert.equal(quota.retryable, false);
  }
});

test('dossier HTTP reading is isolated from story generation and validates identities', async () => {
  const id = 'a'.repeat(64); let modelCalls = 0;
  const app = createApp({ runtimeConfig: makeConfig(), logger: silentLogger, services: {
    listSourceDossiers: async (options) => ({ total: 1, entries: [{ id, pageTitle: 'Level 37' }], options }),
    getSourceDossier: async (key) => key === id ? { id, sourceId: 'fandom-zh', validatedForGame: false } : null,
    startRun: async () => { modelCalls++; throw new Error('must_not_generate'); },
  } });
  await withServer(app, async (base) => {
    const list = await (await fetch(`${base}/api/library/dossiers?q=泳池`)).json();
    assert.equal(list.total, 1);
    assert.equal(list.options.q, '泳池');
    const detail = await (await fetch(`${base}/api/library/dossiers/${id}`)).json();
    assert.equal(detail.dossier.validatedForGame, false);
    assert.equal((await fetch(`${base}/api/library/dossiers?source=wikidot-cn`)).status, 400);
    assert.equal((await fetch(`${base}/api/library/dossiers/not-a-key`)).status, 400);
    assert.equal((await fetch(`${base}/api/library/dossiers/${'b'.repeat(64)}`)).status, 404);
    assert.equal(modelCalls, 0);
  });
});

test('真实HTTP路由：同一操作重开SSE不重置创作预算，补图也有累计上限', async () => {
  let creative = 0;
  let imageCalls = 0;
  const app = createApp({ runtimeConfig: makeConfig(), logger: silentLogger, services: {
    startRunStreaming: async (emit) => {
      for (let i = 0; i < 4; i += 1) { spendGenerationBudget('textCalls'); creative += 1; }
      emit('complete', { currentLevel: { slug: 'level-9000' }, currentScene: { narrative: '场景' } });
    },
    buildSceneImages: async () => {
      for (let i = 0; i < 12; i += 1) { spendGenerationBudget('imageHttp'); imageCalls += 1; }
      return [];
    },
  } });
  await withServer(app, async (base) => {
    const headers = { 'X-Generation-Operation': 'shared-route-operation' };
    const first = await fetch(`${base}/api/session/start/stream`, { headers });
    assert.match(await first.text(), /event: complete/u);
    const retry = await fetch(`${base}/api/session/start/stream`, { headers });
    assert.match(await retry.text(), /event: complete/u);
    assert.equal(creative, 4);
    const imageRequest = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentLevel: { slug: 'level-test' }, currentScene: { narrative: '场景', generationOperationId: 'shared-route-operation' } }) };
    assert.equal((await fetch(`${base}/api/images/regenerate-scene`, imageRequest)).status, 200);
    const exhausted = await fetch(`${base}/api/images/regenerate-scene`, imageRequest);
    const payload = await exhausted.json();
    assert.equal(payload.error, 'generation_budget_exhausted');
    assert.equal(payload.retryable, false);
    assert.equal(imageCalls, 12);
  });
});

function makeConfig(overrides = {}) {
  return loadConfig({
    LLM_PROVIDER: 'spark-ultra',
    SPARK_API_PASSWORD: 'test-secret',
    SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
    SPARK_MODEL: '4.0Ultra',
    PORT: '3001',
    STORY_RATE_LIMIT_MAX: '10',
    STORY_RATE_LIMIT_WINDOW_MS: '60000',
    STORY_RATE_LIMIT_MAX_KEYS: '20',
    SSE_HEARTBEAT_MS: '1000',
    ...overrides,
  });
}

async function withServer(app, run) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeIdleConnections?.();
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('普通开局与继续路由在客户端取消后中止上游，不能留下幽灵生成', async () => {
  for (const continuation of [false, true]) {
    let started;
    let aborted;
    let upstreamSignal;
    const began = new Promise((resolve) => { started = resolve; });
    const stopped = new Promise((resolve) => { aborted = resolve; });
    const generate = async (options) => {
      upstreamSignal = options.signal;
      started();
      return new Promise((resolve, reject) => {
        upstreamSignal.addEventListener('abort', () => {
          aborted(); reject(upstreamSignal.reason);
        }, { once: true });
      });
    };
    const app = createApp({ runtimeConfig: makeConfig(), logger: silentLogger, services: {
      startRun: generate,
      continueStory: async (_state, options) => generate(options),
    } });
    await withServer(app, async (base) => {
      const controller = new AbortController();
      const response = fetch(`${base}/api/${continuation ? 'story/continue' : 'session/start'}`, {
        signal: controller.signal,
        ...(continuation ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId: 'isolated-cancel', currentLevel: { slug: 'level-test' }, currentScene: {}, action: '观察' }) } : {}),
      }).catch((error) => error);
      await began;
      assert.equal(upstreamSignal.aborted, false);
      controller.abort();
      let timeout;
      try {
        await Promise.race([stopped, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('abort_not_forwarded')), 1500);
        })]);
      } finally { clearTimeout(timeout); }
      assert.equal(upstreamSignal.aborted, true);
      assert.equal(upstreamSignal.reason.message, 'client_disconnected');
      await response;
    });
  }
});

test('普通开局路由到时中止上游而不只结束HTTP等待', async () => {
  let upstreamSignal;
  const app = createApp({ runtimeConfig: makeConfig({ STORY_ROUTE_TIMEOUT_MS: '1000' }), logger: silentLogger, services: {
    startRun: async ({ signal }) => {
      upstreamSignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  } });
  await withServer(app, async (base) => {
    const response = await fetch(`${base}/api/session/start`);
    assert.equal(response.status, 504);
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(upstreamSignal.reason.code, 'UPSTREAM_TIMEOUT');
    assert.equal((await response.json()).error, 'upstream_timeout');
  });
});

test('loadConfig validates provider, port, URLs, and timeout ranges', () => {
  const valid = makeConfig();
  assert.equal(valid.llmProvider, 'spark-ultra');
  assert.equal(valid.llmModel, '4.0Ultra');
  assert.equal(valid.port, 3001);
  assert.equal(valid.ready, true);

  assert.throws(
    () => makeConfig({ LLM_PROVIDER: 'unknown' }),
    (error) => error instanceof ConfigError && /LLM_PROVIDER/.test(error.message),
  );
  assert.throws(() => makeConfig({ PORT: '70000' }), ConfigError);
  assert.throws(() => makeConfig({ SPARK_HTTP_URL: 'not-a-url' }), ConfigError);
  assert.throws(() => makeConfig({ SPARK_MODEL: 'spark-x' }), ConfigError);
  assert.throws(() => makeConfig({ SPARK_CHAT_TIMEOUT_MS: '700000' }), ConfigError);
});

test('rate limiter keeps a hard LRU bucket cap', () => {
  let currentTime = 1000;
  const limiter = createRateLimiter({
    max: 1,
    windowMs: 60000,
    maxKeys: 2,
    now: () => currentTime,
  });

  function invoke(ip) {
    let nextCalled = false;
    const response = {
      setHeader() {},
      status() {
        return this;
      },
      json() {},
    };
    limiter({ ip }, response, () => {
      nextCalled = true;
    });
    return nextCalled;
  }

  assert.equal(invoke('a'), true);
  assert.equal(invoke('b'), true);
  currentTime += 1;
  assert.equal(invoke('a'), false);
  assert.equal(invoke('c'), true);
  assert.equal(limiter.getBucketCount(), 2);
  assert.equal(limiter.hasBucket('a'), true);
  assert.equal(limiter.hasBucket('b'), false);
  assert.equal(limiter.hasBucket('c'), true);
});

test('health reports readiness without exposing credentials', async () => {
  const runtimeConfig = makeConfig();
  const app = createApp({ runtimeConfig, logger: silentLogger });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.config.provider, 'spark-ultra');
    assert.equal(body.config.checks.credentials, true);
    assert.equal(JSON.stringify(body).includes('test-secret'), false);
    assert.equal('urls' in body.config, false);
  });
});

test('malformed JSON returns a stable 400 response', async () => {
  const app = createApp({ runtimeConfig: makeConfig(), logger: silentLogger });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/story/continue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":',
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error, 'invalid_json_body');
    assert.equal('stack' in body, false);
  });
});

test('image proxy is rate limited and does not trust X-Forwarded-For by default', async () => {
  const runtimeConfig = makeConfig({
    STORY_RATE_LIMIT_MAX: '1',
    TRUST_PROXY: 'false',
  });
  const app = createApp({ runtimeConfig, logger: silentLogger });

  await withServer(app, async (baseUrl) => {
    const first = await fetch(`${baseUrl}/api/images/proxy?target=invalid`, {
      headers: { 'X-Forwarded-For': '198.51.100.10' },
    });
    const second = await fetch(`${baseUrl}/api/images/proxy?target=invalid`, {
      headers: { 'X-Forwarded-For': '203.0.113.20' },
    });

    assert.equal(first.status, 400);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, 'rate_limited');
  });
});

test('error classification uses stable public statuses', () => {
  const numericProviderCode = classifyError(Object.assign(new Error('provider unavailable'), { code: 1305 }), 'upstream');
  assert.equal(numericProviderCode.status, 502);
  assert.equal(numericProviderCode.error, 'upstream_failed');
  const visualRateLimit = classifyError(Object.assign(new Error('visual provider busy'), { code: 'IMAGE_REVIEW_UNAVAILABLE', status: 429 }), 'upstream');
  assert.equal(visualRateLimit.error, 'image_review_unavailable');
  assert.equal(visualRateLimit.retryable, true);
  const visualQuota = classifyError(Object.assign(new Error('credential or internal response'), { code: 'IMAGE_REVIEW_UNAVAILABLE', status: 429, reason: 'quota_limit', providerCode: '1308' }), 'upstream');
  assert.equal(visualQuota.retryable, false);
  assert.equal(visualQuota.providerStatus, 429);
  assert.equal(visualQuota.providerCode, '1308');
  assert.doesNotMatch(visualQuota.detail, /credential|internal response/u);
  assert.match(visualQuota.detail, /未切换付费服务/u);
  const visualAuth = classifyError(Object.assign(new Error('internal'), { code: 'IMAGE_REVIEW_UNAVAILABLE', status: 401 }), 'upstream');
  assert.equal(visualAuth.retryable, false);
  assert.match(visualAuth.detail, /认证/u);
  const visualConfig = classifyError(Object.assign(new Error('vision key missing'), { code: 'IMAGE_REVIEW_UNAVAILABLE' }), 'upstream');
  assert.equal(visualConfig.retryable, false);
  const detectorError = classifyError(Object.assign(new Error('local path and native error'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' }));
  assert.equal(detectorError.retryable, false);
  assert.equal(detectorError.error, 'image_detector_unavailable');
  assert.doesNotMatch(detectorError.detail, /local path/u);
  const detectorTimeout = classifyError(Object.assign(new Error('PRIVATE'), {
    code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'inference', detectorReason: 'timeout' }));
  assert.equal(detectorTimeout.detectorReason, 'timeout'); assert.match(detectorTimeout.detail, /推理超时/u);
  assert.doesNotMatch(detectorTimeout.detail, /PRIVATE|安装/u);
  const detectorCancelled = classifyError(Object.assign(new Error('PRIVATE'), {
    code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'closed', detectorReason: 'cancelled' }));
  assert.equal(detectorCancelled.retryable, false); assert.match(detectorCancelled.detail, /已取消/u);
  assert.equal(classifyError(new Error('SPARK_API_PASSWORD is missing.')).error, 'model_configuration_error');
  const auth = classifyError(new Error('Spark Ultra returned non-JSON response status=401.'));
  assert.equal(auth.error, 'model_authentication_failed');
  assert.match(auth.detail, /重复生成无法解决/u);
  assert.doesNotMatch(auth.detail, /SPARK_API_PASSWORD|non-JSON/u);
  assert.equal(classifyError(new Error('scene_generation_timeout'), 'upstream').status, 504);
  assert.equal(classifyError(new Error('LLM output insufficient: too short'), 'upstream').status, 422);
  const hardFailure = new Error('质量检查未通过：分数 68/100');
  hardFailure.code = 'SCENE_TEXT_HARD_FAILURE';
  const quality = classifyError(hardFailure, 'upstream');
  assert.equal(quality.status, 422);
  assert.equal(quality.error, 'quality_check_failed');
  assert.equal(JSON.stringify(quality).includes('68/100'), false);
  hardFailure.modelCalls = 3;
  hardFailure.qualityResult = { errors: [{ code: 'unauthorized_relocation' }, { code: 'narrative_too_short' }] };
  const explainedQuality = classifyError(hardFailure, 'upstream');
  assert.match(explainedQuality.detail, /经过3次模型调用（含复核）.*擅自改变玩家位置.*正文不足500字/u);
  assert.doesNotMatch(explainedQuality.detail, /unauthorized_relocation|四次.*或/u);
  const localHold = classifyError(Object.assign(new Error('局部修订未完成'), { code: 'SCENE_TEXT_HARD_FAILURE',
    proseDraftCount: 2, modelCalls: 3, qualityResult: { errors: [{ code: 'narrative_too_short' }] },
    revisions: [{ status: 'edited_draft_failed_local_check',
      attempts: [{ stage: 'edited_draft_local_hold', defects: { unchosen_device_operation: 1, character_memory_scope: 1 } }] }],
  }));
  assert.match(localHold.detail, /修订稿仍未通过本地检查：擅自操作设备；往事过长或与当前场景混淆/u);
  assert.doesNotMatch(localHold.detail, /不足500|最终核对/u);
  hardFailure.qualityResult = { errors: [{ code: 'narrative_under_literary_floor' }] };
  assert.match(classifyError(hardFailure, 'upstream').detail, /正文不足620字展示线/u);
  hardFailure.qualityResult = { errors: [{ code: 'narrative_progress_issue_unresolved' }, { code: 'source_semantic_review_incomplete' }] };
  assert.match(classifyError(hardFailure, 'upstream').detail, /已定位的重复叙述仍未修改.*最终来源复核未完成/u);
  hardFailure.qualityResult = { errors: [{ code: 'narrative_progress_review_incomplete' }] };
  assert.match(classifyError(hardFailure, 'upstream').detail, /叙事重复与衔接诊断未完成/u);
  hardFailure.modelCalls = 8; hardFailure.proseDraftCount = 4;
  assert.match(classifyError(hardFailure, 'upstream').detail, /经过4稿、8次模型调用（含复核）/u);
  assert.doesNotMatch(classifyError(hardFailure, 'upstream').detail, /8次生成/u);
  const rateLimit = classifyError(new Error('您的账户已达到速率限制'), 'upstream');
  assert.equal(rateLimit.status, 429);
  assert.equal(rateLimit.error, 'upstream_rate_limited');
  const localBug = classifyError(new ReferenceError('normalizeMeters is not defined'), 'upstream');
  assert.equal(localBug.status, 500);
  assert.equal(localBug.error, 'server_error');
  const upstream = classifyError(new Error('provider exploded'), 'upstream');
  assert.equal(upstream.status, 502);
  assert.equal(JSON.stringify(upstream).includes('provider exploded'), false);
});

test('原图缓存异常与审图阶段缺额分别说明原因，不报成上游故障或邀请无效重试', () => {
  const held = classifyError(Object.assign(new Error('PRIVATE internal detail'), {
    code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 5, remainingRequests: 4, reviewStage: 'PRIVATE',
  }));
  assert.equal(held.status, 422); assert.equal(held.error, 'image_review_stage_budget');
  assert.equal(held.retryable, false); assert.equal(held.requiredRequests, 5); assert.equal(held.remainingRequests, 4);
  assert.match(held.detail, /必要检查.*保留正文、原图和进度/u);
  assert.doesNotMatch(JSON.stringify(held), /PRIVATE|上游服务/u);
  for (const reason of ['original_unverified', 'original_changed', 'original_missing', 'metadata_unreadable', 'PRIVATE']) {
    const unavailable = classifyError(Object.assign(new Error('PRIVATE path'), {
      code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason,
    }));
    assert.equal(unavailable.status, 503); assert.equal(unavailable.error, 'image_generation_cache_unavailable');
    assert.equal(unavailable.retryable, false);
    assert.match(unavailable.detail, /原图缓存.*不会覆盖原件/u);
    assert.doesNotMatch(JSON.stringify(unavailable), /PRIVATE|上游服务|图片服务未返回/u);
  }
  const malformed = classifyError({ code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 'PRIVATE', remainingRequests: -1 });
  assert.equal(malformed.requiredRequests, undefined); assert.equal(malformed.remainingRequests, undefined);
});

test('来源范围和未结束复核有明确不可重试原因，不回传内部材料或当成普通上游不可用', () => {
  for (const [code, publicCode, expression] of [
    ['IMAGE_SOURCE_SCOPE_INVALID', 'image_source_scope_invalid', /来源与当前层级或位置.*不会退回整层资料/u],
    ['IMAGE_CURRENT_SCENE_EVIDENCE_MISSING', 'image_current_scene_evidence_missing', /当前正文和位置.*不会借用其他区域或回忆/u],
    ['IMAGE_REVIEW_INCOMPLETE', 'image_review_incomplete', /未正常结束.*不会把未完成/u],
    ['IMAGE_REVIEW_MODEL_FORBIDDEN', 'image_review_model_not_allowed', /免费允许范围.*不会切换付费服务/u],
    ['IMAGE_REVIEW_HOLD_TERMINATION_PENDING', 'image_review_termination_pending', /缺少完整结束凭据.*补造通过证据/u],
  ]) {
    const classified = classifyError(Object.assign(new Error('PRIVATE source and pixels'), {
      code, termination: { finishReason: 'length', privateField: 'PRIVATE' }, sourceScope: 'PRIVATE',
    }));
    assert.equal(classified.error, publicCode); assert.equal(classified.retryable, false);
    assert.match(classified.detail, expression); assert.doesNotMatch(JSON.stringify(classified), /PRIVATE|上游服务/u);
    if (code === 'IMAGE_REVIEW_INCOMPLETE') assert.equal(classified.finishReason, 'length');
  }
});
