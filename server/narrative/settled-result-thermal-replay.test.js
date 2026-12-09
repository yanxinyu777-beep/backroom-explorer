import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readPrimarySourceFixture } from '../../test/fixtures/primary-source-fixture.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { countChineseCharacters } from '../story-quality.js';
import { findThermalGroundingIssues } from './thermal-evidence.js';
import { findSettledOutcomeRestatements } from './outcome-development.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { planSentenceRepairs, sentenceReplacementVariants, buildSentenceEditorPrompt } from './sentence-editor.js';
import { planParagraphRepairs, prepareParagraphRepairPlan, buildParagraphEditorPrompt } from './paragraph-editor.js';
import { buildSingleScenePrompt } from './scene-blocks.js';
import { revisionMetrics, compareRevision } from './revision-progress.js';
import { isLocallyRepairableCandidate } from './scene-generator.js';

const replay = JSON.parse(await readFile(new URL('./fixtures/search-result-20261013.json', import.meta.url), 'utf8'));
const warm = { levelFacts: { allowedFacts: ['室内温度保持在令人凉爽的十七摄氏度。'] } };
const failedFood = { action: '找食物', result: '本次搜索未取得可食用补给；沐浴露和洗发水仍在原处',
  actionResolution: { authorized: true, actionKind: 'search', target: '食物' } };

test('固定真实703字旧高分稿与主源绑定；生产检查不再放过17℃冻结和三次失败结果', async () => {
  const source = (await readPrimarySourceFixture()).entries.find(({ level }) => level.slug === replay.levelSlug);
  assert.equal(source.sourceHash, replay.sourceHash);
  assert.equal(countChineseCharacters(replay.narrative), replay.recordedHan);
  assert.equal(replay.recordedMachineScore, 91); // Recorded evidence, not this test's current score.
  const card = buildSceneCardFromContext({ level: source.level, actionText: replay.action,
    context: { currentPosition: '房间', player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } } });
  assert.equal(card.result, failedFood.result);
  assert.ok(card.levelFacts.allowedFacts.includes(warm.levelFacts.allowedFacts[0]));
  const result = validateSimplifiedSceneQuality({ narrative: replay.narrative }, { sceneCard: card });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(({ code }) => code === 'unsupported_thermal_effect'));
  assert.ok(result.errors.some(({ code }) => code === 'settled_outcome_repetition'));
});

test('当前气温的数值解析覆盖中文、全角与小数，不凭空从未知温度推断暖房', () => {
  for (const fact of ['室内温度保持十七摄氏度。', '气温是１７℃。', '空气温度为17.5°C。']) {
    assert.equal(findThermalGroundingIssues('薄汗在小腿上彻底冻住了。', { levelFacts: { allowedFacts: [fact] } }).length, 1, fact);
  }
  for (const fact of ['房间很安静。', '水温为17℃。', '气温为零下十七摄氏度。', '气温是-17℃。', '气温在零下5℃至17℃之间。', '如果进入暖房，室温会达到17℃。']) {
    assert.deepEqual(findThermalGroundingIssues('薄汗冻住了。', { levelFacts: { allowedFacts: [fact] } }), [], fact);
  }
});

test('17℃保留普通凉感、旧冻伤、寒层回忆、比喻、否定和条件，不升级为医学裁判', () => {
  for (const sentence of ['十七摄氏度的空气让湿衣贴着皮肤，我觉得凉。',
    '我在上一个寒层留下的冻伤还在。', '我想起那晚的暴风雪，薄汗在小腿上冻成了冰。',
    '冷得仿佛薄汗全冻住了。', '薄汗没有结冰。', '汗珠不结冰。', '如果薄汗结冰，情况会很糟。',
    '一想到找不到吃的，我的心就冻住了。']) {
    assert.deepEqual(findThermalGroundingIssues(sentence, warm), [], sentence);
  }
  const actual = findThermalGroundingIssues('汗珠冻结在小腿上。', warm)[0];
  assert.equal(actual.thermalEvidence.grantsMedicalConclusion, false);
  assert.deepEqual(actual.thermalEvidence.source, warm.levelFacts.allowedFacts.map((value) => value.replace(/。$/u, '')));
});

test('当前异常冻结规则及明确结算可授权冻结，旧错误正文和无关冻墙不能授权', () => {
  for (const card of [{ ...warm, levelFacts: { allowedFacts: [...warm.levelFacts.allowedFacts, '这里汗珠即使在暖房里也会结冰。'] } },
    { ...warm, actionResolution: { authorized: true }, authorizedConsequence: '这次行动后汗珠冻住了。' }]) {
    assert.deepEqual(findThermalGroundingIssues('汗珠结冰了。', card), []);
  }
  for (const card of [{ ...warm, previousContext: '汗珠冻住了。' },
    { ...warm, actionResolution: { authorized: false }, authorizedConsequence: '汗珠冻住了。' },
    { ...warm, levelFacts: { allowedFacts: [...warm.levelFacts.allowedFacts, '墙内有一块结冰的水泥。'] } }]) {
    assert.ok(findThermalGroundingIssues('十七摄氏度的空气把汗珠冻住了。', card).length);
  }
  assert.ok(findThermalGroundingIssues('汗珠不是没有结冰。', warm).length);
  assert.ok(findThermalGroundingIssues('汗珠不但结冰了，还贴在皮肤上。', warm).length);
});

test('主体后的比喻和不确定词不当作真实冻结；后一分句的真断言与双否定仍拒', () => {
  for (const sentence of ['后背的薄汗仿佛冻住了一样。', '池水好像结冰了一般。',
    '薄汗似乎已经冻结了。', '汗水像冻住了似的。', '池水可能已经结冰了。']) {
    assert.deepEqual(findThermalGroundingIssues(sentence, warm), [], sentence);
  }
  for (const sentence of ['冷意把薄汗彻底冻住了。', '汗水不是没有冻住。',
    '池水好像结冰了一般，可汗珠彻底冻住了。']) {
    assert.equal(findThermalGroundingIssues(sentence, warm).length, 1, sentence);
  }
});

test('冻结修订只定位错误句并携带真实温度，不重写另外七段、不开模型请求', () => {
  const issues = findThermalGroundingIssues(replay.narrative, warm);
  const plan = planSentenceRepairs(replay.narrative, issues);
  assert.equal(plan.targets.length, 1);
  assert.match(plan.targets[0].original, /薄汗彻底冻住/u);
  assert.match(buildSentenceEditorPrompt(plan, warm), /真实环境为十七摄氏度/u);
  const response = { replacements: [{ index: 0, text: '室内温度一直保持在令人凉爽的十七摄氏度，翻找食物时出的薄汗还贴着皮肤，让我觉得有点凉。灯仍把房间照得亮堂，我却不喜欢这间屋子给人的那种体面，仿佛困在这里也该是件值得满意的事。' }] };
  const [variant] = sentenceReplacementVariants(plan, response);
  assert.ok(variant);
  assert.ok(countChineseCharacters(variant.narrative) >= 700);
  const before = replay.narrative.split('\n\n'); const after = variant.narrative.split('\n\n');
  assert.equal(after.length, before.length);
  before.forEach((paragraph, index) => { if (index !== 1) assert.equal(after[index], paragraph); });
  assert.deepEqual(findThermalGroundingIssues(variant.narrative, warm), []);
  assert.equal(crypto.createHash('sha256').update(plan.narrative).digest('hex'),
    crypto.createHash('sha256').update(replay.narrative).digest('hex')); // Original stayed immutable.
});

test('一次失败结果和一次情绪回扣不是第三次搜索；三次同义完整结论须定点修复', () => {
  const original = ['我找不到食物。', '洗发水摆在台边。', '空腹让我不喜欢这间卫生间。', '灯光还亮着。', '既然毫无收获，我只盯着墙。'];
  assert.deepEqual(findSettledOutcomeRestatements(original.join('\n\n'), failedFood), []);
  const repeated = [...original, '我没能弄到任何吃食。'];
  const [issue] = findSettledOutcomeRestatements(repeated.join('\n\n'), failedFood);
  assert.deepEqual(issue.details[0].paragraphIndices, [0, 4, 5]);
  assert.equal(issue.details[0].goalFamily, 'food');
  const plan = planParagraphRepairs(repeated.join('\n\n'), [issue]);
  assert.deepEqual(plan.targets.map(({ index }) => index), [4, 5]);
  assert.ok(plan.targets.every(({ reasons }) => reasons.some((reason) => reason.includes('不要再搜索'))));
  assert.ok(plan.minimumNarrativeHan <= countChineseCharacters(repeated.join('\n\n')));
});

test('复读结果属于程序已结算的一次行动，未知/成功/他人/双目标/行程不借用同一范围', () => {
  const repeated = '我没能找到食物。\n\n没有取得口粮。\n\n一无所获。';
  for (const card of [{}, { ...failedFood, result: '这次找到食物' },
    { ...failedFood, actionResolution: { ...failedFood.actionResolution, authorized: false } },
    { ...failedFood, actionResolution: { ...failedFood.actionResolution, target: '食物和饮用水' } },
    { ...failedFood, imageItinerary: { steps: [] } }]) {
    assert.deepEqual(findSettledOutcomeRestatements(repeated, card), []);
  }
  assert.deepEqual(findSettledOutcomeRestatements('他没能找到食物。\n\n她没有取得口粮。\n\n“我一无所获。”', failedFood), []);
  assert.deepEqual(findSettledOutcomeRestatements('如果我没能找到食物。\n\n担心一无所获。\n\n希望不是毫无收获。', failedFood), []);
  assert.deepEqual(findSettledOutcomeRestatements('我不是没能找到食物。\n\n并非一无所获。\n\n不算毫无收获。', failedFood), []);
  assert.deepEqual(findSettledOutcomeRestatements(repeated, { ...failedFood, result: '食物已经找到；饮用水没有取得。' }), []);
});

test('反复出现的食物/水名词并非结果复读；不同目标失败也不算同一次', () => {
  const text = ['我没能找到食物。', '没有取得饮用水。', '食物总让我想起寻常日子。', '洗发水的瓶子摆在台边。', '没有找到杏仁水。'].join('\n\n');
  assert.deepEqual(findSettledOutcomeRestatements(text, failedFood), []);
});

test('真实稿结果复读只锁定第6、第8段；其余段保留，提示不把所有食物词改成禁词', () => {
  const [issue] = findSettledOutcomeRestatements(replay.narrative, failedFood);
  assert.deepEqual(issue.details[0].paragraphIndices, [1, 5, 7]);
  const raw = planParagraphRepairs(replay.narrative, [issue]);
  const plan = prepareParagraphRepairPlan(raw, { ...failedFood, ...warm,
    writingFacts: ['沐浴露和洗发水还在洗手台边。', '浴缸中总能找到水。'] });
  assert.deepEqual(plan.targets.map(({ index }) => index), [5, 7]);
  assert.equal(plan.minimumNarrativeHan, replay.recordedHan);
  const prompt = buildParagraphEditorPrompt(plan, { ...failedFood, ...warm });
  assert.match(prompt, /不要再搜索/u);
  assert.match(prompt, /不禁止必要的物品名称/u);
  assert.doesNotMatch(prompt, /不再出现“食物/u);
});

test('减少真实冻结错误是度量改进，但仍有结果复读时不能伪装文学已通过', () => {
  const beforeIssues = [...findThermalGroundingIssues(replay.narrative, warm), ...findSettledOutcomeRestatements(replay.narrative, failedFood)];
  const repaired = replay.narrative.replace('把我刚才翻找食物时出的一点薄汗彻底冻住了', '让我留意到刚才翻找食物时出的那一点薄汗还贴着皮肤');
  const afterIssues = [...findThermalGroundingIssues(repaired, warm), ...findSettledOutcomeRestatements(repaired, failedFood)];
  const metrics = (text, errors) => revisionMetrics({ narrative: text }, { passed: !errors.length, qualityResult: { errors } });
  const decision = compareRevision(metrics(replay.narrative, beforeIssues), metrics(repaired, afterIssues));
  assert.equal(decision.accepted, true);
  assert.ok(decision.improved.includes('unsupported_thermal_effect'));
  assert.equal(metrics(repaired, afterIssues).passed, false);
  assert.ok(afterIssues.some(({ code }) => code === 'settled_outcome_repetition'));
  assert.equal(isLocallyRepairableCandidate(metrics(repaired, afterIssues), metrics(replay.narrative, beforeIssues)), true);
});

test('主写作任务仍是短提示而非禁词堆叠，1000至1400目标未减少', () => {
  const prompt = buildSingleScenePrompt({ ...failedFood, ...warm, writingFacts: warm.levelFacts.allowedFacts });
  assert.match(prompt, /目标1000至1400汉字/u);
  assert.match(prompt, /已明白的结论只写一次/u);
  assert.match(prompt, /不(?:用|靠)?反复摆弄身体[和或、]物件/u);
  assert.match(prompt, /取材可选/u);
  assert.match(prompt, /资料不逐条扩写|不逐条扩写资料|不给每条资料配一段感想/u);
  assert.match(prompt, /共同外观不逐个复述|不逐个复述共同外观/u);
  assert.ok(prompt.length < 1600);
});
