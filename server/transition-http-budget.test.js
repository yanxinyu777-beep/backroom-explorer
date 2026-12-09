import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from './index.js';
import { loadConfig } from './config.js';
import { continueStory, continueStoryStreaming, enterPendingTransition, enterPendingTransitionStreaming } from './story.js';
import { currentGenerationBudget, spendGenerationBudget } from './generation-budget.js';
import { applyTurn } from '../src/gameState.js';
import { prepareTurnCommit, prepareTransitionCommit, requestCandidateImages } from '../src/turn-commit.js';
import { sceneTextFingerprint, SCENE_IMAGE_QUALITY_VERSION, SCENE_TEXT_VALIDATOR_VERSION } from '../src/content-contract.js';
import { ENTRY_OBSERVATION_ACTION } from './domain/entry-scene.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';

// Real HTTP routes + real story orchestration + real browser commit functions.
// Writer and image/vision work are deterministic budget-counting substitutes:
// these tests do NOT certify prose, source claims, or any image's pixels.
const silent = { error() {}, warn() {}, log() {} };
const config = () => loadConfig({ LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'isolated-test-secret',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra',
  PORT: '3001', STORY_RATE_LIMIT_MAX: '50', STORY_RATE_LIMIT_WINDOW_MS: '60000',
  STORY_RATE_LIMIT_MAX_KEYS: '20', SSE_HEARTBEAT_MS: '1000' });

async function withServer(app, run) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const parseEvents = text => text.split(/\r?\n\r?\n/u).filter(Boolean).flatMap(block => {
  const event = /^event: (.+)$/mu.exec(block)?.[1];
  const data = /^data: (.+)$/mu.exec(block)?.[1];
  return event && data ? [{ event, data: JSON.parse(data) }] : [];
});

async function createFixture(t, { failEntry = false } = {}) {
  const corpus = await readPrimarySourceFixture();
  const current = normalizeRuntimeLevel(corpus.entries.find(entry => entry.level.slug === 'level-c-770').level);
  const destination = normalizeRuntimeLevel(corpus.entries.find(entry => entry.level.slug === 'level-37').level);
  const states = { sceneCalls: [], imageCalls: [], budgets: new Set() };
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, '127.0.0.1', 'no source/model/provider request is authorized by this test');
    return nativeFetch(url, options);
  });
  const generator = async ({ level, context, actionText }) => {
    const budget = currentGenerationBudget();
    assert.ok(budget, 'real HTTP middleware must supply the budget');
    // Account for a maximum-cost draft, diagnosis, repair and final review.
    // Spending before recording means a rejected fifth call is not a model call.
    for (let index = 0; index < 4; index++) {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
    }
    states.budgets.add(budget);
    states.sceneCalls.push({ slug: level.slug, context: structuredClone(context), actionText, budget });
    if (failEntry && level.slug === destination.slug) {
      throw Object.assign(new Error('injected final review rejection'), { code: 'SCENE_QUALITY_FAILED', retryable: false });
    }
    return { narrative: `仅供隔离编排计数的${level.slug}正文替身，不是文学合格稿。`,
      situation: '仅供测试。', statusText: '测试行动已结算。', suggestedActions: ['原地观察'],
      effects: { hp: 0, sanity: 0, hydration: 0, energy: -1 }, inventoryChanges: [],
      feedbackSummary: '隔离测试', _qualityResult: { valid: true, errors: [], warnings: [], score: 0 },
      // Synthetic certificates exercise state-flow checks, not review truth.
      textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
        sourceReview: { completed: true, progressReviewCompleted: true,
          narrativeSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64) } } };
  };
  const options = { sceneGenerator: generator, recordMemory: false, refreshLevel: false, skipImages: true,
    levelPicker: () => destination,
    levelLoader: async slug => {
      assert.ok([current.slug, destination.slug].includes(slug));
      return slug === destination.slug ? destination : current;
    } };
  const services = {
    continueStory: (state, http) => continueStory(state, { ...http, ...options }),
    continueStoryStreaming: (state, emit, http) => continueStoryStreaming(state, emit, { ...http, ...options }),
    enterPendingTransition: (state, http) => enterPendingTransition(state, { ...http, ...options }),
    enterPendingTransitionStreaming: (state, emit, http) => enterPendingTransitionStreaming(state, emit, { ...http, ...options }),
    buildSceneImages: async (level, request) => {
      const budget = currentGenerationBudget();
      assert.ok(states.budgets.has(budget), 'images must use their existing text operation budget');
      for (let index = 0; index < 3; index++) spendGenerationBudget('imageHttp');
      spendGenerationBudget('visionHttp');
      states.imageCalls.push({ level, request, budget });
      return [0, 1, 2].map(id => ({ id: `${level.slug}-${id}`, url: `/isolated-image/${level.slug}/${id}`,
        promptSlot:id, assetHash:String(id+1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, visualReviewStatus: 'joint-reviewed',
        semanticReviewRequired: false, semanticContractDigest: 'mock-not-a-real-review',
        finalTextDigest: 'mock-not-a-real-text-hash', finalTextFingerprint: sceneTextFingerprint(request) }));
    },
  };
  const base = {
    runId: 'isolated-existing-run', currentLevel: current,
    currentScene: { narrative: '上层已保存的正文替身。', statusText: '旧状态', sceneImages: [] },
    player: { hp: 77, sanity: 83, hydration: 63, energy: 68 },
    inventory: [{ id: 'own-water', name: '杏仁水', quantity: 1 }],
    characterMemories: [{ id: 'M1', text: '我想起现实里，下班后常在楼下买晚饭。' }],
    turnCount: 9, levelTurn: 5, elapsedMinutes: 101,
    transitionWindow: { soft: 6, hard: 6 },
    visitedLevels: [{ slug: current.slug, title: current.title, visits: 1 }],
    history: [{ action: '上一层旧动作', levelSlug: current.slug }], logs: [],
    discovered: { entities: [], organizations: [], items: [] },
  };
  return { app: createApp({ runtimeConfig: config(), logger: silent, services }), states, base, current, destination };
}

for (const streaming of [false, true]) {
  test(`真实${streaming ? 'SSE' : 'JSON'}编排：当前结算与明确进入各仅一篇、各最多四次，补图不重开账本`, async t => {
    const { app, states, base, current, destination } = await createFixture(t);
    const original = structuredClone(base);
    await withServer(app, async origin => {
      const post = (path, value, operation) => fetch(`${origin}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operation },
        body: JSON.stringify(value) });
      const decode = async response => {
        assert.equal(response.status, 200);
        if (!streaming) return response.json();
        const events = parseEvents(await response.text());
        assert.equal(events.some(event => event.event === 'error'), false);
        return events.find(event => event.event === 'complete').data;
      };
      const response = await decode(await post(`/api/story/continue${streaming ? '/stream' : ''}`,
        { ...base, action: '原地观察', __skipImages: true }, 'complete-current-action'));
      assert.equal(states.sceneCalls.length, 1);
      assert.equal(states.sceneCalls[0].slug, current.slug);
      assert.equal(response.nextLevel.awaitingEntry, true);
      assert.equal(response.nextLevel.scene, undefined, 'no hidden destination body in current operation');
      const candidate = applyTurn(base, '原地观察', response);
      assert.equal(candidate.pendingTransition.version, 2);
      assert.equal(candidate.currentScene.narrative, response.scene.narrative, 'do not overwrite reviewed current prose with a transition template');
      const fetchImages = (state, request) => requestCandidateImages(state, { ...request,
        fetchImpl: (url, init) => fetch(`${origin}${url}`, init) });
      const committed = await prepareTurnCommit(candidate, { operationId: 'complete-current-action', fetchImages });
      assert.equal(committed.currentScene.sceneImages.length, 3);
      assert.equal(committed.turnCount, 10); assert.equal(committed.player.energy, 67);
      assert.equal(states.imageCalls.length, 1, 'the current commit must not request destination pictures');
      const beforeEntry = structuredClone(committed);
      const target = await decode(await post(`/api/story/transition${streaming ? '/stream' : ''}`,
        { ...committed, __skipImages: true }, 'explicit-enter-action'));
      assert.equal(states.sceneCalls.length, 2);
      assert.equal(target.runId, committed.runId);
      assert.equal(target.turnCount, committed.turnCount); assert.equal(target.levelTurn, 0);
      assert.equal(target.currentLevel.slug, destination.slug); assert.equal(target.pendingTransition, null);
      assert.deepEqual(target.player, committed.player); assert.deepEqual(target.inventory, committed.inventory);
      assert.deepEqual(target.characterMemories, committed.characterMemories);
      assert.deepEqual(target.history, committed.history);
      assert.equal(target.currentScene.actionText, ENTRY_OBSERVATION_ACTION);
      assert.equal(target.currentScene.generationOperationId, 'explicit-enter-action');
      assert.deepEqual(states.sceneCalls[1].context.characterMemories, committed.characterMemories);
      const entered = await prepareTransitionCommit(committed, target, { operationId: 'explicit-enter-action', fetchImages });
      assert.equal(entered.currentScene.sceneImages.length, 3);
      assert.equal(states.imageCalls[1].request.actionText, ENTRY_OBSERVATION_ACTION, 'destination pictures must not inherit the old-level history action');
      assert.equal(states.budgets.size, 2);
      for (const budget of states.budgets) assert.deepEqual(budget.used,
        { textCalls: 4, textHttp: 4, imageHttp: 3, visionHttp: 1 });
      const accounting = [...states.budgets].map(budget => ({ startedAt: budget.startedAt, used: { ...budget.used } }));
      const retry = await post('/api/story/transition/stream', committed, 'explicit-enter-action');
      const replayEvents = parseEvents(await retry.text());
      assert.equal(replayEvents.some(event => event.event === 'error'), false);
      assert.equal(replayEvents.find(event => event.event === 'complete')?.data.currentLevel.slug, destination.slug);
      assert.equal(states.sceneCalls.length, 2, 'a reconnect must not generate a fifth draft');
      assert.deepEqual([...states.budgets].map(budget => ({ startedAt: budget.startedAt, used: { ...budget.used } })), accounting,
        'replaying an already retained completion must not charge, reset or extend either budget');
      assert.deepEqual(committed, beforeEntry, 'enter/reconnect never mutate the committed old-level save');
    });
    assert.deepEqual(base, original);
  });
}

test('真实HTTP：目的层终审失败不回滚上一行动，同entry重连不得重开已耗尽预算', async t => {
  const { app, states, base } = await createFixture(t, { failEntry: true });
  await withServer(app, async origin => {
    const post = (path, value, operation) => fetch(`${origin}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operation },
      body: JSON.stringify(value) });
    const current = await (await post('/api/story/continue', { ...base, action: '原地观察', __skipImages: true }, 'completed-before-failure')).json();
    const committed = await prepareTurnCommit(applyTurn(base, '原地观察', current), {
      operationId: 'completed-before-failure', fetchImages: (state, request) => requestCandidateImages(state,
        { ...request, fetchImpl: (url, init) => fetch(`${origin}${url}`, init) }) });
    const snapshot = structuredClone(committed);
    const failed = await post('/api/story/transition', { ...committed, __skipImages: true }, 'fixed-failed-entry');
    assert.notEqual(failed.status, 200);
    await failed.arrayBuffer();
    const reconnect = await post('/api/story/transition/stream', committed, 'fixed-failed-entry');
    assert.match(await reconnect.text(), /generation_budget_exhausted/u);
    assert.equal(states.sceneCalls.length, 2);
    assert.equal(states.imageCalls.length, 1, 'failed destination text must not trigger image requests');
    assert.equal(committed.turnCount, base.turnCount + 1);
    assert.equal(committed.currentScene.sceneImages.length, 3);
    assert.deepEqual(committed, snapshot);
  });
});
