import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { restoreReviewSources, REVIEW_SOURCE_PROJECTION_VERSION } from './review-source-projection.js';

// Pure source/receipt counterexamples. A fixture's empty issues is a protocol
// input, never a claim that a real model inspected or approved these sentences.
const originalFetch = globalThis.fetch; let networkRequests = 0;
globalThis.fetch = async () => { networkRequests++; throw new Error('SOURCE_BINDING_OFFLINE_NETWORK_FORBIDDEN'); };
const { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask, decodeSourceSemanticReview,
  createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt } = await import('./source-semantic-review.js');
after(() => { globalThis.fetch = originalFetch; assert.equal(networkRequests, 0); });

const text = '远处的墙面呈白色。';
const narrative = '我望着远处的白色墙面。';
function unit(extra = {}) {
  return { id: '0:0:0', role: 'distance-knowledge', validationDisposition: 'outside-current-distance',
    text, originalText: text, region: '山脚', location: '山脚',
    distanceMeters: 500, distanceScopeReached: false, remoteSubject: '远处墙面',
    sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length }, ...extra };
}
function cardFixture(units) {
  return { action: '原地观察远处墙面', result: '看清远处墙面',
    actionResolution: { authorized: true, actionKind: 'observe', inventoryChanges: [] },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [], inventoryItems: [], activeItems: [] },
    protagonist: { backgroundFacts: [], personalMemories: [] }, sourceScope: { location: '山脚' },
    levelFacts: { writingUnits: units, validationSourceRecords: [{ entryIndex: 0, text }] } };
}
function submittedRows(plan, task) {
  const start = task.user.indexOf('\n') + 1; const end = task.user.indexOf('\n审查范围：');
  assert.ok(start > 0 && end > start);
  return restoreReviewSources({ version: REVIEW_SOURCE_PROJECTION_VERSION,
    text: task.user.slice(start, end), sourceIds: plan.sources.map(source => source.id) });
}

test('相同原句与来源ID不能吞掉不同的位置/到达限定，未到达记录仍明确保留', () => {
  const card = cardFixture([unit(), unit({ location: '亭内', distanceScopeReached: true })]);
  const before = structuredClone(card); const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.equal(plan.sources.length, 2, '相同ID和原文不足以证明两条范围限定相同');
  const restored = submittedRows(plan, buildSourceSemanticReviewTask(plan));
  assert.deepEqual(restored.map(source => [source.location, source.distanceScopeReached]), [['山脚', false], ['亭内', true]]);
  assert.equal(restored[0].role, 'distance-knowledge');
  assert.equal(restored[0].disposition, 'outside-current-distance');
  assert.deepEqual(card, before);
});

test('只修改第二条的到达限定会改变sourceSHA及实际包，旧空issues收据不能继续复用', () => {
  const card = cardFixture([unit(), unit({ location: '亭内', distanceScopeReached: true })]);
  const before = structuredClone(card); const originalPlan = createSourceSemanticReviewPlan(card, narrative);
  const receipt = createSourceSemanticReviewReceipt(originalPlan, decodeSourceSemanticReview(originalPlan, { issues: [] }));
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, true, '只验证此协议夹具可用');
  const changed = structuredClone(card); changed.levelFacts.writingUnits[1].distanceScopeReached = false;
  const nextPlan = createSourceSemanticReviewPlan(changed, narrative);
  assert.notEqual(nextPlan.binding.sourceSha256, originalPlan.binding.sourceSha256);
  assert.notEqual(nextPlan.packetSha256, originalPlan.packetSha256);
  const checked = validateSourceSemanticReviewReceipt(receipt, changed, narrative);
  assert.equal(checked.valid, false);
  assert.ok(checked.rejected.includes('changed_review_input'));
  assert.deepEqual(card, before);
});

test('只有真正完整相同的来源行可以去重，其他实际范围属性均不能省掉', async t => {
  const changes = [
    { region: '亭内' }, { location: '亭内' }, { distanceMeters: 700 },
    { distanceScopeReached: true }, { remoteSubject: '另一座山顶' },
    { validationDisposition: 'distance-scope-not-reached' },
    { distanceSourceRef: { text: '此处与目标之间仍隔着五百米。', entryIndex: 0 } },
  ];
  for (const change of changes) await t.test(Object.keys(change)[0], () => {
    const plan = createSourceSemanticReviewPlan(cardFixture([unit(), unit(change)]), narrative);
    assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
    assert.equal(plan.sources.length, 2, '去重键必须覆盖完整规范化语义行');
  });
  const identical = createSourceSemanticReviewPlan(cardFixture([unit(), unit()]), narrative);
  assert.equal(identical.sources.length, 1);
});

test('非数组的结构化activationRefs完整进入模型投影，不能因没有length丢掉前置条件', () => {
  const activationRef = { kind: 'phase-condition', text: '必须先由玩家开始注水', completed: false,
    references: [{ text: '仅在注水期间发生光色变化。', source: '真实来源条件', ranges: [0, 13] }] };
  const card = cardFixture([unit({ role: 'phase-knowledge', validationDisposition: 'phase-not-triggered',
    conditions: '只有已经开始注水时', activationRefs: activationRef })]);
  const before = structuredClone(card); const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  const task = buildSourceSemanticReviewTask(plan); const restored = submittedRows(plan, task);
  assert.deepEqual(restored[0].activationRefs, activationRef);
  assert.equal(restored[0].conditions, '只有已经开始注水时');
  assert.equal(restored[0].role, 'phase-knowledge');
  assert.equal(restored[0].disposition, 'phase-not-triggered');
  assert.match(task.user, /必须先由玩家开始注水/u);
  assert.equal(plan.action.actionResolution.actionKind, 'observe');
  assert.deepEqual(plan.action.actionResolution.inventoryChanges, []);
  assert.equal(plan.action.narrativeActionAuthority.canRelocate, false);
  assert.equal(card.levelFacts.writingUnits[0].activationRefs, activationRef);
  assert.deepEqual(card, before);
});

test('数组式前置条件的完整对象/顺序仍保留，空数组不编造已触发事件', () => {
  const refs = [{ text: '必须先注水', completed: false }, { text: '尚未达到水位', completed: false }];
  const card = cardFixture([unit({ role: 'phase-knowledge', activationRefs: refs })]);
  const plan = createSourceSemanticReviewPlan(card, narrative);
  const restored = submittedRows(plan, buildSourceSemanticReviewTask(plan));
  assert.deepEqual(restored[0].activationRefs, refs);
  assert.equal(restored[0].distanceScopeReached, false);
  const empty = createSourceSemanticReviewPlan(cardFixture([unit({ activationRefs: [] })]), narrative);
  const emptyRows = submittedRows(empty, buildSourceSemanticReviewTask(empty));
  assert.equal(Object.hasOwn(emptyRows[0], 'activationRefs'), false);
  assert.equal(emptyRows[0].distanceScopeReached, false);
});

test('结构条件被完整展示不等于授权发生，明确未触发的真实否定仍能阻止协议通过', () => {
  const card = cardFixture([unit({ role: 'phase-knowledge', validationDisposition: 'phase-not-triggered',
    conditions: '尚未开始注水', activationRefs: { text: '只有注水期间才转橙色', completed: false } })]);
  const body = '灯光已经变成橙色。'; const plan = createSourceSemanticReviewPlan(card, body);
  const decoded = decodeSourceSemanticReview(plan, { issues: [{ kind: 'state', sentence: 'T1',
    reason: '注水阶段尚未开始，正文却断言灯光已经转为橙色，当前状态没有来源支持。' }] });
  assert.equal(decoded.issues.length, 1);
  const receipt = createSourceSemanticReviewReceipt(plan, decoded);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, body).valid, false);
  assert.equal(receipt.factualProof, false); assert.equal(receipt.literaryAcceptance, false);
});

test('本文件只作离线输入/收据验证，报告确切实现SHA及零HTTP', async t => {
  const source = await readFile(new URL('./source-semantic-review.js', import.meta.url));
  assert.equal(networkRequests, 0);
  t.diagnostic(JSON.stringify({ sourceSemanticReviewSha256: crypto.createHash('sha256').update(source).digest('hex'),
    modelHttp: 0, sourceHttp: 0, fixtureIsNotRealModelAcceptance: true }));
});
