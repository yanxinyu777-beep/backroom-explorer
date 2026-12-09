import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialDraftReviewPlan, buildInitialDraftReviewTask, createInitialDraftReviewReceipt,
  validateInitialDraftReviewReceipt, INITIAL_DRAFT_REVIEW_SYSTEM } from './initial-draft-review.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

const card = () => {
  const text = '墙面常驻一层薄水雾。';
  return { action: '原地观察', result: '看清墙面', protagonist: { personalMemories: [] },
    narrativeActionAuthority: { canRelocate: false, inventoryItems: [] },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }],
      writingUnits: [{ id: 'wall', role: 'observation', text, originalText: text,
        sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } };
};
const narrative = '墙面有水雾。\n\n我这才发现，墙面并不干燥。';

test('联合诊断只有一份完整正文和完整来源，原句编号对应原段，不要模型抄句', () => {
  const plan = createInitialDraftReviewPlan(card(), narrative); const task = buildInitialDraftReviewTask(plan);
  assert.equal(plan.eligible, true);
  assert.ok(INITIAL_DRAFT_REVIEW_SYSTEM.length <= 500);
  assert.match(INITIAL_DRAFT_REVIEW_SYSTEM, /未写非否定，不查覆盖率/u);
  assert.match(INITIAL_DRAFT_REVIEW_SYSTEM, /上位称呼、已知子集可用/u);
  assert.equal(task.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, ''), narrative);
  assert.equal(task.user.split('我这才发现，墙面并不干燥。').length - 1, 1);
  assert.doesNotMatch(task.user, /P1=T1|firstParagraph|relations/u);
  assert.match(task.user, /墙面常驻一层薄水雾/u);
  assert.match(task.system, /只回JSON\{"issues":\[\]\}/u);
});

test('来源与重复同时保留，初稿诊断永远不是最终全文批准', () => {
  const context = card(); const plan = createInitialDraftReviewPlan(context, narrative);
  const receipt = createInitialDraftReviewReceipt(plan, { issues: [{ kind: 'state', sentence: 'T2',
    reason: '“这才发现”与前句已经确认该状态不符。', sourceIds: [] },
    { kind: 'repeat', related: 'T1', sentence: 'T2',
    reason: '后段仍把墙面不干燥当作新发现，没有带来新的认识。' }] });
  assert.equal(validateInitialDraftReviewReceipt(receipt, context, narrative), true);
  assert.equal(receipt.sourceIssues[0].original, '我这才发现，墙面并不干燥。');
  assert.equal(receipt.progressReceipt.issues.length, 1);
  assert.equal(receipt.publicationReady, false);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, context, narrative).valid, false);
  for (const changed of [narrative + '继续。', narrative.replace('墙面', '地面')]) {
    assert.equal(validateInitialDraftReviewReceipt(receipt, context, changed), false);
  }
  const mutated = card(); mutated.action = '向前走';
  assert.equal(validateInitialDraftReviewReceipt(receipt, mutated, narrative), false);
});

test('统一单数组与空旧占位可完成诊断，未知句号/来源/非空旧关系/新增字段仍不准通过', () => {
  const plan = createInitialDraftReviewPlan(card(), narrative);
  for (const response of [{ issues: [] }, { issues: [], relations: [] }]) {
    assert.equal(createInitialDraftReviewReceipt(plan, response).reviewCompleted, true);
    assert.equal(createInitialDraftReviewReceipt(plan, response).publicationReady, false);
  }
  for (const response of [
    { issues: [], relations: [], passed: true },
    { issues: [{ kind: 'fact', sentence: 'T99', reason: '没有这个句子编号。', sourceIds: ['S1'] }], relations: [] },
    { issues: [{ kind: 'fact', sentence: 'T1', reason: '引用不存在的来源编号。', sourceIds: ['S99'] }], relations: [] },
    { issues: [], relations: [{ kind: 'repeat', firstParagraph: 2, secondParagraph: 1, reason: '前后关系倒置不是有效的双段定位。' }] },
  ]) assert.equal(createInitialDraftReviewReceipt(plan, response).reviewCompleted, false);
});

test('缺失源/大输入不截断或新开请求，无来源不能拿空issues通过', () => {
  const context = card(); context.levelFacts.validationSourceRecords = [];
  const plan = createInitialDraftReviewPlan(context, narrative);
  assert.equal(buildInitialDraftReviewTask(plan), null);
  assert.equal(createInitialDraftReviewReceipt(plan, { issues: [], relations: [] }).reviewCompleted, false);
  assert.equal(buildInitialDraftReviewTask(createInitialDraftReviewPlan(card(), '字'.repeat(12001))), null);
});
