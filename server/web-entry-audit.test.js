import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from './index.js';
import { loadConfig } from './config.js';
import { currentGenerationBudget, spendGenerationBudget } from './generation-budget.js';
import { prepareTurnCommit, requestCandidateImages } from '../src/turn-commit.js';
import { prepareSceneImageUpgrade } from '../src/image-upgrade.js';
import { SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

// These are actual loopback HTTP entry/commit contracts with isolated test
// services, not model, literary, image feasibility, or production acceptance.
// No provider is called, no player save is read, and no production port is used.
const logger = { log() {}, warn() {}, error() {} };
const runtimeConfig = loadConfig({ LLM_PROVIDER: 'spark-ultra',
  SPARK_API_PASSWORD: 'isolated-test-not-a-provider-credential',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
  SPARK_MODEL: '4.0Ultra', PORT: '3001', STORY_RATE_LIMIT_MAX: '100',
  STORY_RATE_LIMIT_WINDOW_MS: '60000', STORY_RATE_LIMIT_MAX_KEYS: '20',
  SSE_HEARTBEAT_MS: '1000' });

async function withServer(services, run) {
  const app = createApp({ runtimeConfig, logger, services });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally {
    server.closeIdleConnections?.();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const candidate = () => ({ runId: 'isolated-web-audit', turnCount: 1, levelTurn: 1,
  player: { hp: 98 }, currentLevel: { slug: 'level-37' },
  currentScene: { narrative: '白砖走道前，水面映着白色立柱。', situation: '当前停在走道上。',
    statusText: '已完成观察。', changed: ['确认了水面的倒影。'], sceneImages: [] } });

const opening = (scene = {}) => ({ ...candidate(), turnCount: 0, levelTurn: 0,
  currentScene: { ...candidate().currentScene, ...scene } });

async function receiveOpening(base, operationId) {
  const response = await fetch(`${base}/api/session/start`, {
    headers: { 'X-Generation-Operation': operationId },
  });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.currentScene.generationOperationId, operationId);
  assert.equal(state.currentScene.imageGenerationOperationId, operationId);
  return state;
}

const certificates = (scene, qualityVersion = SCENE_IMAGE_QUALITY_VERSION) => [0, 1, 2].map((index) => ({
  id: `isolated:${index}`, promptSlot:index, assetHash:String(index+1).repeat(64), url: `/isolated/${index}.png`, qualityVerified: true,
  qualityVersion, visualReviewStatus: 'joint-reviewed', semanticReviewRequired: false,
  semanticContractDigest: 'isolated-server-certified-set', finalTextDigest: 'isolated-final-text-digest',
  finalTextFingerprint: sceneTextFingerprint(scene),
}));

test('真实HTTP入口不会由浏览器的实验writer或自编路线参数改变服务器选项', async () => {
  const seen = [];
  await withServer({
    startRunStreaming: async (emit, options) => {
      seen.push(options); emit('complete', { currentLevel: { slug: 'level-37' }, currentScene: {} });
    },
    continueStoryStreaming: async (_state, emit, options) => {
      seen.push(options); emit('complete', { scene: {}, turnId: 'isolated-turn' });
    },
  }, async (base) => {
    await (await fetch(`${base}/api/session/start/stream`,
      { headers: { 'X-Generation-Operation': 'isolated-baseline-start' } })).text();
    await (await fetch(`${base}/api/session/start/stream?writingTaskMode=workshop&sourceRoute=client-fabrication`,
      { headers: { 'X-Generation-Operation': 'isolated-untrusted-start' } })).text();
    await (await fetch(`${base}/api/story/continue/stream`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': 'isolated-baseline-action' },
      body: JSON.stringify({ ...candidate(), action: '原地观察水面' }) })).text();
    await (await fetch(`${base}/api/story/continue/stream`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': 'isolated-untrusted-action' },
      body: JSON.stringify({ ...candidate(), action: '原地观察水面', writingTaskMode: 'workshop',
        sourceRoute: { routeId: 'client-fabrication' } }) })).text();
    assert.equal(seen.length, 4);
    for (const options of seen) {
      assert.ok(options.signal instanceof AbortSignal);
      assert.notEqual(options.sourceRoute?.routeId, 'client-fabrication');
    }
    // Test trust boundaries, not freeze today's standard writer forever:
    // promoting a validated SERVER strategy must remain possible.
    assert.equal(seen[0].writingTaskMode, seen[1].writingTaskMode);
    assert.equal(seen[2].writingTaskMode, seen[3].writingTaskMode);
  });
});

test('真实HTTP开局重放与补图同账，继续行动不能借用开局编号改写，明确新行动单独记账', async () => {
  const seen = [];
  let generated = 0;
  await withServer({
    startRunStreaming: async (emit) => {
      seen.push(currentGenerationBudget());
      for (let i = 0; i < 4; i++) { spendGenerationBudget('textCalls'); generated++; }
      emit('complete', { currentLevel: { slug: 'level-37' }, currentScene: {} });
    },
    continueStoryStreaming: async (state, emit) => {
      seen.push(currentGenerationBudget());
      spendGenerationBudget('textCalls'); generated++;
      emit('complete', { scene: state.currentScene });
    },
    buildSceneImages: async (_level, options) => {
      seen.push(currentGenerationBudget());
      spendGenerationBudget('imageHttp');
      return certificates(options);
    },
  }, async (base) => {
    const operationId = 'isolated-whole-turn';
    const first = await fetch(`${base}/api/session/start/stream`,
      { headers: { 'X-Generation-Operation': operationId } });
    assert.match(await first.text(), /event: complete/u);
    const replay = await fetch(`${base}/api/session/start/stream`,
      { headers: { 'X-Generation-Operation': operationId } });
    assert.match(await replay.text(), /event: complete/u);
    const action = await fetch(`${base}/api/story/continue/stream`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operationId },
      body: JSON.stringify({ ...candidate(), action: '原地观察水面' }) });
    assert.match(await action.text(), /story_operation_input_conflict/u);
    assert.equal(generated, 4, '重连不重复创作，跨操作冒用编号在调用服务前拒绝');
    assert.equal(seen.length, 1);
    await requestCandidateImages(candidate(), { operationId,
      fetchImpl: (url, options) => fetch(`${base}${url}`, options) });
    assert.equal(generated, 4);
    assert.equal(seen[0], seen[1]);
    assert.deepEqual(seen[0].used, { textCalls: 4, textHttp: 0, imageHttp: 1, visionHttp: 0 });
    const followup = () => fetch(`${base}/api/story/continue/stream`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': 'isolated-explicit-followup' },
      body: JSON.stringify({ ...candidate(), action: '原地观察水面' }) });
    assert.match(await (await followup()).text(), /event: complete/u);
    assert.match(await (await followup()).text(), /event: complete/u);
    assert.equal(generated, 5); assert.equal(seen.length, 3);
    assert.notEqual(seen[0], seen[2]);
    assert.deepEqual(seen[2].used, { textCalls: 1, textHttp: 0, imageHttp: 0, visionHttp: 0 });
    assert.deepEqual(seen[0].used, { textCalls: 4, textHttp: 0, imageHttp: 1, visionHttp: 0 });
  });
});

test('真实HTTP回包的OCR前旧证书不能通过普通图文提交，候选进度不被覆盖', async () => {
  const operationId = 'isolated-stale-certificate';
  await withServer({ startRun: async () => opening(), buildSceneImages: async (_level, options) =>
    certificates(options, 'pixel-person-joint-original-v15') }, async (base) => {
    const next = await receiveOpening(base, operationId); const before = structuredClone(next);
    const images = await requestCandidateImages(next, { operationId,
      fetchImpl: (url, options) => fetch(`${base}${url}`, options) });
    assert.throws(() => prepareSceneImageUpgrade(next, images), { code: 'IMAGE_UPGRADE_CERTIFICATE_REJECTED' });
    await assert.rejects(prepareTurnCommit(next, { operationId,
      fetchImages: (value, options) => requestCandidateImages(value, { ...options,
        fetchImpl: (url, request) => fetch(`${base}${url}`, request) }),
    }), /三张合格结果/u);
    assert.deepEqual(next, before);
  });
});

test('有原请求记录的旧场景不需要预先带当前imageContractVersion，新回包仍须通过OCR版本和正文绑定', async () => {
  const operationId = 'isolated-image-upgrade';
  await withServer({ startRun: async () => opening({ imageContractVersion: 18 }),
    buildSceneImages: async (_level, options) => certificates(options) }, async (base) => {
    const next = await receiveOpening(base, operationId); const before = structuredClone(next);
    const result = await prepareTurnCommit(next, { operationId,
      fetchImages: (value, options) => requestCandidateImages(value, { ...options,
        fetchImpl: (url, request) => fetch(`${base}${url}`, request) }),
    });
    assert.equal(result.currentScene.sceneImages.length, 3);
    assert.ok(result.currentScene.sceneImages.every((image) => image.qualityVersion === SCENE_IMAGE_QUALITY_VERSION));
    assert.equal(result.currentScene.generationOperationId, operationId);
    assert.deepEqual(next, before);
    const introUpdated = { ...next, currentScene: { ...next.currentScene,
      levelIntro: ['只更新来源介绍，不改变正文内容。'], levelIntroVersion: 14 } };
    const upgraded = prepareSceneImageUpgrade(introUpdated, result.currentScene.sceneImages);
    assert.equal(upgraded.currentScene.sceneImages.length, 3);
    assert.deepEqual(upgraded.player, before.player);
  });
});

test('真实HTTP回包即使版本新且三张齐全，changed改变后旧正文证书仍不可展示', async () => {
  const operationId = 'isolated-stale-final-text';
  const staleScene = opening().currentScene;
  await withServer({ startRun: async () => opening({ changed: ['水面已经不再映出立柱。'] }),
    buildSceneImages: async () => certificates(staleScene) }, async (base) => {
    const next = await receiveOpening(base, operationId); const before = structuredClone(next);
    const images = await requestCandidateImages(next, { operationId,
      fetchImpl: (url, options) => fetch(`${base}${url}`, options) });
    assert.throws(() => prepareSceneImageUpgrade(next, images), { code: 'IMAGE_UPGRADE_CERTIFICATE_REJECTED' });
    await assert.rejects(prepareTurnCommit(next, { operationId,
      fetchImages: (value, options) => requestCandidateImages(value, { ...options,
        fetchImpl: (url, request) => fetch(`${base}${url}`, request) }),
    }), /三张合格结果/u);
    assert.deepEqual(next, before);
  });
});

test('真实HTTP同一正文补图不能通过换人工UUID或HTTP header续杯累计预算', async () => {
  const originalOperationId = 'isolated-image-budget-origin';
  let requested = 0;
  await withServer({ startRun: async () => opening(), buildSceneImages: async (_level, options) => {
    for (let i = 0; i < 12; i++) { spendGenerationBudget('imageHttp'); requested++; }
    return certificates(options);
  } }, async (base) => {
    const next = await receiveOpening(base, originalOperationId);
    const fetchImpl = (url, options) => fetch(`${base}${url}`, options);
    await requestCandidateImages(next, { operationId: originalOperationId, fetchImpl });
    next.currentScene.imageGenerationOperationId = 'isolated-old-client-manual-renewal';
    await assert.rejects(requestCandidateImages(next, {
      operationId: 'isolated-old-client-header-renewal', fetchImpl,
    }), { code: 'generation_original_unavailable', retryable: false });
    await assert.rejects(requestCandidateImages(next, {
      operationId: originalOperationId, fetchImpl,
    }), (error) => error.code === 'generation_budget_exhausted' && error.retryable === false);
    assert.equal(requested, 12);
  });
});

test('真实HTTP缺失原账时补图返回409，不创建新操作也不调用图片服务', async () => {
  const operationId = 'isolated-unknown-image-origin';
  const next = opening({ generationOperationId: operationId, imageGenerationOperationId: operationId });
  let imageCalls = 0;
  await withServer({ buildSceneImages: async (_level, options) => {
    imageCalls++;
    return certificates(options);
  } }, async (base) => {
    await assert.rejects(requestCandidateImages(next, { operationId, fetchImpl: async (url, options) => {
      const response = await fetch(`${base}${url}`, options);
      assert.equal(response.status, 409);
      return response;
    } }), { code: 'generation_original_unavailable', retryable: false });
    const status = await fetch(`${base}/api/generation/status`, { headers: { 'X-Generation-Operation': operationId } });
    assert.deepEqual(await status.json(), { known: false });
    assert.equal(imageCalls, 0);
  });
});

test('真实HTTP明确只读找回即使原额度尚在也不进入生成；只读没有绑定时不创建原账', async () => {
  const operationId = 'isolated-explicit-read-only';
  const next = candidate(); next.currentScene.generationOperationId = operationId;
  let work = 0; let reads = 0; let found = false;
  await withServer({
    startRunStreaming: async emit => { work++; spendGenerationBudget('textCalls'); emit('complete', next); },
    buildSceneImages: async () => assert.fail('an explicit read-only request must never generate'),
    replayRetainedSceneImages: async (_level, options) => {
      reads++;
      assert.equal(options.operationId, operationId);
      assert.equal(options.readOnlyResult, true);
      assert.ok(currentGenerationBudget().remainingMs('total') > 0);
      assert.deepEqual(currentGenerationBudget().used, { textCalls: 1, textHttp: 0, imageHttp: 0, visionHttp: 0 });
      return found ? certificates(options) : null;
    },
  }, async base => {
    const headers = { 'Content-Type': 'application/json', 'X-Generation-Operation': operationId,
      'X-Read-Only-Generation-Result': '1' };
    const write = () => fetch(`${base}/api/session/start/stream`, { headers: { 'X-Generation-Operation': operationId } });
    const read = (value = next, extra = {}) => fetch(`${base}/api/images/regenerate-scene`, {
      method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(value),
    });
    const missing = await read();
    assert.equal(missing.status, 409); assert.equal((await missing.json()).error, 'generation_original_unavailable');
    assert.equal((await (await fetch(`${base}/api/generation/status`, { headers })).json()).known, false);
    const wrongRoute = await fetch(`${base}/api/session/start/stream`, { headers });
    assert.equal(wrongRoute.status, 400); assert.equal((await wrongRoute.json()).error, 'generation_read_only_unsupported');
    assert.equal(work, 0); assert.equal(reads, 0);
    assert.match(await (await write()).text(), /event: complete/u);
    const wrongOwner = await read(next, { 'X-Generation-Operation': 'different-operation' });
    assert.equal(wrongOwner.status, 409); assert.equal((await wrongOwner.json()).error, 'generation_original_unavailable');
    const unavailable = await read();
    assert.equal(unavailable.status, 409);
    assert.equal((await unavailable.json()).error, 'image_retained_result_unavailable');
    found = true;
    const retained = await read();
    assert.equal(retained.status, 200); assert.equal((await retained.json()).sceneImages.length, 3);
    assert.equal(work, 1); assert.equal(reads, 2);
  });
});
