import test from 'node:test';

test('初稿可用纯正文协议，保留三段结构而不要求JSON格式', () => {
  const card = { developmentFacts: ['墙壁覆盖白瓷砖。', '空气温暖。'], action: '观察墙壁' };
  const prompt = buildSceneBlockPrompt(card, 1, '', { prose: true }).prompt;
  assert.match(prompt, /三段正文，段落之间空一行/u);
  assert.doesNotMatch(prompt, /"paragraphs"|只返回JSON/u);
});
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildSceneBlockPrompt, buildSingleScenePrompt, compileSceneWritingFacts, normalizeSceneBlockParagraphs, sceneInvariantFacts, splitSceneBlockFacts } from './scene-blocks.js';
import { createProvidedSourceMaterial } from './provided-material.js';
import { buildNarrativeActionAuthority, findNarrativeActionViolations } from './action-authority.js';
import { buildSceneWritingSystem, sceneWritingPromptCharacters } from './writing-action-system.js';
import { SCENE_PROSE_SYSTEM } from './scene-blocks.js';
import { buildProtagonistVoice } from './protagonist-voice.js';
import * as sceneMaterialModule from './scene-blocks.js';

test('连续场面职责：用短系统说明承接认识而非逐项重做个人得失，个性表达仍可选', () => {
  assert.match(SCENE_PROSE_SYSTEM, /围绕一个关注点讲连续场面/u);
  assert.match(SCENE_PROSE_SYSTEM, /后文承接已有认识，不重做情绪结论/u);
  assert.match(SCENE_PROSE_SYSTEM, /句子自然准确/u);
  assert.match(SCENE_PROSE_SYSTEM, /允许具体偏爱、抱怨、自嘲/u);
  assert.match(SCENE_PROSE_SYSTEM, /普通人第一人称冒险小说/u);
  assert.match(SCENE_PROSE_SYSTEM, /事实据材料，想法与日常比较非事件/u);
  assert.ok(SCENE_PROSE_SYSTEM.length <= 88);
  const prompt = buildSingleScenePrompt({ action: '观察周围', writingFacts: ['墙面铺着白色瓷砖。'] });
  assert.doesNotMatch(prompt, /写重点事物与我的具体得失、期待或态度/u);
  assert.match(prompt, /已明白的结论只写一次/u);
  assert.match(prompt, /结尾留一个此刻有分量的细节/u);
  assert.match(prompt, /目标1000至1400汉字/u);
  assert.doesNotMatch(SCENE_PROSE_SYSTEM, /第[一二三四五六七八九\d]+段|诸神|七神|公司|茶水间|一段示例/u);
});

test('连续场面职责：真实v44作者包只读对照，八条事实与分配原样保留而总提示不增长', async (t) => {
  const directory = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/', import.meta.url);
  const cardRaw = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const requestRaw = await readFile(new URL('002-model_request.json', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(cardRaw);
  const oldTask = JSON.parse(requestRaw).task;
  const before = JSON.stringify(card);
  const material = sceneMaterialModule.buildSingleSceneMaterials(card);
  const prompt = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.match(oldTask.system, /围绕重点材料写个人得失/u);
  assert.doesNotMatch(system, /围绕重点材料写个人得失/u);
  assert.doesNotMatch(prompt, /写重点事物与我的具体得失、期待或态度/u);
  assert.deepEqual(material.facts, card.writingFacts);
  assert.deepEqual(material.relevantFactIndices, [1]);
  assert.equal(material.facts.length, 8);
  assert.ok(material.text.includes('原文比喻不作因果'), 'the renderer changes headings, not source clauses');
  assert.ok(prompt.includes(material.text));
  for (const fact of card.writingFacts) assert.equal(prompt.split(fact).length - 1, 1, fact);
  assert.ok(system.length + prompt.length <= oldTask.system.length + oldTask.user.length);
  assert.equal(JSON.stringify(card), before);
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), cardRaw);
  assert.equal(await readFile(new URL('002-model_request.json', directory), 'utf8'), requestRaw);
  t.diagnostic(JSON.stringify({ oldSystemCharacters: oldTask.system.length, newSystemCharacters: system.length,
    oldUserCharacters: oldTask.user.length, newUserCharacters: prompt.length, baseSystemCharacters: SCENE_PROSE_SYSTEM.length,
    facts: material.facts.length, focus: material.relevantFactIndices,
    modelHttp: 0, literaryAcceptance: false, oldCaseReclassified: false }));
});

test('v42文学：真实v40取材重点进入首稿，而全部边界原文仍只出现一次且总提示不增长', async (t) => {
  const directory = new URL('../../artifacts/text-validation/reviewed-four-drafts-v40-20261026/', import.meta.url);
  const rawCard = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const rawRequest = await readFile(new URL('02-model_request.json', directory), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  const oldTask = JSON.parse(rawRequest).task;
  const before = JSON.stringify(card);
  const material = sceneMaterialModule.buildSingleSceneMaterials(card);
  const prompt = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.deepEqual(material.relevantFactIndices, [1], 'rank current scenery, without turning a resource boundary into an invented first-entry need');
  assert.ok(material.worldConstraintFactIndices.includes(7));
  assert.match(material.text, /本稿主写第2条/u);
  assert.match(material.text, /条件与边界（非现场）/u);
  assert.match(system, /允许具体偏爱、抱怨、自嘲/u);
  assert.doesNotMatch(`${system}\n${prompt}`, /身体无损|身体健康|没有已确认的重伤/u);
  assert.match(prompt, /结尾留一个此刻有分量的细节，不再巡视全景/u);
  assert.match(prompt, /1000至1400汉字/u);
  for (const fact of card.writingFacts) assert.equal(prompt.split(fact).length - 1, 1, fact);
  assert.ok(prompt.length + system.length <= oldTask.user.length + oldTask.system.length,
    `${prompt.length + system.length} > ${oldTask.user.length + oldTask.system.length}`);
  assert.equal(card.protagonist.currentNeed, '');
  assert.equal(JSON.stringify(card), before);
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('02-model_request.json', directory), 'utf8'), rawRequest);
  t.diagnostic(JSON.stringify({ oldCharacters: oldTask.system.length + oldTask.user.length,
    newCharacters: system.length + prompt.length, facts: card.writingFacts.length,
    focus: material.relevantFactIndices, modelHttp: 0, literaryAcceptance: false }));
});

function singleMaterialsFixture() {
  const facts = ['墙面铺着白色瓷砖。', '墙面的接缝呈灰色。', '地面的接缝呈黑色。',
    '室内温度恒定在二十摄氏度。', '灯光始终明亮。', '水池里有蓝绿色的水。',
    '如果按下开关，灯光就会熄灭。', '房间里有一条走廊。'];
  const sourceUrl = 'https://offline.invalid/level-fixture';
  const records = facts.map((text, entryIndex) => ({ text, entryIndex,
    sourceRef: { text, entryIndex, url: sourceUrl } }));
  return { levelSlug: 'level-fixture', action: '观察墙面接缝', result: '已看清墙面的接缝',
    actionResolution: { authorized: true, actionKind: 'observe', target: '墙面', observationDimension: '接缝' },
    materialSourceIdentity: { levelSlug: 'level-fixture', sourceUrl, sourceVersion: 'offline-v1' },
    sourceScope: { version: 1, levelSlug: 'level-fixture', sourceUrl, archiveVersion: 'offline-v1',
      archiveHash: 'a'.repeat(64), selectionReason: 'session-choice', location: '房间',
      sourceRefs: records.map(({ text, entryIndex }) => ({ text, entryIndex })) },
    protagonist: { currentNeed: '', condition: '没有已确认的重伤', continuity: '无' },
    writingFacts: facts, levelFacts: { allowedFacts: facts, observationFacts: facts,
      validationSourceRecords: records, writingUnits: records.map(({ text, entryIndex, sourceRef }) => ({
        id: `fixture-${entryIndex}`, entryIndex, text, sourceRef,
        role: entryIndex === 6 ? 'conditional-knowledge' : 'observation',
        ...(entryIndex === 6 ? { conditions: text } : {}),
      })) } };
}

test('v39共享作者材料按已授权对象和维度分层，八条原文及条件各保留一次', () => {
  const card = singleMaterialsFixture();
  const before = structuredClone(card);
  const prompt = buildSingleScenePrompt(card);
  assert.match(prompt, /本轮相关材料/u);
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  assert.equal(materials.version, 'single-scene-materials-v2-observation-writer');
  assert.equal(materials.mode, 'standard');
  assert.deepEqual(materials.facts, card.writingFacts);
  assert.deepEqual(materials.relevantFactIndices, [1]);
  assert.deepEqual(materials.otherObservationFactIndices, [0, 2, 3, 4, 5, 7]);
  assert.deepEqual(materials.worldConstraintFactIndices, [6]);
  assert.match(materials.text, /其他现场观察（可选）/u);
  assert.match(materials.text, /条件与边界（非现场）/u);
  for (const fact of card.writingFacts) {
    assert.equal(materials.text.split(fact).length - 1, 1, fact);
    assert.equal(prompt.split(fact).length - 1, 1, fact);
  }
  assert.ok(prompt.includes(materials.text));
  assert.doesNotMatch(materials.text, /single-scene-materials-v1|relevantFactIndices|人物立足点|目标1000/u);
  assert.match(prompt, /1000至1400汉字|只输出正文/u);
  assert.deepEqual(card, before);
});

test('附加现场须有完整原源绑定，远处、触发或错引用不因写作焦点获得观察许可', () => {
  const card = singleMaterialsFixture();
  const units = card.levelFacts.writingUnits;
  units[0].activationRefs = { satisfied: true };
  Object.assign(units[2], { distanceMeters: 30, distanceScopeReached: false });
  units[3].location = '另一处房间';
  units[4].sourceRef = { ...units[4].sourceRef, text: '这不是原源记录。' };
  units[5].originalText = '池水原本不是这样。';
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  assert.deepEqual(materials.relevantFactIndices, [1]);
  assert.deepEqual(materials.otherObservationFactIndices, [7]);
  assert.deepEqual(materials.worldConstraintFactIndices, [0, 2, 3, 4, 5, 6]);
  for (const fact of card.writingFacts) assert.equal(materials.text.split(fact).length - 1, 1, fact);
});

test('真实v49写作包只读回放：蜂鸣可用，景观概述和未到定居点仍作边界，不增加总长度', async (t) => {
  const directory = new URL('../../artifacts/gameplay-validation/located-action-illustrated-v49-20261110/', import.meta.url);
  const rawCard = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const rawRequest = await readFile(new URL('002-model_request.json', directory), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  const oldTask = JSON.parse(rawRequest).task;
  const before = JSON.stringify(card);
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  const prompt = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.deepEqual(materials.relevantFactIndices, [0]);
  assert.deepEqual(materials.otherObservationFactIndices, [4, 5]);
  assert.deepEqual(materials.worldConstraintFactIndices, [1, 2, 3, 6, 7]);
  const observationHeading = materials.text.indexOf('其他现场观察（可选）');
  const boundaryHeading = materials.text.indexOf('条件与边界（非现场）');
  assert.ok(observationHeading > 0 && boundaryHeading > observationHeading);
  for (const index of [4, 5]) assert.ok(materials.text.slice(observationHeading, boundaryHeading).includes(card.writingFacts[index]));
  for (const index of [1, 2, 3, 6, 7]) assert.ok(materials.text.slice(boundaryHeading).includes(card.writingFacts[index]));
  for (const fact of card.writingFacts) assert.equal(prompt.split(fact).length - 1, 1, fact);
  assert.match(prompt, /原文比喻不作因果/u);
  assert.match(prompt, /目标1000至1400汉字/u);
  assert.ok(system.length + prompt.length <= oldTask.system.length + oldTask.user.length);
  assert.equal(JSON.stringify(card), before);
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('002-model_request.json', directory), 'utf8'), rawRequest);
  t.diagnostic(JSON.stringify({ oldCharacters: oldTask.system.length + oldTask.user.length,
    newCharacters: system.length + prompt.length, facts: materials.facts.length,
    observationIndices: materials.otherObservationFactIndices, boundaryIndices: materials.worldConstraintFactIndices,
    modelHttp: 0, literaryAcceptance: false }));
});

test('v39未知未授权或异源焦点不造重点，无依据维度不挪借另一物件的事实', () => {
  const base = singleMaterialsFixture();
  const material = card => sceneMaterialModule.buildSingleSceneMaterials(card);
  for (const card of [
    { ...base, actionResolution: { ...base.actionResolution, authorized: false } },
    { ...base, actionResolution: { ...base.actionResolution, target: '不存在的设备' } },
    { ...base, actionResolution: { ...base.actionResolution, target: '水池', observationDimension: '接缝' } },
    { ...base, materialSourceIdentity: { ...base.materialSourceIdentity, sourceUrl: 'https://other.invalid/level-fixture' } },
    { ...base, materialSourceIdentity: { ...base.materialSourceIdentity, levelSlug: 'other-level' } },
    { ...base, materialSourceIdentity: { ...base.materialSourceIdentity, sourceVersion: 'other-version' } },
  ]) {
    const result = material(card);
    assert.deepEqual(result.relevantFactIndices, []);
    assert.doesNotMatch(result.text, /本轮相关材料|人物立足点/u);
    for (const fact of card.writingFacts) assert.ok(result.text.includes(fact));
  }
});

test('v39新发现和已兑现旧问题只按完整同源材料关联，不接纳半句或混入新事实', () => {
  const base = singleMaterialsFixture();
  const material = overrides => sceneMaterialModule.buildSingleSceneMaterials({ ...base,
    actionResolution: { ...base.actionResolution, target: '未给定的周围环境', observationDimension: '' }, ...overrides });
  assert.deepEqual(material({ newFact: base.writingFacts[5] }).relevantFactIndices, [5]);
  assert.deepEqual(material({ oldHook: '池水是什么颜色？', resolvedHook: base.writingFacts[5] }).relevantFactIndices, [5]);
  for (const overrides of [{ newFact: '蓝绿色' }, { newFact: `${base.writingFacts[5]}池底还有黄金。` },
    { resolvedHook: base.writingFacts[5] }, { newFact: '水池里有金色的水。' }]) {
    assert.deepEqual(material(overrides).relevantFactIndices, []);
  }
});

test('v39纯材料保留真实结算身体记忆及额外边界，私有完整任务必须显式走原路径', () => {
  const base = singleMaterialsFixture();
  const extra = '水体永远不会结冰。';
  const extraRef = { text: extra, entryIndex: 8, url: base.materialSourceIdentity.sourceUrl };
  const card = { ...base, result: '未能分辨接缝深度。', previousContext: '上一回合仍在墙边。',
    authorizedConsequence: '右臂原有疼痛仍未恢复。', oldHook: '墙角的形状是什么？', resolvedHook: '墙角仍是直角。',
    protagonist: { currentNeed: '想歇一会儿', condition: '疲劳已经影响动作节奏', continuity: '左腿旧伤未愈',
      memoryPolicy: 'realtime-ordinary-life-v1', backgroundFacts: ['普通城市上班者'],
      personalMemories: [{ id: 'M1', text: '我记得切入前在车站等过末班车。' }] },
    sourceScope: { ...base.sourceScope, sourceRefs: [...base.sourceScope.sourceRefs, { text: extra, entryIndex: 8 }] },
    levelFacts: { ...base.levelFacts, validationFacts: [...base.writingFacts, extra],
      validationSourceRecords: [...base.levelFacts.validationSourceRecords, { text: extra, entryIndex: 8, sourceRef: extraRef }],
      writingUnits: [...base.levelFacts.writingUnits,
        { id: 'fixture-8', entryIndex: 8, text: extra, sourceRef: extraRef, role: 'observation' }] } };
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  for (const value of [card.result, card.previousContext, card.authorizedConsequence, card.oldHook, card.resolvedHook,
    card.protagonist.currentNeed, card.protagonist.condition, card.protagonist.continuity,
    card.protagonist.personalMemories[0].text, extra]) assert.ok(materials.text.includes(value), value);
  assert.equal(materials.text.split(extra).length - 1, 1);
  for (const key of ['proseWorkshopTask', 'journeyWritingTask']) {
    const task = { system: 'special full system', user: 'special full material' };
    const special = { ...card, [key]: task };
    assert.equal(buildSingleScenePrompt(special), task.user);
    assert.throws(() => sceneMaterialModule.buildSingleSceneMaterials(special), error =>
      error.code === 'SINGLE_SCENE_MATERIALS_SPECIAL_TASK_UNSUPPORTED' && Boolean(error.mode));
  }
});

test('v39真实v38八条材料完整只读回放，分层不改原来源或夸称新模型文字', async (t) => {
  const directory = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const rawCard = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const rawRequest = await readFile(new URL('02-model_request.json', directory), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  const before = JSON.stringify(card);
  const oldTask = JSON.parse(rawRequest).task;
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  const prompt = buildSingleScenePrompt(card);
  assert.equal(materials.facts.length, 8);
  assert.deepEqual(materials.facts, card.writingFacts);
  assert.ok(materials.relevantFactIndices.includes(1));
  for (const fact of card.writingFacts) assert.equal(materials.text.split(fact).length - 1, 1, fact);
  assert.equal(card.protagonist.currentNeed, '');
  assert.doesNotMatch(materials.text, /人物立足点|每个重点|各配一段|新危险转折/u);
  t.diagnostic(JSON.stringify({ originalUserCharacters: oldTask.user.length,
    materialCharacters: materials.text.length, currentUserCharacters: prompt.length,
    factsRetained: materials.facts.length, relevantFactIndices: materials.relevantFactIndices,
    originalCardSha256: createHash('sha256').update(rawCard).digest('hex'), modelHttp: 0,
    publicationReady: false, literaryAcceptance: false }));
  assert.equal(JSON.stringify(card), before);
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('02-model_request.json', directory), 'utf8'), rawRequest);
});

test('v38只读回放v37真实作者输入：保留完整来源和权限，只清理任务化投影', async (t) => {
  const directory = new URL('../../artifacts/text-validation/unified-findings-v37-20261024/', import.meta.url);
  const rawCard = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const rawRequest = await readFile(new URL('02-model_request.json', directory), 'utf8');
  const rawResponse = await readFile(new URL('03-model_response.json', directory), 'utf8');
  const { sceneCard: frozen } = JSON.parse(rawCard);
  const previous = JSON.parse(rawRequest).task;
  const response = JSON.parse(rawResponse).response;
  const before = JSON.stringify(frozen);
  assert.equal(frozen.protagonist.currentNeed, '想看清眼前最在意的细节');
  assert.ok(previous.user.includes(frozen.protagonist.currentNeed));
  assert.ok(previous.user.includes(`结果：${frozen.result}`));
  assert.match(response, /先看清眼前最在意的东西/u);
  const voice = buildProtagonistVoice({ action: frozen.action,
    context: { player: { hp: 100, energy: 100, hydration: 100 } } });
  const card = { ...frozen, protagonist: { ...frozen.protagonist, currentNeed: voice.currentNeed } };
  const prompt = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  const han = text => [...text.matchAll(/\p{Script=Han}/gu)].length;
  t.diagnostic(JSON.stringify({ frozenDraftHan: han(response), factsRetained: frozen.writingFacts.filter(fact => prompt.includes(fact)).length,
    writingFacts: frozen.writingFacts.length, previousUserCharacters: previous.user.length, currentUserCharacters: prompt.length,
    previousUserHan: han(previous.user), currentUserHan: han(prompt), previousSystemCharacters: previous.system.length,
    currentSystemCharacters: system.length, previousCombinedCharacters: previous.user.length + previous.system.length,
    currentCombinedCharacters: prompt.length + system.length,
    frozenRequestSha256: createHash('sha256').update(rawRequest).digest('hex') }));
  assert.equal(voice.currentNeed, '');
  assert.doesNotMatch(prompt, /人物立足点|先弄清眼前环境|想看清眼前最在意|仍成立的状态：无|已结算后果：切入刚刚结束|前情：切入刚刚结束|建议6至9段|各段提供不同的新信息/u);
  assert.ok(!prompt.includes(`结果：${frozen.result}`));
  assert.equal((prompt.match(/行动：观察刚刚切入后的周围环境/gu) || []).length, 1);
  assert.match(prompt, /1000至1400汉字/u);
  assert.match(prompt, /长短自然分段/u);
  for (const fact of frozen.writingFacts) assert.ok(prompt.includes(fact), fact);
  assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  assert.equal((system.match(/本次动作范围：/gu) || []).length, 1);
  assert.ok(prompt.length < previous.user.length);
  assert.equal(JSON.stringify(frozen), before);
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('02-model_request.json', directory), 'utf8'), rawRequest);
  assert.equal(await readFile(new URL('03-model_response.json', directory), 'utf8'), rawResponse);
});

test('v38只有精确匹配已授权观察模板才省略结果，真实、失败和未知结果均保留', () => {
  const base = { action: '观察墙面', result: '已看清墙面当前显露的样貌', isFirstEntry: true,
    actionResolution: { authorized: true, actionKind: 'observe', target: '墙面', observationDimension: '' },
    writingFacts: ['墙面铺着白砖。'] };
  const before = JSON.stringify(base);
  assert.doesNotMatch(buildSingleScenePrompt(base), /结果：/u);
  for (const card of [
    { ...base, result: '已看清墙面当前显露的样貌：砖缝里有水雾。' },
    { ...base, result: '已看清墙面当前显露的样貌，但被柜子挡住的区域仍未知。' },
    { ...base, result: '已看清墙面的接缝：接缝向右延伸。' },
    { ...base, result: '未能看清墙面的接缝。' },
    { ...base, actionResolution: { ...base.actionResolution, authorized: false } },
    { ...base, actionResolution: { ...base.actionResolution, actionKind: 'search' } },
    { ...base, actionResolution: undefined },
    { ...base, actionResolution: { ...base.actionResolution, target: '另一面墙' } },
  ]) assert.ok(buildSingleScenePrompt(card).includes(`结果：${card.result}`), card.result);
  assert.match(buildSingleScenePrompt({ ...base, result: undefined }), /结果：未确认/u);
  const dimension = { ...base, result: '已看清墙面的接缝',
    actionResolution: { ...base.actionResolution, observationDimension: '接缝' } };
  assert.doesNotMatch(buildSingleScenePrompt(dimension), /结果：/u);
  assert.equal(JSON.stringify(base), before);
});

test('v38空诉求不兜底，空连续性及精确入场摘要仅从作者投影移除，真实状态保留', () => {
  const base = { action: '观察墙面', isFirstEntry: true, previousContext: '切入刚刚结束',
    authorizedConsequence: '切入刚刚结束', protagonist: { currentNeed: '', continuity: '无' },
    writingFacts: ['墙面铺着白砖。'] };
  const before = structuredClone(base);
  for (const currentNeed of ['', undefined, null, '   ']) {
    const card = { ...base, protagonist: { ...base.protagonist, currentNeed } };
    const prompt = buildSingleScenePrompt(card);
    assert.doesNotMatch(prompt, /人物立足点|先弄清|最在意的细节|切入刚刚结束|仍成立的状态/u);
    for (const block of [1, 2]) assert.doesNotMatch(buildSceneBlockPrompt(card, block).prompt,
      /人物立足点|先弄清|最在意的细节/u);
  }
  const real = { ...base, previousContext: '切入刚刚结束后，我确认墙面有雾。',
    authorizedConsequence: '右臂原有的疼痛仍在。', protagonist: { currentNeed: '眼下想喝一口能放心咽下的水',
      continuity: '无可用食物；墙面依旧覆雾；左脚旧伤未愈' } };
  const prompt = buildSingleScenePrompt(real);
  for (const value of [real.previousContext, real.authorizedConsequence, real.protagonist.currentNeed,
    real.protagonist.continuity]) assert.ok(prompt.includes(value), value);
  for (const block of [1, 2]) {
    const task = buildSceneBlockPrompt(real, block);
    assert.ok(task.prompt.includes(real.protagonist.currentNeed));
    assert.equal(task.prompt.split(real.protagonist.currentNeed).length - 1, 1);
  }
  assert.deepEqual(base, before);
});

test('真实v34失败输入的权限仅留system一处，user只交代已发生数据，提示缩短且原卡不改', async () => {
  const directory = new URL('../../artifacts/text-validation/writing-authority-v34-20261023/', import.meta.url);
  const { sceneCard: card } = JSON.parse(await readFile(new URL('01-scene_card.json', directory), 'utf8'));
  const previous = JSON.parse(await readFile(new URL('02-model_request.json', directory), 'utf8'));
  const before = JSON.stringify(card); const prompt = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.match(prompt, /本次已发生：\n行动：观察刚刚切入后的周围环境/u);
  assert.match(prompt, /场景范围：房间。/u);
  assert.doesNotMatch(prompt, /当前位置：房间。/u);
  assert.doesNotMatch(prompt, /操作范围：|动作范围：|原站位|随身物品沿用|涉及物品：无|未行走|未取用|尝试也是动作|其余操作留给玩家/u);
  assert.equal((system.match(/本次动作范围：/gu) || []).length, 1);
  assert.match(system, /本次动作范围：感知眼前环境。/u);
  assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  assert.doesNotMatch(system, /原站位|未行走|不能动|不新增触碰、移动/u);
  assert.ok(findNarrativeActionViolations('我走向洗手台。', card.narrativeActionAuthority).length);
  assert.ok(findNarrativeActionViolations('我拿起沐浴露。', card.narrativeActionAuthority).length);
  assert.ok(findNarrativeActionViolations('我拧开水龙头。', card.narrativeActionAuthority).length);
  assert.match(prompt, /1000至1400汉字/u);
  assert.match(prompt, /取材可选；原文比喻不作因果/u);
  for (const fact of card.writingFacts) assert.ok(prompt.includes(fact), fact);
  assert.ok(prompt.length < previous.task.user.length, `${prompt.length} >= ${previous.task.user.length}`);
  assert.ok(sceneWritingPromptCharacters({ system, user: prompt }, card)
    < previous.task.system.length + previous.task.user.length);
  assert.equal(JSON.stringify(card), before);
});

test('明确首入时省略精确通用入场摘要，真实后果与未明确首入的语境仍保留', () => {
  const card = { action: '观察环境', result: '看清环境', isFirstEntry: true, previousContext: '切入刚刚结束',
    authorizedConsequence: '切入刚刚结束', writingFacts: ['墙面为白色。'] };
  const prompt = buildSingleScenePrompt(card);
  assert.doesNotMatch(prompt, /切入刚刚结束/u);
  const unknownEntry = buildSingleScenePrompt({ ...card, isFirstEntry: undefined });
  assert.equal(unknownEntry.split('切入刚刚结束').length - 1, 1);
  const different = buildSingleScenePrompt({ ...card, authorizedConsequence: '体温略有下降。' });
  assert.ok(different.includes('体温略有下降。'));
});

test('system与user合并仍区分搜索轻触、取出及设备操作，未取用不等于没有携带', () => {
  const resolution = kind => buildNarrativeActionAuthority({ authorized: true, actionKind: kind },
    { inventory: ['杏仁水', '旧笔记本'], sceneObjects: ['墙面'] });
  const base = { action: '观察墙面', result: '看清墙面', sourceScope: { location: '房间' },
    writingFacts: ['墙面为白色。'], narrativeActionAuthority: resolution('observe') };
  const before = structuredClone(base); const observed = buildSingleScenePrompt(base);
  assert.match(observed, /当前位置：房间。/u);
  assert.doesNotMatch(observed, /原站位|操作范围|身体与位置沿用/u);
  assert.doesNotMatch(observed, /杏仁水|旧笔记本|没有携带|没有随身物品/u);
  assert.deepEqual(base, before);
  const searchedCard = { ...base, action: '搜索墙边', narrativeActionAuthority: resolution('search') };
  const searched = buildSingleScenePrompt(searchedCard);
  const searchSystem = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, searchedCard);
  assert.match(searchSystem, /搜索范围查看或轻触已有物件/u);
  assert.match(searchSystem, /位移限于本次已结算范围/u);
  assert.match(searched, /行动：搜索墙边/u);
  assert.doesNotMatch(searched, /不开关设备|不取用|操作范围/u);
  const retrievedCard = { ...base, action: '取出杏仁水', narrativeActionAuthority:
    { ...resolution('retrieve'), activeItems: ['杏仁水'] } };
  const retrieved = buildSingleScenePrompt(retrievedCard);
  const retrieveSystem = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, retrievedCard);
  assert.match(retrieved, /涉及物品：杏仁水/u);
  assert.match(retrieveSystem, /取出本次指定的随身物品/u);
  assert.doesNotMatch(retrieveSystem, /饮用本次指定|设备或物件操作/u);
  assert.doesNotMatch(retrieved, /旧笔记本|不饮用|不消耗/u);
  assert.ok(findNarrativeActionViolations('我伸手碰了碰墙面。', base.narrativeActionAuthority)
    .some(({ code }) => code === 'unchosen_contact_action'));
  assert.ok(findNarrativeActionViolations('我按下开关。', resolution('retrieve'))
    .some(({ code }) => code === 'unchosen_device_operation'));
});

test('缺失结算或物品涉及关系明确未知，不暴露整个库存、改写为无物或推导新动作', () => {
  const card = { narrativeActionAuthority: { inventoryItems: ['手电筒', '杏仁水'], activeItems: [] } };
  const before = structuredClone(card);
  const prompt = buildSingleScenePrompt(card);
  assert.match(prompt, /行动：未给定。\n结果：未确认。/u);
  assert.match(prompt, /涉及物品：未明确。/u);
  assert.doesNotMatch(prompt, /手电筒|杏仁水|确实没有|实际随身物品|原站位/u);
  assert.match(buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card), /缺失的权限或结果保留未知/u);
  assert.deepEqual(card, before);
  const received = buildSingleScenePrompt({ action: '拾取毛巾', result: '毛巾已进入库存',
    narrativeActionAuthority: { actionKind: 'pickup', inventoryItems: [], activeItems: [], receivedItems: ['毛巾'] } });
  assert.match(received, /涉及物品：毛巾。/u);
});

test('单稿只去掉完全相同的物理边界副本，未投放的完整约束仍保留，档案不改', () => {
  const temperature = '室内温度保持十七摄氏度。';
  const sound = '除人员自行发出的声音外，这里并不存在任何可被人耳感知到的噪音。';
  const card = { action: '观察房间', writingFacts: [temperature],
    levelFacts: { allowedFacts: [temperature, sound], validationFacts: [temperature, sound] } };
  const before = JSON.stringify(card); const prompt = buildSingleScenePrompt(card);
  assert.equal(prompt.split(temperature).length - 1, 1);
  assert.equal(prompt.split(sound).length - 1, 1);
  const distinct = '室内温度保持十七摄氏度，光线永远恒定。';
  const differentParent = buildSingleScenePrompt({ ...card,
    levelFacts: { allowedFacts: [temperature, distinct], validationFacts: [temperature, distinct] } });
  assert.ok(differentParent.includes(distinct));
  assert.equal(JSON.stringify(card), before);
});

test('实时完整正文不强制每条事实改写心理，也不强制制造未知疑问或固定故事骨架', () => {
  const card = { action: '观察周围', result: '看见白色瓷砖与洗护用品',
    writingFacts: ['墙面铺着白色瓷砖。', '室内没有食物。', '柜内有洗发水。'] };
  const before = JSON.stringify(card); const prompt = buildSingleScenePrompt(card);
  assert.doesNotMatch(prompt, /各段提供不同的新信息/u);
  assert.match(prompt, /不为结尾硬造疑问或危险/u);
  assert.doesNotMatch(prompt, /人物立足点|先弄清眼前环境与可用条件/u);
  assert.doesNotMatch(prompt, /留一个当下还不能确认|依次改变我的判断或愿望|深处的风险/u);
  assert.doesNotMatch(prompt, /第[一二三四五六七八九\d]+段必须|原创语气示范|固定六段/u);
  assert.ok(prompt.length < 1300);
  assert.equal(JSON.stringify(card), before);
});

test('健康状态和小额体力记账不喂给写作，真实症状仍保留且原状态不改', () => {
  const card = { action: '找食物', result: '未找到食物', developmentFacts: ['洗手台边有洗发水。'],
    authorizedConsequence: '在当前场景完成搜索并有轻微体力消耗',
    protagonist: { condition: '没有已确认的重伤；体力仍能支撑谨慎行动；暂时没有强烈口渴' } };
  const before = JSON.stringify(card);
  assert.doesNotMatch(buildSingleScenePrompt(card), /已有身体状态|轻微体力消耗|暂时没有强烈口渴/u);
  assert.equal(JSON.stringify(card), before);
  assert.match(buildSingleScenePrompt({ ...card, protagonist: { condition: '已有冻伤尚未恢复；疲劳已经影响动作节奏' } }), /冻伤尚未恢复|疲劳已经影响/u);
  assert.deepEqual(compileSceneWritingFacts({ levelFacts: { allowedFacts: ['万事俱备，洗浴开始。在浴缸注水期间，白雾涌出。', '墙面铺着洁白瓷砖。'] } }), ['墙面铺着洁白瓷砖。']);
});

test('v43身体材料：未知或坏condition不字符串化为症状，也不兜底为健康', () => {
  const base = { action: '观察周围', writingFacts: ['室内保持十七摄氏度。', '食物资源匮乏。'],
    authorizedEffects: { hp: 0, energy: -1, hydration: -1 },
    authorizedConsequence: '这次动作带来轻微疲劳' };
  for (const condition of [undefined, null, false, 0, NaN, {}, [], ['已有旧伤'], { label: '已有旧伤' }]) {
    const card = { ...base, protagonist: { condition, currentNeed: '' } };
    const before = structuredClone(card);
    const prompt = buildSingleScenePrompt(card);
    assert.doesNotMatch(prompt, /已有身体状态|\[object Object\]|已有旧伤|身体健康|身体无损|轻微疲劳/u);
    assert.equal(prompt.split(base.writingFacts[0]).length - 1, 1);
    assert.equal(prompt.split(base.writingFacts[1]).length - 1, 1);
    assert.deepEqual(card, before);
  }
});

test('v43身体材料：真实低体力和缺水及已有饥饿保留，正常凉感不需虚构伤病', () => {
  const base = { action: '观察周围', writingFacts: ['室内保持十七摄氏度。'],
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, activeItems: [], inventoryItems: [] } };
  const lowVoice = buildProtagonistVoice({ context: { player: { hp: 100, energy: 25, hydration: 20 } } });
  const low = { ...base, protagonist: lowVoice, authorizedConsequence: '原有的左脚疼痛仍在。' };
  const before = structuredClone(low);
  const prompt = buildSingleScenePrompt(low);
  assert.match(prompt, /体力接近透支/u);
  assert.match(prompt, /口渴明显/u);
  assert.ok(prompt.includes(lowVoice.currentNeed));
  assert.ok(prompt.includes(low.authorizedConsequence));
  assert.equal(prompt.split(base.writingFacts[0]).length - 1, 1);
  const hungry = buildSingleScenePrompt({ ...base, protagonist: { condition: '此前已确认饥饿，仍未缓解' },
    authorizedConsequence: '本次既有饥饿状态没有改变。' });
  assert.match(hungry, /此前已确认饥饿，仍未缓解/u);
  assert.match(hungry, /本次既有饥饿状态没有改变/u);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, low);
  assert.match(system, /心里话与普通冷热感可写/u);
  assert.doesNotMatch(system, /禁止描写身体|不能有身体感受/u);
  assert.deepEqual(low, before);
});

test('真实C-770写作包不被文章图注和重复白光挤掉白瓷砖，档案不改', async () => {
  const { primarySourceArchive } = await import('../primary-source-archive.js');
  const { buildSceneCardFromContext } = await import('../adapters/scene-card-adapter.js');
  const level = await primarySourceArchive.get('level-c-770');
  const before = JSON.stringify(level);
  const card = buildSceneCardFromContext({ level, actionText: '观察刚刚切入后的周围环境',
    context: { inventory: [], isContinuation: false, levelTurn: 0 } });
  const facts = compileSceneWritingFacts(card);
  const packet = facts.join('\n');
  assert.match(packet, /墙面均铺上光滑、洁白的瓷砖，无法打破/u);
  assert.match(packet, /十七摄氏度/u);
  assert.match(packet, /光洁如新|污秽/u);
  assert.match(packet, /无论何时，瓷砖上都覆满一层稀薄的水雾/u);
  assert.doesNotMatch(packet, /湿度过大|小水珠/u);
  assert.doesNotMatch(packet, /本文档|和水接触的感觉|重新开始你的|期待阁下|恭候多时|你的小黄鸭/u);
  assert.doesNotMatch(sceneInvariantFacts(card).join(''), /期待阁下/u);
  assert.ok(facts.length <= 8 && packet.length <= 1300);
  assert.equal(JSON.stringify(level), before);
});

test('真实Level 11失败回放的来源版本：首入扎根街面，不把异地设定或发现史当成所见', async () => {
  const { buildSceneCardFromContext } = await import('../adapters/scene-card-adapter.js');
  const { ENTRY_OBSERVATION_ACTION } = await import('../domain/entry-scene.js');
  const { level } = JSON.parse(await readFile(new URL('../../data/primary-source-archive-v1/level-11/a0cbcebaf2bd9603d61a7fcc94fd81421784fb7aabd020fb53707a5b4fccbc09.json', import.meta.url), 'utf8'));
  const before = JSON.stringify(level);
  const card = buildSceneCardFromContext({ level, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: [], isContinuation: false, levelTurn: 0 } });
  assert.equal(card.sourceScope.location, '城市');
  assert.equal(card.newFact, '');
  const materials = sceneMaterialModule.buildSingleSceneMaterials(card);
  assert.deepEqual(materials.relevantFactIndices, []);
  assert.match(materials.text, /永远停滞在白天/u);
  assert.match(materials.text, /黄色油漆画线/u);
  assert.match(materials.text, /路灯.*亮起.*关闭/u);
  assert.match(materials.text, /混凝土人行道/u);
  assert.match(materials.text, /温暖又干燥/u);
  assert.doesNotMatch(materials.text, /阿尔戈斯|拉尔夫|后室电台|内部结构|地标|2016 年|Level 92|通向天空/u);
  const archive = card.levelFacts.validationSourceRecords.map(({ text }) => text).join('\n');
  assert.match(archive, /阿尔戈斯.*拉尔夫/u);
  assert.match(archive, /这些建筑的内部结构/u);
  assert.match(archive, /2016 年/u);
  assert.match(archive, /尽管有些层级.*Level 92/u);
  assert.match(archive, /有些人行道.{0,20}通向天空/u);
  assert.equal(JSON.stringify(level), before);
});

test('真实Level 80：保留作者已看到的沼泽物理细节，不移植历史对话、道具、比喻或脚下陷落', async () => {
  const { buildSceneCardFromContext } = await import('../adapters/scene-card-adapter.js');
  const { ENTRY_OBSERVATION_ACTION } = await import('../domain/entry-scene.js');
  const { collectBoundSourceClaimRecords } = await import('./source-claim-authority.js');
  const replay = JSON.parse(await readFile(new URL('../../artifacts/text-validation/replay-2026-11-29T13-29-09-108Z-level-80-0abbe79d-1854-472e-a6d3-7de32a7ce751.json', import.meta.url), 'utf8'));
  assert.match(replay.writingFacts.join('\n'), /施瓦茨博士.*沼泽有层级吗/u);
  assert.match(replay.writingFacts.join('\n'), /房子的框架.*没钉上木板/u);
  const { level } = JSON.parse(await readFile(new URL('../../data/primary-source-archive-v1/level-80/9c78ef2a4a9d6182fbaa303d7dbc3d1fe02d94b58272933e5216d929f6f39fa2.json', import.meta.url), 'utf8'));
  const before = JSON.stringify(level);
  const card = buildSceneCardFromContext({ level, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: [], isContinuation: false, levelTurn: 0 } });
  assert.equal(card.sourceScope.location, '沼泽地');
  assert.equal(card.sourceScope.selectionReason, 'session-choice');
  const packet = buildSingleScenePrompt(card);
  const bound = collectBoundSourceClaimRecords(card).records;
  const observations = [/树木从浑浊的泥潭中伸出来/u, /沼泽异常安静.*空气又浓重又刺鼻/u, /水又粘稠又停滞.*彩虹般的薄膜/u];
  for (const pattern of observations) {
    assert.match(packet, pattern);
    const record = bound.find(unit => pattern.test(unit.text));
    assert.ok(record, String(pattern));
    assert.equal(record.sourceRef.text.slice(record.sourceRef.charStart, record.sourceRef.charEnd), record.text);
  }
  assert.doesNotMatch(packet, /施瓦茨博士|驴曼|图丝黛|没钉上木板|泥丘|尸体|墙壁|相机|手机|膝盖深陷|雾气/u);
  const archive = card.levelFacts.validationSourceRecords.map(entry => entry.text).join('\n');
  assert.match(archive, /沼泽有层级吗/u);
  assert.match(archive, /房子的框架.*没钉上木板/u);
  assert.match(archive, /膝盖深陷.*查看手机/u);
  assert.equal(JSON.stringify(level), before);
});

test('真实C-338：第一次看楼内，钟表定格、无线信号和实体图鉴不被当成已看见或可测试的物件', async () => {
  const { buildSceneCardFromContext } = await import('../adapters/scene-card-adapter.js');
  const { ENTRY_OBSERVATION_ACTION } = await import('../domain/entry-scene.js');
  const replay = JSON.parse(await readFile(new URL('../../artifacts/text-validation/replay-2026-11-29T13-25-44-038Z-level-c-338-058e7620-73e8-436b-b0ef-c27d6f6f578b.json', import.meta.url), 'utf8'));
  assert.match(replay.writingFacts.join('\n'), /所有钟表定格.*咖啡机/u);
  assert.match(replay.drafts[0].paragraphs.join('\n'), /暗灰色的绒面.*[\s\S]*墙面上嵌着一块电子屏[\s\S]*口袋里的手机/u);
  const { level } = JSON.parse(await readFile(new URL('../../data/primary-source-archive-v1/level-c-338/112e64d0ab61b3d2f7e8d04fabde5f83b46c966083c922fd77639364e7647c6b.json', import.meta.url), 'utf8'));
  const original = JSON.stringify(level);
  const card = buildSceneCardFromContext({ level, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: ['手电筒'], isContinuation: false, levelTurn: 0 } });
  assert.equal(card.sourceScope.location, '大楼内部');
  assert.equal(card.sourceScope.selectionReason, 'source-arrival');
  const packet = buildSingleScenePrompt(card);
  assert.match(packet, /短绒地毯.*走廊.*门.*隔断工位.*电脑屏幕.*0x0000C338/u);
  assert.doesNotMatch(packet, /灰白色薄雾|建筑内部结构通常呈现为。|一楼通向室外|所有钟表|咖啡机|定格|满格|楼梯间|西装|红罐|玻璃凝视者|键盘敲击/u);
  const audit = card.levelFacts.validationSourceRecords;
  assert.ok(audit.some(entry => /所有钟表定格/u.test(entry.text) && entry.applicability.some(unit =>
    unit.role === 'unplaced-device-knowledge' && /所有钟表定格/u.test(entry.text.slice(unit.charStart, unit.charEnd)))));
  assert.ok(audit.some(entry => /玻璃凝视者/u.test(entry.text) && entry.applicability.some(unit => unit.role === 'entity-profile')));
  assert.equal(JSON.stringify(level), original);
});

test('程序选择的范围、已结算的位置和前次锚点不互换，观察不伪装沿途移动', () => {
  const card = { action: '观察周围', result: '看见白砖水厅',
    sourceScope: { location: '房间', selectionReason: 'session-choice' },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [] } };
  const observed = buildSingleScenePrompt(card);
  assert.match(observed, /场景范围：房间。/u);
  assert.match(observed, /范围不是落脚点。只观察，不补触碰或位移。/u);
  assert.doesNotMatch(observed, /当前位置：房间。/u);
  assert.match(buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card), /本次动作范围：感知眼前环境。/u);
  const moved = { ...card, sourceScope: { location: '走廊', selectionReason: 'settled-move' },
    narrativeActionAuthority: { actionKind: 'traverse', canRelocate: true } };
  const settled = buildSingleScenePrompt(moved);
  assert.match(settled, /当前位置：走廊。/u);
  assert.match(buildSceneWritingSystem(SCENE_PROSE_SYSTEM, moved), /已结算路径行走/u);
  assert.doesNotMatch(settled, /原站位|原位置观察|不补触碰或位移/u);
  const touched = buildSingleScenePrompt({ ...card, narrativeActionAuthority: { ...card.narrativeActionAuthority,
    capabilityIds: ['touch-object'] } });
  assert.doesNotMatch(touched, /不补触碰或位移/u);
  const prior = buildSingleScenePrompt({ action: '找出口', previousPosition: '房间' });
  assert.match(prior, /上一处位置：房间。/u);
  assert.doesNotMatch(prior, /当前位置：/u);
});

test('感官与恒定事实也先继承幻觉/区域父条件，不能先拆句再挑光温声音', () => {
  const conditional = '若是沿小径进入棚屋，屋内光照昏暗。棚屋后窗能看见水塔。';
  const illusion = '幻觉内容包括：光照始终恒定，阳光充足。水温保持温热。';
  const facts = ['墙面铺着白瓷砖。', conditional, illusion];
  const card = { action: '观察墙面', developmentFacts: facts,
    levelFacts: { allowedFacts: facts, validationFacts: facts },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false } };
  const packet = compileSceneWritingFacts(card).join('\n');
  assert.doesNotMatch(packet, /棚屋后窗|水塔|阳光充足|水温保持/u);
  assert.doesNotMatch(sceneInvariantFacts(card).join('\n'), /阳光充足|水温保持/u);
  assert.match(packet, /白瓷砖/u);
});

test('同源已提供素材只改变写作优先级，不删校验档案或伪装成角色发现', () => {
  const level = { slug: 'level-material', url: 'https://example.test/level-material', loreSource: { version: 'fixture-v1' } };
  const facts = ['墙面铺着白瓷砖。', '柱子从水下伸出。', '房间通过走廊彼此相连。'];
  const card = { action: '观察周围', developmentFacts: facts,
    materialSourceIdentity: { levelSlug: level.slug, sourceUrl: level.url, sourceVersion: level.loreSource.version },
    sourceMaterialHistory: [createProvidedSourceMaterial(level, ['墙面铺着白瓷砖。'])],
    levelFacts: { allowedFacts: facts, validationFacts: facts } };
  const packet = compileSceneWritingFacts(card);
  assert.ok(!packet[0].includes('白瓷砖'));
  assert.ok(packet.some((fact) => fact.includes('白瓷砖')));
  assert.deepEqual(card.levelFacts.validationFacts, facts);
  assert.equal(card.discoveries, undefined);
});

test('末端按事实族去重后再分配八条素材，不让优先的水波句吃掉空间与声音', () => {
  const facts = ['整个这里内均流淌着微波起伏的温水。',
    '液体表面均荡漾着轻微而永不停歇的涟漪。',
    '水面上的涟漪轻微而永不停歇。', '水波不再发出应有的荡漾声。',
    '墙壁与地面铺着白色瓷砖。', '柱子从水下伸出。', '一些阶梯径直通向水底。',
    '房间通过走廊彼此相连。', '光线从不规律的角度射入。'];
  const packet = compileSceneWritingFacts({ action: '观察周围', developmentFacts: facts,
    levelFacts: { allowedFacts: facts, validationFacts: facts } });
  const waveSlots = packet.filter((fact) => /微波|涟漪/u.test(fact) && !/声音|荡漾声/u.test(fact));
  assert.equal(waveSlots.length, 1, packet.join('\n'));
  assert.ok(waveSlots[0].includes('温水'));
  assert.ok(packet.some((fact) => fact.includes('阶梯')));
  assert.ok(packet.some((fact) => fact.includes('走廊')));
  assert.ok(packet.some((fact) => /荡漾声|涟漪.*(?:无声|没有声音)/u.test(fact)));
});

test('现实记忆只作为可选素材，显式场面要求也不固定段号或八段槽位', () => {
  const card = { action: '观察房间', result: '看到墙面', writingFacts: ['墙面是白色的。'],
    protagonist: { memoryCue: '记忆底稿：公交站里的车灯；只取其中一个细节' } };
  const optional = buildSingleScenePrompt(card);
  assert.match(optional, /也可以不写回忆/u);
  assert.match(optional, /不固定回忆位置/u);
  assert.doesNotMatch(optional, /倒数第二|80至120|八段|每段.{0,8}180/u);
  const required = buildSingleScenePrompt({ ...card, requiresMemoryContrast: true });
  assert.match(required, /本场面需要与这段已知记忆相照/u);
  assert.doesNotMatch(required, /倒数第二|80至120|八段/u);
});

test('完整写作材料保留温水的可见水波与环境前缀，不播报报告里的异常', () => {
  const facts = [
    '墙壁与地面铺着白色瓷砖。水体为蓝绿色。',
    '整个这里内均流淌着微波起伏的温水。',
    '液体表面均荡漾着轻微而永不停歇的涟漪，但却无法找到它们出现的原因。水体的温度恒定在不冷不热的程度，即使在光线无法触及的黑暗角落也是如此。',
    '水波不再发出应有的荡漾声。许多流浪者报告称这里的水声突然变大。此后他们失去了方向。',
    '房间通过走廊相连。柱子从水下伸出。部分区域完全黑暗。缺少装备探索深水容易溺亡。',
  ];
  const card = { action: '观察周围', developmentFacts: facts, levelFacts: { allowedFacts: facts, validationFacts: facts } };
  const packet = compileSceneWritingFacts(card);
  assert.ok(packet.some((fact) => /微波|涟漪|轻微起伏/u.test(fact)), packet.join('；'));
  assert.ok(packet.some((fact) => /水波.*不再发出|涟漪.*(?:无声|没有声音)/u.test(fact)), packet.join('；'));
  assert.ok(!packet.some((fact) => /水声突然变大|此后他们/u.test(fact)));
  assert.ok(packet.length <= 8 && packet.join('').length <= 1300);
  assert.match(buildSingleScenePrompt(card), /温度恒定在不冷不热/u);
});

test('完整初稿只建议自然分段，留出三次实际修订，不固定八段或每段字数', () => {
  const prompt = buildSingleScenePrompt({ developmentFacts: ['岛屿由沙砾组成。'], action: '走到岛边', result: '已来到岛边' });
  assert.match(prompt, /长短自然分段，段间空行/u);
  assert.doesNotMatch(prompt, /建议6至9段|各段提供不同的新信息/u);
  assert.match(prompt, /1000至1400汉字/u);
  assert.match(buildSceneWritingSystem(SCENE_PROSE_SYSTEM), /范围外的操作（包括尝试）留给玩家/u);
  assert.doesNotMatch(prompt, /尝试也是动作|操作范围/u);
  assert.match(prompt, /已明白的结论只写一次/u);
  assert.doesNotMatch(prompt, /八段|中间五段|180汉字|8至10句|各180至230字|第2、3、4段/u);
  assert.doesNotMatch(prompt, /"paragraphs"|"situation"|返回提纲/u);
  assert.ok(prompt.length < 1100);
});

test('写作包优先完整现场事实，充足时不将三个历史演示硬塞进正文', () => {
  const cases = ['某流浪者曾攀登楼梯，最终从墙上坠落。', '两名流浪者报告称，他们移动了桌子。'];
  const current = ['房间通过走廊彼此相连。', '墙壁为砖墙且完全崭新。', '家具为简单的白色几何体。', '物体似乎有透光性，阴影不明显。'];
  const card = { action: '观察房间', developmentFacts: [...cases, ...current], levelFacts: { allowedFacts: [] } };
  const before = JSON.stringify(card);
  const packet = compileSceneWritingFacts(card);
  assert.ok(packet.length >= 4);
  assert.ok(!packet.some((text) => /流浪者/u.test(text)));
  assert.equal(JSON.stringify(card), before);
  const condition = '一旦移开视线或另一人观察时没有形成同样错觉，这种特性将立即消失。';
  assert.ok(compileSceneWritingFacts({ developmentFacts: [condition] }).includes(condition));
});

test('裸求生提醒和未使用设备的媒介规则不挤掉恒定黎明与完整声音限定', () => {
  const dawn = '尽管没有统一外观，场景总处于黎明时分，光照昏暗。';
  const sound = '除人员自行发出的声音外，这里并不存在任何可被人耳感知到的噪音。';
  const facts = ['尽管未发现实体，若您身处这里，请做好求生准备。',
    '对于观测设备的录像而言，其内容为携带者的场景。', dawn, sound,
    '这里由半径两公里的透明屏障隔绝。', '建筑中有电源。'];
  const packet = compileSceneWritingFacts({ developmentFacts: facts, levelFacts: { allowedFacts: facts }, action: '观察周围' });
  assert.ok(packet.includes(dawn)); assert.ok(packet.includes(sound));
  assert.ok(!packet.some((fact) => /求生准备|录像而言|据报告。/.test(fact)));
  assert.equal(packet[0], dawn);
});

test('完整初稿也过滤未到达的时段，并显式区分环境与规则材料', () => {
  const card = { action: '观察房间', developmentFacts: ['白天，墙面呈红色。', '房间的墙壁为崭新的砖墙。', '一旦移开视线，错觉消失。'] };
  const prompt = buildSingleScenePrompt(card);
  assert.doesNotMatch(prompt, /墙面呈红色/u);
  assert.match(prompt, /\[环境描述\] 房间的墙壁为崭新的砖墙/u);
  assert.match(prompt, /\[规则知识，条件未结算不发生\] 一旦移开视线/u);
  assert.match(prompt, /某物的材质不能挪给另一物/u);
});

test('即使分块未选海面规则，两块仍保留完整物理边界，不改写试验失败为无条件定律', () => {
  const rule = '海面始终保持平静，无论跳入或抛入物体都无法激起任何波浪。';
  const card = { developmentFacts: ['岛屿由沙砾组成。', '岛上有植物。'], levelFacts: { allowedFacts: [rule] } };
  assert.match(buildSceneBlockPrompt(card, 1).prompt, /两块均须遵守.+始终保持平静/u);
  assert.match(buildSceneBlockPrompt(card, 2).prompt, /两块均须遵守.+始终保持平静/u);
  assert.deepEqual(card.levelFacts.allowedFacts, [rule]);
  const attempts = '任何试图破坏植物和岛屿本身的行为均告失败。';
  const packet = compileSceneWritingFacts({ developmentFacts: [rule, attempts] });
  assert.ok(packet.includes(rule));
  assert.ok(packet.includes(attempts));
});

test('没有电器库存时不把设备知识当成必须展开的手持物件', () => {
  const card = { developmentFacts: ['流浪者携带的用电设备将关机并无法启动。', '机械结构设备不受到影响，可以正常工作。', '岛屿由沙砾组成。'], narrativeActionAuthority: { inventoryItems: ['杏仁水'] } };
  const { firstFacts, secondFacts } = splitSceneBlockFacts(card);
  assert.deepEqual([...firstFacts, ...secondFacts], ['岛屿由沙砾组成。']);
});

const sceneCard = {
  action: '观察白色水池与相连走道',
  result: '看见水池和相连走道',
  previousContext: '我刚到这片白瓷空间。',
  narrativeActionAuthority: { actionKind: 'observe', canRelocate: false },
  protagonist: { memoryCue: '记忆底稿：公司茶水间里，饮水机迟钝地加热，玻璃杯壁慢慢凝起水汽。红灯迟迟不肯变绿，我只盼接满水就回到工位；只用这些细节成段' },
  developmentFacts: [
    '墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。',
    '缺少装备进入深水，容易迷路或溺亡。',
    '在某些区域，会有柱子从水下伸出。',
    '无数广阔房间与走廊彼此相连。',
    '光线角度不一，部分区域完全黑暗。',
    '水面涟漪几乎无声。',
  ],
};

test('六条来源事实分配到两个不重叠的三段块，空间先于风险', () => {
  const { firstFacts, secondFacts } = splitSceneBlockFacts(sceneCard);
  assert.equal(firstFacts.length, 3);
  assert.equal(secondFacts.length, 3);
  assert.equal(new Set([...firstFacts, ...secondFacts]).size, 6);
  assert.ok(firstFacts.every((fact) => !/风险|迷路|溺亡/u.test(fact)));
  assert.ok(secondFacts.some((fact) => /深水/u.test(fact)));
  assert.deepEqual([...firstFacts, ...secondFacts].sort(), [...sceneCard.developmentFacts].sort());
});

test('两块提示简短、事实分离，第二块承接现场且给定记忆是可选而非固定第五段', () => {
  const first = buildSceneBlockPrompt(sceneCard, 1);
  const second = buildSceneBlockPrompt(sceneCard, 2, '水面几乎不响。\n\n白瓷砖向远处铺开。\n\n柱影停在蓝绿水色里。');
  assert.match(first.prompt, /本块第1段立即兑现已选动作/);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, sceneCard);
  assert.match(system, /本次动作范围：感知眼前环境。/u);
  assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  for (const task of [first, second]) {
    assert.doesNotMatch(task.prompt, /身体与位置沿用|不自行移动、触碰、操作物件|我未移动、没触碰/u);
    assert.equal((task.prompt.match(/行动：观察白色水池与相连走道/gu) || []).length, 1);
    assert.equal((task.prompt.match(/结果：看见水池和相连走道/gu) || []).length, 1);
  }
  assert.match(first.prompt, /20至40汉字/);
  assert.match(first.prompt, /第2、3段各200至260汉字/);
  assert.match(first.prompt, /不强造危险或强制打断期待/);
  assert.match(second.prompt, /前半场面末尾：柱影停在蓝绿水色里/);
  assert.match(second.prompt, /也可不写回忆/);
  assert.doesNotMatch(second.prompt, /全文第5段|80至120字|以“我想起”开头/u);
  assert.match(second.prompt, /全文第6段）停在眼前画面或声音/);
  assert.match(second.prompt, /第1、3段各200至260汉字/);
  assert.match(second.prompt, /前半文字只供衔接，不是事实来源/);
  assert.match(second.prompt, /前半已用事实，勿再铺写/);
  assert.ok(!second.facts.includes('无数广阔房间与走廊彼此相连。'));
  assert.doesNotMatch(first.prompt, /缺少装备进入深水/);
  assert.ok(first.prompt.length < 1100);
  assert.ok(second.prompt.length < 1100);
  assert.deepEqual(first.facts, splitSceneBlockFacts(sceneCard).firstFacts);
  assert.deepEqual(second.facts, splitSceneBlockFacts(sceneCard).secondFacts);
});

test('八条来源均保留，并约束安全静景和人物判断而非强制世界变化', () => {
  const card = { ...sceneCard, developmentFacts: [...sceneCard.developmentFacts,
    '一些阶梯径直通向水底。', '所有瓷砖光洁如新，没有裂纹。'] };
  const { firstFacts, secondFacts } = splitSceneBlockFacts(card);
  assert.equal(new Set([...firstFacts, ...secondFacts]).size, 8);
  const first = buildSceneBlockPrompt(card, 1);
  const second = buildSceneBlockPrompt(card, 2, '柱子在水面上忽然移动。');
  assert.match(first.prompt, /静态建筑保持静态/);
  assert.match(first.prompt, /变化的是我的理解，不是建筑/);
  assert.match(first.prompt, /安全场面/);
  assert.doesNotMatch(first.prompt, /改变最初印象|处境前进/);
  assert.match(second.prompt, /与下列来源或结算不符的变化不沿用/);
  assert.match(second.prompt, /不暗示有东西回应/);
  assert.match(second.prompt, /不编新经历.*不固定段号，不重复回忆/u);
  assert.ok(first.prompt.length < 1100);
  assert.ok(second.prompt.length < 1100);
});

test('超出三段时完整并入第三段，少于三段时保留不补写', () => {
  const original = ['第一段。', '第二段。', '第三段。', '第四段。', '第五段。'];
  const normalized = normalizeSceneBlockParagraphs({ paragraphs: original });
  assert.deepEqual(normalized, ['第一段。', '第二段。', '第三段。第四段。第五段。']);
  assert.equal(normalized.join(''), original.join(''));
  assert.deepEqual(normalizeSceneBlockParagraphs({ paragraphs: original.slice(0, 2) }), original.slice(0, 2));
  assert.deepEqual(normalizeSceneBlockParagraphs({ unexpected: 'text' }), []);
});

test('缺少层级事实或记忆时不填造事实与过去', () => {
  const empty = { action: '观察门口', result: '门口仍在眼前', developmentFacts: [] };
  const first = buildSceneBlockPrompt(empty, 1);
  const second = buildSceneBlockPrompt(empty, 2, ['我看向门口。', '墙面仍在。', '门缝暗着。']);
  assert.deepEqual(first.facts, []);
  assert.deepEqual(second.facts, []);
  assert.match(second.prompt, /沿用已有经历/);
  assert.match(second.prompt, /无新增层级事实/);
  assert.throws(() => buildSceneBlockPrompt(empty, 3), RangeError);
});
