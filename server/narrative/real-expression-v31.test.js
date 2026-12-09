import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { currentNarrativeText, projectNarrativeMemorySpans } from './memory-marker.js';
import { inspectCharacterMemories } from './character-memory.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { findSurfacePropertyBindingIssues, hasSupportedSurfaceProperty } from './material-evidence.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';

// Frozen real failure, not a newly requested story or an approved fixture.
const directory = new URL('../../artifacts/text-validation/compact-repair-v31-20261019/', import.meta.url);
const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
const narrative = await readFile(new URL('best-narrative.txt', directory), 'utf8');
const actionCodes = (text, authority = card.narrativeActionAuthority) =>
  findNarrativeActionViolations(text, authority).map(({ code }) => code);

test('真实v31的在这里返回当前，不把现场洁净结论收入现实往事', () => {
  const memories = inspectCharacterMemories(narrative, card.protagonist);
  assert.equal(memories.episodes.length, 1);
  assert.ok(memories.episodes[0].text.includes('现实里公司楼下的小店'));
  assert.ok(!memories.episodes[0].text.includes('在这里'));
  assert.ok(!memories.episodes[0].text.includes('干净得过分'));
  const current = currentNarrativeText(narrative);
  assert.ok(current.includes('在这里根本找不到'));
  assert.ok(current.includes('这里干净得过分'));
  assert.ok(!current.includes('下班晚一点'));
  for (const span of projectNarrativeMemorySpans(narrative).past) {
    assert.equal(narrative.slice(span.start, span.end), span.text);
  }
});

test('空间指示返回与时间返回共用精确投影，现场动作和配图不能藏在往事里', () => {
  const past = '我想起现实里的公司食堂，饭总是热的。';
  for (const cue of ['这里', '在这里', '这儿', '在这儿', '此处', '在此处']) {
    const present = `${cue}的墙面覆着水雾，我凑近看。`;
    const value = past + present;
    assert.equal(currentNarrativeText(value), present, value);
    assert.ok(actionCodes(value).includes('unauthorized_relocation'), value);
    assert.ok(extractCurrentVisualEvidence(value).some(({ text }) => text.includes('水雾')), value);
    assert.deepEqual(projectNarrativeMemorySpans(value).past.map(({ text }) => text), [past]);
  }
});

test('明确过去时间和过去说话人的这里不被擅自改成眼前场景', () => {
  for (const value of [
    '我想起现实里的公司食堂，那时这里的墙面很干净。',
    '我想起切入前，同事说：“这里的饭还热着。”',
    '我想起切入前，同事说这里的饭还热着。',
    '我想起切入前，同事说，在这里吃完饭再走。',
  ]) {
    assert.equal(currentNarrativeText(value), '', value);
    assert.deepEqual(projectNarrativeMemorySpans(value).past.map(({ text }) => text), [value]);
  }
  const ambiguous = '我想起切入前，同事说，在这里等着，可这里的门已经打开。';
  const projection = projectNarrativeMemorySpans(ambiguous);
  assert.ok(projection.ambiguous.length > 0);
  assert.ok(currentNarrativeText(ambiguous).includes('这里的门已经打开'));
});

test('凑近看是实际缩短距离，否定、愿望、过去和他人不是玩家移动', () => {
  for (const text of ['凑近看，雾气均匀铺开。', '我凑近墙面看。', '我凑近看才不敢再动。',
    '我缓缓凑近了看。', '我凑上前查看门缝。']) {
    assert.ok(actionCodes(text).includes('unauthorized_relocation'), text);
  }
  for (const text of ['我不凑近看。', '我想凑近看。', '我没有凑近看。',
    '如果凑近看，也许能看到门缝。', '我想起现实里同事凑近看菜单。',
    '店员凑近看着价签。', '我看见凑近看的店员。', '目光靠近墙面。']) {
    assert.ok(!actionCodes(text).includes('unauthorized_relocation'), text);
  }
  const search = { ...card.narrativeActionAuthority, actionKind: 'search', canRelocate: true };
  assert.ok(!actionCodes('我凑近墙面看。', search).includes('unauthorized_relocation'));
});

test('同句列举载体后的上面按全部载体核对，未知台面不能借光滑墙面取得洁净法则', () => {
  const text = '不管是墙面还是台面，任何污秽都没法在上面停留。';
  const issues = findSurfacePropertyBindingIssues(text, card);
  assert.ok(issues.some(({ surface, property }) => surface === '台面' && property === 'clean'));
  assert.ok(!issues.some(({ surface }) => surface === '墙面'));
  assert.equal(hasSupportedSurfaceProperty(text, text, card), false);
  const other = { levelFacts: { allowedFacts: ['门光滑。', '任何形式的污秽在光滑的物品表面永无驻足之地。'] } };
  assert.ok(findSurfacePropertyBindingIssues('不论门还是天花板，污垢都无法在上面停留。', other)
    .some(({ surface }) => surface === '天花板'));
  const explicit = { levelFacts: { allowedFacts: ['墙面很干净。台面很干净。'] } };
  assert.deepEqual(findSurfacePropertyBindingIssues(text, explicit), []);
  assert.equal(hasSupportedSurfaceProperty(text, text, explicit), true);
});

test('洁净排斥句与形容词共用主体限定，光滑集合不偷换成全部物体', () => {
  for (const text of ['墙面上的污垢无法停留。', '污垢无法附着在墙面。',
    '任何形式的污秽在光滑的物品表面永无驻足之地。',
    '污垢无法附着在任何光滑的物品表面。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
    assert.equal(hasSupportedSurfaceProperty(text, text, card), true, text);
  }
  for (const text of ['污垢无法附着在台面。', '所有物品表面都干净。',
    '任何污秽在物品表面都无法停留。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, card).length > 0, text);
    assert.equal(hasSupportedSurfaceProperty(text, text, card), false, text);
  }
});

test('代词载体不跨段落、条件或其他主语继承，未确定关系不能冒充已批准', () => {
  for (const text of ['墙面与台面。污垢无法在上面停留。',
    '墙面与台面\n\n污垢无法在上面停留。',
    '墙面与台面，灯光很亮，污垢无法在上面停留。',
    '如果墙面与台面光滑，污垢无法在上面停留。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, card), false, text);
  }
  for (const text of ['墙面上的污垢并非无法停留。', '如果台面光滑，污垢无法附着在台面。',
    '我想起现实里公司食堂，污垢无法附着在台面。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
  }
});

test('真实坏稿仍拒绝，新增诊断保留定位，不改写已冻结的正文或四次记录', async () => {
  const checked = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card, actionText: card.action });
  assert.equal(checked.valid, false);
  assert.ok(checked.errors.some(({ code }) => code === 'unauthorized_relocation'));
  assert.ok(findSurfacePropertyBindingIssues(narrative, card).some(({ surface }) => surface === '台面'));
  assert.ok(checked.errors.some(({ code, unsupportedDetails }) => code === 'unsupported_scene_assertion'
    && unsupportedDetails.some(({ identity }) => identity === '无依据的物件缺失结论')));
  const closed = JSON.parse(await readFile(new URL('result.json', directory)));
  assert.equal(closed.textContractVersion, 31);
  assert.equal(closed.budget.used.textCalls, 4);
  assert.equal(closed.machinePassed, false);
  assert.equal(closed.bestNarrative.trim(), narrative.trim());
});
