import test from 'node:test';
import assert from 'node:assert/strict';
import { runSourceReviewedDraft } from './source-reviewed-draft.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';
import { proposeCharacterMemories } from './character-memory.js';

const original = '墙上覆着一层薄水雾。没有一处砖面是干燥的。\n\n每片瓷砖上都覆着水雾。我到现在才发现墙面并不干燥。';
const corrected = '墙上覆着一层薄水雾。没有一处砖面是干燥的。\n\n我想起洗完澡后没有擦过的镜子。';
const program = (passed = true) => ({ passed, qualityResult: { valid: passed, score: passed ? 93 : 42,
  errors: passed ? [] : [{ code: 'program_fault', severity: 'high', message: '程序独立查出的错误。',
    details: ['必须传给修订的完整原句与原因。'] }] } });
const cardFixture = () => {
  const text = '墙面始终覆有一层薄水雾。';
  return { action: '原地观察墙面', result: '看清墙面',
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
    protagonist: { memoryCue: '' },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }],
      writingUnits: [{ id: 'wall', role: 'observation', text, originalText: text,
        sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } };
};
const issue = () => ({ kind: 'repeat', sentence: 'T4', related: 'T2',
  reason: '后句又把墙面并不干燥当作新发现，没有比前句增加任何认识。' });

function setup({ used = 1, passed = true, replies = [{ issues: [] }, { issues: [] }], repairNarrative = corrected,
  repairPassed = true, repairConsumes = 1 } = {}) {
  const card = cardFixture(); const events = []; let calls = used;
  const run = (extra = {}) => runSourceReviewedDraft({ card, scene: { narrative: original }, inspection: program(passed),
    remainingCalls: () => 4 - calls,
    request: async task => {
      assert.ok(calls < 4); calls++; events.push({ type: task.reviewStage, task });
      const response = replies.shift();
      return response;
    },
    repair: async input => { assert.ok(calls < 3, 'repair must reserve a final review'); calls += repairConsumes;
      events.push({ type: 'repair', input }); return { scene: { narrative: repairNarrative }, inspection: program(repairPassed) }; },
    ...extra });
  return { card, events, run, calls: () => calls };
}

test('已满人物往事的改述由原最终复核归类，不加请求、不覆盖旧事、不强迫照抄', async () => {
  const card = cardFixture();
  card.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories:
    Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`, text: `我想起切入前，下班的地铁总很挤。第${index}次。` })) };
  const narrative = '我想起切入前，下班时地铁车厢里总挤满了人。';
  let calls = 1; const stages = [];
  const result = await runSourceReviewedDraft({ card, scene: { narrative }, inspection: program(), remainingCalls: () => 4 - calls,
    request: async task => { calls++; stages.push(task.reviewStage); return task.reviewStage === 'initial-draft'
      ? { issues: [], relations: [], memory: 'M1' } : { issues: [], memory: 'M1' }; }, repair: async () => assert.fail('no synthetic rewrite') });
  assert.equal(calls, 3);
  assert.deepEqual(stages, ['initial-draft', 'source-semantic']);
  assert.equal(result.inspection.passed, true);
  assert.equal(result.receipt.memoryDecision.choice, 'M1');
  const proposal = proposeCharacterMemories(narrative, card.protagonist, result.receipt.memoryDecision);
  assert.deepEqual(proposal.additions, []);
  assert.deepEqual(proposal.base, card.protagonist.personalMemories);
});

test('记录满后真正新增仍拒绝，但不会误当格式失败再请求一次或擦除旧记录', async () => {
  const card = cardFixture();
  card.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories:
    Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`, text: `我想起现实里，加班回家的路很长。第${index}次。` })) };
  const narrative = '我记得切入前，同事总在午休时给家里打电话。';
  const before = structuredClone(card.protagonist.personalMemories); let calls = 1;
  const result = await runSourceReviewedDraft({ card, scene: { narrative }, inspection: program(), remainingCalls: () => 4 - calls,
    request: async task => { calls++; return task.reviewStage === 'initial-draft'
      ? { issues: [], relations: [], memory: 'new' } : { issues: [], memory: 'new' }; },
    repair: async () => assert.fail('no synthetic rewrite') });
  assert.equal(calls, 3); assert.equal(result.receipt.reviewCompleted, true);
  assert.equal(result.inspection.passed, false);
  assert.ok(result.inspection.qualityResult.errors.some(({ code }) => code === 'character_memory_overflow'));
  assert.ok(!result.inspection.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_incomplete'));
  assert.deepEqual(card.protagonist.personalMemories, before);
});

test('单稿加叙事诊断和最终来源复核三次结束，不把空列表声称文学通过', async () => {
  const state = setup(); const result = await state.run();
  assert.equal(state.calls(), 3); assert.equal(result.scene.narrative, original);
  assert.deepEqual(state.events.map(event => event.type), ['initial-draft', 'source-semantic']);
  assert.equal(result.inspection.passed, true); assert.equal(result.diagnostic.publicationReady, true);
  assert.equal(result.diagnostic.literaryAcceptance, false); assert.equal(result.diagnostic.factualProof, false);
  assert.equal(result.diagnostic.progressReview.postRepairStatus, 'original_diagnosed');
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, original).valid, true);
});

test('原稿→重复诊断→一次修订→最终来源复核，严格四次且新稿使用新SHA', async () => {
  const state = setup({ replies: [{ issues: [issue()] }, { issues: [] }] }); const result = await state.run();
  assert.equal(state.calls(), 4);
  assert.deepEqual(state.events.map(event => event.type), ['initial-draft', 'repair', 'source-semantic']);
  assert.equal(state.events[2].task.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, ''), corrected);
  assert.equal(state.events[1].input.issues[0].first.original, '没有一处砖面是干燥的。');
  assert.equal(state.events[1].input.issues[0].second.original, '我到现在才发现墙面并不干燥。');
  assert.equal(state.events[1].input.issues[0].first.paragraphStart, 0);
  assert.equal(state.events[1].input.issues[0].second.paragraphEnd, original.length);
  assert.equal(result.inspection.passed, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, original).valid, false);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, corrected).valid, true);
  assert.equal(result.diagnostic.progressReview.postRepairStatus, 'final_full_text_review_completed');
  assert.equal(result.diagnostic.literaryAcceptance, false);
});

test('最后来源复核查出错误就拒绝，不追加第五次改稿', async () => {
  const finalIssue = { kind: 'state', sentence: 'T3', sourceIds: [],
    reason: '“我想起”新增了给定状态中没有的具体往事，而不是一般比较。' };
  const state = setup({ replies: [{ issues: [issue()] }, { issues: [finalIssue] }] }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(result.inspection.passed, false);
  assert.ok(result.inspection.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_issue'));
});

test('空叙事诊断不能掩盖程序硬门，完整原缺陷交接给修订，未修好仍拒绝', async () => {
  const state = setup({ passed: false, repairPassed: false }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(result.inspection.passed, false);
  assert.equal(state.events[1].input.scene.narrative, original);
  assert.deepEqual(state.events[1].input.inspection, program(false));
  assert.ok(result.inspection.qualityResult.errors.some(({ code }) => code === 'program_fault'));
});

test('没有名额时旧93分也拒绝，不请求模型也不伪造任一诊断', async () => {
  const state = setup({ used: 4 }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(state.events.length, 0);
  assert.equal(result.inspection.passed, false); assert.equal(result.receipt.reviewCompleted, false);
  assert.equal(result.progressReceipt.reviewCompleted, false);
});

test('三段稿只剩一次最终来源复核，不能伪称还做了叙事诊断或再修再审', async () => {
  const state = setup({ used: 3 }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(state.events.length, 1);
  assert.equal(state.events[0].type, 'source-semantic'); assert.equal(result.inspection.passed, false);
  assert.equal(result.receipt.reviewCompleted, true); assert.equal(result.progressReceipt.reviewCompleted, false);
});

test('叙事协议错误只重试同一输入一次，仍预留最终来源复核而不整篇重写', async () => {
  const state = setup({ replies: [{ edits: [] }, { issues: [] }, { issues: [] }] }); const result = await state.run();
  assert.equal(state.calls(), 4);
  assert.deepEqual(state.events.map(event => event.type), ['initial-draft', 'initial-draft', 'source-semantic']);
  assert.equal(state.events[0].task.user, state.events[1].task.user);
  assert.equal(result.inspection.passed, true); assert.equal(result.scene.narrative, original);
});

test('两次不完整诊断不得丢弃问题数组假通过，也不把最后槽用于赌性重写', async () => {
  const state = setup({ replies: [{ edits: [] }, { issues: [{ kind: 'repeat' }] }] }); const result = await state.run();
  assert.equal(state.calls(), 3); assert.equal(result.inspection.passed, false);
  assert.equal(result.progressReceipt.reviewCompleted, false); assert.equal(result.receipt.reviewCompleted, false);
});

test('修订没有改动时停止机械重复，不重新审一次赌空问题', async () => {
  const state = setup({ replies: [{ issues: [issue()] }], repairNarrative: original }); const result = await state.run();
  assert.equal(state.calls(), 3); assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.status, 'repair_no_change');
});

test('仅加结尾不处理已诊断的两句，即便来源空问题也不当作改好了', async () => {
  const state = setup({ replies: [{ issues: [issue()] }, { issues: [] }], repairNarrative: `${original}\n\n我没有再想下去。` });
  const result = await state.run(); assert.equal(state.calls(), 4); assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.progressReview.postRepairStatus, 'known_relation_unchanged');
  assert.ok(result.inspection.qualityResult.errors.some(({ code }) => code === 'narrative_progress_issue_unresolved'));
});

test('修订耗尽HTTP余量时未复核新稿不得展示', async () => {
  const state = setup({ replies: [{ issues: [issue()] }], repairConsumes: 2 }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.status, 'final_review_not_run_budget'); assert.equal(result.receipt.reviewCompleted, false);
});

test('缺少来源档案在请求前停止，不靠空审查或删源通过', async () => {
  const state = setup(); const card = cardFixture(); card.levelFacts.validationSourceRecords = [];
  const result = await state.run({ card }); assert.equal(state.calls(), 1); assert.equal(state.events.length, 0);
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.status, 'ineligible_source_input');
});

test('请求期间角色行动被改变使诊断失效，最终仍不得冒用旧诊断', async () => {
  const state = setup(); const result = await state.run({ request: async () => { state.card.action = '进入柜内'; return { issues: [] }; } });
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.publicationReady, false);
});

test('最终来源协议错误可用第四次重审同稿，不能把第五次藏在子流程', async () => {
  const state = setup({ replies: [{ issues: [] }, { edits: [] }, { issues: [] }] }); const result = await state.run();
  assert.equal(state.calls(), 4); assert.equal(result.inspection.passed, true);
  assert.deepEqual(state.events.map(event => event.type), ['initial-draft', 'source-semantic', 'source-semantic']);
  assert.equal(state.events[1].task.user, state.events[2].task.user);
});

test('诊断用掉重试后发现真问题，但只剩最终槽时不冒险修改后免审', async () => {
  const state = setup({ replies: [{ edits: [] }, { issues: [issue()] }] }); const result = await state.run();
  assert.equal(state.calls(), 3); assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.status, 'insufficient_repair_and_review_budget');
  assert.equal(result.scene.narrative, original); assert.equal(result.diagnostic.repairCalls, 0);
});

test('初次联合诊断的来源问题在第三次修订前交接，最终只审修订后的全文', async () => {
  const card = cardFixture(); const narrative = '墙上滴下冰冷水珠。';
  const repaired = '墙上覆着一层薄水雾。';
  let calls = 1; const stages = [];
  const result = await runSourceReviewedDraft({ card, scene: { narrative }, inspection: program(),
    remainingCalls: () => 4 - calls,
    request: async task => { calls++; stages.push(task.reviewStage);
      return task.reviewStage === 'initial-draft' ? { issues: [{ kind: 'fact', sentence: 'T1',
        reason: '“滴下冰冷水珠”把持续的薄水雾变成新水滴事件，来源不支持。', sourceIds: ['S1'] }], relations: [] } : { issues: [] }; },
    repair: async input => { calls++; stages.push('repair');
      assert.equal(input.sourceIssues[0].original, narrative);
      assert.ok(input.inspection.qualityResult.errors.some(issue => issue.code === 'initial_source_review_issue'));
      assert.ok(input.reviewPlan.sources.some(item => item.id === 'S1'));
      return { scene: { narrative: repaired }, inspection: program() }; },
  });
  assert.equal(calls, 4); assert.deepEqual(stages, ['initial-draft', 'repair', 'source-semantic']);
  assert.equal(result.inspection.passed, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, repaired).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, narrative).valid, false);
  assert.equal(result.diagnostic.initialReview.publicationReady, false);
});

test('初审入口再次检查时预算已耗尽，保持明确未审而不抛空收据异常或请求新模型', async () => {
  let checks = 0;
  const result = await runSourceReviewedDraft({ card: cardFixture(), scene: { narrative: original }, inspection: program(),
    remainingCalls: () => ++checks === 1 ? 2 : 0,
    request: async () => assert.fail('expired operation must not request a model'),
    repair: async () => assert.fail('no repair without original budget') });
  assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.reviewCalls, 0);
  assert.equal(result.diagnostic.initialReview.status, 'not_run_budget');
  assert.equal(result.receipt.reviewCompleted, false);
});

test('初审事实问题原句和完整段落未动，末审空issues也不能静默抹去旧否定', async () => {
  const context = cardFixture(); const narrative = '空气里没有闷人的潮气。';
  let calls = 1;
  const result = await runSourceReviewedDraft({ card: context, scene: { narrative }, inspection: program(),
    remainingCalls: () => 4 - calls,
    request: async task => { calls++;
      return task.reviewStage === 'initial-draft' ? { issues: [{ kind: 'fact', sentence: 'T1',
        reason: '“没有闷人的潮气”新增了给定来源没有确认的空气湿度。', sourceIds: ['S1'] }], relations: [] } : { issues: [] }; },
    repair: async () => { calls++; return { scene: { narrative: `${narrative}\n\n我还在看着墙面。` }, inspection: program() }; } });
  assert.equal(calls, 4); assert.equal(result.receipt.reviewCompleted, true);
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.publicationReady, false);
  assert.equal(result.diagnostic.unresolvedInitialSourceIssues.length, 1);
  assert.ok(result.inspection.qualityResult.errors.some(issue => issue.code === 'initial_source_issue_unresolved'));
});
