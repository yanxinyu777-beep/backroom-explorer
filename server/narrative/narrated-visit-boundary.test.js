import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { extractLoreSource } from '../lore-source.js';
import { createInitialSourceScope, projectSourceTurn, buildSourceValidationView } from '../source-turn-scope.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { buildSingleSceneMaterials, compileSceneWritingFacts, sceneInvariantFacts } from './scene-blocks.js';
import { hasCircumstantialTimeCondition } from './knowledge-frame.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask } from './source-semantic-review.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

const observed = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [], inventoryItems: [] };

test('倒装听觉的主体不是玩家，但同句及后续的真实移动仍逐项拒绝', () => {
  for (const text of ['最先钻进耳朵的是持续的蜂鸣。', '传入我耳中的是一阵低沉的声音。']) {
    assert.deepEqual(findNarrativeActionViolations(text, observed), [], text);
  }
  for (const text of ['最先钻进耳朵的是持续的蜂鸣，我走进门。',
    '最先钻进耳朵的是持续的蜂鸣。随后我走了两步。',
    '最先钻进耳朵的是持续的蜂鸣然后我走进门。']) {
    assert.ok(findNarrativeActionViolations(text, observed).some(row => row.code === 'unauthorized_relocation'), text);
  }
});

test('河水贴岸行进不等于玩家移动，但水中或后句的我仍接受动作检查', () => {
  assert.deepEqual(findNarrativeActionViolations('河水贴着岸边的卵石走。', observed), []);
  for (const text of ['河水沿岸前行，我走了两步。', '河水中我走了两步。', '我贴着岸边的卵石走。']) {
    assert.ok(findNarrativeActionViolations(text, observed).some(row => row.code === 'unauthorized_relocation'), text);
  }
});

test('地物的走向是名词，真实走向和沿方向前进仍是动作', () => {
  for (const text of ['一条银亮的河流顺着山丘的走向蜿蜒。', '我看着山丘的走向蜿蜒。',
    '整座螺旋阶梯的走向算不上诡异。', '阶梯的走向算不上怪异，可看久了有些厌烦。',
    '墙体的走向说不上奇怪。', '水渠的走向不算反常。']) {
    assert.deepEqual(findNarrativeActionViolations(text, observed), [], text);
  }
  for (const text of ['我走向蜿蜒的河流。', '我沿着山丘的走向前进。',
    '我迅速的走向门口。', '河流顺着山丘的走向蜿蜒，我走了两步。',
    '整座螺旋阶梯的走向算不上诡异，我走了两步。', '我走向一处怪异的门洞。']) {
    assert.ok(findNarrativeActionViolations(text, observed).some(row => row.code === 'unauthorized_relocation'), text);
  }
});

test('耳边响起的蜂鸣拥有同句的声音动作，但显式玩家动作与嵌入亲历不豁免', () => {
  const sound = '耳畔先响起一阵低沉的嗡鸣，正是这些电缆发出的声响，轻得像夏夜的虫鸣，又裹着金属的质感，持续又绵长，稳稳钻进耳朵。';
  assert.deepEqual(findNarrativeActionViolations(sound, observed), []);
  for (const text of [sound + '我往前走了两步。',
    '耳边响起我走进门的声音。', '耳边传来蜂鸣，我走进门。']) {
    assert.ok(findNarrativeActionViolations(text, observed).some(row => row.code === 'unauthorized_relocation'), text);
  }
});

test('远处工厂排烟不授权眼前城镇炊烟；原句仍可用于有来源的当前烟雾', () => {
  const card = { levelFacts: { allowedFacts: ['远处工厂有排烟管。', '平原附近分布着城镇。'],
    observationFacts: ['平原附近分布着城镇。'] } };
  assert.ok(findUnsupportedSceneAssertions('远处城镇飘起几缕炊烟。', card)
    .some(row => row.identity === '未经确认的烟雾'));
  const sourced = { levelFacts: { allowedFacts: ['村庄上空飘着炊烟。'], observationFacts: ['村庄上空飘着炊烟。'] } };
  assert.ok(!findUnsupportedSceneAssertions('村庄上空飘着炊烟。', sourced)
    .some(row => row.identity === '未经确认的烟雾'));
});

test('源游记的耗时条件治理整段结果，不能拆掉前提供应给初到现场', () => {
  const paragraphs = ['在层级中度过几个小时后，你开始理解层级的规律。道路全都变直了。',
    '至此，在烈日下行走了几天之后，风景开始变化。眼前只剩下沙漠。',
    '在你于工厂中走了足够长的时间后，你突然感到疼痛。骨头崩碎，意识消失。'];
  for (const paragraph of paragraphs) {
    assert.equal(hasCircumstantialTimeCondition(paragraph), true);
    const level = { slug: 'level-fixture', loreSource: extractLoreSource(
      `<div id="page-content"><p>这里有平原与河流。</p><p>${paragraph}</p></div>`,
      { url: 'https://source.example/level-fixture' }) };
    const projection = projectSourceTurn(level);
    assert.doesNotMatch(projection.observations.map(row => row.text).join(''), /道路全都变直|只剩下沙漠|骨头崩碎/u);
    assert.ok(projection.knowledge.some(row => row.role === 'conditional-knowledge' && row.text === paragraph));
    const card = { isFirstEntry: true, action: '观察周围', levelFacts: {
      writingUnits: projection.writingUnits, validationFacts: projection.writingUnits.map(row => row.text) } };
    assert.doesNotMatch(compileSceneWritingFacts(card).join(''), /道路全都变直|只剩下沙漠|骨头崩碎/u);
  }
  for (const text of ['这里的墙壁没有变化。', '正午的日光始终不变。', '在平原中，河流穿过草地。']) {
    assert.equal(hasCircumstantialTimeCondition(text), false, text);
  }
});

test('真实603重编材料不把可能入口、游记疲惫、未到室内和日后沙漠当作当前重点', async () => {
  const input = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/review-wire-illustrated-v46-20261110/input.json', import.meta.url), 'utf8'));
  const level = input.level; const before = JSON.stringify(level);
  const scope = createInitialSourceScope(level); const projection = projectSourceTurn(level, scope);
  assert.equal(scope.location, '平原');
  const view = buildSourceValidationView(projection);
  assert.ok(view.epistemic.some(row => row.role === 'narrated-experience' && /在此之前/u.test(row.text)));
  assert.equal(view.sourceEntries.length, level.loreSource.entries.length);
  assert.ok(view.sourceEntries.some(row => /骨头崩碎/u.test(row.text)));
  const card = buildSceneCardFromContext({ level, actionText: '观察刚刚切入后的周围环境',
    context: { isFirstEntry: true, sourceScope: scope, inventory: [] } });
  card.writingFacts = compileSceneWritingFacts(card);
  const packet = buildSingleSceneMaterials(card);
  assert.doesNotMatch(packet.text, /你也许进入了|行走了几天之后|你的双腿无力|你的腹中空虚|室内陈设|骨头崩碎|原作者|译者/u);
  assert.doesNotMatch(card.newFact, /也许进入了/u);
  assert.ok(card.writingFacts.length >= 4, 'retain multiple independent actual source facts');
  assert.match(card.writingFacts.join(''), /电缆|电线/u);
  assert.match(card.writingFacts.join(''), /蜂鸣/u);
  assert.match(card.writingFacts.join(''), /高架电缆线路/u, 'keep the source geometry with its existing scenery, not only the noun cable');
  assert.match(card.levelFacts.validationSourceRecords.map(row => row.text).join(''), /骨头崩碎|室内陈设/u);
  assert.doesNotMatch(sceneInvariantFacts(card).join(''), /室内陈设|双腿无力/u);
  const plan = createSourceSemanticReviewPlan(card, '我看着平原上的电缆。');
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.equal(JSON.stringify(level), before);
});

test('允许实时往事的权限明确传给审稿，不等于允许新造当前物品或后室经历', () => {
  const text = '这里有平原。';
  const card = { protagonist: { memoryPolicy: 'realtime-ordinary-life-v1', backgroundFacts: ['切入前是普通城市上班者。'], personalMemories: [] },
    levelFacts: { writingUnits: [{ text, originalText: text, role: 'observation', sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length } }],
      validationSourceRecords: [{ entryIndex: 0, text }] } };
  const narrative = '现实里，我每天坐地铁上班，最盼着周五不用加班。\n\n眼前只有平原。';
  const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true);
  const task = buildSourceSemanticReviewTask(plan);
  assert.ok(task.system.length < 500);
  assert.match(task.user, /允许按身世实时新编现实日常，不要求来源或已有记录/u);
  assert.match(task.user, /不增当前物品伤势或后室经历/u);
  assert.ok(task.user.includes(narrative.split('\n')[0]));
  assert.deepEqual(card.protagonist.personalMemories, [], 'review planning cannot commit a memory');
});
