import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSingleSceneMaterials, buildSingleScenePrompt, SCENE_PROSE_SYSTEM } from './scene-blocks.js';
import { buildSceneWritingSystem } from './writing-action-system.js';
import { buildSourceReviewRepairTask } from './scene-generator.js';
import { findNarrativeActionViolations } from './action-authority.js';

const evidence = new URL('../../artifacts/gameplay-validation/atomic-opening-illustrated-v52-20261111/', import.meta.url);
const from = async name => JSON.parse(await readFile(new URL(name, evidence), 'utf8'));

test('真实海面开局：保留场面、外观原文，不把远行、可触碰、报告和未触发后果交给原地观察作者', async () => {
  const { sceneCard: card } = await from('001-scene_card.json');
  const before = JSON.stringify(card);
  const material = buildSingleSceneMaterials(card);
  assert.deepEqual(material.changedWriterFactIndices, [1, 3, 4, 5, 6, 7]);
  assert.deepEqual(material.facts, card.writingFacts);
  for (const fact of card.writingFacts) assert.ok(material.text.includes(fact));
  const prompt = buildSingleScenePrompt(card);
  assert.ok(prompt.includes('海洋中央的砖石路堆砌整齐'));
  assert.ok(prompt.includes('与海水一致的浅蓝色半透明态'));
  assert.ok(prompt.includes('海豚、海星、螃蟹甚至是巨鲸'));
  assert.doesNotMatch(prompt, /捧起|可被碰触|走出足够远的距离|暴雨|一切交互行为|得出可归纳/u);
  assert.ok(prompt.length < (await from('002-model_request.json')).task.user.length - 120);
  assert.equal(JSON.stringify(card), before);
  const draft = await from('005-draft_inspection.json');
  const task = buildSourceReviewRepairTask(card, { narrative: draft.narrative }, { qualityResult: draft.quality, passed: false });
  const writingMaterials = task.user.split('需同时修复的完整问题清单')[0];
  assert.doesNotMatch(writingMaterials, /可被碰触|走出足够远的距离|暴雨将要来到/u);
});

test('已选行走或触碰不套原地限制；真实修订稿的蹲在路边仍是未选姿态', async () => {
  const { sceneCard: card } = await from('001-scene_card.json');
  for (const authority of [{ ...card.narrativeActionAuthority, actionKind: 'traverse', canRelocate: true },
    { ...card.narrativeActionAuthority, capabilityIds: ['touch-object'] }]) {
    const materials = buildSingleSceneMaterials({ ...card, narrativeActionAuthority: authority });
    assert.equal(materials.writerText, materials.text);
  }
  const { narrative } = await from('010-repair_inspection.json');
  const found = findNarrativeActionViolations(narrative, card.narrativeActionAuthority);
  assert.ok(found.some(({ code, details }) => code === 'unchosen_posture_action' && details.includes('我蹲在路边')));
});

test('真实 v54 观察首稿只读回放：范围不等于落脚，篇幅来自有据的观察，不添物件或触碰', async (t) => {
  const run = new URL('../../artifacts/gameplay-validation/stable-illustrated-v54-20261112/', import.meta.url);
  const cardFile = new URL('001-scene_card.json', run);
  const requestFile = new URL('002-model_request.json', run);
  const draftFile = new URL('004-model_response.json', run);
  const [cardBytes, requestBytes, draftBytes] = await Promise.all([cardFile, requestFile, draftFile].map(file => readFile(file, 'utf8')));
  const { sceneCard: card } = JSON.parse(cardBytes);
  const { task: old } = JSON.parse(requestBytes);
  const { response: draft, termination } = JSON.parse(draftBytes);
  assert.equal(termination.returnedHan, 622);
  assert.equal(termination.tokenLimitReached, false);
  assert.equal(termination.completionEvidence.complete, true);
  assert.equal(card.sourceScope.selectionReason, 'session-choice');
  assert.match(old.user, /当前位置：海面。/u);
  assert.match(draft, /站在一条窄窄的砖石路上[\s\S]*站在海里[\s\S]*指尖下意识抠了下[^。]+贝壳/u);

  const cardBefore = JSON.stringify(card);
  const writer = buildSingleScenePrompt(card);
  const system = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.match(writer, /场景范围：海面。/u);
  assert.match(writer, /范围不是落脚点/u);
  assert.match(writer, /只观察，不补触碰或位移/u);
  assert.match(writer, /不编物件、触感或天气/u);
  assert.match(writer, /目标1000至1400汉字（不计标点）/u);
  assert.match(writer, /有据的观察和反应写足，少拖长句/u);
  assert.doesNotMatch(writer, /当前位置：海面。|贝壳|[第一二三四五六七八九\d]{2}段必须/u);
  assert.match(system, /普通冷热感可写/u);
  assert.match(system, /既有可见物件可补至多三处中性静态外观/u);
  assert.ok(writer.includes('切入端存在着一条窄窄的砖石路'));
  assert.ok(writer.includes('与海水一致的浅蓝色半透明态'));
  assert.ok(writer.length + system.length <= old.user.length + old.system.length);
  assert.equal(JSON.stringify(card), cardBefore);
  assert.deepEqual(await Promise.all([cardFile, requestFile, draftFile].map(file => readFile(file, 'utf8'))),
    [cardBytes, requestBytes, draftBytes]);
  t.diagnostic(JSON.stringify({ priorHan: termination.returnedHan, priorPrompt: old.user.length + old.system.length,
    currentPrompt: writer.length + system.length, modelHttp: 0, literaryAcceptance: false }));
});
