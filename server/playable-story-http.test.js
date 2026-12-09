import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { createGenerationLedger } from './generation-ledger.js';
import { WEB_BEST_DRAFT_LIMITS, spendGenerationBudget } from './generation-budget.js';
import { createApp } from './index.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { createStoryCompletionStore } from './retained-story-completions.js';
import { buildContinuationContext, continueStory, continueStoryStreaming, enterPendingTransition, enterPendingTransitionStreaming,
  startRun, startRunStreaming } from './story.js';

const slugA = 'level-c-770';
const slugB = 'level-c-779';
const archived = async (slug, hash) => normalizeRuntimeLevel((JSON.parse(await readFile(new URL(
  `../data/primary-source-archive-v1/${slug}/${hash}.json`, import.meta.url), 'utf8'))).level);
const levels = await Promise.all([
  archived(slugA, 'd34472a246f7d76fd916a87d0bd0bb1ee422f04b3ebbc729ed36a4952c1b09ad'),
  archived(slugB, 'd24801dbfaaf27ef03120003249737e41f3796d775f8e089deb5279c3e6a7c57'),
]);
const raw = '这段隔离文字只用于验证游戏的退让结算，不作为生成模型的质量证明。'.repeat(20);
const priorOpening = JSON.parse(await readFile(new URL('../artifacts/text-validation/replay-2026-11-30T08-47-09-633Z-level-c-779-557877dd-64d7-40e9-9d05-80401be39c52.json', import.meta.url), 'utf8'));
const digest = text => createHash('sha256').update(text).digest('hex');
const mockFailure = (level, draft) => Object.assign(new Error('isolated_quality_failure'), { code: 'SCENE_TEXT_HARD_FAILURE',
  storyReading: { level: { slug: level.slug, title: level.title }, narrative: draft, playableNarrative: draft,
    references: [], sourceUrl: '', effects: { hp: -99 }, inventoryChanges: [{ type: 'add', name: '虚构道具' }],
    characterMemoryProposal: { text: '不应加入记忆' }, temporaryAnchor: '不应进入的位置', suggestedActions: ['错误按钮'] } });
const sharedOptions = { recordMemory: false, refreshLevel: false, levelLoader: async slug => {
  const level = levels.find(candidate => candidate.slug === slug); assert.ok(level); return level;
} };
const logger = { log() {}, error() {}, warn() {} };

const withServer = async (app, work) => {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { return await work(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
};
const event = (source, eventName) => source.split(/\n\n/u).find(block => block.startsWith(`event: ${eventName}\n`));
const getComplete = source => JSON.parse(event(source, 'complete').split('\ndata: ')[1]);
const makeRequest = (operationId, body, resume = false) => ({ method: body ? 'POST' : 'GET',
  headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operationId,
    ...(resume ? { 'X-Require-Existing-Generation': '1' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
const fallback = (result, kind, operationId, slug, thought = raw) => {
  assert.equal(Object.hasOwn(result, 'reading'), false);
  const scene = kind === 'continue' ? result.scene : result.currentScene;
  assert.equal(scene.narrative, thought);
  assert.deepEqual(scene.playableText, { version: 1, mode: 'budget-best', kind, operationId, levelSlug: slug, narrativeSha256: digest(thought) });
  assert.equal(scene.generationOperationId, operationId);
  assert.equal(scene.imageGenerationOperationId, operationId);
  assert.equal(scene.textQuality.passed, false);
  assert.equal(Object.hasOwn(scene.textQuality, 'sourceReview'), false);
  assert.equal(Object.hasOwn(scene, 'characterMemoryProposal'), false);
  assert.ok(scene.sourceScope);
  assert.notEqual(scene.temporaryAnchor, '不应进入的位置');
  assert.ok(!scene.suggestedActions.includes('错误按钮'));
  assert.deepEqual(scene.sceneImages, []);
  return scene;
};

test('新开局、行动和转层：模型返回而未通过终审的正文进入普通回合，结算、存放和六次真实请求上限独立', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backroom-playable-story-'));
  const ledger = createGenerationLedger(path.join(directory, 'ledger.json'));
  const store = createStoryCompletionStore({ directory: path.join(directory, 'story') });
  const calls = new Map(); let openingPick = 0;
  assert.equal(priorOpening.slug, slugB);
  assert.equal(priorOpening.passed, false);
  assert.equal(priorOpening.rejectedNarrative.match(/\p{Script=Han}/gu).length, 735);
  const options = options => ({ ...options, ...sharedOptions,
    openingLevelProvider: async () => levels[openingPick++], sceneGenerator: async params => {
      assert.equal(params.allowPlayableText, true);
      const card = buildSceneCardFromContext({ ...params });
      calls.set(options.generationOperationId, card);
      for (let i = 0; i < 6; i++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); }
      assert.throws(() => spendGenerationBudget('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
      // The exact last rejected C-779 from the player's prior new opening;
      // only the model transport is simulated, not the publication path.
      throw mockFailure(params.level, options.generationOperationId === 'new-random-opening' ? priorOpening.rejectedNarrative : raw);
    } });
  const services = { startRun: opts => startRun(options(opts)), startRunStreaming: (emit, opts) => startRunStreaming(emit, options(opts)),
    continueStory: (state, opts) => continueStory(state, options(opts)), continueStoryStreaming: (state, emit, opts) => continueStoryStreaming(state, emit, options(opts)),
    enterPendingTransition: (state, opts) => enterPendingTransition(state, options(opts)),
    enterPendingTransitionStreaming: (state, emit, opts) => enterPendingTransitionStreaming(state, emit, options(opts)) };
  const app = createApp({ logger, serveWeb: false, newOperationLimits: WEB_BEST_DRAFT_LIMITS,
    generationLedger: ledger, storyCompletionStore: store, services, playableTextEnabled: true });
  await withServer(app, async base => {
    const opening = await (await fetch(base + '/api/session/start', makeRequest('new-opening'))).json();
    fallback(opening, 'start', 'new-opening', slugA);
    assert.equal(opening.currentLevel.slug, slugA);
    assert.equal(opening.turnCount, 0);
    const sse = await (await fetch(base + '/api/session/start/stream', makeRequest('new-random-opening'))).text();
    const other = getComplete(sse);
    fallback(other, 'start', 'new-random-opening', slugB, priorOpening.rejectedNarrative);
    assert.equal(other.currentLevel.slug, slugB);
    assert.ok(event(sse, 'narrative'));
    assert.doesNotMatch(event(sse, 'meta'), /隔离文字只用于/u);

    const move = { ...opening, action: '原地观察', turnCount: 3, levelTurn: 2, transitionWindow: { soft: 8, hard: 9 } };
    const pending = { ...move, pendingTransition: { version: 2, awaitingEntry: true, fromLevel: move.currentLevel, toLevel: other.currentLevel } };
    const initial = structuredClone(pending);
    assert.equal(buildContinuationContext(move).previousNarrative, '', 'an unreviewed draft must not seed the next scene');
    for (const streaming of [false, true]) {
      const suffix = streaming ? '/stream' : '';
      const op = kind => `${kind}-${streaming ? 'stream' : 'json'}`;
      const request = async (kind, state) => {
        const res = await fetch(base + `/api/story/${kind}${suffix}`, makeRequest(op(kind), state));
        assert.equal(res.status, 200);
        return streaming ? getComplete(await res.text()) : res.json();
      };
      const acted = await request('continue', move);
      const scene = fallback(acted, 'continue', op('continue'), slugA);
      const authority = calls.get(op('continue'));
      assert.equal(scene.actionText, move.action);
      assert.deepEqual(scene.effects, authority.authorizedEffects);
      assert.deepEqual(scene.inventoryChanges, authority.actionResolution.inventoryChanges);
      assert.deepEqual(acted.imageContext, { currentLevel: opening.currentLevel, runId: move.runId, turnCount: 4, levelTurn: 3 });
      assert.equal(acted.nextLevel, null);
      const entered = await request('transition', pending);
      fallback(entered, 'transition', op('transition'), slugB);
      assert.equal(entered.currentLevel.slug, slugB);
      assert.equal(entered.turnCount, move.turnCount);
      assert.equal(entered.levelTurn, 0);
      assert.deepEqual(entered.player, move.player);
      assert.deepEqual(entered.inventory, move.inventory);
      assert.equal(entered.pendingTransition, null);
    }
    assert.deepEqual(pending, initial);
    assert.equal(calls.size, 6);
    for (const entry of ledger.load()) assert.deepEqual(entry.used, { textCalls: 6, textHttp: 6, imageHttp: 0, visionHttp: 0 });
    const replay = await (await fetch(base + '/api/session/start', makeRequest('new-opening', null, true))).json();
    assert.deepEqual(replay, opening);
    assert.equal(openingPick, 2);
    assert.equal(calls.size, 6);
  });
});

test('旧请求重连只返原来记录；新请求没有足量可用正文只返资料，正常合格正文不经过兜底', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'backroom-playable-legacy-'));
  const genFile = path.join(directory, 'ledger.json'); const resultDir = path.join(directory, 'story');
  let calls = 0;
  const makeApp = (enabled, supplied) => createApp({ logger, serveWeb: false, newOperationLimits: WEB_BEST_DRAFT_LIMITS,
    generationLedger: createGenerationLedger(genFile), storyCompletionStore: createStoryCompletionStore({ directory: resultDir }),
    playableTextEnabled: enabled, services: { startRun: opts => startRun({ ...opts, ...sharedOptions, skipImages: true,
      openingLevelProvider: async () => levels[0], sceneGenerator: async ({level}) => {
        calls++; spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
        if (typeof supplied === 'string') throw mockFailure(level, supplied);
        return { narrative: raw + '正常路径结尾。', situation: '馆内', statusText: '进入', suggestedActions: ['原地观察'],
          effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 }, textQuality: { passed: true } };
      } }) } });
  let oldReading;
  await withServer(makeApp(false, raw), async base => {
    oldReading = await (await fetch(base + '/api/session/start', makeRequest('old-reading'))).json();
    assert.equal(oldReading.reading.mode, 'best-draft');
  });
  await withServer(makeApp(true, '太短的真实片段。'), async base => {
    const replay = await (await fetch(base + '/api/session/start', makeRequest('old-reading', null, true))).json();
    assert.deepEqual(replay, oldReading);
    assert.equal(calls, 1);
    const noUsable = await (await fetch(base + '/api/session/start', makeRequest('short-fragment'))).json();
    assert.equal(noUsable.reading.mode, 'reference');
    assert.equal(noUsable.reading.narrative, '');
    assert.equal(calls, 2);
  });
  await withServer(makeApp(true), async base => {
    const normal = await (await fetch(base + '/api/session/start', makeRequest('fully-approved'))).json();
    assert.equal(normal.currentScene.textQuality.passed, true);
    assert.equal(normal.currentScene.playableText, undefined);
    assert.equal(calls, 3);
  });
});
