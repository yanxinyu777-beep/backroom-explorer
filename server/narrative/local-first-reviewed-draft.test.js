import assert from 'node:assert/strict';
import test from 'node:test';
import { runLocalFirstReviewedDraft } from './local-first-reviewed-draft.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

// These short substituted bodies verify orchestration, not literary quality.
const original = '我往前走了两步。风吹过墙面。';
const middle = '我往前走了两步。墙面是白色的。';
const final = '我看着白色墙面。';
const fault = (code, details) => ({ code, severity: 'high', message: code, details });
const inspect = (errors = []) => ({ passed: !errors.length,
  qualityResult: { valid: !errors.length, errors, score: errors.length ? 42 : 93 } });
const move = () => fault('unauthorized_relocation', ['我往前走了两步']);
function cardFixture() {
  const text = '墙面是白色的。';
  return { action: '观察墙面', result: '看清墙面',
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }],
      writingUnits: [{ id: 'wall', role: 'observation', text, originalText: text,
        sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } };
}
function setup({ candidates = [{ scene: { narrative: final }, inspection: inspect() }],
  initial = inspect([move()]), replies = [{ issues: [] }], used = 1 } = {}) {
  let calls = used; const events = []; const card = cardFixture();
  const run = (extra = {}) => runLocalFirstReviewedDraft({ card,
    scene: { narrative: original }, inspection: initial,
    remainingCalls: () => 4 - calls,
    repair: async input => { assert.ok(calls < 3, 'reserve a final review'); calls++;
      events.push({ type: 'repair', input }); return candidates.shift(); },
    request: async task => { assert.ok(calls < 4); calls++;
      events.push({ type: 'review', task }); return replies.shift(); }, ...extra });
  return { card, events, run, calls: () => calls,
    recordRecomposition: () => { assert.ok(calls < 3, 'reserve final review'); calls++; events.push({ type: 'recompose' }); } };
}

test('已知本地错误先修，再对准确最终全文完整审一次；原4次额度不变', async () => {
  const f = setup(); const result = await f.run();
  assert.deepEqual(f.events.map(row => row.type), ['repair', 'review']);
  assert.equal(f.calls(), 3); assert.equal(result.inspection.passed, true);
  assert.equal(f.events[0].input.scene.narrative, original);
  assert.ok(f.events[0].input.inspection.qualityResult.errors.some(row => row.code === 'unauthorized_relocation'));
  assert.ok(f.events[1].task.user.endsWith('[T1]' + final));
  assert.equal(result.diagnostic.localRepairCalls, 1); assert.equal(result.diagnostic.reviewCalls, 1);
  assert.equal(result.diagnostic.draftCount, 2);
  assert.equal(result.diagnostic.literaryAcceptance, false);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, f.card, final).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(result.receipt, f.card, original).valid, false);
});

test('一次修稿不够时，剩下槽位用于有证据提升的第二次修稿，而非提前审坏稿', async () => {
  const f = setup({ initial: inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]),
    candidates: [{ scene: { narrative: middle }, inspection: inspect([move()]) },
      { scene: { narrative: final }, inspection: inspect() }] });
  const result = await f.run();
  assert.deepEqual(f.events.map(row => row.type), ['repair', 'repair', 'review']);
  assert.equal(f.calls(), 4); assert.equal(result.inspection.passed, true);
  assert.equal(f.events[1].input.scene.narrative, middle);
  assert.equal(result.diagnostic.draftCount, 3);
  assert.equal(result.diagnostic.localRepairCalls, 2); assert.equal(result.diagnostic.reviewCalls, 1);
});

test('有新定位明细但计数确有提升时只作未审工作输入，不替换保留稿或发证', async () => {
  const f = setup({ initial: inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]),
    candidates: [{ scene: { narrative: '我走进新房间。' }, inspection: inspect([
      fault('unauthorized_relocation', ['我走进新房间'])]) }] });
  const result = await f.run();
  assert.equal(f.calls(), 3); assert.deepEqual(f.events.map(row => row.type), ['repair', 'repair']);
  assert.equal(result.scene.narrative, original); assert.equal(result.inspection.passed, false);
  assert.equal(result.receipt.reviewCompleted, false);
  assert.equal(result.diagnostic.attempts[0].protectedEvidenceRetained, false);
  assert.equal(result.diagnostic.attempts[0].accepted, false);
  assert.equal(result.diagnostic.attempts[0].workingInputSelected, true);
  assert.equal(f.events[1].input.inspection.qualityResult.errors[0].details[0], '我走进新房间');
});

test('未审工作稿修干净后仍须实际终审，终审否定照常拦截且不追加第五次', async () => {
  const f = setup({ initial: inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]),
    candidates: [{ scene: { narrative: '我走进新房间。' }, inspection: inspect([
      fault('unauthorized_relocation', ['我走进新房间'])]) }, { scene: { narrative: final }, inspection: inspect() }],
    replies: [{ issues: [{ kind: 'fact', sentence: 'T1', reason: '终审仍有来源否定，工作输入不能覆盖这份实际否定证据。' }] }] });
  const result = await f.run(); assert.equal(f.calls(), 4);
  assert.deepEqual(f.events.map(row => row.type), ['repair', 'repair', 'review']);
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.publicationReady, false);
  assert.equal(result.receipt.issues.length, 1);
});

test('完全不改或没有可量提升的修订立即停，不重新审同一坏稿赌空列表', async () => {
  const f = setup({ candidates: [{ scene: { narrative: original }, inspection: inspect([move()]) }] });
  const result = await f.run({ recompose: async () => assert.fail('no recomposition of a replayed failure') });
  assert.equal(f.calls(), 2);
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.status, 'local_repair_no_safe_improvement');
  assert.equal(result.diagnostic.reviewCalls, 0);
});

test('多项改善却引入新问题，按原素材另写一次并保留终审；终审否定仍然阻断', async () => {
  const regress = { scene: { narrative: '我听见怪物在追我。' }, inspection: inspect([fault('safe_level_forced_threat')]) };
  for (const reviewIssues of [[], [{ kind: 'fact', sentence: 'T1', reason: '模拟终审的明确否定仍然应该阻断提交。' }]]) {
    const f = setup({ initial: inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]),
      candidates: [regress], replies: [{ issues: reviewIssues }] });
    const result = await f.run({ recompose: async ({ scene, failedRevision, draftAttempt }) => {
      f.recordRecomposition();
      assert.equal(scene.narrative, original, 'the newly invalid edit does not become the base');
      assert.equal(draftAttempt, 3);
      assert.deepEqual(failedRevision.improved, ['unauthorized_relocation', 'unsupported_scene_assertion']);
      assert.deepEqual(failedRevision.regressed, ['safe_level_forced_threat']);
      return { scene: { narrative: final }, inspection: inspect() };
    } });
    assert.deepEqual(f.events.map(row => row.type), ['repair', 'recompose', 'review']);
    assert.equal(f.calls(), 4);
    assert.equal(result.diagnostic.draftCount, 3);
    assert.equal(result.diagnostic.recompositionCalls, 1);
    assert.equal(result.diagnostic.publicationReady, reviewIssues.length === 0);
  }
});

test('没有同时修订和终审的余量，或只修掉一类错误，不启动重组', async () => {
  const initial = inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]);
  for (const [used, faults] of [[2, [fault('safe_level_forced_threat')]],
    [1, [move(), fault('safe_level_forced_threat')]]]) {
    const f = setup({ initial, used, candidates: [{ scene: { narrative: '我听见怪物在追我。' }, inspection: inspect(faults) }] });
    const result = await f.run({ recompose: async () => assert.fail('must not recompose') });
    assert.equal(result.diagnostic.publicationReady, false);
    assert.equal(result.diagnostic.recompositionCalls, 0);
    assert.deepEqual(f.events.map(row => row.type), ['repair']);
  }
});

test('贴近展示线的短修订只作下一稿输入，不审短稿且为最终正文保留第四次', async () => {
  const short = '我没有离开眼前这段走道。'.repeat(50);
  assert.equal(short.match(/\p{Script=Han}/gu).length, 550);
  const f = setup({ initial: inspect([move(), fault('unsupported_scene_assertion', ['风吹过墙面'])]),
    candidates: [{ scene: { narrative: short }, unpublishedOnly: true,
      inspection: inspect([fault('narrative_under_literary_floor')]) },
    { scene: { narrative: final }, inspection: inspect() }] });
  const result = await f.run();
  assert.deepEqual(f.events.map(row => row.type), ['repair', 'repair', 'review']);
  assert.equal(f.events[1].input.scene.narrative, short);
  assert.match(f.events[2].task.user, /我看着白色墙面。$/u);
  assert.equal(result.scene.narrative, final);
  assert.equal(result.diagnostic.attempts[0].reason, 'unpublished_shorter_improved_input_only');
  assert.equal(result.diagnostic.attempts[0].accepted, false);
  assert.equal(f.calls(), 4);
});

test('短修订若新增非字数缺陷，或已无二次修订和最终复核的名额，继续保留原稿', async () => {
  const short = '这是一段不到展示线的原始候选。'.repeat(40);
  for (const [used, extra] of [[2, []], [1, [fault('unowned_held_item', ['凭空物品'])]]]) {
    const f = setup({ used, candidates: [{ scene: { narrative: short }, unpublishedOnly: true,
      inspection: inspect([fault('narrative_under_literary_floor'), ...extra]) }] });
    const result = await f.run();
    assert.equal(result.scene.narrative, original);
    assert.equal(result.inspection.passed, false);
    assert.deepEqual(f.events.map(row => row.type), ['repair']);
    assert.equal(result.receipt.reviewCompleted, false);
  }
});

test('本地清洁也不能绕过全文审查的事实否定，原预算不加第五次', async () => {
  const f = setup({ replies: [{ issues: [{ kind: 'fact', sentence: 'T1',
    reason: '这是一条明确的来源否定测试，不代表实际文学判定。' }] }] });
  const result = await f.run();
  assert.equal(result.inspection.passed, false); assert.equal(result.diagnostic.publicationReady, false);
  assert.equal(f.calls(), 3); assert.equal(result.receipt.issues.length, 1);
});

test('本地干净的稿只做一份完整复核，进展与来源视图共享同一实际答复', async () => {
  const f = setup({ initial: inspect() }); const result = await f.run();
  assert.equal(f.calls(), 2); assert.deepEqual(f.events.map(row => row.type), ['review']);
  assert.equal(result.diagnostic.progressSharesFullReviewResponse, true);
  assert.equal(result.inspection.passed, true); assert.equal(result.diagnostic.localRepairCalls, 0);
});

test('剩一槽且仍有本地硬错误，或已耗尽预算，都不能修新稿后免审', async () => {
  for (const used of [3, 4]) {
    const f = setup({ used }); const result = await f.run();
    assert.equal(f.calls(), used); assert.equal(f.events.length, 0);
    assert.equal(result.inspection.passed, false); assert.equal(result.receipt.reviewCompleted, false);
  }
});

test('缺来源在写稿前即停止；修稿中改变动作语境也不能给旧授权发证', async () => {
  const f = setup(); const card = cardFixture(); card.levelFacts.validationSourceRecords = [];
  assert.equal((await f.run({ card })).diagnostic.status, 'ineligible_source_input');
  assert.equal(f.events.length, 0);
  const g = setup();
  const result = await g.run({ repair: async () => {
    g.card.action = '进入房间'; return { scene: { narrative: final }, inspection: inspect() };
  } });
  assert.equal(result.diagnostic.status, 'changed_review_context');
  assert.equal(result.inspection.passed, false); assert.equal(result.receipt.reviewCompleted, false);
});

test('取消后不能为修订或审稿再花请求', async () => {
  const f = setup(); const controller = new AbortController(); controller.abort(new Error('test-cancelled'));
  await assert.rejects(f.run({ signal: controller.signal }), /test-cancelled/u);
  assert.equal(f.events.length, 0); assert.equal(f.calls(), 1);
});
