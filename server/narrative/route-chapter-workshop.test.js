import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compileRouteChapterWorkshop, buildRouteChapterTask, ROUTE_CHAPTER_TASK_MAX_CHARS,
  ROUTE_CHAPTER_TARGET_HAN } from './route-chapter-workshop.js';
import { allocateChapterFacts, buildChapterPrompt } from './scene-chapters.js';
import { PROTAGONIST_BACKGROUND } from './protagonist-voice.js';
import { buildSceneWritingSystem } from './writing-action-system.js';

// Immutable dated development evidence, not a live save, a mutable "latest"
// error or a certificate that the source photo/text is publication ready.
const fixture = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-09T01-56-46-169Z-source-itinerary.json', import.meta.url), 'utf8'));
const laterFailure = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-09T08-09-20-501Z-source-itinerary.json', import.meta.url), 'utf8'));
const route = fixture.routePlan;
const card = {
  action: '沿已确认的局部路径前进，经过扶手水道，到圆拱通道',
  result: '依次走过三处，当前停在圆拱通道',
  protagonist: { background: [...PROTAGONIST_BACKGROUND], currentNeed: '希望这段路给我一处能喘息的去处',
    voiceBeat: '允许一句很轻的自嘲', condition: '体力尚能支撑行动' },
  narrativeActionAuthority: { inventoryItems: [], canRelocate: true },
};
const supports = Object.fromEntries(route.steps.map((step) => [step.nodeId,
  step.localFacts.filter((fact) => !step.coreFactIds.includes(fact.id)).slice(-2).map(({ id }) => id)]));
const compile = (overrides = {}) => compileRouteChapterWorkshop({ route, card,
  supportFactIdsByNode: supports, ...overrides });

test('three tasks are ordered by the sealed real route, not a keyword partition of one whole scene', () => {
  const plan = compile();
  assert.equal(plan.jobs.length, 3);
  assert.deepEqual(plan.jobs.map(({ nodeId }) => nodeId), route.steps.map(({ nodeId }) => nodeId));
  assert.equal(plan.jobs[0].entryAction.kind, 'origin-observation');
  assert.match(plan.jobs[0].user, /起处：圆柱水厅/u);
  assert.doesNotMatch(plan.jobs[0].user, /扶手水道|圆拱通道/u);
  assert.deepEqual(plan.jobs.slice(1).map(({ entryAction }) => [entryAction.fromNodeId, entryAction.toNodeId]),
    route.transitions.map(({ fromNodeId, toNodeId }) => [fromNodeId, toNodeId]));
  assert.match(plan.jobs[1].user, /已经发生：我由圆柱水厅来到扶手水道/u);
  assert.doesNotMatch(plan.jobs[1].user, /圆拱通道/u);
  assert.match(plan.jobs[2].user, /已经发生：我由扶手水道来到圆拱通道/u);
  assert.ok(plan.jobs.every((job) => job.actionBoundary.mayContinueBeyondNode === false));
  assert.equal(plan.actionWindow.terminalNodeId, route.steps[2].nodeId);
});

test('every full core and at most two selected supplements keep node, image and source identity', () => {
  const plan = compile();
  for (const [slot, job] of plan.jobs.entries()) {
    const step = route.steps[slot];
    assert.equal(job.selectedFacts.length, step.coreFactIds.length + 2);
    for (const id of step.coreFactIds) {
      const fact = step.localFacts.find((item) => item.id === id);
      assert.equal(job.selectedFacts.find((item) => item.id === id).text, fact.text);
      assert.equal(job.user.split(fact.text).length - 1, 1);
    }
    for (const fact of job.selectedFacts) {
      assert.equal(fact.imageHash, job.assetHash);
      assert.equal(fact.regionId, job.nodeId);
      assert.deepEqual(fact.sourceIdentity, route.sourceIdentity);
      assert.equal(fact.role, 'observation');
    }
    const otherFacts = route.steps.filter((_, index) => index !== slot)
      .flatMap(({ localFacts }) => localFacts.map(({ text }) => text));
    assert.ok(otherFacts.every((fact) => !job.user.includes(fact)));
  }
});

test('real source conditional rule retains its WHOLE condition and separate knowledge role', () => {
  const step = route.steps[2];
  const rule = step.knowledgeRules.find(({ id }) => id === 'level37:known-deep-water-risk');
  const plan = compile({ supportFactIdsByNode: { [step.nodeId]: [rule.id] } });
  const job = plan.jobs[2];
  const selected = job.selectedFacts.find(({ id }) => id === rule.id);
  assert.equal(selected.text, '未经相应装备，在深水中容易迷失或溺死。');
  assert.equal(selected.role, 'knowledge');
  assert.deepEqual(selected.sourceRef, rule.sourceRef);
  assert.equal(job.user.split(rule.text).length - 1, 1);
  assert.ok(job.user.indexOf(rule.text) > job.user.indexOf('已知规则，不是现场新事件'));
  assert.doesNotMatch(plan.jobs[0].user, /深水中容易迷失/u);
  assert.doesNotMatch(plan.jobs[1].user, /深水中容易迷失/u);
});

test('unbound support, wrong-node facts, missing settlement or person want fail before any call', () => {
  assert.throws(() => compile({ supportFactIdsByNode: { inventedNode: [] } }), /ROUTE_CHAPTER_SUPPORT_NODE_UNBOUND/u);
  assert.throws(() => compile({ supportFactIdsByNode: { [route.steps[0].nodeId]: [route.steps[1].coreFactIds[0]] } }),
    /ROUTE_CHAPTER_SUPPORT_FACT_UNBOUND/u);
  assert.throws(() => compile({ supportFactIdsByNode: { [route.steps[0].nodeId]: ['fake-depth'] } }),
    /ROUTE_CHAPTER_SUPPORT_FACT_UNBOUND/u);
  assert.throws(() => compile({ supportFactIdsByNode: { [route.steps[0].nodeId]: supports[route.steps[0].nodeId].concat('extra') } }),
    /ROUTE_CHAPTER_SUPPORT_PACKET_INVALID/u);
  assert.throws(() => compile({ card: { ...card, result: '' } }), /ROUTE_CHAPTER_SETTLEMENT_MISSING/u);
  assert.throws(() => compile({ card: { ...card, narrativeActionAuthority: { canRelocate: false } } }),
    /ROUTE_CHAPTER_CARD_AUTHORITY_MISMATCH/u);
  assert.throws(() => compile({ card: { ...card, levelSlug: 'level-c-1235' } }), /ROUTE_CHAPTER_CARD_AUTHORITY_MISMATCH/u);
  assert.throws(() => compile({ card: { ...card, currentPosition: '圆柱水厅' } }), /ROUTE_CHAPTER_CARD_AUTHORITY_MISMATCH/u);
  assert.throws(() => compile({ personalWant: '' }), /ROUTE_CHAPTER_PERSON_WANT_MISSING/u);
  assert.throws(() => compile({ backgroundFactIndices: [99] }), /ROUTE_CHAPTER_BACKGROUND_UNBOUND/u);
});

test('source attributes and sequence cannot be changed to excuse a failed draft', () => {
  const changed = structuredClone(route);
  changed.steps[0].localFacts[0].text = '圆柱下部位于齐小腿深的水中';
  assert.throws(() => compile({ route: changed }), /SOURCE_ROUTE_PLAN_CHANGED/u);
  const reordered = structuredClone(route);
  reordered.steps.reverse();
  assert.throws(() => compile({ route: reordered }), /SOURCE_ROUTE_PLAN_CHANGED/u);
  const stationary = structuredClone(route);
  stationary.actionAuthority.canTraverseLocalRoute = false;
  assert.throws(() => compile({ route: stationary }), /SOURCE_ROUTE_PLAN_CHANGED/u);
  const unchanged = JSON.stringify(route);
  const plan = compile();
  assert.equal(JSON.stringify(route), unchanged);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.jobs[0].selectedFacts));
});

test('800-character small jobs preserve the person without nostalgia shopping lists or future endpoint contamination', () => {
  const plan = compile();
  for (const job of plan.jobs) {
    assert.ok(job.promptCharacters <= ROUTE_CHAPTER_TASK_MAX_CHARS, `slot ${job.slot} has ${job.promptCharacters} characters`);
    assert.deepEqual(job.targetHan, ROUTE_CHAPTER_TARGET_HAN);
    assert.match(job.user, /普通的城市上班生活/u);
    assert.match(job.user, /希望这段路给我一处能喘息的去处/u);
    assert.match(job.user, /允许一句很轻的自嘲/u);
    assert.doesNotMatch(job.user, /热饭|干衣服|正常灯光|不必提防的清水|KPI|八段|第[一二三四五六七八]段|JSON/u);
    assert.doesNotMatch(job.user, /本回合|结算|节点编号|乔治|马丁/u);
  }
  assert.deepEqual(plan.totalTargetHan, { min: 1050, max: 1350 });
  assert.deepEqual(plan.creativeCallPlan, { draftCalls: 3, remainingRepairCalls: 1, resetsBudget: false });
  assert.equal(plan.runtimeEnabled, false);
  assert.equal(plan.publicationReady, false);
  assert.equal(plan.narrativeNodeBindings, null);
});

test('分片统计包括同一系统职责，重建后续任务仍与实发字符相同', () => {
  const plan = compile();
  const writingCard = { ...card, narrativeActionAuthority: {
    ...card.narrativeActionAuthority, actionKind: 'traverse', journeyWindow: plan.actionWindow,
  } };
  for (const slot of [0, 1, 2]) {
    const task = buildRouteChapterTask(plan, slot);
    const system = buildSceneWritingSystem(task.system, writingCard);
    assert.equal(task.system, system, 'compiled plan contains exactly the system that will be sent');
    assert.equal(task.promptCharacters, system.length + task.user.length);
    assert.equal(plan.jobs[slot].promptCharacters, task.promptCharacters);
    assert.ok(task.promptCharacters <= ROUTE_CHAPTER_TASK_MAX_CHARS);
  }
});

test('oversize complete input is refused, never silently cutting a condition to fit', () => {
  const invariant = '倘若' + '保留完整条件'.repeat(150) + '，才可能这样。';
  assert.throws(() => compile({ card: { ...card, invariantFacts: [invariant] } }), /ROUTE_CHAPTER_PACKET_TOO_LARGE/u);
  const need = '我希望' + '这一整句不可截去后面的条件'.repeat(80) + '但必须等到条件满足。';
  assert.throws(() => compile({ personalWant: need }), /ROUTE_CHAPTER_PACKET_TOO_LARGE/u);
});

test('earlier material is registered outside the prompt, never made into occurrence approval', () => {
  const plan = compile();
  assert.equal(plan.jobs[0].materialRegister.prior.length, 0);
  assert.deepEqual(plan.jobs[1].materialRegister.prior, plan.jobs[0].materialRegister.current);
  assert.deepEqual(plan.jobs[2].materialRegister.prior,
    plan.jobs.slice(0, 2).flatMap(({ materialRegister }) => materialRegister.current));
  for (const job of plan.jobs) {
    assert.equal(job.materialRegister.allocationOnly, true);
    assert.equal(job.narrativeOccurrence, null);
    assert.equal(job.publicationReady, false);
    for (const prior of job.materialRegister.prior) assert.ok(!job.user.includes(prior.id));
  }
});

test('one bounded WHOLE voice sentence stays rhythm-only and is bound to the previous slot', () => {
  const plan = compile();
  const previousProse = '这段前文含有许多句子，只为了检验不会全部进入提示。' + '前文'.repeat(100) + '。我还舍不得把那点希望丢掉。';
  const task = buildRouteChapterTask(plan, 1, { previousProse, previousNodeId: plan.jobs[0].nodeId,
    previousRouteDigest: plan.routeDigest });
  assert.match(task.user, /上一片收句，只接语气，不作事实资料：我还舍不得把那点希望丢掉/u);
  assert.doesNotMatch(task.user, /含有许多句子|前文前文/u);
  assert.equal(task.voiceLink.role, 'rhythm-only');
  assert.equal(task.voiceLink.fromNodeId, plan.jobs[0].nodeId);
  assert.ok(task.promptCharacters <= 800);
  assert.deepEqual(task.selectedFacts, plan.jobs[1].selectedFacts);
  assert.throws(() => buildRouteChapterTask(plan, 1, { previousProse, previousNodeId: plan.jobs[2].nodeId,
    previousRouteDigest: plan.routeDigest }), /ROUTE_CHAPTER_PREVIOUS_FRAGMENT_UNBOUND/u);
  assert.throws(() => buildRouteChapterTask(plan, 0, { previousProse, previousNodeId: plan.jobs[0].nodeId,
    previousRouteDigest: plan.routeDigest }), /ROUTE_CHAPTER_PREVIOUS_FRAGMENT_UNBOUND/u);
  const omitted = buildRouteChapterTask(plan, 1, { previousProse: '若' + '完整条件'.repeat(50) + '，才可能。',
    previousNodeId: plan.jobs[0].nodeId, previousRouteDigest: plan.routeDigest });
  assert.equal(omitted.voiceLink, null);
  assert.doesNotMatch(omitted.user, /完整条件/u);
});

test('forged or mutated task plan cannot supply factual input or new authority', () => {
  const plan = compile();
  const changed = structuredClone(plan);
  changed.jobs[0].selectedFacts[0].text = '水深一米，脚已冻伤';
  assert.throws(() => buildRouteChapterTask(changed, 0), /ROUTE_CHAPTER_PLAN_CHANGED/u);
  assert.throws(() => buildRouteChapterTask(plan, 3), /ROUTE_CHAPTER_SLOT_INVALID/u);
});

test('real failed text and source archive never re-enter the task behind the short input', () => {
  assert.match(fixture.error.rejectedNarrative, /我在圆拱通道里站定了/u);
  assert.match(fixture.error.rejectedNarrative, /水只到小腿|我扶着|我从前住过的公寓/u);
  assert.match(laterFailure.error.rejectedNarrative, /靠左右两条细长深色的扶手|我靠在台阶/u);
  const plan = compile({ card: { ...card, previousContext: fixture.error.rejectedNarrative,
    writingFacts: route.steps.flatMap(({ sourceFactRefs }) => sourceFactRefs.map(({ text }) => text)),
    protagonist: { ...card.protagonist, memoryCue: '记忆底稿：我从前住过的公寓门后有人等着我' } } });
  for (const job of plan.jobs) assert.doesNotMatch(job.user, /小腿|我扶着|我从前住过|公寓|不可能通过钻开墙面/u);
  assert.ok(!plan.jobs[0].user.includes('圆拱通道'));
});

test('old scene chapters are demonstrably not a node-authority solution', () => {
  const flattened = { ...card, writingFacts: route.steps.flatMap(({ localFacts }) => localFacts.map(({ text }) => text)),
    levelFacts: { allowedFacts: [] } };
  const oldAllocation = allocateChapterFacts(flattened);
  assert.ok(route.steps.some((step, slot) => step.coreFactIds.some((id) =>
    !oldAllocation[slot].includes(step.localFacts.find((fact) => fact.id === id).text))));
  assert.ok(route.steps.slice(1).some((step) => step.localFacts.some(({ text }) => oldAllocation[0].includes(text))));
  const oldMiddle = buildChapterPrompt(flattened, 2);
  assert.match(oldMiddle, /当前停在圆拱通道/u);
  assert.doesNotMatch(oldMiddle, /希望这段路给我一处能喘息的去处/u);
  assert.ok(oldMiddle.includes(card.action));
  assert.ok(oldMiddle.includes(card.result));
});

test('manual original reference proves material sufficiency only, not model literary acceptance', async () => {
  const reference = await readFile(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const prose = reference.match(/```text\r?\n([\s\S]*?)\r?\n```/u)?.[1]?.trim() ?? '';
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  const plan = compile();
  assert.ok(han >= plan.totalTargetHan.min && han <= plan.totalTargetHan.max);
  const starts = [prose.indexOf('我站在圆柱水厅'), prose.indexOf('我沿这段路离开水厅，进入扶手水道'),
    prose.indexOf('接着，我走到圆拱通道')];
  assert.ok(starts.every((start) => start >= 0));
  assert.ok(starts[0] < starts[1] && starts[1] < starts[2]);
  const requiredSourceTraits = [['圆柱', '矩形亮斑'], ['两侧', '深色扶手', '右侧墙体'], ['圆形拱洞', '左侧', '短台阶']];
  for (const [slot, phrases] of requiredSourceTraits.entries()) {
    const passage = prose.slice(starts[slot], starts[slot + 1] ?? prose.length);
    for (const phrase of phrases) assert.ok(passage.includes(phrase));
  }
  assert.equal(plan.publicationReady, false);
  assert.ok(plan.jobs.every(({ narrativeOccurrence }) => narrativeOccurrence === null));
});
