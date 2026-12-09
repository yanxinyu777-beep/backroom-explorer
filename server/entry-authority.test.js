import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ENTRY_OBSERVATION_ACTION, ENTRY_OBSERVATION_CONSEQUENCE, isEntryObservation } from './domain/entry-scene.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { buildSingleScenePrompt } from './narrative/scene-blocks.js';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask } from './narrative/source-semantic-review.js';
import { applySceneCardAuthority } from './narrative/scene-generator.js';
import { INITIAL_METERS } from './events.js';
import { __debugMakeScene, resolveTurnMechanics, startRun, startRunStreaming,
  enterPendingTransition, enterPendingTransitionStreaming } from './story.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { startingPlayer } from './levelSeeds.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { transitionGeneratedScene, withPendingTransition } from '../test/fixtures/transition-service.js';

const zero = { hp: 0, sanity: 0, energy: 0, hydration: 0 };
const normalObservation = { hp: 0, sanity: 0, energy: -1, hydration: 0 };
const entryContext = () => ({ isContinuation: false, levelTurn: 0, inventory: [],
  player: { hp: 100, sanity: 100, energy: 100, hydration: 100 }, characterMemories: [] });
const sourceBytes = () => readFile(new URL('../test/fixtures/primary-source-audit-v1.json', import.meta.url));
const memoryBytes = () => readFile(new URL('../.cache/story-memory.json', import.meta.url))
  .catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
const originalFetch = globalThis.fetch;
test.before(() => { globalThis.fetch = async () => { throw new Error('network_forbidden_in_entry_authority_test'); }; });
test.after(() => { globalThis.fetch = originalFetch; });

const corpus = await readPrimarySourceFixture();
const realLevel = slug => normalizeRuntimeLevel(structuredClone(corpus.entries.find(({ level }) => level.slug === slug).level));

// These calls exercise actual source/card/writer/final-review inputs, never a
// model judgement or literary pass. The tiny diagnostic body is explicitly
// unapproved, and production scene authority derives effects before review.
function captureGenerator(captures) {
  return async args => {
    const card = buildSceneCardFromContext(args);
    const beforeCard = structuredClone(card);
    const prompt = buildSingleScenePrompt(card);
    const review = createSourceSemanticReviewPlan(card, '隔离入口权威测试，不是玩家正文或文学验收。');
    const task = buildSourceSemanticReviewTask(review);
    assert.ok(task, review.blockedReasons.join(','));
    assert.deepEqual(card, beforeCard, 'writer投影和审校快照不改完整场景卡');
    captures.push({ card, prompt, review, task, context: args.context });
    const authored = applySceneCardAuthority({ narrative: '隔离入口权威测试，不是玩家正文或文学验收。',
      situation: '只用于检查程序状态的一致性。', effects: { hp: -99, sanity: -99, energy: -99, hydration: -99 } }, card);
    return transitionGeneratedScene({ ...authored, _sceneCard: card,
      unresolvedHook: '隔离测试候选伏笔，不应凭入场让行动计量变化',
      textQuality: { passed: false, diagnosticOnly: true } });
  };
}

function assertEntryInputs(capture) {
  assert.deepEqual(capture.card.authorizedEffects, zero);
  assert.equal(capture.card.authorizedConsequence, ENTRY_OBSERVATION_CONSEQUENCE);
  assert.equal(capture.card.cost, ENTRY_OBSERVATION_CONSEQUENCE);
  assert.doesNotMatch(capture.card.authorizedConsequence, /不结算|探索行动|疲劳|花费|耗去|消耗|时间/u);
  // v38 removes this exact no-information opening only from the writer;
  // zero-cost entry identity and the full review authority remain intact.
  assert.equal(capture.card.isFirstEntry, true);
  assert.ok(!capture.prompt.includes(`已结算后果：${ENTRY_OBSERVATION_CONSEQUENCE}`));
  assert.ok(!capture.prompt.includes(`前情：${ENTRY_OBSERVATION_CONSEQUENCE}`));
  assert.deepEqual(capture.review.action.authorizedEffects, zero);
  assert.equal(capture.review.action.authorizedConsequence, ENTRY_OBSERVATION_CONSEQUENCE);
  assert.equal(capture.review.state.cost, ENTRY_OBSERVATION_CONSEQUENCE);
  assert.equal(capture.review.action.result, capture.card.result);
  assert.deepEqual(capture.review.action.actionResolution, capture.card.actionResolution);
  assert.equal(capture.review.state.previousContext, capture.card.previousContext);
  assert.ok(capture.task.user.includes(`已选行动与叙述职责（不是身体能力或世界禁令，不写入人物意识）：${JSON.stringify(capture.review.action)}`));
  assert.ok(capture.task.user.includes(`已有角色状态：${JSON.stringify(capture.review.state)}`));
  assert.ok(capture.task.user.includes(JSON.stringify(zero)));
  assert.equal(capture.card.narrativeActionAuthority.canRelocate, false);
  assert.deepEqual(capture.card.actionResolution.inventoryChanges, []);
}

test('零成本入口必须同时满足程序入场动作、明确非续写、层内回合零，不能仅按观察措辞豁免', () => {
  assert.equal(isEntryObservation({ actionText: ENTRY_OBSERVATION_ACTION, context: entryContext() }), true);
  for (const value of [
    { actionText: '观察墙面', context: entryContext() },
    { actionText: ENTRY_OBSERVATION_ACTION, context: { ...entryContext(), isContinuation: true } },
    { actionText: ENTRY_OBSERVATION_ACTION, context: { inventory: [], levelTurn: 0 } },
    { actionText: ENTRY_OBSERVATION_ACTION, context: { ...entryContext(), levelTurn: 1 } },
    { actionText: ENTRY_OBSERVATION_ACTION, context: { ...entryContext(), levelTurn: '0' } },
  ]) assert.equal(isEntryObservation(value), false);
});

test('真实C-770/37/0实际card、主writer、最终审校均在生成前收到零成本，原始来源不改', async () => {
  const beforeSources = await sourceBytes();
  for (const slug of ['level-c-770', 'level-37', 'level-0']) {
    const level = realLevel(slug); const before = structuredClone(level); const captures = [];
    await captureGenerator(captures)({ level, actionText: ENTRY_OBSERVATION_ACTION, context: entryContext() });
    assertEntryInputs(captures[0]);
    assert.deepEqual(level, before);
    const continuation = buildSceneCardFromContext({ level, actionText: ENTRY_OBSERVATION_ACTION,
      context: { ...entryContext(), isContinuation: true } });
    assert.deepEqual(continuation.authorizedEffects, normalObservation);
    assert.match(continuation.authorizedConsequence, /花费了这段时间/u);
    const normalReview = createSourceSemanticReviewPlan(continuation, '隔离同层观察状态检查。');
    assert.deepEqual(normalReview.action.authorizedEffects, normalObservation);
    assert.match(normalReview.state.cost, /花费了这段时间/u);
  }
  assert.deepEqual(await sourceBytes(), beforeSources);
});

test('仅作者精确空入场摘要省略，实际来源发现、失败及有内容的后果不丢失', async () => {
  const beforeSources = await sourceBytes(); const beforeMemory = await memoryBytes();
  const level = realLevel('level-c-770'); const beforeLevel = structuredClone(level); const captures = [];
  const context = { ...entryContext(), isContinuation: true, levelTurn: 1 };
  await captureGenerator(captures)({ level, actionText: '观察瓷砖', context });
  const observed = captures.at(-1);
  assert.match(observed.card.result, /^已看清[^：]+：.+/u, '真实来源适配器给出带发现的观察结果');
  assert.ok(observed.prompt.includes(`结果：${observed.card.result}`));
  assert.equal(observed.review.action.result, observed.card.result);
  assert.ok(observed.task.user.includes(`已选行动与叙述职责（不是身体能力或世界禁令，不写入人物意识）：${JSON.stringify(observed.review.action)}`));

  await captureGenerator(captures)({ level, actionText: '观察瓷砖', context,
    turnContract: { actionResolution: { authorized: false, failureReason: '本次观察未能确认瓷砖的接缝。' } } });
  const failed = captures.at(-1);
  assert.equal(failed.card.actionResolution.authorized, false);
  assert.equal(failed.card.result, '本次观察未能确认瓷砖的接缝。');
  assert.ok(failed.prompt.includes(`结果：${failed.card.result}`));
  assert.ok(failed.prompt.includes(`已结算后果：${failed.card.authorizedConsequence}`));
  assert.equal(failed.review.action.authorizedConsequence, failed.card.authorizedConsequence);
  assert.ok(failed.task.user.includes(`已选行动与叙述职责（不是身体能力或世界禁令，不写入人物意识）：${JSON.stringify(failed.review.action)}`));

  // This diagnostic card variant checks exact-match projection only. Its
  // nonempty suffix is the actual adapter result, not a new invented event;
  // it never enters a player state or claims a literary acceptance.
  const qualified = { ...observed.card, isFirstEntry: true,
    authorizedConsequence: `${ENTRY_OBSERVATION_CONSEQUENCE}；${observed.card.result}`,
    previousContext: `${ENTRY_OBSERVATION_CONSEQUENCE}；${observed.card.result}` };
  const before = structuredClone(qualified); const prompt = buildSingleScenePrompt(qualified);
  assert.ok(prompt.includes(`已结算后果：${qualified.authorizedConsequence}`));
  assert.deepEqual(qualified, before);
  assert.deepEqual(level, beforeLevel); assert.deepEqual(await sourceBytes(), beforeSources);
  assert.deepEqual(await memoryBytes(), beforeMemory);
});

test('入口mechanics不掷事件、不变压力/安静连击/旧伏笔；同层同名观察仍正常掷事件与推进', t => {
  const level = realLevel('level-c-770');
  const meters = { noiseLevel: 72, exposure: 63, entityAwareness: 84, consecutiveQuiet: 2,
    consecutiveExposed: 3, unresolvedHooks: [{ summary: '墙面原有的问题', ttl: 4, fromTurn: 2 }] };
  const before = structuredClone(meters);
  const random = t.mock.method(crypto, 'randomInt', () => 0);
  const entry = resolveTurnMechanics({ level, context: entryContext(), actionText: ENTRY_OBSERVATION_ACTION,
    levelTurn: 0, prevMeters: meters });
  assert.equal(random.mock.callCount(), 0);
  assert.deepEqual(entry.updatedMeters, before); assert.notEqual(entry.updatedMeters, meters);
  assert.deepEqual(entry.turnEvents, []); assert.equal(entry.eventConstraint, '');
  const entryCard = buildSceneCardFromContext({ level, context: entryContext(), actionText: ENTRY_OBSERVATION_ACTION,
    turnContract: entry.turnContract, eventConstraint: entry.eventConstraint });
  assert.deepEqual(entryCard.authorizedEffects, zero);
  const continued = resolveTurnMechanics({ level, context: { ...entryContext(), isContinuation: true },
    actionText: ENTRY_OBSERVATION_ACTION, levelTurn: 0, prevMeters: meters });
  assert.ok(random.mock.callCount() > 0, '普通观察仍经过实际rollTurnEvents');
  assert.notDeepEqual(continued.updatedMeters, before);
  assert.ok(continued.turnEvents.some(event => event.type === 'HOOK_RESOLVE'));
  assert.deepEqual(meters, before);
});

test('实际makeScene入场不衰减TTL/登记新伏笔，不通过审后改effects实现零成本；普通观察无事件时仍20分钟和-1', async t => {
  // This test compares entry identity with an ordinary no-event action. A
  // separate random=0 test above proves ordinary actions still roll events.
  t.mock.method(crypto, 'randomInt', () => 999);
  const beforeMemory = await memoryBytes(); const level = realLevel('level-37'); const captures = [];
  const meters = { ...structuredClone(INITIAL_METERS), noiseLevel: 12, consecutiveQuiet: 2,
    unresolvedHooks: [{ summary: '上一行动留存的参照', ttl: 3 }] };
  const entry = await __debugMakeScene({ level, runId: 'isolated-entry-authority', turnCount: 8, levelTurn: 0,
    actionText: ENTRY_OBSERVATION_ACTION, context: entryContext(), prevMeters: meters,
    recordMemory: false, sceneGenerator: captureGenerator(captures) });
  assertEntryInputs(captures[0]);
  assert.deepEqual(entry.effects, zero); assert.equal(entry.timeAdvanceMinutes, 0);
  assert.equal(entry.actionFeedback.time.value, 0);
  assert.deepEqual(entry.gameMeters, meters); assert.deepEqual(entry.turnEvents, []);
  assert.equal(entry.textQuality.passed, false, '诊断替代输出不能冒充文学通过');
  const continued = await __debugMakeScene({ level, runId: 'isolated-entry-authority', turnCount: 0, levelTurn: 0,
    actionText: ENTRY_OBSERVATION_ACTION, context: { ...entryContext(), isContinuation: true, levelTurn: 1 },
    prevMeters: INITIAL_METERS, recordMemory: false, sceneGenerator: captureGenerator(captures) });
  assert.equal(captures.at(-1).context.levelTurn, 1, '保留原continuation已完成回合+1的上下文语义');
  assert.deepEqual(continued.effects, normalObservation); assert.equal(continued.timeAdvanceMinutes, 20);
  assert.equal(continued.gameMeters.consecutiveQuiet, 1);
  const wrongTurn = await __debugMakeScene({ level, runId: 'isolated-nonzero-entry', turnCount: 4, levelTurn: 4,
    actionText: ENTRY_OBSERVATION_ACTION, context: entryContext(), prevMeters: INITIAL_METERS,
    recordMemory: false, sceneGenerator: captureGenerator(captures) });
  assert.equal(captures.at(-1).context.levelTurn, 4);
  assert.deepEqual(wrongTurn.effects, normalObservation); assert.equal(wrongTurn.timeAdvanceMinutes, 20);
  assert.deepEqual(await memoryBytes(), beforeMemory);
});

for (const streaming of [false, true]) {
  test(`${streaming ? '流式' : '普通'}实际start经内部真实来源provider建立零成本开场，meta/正文/player一致且不写缓存`, async () => {
    const beforeMemory = await memoryBytes(); const beforeSources = await sourceBytes();
    const level = realLevel('level-c-770'); const captures = []; const events = [];
    let provided = 0;
    const options = { recordMemory: false, skipImages: true,
      openingLevelProvider: async () => { provided++; return level; }, sceneGenerator: captureGenerator(captures) };
    let result;
    if (streaming) {
      await startRunStreaming((event, data) => events.push({ event, data }), options);
      result = events.find(({ event }) => event === 'complete').data;
    } else result = await startRun(options);
    assert.equal(provided, 1); assert.equal(captures.length, 1); assertEntryInputs(captures[0]);
    assert.deepEqual(result.player, startingPlayer); assert.deepEqual(result.currentScene.effects, zero);
    assert.equal(result.currentScene.timeAdvanceMinutes, 0); assert.equal(result.elapsedMinutes, 0);
    assert.equal(result.turnCount, 0); assert.equal(result.levelTurn, 0);
    assert.deepEqual(result.gameMeters, INITIAL_METERS); assert.deepEqual(result.turnEvents, []);
    assert.equal(result.currentScene.actionText, ENTRY_OBSERVATION_ACTION);
    if (streaming) {
      const meta = events.find(({ event }) => event === 'meta').data;
      assert.equal(meta.currentScene.timeAdvanceMinutes, 0);
      assert.deepEqual(meta.currentScene.effects, zero);
      assert.deepEqual(meta.player, result.player);
    }
    assert.deepEqual(await memoryBytes(), beforeMemory); assert.deepEqual(await sourceBytes(), beforeSources);
  });

  test(`${streaming ? '流式' : '普通'}实际pending entry保存既有player与零scene.effects一致，不增回合、时间或开场事件`, async () => {
    const beforeMemory = await memoryBytes(); const captures = []; const level = realLevel('level-37');
    const state = withPendingTransition(); state.pendingTransition.toLevel = level;
    const before = structuredClone(state);
    const options = { recordMemory: false, skipImages: true, generationOperationId: 'isolated-authority-entry',
      levelLoader: async slug => { assert.equal(slug, 'level-37'); return level; }, sceneGenerator: captureGenerator(captures) };
    const result = streaming ? await enterPendingTransitionStreaming(state, () => {}, options)
      : await enterPendingTransition(state, options);
    assertEntryInputs(captures[0]);
    assert.deepEqual(result.player, before.player); assert.deepEqual(result.currentScene.effects, zero);
    assert.equal(result.currentScene.timeAdvanceMinutes, 0); assert.equal(result.elapsedMinutes, before.elapsedMinutes);
    assert.equal(result.turnCount, before.turnCount); assert.equal(result.levelTurn, 0);
    assert.deepEqual(result.gameMeters, INITIAL_METERS); assert.deepEqual(result.turnEvents, []);
    assert.deepEqual(result.history, before.history); assert.deepEqual(result.inventory, before.inventory);
    assert.deepEqual(state, before); assert.deepEqual(await memoryBytes(), beforeMemory);
  });
}

test('流式显式levelSlug只用内部source loader，且仍经同一零成本入口权威', async () => {
  const beforeMemory = await memoryBytes(); const captures = []; const events = [];
  let loaded = 0;
  await startRunStreaming((event, data) => events.push({ event, data }), { levelSlug: 'level-37',
    recordMemory: false, skipImages: true, sceneGenerator: captureGenerator(captures),
    openingLevelProvider: async () => assert.fail('显式levelSlug不调用随机provider'),
    levelLoader: async (slug, options) => {
      loaded++; assert.equal(slug, 'level-37'); assert.equal(options.fetchSupplementary, false); return realLevel(slug);
    } });
  assert.equal(loaded, 1); assertEntryInputs(captures[0]);
  const complete = events.find(({ event }) => event === 'complete').data;
  assert.deepEqual(complete.currentScene.effects, zero); assert.equal(complete.currentScene.timeAdvanceMinutes, 0);
  assert.deepEqual(await memoryBytes(), beforeMemory);
});

for (const streaming of [false, true]) {
  const invoke = options => streaming ? startRunStreaming(() => {}, options) : startRun(options);
  const mode = streaming ? '流式' : '普通';

  test(`${mode}随机首层必须先持久化选层回调，再进入任何场景生成`, async () => {
    const beforeMemory = await memoryBytes(); const order = []; const captures = [];
    await invoke({ recordMemory: false, skipImages: true,
      openingLevelProvider: async () => { order.push('random'); return realLevel('level-c-770'); },
      onLevelSelected: async level => {
        assert.equal(level.slug, 'level-c-770'); assert.equal(captures.length, 0);
        order.push('pin-start'); await Promise.resolve(); order.push('pin-durable');
      },
      sceneGenerator: async args => {
        order.push('generate'); return captureGenerator(captures)(args);
      },
    });
    assert.deepEqual(order, ['random', 'pin-start', 'pin-durable', 'generate']);
    assertEntryInputs(captures[0]); assert.deepEqual(await memoryBytes(), beforeMemory);
  });

  test(`${mode}已固定的首层只经可信loader恢复，不重新抽层，仍在生成前确认pin`, async () => {
    const beforeMemory = await memoryBytes(); const order = []; const captures = [];
    await invoke({ levelSlug: 'level-37', recordMemory: false, skipImages: true,
      openingLevelProvider: async () => assert.fail('恢复相同开局不得重新抽层'),
      levelLoader: async slug => { assert.equal(slug, 'level-37'); order.push('load'); return realLevel(slug); },
      onLevelSelected: async level => { assert.equal(level.slug, 'level-37'); order.push('pin'); },
      sceneGenerator: async args => { order.push('generate'); return captureGenerator(captures)(args); },
    });
    assert.deepEqual(order, ['load', 'pin', 'generate']); assertEntryInputs(captures[0]);
    assert.deepEqual(await memoryBytes(), beforeMemory);
  });

  test(`${mode}选层持久化失败或pin期间取消，必须零生成且不记入实际玩家缓存`, async () => {
    const beforeMemory = await memoryBytes(); const beforeSources = await sourceBytes();
    for (const abort of [false, true]) {
      const controller = new AbortController(); let generated = 0; let pinned = 0;
      await assert.rejects(invoke({ recordMemory: false, skipImages: true, signal: controller.signal,
        openingLevelProvider: async () => realLevel('level-c-770'),
        onLevelSelected: async () => {
          pinned++;
          if (abort) controller.abort(new Error('isolated_pin_cancelled'));
          else throw new Error('isolated_pin_write_failed');
        },
        sceneGenerator: async () => { generated++; assert.fail('没有可靠pin不能开始模型生成'); },
      }), error => abort ? /abort|cancel/iu.test(`${error.name} ${error.message}`)
        : error.message === 'isolated_pin_write_failed');
      assert.equal(pinned, 1); assert.equal(generated, 0);
    }
    assert.deepEqual(await memoryBytes(), beforeMemory); assert.deepEqual(await sourceBytes(), beforeSources);
  });

  test(`${mode}可信loader返回另一层时先拒绝，不能固定错误身份或生成正文`, async () => {
    const beforeMemory = await memoryBytes(); let pinned = 0; let generated = 0;
    await assert.rejects(invoke({ levelSlug: 'level-37', recordMemory: false, skipImages: true,
      openingLevelProvider: async () => assert.fail('指定固定层不得走随机入口'),
      levelLoader: async () => realLevel('level-c-770'),
      onLevelSelected: async () => { pinned++; },
      sceneGenerator: async () => { generated++; assert.fail('层级身份不符不能生成'); },
    }), /opening_level_identity_mismatch/u);
    assert.equal(pinned, 0); assert.equal(generated, 0); assert.deepEqual(await memoryBytes(), beforeMemory);
  });
}
