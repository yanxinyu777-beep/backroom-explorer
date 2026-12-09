import test from 'node:test';
import { planSentenceRepairs } from './sentence-editor.js';

test('检查投影删除比较后仍携带原句，局部修订能精确定位而不重写整段', () => {
  const narrative = '远处有一棵枯树，枝桠像一只手，灰色树叶落在地上。';
  const card = { levelFacts: { allowedFacts: ['这里是水泥地面。'] } };
  const details = findPresenceEvidenceIssues(narrative, card);
  assert.ok(details.some(({ evidence }) => evidence === narrative));
  const plan = planSentenceRepairs(narrative, [{ code: 'unsupported_scene_assertion', severity: 'high', message: '无依据的树木', details: details.map(({ evidence }) => evidence) }]);
  assert.equal(plan.targets[0].original, narrative);
  assert.equal(findPresenceEvidenceIssues('岛上有一棵棕榈树。', { levelFacts: { allowedFacts: ['岛上有一颗棕榈科棕榈属植物。'] } }).length, 0);
});
import assert from 'node:assert/strict';
import { sourcePresenceEvidence, findPresenceEvidenceIssues, findInventoryEvidenceIssues, findSourcePresenceContradictions } from './presence-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

test('来源保证存在的物件不能在失败搜索里被写成不存在，库存与条件不混入保证', () => {
  const card = { levelFacts: { allowedFacts: ['这里的食物资源匮乏，你总能在洗手台边找到沐浴露和洗发水。'] } };
  for (const narrative of ['这里没有洗发水。', '洗发水全都消失了。', '别说洗发水，连个瓶子影子都没有。']) {
    assert.ok(findSourcePresenceContradictions(narrative, card).some((issue) => issue.identity.includes('洗发水')), narrative);
  }
  for (const narrative of ['我没有拿走洗发水。', '我没找到能吃的，洗发水仍在原处。', '我没看见洗发水。', '如果没有洗发水就麻烦了。']) {
    assert.deepEqual(findSourcePresenceContradictions(narrative, card), [], narrative);
  }
  const optional = { levelFacts: { allowedFacts: ['在打开柜子之后，你总能找到洗发水。'] } };
  assert.deepEqual(findSourcePresenceContradictions('这里没有洗发水。', optional), []);
});
import { buildSingleScenePrompt, sceneInvariantFacts } from './scene-blocks.js';
import { findNarrativeActionViolations, buildNarrativeActionAuthority } from './action-authority.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import fs from 'node:fs';
import { createLevelResourceCache } from '../level-resource-cache.js';
import { extractLoreSource } from '../lore-source.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { buildReferentAuthority } from './referent-authority.js';

test('通用计时设备规则不是眼前挂钟的存在证明，真实安装陈述仍可使用', () => {
  const rule = '层级内部的任何时钟以及示时设备总处于上午四点至五点间。';
  assert.deepEqual(sourcePresenceEvidence([rule]), []);
  const card = { levelFacts: { allowedFacts: [rule, '眼前有一片建筑。'] } };
  assert.ok(findPresenceEvidenceIssues('墙上挂钟的指针停在四点。', card).some(({ identity }) => identity.includes('时钟')));
  assert.equal(findPresenceEvidenceIssues('墙上挂着一只时钟。', { levelFacts: { allowedFacts: ['墙上挂着一只时钟。', rule] } }).length, 0);
});

test('现场存在检查不把猜想、比喻、记忆和否定写成新增物件', () => {
  const card = { levelFacts: { allowedFacts: ['眼前是一片建筑。'] } };
  for (const text of ['我想起公交站的电子站牌。', '要是有挂钟就好了。', '眼前没有站牌。', '建筑像一个巨大的花坛。']) {
    assert.deepEqual(findPresenceEvidenceIssues(text, card), []);
  }
  const issues = findPresenceEvidenceIssues('街边立着电子站牌，锈铁栅栏围着花坛。', card);
  for (const name of ['站牌', '围栏', '花坛']) assert.ok(issues.some(({ identity }) => identity.includes(name)));
});

test('既有表面不能替缝内新增的物件背书，真实附着物、否定、比喻与往事不误拦', () => {
  const card = { levelFacts: { allowedFacts: ['走道的石砖铺得整齐。'] } };
  for (const [text, literal] of [['缝隙里嵌着细碎的贝壳渣。', '贝壳渣'],
    ['砖缝内还夹着几片玻璃碎片。', '玻璃碎片'], ['凹槽中留着一小堆木屑。', '木屑']]) {
    assert.ok(findPresenceEvidenceIssues(text, card).some(issue => issue.fragment === literal && issue.evidence === text), text);
    const sourced = { levelFacts: { allowedFacts: ['走道的石砖铺得整齐。', text] } };
    assert.deepEqual(findPresenceEvidenceIssues(text, sourced), []);
  }
  for (const text of ['砖缝里没有嵌着贝壳渣。', '如果砖缝里卡着玻璃碎片，我会避开。',
    '我想起现实里修鞋的那家店，砖缝里夹着几片玻璃碎片。', '砖缝里那些反光像玻璃碎片。']) {
    assert.deepEqual(findPresenceEvidenceIssues(text, card), [], text);
  }
});

test('真实库存独立于本轮使用物品，不能把没有使用写成没有携带', () => {
  const card = { levelFacts: { allowedFacts: ['建筑里没有补给。'] }, narrativeActionAuthority: {
    inventoryItems: ['手电筒', '杏仁水', '绷带'], activeItems: [] } };
  assert.ok(findInventoryEvidenceIssues('我口袋里没带任何有用的东西，没有水和工具。', card).length);
  assert.equal(findInventoryEvidenceIssues('我还没有取用背包里的水。', card).length, 0);
  const prompt = buildSingleScenePrompt(card);
  assert.match(prompt, /涉及物品：未明确/u);
  assert.doesNotMatch(prompt, /手电筒、杏仁水、绷带|没有携带/u);
  assert.deepEqual(card.narrativeActionAuthority.inventoryItems, ['手电筒', '杏仁水', '绷带']);
  assert.doesNotMatch(prompt, /只用本轮已用物品：无/u);
});

test('完整声音规则拒绝生成电流嗡鸣，且作为跨段约束传给写作模型', () => {
  const sound = '除人员自行发出的声音外，这里并不存在任何可被人耳感知到的噪音。';
  const card = { levelFacts: { allowedFacts: [sound, '建筑物中随处可见电源。'] } };
  assert.ok(findUnsupportedSceneAssertions('电流的嗡鸣持续不断。', card).some(({ identity }) => identity.includes('背景噪音')));
  assert.equal(findUnsupportedSceneAssertions('这里没有电流的嗡鸣。', card).length, 0);
  assert.ok(sceneInvariantFacts(card).includes(sound));
});

test('完整校核资料不因六条写作材料遗漏声音硬规则', () => {
  const sound = '除人员自行发出的声音外，这里并不存在任何可被人耳感知到的噪音。';
  const card = { levelFacts: { allowedFacts: ['建筑物中随处可见电源。'] },
    developmentFacts: ['建筑物中随处可见电源。'],
    validationFacts: ['建筑物中随处可见电源。', sound] };
  const result = validateSimplifiedSceneQuality({ narrative: '电流的嗡鸣持续不断。' }, { sceneCard: card });
  assert.ok(result.errors.some(({ code }) => code === 'unsupported_scene_assertion'));
});

test('点击和点开也是设备操作，纯观察不能借轻微动作漏过', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe', capabilityIds: [] });
  for (const text of ['我点开旁边的电子站牌。', '我点击显示屏上的图标。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_device_operation'));
  }
});

function sourcedCard(body, { action = '观察刚刚切入后的周围环境', inventory = [] } = {}) {
  const url = 'https://source.example/level-presence-fixture';
  const loreSource = extractLoreSource(`<div id="page-content"><h1>描述</h1>${body}</div>`, { url });
  return buildSceneCardFromContext({ level: { slug: 'level-presence-fixture', loreSource },
    actionText: action, context: { inventory } });
}

test('typed实例依据不接受动作原文、旧正文和目录名称给新物件授予存在', () => {
  const card = sourcedCard('<p>房间里铺着潮湿地毯，墙壁上安装着荧光灯。</p>', { action: '观察门' });
  card.previousContext = '门旁边放着指南针、GPS定位器和无线电。';
  card.narrativeActionAuthority.sceneObjects.push('门', '指南针', 'GPS定位器', '无线电');
  assert.equal(buildReferentAuthority(card).typed, true);
  for (const value of ['我看向那扇微敞的门，门缝透出光。', '指南针转得乱。', 'GPS压根儿不动。', '无线电拿起来只剩刺啦声。']) {
    assert.ok(findPresenceEvidenceIssues(value, card).length, value);
  }
  const legacy = { levelFacts: { allowedFacts: ['眼前是一间房间。'] }, previousContext: '门旁边有电话。' };
  assert.equal(buildReferentAuthority(legacy).typed, false);
  assert.equal(findPresenceEvidenceIssues('电话放在门旁边。', legacy).length, 0);
  assert.equal(findPresenceEvidenceIssues('扫描器的玻璃窗正对售货机双开门。', { levelFacts: { allowedFacts: ['门厅内有扫描器和售货机。'] } }).length, 0);
});

test('类属能力知识可以叙述但不能充当现场实例；即使错误标为observation仍过滤', () => {
  const card = sourcedCard('<p>房间的墙壁是黄色的。</p><p>指南针和GPS定位器等设备无法在本层中正常运行，无线电通信则会变得失真且不可靠。</p>');
  assert.equal(sourcePresenceEvidence(['指南针和GPS定位器等设备无法在本层中正常运行，无线电通信则会变得失真且不可靠。']).length, 0);
  assert.ok(findPresenceEvidenceIssues('指南针的指针转得乱，GPS定位器卡在零点，无线电发出刺啦声。', card).length >= 3);
  for (const value of ['指南针和GPS在本层无法正常运行。', '无线电通信在本层并不可靠。', '手册说指南针和GPS不能在这里正常运行。']) {
    assert.deepEqual(findPresenceEvidenceIssues(value, card), [], value);
  }
});

test('typed存在与人物持有分开；安装的电话不能自动变成口袋里的电话', () => {
  const card = sourcedCard('<h2>前厅</h2><p>前厅是进入层级后最先到达的地方，墙上挂着一只时钟和电话。</p>');
  assert.deepEqual(findPresenceEvidenceIssues('墙上的时钟停在四点，电话挂在旁边。', card), []);
  assert.ok(findPresenceEvidenceIssues('我从衣袋掏出电话。', card).some(({ identity }) => identity.includes('库存')));
  assert.ok(findPresenceEvidenceIssues('我手里握着电话。', card).some(({ identity }) => identity.includes('库存')));
  const carried = sourcedCard('<h2>前厅</h2><p>前厅是进入层级后最先到达的地方。</p>', { inventory: ['电话', '指南针'] });
  assert.deepEqual(findPresenceEvidenceIssues('我从口袋取出电话，手里握着指南针。', carried), []);
});

test('typed来源角色、身份和引用缺失均不能由observationFacts字符串补证', () => {
  const card = sourcedCard('<p>房间里摆着一张椅子。</p>');
  assert.deepEqual(findPresenceEvidenceIssues('椅子放在眼前。', card), []);
  for (const change of [
    (input) => { input.levelFacts.writingUnits[0].role = 'known-rule'; },
    (input) => { input.levelFacts.writingUnits[0].sourceRef.url = 'https://other-canon.example/level'; },
    (input) => { input.levelFacts.writingUnits[0].sourceRef.text = '我虚构的椅子。'; },
    (input) => { input.levelFacts.writingUnits = null; },
  ]) {
    const copy = structuredClone(card); change(copy);
    assert.ok(findPresenceEvidenceIssues('椅子放在眼前。', copy).length);
  }
});

test('不存在、愿望、条件、记忆和比喻不拒绝；返回当前的实际看见及安装仍拒绝', () => {
  const card = sourcedCard('<p>房间里铺着黄色地毯。</p>');
  for (const value of ['眼前没有门，也没有指南针。', '我并没掏出GPS。', '我未曾拿起无线电。', '要是有指南针就好了。',
    '如果墙上装有电话，我就能求援。', '我本想拿出指南针。', '我想拿出GPS。', '我设想墙上安装着电话。',
    '我想起那年撑伞走过家门。', '墙面像一扇巨大的门。', '无线电通信不可靠。', '门并不存在。',
    '那点想摸门的私心缩成硬疙瘩。']) {
    assert.deepEqual(findPresenceEvidenceIssues(value, card), [], value);
  }
  for (const value of ['眼前没有门，但右侧立着另一扇门。', '我想起家里的电话。\n\n眼前的门框里透出亮光。',
    '我看见近旁装有一台GPS定位器。', '墙上安装着一台电话。', '要是有指南针就好了，我掏出GPS看了看。']) {
    assert.ok(findPresenceEvidenceIssues(value, card).length, value);
  }
  const entrance = sourcedCard('<p>门厅是进入层级后最先到达的地方，地上铺着地毯。</p>');
  assert.deepEqual(findPresenceEvidenceIssues('我仍停在门厅。', entrance), []);
  assert.ok(findPresenceEvidenceIssues('门厅内微敞的门透出光。', entrance).length);
});

test('真实Level 0四类虚构实例均命中；两层真实观察材料仍可使用', async () => {
  const levels = await createLevelResourceCache().list();
  const level0 = levels.find(({ slug }) => slug === 'level-0');
  const card0 = buildSceneCardFromContext({ level: level0, actionText: '观察刚刚切入后的周围环境', context: { inventory: ['手电筒', '杏仁水'] } });
  const sample = JSON.parse(fs.readFileSync(new URL('../../artifacts/gameplay-validation/2026-10-08T14-34-44-831Z-level-0.json', import.meta.url), 'utf8'));
  const issues = findPresenceEvidenceIssues(sample.state.currentScene.narrative, card0);
  for (const name of ['门', '指南针', '定位设备', '无线电']) assert.ok(issues.some(({ identity }) => identity.endsWith(`的${name}`)), name);
  const result = validateSimplifiedSceneQuality({ narrative: sample.state.currentScene.narrative }, { sceneCard: card0 });
  assert.ok(result.errors.some(({ code }) => code === 'unsupported_scene_assertion'));
  const level49 = levels.find(({ slug }) => slug === 'level-c-49');
  const card49 = buildSceneCardFromContext({ level: level49, actionText: '观察刚刚切入后的周围环境', context: { inventory: [] } });
  assert.deepEqual(findPresenceEvidenceIssues('岛上只有一棵棕榈树。', card49), []);
  const level37 = levels.find(({ slug }) => slug === 'level-37');
  const card37 = buildSceneCardFromContext({ level: level37, actionText: '观察刚刚切入后的周围环境', context: { inventory: [] } });
  assert.deepEqual(findPresenceEvidenceIssues('柱子立在水中，白色瓷砖一直铺到墙面。', card37), []);
});
