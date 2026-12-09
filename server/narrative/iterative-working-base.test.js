import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';

const text = '墙面覆着一层薄水雾。';
const makeCard = () => ({ action: '原地观察墙面', result: '看清墙面', protagonist: {},
  narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [] },
  levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }], writingUnits: [{ id: 'wall',
    role: 'observation', text, originalText: text,
    sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }] } });
const body = label => `我看着墙面，${label}。\n\n薄水雾覆在墙上。`;
const error = (code, evidence) => ({ code, severity: 'high', message: `待修问题：${code}`,
  ...(evidence ? { details: [evidence] } : {}) });
const inspect = errors => ({ passed: errors.length === 0,
  qualityResult: { valid: errors.length === 0, score: errors.length ? 42 : 93, errors } });
const draft = (label, errors = []) => ({ scene: { narrative: body(label) }, inspection: inspect(errors) });
function setup({ card = makeCard(), initial = draft('初稿', [error('unauthorized_relocation'), error('run_on_sentences')]),
  candidates = [], replies = [], ceiling = 8 } = {}) {
  let used = 1; const repairs = [], events = [];
  return { card, repairs, events, used: () => used,
    run: (extra = {}) => runIterativeSourceReviewedDraft({ card, ...initial,
      remainingCalls: () => ceiling - used,
      request: async () => { assert.ok(used < ceiling); used++;
        const reply = replies.shift() ?? { issues: [] };
        if (reply instanceof Error) throw reply;
        return reply; },
      repair: async input => { assert.ok(ceiling - used >= 2); used++; repairs.push(input); return candidates.shift(); },
      onDiagnostic: event => events.push(event), ...extra }) };
}
const trajectory = () => [
  draft('退步二稿', [error('unauthorized_relocation'), error('unowned_held_item')]),
  draft('仅重复退步三稿', [error('semantic_conclusion_repetition')]),
];

test('第三稿只有结构退步时可修该工作稿，best与批准保持不变，第四稿仍完整终审', async () => {
  const state = setup({ candidates: [...trajectory(), draft('完整终审四稿')] });
  const result = await state.run();
  assert.equal(state.used(), 8);
  assert.deepEqual(state.repairs.map(input => input.scene.narrative), [body('初稿'), body('初稿'), body('仅重复退步三稿')]);
  const third = state.events.find(event => event.stage === 'reviewed_revision_decision' && event.draft === 3);
  assert.equal(third.accepted, false);
  assert.equal(third.consecutiveNoImprovement, 2, 'a working base is not measured acceptance');
  assert.equal(third.workingBase.eligible, true);
  assert.notEqual(third.retainedBestNarrativeSha256, third.metrics.digest);
  const selected = state.events.find(event => event.stage === 'reviewed_working_base_selected');
  assert.equal(selected.publicationReady, false);
  assert.equal(selected.measuredImprovementAccepted, false);
  assert.equal(result.diagnostic.workingBaseUses, 1);
  assert.equal(result.diagnostic.draftCount, 4);
  assert.equal(result.diagnostic.reviewCalls, 4);
  assert.equal(result.inspection.passed, true);
  assert.equal(result.scene.narrative, body('完整终审四稿'));
});

test('工作稿不覆盖best，第四稿终审失败仍不能发布它', async () => {
  for (const fourth of [draft('未经终审四稿'), draft('第四稿有新物件', [error('unowned_held_item')])]) {
    const replies = [{ issues: [] }, { issues: [] }, { issues: [] }, new Error('final review failed')];
    const state = setup({ candidates: [...trajectory(), fourth], replies });
    const result = await state.run();
    assert.equal(result.scene.narrative, body('初稿'));
    assert.equal(result.inspection.passed, false);
    assert.equal(result.diagnostic.publicationReady, false);
    assert.equal(result.diagnostic.workingBaseUses, 1);
    assert.equal(result.diagnostic.reviewCalls, 4);
    assert.equal(state.used(), 8);
  }
});

test('工作稿不扩稿数与原预算，缺少修订加终审两槽仍保留best拒绝发布', async () => {
  for (const [maxDrafts, ceiling, status] of [[3, 8, 'maximum_drafts_reached'], [4, 7, 'insufficient_repair_and_review_budget']]) {
    const state = setup({ candidates: trajectory(), ceiling });
    const result = await state.run({ maxDrafts });
    assert.equal(result.diagnostic.status, status);
    assert.equal(result.diagnostic.draftCount, 3);
    assert.equal(result.diagnostic.workingBaseUses, 0);
    assert.equal(result.scene.narrative, body('初稿'));
    assert.equal(result.inspection.passed, false);
    assert.equal(state.used(), 6);
  }
});

test('同一硬错误code数量不增也不能掩盖新事实、伤势或动作证据', async () => {
  for (const [code, prior, added] of [
    ['unsupported_scene_assertion', '墙上没有依据的金属饰条', '桌上多了一把未拥有的钥匙'],
    ['unsupported_state_assertion', '原有未经支持的疲倦状态', '我的手腕出现流血伤口'],
    ['unauthorized_relocation', '我原先未经授权走向门口', '我现在未经授权爬进浴缸'],
  ]) {
    const state = setup({ initial: draft('初稿', [error(code, prior), error('run_on_sentences')]),
      candidates: [draft('减少总数却新添硬错误', [error(code, added), error('semantic_conclusion_repetition')])] });
    const result = await state.run({ maxDrafts: 2 });
    const decision = state.events.find(event => event.stage === 'reviewed_revision_decision' && event.draft === 2);
    assert.deepEqual(decision.regressed, ['semantic_conclusion_repetition']);
    assert.equal(decision.workingBase.eligible, false);
    assert.equal(decision.workingBase.reason, 'new_protected_evidence');
    assert.equal(result.diagnostic.workingBaseUses, 0);
    assert.equal(result.scene.narrative, body('初稿'));
  }
});

test('无硬错误定位明细、未完整审查或仅换词的候选不能作为工作稿', async () => {
  for (const options of [
    { initial: draft('初稿', [error('unsupported_scene_assertion'), error('run_on_sentences')]),
      candidates: [draft('明细缺失', [error('unsupported_scene_assertion'), error('semantic_conclusion_repetition')])] },
    { candidates: [draft('未经审稿', [error('semantic_conclusion_repetition')])],
      replies: [{ issues: [] }, new Error('review not completed')] },
    { candidates: [draft('只换词', [error('unauthorized_relocation'), error('run_on_sentences'), error('semantic_conclusion_repetition')])] },
  ]) {
    const state = setup(options); const result = await state.run({ maxDrafts: 2 });
    assert.equal(result.diagnostic.workingBaseUses, 0);
    assert.equal(result.inspection.passed, false);
  }
});

test('重复的工作稿指纹立即停止，不花终审槽洗成第四稿通过', async () => {
  const repeated = draft('仅重复退步三稿'); repeated.scene.narrative += ' ';
  const state = setup({ candidates: [...trajectory(), repeated] });
  const result = await state.run();
  assert.equal(result.diagnostic.status, 'repeated_repair_candidate');
  assert.equal(result.diagnostic.reviewCalls, 3);
  assert.equal(state.used(), 7);
  assert.equal(result.scene.narrative, body('初稿'));
  assert.equal(result.inspection.passed, false);
});

test('候选成为工作稿不清洗完整父段中未变的known事实否定', async () => {
  const fixed = '我看着镶金的墙面。';
  const initial = { scene: { narrative: `${fixed}\n\n第一段余文。` }, inspection: inspect([error('run_on_sentences')]) };
  const candidate = { scene: { narrative: `${fixed}\n\n第二段余文。` }, inspection: inspect([error('semantic_conclusion_repetition')]) };
  const next = { scene: { narrative: `${fixed}\n\n第三段余文。` }, inspection: inspect([]) };
  const reason = '正文新增来源未确认的墙面镶金性质。';
  const state = setup({ initial, candidates: [candidate, next], replies: [
    { issues: [{ kind: 'fact', sentence: 'T1', reason }] }, { issues: [] }, { issues: [] },
  ] });
  const result = await state.run({ maxDrafts: 3 });
  assert.equal(state.repairs[1].scene.narrative, candidate.scene.narrative);
  assert.ok(state.repairs[1].sourceIssues.some(issue => issue.reason === reason));
  assert.equal(result.diagnostic.workingBaseUses, 1);
  assert.equal(result.inspection.passed, false);
  assert.ok(result.diagnostic.unresolvedKnownIssues.some(issue => issue.reason === reason));
});

test('实际v45三稿离线轨迹：聚合数下降但第三稿新增硬明细，不能作工作稿', async () => {
  const root = new URL('../../artifacts/gameplay-validation/clarified-illustrated-v45-20261108/', import.meta.url);
  const load = async name => JSON.parse(await readFile(new URL(name, root), 'utf8'));
  const card = (await load('001-scene_card.json')).sceneCard;
  const inspections = await Promise.all(['005-draft_inspection.json', '015-repair_inspection.json', '025-repair_inspection.json'].map(load));
  const candidates = inspections.map(value => ({ scene: { narrative: value.narrative },
    inspection: { passed: value.passed, qualityResult: value.quality } }));
  const replies = await Promise.all(['008-model_response.json', '018-model_response.json', '028-model_response.json'].map(async name => (await load(name)).response));
  const expected = await Promise.all(['010-reviewed_revision_decision.json', '020-reviewed_revision_decision.json', '030-reviewed_revision_decision.json'].map(load));
  const state = setup({ card, initial: candidates[0], candidates: candidates.slice(1), replies });
  const result = await state.run();
  const actual = state.events.filter(event => event.stage === 'reviewed_revision_decision');
  assert.deepEqual(actual.map(event => event.metrics.han), [1074, 660, 642]);
  assert.deepEqual(actual.map(event => event.metrics), expected.map(event => event.metrics));
  assert.equal(actual[2].workingBase.eligible, false);
  assert.equal(actual[2].workingBase.reason, 'new_protected_evidence');
  assert.equal(result.diagnostic.workingBaseUses, 0);
  assert.equal(result.diagnostic.status, 'consecutive_no_improvement');
  assert.equal(state.used(), 6);
  assert.equal(result.scene.narrative, candidates[0].scene.narrative);
  assert.equal(result.inspection.passed, false);
});
