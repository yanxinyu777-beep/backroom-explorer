import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildContinuationContext, continueStory, continueStoryStreaming, enterPendingTransition, enterPendingTransitionStreaming } from './story.js';
import { GenerationBudget, withGenerationBudget, spendGenerationBudget, currentGenerationBudget } from './generation-budget.js';
import { ENTRY_OBSERVATION_ACTION } from './domain/entry-scene.js';
import { transitionFixtureLevel, transitionFixtureState, transitionGeneratedScene, withPendingTransition } from '../test/fixtures/transition-service.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { buildSingleScenePrompt } from './narrative/scene-blocks.js';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask } from './narrative/source-semantic-review.js';

const originalFetch = globalThis.fetch;
test.before(() => { globalThis.fetch = async () => { throw new Error('network_forbidden_in_transition_orchestration_test'); }; });
test.after(() => { globalThis.fetch = originalFetch; });
const isolated = { skipImages: true, recordMemory: false, refreshLevel: false };
const textUse = () => { for (let call = 0; call < 3; call++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); } };
const memoryBytes = () => readFile(new URL('../.cache/story-memory.json', import.meta.url)).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));

for (const streaming of [false, true]) {
  test(`${streaming ? '流式' : '普通'}当前行动仅创作一篇，转层只返回待进入描述，不动当前审查结果`, async () => {
    const state = transitionFixtureState();
    const before = structuredClone(state);
    const beforeMemory = await memoryBytes();
    const budget = new GenerationBudget();
    let generatorCalls = 0, loaderCalls = 0;
    const expected = transitionGeneratedScene();
    const options = { ...isolated, generationOperationId: 'current-operation',
      sceneGenerator: async () => { generatorCalls++; assert.equal(currentGenerationBudget(), budget); textUse(); return expected; },
      levelLoader: async () => { loaderCalls++; throw new Error('current-snapshot-was-available'); },
      levelPicker: () => transitionFixtureLevel('level-9001', 'Level 9001'),
    };
    let result;
    const events = [];
    await withGenerationBudget(budget, async () => {
      if (streaming) {
        await continueStoryStreaming(state, (event, data) => events.push({ event, data }), options);
        result = events.find(({ event }) => event === 'complete').data;
      } else result = await continueStory(state, options);
    });
    assert.equal(generatorCalls, 1);
    assert.equal(loaderCalls, 0);
    assert.equal(budget.used.textCalls, 3);
    assert.equal(result.scene.narrative, expected.narrative);
    assert.equal(result.scene.statusText, expected.statusText);
    assert.equal(result.scene.generationOperationId, 'current-operation');
    assert.equal(result.nextLevel.awaitingEntry, true);
    assert.equal(result.nextLevel.level.slug, 'level-9001');
    assert.equal(Object.hasOwn(result.nextLevel, 'scene'), false);
    assert.deepEqual(result.nextTransitionWindow, result.nextLevel.nextTransitionWindow);
    assert.equal(result.narrativeState, result.scene.narrativeState);
    assert.equal(result.gameMeters, result.scene.gameMeters);
    assert.equal(Object.hasOwn(result, 'visitedLevels'), false, '尚未进入，不能预先增加访问');
    assert.equal(events.some(({ event }) => event.startsWith('transition_')), false);
    assert.deepEqual(state, before);
    assert.deepEqual(await memoryBytes(), beforeMemory, '测试不写玩家句子记忆');
  });

  test(`${streaming ? '流式' : '普通'}下一层目录暂空仍完成当前行动，不为未来资料失败回滚`, async () => {
    const events = [];
    const state = transitionFixtureState();
    const options = { ...isolated, sceneGenerator: async () => transitionGeneratedScene(), levelPicker: () => null };
    let result;
    if (streaming) {
      await continueStoryStreaming(state, (event, data) => events.push({ event, data }), options);
      result = events.find(({ event }) => event === 'complete').data;
    } else result = await continueStory(state, options);
    assert.equal(result.nextLevel, null);
    assert.equal(result.transitionUnavailable, true);
    assert.equal(result.scene.narrative, transitionGeneratedScene().narrative);
  });

  test(`${streaming ? '流式' : '普通'}明确进入使用一篇实时开场，沿用run与已结算状态、不额外加探索回合`, async () => {
    const state = withPendingTransition();
    state.pendingTransition.toLevel.summary = ['客户端伪造资料，不能进入目标写作'];
    const before = structuredClone(state);
    const beforeMemory = await memoryBytes();
    const budget = new GenerationBudget();
    let generatorCalls = 0, loaderCalls = 0;
    const events = [];
    const authoritativeLevel = transitionFixtureLevel('level-9001', 'Level 9001');
    const proposal = { version: 1, base: state.characterMemories, additions: [] };
    const options = { ...isolated, generationOperationId: 'explicit-entry-operation',
      levelLoader: async (slug, loadOptions) => { loaderCalls++; assert.equal(slug, 'level-9001');
        assert.equal(loadOptions.fetchSupplementary, false); return authoritativeLevel; },
      sceneGenerator: async ({ level, actionText, context }) => {
        generatorCalls++; assert.equal(currentGenerationBudget(), budget); textUse();
        assert.equal(level, authoritativeLevel);
        assert.equal(actionText, ENTRY_OBSERVATION_ACTION);
        assert.equal(context.isContinuation, false);
        assert.equal(context.levelTurn, 0);
        assert.deepEqual(context.characterMemories, state.characterMemories);
        assert.deepEqual(context.inventory, state.inventory);
        return transitionGeneratedScene({ characterMemoryProposal: proposal, effects: { hp: -5, sanity: 0, energy: 0, hydration: 0 } });
      },
    };
    const result = await withGenerationBudget(budget, () => streaming
      ? enterPendingTransitionStreaming(state, (event, data) => events.push({ event, data }), options)
      : enterPendingTransition(state, options));
    assert.equal(generatorCalls, 1); assert.equal(loaderCalls, 1); assert.equal(budget.used.textCalls, 3);
    assert.equal(result.runId, state.runId); assert.equal(result.turnCount, state.turnCount);
    assert.equal(result.elapsedMinutes, state.elapsedMinutes); assert.equal(result.levelTurn, 0);
    assert.equal(result.pendingTransition, null); assert.equal(result.currentLevel.slug, 'level-9001');
    assert.deepEqual(result.player, state.player, '开场不能重复扣状态');
    for (const key of ['inventory', 'characterMemories', 'history', 'logs', 'discovered']) assert.deepEqual(result[key], state[key], key);
    assert.equal(result.currentScene.characterMemoryProposal, proposal);
    assert.equal(result.currentScene.generationOperationId, 'explicit-entry-operation');
    assert.equal(result.currentScene.imageGenerationOperationId, 'explicit-entry-operation');
    assert.equal(result.currentScene.actionText, ENTRY_OBSERVATION_ACTION);
    assert.equal(result.currentScene.timeAdvanceMinutes, 0);
    assert.deepEqual(result.currentScene.sceneImages, []);
    assert.equal(result.visitedLevels.at(-1).slug, 'level-9001');
    if (streaming) {
      assert.deepEqual(events.map(({ event }) => event), ['meta', 'narrative', 'images', 'complete']);
      assert.deepEqual(events.at(-1).data.currentScene, result.currentScene);
      assert.deepEqual(events.at(-1).data.history, state.history);
    }
    assert.deepEqual(state, before);
    assert.deepEqual(await memoryBytes(), beforeMemory);
  });
}

test('没有合法pending、目标身份错误或来源不完整时，不调用生成器、不相信存档里的目标正文', async () => {
  let generated = 0;
  const options = { ...isolated, sceneGenerator: async () => { generated++; return transitionGeneratedScene(); } };
  for (const state of [transitionFixtureState(), withPendingTransition({ ...transitionFixtureState(), currentScene: { death: true } })]) {
    await assert.rejects(enterPendingTransition(state, options), { code: 'TRANSITION_PENDING_INVALID' });
  }
  const pending = withPendingTransition();
  const before = structuredClone(pending);
  await assert.rejects(enterPendingTransition(pending, { ...options,
    levelLoader: async () => transitionFixtureLevel('level-9999', 'Level 9999') }), { code: 'TRANSITION_SOURCE_UNAVAILABLE' });
  await assert.rejects(enterPendingTransition(pending, { ...options,
    levelLoader: async () => ({ ...transitionFixtureLevel('level-9001', 'Level 9001'), loreSource: { truncated: true } }) }), { code: 'TRANSITION_SOURCE_UNAVAILABLE' });
  assert.equal(generated, 0);
  assert.deepEqual(pending, before);
});

test('旧完整pending只取目标身份重新创作，不把旧稿或旧审查当成当前凭据', async () => {
  const state = withPendingTransition();
  state.pendingTransition = { fromLevel: state.currentLevel, toLevel: state.pendingTransition.toLevel,
    nextScene: { narrative: '不得重用的旧正文', generationOperationId: 'closed-old-operation' } };
  const result = await enterPendingTransition(state, { ...isolated, generationOperationId: 'new-explicit-entry',
    levelLoader: async () => transitionFixtureLevel('level-9001', 'Level 9001'),
    sceneGenerator: async () => transitionGeneratedScene() });
  assert.notEqual(result.currentScene.narrative, state.pendingTransition.nextScene.narrative);
  assert.equal(result.currentScene.generationOperationId, 'new-explicit-entry');
  assert.equal(result.pendingTransition, null);
});

test('入层失败或取消没有complete，不变更原层正文、三图、已结算物资或往事', async () => {
  const state = withPendingTransition();
  const before = structuredClone(state);
  const controller = new AbortController();
  for (const canceled of [false, true]) {
    const events = [];
    await assert.rejects(enterPendingTransitionStreaming(state, (event, data) => events.push({ event, data }), {
      ...isolated, signal: canceled ? controller.signal : undefined,
      levelLoader: async () => transitionFixtureLevel('level-9001', 'Level 9001'),
      sceneGenerator: async () => {
        if (canceled) { controller.abort(new Error('isolated-entry-cancel')); return transitionGeneratedScene(); }
        throw new Error('isolated-generation-failed');
      },
    }), canceled ? /isolated-entry-cancel/u : /isolated-generation-failed/u);
    assert.equal(events.some(({ event }) => event === 'complete'), false);
    assert.deepEqual(state, before);
  }
});

test('真实C-770到Level37：主writer与最终审校不继承旧房间局部状态，同层续写仍继承', async () => {
  const corpus = await readPrimarySourceFixture();
  const oldLevel = normalizeRuntimeLevel(corpus.entries.find(({ level }) => level.slug === 'level-c-770').level);
  const targetLevel = normalizeRuntimeLevel(corpus.entries.find(({ level }) => level.slug === 'level-37').level);
  const oldAction = '打开洗手台柜门';
  const oldOutcome = '洗手台下的柜门敞开着，我正站在柜门前。';
  const state = { ...withPendingTransition(), currentLevel: oldLevel,
    currentScene: { narrative: '隔离审查旧正文', statusText: oldOutcome, death: false,
      temporaryAnchor: '洗手台', visualContinuity: { position: '洗手台柜门前' } },
    history: [{ action: oldAction, levelSlug: oldLevel.slug }], action: '观察洗手台',
    pendingTransition: { version: 2, awaitingEntry: true, fromLevel: oldLevel, toLevel: targetLevel },
  };
  const before = structuredClone(state);
  const beforeMemory = await memoryBytes();
  const captures = [];
  const capture = async (args) => {
    const card = buildSceneCardFromContext(args);
    const prompt = buildSingleScenePrompt(card);
    const review = createSourceSemanticReviewPlan(card, '隔离状态审查，不调用模型。');
    const task = buildSourceSemanticReviewTask(review);
    captures.push({ card, prompt, review, task, context: args.context });
    return transitionGeneratedScene();
  };
  for (const streaming of [false, true]) {
    const options = { ...isolated, generationOperationId: `isolated-real-source-entry-${streaming}`,
      levelLoader: async (slug) => { assert.equal(slug, targetLevel.slug); return targetLevel; }, sceneGenerator: capture };
    const entered = streaming ? await enterPendingTransitionStreaming(state, () => {}, options)
      : await enterPendingTransition(state, options);
    const entry = captures.at(-1);
    assert.equal(entry.context.previousAction, '');
    assert.equal(entry.context.previousOutcome, '');
    assert.equal(entry.card.isFirstEntry, true);
    assert.equal(entry.card.protagonist.continuity, '无');
    assert.ok(entry.task, entry.review.blockedReasons.join(','));
    for (const body of [entry.prompt, JSON.stringify(entry.review.state), entry.task.user]) {
      assert.equal(body.includes(oldAction), false, '入层不能将上层已选操作当本层行动');
      assert.equal(body.includes(oldOutcome), false, '入层不能将上层局部结果当本层当前状态');
    }
    assert.deepEqual(entry.card.protagonist.personalMemories, state.characterMemories);
    assert.deepEqual(state, before, '正式history和旧正文保持原样');

    // Entry alone previously passed, but its preserved old-level history was
    // reintroduced by the first actual action in the destination. Exercise
    // that next operation too, not just the entrance's cleared context.
    const firstActionState = { ...entered, action: '观察白色瓷砖', transitionWindow: { soft: 100, hard: 100 } };
    const enteredBefore = structuredClone(entered);
    await continueStory(firstActionState, { ...isolated, sceneGenerator: capture,
      levelLoader: async () => { throw new Error('target-source-snapshot-already-present'); }, levelPicker: () => null });
    const firstAction = captures.at(-1);
    assert.equal(firstAction.context.previousAction, '', '本次到访还没有完成任何玩家行动');
    assert.ok(firstAction.task, firstAction.review.blockedReasons.join(','));
    for (const body of [firstAction.card.previousContext, firstAction.prompt,
      JSON.stringify(firstAction.review.state), firstAction.task.user]) {
      assert.equal(body.includes(oldAction), false, '进入后的第一步也不能承接旧层动作');
      assert.equal(body.includes(oldOutcome), false, '进入后的第一步也不能复活旧层局部结果');
    }
    assert.deepEqual(entered, enteredBefore);
    assert.deepEqual(entered.history, before.history, '不是通过删除正式历史修复写作作用域');
  }
  await continueStory(state, { ...isolated, sceneGenerator: capture,
    levelLoader: async () => { throw new Error('same-level-snapshot-already-present'); }, levelPicker: () => null });
  const continuation = captures.at(-1);
  assert.equal(continuation.card.isFirstEntry, false);
  assert.ok(continuation.prompt.includes(oldOutcome), '同层有效局部状态仍应继续沿用');
  assert.ok(continuation.prompt.includes(oldAction), '同层上一步仍进入前情');
  assert.ok(JSON.stringify(continuation.review.state).includes(oldOutcome));
  assert.deepEqual(state, before);
  assert.deepEqual(await memoryBytes(), beforeMemory);
});

test('前情只承接本次到访已完成的同层行动，不把本次提交、旧visit或无依据旧history称为上一步', () => {
  const sourceAction = '打开洗手台柜门';
  const currentAction = '观察白色瓷砖';
  const currentLevel = { slug: 'level-37' };
  const scene = { actionText: ENTRY_OBSERVATION_ACTION, statusText: '刚进入白色池室' };
  for (const history of [[], [{ action: sourceAction, levelSlug: 'level-c-770' }],
    [{ action: sourceAction, levelSlug: currentLevel.slug }], [{ action: sourceAction }]]) {
    const state = { currentLevel, currentScene: scene, history, levelTurn: 0, action: currentAction };
    const before = structuredClone(state);
    assert.equal(buildContinuationContext(state).previousAction, '');
    assert.deepEqual(state, before);
  }
  const completedScene = { actionText: '检查本层池壁', statusText: '池壁已检查' };
  const sameLevel = { currentLevel, currentScene: completedScene, levelTurn: 1, action: currentAction,
    history: [{ action: '检查本层池壁', levelSlug: currentLevel.slug }] };
  assert.equal(buildContinuationContext(sameLevel).previousAction, '检查本层池壁');
  assert.equal(buildContinuationContext({ ...sameLevel,
    history: [{ action: sourceAction, levelSlug: 'level-c-770' }] }).previousAction, '', '明确异层不fallback');
  assert.equal(buildContinuationContext({ ...sameLevel,
    history: [{ action: sourceAction }] }).previousAction, completedScene.actionText, '旧无slug只用当前已完成scene证据');
  assert.equal(buildContinuationContext({ ...sameLevel, history: [] }).previousAction, completedScene.actionText);
  for (const history of [[], [{ action: sourceAction }]]) {
    assert.equal(buildContinuationContext({ ...sameLevel, history, currentScene: scene }).previousAction, '');
    assert.equal(buildContinuationContext({ ...sameLevel, history, currentScene: { statusText: '无动作证据' } }).previousAction, '');
  }
});
