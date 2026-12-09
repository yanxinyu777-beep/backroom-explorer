import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask, decodeSourceSemanticReview,
  createSourceSemanticReviewReceipt, createSourceReviewCorrectionPlan, buildSourceReviewCorrectionTask,
  decodeSourceReviewCorrection, validateSourceSemanticReviewReceipt, SOURCE_SEMANTIC_REVIEW_SYSTEM } from './source-semantic-review.js';
import { correctionDigest, buildReviewCorrectionTask } from './review-protocol-correction.js';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';
import { runSourceReviewedDraft } from './source-reviewed-draft.js';
import { createInitialDraftReviewPlan, createInitialDraftReviewReceipt,
  validateInitialDraftReviewReceipt } from './initial-draft-review.js';

const source = '你总能在洗手台和浴缸边缘找到沐浴露和洗发水。';
const body = '我看向洗手台，边缘摆着沐浴露和洗发水，瓶身没有划痕。\n\n我没有挪动，只看见水光。';
const oldReason = '洗手台与浴缸边缘均有沐浴露和洗发水，正文仅提洗手台，未覆盖“浴缸边缘”这一来源指定位置，条件指代不完整。';
const originalFinding = () => ({ kind: 'link', sentence: 'T1', reason: oldReason, related: '' });
const coverage = (extra = {}) => ({ id: 'F1', disposition: 'coverage-only', sentence: 'T1',
  observed: '洗手台', omitted: '浴缸边缘', ...extra });
const response = (resolution = coverage(), issues = []) => ({ issues, resolutions: [resolution] });
const fact = () => ({ kind: 'fact', sentence: 'T2', reason: '后句断言没有挪动，但未确认水光是当前位置所见。' });
function cardFixture(text = source, unitExtra = {}) {
  return { action: '原地观察洗手台', result: '看清洗手台', protagonist: {},
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
    sourceScope: { version: 1, levelSlug: 'fixture-room', sourceUrl: 'https://example.invalid/fixture', archiveVersion: 'fixture-v1',
      archiveHash: 'a'.repeat(64), selectionReason: 'session-choice', sourceRefs: [{ entryIndex: 0, text }] },
    levelFacts: { sourceScopeAudit: { scopeValid: true }, validationSourceRecords: [{ entryIndex: 0, text }], writingUnits: [{ id: 'bath', role: 'observation',
      text, originalText: text, sourceRef: { entryIndex: 0, text, url: 'https://example.invalid/fixture', charStart: 0, charEnd: text.length }, ...unitExtra }] } };
}
function fixture({ card = cardFixture(), narrative = body, finding = originalFinding(), others = [] } = {}) {
  const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  const prior = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [...others, finding] }));
  return { card, narrative, plan, prior, challenge: createSourceReviewCorrectionPlan(plan, prior) };
}
const corrected = (item, reply = response()) => {
  const decoded = decodeSourceReviewCorrection(item.plan, item.prior, reply);
  return createSourceSemanticReviewReceipt(item.plan, decoded, { priorReceipt: item.prior });
};
const rehash = receipt => { const { receiptSha256, ...value } = structuredClone(receipt);
  return { ...value, receiptSha256: correctionDigest(value) }; };
const inspection = (passed = true) => ({ passed, qualityResult: { valid: passed, score: passed ? 93 : 42,
  errors: passed ? [] : [{ code: 'program_fault', severity: 'high', message: '仍存在独立正文硬错误。' }] } });

test('真实v44留住旧F/index/raw/全文来源行动状态，497字系统定向完整复核，不当文学验收', async () => {
  const dir = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/', import.meta.url);
  const card = JSON.parse(await readFile(new URL('001-scene_card.json', dir), 'utf8')).sceneCard;
  const saved = JSON.parse(await readFile(new URL('005-draft_inspection.json', dir), 'utf8'));
  const raw = JSON.parse(await readFile(new URL('008-model_response.json', dir), 'utf8')).response;
  const item = fixture({ card, narrative: saved.narrative, finding: raw.issues[0] });
  assert.equal(item.challenge.eligible, true);
  const fault = item.challenge.faults[0];
  assert.equal(fault.record.index, 0); assert.deepEqual(fault.record.rawFinding, raw.issues[0]);
  assert.deepEqual(fault.record.binding, item.plan.binding);
  for (const key of ['narrativeSha256', 'sourceSha256', 'actionSha256', 'stateSha256']) {
    assert.match(fault.record.binding[key], /^[a-f0-9]{64}$/u);
  }
  assert.equal(fault.record.packetSha256, item.plan.packetSha256);
  const task = buildSourceReviewCorrectionTask(item.plan, item.challenge);
  const original = buildSourceSemanticReviewTask(item.plan);
  assert.ok(task); assert.ok(task.system.length < 500); assert.ok(SOURCE_SEMANTIC_REVIEW_SYSTEM.length < 500);
  assert.ok(task.system.length + task.user.length <= 22000);
  assert.ok(task.user.startsWith(original.user.split('\n审查范围：')[0]));
  assert.ok(task.user.includes(original.user.split('待核正文全文：\n')[1]));
  assert.ok(task.user.includes(JSON.stringify(raw.issues[0])));
  assert.notEqual(task.user, original.user); assert.ok(task.user.includes('不是身体能力或世界禁令'));
  const next = corrected(item, response(coverage({ sentence: 'T7' })));
  assert.equal(next.reviewCompleted, true); assert.equal(next.reviewCorrections.length, 1);
  assert.equal(next.protocolFaultHistory[0].rawFinding.reason, oldReason);
  const proof = next.reviewCorrections[0].resolutions[0].proof;
  assert.equal(proof.sourceId, 'S13'); assert.equal(proof.sourceUnitId, '9:0:7');
  assert.equal(proof.targetOriginal, item.plan.spans.find(value => value.id === 'T7').original);
  assert.equal(proof.grantsWholeSentenceApproval, false); assert.equal(proof.grantsQualityApproval, false);
  assert.ok(proof.sourceRef.text.includes(proof.sourceEvidence));
  assert.equal(next.literaryAcceptance, false); assert.equal(next.factualProof, false);
  assert.equal(saved.passed, false, 'local hard gates still require repair; this test does not certify the saved body');
});

test('缺省/null/空related窄故障可挑战；非空、未知字段、坏来源/目标冲突不接受挑战', () => {
  for (const related of [undefined, null, '']) {
    const finding = originalFinding(); if (related === undefined) delete finding.related; else finding.related = related;
    assert.equal(fixture({ finding }).challenge.eligible, true);
  }
  for (const extra of [{ related: 'S1' }, { related: 'T404' }, { related: 'T1' }, { sourceIds: ['S404'] },
    { opaque: '新诊断' }, { reason: 'T2存在衔接错误，T3存在衔接错误。' }]) {
    const item = fixture({ finding: { ...originalFinding(), ...extra } });
    assert.ok(!item.challenge?.eligible, JSON.stringify(extra));
  }
  const sourceIds = ['S1']; sourceIds.hidden = '未检查的额外否定';
  assert.equal(fixture({ finding: { ...originalFinding(), sourceIds } }).challenge.eligible, false);
  const item = fixture();
  const opaque = { issues: [originalFinding()], memory: {} }; Object.defineProperty(opaque, 'hidden', { value: '额外否定' });
  const prior = createSourceSemanticReviewReceipt(item.plan, decodeSourceSemanticReview(item.plan, opaque));
  assert.equal(createSourceReviewCorrectionPlan(item.plan, prior).eligible, false);
});

test('普通空issues不能清旧hold；空/漏/未知ID和覆盖答复自由reason均不能清hold', () => {
  const item = fixture();
  const empty = createSourceSemanticReviewReceipt(item.plan, decodeSourceSemanticReview(item.plan, { issues: [] }), { priorReceipt: item.prior });
  assert.equal(empty.reviewCompleted, false); assert.deepEqual(empty.protocolHolds, item.prior.protocolHolds);
  for (const reply of [{ issues: [] }, { issues: [], resolutions: [] }, response(coverage({ id: 'F2' })),
    response(coverage({ reason: '洗手台有毒，浴缸边缘不能进入。' })), response(coverage({ unknown: 'opaque' }))]) {
    const next = corrected(item, reply);
    assert.equal(next.reviewCompleted, false); assert.ok(next.protocolHolds.includes(item.prior.protocolHolds[0]));
    assert.equal(next.protocolFaultHistory[0].rawFinding.reason, oldReason);
  }
  const opaque = response(); Object.defineProperty(opaque, 'hidden', { value: '新否定' });
  const symbolic = response(); symbolic[Symbol('negative')] = '新否定';
  const extraArray = response(); extraArray.resolutions.hidden = '新否定';
  for (const reply of [opaque, symbolic, extraArray]) assert.equal(corrected(item, reply).reviewCompleted, false);
  const withMemory = { ...opaque, memory: {} }; Object.defineProperty(withMemory, 'hidden', { value: '新否定' });
  assert.equal(corrected(item, withMemory).reviewCompleted, false);
});

test('每个F逐项处理，重复ID/漏ID/非同一包及再纠错都不能清hold', () => {
  const other = { ...originalFinding(), sentence: 'T2', kind: 'repeat', reason: '后句再次描写水光而未带来新的行动或者认识。' };
  const item = fixture({ others: [other] }); assert.equal(item.challenge.faults.length, 2);
  assert.equal(corrected(item, { issues: [], resolutions: [coverage(), coverage()] }).reviewCompleted, false);
  const single = fixture(); const next = corrected(single);
  assert.equal(createSourceReviewCorrectionPlan(single.plan, next).eligible, false);
  for (const changed of [body + '我又看了一会儿。', body.replace('洗手台', '水池')]) {
    const plan = createSourceSemanticReviewPlan(single.card, changed);
    assert.equal(createSourceReviewCorrectionPlan(plan, single.prior), null);
    assert.equal(decodeSourceReviewCorrection(plan, single.prior, response()).protocolValid, false);
  }
});

test('source rows及提示词不变但桶资格变化时，完整authority独立绑定阻止同包纠错或借旧receipt', () => {
  const card = cardFixture();
  card.levelFacts.validationSourceView = { currentObservations: card.levelFacts.writingUnits };
  const item = fixture({ card });
  assert.equal(item.challenge.eligible, true);
  assert.equal(item.plan.sourceClaimAuthority.records.length, 1);
  const approved = corrected(item);
  assert.equal(validateSourceSemanticReviewReceipt(approved, card, body).valid, true);
  const changed = structuredClone(card);
  changed.levelFacts.validationSourceView.otherPlace = changed.levelFacts.validationSourceView.currentObservations;
  delete changed.levelFacts.validationSourceView.currentObservations;
  const next = createSourceSemanticReviewPlan(changed, body);
  assert.equal(next.eligible, true);
  assert.deepEqual(next.sources, item.plan.sources);
  assert.equal(next.binding.sourceSha256, item.plan.binding.sourceSha256, 'old normalized rows did not bind bucket placement');
  assert.equal(next.packetSha256, item.plan.packetSha256, 'no prompt growth/change for the new independent authority binding');
  assert.equal(next.sourceClaimAuthority.records.length, 0);
  assert.notEqual(next.binding.sourceClaimAuthoritySha256, item.plan.binding.sourceClaimAuthoritySha256);
  assert.notEqual(next.bindingSha256, item.plan.bindingSha256);
  assert.equal(createSourceReviewCorrectionPlan(next, item.prior), null);
  assert.equal(decodeSourceReviewCorrection(next, item.prior, response()).protocolValid, false);
  assert.ok(validateSourceSemanticReviewReceipt(approved, changed, body).rejected.includes('changed_review_input'));
});

test('bound只能给同一原kind/原指控补related，不能借另一kind/另一reason洗旧诊断', () => {
  const item = fixture();
  const finding = { ...originalFinding(), related: 'T2' };
  const good = corrected(item, response({ id: 'F1', disposition: 'bound', finding }));
  assert.equal(good.reviewCompleted, true); assert.equal(good.issues.length, 1); assert.equal(good.issues[0].reason, oldReason);
  for (const changed of [{ ...finding, kind: 'fact', related: null },
    { ...finding, reason: '同一句另有语病，但这不是原先缺失的关系诊断。' },
    { ...finding, sentence: 'T2', related: 'T3' }]) {
    const next = corrected(item, response({ id: 'F1', disposition: 'bound', finding: changed }));
    assert.equal(next.reviewCompleted, false); assert.ok(next.protocolHolds.length);
  }
});

test('coverage只证明并列共享谓语的省略；真否定、排他、因果、触发和异地均不撤销', () => {
  for (const reason of [oldReason + '正文还否认浴缸边缘有洗发水。', oldReason + '因为洗手台有毒所以必须避开。']) {
    assert.equal(corrected(fixture({ finding: { ...originalFinding(), reason } })).reviewCompleted, false);
  }
  for (const text of ['你只能在浴缸边缘找到沐浴露和洗发水。',
    '如果打开柜门，你总能在洗手台和浴缸边缘找到沐浴露和洗发水。',
    '只有进入浴缸后，你总能在洗手台和浴缸边缘找到沐浴露和洗发水。',
    '先抵达浴缸边缘，再去洗手台。你总能在洗手台和浴缸边缘找到沐浴露和洗发水。',
    '你总能在洗手台和浴缸边缘找到沐浴露和洗发水，但浴缸边缘禁止进入。']) {
    assert.equal(corrected(fixture({ card: cardFixture(text) })).reviewCompleted, false, text);
  }
  for (const unit of [{ role: 'unreached-region', region: '另一个房间' }, { role: 'reported' },
    { role: 'conditional-knowledge', conditions: '打开柜门之后' }]) {
    assert.equal(corrected(fixture({ card: cardFixture(source, unit) })).reviewCompleted, false);
  }
  for (const narrative of [body.replace('边缘摆着', '只有边缘摆着'), body.replace('边缘摆着', '如果边缘摆着'),
    body.replace('边缘摆着', '因为边缘摆着'), body.replace('边缘摆着', '边缘没有摆着'),
    body.replace('瓶身没有划痕', '浴缸边缘却没有洗发水'),
    body.replace('瓶身没有划痕', '只有洗手台供应这些用品'),
    body.replace('瓶身没有划痕', '它们只在这里才能找到'),
    body.replace('瓶身没有划痕', '必须先抵达洗手台才有用品')]) {
    assert.equal(corrected(fixture({ narrative })).reviewCompleted, false, narrative);
  }
  assert.equal(corrected(fixture()).reviewCompleted, true, 'unrelated bottle-surface denial is not the accused placement claim');
});

test('旧已绑定否定与纠错原始证据不能被空issues/删证据再算摘要洗掉', () => {
  const item = fixture({ others: [fact()] });
  const next = corrected(item);
  assert.equal(next.reviewCompleted, true); assert.equal(next.issues.length, 1);
  assert.equal(validateSourceSemanticReviewReceipt(next, item.card, body).valid, false);
  const missing = structuredClone(next); missing.issues = [];
  assert.ok(validateSourceSemanticReviewReceipt(rehash(missing), item.card, body).rejected.includes('correction_known_negative_missing'));
  const lost = structuredClone(next); lost.protocolFaultHistory = [];
  assert.ok(validateSourceSemanticReviewReceipt(rehash(lost), item.card, body).rejected.includes('correction_fault_history_missing'));
  const altered = structuredClone(next); altered.reviewCorrections[0].response.resolutions[0].omitted = '别处';
  assert.ok(validateSourceSemanticReviewReceipt(rehash(altered), item.card, body).rejected.includes('correction_evidence_invalid'));
  const oldVersion = { ...next, version: 'source-action-state-sentence-review-v14-neutral-appearance' };
  assert.ok(validateSourceSemanticReviewReceipt(rehash(oldVersion), item.card, body).rejected.includes('review_version'));
});

test('纠错任务不截完整来源/正文，不提高原输入容量', () => {
  const item = fixture();
  assert.equal(buildReviewCorrectionTask(item.challenge, { system: 'x'.repeat(499), user: 'x'.repeat(22000) }), null);
  assert.equal(buildReviewCorrectionTask(item.challenge, { system: 'x'.repeat(500), user: '' }), null);
});

test('未完整终止/网络失败和空纠错不能清hold，不再追加第二次纠错', async () => {
  for (const mode of ['termination', 'failure', 'null']) {
    let used = 1; let count = 0;
    const result = await runIterativeSourceReviewedDraft({ card: cardFixture(), scene: { narrative: body }, inspection: inspection(),
      remainingCalls: () => 8 - used, request: async () => { used++;
        if (++count === 1) return { issues: [originalFinding()] };
        if (mode === 'null') return null;
        const error = Object.assign(new Error('local fixture, no HTTP'), { code: mode === 'termination'
          ? 'NARRATIVE_REVIEW_INCOMPLETE_TERMINATION' : 'LOCAL_REQUEST_FAILURE', reviewResponse: response() });
        throw error;
      }, repair: async () => assert.fail('incomplete review cannot repair') });
    assert.equal(used, 3); assert.equal(result.diagnostic.protocolCorrectionCalls, 1); assert.equal(result.inspection.passed, false);
    assert.equal(result.receipt.reviewCorrections.length, 0); assert.ok(result.receipt.protocolHolds.length);
  }
  assert.equal(decodeSourceReviewCorrection(null, null, response()).protocolValid, false);
});

test('candidate纠错单独占同预算一槽且不造新稿；有硬错误须纠错+修稿+终审三槽', async () => {
  const card = cardFixture(); const events = []; let used = 1;
  const replies = [{ issues: [originalFinding()] }, response(), { issues: [] }];
  const result = await runIterativeSourceReviewedDraft({ card, scene: { narrative: body }, inspection: inspection(false),
    maxDrafts: 4, remainingCalls: () => 8 - used,
    request: async task => { used++; events.push(task); return replies.shift(); },
    repair: async () => { assert.ok(8 - used >= 2); used++; return { scene: { narrative: body.replace('我看向', '我望着') }, inspection: inspection() }; } });
  assert.equal(used, 5); assert.equal(result.diagnostic.draftCount, 2); assert.equal(result.diagnostic.protocolCorrectionCalls, 1);
  assert.equal(result.diagnostic.repairCalls, 1); assert.equal(result.diagnostic.reviewCalls, 3);
  assert.equal(events[1].user.includes('逐ID纠正'), true); assert.equal(events[2].user.includes('逐ID纠正'), false);
  assert.equal(result.inspection.passed, true); assert.equal(result.receipt.reviewCorrections.length, 0, 'new body independently reviewed');
});

test('candidate干净稿仅欠复核可用最后一槽；硬错不足三槽不动，且每操作不二次纠错', async () => {
  for (const [passed, start, expectedCalls] of [[true, 6, 8], [false, 5, 6]]) {
    let used = start; const replies = [{ issues: [originalFinding()] }, response()];
    const result = await runIterativeSourceReviewedDraft({ card: cardFixture(), scene: { narrative: body }, inspection: inspection(passed),
      remainingCalls: () => 8 - used, request: async () => { used++; return replies.shift(); }, repair: async () => assert.fail('no repair budget') });
    assert.equal(used, expectedCalls); assert.equal(result.inspection.passed, passed);
    assert.equal(result.diagnostic.protocolCorrectionCalls, passed ? 1 : 0);
  }
  let used = 1; let reviews = 0;
  const result = await runIterativeSourceReviewedDraft({ card: cardFixture(), scene: { narrative: body }, inspection: inspection(false),
    remainingCalls: () => 8 - used, request: async () => { used++; return ++reviews === 2 ? response() : { issues: [originalFinding()] }; },
    repair: async () => { used++; return { scene: { narrative: body.replace('我看向', '我望着') }, inspection: inspection() }; } });
  assert.equal(used, 5); assert.equal(result.diagnostic.protocolCorrectionCalls, 1); assert.equal(result.inspection.passed, false);
});

test('legacy默认路径不变，干净原稿定向复核可完成，硬错2/4calls不足三槽保持未完成', async () => {
  for (const passed of [false, true]) {
    let used = 1; const tasks = []; const replies = [{ issues: [originalFinding()] }, response()];
    const result = await runSourceReviewedDraft({ card: cardFixture(), scene: { narrative: body }, inspection: inspection(passed),
      remainingCalls: () => 4 - used, request: async task => { used++; tasks.push(task); return replies.shift(); },
      repair: async () => assert.fail('must not open another legacy allowance') });
    assert.equal(used, passed ? 3 : 2); assert.equal(result.inspection.passed, passed);
    assert.equal(result.diagnostic.protocolCorrectionCalls, passed ? 1 : 0);
  }
});

test('initial factory只有显式纠错+完整绑定证据才完成；未完成纠错不是普通初审', () => {
  const card = cardFixture(); const plan = createInitialDraftReviewPlan(card, body);
  const prior = createInitialDraftReviewReceipt(plan, { issues: [originalFinding()] });
  const normal = createInitialDraftReviewReceipt(plan, { issues: [] }, { priorReceipt: prior });
  assert.equal(normal.reviewCompleted, false);
  const invalid = createInitialDraftReviewReceipt(plan, { issues: [] }, { priorReceipt: prior, correction: true });
  assert.equal(validateInitialDraftReviewReceipt(invalid, card, body), false);
  const next = createInitialDraftReviewReceipt(plan, response(), { priorReceipt: prior, correction: true });
  assert.equal(next.reviewCompleted, true); assert.equal(validateInitialDraftReviewReceipt(next, card, body), true);
  assert.equal(next.sourceReceipt.reviewCorrections.length, 1);
});
