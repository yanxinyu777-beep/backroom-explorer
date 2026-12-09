import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { applySceneCardAuthority, buildSourceReviewRepairTask, assembleSourceReviewRepairResponse, completeSituationFromNarrative } from './scene-generator.js';
import { buildLocatedSentenceReviewRepairTask, applyLocatedSentenceReviewRepair } from './located-review-repair.js';
import { compileRepairPacket } from './repair-packet.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const directory = new URL('../../artifacts/gameplay-validation/located-action-illustrated-v49-20261110/', import.meta.url);
const read = async file => JSON.parse(await readFile(new URL(file, directory), 'utf8'));
const draft = await read('010-repair_inspection.json');
const firstDraft = await read('005-draft_inspection.json');
const { sceneCard: card } = await read('001-scene_card.json');
const { task: oldTask } = await read('013-model_request.json');
const make = () => buildSourceReviewRepairTask(card, { narrative: draft.narrative },
  { qualityResult: draft.quality, passed: false });

test('真实失败轨迹只发两条待修句，过去两整段返工缩到确定位置；不把历史误判变批准', () => {
  const task = make();
  assert.equal(task.editUnit, 'sentence');
  assert.deepEqual(task.plan.targets, ['T1', 'T7']);
  assert.equal(task.plan.minimumNarrativeHan, 620);
  assert.ok(task.user.length < oldTask.user.length);
  assert.doesNotMatch(task.user, /完整原稿仅此一份/u);
  assert.match(task.user, /脚下的软土踩上去松松的/u);
  assert.match(task.user, /邻句不改/u);
  assert.equal(task.plan.narrative, draft.narrative);
});

test('装配只替换锁定编号，同行其他句子、段落与原始字符全部不动；装配不是质量验收', () => {
  const task = make();
  // Deliberately only demonstrate the wire. Not an approved rewrite.
  const replacements = task.plan.spans.map(span => ({ sentence: `[${span.id}]`,
    text: span.original.replace('我站在', '我置身于').replace('稳稳钻进耳朵', '仍留在耳边') }));
  const result = assembleSourceReviewRepairResponse(task, { replacements }, card);
  assert.equal(result.assembly.valid, true);
  let expected = draft.narrative;
  for (let index = task.plan.spans.length - 1; index >= 0; index--) {
    const span = task.plan.spans[index];
    expected = expected.slice(0, span.start) + replacements[index].text + expected.slice(span.end);
  }
  assert.equal(result.scene.narrative, expected);
  assert.deepEqual(result.assembly.appliedSentences, ['T1', 'T7']);
  assert.equal(result.scene.narrative.split('\n\n').length, draft.narrative.split('\n\n').length);
});

test('漏句、同号重复、改非指定句、截断边界、另起段或额外字段均保持原稿', () => {
  const { plan } = make();
  const [first, second] = plan.spans.map(span => ({ sentence: span.id, text: span.original }));
  for (const response of [
    { replacements: [first] }, { replacements: [first, first] },
    { replacements: [{ ...first, sentence: 'T2' }, second] },
    { replacements: [{ ...first, text: '不再保留完整句边界' }, second] },
    { replacements: [{ ...first, text: `${first.text}\n新段落。` }, second] },
    { replacements: [{ ...first, text: '一句。' }, { ...second, text: '一句。' }] },
    { replacements: [{ ...first, text: '“改动引语结构。”' }, second] },
    { replacements: [{ ...first, reason: '不该有' }, second] },
  ]) {
    const result = applyLocatedSentenceReviewRepair(plan, response);
    assert.equal(result.valid, false);
    assert.equal(result.narrative, draft.narrative);
  }
  assert.equal(applyLocatedSentenceReviewRepair({ ...plan, targets: ['T1'] }, { replacements: [first] }).reason, 'stale_plan');
});

test('同一诊断有未定位明细或涉及跨句关系时，不把一部分问题交给锁句编辑冒充完整修订', () => {
  const narrative = draft.narrative;
  const located = draft.quality.errors.find(error => error.code === 'unauthorized_relocation');
  for (const errors of [[{ ...located, details: [...located.details, '这段不在正文'] }],
    [located, { code: 'semantic_conclusion_repetition', severity: 'high', message: '跨段重复', details: located.details }]]) {
    const inspection = { qualityResult: { errors } };
    const packet = compileRepairPacket(narrative, inspection);
    assert.equal(buildLocatedSentenceReviewRepairTask({ narrative, packet, inspection, material: '' }), null);
  }
});

test('有原句定位的长句和重复站位可在本句修，不丢掉第一处正常站位', () => {
  const narrative = firstDraft.narrative;
  for (const code of ['stationary_report_loop', 'run_on_sentences']) {
    const issue = firstDraft.quality.errors.find(row => row.code === code);
    assert.ok(issue);
    const task = buildSourceReviewRepairTask(card, { narrative }, { qualityResult: { errors: [issue] }, passed: false });
    assert.equal(task.editUnit, 'sentence', code);
    assert.ok(task.plan.spans.every(span => issue.details.some(detail => span.original.includes(detail))));
    if (code === 'stationary_report_loop') {
      assert.equal(task.plan.targets.length, 1);
      assert.ok(!task.plan.spans[0].original.includes(issue.details[0]));
    }
  }
});

test('原始软土断言在修词以前就要核对来源；离线旧稿并非有合格证据', () => {
  const current = ['平原上可以看到高架电缆。'];
  const evidence = { levelFacts: { allowedFacts: [...current, '远处工厂外有软泥。'], observationFacts: current } };
  assert.ok(findUnsupportedSceneAssertions('脚下是软土，远处的电缆一线横过天际。', evidence)
    .some(issue => issue.identity === '未确认的松软土质' && issue.fragment === '软土'));
  const grounded = ['房间外的小路地面是软土。'];
  const bound = { levelFacts: { allowedFacts: grounded, observationFacts: grounded } };
  assert.ok(!findUnsupportedSceneAssertions('小路地面是软土。', bound)
    .some(issue => issue.identity === '未确认的松软土质'));
});

test('真实 v54 修订回放：给准确的锁句长度和动作、物件位置，短回包只供下一稿检查', async () => {
  const trace = new URL('../../artifacts/gameplay-validation/stable-illustrated-v54-20261112/', import.meta.url);
  const get = async name => JSON.parse(await readFile(new URL(name, trace), 'utf8'));
  const [{ sceneCard }, { narrative }, { response }, { task: prior }] = await Promise.all([
    get('001-scene_card.json'), get('005-draft_inspection.json'), get('009-model_response.json'), get('007-model_request.json'),
  ]);
  const makeScene = body => applySceneCardAuthority({ narrative: body, situation: completeSituationFromNarrative('', body) }, sceneCard);
  const quality = scene => validateSimplifiedSceneQuality(scene, { sceneCard, actionText: sceneCard.action });
  const scene = makeScene(narrative);
  const task = buildSourceReviewRepairTask(sceneCard, scene, { qualityResult: quality(scene), passed: false });
  assert.equal(task.editUnit, 'sentence');
  assert.deepEqual(task.plan.targets, ['T1', 'T3', 'T6', 'T7']);
  assert.match(task.user, /原有390汉字，合计至少388汉字/u);
  assert.ok(task.user.length < prior.user.length, 'specific evidence replaces repeated generic instructions');
  assert.match(task.user, /删去贝壳渣及依赖它的描写/u);
  assert.match(task.user, /删去触物动作及它带来的触感/u);
  assert.match(task.user, /"fragment":"指尖下意识抠了下身侧石砖上嵌着的贝壳"/u);
  const edits = JSON.parse(task.user.split('\n').at(-1));
  assert.ok(edits.find(row => row.sentence === 'T3').problems.every(problem => problem.fragment !== '起伏'));
  assert.ok(edits.find(row => row.sentence === 'T6').problems.some(problem => problem.fragment === '起伏'));
  const attempt = assembleSourceReviewRepairResponse(task, response, sceneCard, { inspectShortened: true });
  assert.equal(attempt.assembly.valid, false);
  assert.equal(attempt.assembly.reason, 'shortened_local_repair');
  assert.equal(attempt.assembly.candidateHan, 567);
  assert.equal(attempt.scene.narrative, scene.narrative);
  assert.equal(assembleSourceReviewRepairResponse(task, response, sceneCard).unpublishedScene, undefined);
  const errors = quality(attempt.unpublishedScene).errors;
  assert.ok(errors.some(issue => issue.code === 'narrative_under_literary_floor'));
  assert.ok(errors.some(issue => issue.code === 'unchosen_contact_action'));
  assert.ok(errors.flatMap(issue => issue.unsupportedDetails ?? []).some(issue => issue.fragment === '贝壳渣'));
  assert.ok(!errors.some(issue => issue.code === 'run_on_sentences'));
});
