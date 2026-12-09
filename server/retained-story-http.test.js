import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from './index.js';
import { loadConfig } from './config.js';
import { createGenerationLedger } from './generation-ledger.js';
import { createStoryCompletionStore } from './retained-story-completions.js';
import { spendGenerationBudget, currentGenerationBudget, WEB_ADAPTIVE_REVIEW_LIMITS, WEB_BEST_DRAFT_LIMITS } from './generation-budget.js';
import { transitionFixtureState, withPendingTransition } from '../test/fixtures/transition-service.js';

// HTTP orchestration only. Injected services are not models and these short
// synthetic payloads are not approved prose or approved image certificates.
const logger = { log() {}, warn() {}, error() {} };
const configuration = () => loadConfig({ LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'isolated-test-secret',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra',
  PORT: '3001', STORY_RATE_LIMIT_MAX: '100', STORY_RATE_LIMIT_WINDOW_MS: '60000', STORY_RATE_LIMIT_MAX_KEYS: '20', SSE_HEARTBEAT_MS: '1000' });
const deferred = () => { let resolve; const promise = new Promise(ok => { resolve = ok; }); return { promise, resolve }; };
const charge = () => { for (let call = 0; call < 3; call++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); } };
const scene = () => ({ narrative: '已经完成的隔离协议结果，不能当作质量验收。', sceneImages: [], effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } });
const generated = (kind, state) => kind === 'continue' ? { scene: scene(), nextLevel: null }
  : { ...(state || transitionFixtureState()), currentLevel: { slug: kind === 'transition' ? 'level-9001' : 'level-9000' },
    currentScene: scene(), levelTurn: 0, pendingTransition: null };
function injectedServices(counts) {
  const ordinary = kind => async (stateOrOptions, options) => {
    if (kind === 'start') stateOrOptions.onLevelSelected(generated(kind).currentLevel);
    counts[kind]++; charge(); return generated(kind, kind === 'start' ? undefined : stateOrOptions);
  };
  const streaming = kind => async (...args) => {
    const state = kind === 'start' ? undefined : args[0];
    const emit = args[kind === 'start' ? 0 : 1];
    if (kind === 'start') args[1].onLevelSelected(generated(kind).currentLevel);
    counts[kind]++; charge();
    emit('meta', { turnId: 'isolated-turn', ...(kind === 'start' ? generated(kind) : {}) });
    emit('narrative', { narrative: '不应泄漏的早期候选' }); emit('images', { sceneImages: ['not-final'] });
    emit('complete', { turnId: 'isolated-turn', ...generated(kind, state) });
  };
  return { startRun: ordinary('start'), startRunStreaming: streaming('start'),
    continueStory: ordinary('continue'), continueStoryStreaming: streaming('continue'),
    enterPendingTransition: ordinary('transition'), enterPendingTransitionStreaming: streaming('transition') };
}
const stateFor = kind => kind === 'transition' ? withPendingTransition() : transitionFixtureState();
function urlFor(kind, streaming) {
  return `${kind === 'start' ? '/api/session/start' : `/api/story/${kind}`}${streaming ? '/stream' : ''}`;
}
function requestOptions(kind, operationId, state = stateFor(kind)) {
  return { method: kind === 'start' ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operationId },
    ...(kind === 'start' ? {} : { body: JSON.stringify(state) }) };
}
function appFor(directory, services, store, limits) {
  return createApp({ runtimeConfig: configuration(), services, logger,
    ...(limits ? { newOperationLimits: limits } : {}),
    generationLedger: createGenerationLedger(path.join(directory, 'generation-ledger.json')),
    storyCompletionStore: store ?? createStoryCompletionStore({ directory: path.join(directory, 'completions') }) });
}

test('写过初稿却没有可靠完成结果的前台回合：并发观察只共用一稿，重启后恢复不会重写或动原账', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-interrupted-text-'));
  const started = deferred(), allowError = deferred(); let runs = 0;
  const services = { startRunStreaming: async (emit, options) => {
    runs++;
    options.onLevelSelected({ slug: 'level-c-28-1' });
    charge();
    emit('meta', { turnId: 'interrupted-fixture', currentLevel: { slug: 'level-c-28-1' } });
    started.resolve(); await allowError.promise;
    throw Object.assign(new Error('source_semantic_repair_timeout'), { code: 'SCENE_MODEL_TIMEOUT' });
  } };
  const operationId = 'interrupted-open-courtyard';
  const resume = () => {
    const req = requestOptions('start', operationId);
    req.headers['X-Require-Existing-Generation'] = '1';
    return req;
  };
  const endpoint = urlFor('start', true);
  await withServer(appFor(directory, services, undefined, WEB_ADAPTIVE_REVIEW_LIMITS), async base => {
    const first = fetch(base + endpoint, requestOptions('start', operationId)).then(response => response.text());
    await started.promise;
    const response = await fetch(base + endpoint, resume());
    allowError.resolve();
    assert.match(await first, /upstream_timeout/u);
    assert.match(await response.text(), /interrupted-fixture/u);
    assert.equal(runs, 1);
  });
  const ledgerPath = path.join(directory, 'generation-ledger.json');
  const completePath = path.join(directory, 'completions', readdirSync(path.join(directory, 'completions'))[0]);
  const before = [readFileSync(ledgerPath), readFileSync(completePath)];
  await withServer(appFor(directory, services, undefined, WEB_ADAPTIVE_REVIEW_LIMITS), async base => {
    const response = await fetch(base + endpoint, resume());
    const sse = await response.text();
    assert.match(sse, /"error":"story_draft_interrupted".*"retryable":false/u);
    assert.doesNotMatch(sse, /event: (?:meta|complete)/u);
  });
  assert.equal(runs, 1);
  assert.deepEqual([readFileSync(ledgerPath), readFileSync(completePath)], before);
});
async function withServer(app, work) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { return await work(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections?.(); server.closeIdleConnections?.(); await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('新网页上限包括实际HTTP重试；失败的最佳稿单独留存，各入口重连原件且不冒充场景', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-story-reading-http-'));
  const body = '此处只验证可读稿留存，不验证文学和画面。'.repeat(34);
  let storyCalls = 0;
  const attempt = async (kind, level, options) => {
    storyCalls++;
    options.onLevelSelected?.(level);
    assert.deepEqual(currentGenerationBudget().limits, WEB_BEST_DRAFT_LIMITS);
    // Five normal text requests plus one internal retry on the last one.
    for (let index = 0; index < 5; index++) spendGenerationBudget('textCalls');
    for (let index = 0; index < 6; index++) spendGenerationBudget('textHttp');
    assert.throws(() => spendGenerationBudget('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
    throw Object.assign(new Error('isolated quality stop'), { code: 'SCENE_TEXT_HARD_FAILURE',
      storyReading: { level, narrative: body, references: [], sourceUrl: '' }, kind });
  };
  const services = {
    startRunStreaming: (_emit, options) => attempt('start', { slug: 'level-11', title: '无垠城市' }, options),
    continueStoryStreaming: (state, _emit, options) => attempt('continue', { slug: state.currentLevel.slug, title: '原层级' }, options),
    enterPendingTransitionStreaming: (state, _emit, options) => attempt('transition', { slug: state.pendingTransition.toLevel.slug, title: '目标层级' }, options),
    startRun: () => assert.fail('旧结果重放不能重新创作'),
    continueStory: () => assert.fail('旧结果重放不能重复结算'),
    enterPendingTransition: () => assert.fail('旧结果重放不能改换层级'),
  };
  const expected = new Map();
  await withServer(appFor(directory, services, undefined, WEB_BEST_DRAFT_LIMITS), async base => {
    for (const kind of ['start', 'continue', 'transition']) {
      const id = `readable-${kind}`;
      const sse = await (await fetch(base + urlFor(kind, true), requestOptions(kind, id))).text();
      assert.doesNotMatch(sse, /event: (?:narrative|images|error)/u);
      const terminal = JSON.parse(sse.split('event: complete\n').at(-1).match(/^data: (.*)$/mu)[1]);
      assert.deepEqual(Object.keys(terminal), ['reading']);
      assert.equal(terminal.reading.attempts, 6);
      assert.equal(terminal.reading.mode, 'best-draft');
      assert.equal(terminal.reading.narrative, body);
      assert.equal(terminal.reading.operationId, id);
      expected.set(kind, terminal);
    }
  });
  const ledgerPath = path.join(directory, 'generation-ledger.json');
  const before = readFileSync(ledgerPath);
  assert.equal(JSON.parse(before).entries.length, 3);
  assert.ok(JSON.parse(before).entries.every(entry => entry.used.textHttp === 6 && !entry.used.imageHttp && !entry.used.visionHttp));
  await withServer(appFor(directory, services, undefined, WEB_BEST_DRAFT_LIMITS), async base => {
    for (const [kind, terminal] of expected) {
      const opts = requestOptions(kind, terminal.reading.operationId);
      opts.headers['X-Require-Existing-Generation'] = '1';
      const response = await fetch(base + urlFor(kind, false), opts);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), terminal);
      const lookup = (id, state = stateFor(kind)) => fetch(base + '/api/story/reading', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': id },
        body: JSON.stringify({ kind, ...(kind !== 'start' ? { state } : {}) }) });
      assert.deepEqual(await (await lookup(terminal.reading.operationId)).json(), terminal);
      assert.equal((await lookup(`unknown-${kind}`)).status, 204);
      if (kind !== 'start') {
        const changed = { ...stateFor(kind), turnCount: stateFor(kind).turnCount + 1 };
        assert.equal((await lookup(terminal.reading.operationId, changed)).status, 409);
      }
    }
  });
  assert.equal(storyCalls, 3);
  assert.deepEqual(readFileSync(ledgerPath), before);
});

for (const kind of ['start', 'continue', 'transition']) {
  for (const streaming of [false, true]) {
    test(`${kind} ${streaming ? 'SSE→普通' : '普通→SSE'}同操作互通，重启且原期限已过仍只重放、不再生成或补额度`, async () => {
      const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-http-'));
      const counts = { start: 0, continue: 0, transition: 0 };
      const services = injectedServices(counts); const state = stateFor(kind); const operationId = `same-${kind}-${streaming}`;
      await withServer(appFor(directory, services), async base => {
        const first = await fetch(`${base}${urlFor(kind, streaming)}`, requestOptions(kind, operationId, state));
        assert.equal(first.status, 200); const text = await first.text();
        assert.ok(text.includes(scene().narrative)); assert.equal(text.includes('不应泄漏的早期候选'), false);
        assert.equal(text.includes('not-final'), false);
        const second = await fetch(`${base}${urlFor(kind, !streaming)}`, requestOptions(kind, operationId, { ...state, lastSavedAt: 'presentation-only-change', __skipImages: true }));
        assert.equal(second.status, 200); assert.ok((await second.text()).includes(scene().narrative));
      });
      assert.equal(counts[kind], 1);
      const ledgerFile = path.join(directory, 'generation-ledger.json');
      const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
      assert.equal(ledger.entries.length, 1); assert.equal(ledger.entries[0].used.textCalls, 3);
      assert.equal(ledger.entries[0].used.textHttp, 3);
      ledger.entries[0].startedAt = Date.now() - 2_000_000;
      writeFileSync(ledgerFile, JSON.stringify(ledger));
      const ledgerBeforeReplay = readFileSync(ledgerFile);
      const mustNotGenerate = Object.fromEntries(Object.keys(services).map(key => [key, () => assert.fail('已完成操作不能再调用服务')]));
      await withServer(appFor(directory, mustNotGenerate), async base => {
        const response = await fetch(`${base}${urlFor(kind, true)}`, requestOptions(kind, operationId, state));
        assert.equal(response.status, 200); assert.match(await response.text(), /event: complete/u);
      });
      assert.deepEqual(readFileSync(ledgerFile), ledgerBeforeReplay);
      assert.equal(counts[kind], 1);
    });
  }
}

test('同op真实动作或人物/来源输入变化返回409；并发重连只调用一次服务', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-conflict-'));
  const began = deferred(); const release = deferred(); let calls = 0;
  const services = { continueStory: async () => { calls++; charge(); began.resolve(); await release.promise; return generated('continue'); } };
  const state = stateFor('continue');
  await withServer(appFor(directory, services), async base => {
    const first = fetch(`${base}/api/story/continue`, requestOptions('continue', 'parallel-http', state));
    await began.promise;
    const second = fetch(`${base}/api/story/continue`, requestOptions('continue', 'parallel-http', state));
    const conflict = await fetch(`${base}/api/story/continue`, requestOptions('continue', 'parallel-http', { ...state, action: '触碰墙面' }));
    assert.equal(conflict.status, 409); assert.equal((await conflict.json()).error, 'story_operation_input_conflict');
    release.resolve();
    assert.equal((await first).status, 200); assert.equal((await second).status, 200); assert.equal(calls, 1);
  });
});

test('服务发narrative后complete前：连接只能读到meta/progress；磁盘complete之后才发送正文', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-wire-'));
  const candidateSent = deferred(); const release = deferred(); let calls = 0;
  const services = { startRunStreaming: async (emit) => {
    calls++; charge(); emit('meta', { runId: 'wire-run', currentScene: { narrative: '' } });
    emit('progress', { phase: 'final-check' }); emit('narrative', { narrative: '禁止提前发送的候选正文' });
    candidateSent.resolve(); await release.promise; emit('complete', generated('start'));
  } };
  await withServer(appFor(directory, services), async base => {
    const response = await fetch(`${base}/api/session/start/stream`, requestOptions('start', 'wire-operation'));
    await candidateSent.promise;
    const reader = response.body.getReader(); const decoder = new TextDecoder();
    let prefix = '';
    while (!prefix.includes('event: progress')) {
      const chunk = await reader.read(); assert.equal(chunk.done, false); prefix += decoder.decode(chunk.value);
    }
    assert.match(prefix, /event: meta/u); assert.equal(prefix.includes('event: narrative'), false);
    assert.equal(prefix.includes('禁止提前发送的候选正文'), false);
    const file = readdirSync(path.join(directory, 'completions')).find(name => name.endsWith('.json'));
    assert.equal(JSON.parse(readFileSync(path.join(directory, 'completions', file), 'utf8')).status, 'pending');
    release.resolve(); let suffix = '';
    for (;;) { const chunk = await reader.read(); if (chunk.done) break; suffix += decoder.decode(chunk.value); }
    assert.match(suffix, /event: narrative/u); assert.match(suffix, /event: complete/u);
    assert.equal(suffix.includes('禁止提前发送的候选正文'), false);
    assert.equal(JSON.parse(readFileSync(path.join(directory, 'completions', file), 'utf8')).status, 'complete');
    const retry = await fetch(`${base}/api/session/start/stream`, requestOptions('start', 'wire-operation'));
    assert.match(await retry.text(), /event: complete/u); assert.equal(calls, 1);
  });
});

test('pending重启不会清账；只余一次创作额度时重试按原账耗尽，绝无第五次', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-pending-ledger-'));
  let creative = 0;
  const fail = async () => {
    for (let call = 0; call < 3; call++) { spendGenerationBudget('textCalls'); creative++; spendGenerationBudget('textHttp'); }
    throw new Error('isolated-service-no-complete');
  };
  const state = stateFor('continue');
  await withServer(appFor(directory, { continueStory: fail }), async base => {
    assert.equal((await fetch(`${base}/api/story/continue`, requestOptions('continue', 'pending-ledger', state))).status, 502);
  });
  const ledgerFile = path.join(directory, 'generation-ledger.json');
  const original = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries[0]; assert.equal(original.used.textCalls, 3);
  await withServer(appFor(directory, { continueStory: fail }), async base => {
    const response = await fetch(`${base}/api/story/continue`, requestOptions('continue', 'pending-ledger', state));
    assert.equal(response.status, 422); const body = await response.json();
    assert.equal(body.error, 'generation_budget_exhausted'); assert.equal(body.budget.used.textCalls, 4);
  });
  const after = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries[0];
  assert.equal(after.startedAt, original.startedAt); assert.equal(after.used.textCalls, 4); assert.equal(creative, 4);
});

test('HTTP可靠留存不可用时明确503且服务调用为0，不伪称上游失败', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-fail-closed-'));
  const store = { prepare() { throw Object.assign(new Error('isolated-private-disk-error'), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' }); } };
  await withServer(appFor(directory, { startRun: () => assert.fail('不能生成') }, store), async base => {
    const response = await fetch(`${base}/api/session/start`, requestOptions('start', 'unavailable-store'));
    assert.equal(response.status, 503); const body = await response.json();
    assert.equal(body.error, 'story_completion_storage_unavailable'); assert.equal(body.retryable, false);
    assert.equal(JSON.stringify(body).includes('isolated-private-disk-error'), false);
    assert.doesNotMatch(body.detail, /上游/u);
  });
});

for (const kind of ['start', 'continue', 'transition']) for (const streaming of [false, true]) {
  test(`${kind} ${streaming ? 'SSE' : 'JSON'}最后provider后晚到本地结果：实际HTTP不发布complete且原账不重开`, async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-late-local-'));
    let calls = 0;
    const late = async (state, options) => {
      if (kind === 'start') options.onLevelSelected(generated(kind).currentLevel);
      calls++; charge();
      const budget = currentGenerationBudget();
      budget.now = () => budget.startedAt + 420001;
      assert.equal(options.signal.aborted, false, '不借provider信号偶然中止来通过测试');
      return generated(kind, state);
    };
    const ordinary = (stateOrOptions, options) => late(kind === 'start' ? undefined : stateOrOptions,
      kind === 'start' ? stateOrOptions : options);
    const stream = async (...args) => {
      const emit = args[kind === 'start' ? 0 : 1], options = args[kind === 'start' ? 1 : 2];
      emit('complete', await late(kind === 'start' ? undefined : args[0], options));
    };
    const services = { [kind === 'start' ? 'startRun' : kind === 'continue' ? 'continueStory' : 'enterPendingTransition']: ordinary,
      [kind === 'start' ? 'startRunStreaming' : kind === 'continue' ? 'continueStoryStreaming' : 'enterPendingTransitionStreaming']: stream };
    const state = stateFor(kind), operationId = `late-${kind}-${streaming}`;
    await withServer(appFor(directory, services), async base => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(`${base}${urlFor(kind, streaming)}`, requestOptions(kind, operationId, state));
        const body = await response.text();
        assert.equal(response.status, streaming ? 200 : 422);
        assert.match(body, /generation_budget_exhausted/u); assert.match(body, /total_deadline/u);
        assert.doesNotMatch(body, /event: complete/u); assert.equal(body.includes(scene().narrative), false);
      }
    });
    assert.equal(calls, 1);
    const records = readdirSync(path.join(directory, 'completions')).filter(file => file.endsWith('.json'));
    assert.equal(records.length, 1);
    const record = JSON.parse(readFileSync(path.join(directory, 'completions', records[0]), 'utf8'));
    assert.equal(record.status, 'pending'); assert.equal(record.result, undefined);
    const ledger = JSON.parse(readFileSync(path.join(directory, 'generation-ledger.json'), 'utf8'));
    assert.equal(ledger.entries.length, 1); assert.equal(ledger.entries[0].used.textCalls, 3);
    assert.equal(ledger.entries[0].used.textHttp, 3);
  });
}

for (const firstStream of [false, true]) {
  test(`随机首层${firstStream ? 'SSE' : 'JSON'}未complete后重启跨协议恢复：同op钉住首次选层，新op仍随机`, async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-pinned-http-'));
    let randomSelections = 0, generations = 0, failFirst = true;
    const choose = async options => {
      const slug = options.levelSlug || ['level-9000', 'level-9001'][randomSelections++];
      options.onLevelSelected({ slug });
      const files = readdirSync(path.join(directory, 'completions')).filter(file => file.endsWith('.json'));
      const record = files.map(file => JSON.parse(readFileSync(path.join(directory, 'completions', file), 'utf8')))
        .find(value => value.status === 'pending' && value.startLevel?.levelSlug === slug);
      assert.ok(record, '任何模型替身消耗前，真实选层hook已可靠留存pin');
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); generations++;
      if (failFirst) { failFirst = false; throw new Error('isolated-disconnected-before-complete'); }
      return { ...generated('start'), currentLevel: { slug } };
    };
    const services = { startRun: choose, startRunStreaming: async (emit, options) => { emit('complete', await choose(options)); } };
    const operationId = `pin-http-${firstStream}`;
    await withServer(appFor(directory, services), async base => {
      const failed = await fetch(`${base}${urlFor('start', firstStream)}`, requestOptions('start', operationId));
      assert.equal(failed.status, firstStream ? 200 : 502); assert.doesNotMatch(await failed.text(), /event: complete/u);
      const changedQuery = await fetch(`${base}${urlFor('start', !firstStream)}?level=level-9000`, requestOptions('start', operationId));
      const body = await changedQuery.text();
      assert.equal(changedQuery.status, firstStream ? 409 : 200); assert.match(body, /story_operation_input_conflict/u);
      assert.equal(generations, 1);
    });
    const originalLedger = JSON.parse(readFileSync(path.join(directory, 'generation-ledger.json'), 'utf8')).entries[0];
    await withServer(appFor(directory, services), async base => {
      const recovered = await fetch(`${base}${urlFor('start', !firstStream)}`, requestOptions('start', operationId));
      assert.equal(recovered.status, 200); const body = await recovered.text();
      assert.match(body, /level-9000/u); assert.equal(randomSelections, 1); assert.equal(generations, 2);
      const fresh = await fetch(`${base}${urlFor('start', false)}`, requestOptions('start', `${operationId}-new`));
      assert.equal(fresh.status, 200); assert.equal((await fresh.json()).currentLevel.slug, 'level-9001');
      assert.equal(randomSelections, 2); assert.equal(generations, 3);
    });
    const ledger = JSON.parse(readFileSync(path.join(directory, 'generation-ledger.json'), 'utf8')).entries;
    const resumed = ledger.find(value => value.key === originalLedger.key);
    assert.equal(resumed.startedAt, originalLedger.startedAt); assert.equal(resumed.used.textCalls, 2);
    assert.equal(resumed.used.textHttp, 2); assert.equal(ledger.length, 2);
  });

  test(`${firstStream ? 'SSE' : 'JSON'}开局pin写盘失败时模型替身调用0次、账本消耗0`, async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'backroom-retained-pin-write-fail-'));
    let generations = 0;
    const store = createStoryCompletionStore({ directory: path.join(directory, 'completions'), fs: { ...fs,
      writeFileSync(...args) {
        if (JSON.parse(args[1]).startLevel) throw new Error('isolated-pin-write-failure');
        return writeFileSync(...args);
      } } });
    const ordinary = async options => {
      options.onLevelSelected({ slug: 'level-9000' }); generations++; charge(); return generated('start');
    };
    const services = { startRun: ordinary, startRunStreaming: async (emit, options) => emit('complete', await ordinary(options)) };
    await withServer(appFor(directory, services, store), async base => {
      const response = await fetch(`${base}${urlFor('start', firstStream)}`, requestOptions('start', `pin-write-fail-${firstStream}`));
      assert.equal(response.status, firstStream ? 200 : 503);
      const body = await response.text(); assert.match(body, /story_completion_storage_unavailable/u);
      assert.doesNotMatch(body, /event: complete/u); assert.equal(body.includes('isolated-pin-write-failure'), false);
    });
    assert.equal(generations, 0);
    const ledger = JSON.parse(readFileSync(path.join(directory, 'generation-ledger.json'), 'utf8')).entries[0];
    assert.deepEqual(ledger.used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
  });
}
