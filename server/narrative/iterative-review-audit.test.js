import test from 'node:test';
import assert from 'node:assert/strict';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';

// Independent public-API audit: deterministic model doubles only, no network,
// real ledger, original case files or player save mutations.
const original = '我看着镶金的墙面。\n\n薄水雾覆在墙上。';
function makeCard() {
  const text = '墙面覆着一层薄水雾。';
  return { action: '原地观察墙面', result: '看清墙面', protagonist: {},
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }], writingUnits: [{ id: 'wall',
      role: 'observation', text, originalText: text,
      sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } };
}
const inspection = (codes = []) => ({ passed: codes.length === 0,
  qualityResult: { valid: codes.length === 0, score: codes.length ? 42 : 93,
    errors: codes.map(code => ({ code, severity: 'high', message: `待修问题：${code}` })) } });
const fact = { kind: 'fact', sentence: 'T1', reason: '正文新增未经来源支持的墙面镶金属性。' };
function setup({ card = makeCard(), narrative = original, codes = [], replies = [{ issues: [] }],
  candidates = [], ceiling = 8 } = {}) {
  let used = 1; const events = [];
  return { card, events, used: () => used, run: (extra = {}) => runIterativeSourceReviewedDraft({
    card, scene: { narrative }, inspection: inspection(codes), remainingCalls: () => ceiling - used,
    request: async task => {
      assert.ok(used < ceiling, 'logical calls remain under the operation ceiling'); used++;
      events.push({ type: 'review', task }); return replies.shift();
    },
    repair: async input => {
      assert.ok(ceiling - used >= 2, 'do not draft without reserving its own full review'); used++;
      events.push({ type: 'repair', input }); const candidate = candidates.shift();
      return candidate && { scene: { narrative: candidate.narrative }, inspection: inspection(candidate.codes) };
    }, ...extra,
  }) };
}

const uninspectedFindings = [
  { name: '越界T地址', value: { ...fact, sentence: 'T999' } },
  { name: '未知kind', value: { ...fact, kind: 'causality' } },
  { name: '缺失sentence', value: { kind: 'fact', reason: fact.reason } },
  { name: '非空但过短reason', value: { ...fact, reason: '镶金无依据' } },
];
for (const { name, value } of uninspectedFindings) test(`独立审计：${name}不能当空格式重试后洗成通过`, async () => {
  const state = setup({ replies: [{ issues: [value] }, { issues: [] }] });
  const result = await state.run();
  assert.equal(result.diagnostic.publicationReady, false);
  assert.equal(result.inspection.passed, false);
  assert.equal(state.used(), 2, 'uninspected nonempty negative content is not an empty-envelope retry');
  assert.equal(result.diagnostic.repairCalls, 0);
});

test('独立审计：退回best后，同父段新发现的否定须完整传给下一次编辑', async () => {
  const state = setup({ codes: ['narrative_report_voice'],
    replies: [{ issues: [] }, { issues: [fact] }], candidates: [
      { narrative: `${original}\n\n我仍看着那里。`, codes: [] },
    ] });
  const result = await state.run();
  const repairs = state.events.filter(({ type }) => type === 'repair');
  assert.equal(repairs.length, 2);
  assert.equal(repairs[1].input.scene.narrative, original, 'new regression must not replace the best');
  assert.equal(repairs[1].input.previousAttempt.reason, 'regression');
  assert.ok(repairs[1].input.sourceIssues.some(issue => issue.reason === fact.reason
    && issue.original === '我看着镶金的墙面。'), 'keep the new applicable negative instead of only the old best receipt');
  assert.equal(result.diagnostic.publicationReady, false);
});

test('独立审计：记忆容量已满是已完成复核后的真实否定，不伪装成未检查格式', async () => {
  const card = makeCard();
  card.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories:
    Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`,
      text: `我想起现实里，下班回家的地铁很挤。第${index}次。` })) };
  const before = structuredClone(card.protagonist.personalMemories);
  const state = setup({ card, narrative: '我记得切入前，同事总在午休时给家里打电话。',
    replies: [{ issues: [], memory: 'new' }] });
  const result = await state.run({ maxDrafts: 1 });
  assert.equal(state.used(), 2);
  assert.equal(result.receipt.reviewCompleted, true);
  assert.equal(result.receipt.protocolValid, true);
  assert.equal(result.inspection.passed, false);
  assert.ok(result.receipt.memoryHolds.some(({ reason }) => reason === 'character_memory_capacity'));
  assert.ok(result.inspection.qualityResult.errors.some(({ code }) => code === 'character_memory_overflow'));
  assert.ok(!result.inspection.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_incomplete'));
  assert.deepEqual(card.protagonist.personalMemories, before);
});

test('独立审计：来源/状态在实际请求中改变，旧空复核也不能批准新上下文', async () => {
  for (const mutate of [card => { card.levelFacts.writingUnits[0].role = 'conditional-knowledge'; },
    card => { card.protagonist.inventory = '新出现的物品'; },
    card => { card.narrativeActionAuthority.canRelocate = true; }]) {
    const state = setup(); let used = 1;
    const result = await state.run({ remainingCalls: () => 8 - used,
      request: async () => { used++; mutate(state.card); return { issues: [] }; } });
    assert.equal(used, 2);
    assert.equal(result.inspection.passed, false);
    assert.equal(result.diagnostic.publicationReady, false);
    assert.equal(result.diagnostic.status, 'changed_review_context');
  }
});

test('独立审计：空格式重试占用原上限，余一调用时不再写第四稿', async () => {
  const state = setup({ codes: ['narrative_report_voice', 'memory_repetition', 'dynamic_phrase_repetition'],
    replies: [{}, { issues: [] }, { issues: [] }, { issues: [] }], candidates: [
      { narrative: `${original}\n\n第二稿。`, codes: ['memory_repetition', 'dynamic_phrase_repetition'] },
      { narrative: `${original}\n\n第三稿。`, codes: ['dynamic_phrase_repetition'] },
    ] });
  const result = await state.run();
  assert.equal(state.used(), 7);
  assert.equal(result.diagnostic.draftCount, 3);
  assert.equal(result.diagnostic.reviewCalls, 4);
  assert.equal(result.diagnostic.repairCalls, 2);
  assert.equal(result.diagnostic.status, 'insufficient_repair_and_review_budget');
  assert.equal(result.diagnostic.publicationReady, false);
});

test('独立审计：连续两轮退步保留best，下一编辑反馈始终对应刚完成的候选', async () => {
  const state = setup({ codes: ['narrative_report_voice'],
    replies: [{ issues: [] }, { issues: [] }, { issues: [] }], candidates: [
      { narrative: `${original}\n\n第一候选。`, codes: ['narrative_report_voice', 'memory_repetition'] },
      { narrative: `${original}\n\n第二候选。`, codes: ['narrative_report_voice', 'dynamic_phrase_repetition'] },
    ] });
  const result = await state.run();
  const repairs = state.events.filter(({ type }) => type === 'repair');
  assert.equal(repairs.length, 2);
  assert.equal(repairs[0].input.previousAttempt, null);
  assert.equal(repairs[1].input.previousAttempt.draft, 2);
  assert.deepEqual(repairs[1].input.previousAttempt.regressed, ['memory_repetition']);
  assert.equal(result.scene.narrative, original);
  assert.equal(result.diagnostic.status, 'consecutive_no_improvement');
  assert.equal(result.diagnostic.draftCount, 3);
  assert.equal(state.used(), 6);
});
