import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareTurnCommit, prepareTransitionCommit, assertOpeningCandidate, verifyTurnPublicationText, requestCandidateImages, IMAGE_RESPONSE_TRANSPORT_LIMIT_MS,
  createPendingTransitionEntry, loadPendingTransitionEntry, storePendingTransitionEntry,
  removePendingTransitionEntry, pendingTransitionEntryMatches } from '../src/turn-commit.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION,
  SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../src/content-contract.js';
import { proposeCharacterMemories as proposeReviewedMemories, LIVE_CHARACTER_MEMORY_POLICY,
  characterMemoryReviewInput, decodeCharacterMemoryDecision } from '../server/narrative/character-memory.js';
import { hasCurrentSceneTextApproval, resolvePendingTransition } from '../src/gameState.js';
import { pendingActionBaseKey } from '../src/pending-action.js';
import { GENERATION_LIMITS } from '../server/generation-budget.js';
const proposeCharacterMemories = (body, person) => proposeReviewedMemories(body, person,
  decodeCharacterMemoryDecision(characterMemoryReviewInput(body, person), 'new'));

const candidate = () => ({ runId: 'new-run', currentLevel: { slug: 'level-37' }, currentScene: { narrative: '白砖旁有水。', sceneImages: [] }, turnCount: 1,
  player: { hp: 98 }, logs: [{ type: 'scene', levelSlug: 'level-37', scene: { narrative: '白砖旁有水。' } }] });
const certified = (scene) => [0, 1, 2].map((id) => ({ id: String(id), promptSlot:id, assetHash:String(id+1).repeat(64), url: `/image/${id}`, qualityVerified: true,
  qualityVersion: SCENE_IMAGE_QUALITY_VERSION, visualReviewStatus: 'joint-reviewed', semanticReviewRequired: false,
  semanticContractDigest: 'route', finalTextDigest: 'text', finalTextFingerprint: sceneTextFingerprint(scene) }));
const approvedText = scene => ({ ...scene, textContractVersion: SCENE_TEXT_CONTRACT_VERSION,
  textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
    sourceReview: { completed: true, progressReviewCompleted: true,
      narrativeSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64) } } });

test('开局提交前拒绝层级、操作、旧审查和长度错配，不将候选提前变为存档', () => {
  const next = { ...candidate(), turnCount: 0, levelTurn: 0 };
  next.currentScene = approvedText({ ...next.currentScene, narrative: '白砖旁有水。'.repeat(105), generationOperationId: 'opening-operation' });
  const binding = { operationId: 'opening-operation', levelSlug: next.currentLevel.slug };
  assert.equal(assertOpeningCandidate(next, binding), next);
  for (const broken of [
    { ...next, currentLevel: { slug: 'level-other' } }, { ...next, turnCount: 1 },
    { ...next, currentScene: { ...next.currentScene, generationOperationId: 'other-operation' } },
    { ...next, currentScene: { ...next.currentScene, textContractVersion: SCENE_TEXT_CONTRACT_VERSION - 1 } },
    { ...next, currentScene: { ...next.currentScene, narrative: '不够长。' } },
  ]) assert.throws(() => assertOpeningCandidate(broken, binding), { code: 'OPENING_COMMIT_INVALID' });
});

test('新回合只能使用这篇正文的终审凭据，换一句话也不能借用旧凭据', async () => {
  const narrative = '白砖旁有水。'.repeat(105);
  const scene = approvedText({ narrative, generationOperationId: 'same-op' });
  scene.textQuality.sourceReview.narrativeSha256 = createHash('sha256').update(narrative).digest('hex');
  await verifyTurnPublicationText(scene, 'same-op');
  await assert.rejects(verifyTurnPublicationText({ ...scene, narrative: narrative + '加了一句。' }, 'same-op'),
    { code: 'TURN_TEXT_BINDING_INVALID' });
  await assert.rejects(verifyTurnPublicationText(scene, 'different-op'), { code: 'TURN_TEXT_BINDING_INVALID' });
});

test('限额内可用正文按本次动作和层级正常提交，不能借用审稿凭据或把旧稿当新正文', async () => {
  const narrative = '房间里还亮着灯，白光不曾闪动。'.repeat(43);
  const operationId = 'isolated-playable'; const levelSlug = 'level-37';
  const currentScene = { narrative, generationOperationId: operationId, textContractVersion: SCENE_TEXT_CONTRACT_VERSION,
    textQuality: { passed: false }, playableText: { version: 1, mode: 'budget-best', kind: 'start', operationId, levelSlug,
      narrativeSha256: createHash('sha256').update(narrative).digest('hex') } };
  const opening = { ...candidate(), currentScene, levelTurn: 0, turnCount: 0 };
  assert.equal(hasCurrentSceneTextApproval(currentScene), false);
  assert.equal(assertOpeningCandidate(opening, { operationId, levelSlug }), opening);
  const binding = { kind: 'start', levelSlug };
  await verifyTurnPublicationText(currentScene, operationId, undefined, binding);
  for (const [scene, identity] of [
    [{ ...currentScene, narrative: narrative + '另一句话。' }, binding],
    [{ ...currentScene, characterMemoryProposal: {} }, binding],
    [currentScene, { ...binding, levelSlug: 'level-0' }],
    [currentScene, { ...binding, kind: 'transition' }],
    [currentScene, {}],
  ]) await assert.rejects(verifyTurnPublicationText(scene, operationId, undefined, identity), { code: 'TURN_TEXT_BINDING_INVALID' });
});

test('图片传输不早于原操作总时限断开，无效回包不可拿去重复生图', async () => {
  assert.equal(IMAGE_RESPONSE_TRANSPORT_LIMIT_MS, GENERATION_LIMITS.totalMs + 15000);
  await assert.rejects(requestCandidateImages(candidate(), { operationId: 'same-original',
    fetchImpl: async () => ({ ok: true, json: async () => { throw new Error('truncated'); } }) }),
  { retryable: false });
});

test('原结果找回发送两个严格请求头，只读回包拒绝也不自动再次取图或生成', async () => {
  const next = candidate(); const original = structuredClone(next); let calls = 0;
  await assert.rejects(prepareTurnCommit(next, { operationId: 'same-original', readOnly: true,
    fetchImages: (value, opts) => requestCandidateImages(value, { ...opts, fetchImpl: async (url, request) => {
      calls++;
      assert.equal(url, '/api/images/regenerate-scene');
      assert.equal(request.headers['X-Generation-Operation'], 'same-original');
      assert.equal(request.headers['X-Require-Existing-Generation'], '1');
      assert.equal(request.headers['X-Read-Only-Generation-Result'], '1');
      return new Response(JSON.stringify({ error: 'image_retained_result_unavailable', retryable: true }), { status: 409 });
    } }), wait: () => assert.fail('read-only replay is never automatically retried') }),
  { code: 'image_retained_result_unavailable', retryable: false });
  assert.equal(calls, 1);
  assert.deepEqual(next, original);
  const result = await prepareTurnCommit(next, { operationId: 'same-original', readOnly: true,
    fetchImages: (_value, { readOnly }) => { assert.equal(readOnly, true); return certified(next.currentScene); } });
  assert.equal(result.currentScene.sceneImages.length, 3);
});

test('图片传输网络中断用可读原因和非自动重试状态，用户取消仍按原取消传播', async () => {
  const next = candidate(); const options = { operationId: 'same-original' };
  for (const fetchImpl of [async () => { throw new TypeError('network error'); },
    async () => ({ ok: true, json: async () => { throw new TypeError('response reset'); } })]) {
    await assert.rejects(requestCandidateImages(next, { ...options, fetchImpl }),
      { code: 'IMAGE_TRANSPORT_INTERRUPTED', retryable: false });
  }
  const abort = new AbortController(); const reason = new Error('cancelled by user');
  await assert.rejects(requestCandidateImages(next, { ...options, signal: abort.signal, fetchImpl: async () => {
    abort.abort(reason); throw new TypeError('aborted');
  } }), error => error === reason);
});

test('现实往事只跟随整回合成功提交；合格正文、失败配图和中间回调不提前写人物事实', async () => {
  const next = candidate();
  next.characterMemories = [];
  next.currentScene.narrative = '我想起切入前，加班回家时总在楼下买一份便当。';
  next.currentScene.characterMemoryProposal = proposeCharacterMemories(next.currentScene.narrative,
    { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] });
  const before = structuredClone(next);
  await assert.rejects(prepareTurnCommit(next, { operationId: 'memory-op', fetchImages: async () => {
    throw Object.assign(new Error('图片失败'), { retryable: false }); } }), /图片失败/u);
  assert.deepEqual(next, before);
  const result = await prepareTurnCommit(next, { operationId: 'memory-op',
    onSceneReady: () => assert.deepEqual(next.characterMemories, []),
    fetchImages: async value => certified(value.currentScene) });
  assert.deepEqual(next, before);
  assert.deepEqual(result.characterMemories, [{ id: 'M1', text: next.currentScene.narrative }]);
  assert.equal(result.currentScene.narrative, next.currentScene.narrative);
});

test('换层预览沿用刚写出的往事，但只在真正进入目的层时追加该层的新往事', async () => {
  const next = candidate(); next.characterMemories = [];
  const first = '我想起切入前，加班后的公交总很拥挤。';
  const second = '我记得现实里，下雨时办公室门口总放着一排伞。';
  next.currentScene.narrative = first;
  next.currentScene.characterMemoryProposal = proposeCharacterMemories(first,
    { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] });
  const firstKnown = [{ id: 'M1', text: first }];
  const nextScene = approvedText({ narrative: second,
    characterMemoryProposal: proposeCharacterMemories(second, { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: firstKnown }) });
  next.pendingTransition = { toLevel: { slug: 'next-level' }, nextScene: { ...nextScene, sceneImages: certified(nextScene) } };
  const before = structuredClone(next);
  const prepared = await prepareTurnCommit(next, { operationId: 'memory-transition', fetchImages: async value => certified(value.currentScene) });
  assert.deepEqual(prepared.characterMemories, firstKnown);
  assert.deepEqual(next, before);
  const entered = resolvePendingTransition(prepared);
  assert.deepEqual(entered.characterMemories, [...firstKnown, { id: 'M2', text: second }]);
  assert.equal(entered.pendingTransition, null);
  assert.deepEqual(prepared.characterMemories, firstKnown);
});

test('目的层旧提议失配不阻止当前成功行动提交；真正进入仍不可沿用失配提议', async () => {
  const next = candidate();
  next.characterMemories = [{ id: 'M1', text: '我想起现实里，下班以后常去街边买晚饭。' }];
  const body = '我记得切入前，同事喜欢在午休时打盹。';
  next.pendingTransition = { toLevel: { slug: 'next-level' }, nextScene: { narrative: body,
    characterMemoryProposal: proposeCharacterMemories(body, { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] }) } };
  let imageRequests = 0;
  const prepared = await prepareTurnCommit(next, { operationId: 'invalid-memory-base', fetchImages: async value => {
    imageRequests++; assert.equal(value.currentLevel.slug, 'level-37'); return certified(value.currentScene); } });
  assert.equal(imageRequests, 1);
  assert.deepEqual(prepared.characterMemories, next.characterMemories);
  assert.deepEqual(prepared.pendingTransition, next.pendingTransition);
  assert.equal(resolvePendingTransition(prepared), prepared);
});

test('三图失败时候选及原进度不变，不提交已结算人物/正文', async () => {
  const next = candidate();
  const before = structuredClone(next);
  await assert.rejects(prepareTurnCommit(next, { operationId: 'same-action', fetchImages: async () => {
    throw Object.assign(new Error('图像审核未过'), { retryable: false }); } }), /图像审核未过/u);
  assert.deepEqual(next, before);
  await assert.rejects(prepareTurnCommit(next, { operationId: 'same-action', fetchImages: async () => certified(next.currentScene).slice(0, 2) }), /三张合格/u);
  assert.deepEqual(next, before);
});

test('未明确允许重试的错误不自动继续取图', async () => {
  const next = candidate(); let calls = 0;
  await assert.rejects(prepareTurnCommit(next, { operationId: 'same-action', wait: async () => {},
    fetchImages: async () => { calls++; throw new Error('连接意外结束'); } }), /连接意外结束/u);
  assert.equal(calls, 1);
  assert.deepEqual(next.currentScene.sceneImages, []);
});

test('补图保留同一预算身份，成功后一次性返回合格存档并同步日志', async () => {
  const next = candidate();
  let attempts = 0;
  const result = await prepareTurnCommit(next, { operationId: 'same-action', wait: async () => {},
    fetchImages: async (value, options) => {
      assert.equal(options.operationId, 'same-action');
      assert.equal(value.generationAttempt, attempts);
      if (++attempts === 1) throw Object.assign(new Error('暂时不可用'), { retryable: true });
      return certified(value.currentScene);
    } });
  assert.equal(attempts, 2);
  assert.equal(next.currentScene.sceneImages.length, 0);
  assert.equal(result.currentScene.sceneImages.length, 3);
  assert.deepEqual(result.logs[0].scene, result.currentScene);
  assert.equal(result.currentScene.imageGenerationOperationId, 'same-action');
});

test('当前行动不再请求第二组目标图；未进入的旧预览失败不能撤回当前；取消不触发新尝试', async () => {
  const next = { ...candidate(), pendingTransition: { toLevel: { slug: 'level-0' }, nextScene: { narrative: '黄墙。', sceneImages: [] } } };
  let calls = 0;
  const committed = await prepareTurnCommit(next, { operationId: 'same-action', fetchImages: async (value) => {
    calls++;
    if (value.currentLevel.slug === 'level-0') throw Object.assign(new Error('下一层图未过'), { retryable: false });
    return certified(value.currentScene);
  } });
  assert.equal(calls, 1);
  assert.equal(committed.currentScene.sceneImages.length, 3);
  assert.equal(committed.pendingTransition.nextScene.sceneImages.length, 0);
  assert.equal(next.currentScene.sceneImages.length, 0);
  const controller = new AbortController(); controller.abort();
  calls = 0;
  await assert.rejects(prepareTurnCommit(candidate(), { operationId: 'same-action', signal: controller.signal,
    fetchImages: async () => { calls++; } }), /abort/iu);
  assert.equal(calls, 0);
});

test('图片请求传正文同一operation并合并用户取消信号', async () => {
  const controller = new AbortController();
  await requestCandidateImages(candidate(), { operationId: 'same-action', signal: controller.signal,
    fetchImpl: async (url, options) => {
      assert.equal(url, '/api/images/regenerate-scene');
      assert.equal(options.headers['X-Generation-Operation'], 'same-action');
      assert.equal(options.headers['X-Require-Existing-Generation'], '1');
      controller.abort();
      assert.equal(options.signal.aborted, true);
      return { ok: false, json: async () => ({ error: 'GENERATION_BUDGET_EXHAUSTED', retryable: false }) };
    } }).then(() => assert.fail('expected error'), (error) => assert.equal(error.retryable, false));
});

test('第五次质量未过不提前放弃剩余预算，第六次完成仍是同一操作且不改旧候选', async () => {
  const next = candidate(); let attempts = 0;
  const result = await prepareTurnCommit(next, { operationId: 'same-remaining-budget', wait: async () => {},
    fetchImages: async (value, options) => {
      assert.equal(options.operationId, 'same-remaining-budget');
      if (++attempts < 6) throw Object.assign(new Error('只缺一个镜头'), { retryable: true });
      return certified(value.currentScene);
    } });
  assert.equal(attempts, 6); assert.equal(result.currentScene.sceneImages.length, 3);
  assert.equal(next.currentScene.sceneImages.length, 0);
  await assert.rejects(prepareTurnCommit(next, { operationId: 'invalid-bound', maxAttempts: 13, fetchImages: async () => [] }), /次数无效/u);
});

function pendingEntryBase() {
  return { ...candidate(), levelTurn: 6, turnCount: 9, characterMemories: [],
    inventory: [{ name: '水瓶', qty: 1 }], history: [{ action: '沿旧层护栏向前移动', levelSlug: 'level-37' }],
    pendingTransition: { version: 2, fromLevel: { slug: 'level-37' }, toLevel: { slug: 'level-0' },
      awaitingEntry: true, transitionHint: '已确认路径。', nextTransitionWindow: { soft: 4, hard: 8 } } };
}

function entryCandidate(base, operationId = 'entry-operation') {
  const scene = approvedText({ narrative: '新层的灯照着黄色墙面。', actionText: '观察切入后的当前环境',
    sceneImages: [], generationOperationId: operationId });
  return { ...structuredClone(base), currentLevel: { slug: 'level-0' }, currentScene: scene,
    levelTurn: 0, pendingTransition: null,
    logs: [...structuredClone(base.logs), { type: 'scene', levelSlug: 'level-0', scene }] };
}

const memoryStorage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
};

test('bodyless目标不占当前图预算；当前往事和人物效果可先完整提交', async () => {
  const value = pendingEntryBase();
  value.currentScene.narrative = '我想起现实里，下班后常在街角买一份便当。';
  value.currentScene.characterMemoryProposal = proposeCharacterMemories(value.currentScene.narrative,
    { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] });
  const before = structuredClone(value); let calls = 0;
  const committed = await prepareTurnCommit(value, { operationId: 'old-level-action', fetchImages: async scene => {
    calls++; assert.equal(scene.currentLevel.slug, 'level-37'); return certified(scene.currentScene);
  } });
  assert.equal(calls, 1); assert.deepEqual(value, before);
  assert.deepEqual(committed.characterMemories, [{ id: 'M1', text: value.currentScene.narrative }]);
  assert.equal(committed.currentLevel.slug, 'level-37');
  assert.equal(committed.pendingTransition.awaitingEntry, true);
  assert.equal(committed.pendingTransition.nextScene, undefined);
});

test('目标正文和三图完整后才返回切层提交；失败、取消不动已成功上一行动', async () => {
  const base = pendingEntryBase(); const target = entryCandidate(base);
  const beforeBase = structuredClone(base); const beforeTarget = structuredClone(target);
  let calls = 0;
  await assert.rejects(prepareTransitionCommit(base, target, { operationId: 'entry-operation', fetchImages: async value => {
    calls++; assert.equal(value.currentLevel.slug, 'level-0');
    throw Object.assign(new Error('目标层图片未通过'), { retryable: false });
  } }), /目标层图片未通过/u);
  assert.equal(calls, 1); assert.deepEqual(base, beforeBase); assert.deepEqual(target, beforeTarget);
  const aborted = new AbortController(); aborted.abort(); calls = 0;
  await assert.rejects(prepareTransitionCommit(base, target, { operationId: 'entry-operation', signal: aborted.signal,
    fetchImages: async () => { calls++; return []; } }), /abort/iu);
  assert.equal(calls, 0); assert.deepEqual(base, beforeBase);
  const committed = await prepareTransitionCommit(base, target, { operationId: 'entry-operation', fetchImages: async value => {
    assert.equal(value.currentLevel.slug, 'level-0'); return certified(value.currentScene);
  } });
  assert.equal(committed.currentLevel.slug, 'level-0'); assert.equal(committed.levelTurn, 0);
  assert.equal(committed.turnCount, 9); assert.equal(committed.pendingTransition, null);
  assert.deepEqual(committed.player, base.player); assert.deepEqual(committed.inventory, base.inventory);
  assert.deepEqual(committed.history, base.history); assert.equal(committed.currentScene.sceneImages.length, 3);
  assert.deepEqual(base, beforeBase); assert.deepEqual(target, beforeTarget);
});

test('目标层新增往事只随目标三图提交一次，暂存仍留原往事基线供恢复', async () => {
  const base = pendingEntryBase(); const target = entryCandidate(base);
  const memory = '我记得现实里，办公室窗边总晾着同事忘拿的雨伞。';
  target.currentScene.narrative = memory;
  target.currentScene.characterMemoryProposal = proposeCharacterMemories(memory,
    { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] });
  let stagedScene = null;
  const committed = await prepareTransitionCommit(base, target, { operationId: 'entry-operation',
    onSceneReady: scene => { stagedScene = scene; assert.deepEqual(target.characterMemories, []); },
    fetchImages: async value => certified(value.currentScene) });
  assert.deepEqual(base.characterMemories, []); assert.deepEqual(target.characterMemories, []);
  assert.deepEqual(committed.characterMemories, [{ id: 'M1', text: memory }]);
  const restoredCandidate = { ...target, currentScene: stagedScene };
  const restored = await prepareTransitionCommit(base, restoredCandidate, { operationId: 'entry-operation',
    fetchImages: async () => assert.fail('已认证三图不得重开图请求') });
  assert.deepEqual(restored.characterMemories, [{ id: 'M1', text: memory }]);
});

test('目标结果不匹配、重置角色或跳过当前文字审校，先拦截且不消耗图预算', async () => {
  const base = pendingEntryBase(); base.characterMemories = [{ id: 'M1', text: '我想起现实里，雨天常迟到。' }];
  const target = entryCandidate(base);
  const mutations = [
    value => { value.runId = 'new-run-reset'; }, value => { value.currentLevel.slug = 'wrong-level'; },
    value => { value.turnCount++; }, value => { value.levelTurn = 1; },
    value => { value.pendingTransition = base.pendingTransition; }, value => { value.player.hp = 100; },
    value => { value.inventory = []; }, value => { value.characterMemories = []; },
    value => { value.elapsedMinutes = 25; }, value => { value.telemetry = { turns: 10 }; },
    value => { value.discovered = { items: ['新物品'] }; },
    value => { value.history = []; }, value => { value.logs = []; },
    value => { value.currentScene.textContractVersion--; },
    value => { value.currentScene.textQuality.sourceReview.completed = false; },
    value => { value.currentScene.actionText = ''; },
    value => { value.currentScene.generationOperationId = 'old-action-operation'; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(target); mutate(value); let calls = 0;
    await assert.rejects(prepareTransitionCommit(base, value, { operationId: 'entry-operation',
      fetchImages: async () => { calls++; return []; } }), /原进度不一致/u);
    assert.equal(calls, 0);
  }
});

test('entry预算身份在发出请求前独立暂存；失败/取消/重载仍沿用原operation与候选', async () => {
  const base = pendingEntryBase(); const before = structuredClone(base); const storage = memoryStorage();
  const started = createPendingTransitionEntry(base, 'entry-one');
  assert.equal(started.candidate, null); assert.equal(storePendingTransitionEntry(started, storage), true);
  const reloaded = loadPendingTransitionEntry(structuredClone(base), storage);
  assert.equal(reloaded.operationId, 'entry-one'); assert.equal(reloaded.candidate, null);
  const candidate = entryCandidate(base, 'entry-one');
  const complete = createPendingTransitionEntry(base, reloaded.operationId, candidate);
  assert.equal(storePendingTransitionEntry(complete, storage), true);
  await assert.rejects(prepareTransitionCommit(base, candidate, { operationId: 'entry-one', fetchImages: async () => {
    throw Object.assign(new Error('图片未通过'), { retryable: false });
  } }), /图片未通过/u);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(prepareTransitionCommit(base, candidate, { operationId: 'entry-one', signal: cancelled.signal,
    fetchImages: async () => assert.fail('取消后不应重试') }), /abort/iu);
  const retained = loadPendingTransitionEntry(base, storage);
  assert.equal(retained.operationId, 'entry-one'); assert.deepEqual(retained.candidate, candidate);
  assert.equal(pendingTransitionEntryMatches(retained, base), true);
  assert.equal(storePendingTransitionEntry(createPendingTransitionEntry(base, 'hidden-new-budget'), storage), false);
  assert.equal(loadPendingTransitionEntry(base, storage).operationId, 'entry-one');
  assert.equal(removePendingTransitionEntry({ ...retained, operationId: 'other-operation' }, storage), false);
  assert.deepEqual(base, before);
  assert.equal(removePendingTransitionEntry(retained, storage), true);
  assert.equal(loadPendingTransitionEntry(base, storage), null);
});

test('entry同run同回合的目标/基线变化明确hold，不当作无记录另开预算', () => {
  const base = pendingEntryBase(); const storage = memoryStorage();
  const record = createPendingTransitionEntry(base, 'entry-one', entryCandidate(base, 'entry-one'));
  storePendingTransitionEntry(record, storage);
  const mutations = [
    value => { value.pendingTransition.toLevel.slug = 'level-4'; },
    value => { value.currentScene.narrative += '新正文'; },
    value => { value.player.hp--; }, value => { value.inventory[0].qty++; },
    value => { value.characterMemories = [{ id: 'M1', text: '我想起现实里，加班的晚上。' }]; },
    value => { value.history.push({ action: '改变的历史' }); },
    value => { value.gameMeters = { exposure: 99 }; },
    value => { value.currentLevel.slug = 'level-other-from'; },
    value => { value.currentLevel.sourceContract = { changed: true }; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(base); mutate(value);
    assert.equal(pendingTransitionEntryMatches(record, value), false);
    assert.throws(() => loadPendingTransitionEntry(value, storage), /原进入请求/u);
    assert.equal(storePendingTransitionEntry(createPendingTransitionEntry(value, 'must-not-new-budget'), storage), false);
    assert.equal(loadPendingTransitionEntry(base, storage).operationId, 'entry-one');
  }
  assert.equal(loadPendingTransitionEntry({ ...base, runId: 'another-run' }, storage), null);
  assert.equal(loadPendingTransitionEntry({ ...base, turnCount: base.turnCount + 1 }, storage), null);
  assert.equal(loadPendingTransitionEntry({ ...base, lastSavedAt: 'later' }, storage).operationId, 'entry-one');
  const unavailable = { getItem: () => { throw new Error('no storage'); }, setItem: () => { throw new Error('no storage'); } };
  assert.equal(storePendingTransitionEntry(record, unavailable), false);
  assert.throws(() => loadPendingTransitionEntry(base, unavailable), /已停止新请求/u);
});

test('部署版v1 entry原key和原编号可恢复，读取和相同重连不改原存储字节', () => {
  const base = pendingEntryBase(); const storage = memoryStorage();
  const old = { version: 1, baseKey: JSON.stringify([pendingActionBaseKey(base), base.characterMemories ?? []]),
    runId: base.runId, toLevelSlug: base.pendingTransition.toLevel.slug, operationId: 'used-v1-operation',
    createdAt: '2026-10-17T00:00:00.000Z', candidate: null };
  const key = 'backrooms-pending-transitions-v1';
  const raw = JSON.stringify({ version: 1, entries: { [old.baseKey]: old } }, null, 2);
  storage.setItem(key, raw);
  const restored = loadPendingTransitionEntry(base, storage);
  assert.equal(restored.operationId, old.operationId); assert.equal(restored.version, 1);
  assert.equal(storePendingTransitionEntry(restored, storage), true);
  assert.equal(storage.getItem(key), raw, 'compatibility read/reconnect is not a data migration');
  assert.equal(storePendingTransitionEntry(createPendingTransitionEntry(base, 'hidden-reset'), storage), false);
  assert.equal(storage.getItem(key), raw);
  const completed = { ...restored, candidate: entryCandidate(base, restored.operationId) };
  assert.equal(storePendingTransitionEntry(completed, storage), true);
  assert.equal(loadPendingTransitionEntry(base, storage).version, 1);
  assert.equal(loadPendingTransitionEntry(base, storage).operationId, old.operationId);
});

test('旧v1 incomplete无法证明其他turn，失配时hold保留而不是猜测新entry', () => {
  const base = pendingEntryBase(); const storage = memoryStorage();
  const old = { version: 1, baseKey: JSON.stringify([pendingActionBaseKey(base), base.characterMemories ?? []]),
    runId: base.runId, toLevelSlug: base.pendingTransition.toLevel.slug, operationId: 'old-incomplete', candidate: null };
  storePendingTransitionEntry(old, storage);
  const changed = { ...base, turnCount: base.turnCount + 1 };
  assert.throws(() => loadPendingTransitionEntry(changed, storage), /原进入请求/u);
  assert.equal(storePendingTransitionEntry(createPendingTransitionEntry(changed, 'unsafe-assumed-new-turn'), storage), false);
  assert.equal(loadPendingTransitionEntry(base, storage).operationId, old.operationId);
});

test('新v2 entry明确分辨同run不同真实turn，旧完整v1也可凭候选turn排除串账', () => {
  const base = pendingEntryBase(); const storage = memoryStorage();
  const first = createPendingTransitionEntry(base, 'turn-one'); storePendingTransitionEntry(first, storage);
  const later = { ...base, turnCount: base.turnCount + 1 };
  assert.equal(loadPendingTransitionEntry(later, storage), null);
  const second = createPendingTransitionEntry(later, 'turn-two');
  assert.equal(storePendingTransitionEntry(second, storage), true);
  assert.equal(loadPendingTransitionEntry(base, storage).operationId, 'turn-one');
  assert.equal(loadPendingTransitionEntry(later, storage).operationId, 'turn-two');
  const legacyStorage = memoryStorage();
  const old = { version: 1, baseKey: JSON.stringify([pendingActionBaseKey(base), base.characterMemories ?? []]),
    runId: base.runId, toLevelSlug: base.pendingTransition.toLevel.slug, operationId: 'old-complete',
    candidate: entryCandidate(base, 'old-complete') };
  storePendingTransitionEntry(old, legacyStorage);
  assert.equal(loadPendingTransitionEntry(later, legacyStorage), null);
  assert.equal(storePendingTransitionEntry(second, legacyStorage), true);
});

test('entry坏存储明确hold且不覆盖，无法先暂存时请求次数为0', () => {
  const base = pendingEntryBase(); const record = createPendingTransitionEntry(base, 'never-called');
  let requests = 0;
  const broken = { getItem: () => '{broken', setItem: () => assert.fail('原坏记录不可覆写') };
  assert.throws(() => loadPendingTransitionEntry(base, broken), /已停止新请求/u);
  if (storePendingTransitionEntry(record, broken)) requests++;
  assert.equal(requests, 0);
  const unknown = memoryStorage(); unknown.setItem('backrooms-pending-transitions-v1', JSON.stringify({ version: 1,
    entries: { unknown: { version: 1, operationId: 'unbound-old-operation', candidate: null } } }));
  const bytes = unknown.getItem('backrooms-pending-transitions-v1');
  assert.throws(() => loadPendingTransitionEntry(base, unknown), /原进入请求/u);
  assert.equal(storePendingTransitionEntry(record, unknown), false);
  assert.equal(unknown.getItem('backrooms-pending-transitions-v1'), bytes);
});

test('entry中间暂存失败必须停止，不提交/重试图片，原层与候选均不变', async () => {
  const base = pendingEntryBase(); const target = entryCandidate(base);
  const beforeBase = structuredClone(base); const beforeTarget = structuredClone(target); let imageCalls = 0;
  await assert.rejects(prepareTransitionCommit(base, target, { operationId: 'entry-operation',
    fetchImages: async value => { imageCalls++; return certified(value.currentScene); },
    onSceneReady: () => { throw Object.assign(new Error('entry-stage-storage-failed'), { retryable: false }); },
    wait: () => assert.fail('storage failure must not retry provider work') }), /entry-stage-storage-failed/u);
  assert.equal(imageCalls, 1); assert.deepEqual(base, beforeBase); assert.deepEqual(target, beforeTarget);
});

test('entry不添探索history，补图优先当前开场actionText而非旧层最后行动', async () => {
  const base = pendingEntryBase(); const target = entryCandidate(base);
  const historyBefore = structuredClone(target.history);
  await requestCandidateImages(target, { operationId: 'entry-operation', fetchImpl: async (url, options) => {
    assert.equal(url, '/api/images/regenerate-scene');
    const body = JSON.parse(options.body);
    assert.equal(body.actionText, '观察切入后的当前环境');
    assert.notEqual(body.actionText, base.history.at(-1).action);
    assert.deepEqual(body.history, historyBefore);
    return { ok: true, json: async () => ({ sceneImages: certified(target.currentScene) }) };
  } });
  assert.deepEqual(target.history, historyBefore);
  const continuation = candidate(); continuation.history = [{ action: '检查本层墙面' }];
  await requestCandidateImages(continuation, { operationId: 'continued-operation', fetchImpl: async (_url, options) => {
    assert.equal(JSON.parse(options.body).actionText, '检查本层墙面');
    return { ok: true, json: async () => ({ sceneImages: certified(continuation.currentScene) }) };
  } });
});

test('已完成三图的entry候选遇到取消仍不提交；补图返回时取消同样不更新候选', async () => {
  const base = pendingEntryBase(); const target = entryCandidate(base);
  target.currentScene.sceneImages = certified(target.currentScene);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(prepareTransitionCommit(base, target, { operationId: 'entry-operation', signal: cancelled.signal,
    fetchImages: async () => assert.fail('已有图不得请求') }), /abort/iu);
  const incomplete = entryCandidate(base); const before = structuredClone(incomplete);
  const during = new AbortController(); let sceneReady = 0;
  await assert.rejects(prepareTransitionCommit(base, incomplete, { operationId: 'entry-operation', signal: during.signal,
    onSceneReady: () => { sceneReady++; }, fetchImages: async value => {
      during.abort(); return certified(value.currentScene);
    } }), /abort/iu);
  assert.equal(sceneReady, 0); assert.deepEqual(incomplete, before);
});
