import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

const makeCard = () => {
  const text = '墙面覆着一层薄水雾。';
  return { action: '原地观察墙面', result: '看清墙面', protagonist: {},
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }], writingUnits: [{ id: 'wall',
      role: 'observation', text, originalText: text,
      sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } };
};
const inspection = (codes = []) => ({ passed: codes.length === 0,
  qualityResult: { valid: codes.length === 0, score: codes.length ? 42 : 93,
    errors: codes.map(code => ({ code, severity: 'high', message: `待修问题：${code}` })) } });
const body = (word = '初稿') => `${word}里，我看着墙面。\n\n薄水雾覆在墙上。`;
// These tiny mock narratives/inspections exercise accounting and binding only,
// never the real 500-Han/literary gates or a claim that their prose is good.
const fact = (reason = '正文写入了来源未确认的新的物理性质。') => ({ kind: 'fact', sentence: 'T1', reason });
const replay = async file => JSON.parse(await readFile(new URL(`../../artifacts/text-validation/${file}`, import.meta.url), 'utf8'));
function setup({ replies = [{ issues: [] }], candidates = [], codes = [], calls = 1, ceiling = 8 } = {}) {
  const card = makeCard(); const events = []; const diagnostics = []; let used = calls;
  return { card, events, diagnostics, used: () => used,
    run: (extra = {}) => runIterativeSourceReviewedDraft({ card, scene: { narrative: body() }, inspection: inspection(codes),
      remainingCalls: () => ceiling - used, maxDrafts: 4,
      request: async task => { assert.ok(used < ceiling); used++; events.push({ type: task.reviewStage, task });
        return replies.shift(); },
      repair: async input => { assert.ok(ceiling - used >= 2, 'reserve this new draft full review');
        used++; events.push({ type: 'repair', input }); const next = candidates.shift();
        return next && { scene: { narrative: next.narrative }, inspection: inspection(next.codes) }; },
      onDiagnostic: event => diagnostics.push(event), ...extra }) };
}

test('候选首稿完整六类复核通过立即结束，不复制一次初审冒充两次独立复核', async () => {
  const state = setup(); const result = await state.run();
  assert.equal(state.used(), 2); assert.deepEqual(state.events.map(item => item.type), ['source-semantic']);
  assert.equal(result.inspection.passed, true); assert.equal(result.diagnostic.draftCount, 1);
  assert.equal(result.diagnostic.reviewCalls, 1); assert.equal(result.diagnostic.initialReview, undefined);
  assert.equal(result.diagnostic.literaryAcceptance, false);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, body()).valid, true);
});

test('定向修稿超时可在原账内恢复一次；旧诊断原样传给替代编辑，终审绑定新正文', async () => {
  for (const mode of ['corrected', 'unchanged-negative', 'no-budget', 'deadline']) {
    const card = makeCard(), original = body(), corrected = body('修订');
    const steps = []; const diagnostics = []; let used = 1;
    const ceiling = mode === 'no-budget' ? 4 : 6;
    const controller = new AbortController();
    const handler = runIterativeSourceReviewedDraft({ card, scene: { narrative: original }, inspection: inspection(),
      reserveRepairPair: true, maxDrafts: 3, remainingCalls: () => ceiling - used,
      signal: controller.signal, onDiagnostic: row => diagnostics.push(row),
      request: async () => { used++; steps.push('review'); return { issues: steps.length === 1 ? [fact()] : [] }; },
      repair: async () => {
        used++; steps.push('timeout');
        if (mode === 'deadline') controller.abort(Object.assign(new Error('original deadline'), { code: 'SCENE_MODEL_TIMEOUT' }));
        throw Object.assign(new Error('repair deadline'), { code: 'SCENE_MODEL_TIMEOUT' });
      },
      recoverTimedRepair: ({ scene, sourceIssues, draftAttempt }) => {
        assert.equal(scene.narrative, original);
        assert.equal(sourceIssues[0].original, '初稿里，我看着墙面。');
        assert.equal(draftAttempt, 3);
        return { mode: 'located-sentences', run: async () => {
          assert.ok(ceiling - used >= 2, 'recovery must leave one full review');
          used++; steps.push('recovery');
          return { scene: { narrative: mode === 'unchanged-negative' ? `${original}远处一动不动。` : corrected }, inspection: inspection() };
        } };
      } });
    if (mode === 'deadline') {
      await assert.rejects(handler, { code: 'SCENE_MODEL_TIMEOUT' });
      assert.equal(used, 3);
      continue;
    }
    const result = await handler;
    assert.equal(diagnostics.filter(row => row.stage === 'reviewed_edit_timed_out').length, 1);
    if (mode === 'no-budget') {
      assert.deepEqual(steps, ['review', 'timeout']);
      assert.equal(result.diagnostic.status, 'repair_timeout_no_safe_capacity');
      assert.equal(result.diagnostic.publicationReady, false);
      continue;
    }
    assert.deepEqual(steps, ['review', 'timeout', 'recovery', 'review']);
    assert.equal(used, 5);
    assert.equal(result.diagnostic.editTimeoutRecovered, true);
    assert.equal(result.diagnostic.publicationReady, mode === 'corrected');
    if (mode === 'corrected') {
      assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, corrected).valid, true);
      assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, original).valid, false);
    }
  }
});

test('四稿逐轮实质减少完整程序缺陷，每一稿自身实际全文复核，最多8次', async () => {
  const state = setup({ codes: ['narrative_report_voice', 'memory_repetition', 'dynamic_phrase_repetition'],
    replies: Array.from({ length: 4 }, () => ({ issues: [] })), candidates: [
      { narrative: body('二稿'), codes: ['memory_repetition', 'dynamic_phrase_repetition'] },
      { narrative: body('三稿'), codes: ['dynamic_phrase_repetition'] },
      { narrative: body('终稿'), codes: [] },
    ] });
  const result = await state.run();
  assert.equal(state.used(), 8); assert.equal(result.diagnostic.draftCount, 4);
  assert.equal(result.diagnostic.repairCalls, 3); assert.equal(result.diagnostic.reviewCalls, 4);
  assert.equal(result.inspection.passed, true); assert.equal(result.scene.narrative, body('终稿'));
  assert.deepEqual(state.events.map(item => item.type), ['source-semantic', 'repair', 'source-semantic', 'repair', 'source-semantic', 'repair', 'source-semantic']);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, body('终稿')).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, body('初稿')).valid, false);
});

test('连续两次仅换词而缺陷未减，停止并保留旧最佳，不机械用满四稿', async () => {
  const state = setup({ codes: ['narrative_report_voice'], replies: [{ issues: [] }, { issues: [] }, { issues: [] }],
    candidates: [{ narrative: body('换词一'), codes: ['narrative_report_voice'] },
      { narrative: body('换词二'), codes: ['narrative_report_voice'] }] });
  const result = await state.run();
  assert.equal(state.used(), 6); assert.equal(result.diagnostic.status, 'consecutive_no_improvement');
  assert.equal(result.scene.narrative, body()); assert.equal(result.inspection.passed, false);
  assert.equal(state.events.filter(item => item.type === 'repair')[1].input.previousAttempt.reason, 'no_measured_improvement');
});

test('后稿只添结尾，父段完全没动，空审稿不得洗掉前一稿准确来源否定', async () => {
  const state = setup({ replies: [{ issues: [fact()] }, { issues: [] }],
    candidates: [{ narrative: `${body()}\n\n我仍看着那里。`, codes: [] }] });
  const result = await state.run({ maxDrafts: 2 });
  assert.equal(state.used(), 4); assert.equal(result.inspection.passed, false);
  assert.ok(result.diagnostic.drafts[1].unresolvedKnownIssues.length > 0);
});

test('早审知错原句不改、只改同段邻句，空终审不覆盖已知事实否定', async () => {
  const changedNeighbour = body().replace('\n\n', '墙面离得不远。\n\n');
  const state = setup({ ceiling: 4, replies: [{ issues: [fact()] }, { issues: [] }],
    candidates: [{ narrative: changedNeighbour, codes: [] }] });
  const result = await state.run({ maxDrafts: 2, reserveRepairPair: true });
  assert.equal(state.used(), 4);
  assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.drafts[1].unresolvedKnownIssues[0].original, '初稿里，我看着墙面。');
  assert.deepEqual(state.diagnostics.filter(row => row.stage === 'source_semantic_review').map(row => row.reviewStage),
    ['first_draft_diagnosis', 'draft_final']);
});

test('早审只返回空错误格式时，已查出本地错误就继续修，改后仍须有效终审', async () => {
  const local = ['narrative_report_voice'];
  const state = setup({ ceiling: 4, codes: local, replies: [{ edits: [] }, { issues: [] }],
    candidates: [{ narrative: body('修正'), codes: [] }] });
  const result = await state.run({ maxDrafts: 2, reserveRepairPair: true });
  assert.equal(state.used(), 4);
  assert.deepEqual(state.events.map(item => item.type), ['source-semantic', 'repair', 'source-semantic']);
  assert.deepEqual(state.events[1].input.inspection.qualityResult.errors.map(row => row.code), local);
  assert.equal(result.inspection.passed, true);
  assert.equal(result.diagnostic.drafts[0].receipt.reviewCompleted, false);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, body('修正')).valid, true);
  const unknown = setup({ ceiling: 4, codes: local, replies: [{ edits: ['未知字段里的事实否定'] }] });
  const blocked = await unknown.run({ maxDrafts: 2, reserveRepairPair: true });
  assert.equal(unknown.used(), 2); assert.equal(blocked.inspection.passed, false);
  assert.ok(blocked.receipt.protocolHolds.length);
});

test('改稿未过本地硬门不再消耗终审名额，也不能返回未审正文', async () => {
  const codes = ['narrative_report_voice'];
  const state = setup({ ceiling: 4, codes, candidates: [{ narrative: body('仍有硬错'), codes }] });
  const result = await state.run({ maxDrafts: 2, reserveRepairPair: true });
  assert.equal(state.used(), 3);
  assert.equal(result.diagnostic.status, 'edited_draft_failed_local_check');
  assert.equal(result.inspection.passed, false);
  assert.equal(result.scene.narrative, body());
  assert.ok(state.diagnostics.some(row => row.stage === 'edited_draft_local_hold' && row.defects.narrative_report_voice));
});

test('新开局有额外一对额度时，实质改进稿继续修，第三稿仍有独立终审且只用六次', async () => {
  const state = setup({ ceiling: 6, codes: ['character_memory_scope', 'unchosen_device_operation'],
    replies: [{ issues: [] }, { issues: [] }, { issues: [] }], candidates: [
      { narrative: body('已保留正确往事'), codes: ['unchosen_device_operation'] },
      { narrative: body('已改掉未选设备操作'), codes: [] },
    ] });
  const result = await state.run({ reserveRepairPair: true, maxDrafts: 3 });
  assert.equal(state.used(), 6);
  assert.equal(result.diagnostic.draftCount, 3);
  assert.equal(result.inspection.passed, true);
  assert.deepEqual(state.events.map(row => row.type), ['source-semantic', 'repair', 'source-semantic', 'repair', 'source-semantic']);
  const repair = state.events.filter(row => row.type === 'repair').at(-1).input;
  assert.deepEqual(repair.inspection.qualityResult.errors.map(issue => issue.code), ['unchosen_device_operation']);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, body('已改掉未选设备操作')).valid, true);
});

test('有额外一对调用也不机械重复，改词却没有减少硬错时停止在第三次', async () => {
  const codes = ['unchosen_device_operation'];
  const state = setup({ ceiling: 6, codes, candidates: [{ narrative: body('同一错误换词'), codes }] });
  const result = await state.run({ reserveRepairPair: true, maxDrafts: 3 });
  assert.equal(state.used(), 3);
  assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.status, 'edited_draft_failed_local_check');
  assert.equal(result.diagnostic.attempts.at(-1).measuredLocalImprovement, false);
});

test('非法非空related保留否定与hold，不用新稿或空答复洗掉', async () => {
  const state = setup({ replies: [{ issues: [{ ...fact(), related: 'S1' }] }] });
  const result = await state.run(); assert.equal(state.used(), 2);
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.repairCalls, 0);
  assert.ok(result.receipt.protocolHolds.length); assert.equal(result.receipt.issues.length, 1);
});

test('C-338 真实二稿审查只缺关联第二句：后两次用于修已定位内容和终审；原问题不因审空而消失', async () => {
  const evidence = await replay('replay-2026-11-29T13-25-44-038Z-level-c-338-058e7620-73e8-436b-b0ef-c27d6f6f578b.json');
  const [initial, partial] = evidence.drafts.map(({ paragraphs }) => paragraphs.join('\n\n'));
  const partialAudit = evidence.reviewResponses[1].response;
  const unresolved = evidence.revisions[1].drafts[1].receipt.unboundFindings[0].target.original;
  assert.ok(partial.includes(unresolved));
  for (const variant of ['unchanged', 'rewritten', 'unlocated']) {
    const card = makeCard();
    let used = 1; const edits = []; const reviews = []; const events = [];
    const replacement = Array.from({ length: 65 }, (_, index) => `独立调度测试，只验证修订绑定与原额度（${index}）。`).join('');
    const final = variant === 'unchanged' ? `${replacement}\n\n${unresolved}` : replacement;
    const result = await runIterativeSourceReviewedDraft({ card,
      scene: { narrative: initial }, inspection: inspection(['unsupported_scene_assertion']),
      bestEffort: true, reserveRepairPair: true, maxDrafts: 3, remainingCalls: () => 6 - used,
      onDiagnostic: row => events.push(row), request: async task => {
        used++; reviews.push(task);
        return reviews.length === 1 ? evidence.reviewResponses[0].response : reviews.length === 2
          ? variant === 'unlocated' ? { issues: [...partialAudit.issues, { kind: 'fact', sentence: 'T999', reason: '未知位置' }] }
            : partialAudit : { issues: [] };
      }, repair: async input => {
        assert.ok(6 - used >= 2); used++; edits.push(input);
        return edits.length === 1 ? { scene: { narrative: partial }, inspection: inspection(['narrative_report_voice']) }
          : { scene: { narrative: final }, inspection: inspection() };
      }, recomposeQuietly: () => assert.fail('精确定位的问题不应再交给全稿重写') });
    if (variant === 'unlocated') {
      assert.equal(used, 4);
      assert.equal(result.inspection.passed, false);
      assert.equal(edits.length, 1);
      continue;
    }
    assert.equal(used, 6);
    assert.equal(edits[1].scene.narrative, partial);
    assert.equal(edits[1].sourceIssues.length, 4);
    assert.ok(edits[1].inspection.qualityResult.errors.some(row => row.code === 'unbound_review_target_unresolved' && row.excerpt === unresolved));
    assert.equal(result.diagnostic.drafts[1].receipt.reviewCompleted, false);
    assert.equal(result.inspection.passed, variant === 'rewritten');
    assert.equal(result.diagnostic.drafts[2].relationTargets.length, variant === 'unchanged' ? 1 : 0);
    assert.ok(events.some(row => row.stage === 'repair_after_partially_located_review' && !row.publicationReady));
    if (variant === 'rewritten') assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, final).valid, true);
  }
});

test('C-770 真实首稿仅431字且写入未结算路径：不先审已知不合格全文，另起一稿后独立复核', async () => {
  const evidence = await replay('replay-2026-11-29T14-42-28-794Z-level-c-770-3d27eba4-43a2-4256-87a2-1753083010df.json');
  const original = evidence.drafts[0].paragraphs.join('\n\n');
  const originalInspection = inspection(Object.keys(evidence.revisions[0].metrics.defects));
  const replacement = Array.from({ length: 65 }, (_, index) => `重写验收只检查调度，不代表真实小说验收（${index}）。`).join('');
  const card = makeCard(); let used = 1; const steps = []; const diagnostics = [];
  const result = await runIterativeSourceReviewedDraft({ card, scene: { narrative: original }, inspection: originalInspection,
    remainingCalls: () => 6 - used, maxDrafts: 3, bestEffort: true, reserveRepairPair: true,
    request: async () => { steps.push('review'); used++; return { issues: [] }; },
    repair: () => assert.fail('有时间干净重写时不继承不存在的走廊'),
    recomposeQuietly: async () => {
      steps.push('recompose'); used++;
      return { scene: { narrative: replacement }, inspection: inspection() };
    }, onDiagnostic: row => diagnostics.push(row) });
  assert.deepEqual(steps, ['recompose', 'review']);
  assert.equal(used, 3);
  assert.equal(result.inspection.passed, true);
  assert.equal(result.diagnostic.drafts[0].receipt.reviewCompleted, false);
  assert.ok(diagnostics.some(row => row.stage === 'source_semantic_review_deferred' && row.reason === 'incomplete_and_conflicts_with_scene'));
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, replacement).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, card, original).valid, false);
});

test('请求中行动改变即失效，不能按被改后的上下文重新审到通过', async () => {
  const state = setup(); const result = await state.run({ request: async () => {
    state.card.action = '拿起瓶子'; return { issues: [] }; } });
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.status, 'changed_review_context');
  assert.ok(result.inspection.qualityResult.errors.some(issue => issue.code === 'source_semantic_review_incomplete'));
});

test('无预算不请求，只有最后一个复核槽仍可完整验收同一未编辑稿', async () => {
  const empty = setup({ calls: 8 }); const failed = await empty.run();
  assert.equal(empty.events.length, 0); assert.equal(failed.inspection.passed, false);
  const last = setup({ calls: 7 }); const result = await last.run();
  assert.equal(last.used(), 8); assert.equal(result.inspection.passed, true);
});

test('线上六次规则：实际 HTTP 只余两次且初稿有硬错时优先修订，保留最后一槽终审', async () => {
  for (const issues of [[], [fact()]]) {
    const revised = body('已修订');
    const state = setup({ calls: 4, ceiling: 6, codes: ['unsupported_scene_assertion'], replies: [{ issues }],
      candidates: [{ narrative: revised, codes: [] }] });
    const result = await state.run({ bestEffort: true, reserveRepairPair: true, maxDrafts: 3 });
    assert.equal(state.used(), 6);
    assert.deepEqual(state.events.map(row => row.type), ['repair', 'source-semantic']);
    assert.deepEqual(state.events[0].input.inspection.qualityResult.errors.map(issue => issue.code), ['unsupported_scene_assertion']);
    assert.ok(state.diagnostics.some(row => row.stage === 'source_semantic_review_deferred' && row.remainingCalls === 2));
    assert.equal(result.inspection.passed, !issues.length);
    if (!issues.length) assert.equal(validateSourceSemanticReviewReceipt(result.receipt, state.card, revised).valid, true);
  }
});

test('修订必须保留终审槽，HTTP余量在修订中用尽则保留旧稿拒绝新稿', async () => {
  const state = setup({ codes: ['narrative_report_voice'] }); let available = 3;
  const result = await state.run({ remainingCalls: () => available,
    request: async () => { available--; return { issues: [] }; },
    repair: async () => { available = 0; return { scene: { narrative: body('未经终审') }, inspection: inspection() }; } });
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.status, 'final_review_not_run_budget');
  assert.equal(result.scene.narrative, body()); assert.equal(result.diagnostic.reviewCalls, 1);
});

test('同稿空格式协议只恢复一次，任务逐字相同且不是多造一稿', async () => {
  const state = setup({ replies: [{ edits: [] }, { issues: [] }] }); const result = await state.run();
  assert.equal(state.used(), 3); assert.equal(result.inspection.passed, true);
  assert.equal(result.diagnostic.draftCount, 1); assert.equal(result.diagnostic.reviewCalls, 2);
  assert.deepEqual(state.events[0].task, state.events[1].task);
});

test('格式恢复也占总8调用，后续剩一槽时不能再写第四稿后免审', async () => {
  const state = setup({ codes: ['narrative_report_voice', 'memory_repetition', 'dynamic_phrase_repetition'],
    replies: [{ edits: [] }, { issues: [] }, { issues: [] }, { issues: [] }], candidates: [
      { narrative: body('二稿'), codes: ['memory_repetition', 'dynamic_phrase_repetition'] },
      { narrative: body('三稿'), codes: ['dynamic_phrase_repetition'] },
    ] });
  const result = await state.run(); assert.equal(state.used(), 7);
  assert.equal(result.diagnostic.draftCount, 3); assert.equal(result.diagnostic.status, 'insufficient_repair_and_review_budget');
  assert.equal(result.inspection.passed, false); assert.equal(result.scene.narrative, body('三稿'));
});

test('没有改动立即停止，不请求一份空终审来掩盖原缺陷', async () => {
  const state = setup({ codes: ['narrative_report_voice'], candidates: [{ narrative: body(), codes: [] }] });
  const result = await state.run(); assert.equal(state.used(), 3);
  assert.equal(result.diagnostic.status, 'repair_no_change'); assert.equal(result.inspection.passed, false);
});

test('退步不覆盖更好稿，下一修订看到实测退步而不是过时初稿结果', async () => {
  const state = setup({ codes: ['narrative_report_voice'], replies: [{ issues: [] }, { issues: [] }, { issues: [] }],
    candidates: [{ narrative: body('退步稿'), codes: ['narrative_report_voice', 'unsupported_scene_assertion'] },
      { narrative: body('已修好'), codes: [] }] });
  const result = await state.run(); const repairs = state.events.filter(item => item.type === 'repair');
  assert.equal(repairs[1].input.scene.narrative, body());
  assert.equal(repairs[1].input.previousAttempt.reason, 'regression');
  assert.ok(repairs[1].input.previousAttempt.regressed.includes('unsupported_scene_assertion'));
  assert.equal(result.scene.narrative, body('已修好')); assert.equal(result.inspection.passed, true);
});

test('来源和角色状态在请求中变更分别失效，不能重新绑定变更后的世界', async () => {
  for (const mutate of [card => { card.protagonist.memoryCue = '新往事'; },
    card => { card.levelFacts.validationSourceRecords[0].text = '另一个出处'; }]) {
    const state = setup(); let calls = 0;
    const result = await state.run({ request: async () => { calls++; mutate(state.card); return { issues: [] }; } });
    assert.equal(calls, 1); assert.equal(result.inspection.passed, false);
    assert.equal(result.diagnostic.status, 'changed_review_context');
  }
});

test('来源缺失、修订返回残缺、请求失败均停止，不偷偷切别的模型', async () => {
  const noSource = setup(); noSource.card.levelFacts.validationSourceRecords = [];
  const absent = await noSource.run(); assert.equal(noSource.events.length, 0);
  assert.equal(absent.diagnostic.status, 'ineligible_source_input');
  const partial = setup({ codes: ['narrative_report_voice'] });
  const incomplete = await partial.run({ repair: async () => null });
  assert.equal(incomplete.diagnostic.status, 'repair_result_incomplete'); assert.equal(incomplete.inspection.passed, false);
  const unavailable = setup(); const failed = await unavailable.run({ request: async () => { throw new Error('provider unavailable'); } });
  assert.equal(failed.diagnostic.status, 'full_review_incomplete'); assert.equal(failed.diagnostic.reviewCalls, 1);
  assert.equal(failed.inspection.passed, false);
});

test('取消立即传播，不能吞取消后继续改写或复核', async () => {
  const state = setup(); const controller = new AbortController();
  await assert.rejects(state.run({ signal: controller.signal, request: async () => {
    controller.abort(new Error('user cancelled')); throw controller.signal.reason;
  } }), /user cancelled/u);
  assert.equal(state.events.filter(item => item.type === 'repair').length, 0);
});

test('候选稿数只允许1至4，不能从任意调用预算推导无限重写', async () => {
  for (const maxDrafts of [0, 5, Infinity, 2.5, '4']) {
    const state = setup(); await assert.rejects(state.run({ maxDrafts }), /Invalid maximum prose drafts/u);
    assert.equal(state.events.length, 0);
  }
});
