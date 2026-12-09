import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLevelResourceCache } from '../level-resource-cache.js';
import { extractLoreSource } from '../lore-source.js';
import { buildSceneWritingSystem } from '../narrative/writing-action-system.js';

test('找/寻找/搜查同为搜索；食物匮乏来源不被目标词授权出新食物', () => {
  const source = { slug: 'generic-food-scarcity', summary: ['这里是一间房间，洗手台和浴缸边摆放沐浴露与洗发水。食物资源匮乏。'], blocks: [] };
  for (const actionText of ['找食物', '寻找食物', '搜查食物', '找点吃的', '搜寻口粮']) {
    const card = buildSceneCardFromContext({ level: source, actionText, context: { inventory: [] } });
    assert.equal(card.actionResolution.actionKind, 'search', actionText); assert.equal(card.narrativeActionAuthority.canRelocate, true);
    assert.match(card.result, /未取得可食用补给/u); assert.ok(card.levelFacts.documentedObjects.includes('洗手台')); assert.ok(card.levelFacts.documentedObjects.includes('浴缸'));
    assert.match(card.result, /沐浴露和洗发水仍在原处/u);
    assert.ok(!card.levelFacts.documentedObjects.includes('食物')); assert.deepEqual(card.actionResolution.inventoryChanges, []);
  }
  const noBath = buildSceneCardFromContext({ level: { slug: 'generic-empty-stock', summary: ['这里的食物资源匮乏。'], blocks: [] }, actionText: '找食物', context: { inventory: [] } });
  assert.doesNotMatch(noBath.result, /洗浴|沐浴|洗发/u);
});
import {
  buildSceneCardFromContext,
  buildLLMPromptFromSceneCard,
  buildImagePromptsFromSceneCard,
} from './scene-card-adapter.js';

const level = {
  slug: 'level-0',
  label: 'Level 0',
  summary: ['黄色墙纸和潮湿地毯', '房间结构不断重复'],
  blocks: [],
};

test('真实来源幻觉楼梯及设备泛类不能绕正文过滤进入选项', async () => {
  const cached = (await createLevelResourceCache().list()).find((entry) => entry.slug === 'level-0');
  assert.ok(cached?.loreSource);
  const card = buildSceneCardFromContext({ level: cached, actionText: '观察刚刚切入后的周围环境', context: { isContinuation: false } });
  assert.doesNotMatch(card.choiceSeeds.map(({ label }) => label).join(''), /楼梯|机器|GPS|指南针/u);
  assert.ok(!card.levelFacts.documentedPaths.includes('楼梯'));
  assert.ok(!card.levelFacts.documentedObjects.includes('机器'));
  assert.match(card.levelFacts.allowedFacts.join(''), /荧光灯|地毯/u);
});

test('未到达区域不提供可操作道具；程序选定局部可在同源校验中追溯', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><h2>前厅</h2><p>前厅是进入层级后最先到达的地方，内有售货机。</p><h2>机房</h2><p>机房中设有一台控制台，地面由金属板铺成。</p></div>', { url: 'https://source.example/level-fixture' });
  const card = buildSceneCardFromContext({ level: { slug: 'level-fixture', loreSource }, actionText: '观察机房', context: {} });
  assert.equal(card.sourceScope.region, '前厅');
  assert.doesNotMatch(card.levelFacts.documentedObjects.join(''), /控制台|金属板/u);
  assert.ok(card.sourceScope.sourceRefs[0].text.includes('最先到达'));
  assert.doesNotMatch(card.choiceSeeds.map(({ label }) => label).join(''), /机房|控制台/u);
});

test('现场绳子与绳索共享身份，但观察不授权取得它', () => {
  const card = buildSceneCardFromContext({
    level: { slug: 'test-rope', summary: ['木柱之间连着一根绳子。'], blocks: [] },
    actionText: '观察木柱', context: { inventory: [] },
  });
  assert.ok(!card.forbiddenTerms.includes('绳索'));
  assert.deepEqual(card.narrativeActionAuthority.activeItems, []);
  assert.ok(!card.narrativeActionAuthority.capabilityIds.includes('pickup-item'));
  const empty = buildSceneCardFromContext({ level: { slug: 'test-empty', summary: ['房间空荡荡，没有绳子。'], blocks: [] }, actionText: '观察房间', context: { inventory: [] } });
  assert.ok(empty.forbiddenTerms.includes('绳索'));
});

test('通用物件分类不会把设备当路径、退守地点或已获操作授权', () => {
  for (const equipment of ['手持扫描器', '蒸汽阀门', '离心分离器']) {
    const source = { slug: 'level-test-equipment', summary: [`房间内摆放一台${equipment}，旁边是一面墙壁。`], blocks: [] };
    const card = buildSceneCardFromContext({
      level: source, actionText: '观察墙壁', context: { inventory: [] },
      turnContract: { primaryAnchor: equipment },
    });
    assert.ok(card.levelFacts.documentedObjects.includes(equipment));
    assert.ok(card.choiceSeeds.some((choice) => choice.label.includes(equipment)));
    assert.ok(card.choiceSeeds.every((choice) => !/穿过|推进|退至|退到|守住|绕到|贴着/u.test(choice.label)));
    assert.equal(card.choiceSeeds.some((choice) => choice.type === 'retreat'), false);
    assert.ok(card.choiceSeeds.every((choice) => !/启动|按下|扫描条形码/u.test(choice.label)));
  }
});

test('路径必须有来源证据，当前锚点不能从任意可见物体推测', () => {
  const source = { slug: 'level-test-route', summary: ['房间内有一台收银机，走廊连接另一处大厅。'], blocks: [] };
  const card = buildSceneCardFromContext({ level: source, actionText: '观察收银机', context: { inventory: [] }, turnContract: {} });
  assert.ok(card.choiceSeeds.some((choice) => /沿走廊|穿过走廊|贴着走廊/u.test(choice.label)));
  assert.equal(card.choiceSeeds.some((choice) => choice.type === 'retreat'), false);
});

test('准备选项回传后只取出现有库存，不穿戴、消耗或凭空拿到物品', () => {
  const card = buildSceneCardFromContext({ level, actionText: '检查墙纸', context: { inventory: ['杏仁水'] }, turnContract: {} });
  const choice = card.choiceSeeds.find((entry) => entry.type === 'prepare');
  assert.ok(choice);
  const next = buildSceneCardFromContext({ level, actionText: choice.label, context: { inventory: ['杏仁水'] }, turnContract: {} });
  assert.equal(next.actionResolution.actionKind, 'retrieve');
  assert.equal(next.actionResolution.authorized, true);
  assert.match(next.result, /尚未使用或消耗/u);
  assert.doesNotMatch(next.result, /穿戴|喝下|饮用/u);
  const missing = buildSceneCardFromContext({ level, actionText: choice.label, context: { inventory: [] }, turnContract: {} });
  assert.equal(missing.actionResolution.authorized, false);
});

test('从上下文构建 SceneCard', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '检查右侧墙纸',
    context: { isContinuation: false },
    turnContract: {},
    eventConstraint: '',
  });

  assert.equal(card.levelSlug, 'level-0');
  assert.equal(card.action, '检查右侧墙纸');
  assert.ok(card.result.length > 0);
  assert.equal(card.visualBeats.length, 3);
});

test('来源长段经完整 SceneCard 选材后仍保留下水入口与区域限定', () => {
  const card = buildSceneCardFromContext({
    level: { slug: 'level-37', blocks: [], summary: [
      '这里由无数广阔的房间与走廊相连而成，整个层级中均流淌着微波起伏的温水。这里内的每个区域都有着截然不同的尺寸与结构：一些较小的房间构造简单，设计平滑整洁；而其他房间则呈现出了怪诞的结构，要么缺乏明确的设计理念，要么宽阔无比。这里内的墙壁、天花板与地面皆铺有相同的白色瓷砖，除此之外再没有任何其他颜色；唯一的例外就是水体呈现出的蓝绿色调。所有瓷砖都诡异地光洁如新，每一块都毫无区别，闪亮的瓷面上没有哪怕一条裂纹。',
      '这里内部异常的几何构造使得它难以拥有任何所谓的“作用”：在某些区域，会有柱子从水下伸出，其数量之多难以统计；而在更开阔的区域，则缺乏供人驻足的平台。光线从不规律的角度射入，随意地切割着空间，导致某些区域完全处于黑暗之中。有一些阶梯径直通向水底，似乎暗示着这里曾一度未被淹没。通往水底深处的入口通常表现为螺旋阶梯、或是水下深井。倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。',
      '例如，层级内部的环境噪音突然减小，水波不再发出应有的荡漾声，且人声也受到了“消音”，变得“十分沉闷”。',
    ] },
    actionText: '观察白色水池与相连走道', context: { inventory: [] },
  });
  assert.equal(card.developmentFacts.length, 8);
  assert.ok(card.developmentFacts.some((fact) => /在某些区域.*柱子/u.test(fact)));
  assert.ok(card.developmentFacts.some((fact) => /入口通常.*螺旋阶梯.*水下深井/u.test(fact)));
  assert.ok(card.developmentFacts.includes('倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。'));
  assert.ok(card.developmentFacts.filter((fact) => /无声|噪音/u.test(fact)).length <= 1);
});

test('接近类行动推断出距离缩短', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '靠近走廊尽头的门',
    context: {},
    turnContract: {},
  });

  assert.match(card.result, /距离|缩短|附近/);
});

test('穿越类行动推断出离开原位置', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '穿过右侧走廊',
    context: {},
    turnContract: {},
  });

  assert.match(card.result, /离开|进入/);
});

test('延续场景保留前情', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '继续前进',
    context: {
      isContinuation: true,
      previousAction: '检查墙纸',
      previousOutcome: '发现空腔',
      previousAnchor: '三岔口',
    },
    turnContract: {},
  });

  assert.match(card.previousContext, /检查墙纸|发现空腔|三岔口/);
});

test('生成的 LLM 提示词有效', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '检查墙纸',
    context: {},
    turnContract: {},
  });

  const prompt = buildLLMPromptFromSceneCard(card, level);
  assert.doesNotMatch(prompt, /level-0/);
  assert.match(prompt, /检查墙纸/);
});

test('提示词排除档案身份句和程序候选行动正文', () => {
  const meadowLevel = {
    slug: 'level-c-396',
    label: 'Level C-396',
    summary: [],
    blocks: [
      'Level C-396是后室C层群的第396层。',
      'Level C-396推测是一片无边界的草原，草坪随季节改变。',
      '春原有青绿色花朵和青绿色天空。',
    ],
    sourceContract: {
      evidence: [],
      operableObjects: ['草地', '花朵', '天空'],
      pathObjects: ['草地'],
    },
  };
  const card = buildSceneCardFromContext({
    level: meadowLevel,
    actionText: '检查脚下草地与草丛的差异',
    context: {},
    turnContract: { actionObjects: ['草地', '花朵', '天空'], primaryAnchor: '草地' },
  });
  const prompt = buildLLMPromptFromSceneCard(card, meadowLevel);

  assert.equal(prompt.includes('后室C层群的第396层'), false);
  assert.equal(prompt.includes(card.choiceSeeds[0].label), false);
  assert.doesNotMatch(prompt, /候选行动|界面显示|后续选择/u);
});

test('生成的图片提示词有三个', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '检查墙纸',
    context: {},
    turnContract: {},
  });

  const prompts = buildImagePromptsFromSceneCard(card);
  assert.equal(prompts.length, 3);
});

test('旧伏笔、事件约束和服务器效果进入 SceneCard', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '靠近踏水声',
    context: { isContinuation: true, activeHook: '踏水声从哪里来', inventory: [] },
    turnContract: { actionObjects: ['右侧走廊'], primaryAnchor: '三岔口' },
    eventConstraint: '事件：上一回合伏笔的兑现；伏笔：踏水声',
  });

  assert.equal(card.oldHook, '踏水声从哪里来');
  assert.match(card.resolvedHook, /前三分之一/);
  assert.match(card.eventConstraint, /伏笔/);
  assert.deepEqual(card.authorizedEffects, { hp: 0, sanity: 0, energy: -2, hydration: -1 });
});

test('无关行动不会被旧伏笔强制绑架，伏笔兑现事件仍可重新启用', () => {
  const unrelated = buildSceneCardFromContext({
    level,
    actionText: '沿左侧走廊继续前进',
    context: { activeHook: '踏水声从哪里来' },
    turnContract: {},
    eventConstraint: '',
  });
  assert.equal(unrelated.oldHook, '');

  const investigating = buildSceneCardFromContext({
    level,
    actionText: '停下追查踏水声的来源',
    context: { activeHook: '踏水声从哪里来' },
    turnContract: {},
    eventConstraint: '',
  });
  assert.equal(investigating.oldHook, '踏水声从哪里来');
});

test('无实体且无事件时不制造追踪压力，并禁止凭空用刀', () => {
  const card = buildSceneCardFromContext({
    level: { ...level, entities: [], sourceContract: { evidence: [], operableObjects: [], pathObjects: [] } },
    actionText: '检查墙纸',
    context: { isContinuation: true, inventory: [] },
    turnContract: {},
    eventConstraint: '',
  });

  assert.equal(card.newQuestion, '');
  assert.equal(card.levelFacts.entityPolicy, 'none-documented');
  assert.ok(card.forbiddenTerms.includes('求生刀'));
  assert.ok(card.forbiddenTerms.includes('怪物'));
  assert.equal(card.choiceSeeds.length, 3);
  assert.equal(new Set(card.choiceSeeds.map((choice) => choice.type)).size, 3);
  assert.ok(card.choiceSeeds.every((choice) => ['verify', 'exploit', 'wait', 'retreat'].includes(choice.type)));
  assert.equal(card.choiceSeeds.some((choice) => /攻击|逃亡/u.test(choice.label)), false);
});

test('没有标记工具时不得发明纸片或在地面制造痕迹', () => {
  const streetLevel = {
    slug: 'level-c-test-street',
    summary: ['一条老街向前延伸，两侧是建筑与路口。'],
    blocks: [],
  };
  const card = buildSceneCardFromContext({
    level: streetLevel,
    actionText: '沿街道标记可回撤路线',
    context: { inventory: [] },
    turnContract: { actionObjects: ['街道', '建筑'], primaryAnchor: '路口' },
  });
  const prompt = buildLLMPromptFromSceneCard(card, streetLevel);

  assert.match(card.result, /未持有.*工具.*不能.*实体痕迹/u);
  assert.ok(card.forbiddenTerms.includes('硬纸片'));
  assert.ok(card.forbiddenTerms.includes('折痕'));
  assert.doesNotMatch(prompt, /硬纸片|折痕/u);
  assert.match(prompt, /结果：未持有.*不能.*实体痕迹/u);
  const system = buildSceneWritingSystem('只输出正文。', card);
  assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  assert.match(system, /缺失的权限或结果保留未知/u);
  assert.doesNotMatch(system, /用指定工具完成本次指定的标记/u);
});

test('库存明确存在粉笔时允许执行标记但仍禁止拆写微动作', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '用粉笔标记走廊入口',
    context: { inventory: [{ name: '粉笔' }] },
    turnContract: { actionObjects: ['走廊', '入口'], primaryAnchor: '入口' },
  });

  assert.equal(card.forbiddenTerms.includes('折痕'), false);
  assert.equal(card.physicalConstraints.some((rule) => /缺少书写/u.test(rule)), false);
  assert.ok(card.physicalConstraints.some((rule) => /一个动作只结算一次/u.test(rule)));
});

test('所有需要专用工具的动作统一经过能力授权', () => {
  const cases = [
    { action: '撬开走廊尽头的铁门', result: /缺少.*工具.*无法强行改变/u, forbidden: '撬棍' },
    { action: '点燃地面的干燥杂物', result: /缺少可靠火源/u, forbidden: '打火机' },
    { action: '用绳索固定住松动门板', result: /缺少绳索.*无法/u, forbidden: '绳索' },
    { action: '打开手电照明前方通道', result: /没有可用的便携光源/u, forbidden: '手电筒' },
    { action: '精确测量走廊长度', result: /缺少测距或量具/u, forbidden: '卷尺' },
  ];

  for (const entry of cases) {
    const card = buildSceneCardFromContext({
      level,
      actionText: entry.action,
      context: { inventory: [] },
      turnContract: { actionObjects: ['走廊', '铁门'], primaryAnchor: '走廊' },
    });
    assert.match(card.result, entry.result, entry.action);
    assert.ok(card.forbiddenTerms.includes(entry.forbidden), `${entry.action} 应禁止凭空生成 ${entry.forbidden}`);
  }
});

test('层级事实或库存明确提供工具时允许对应动作', () => {
  const card = buildSceneCardFromContext({
    level: {
      ...level,
      blocks: ['墙边放着一根可用的撬棍。'],
    },
    actionText: '撬开走廊尽头的铁门',
    context: { inventory: [] },
    turnContract: { actionObjects: ['走廊', '铁门', '撬棍'], primaryAnchor: '走廊' },
  });

  assert.equal(card.forbiddenTerms.includes('撬棍'), false);
  assert.equal(card.physicalConstraints.some((rule) => /缺少切割/u.test(rule)), false);
});

test('只有区域名称时不能预先保证观察能查明连接方向', () => {
  const card = buildSceneCardFromContext({ level: { slug: 'level-any', summary: ['房间分为门厅、过道和储存区。'], blocks: [] },
    actionText: '观察通道连接的方向', context: { inventory: [] }, turnContract: {} });
  assert.match(card.result, /怎样连接仍不明确|连接仍不明确/u);
  assert.doesNotMatch(card.result, /看清.*方向/u);
});

test('C-1235 的“道路走向”按观察维度解析，不会误结算为移动', () => {
  const c1235 = {
    slug: 'level-c-1235',
    summary: ['城镇街道连接多处路口和建筑，道路走向可用于核对位置。'],
    blocks: [],
  };
  const card = buildSceneCardFromContext({
    level: c1235,
    actionText: '核对路口、建筑与道路走向',
    context: { inventory: [] },
    turnContract: {
      actionObjects: ['路口', '建筑', '道路', '神像', '铜板', '街道'],
      primaryAnchor: '街道',
    },
  });

  assert.deepEqual(
    {
      coreVerb: card.actionResolution.coreVerb,
      actionKind: card.actionResolution.actionKind,
      target: card.actionResolution.target,
      observationDimension: card.actionResolution.observationDimension,
    },
    {
      coreVerb: '核对',
      actionKind: 'observe',
      target: '路口、建筑与道路',
      observationDimension: '走向',
    },
  );
  assert.match(card.result, /已看清.*走向/u);
  assert.doesNotMatch(card.result, /抵达|位移/u);
  assert.doesNotMatch(card.authorizedConsequence, /位置发生改变/u);
  assert.deepEqual(card.authorizedEffects, { hp: 0, sanity: 0, energy: -1, hydration: 0 });
  assert.equal(card.motif, '路口、建筑与道路的走向');
  assert.doesNotMatch(card.motif, /发生变化/u);
  assert.deepEqual(card.choiceSeeds.map((choice) => choice.type), ['verify', 'exploit', 'retreat']);
  assert.equal(card.choiceSeeds.some((choice) => /再次比对|的变化/u.test(choice.label)), false);
  assert.equal(card.choiceSeeds.some((choice) => /用神像验证|用铜板验证/u.test(choice.label)), false);
  assert.equal(card.choiceSeeds.some((choice) => choice.label === card.action), false);
});

test('物品型动作不能由行动文本本身授权，失败结算不产生成功代价', () => {
  const cases = [
    ['喝杏仁水', 'drink-item', '杏仁水'],
    ['吃饼干', 'eat-item', '饼干'],
    ['用绷带治疗伤口', 'medical-item', '绷带'],
    ['用钥匙打开铁门', 'key-or-access-card', '钥匙'],
    ['给手电换电池', 'replace-battery', '电池'],
    ['穿上防护服', 'equip-item', '防护服'],
    ['丢弃杏仁水', 'discard-item', '杏仁水'],
    ['拾取地上的钥匙', 'pickup-item', '钥匙'],
  ];

  for (const [actionText, capabilityId, forbiddenTerm] of cases) {
    const card = buildSceneCardFromContext({
      level,
      actionText,
      context: { inventory: [] },
      turnContract: { actionObjects: ['走廊'], primaryAnchor: '走廊' },
    });
    assert.equal(card.actionResolution.authorized, false, actionText);
    assert.ok(card.actionResolution.failedCapabilityIds.includes(capabilityId), actionText);
    assert.ok(card.forbiddenTerms.includes(forbiddenTerm), `${actionText} 应禁止 ${forbiddenTerm}`);
    assert.match(card.authorizedConsequence, /仍在原处.*未使用物品.*没有.*制造声响/u);
    assert.deepEqual(card.authorizedEffects, { hp: 0, sanity: 0, energy: 0, hydration: 0 });
  }
});

test('库存与现场证据可以分别授权消耗、换电池和拾取', () => {
  const drink = buildSceneCardFromContext({
    level,
    actionText: '喝杏仁水',
    context: { inventory: [{ name: '杏仁水' }] },
    turnContract: {},
  });
  assert.equal(drink.actionResolution.authorized, true);
  assert.equal(drink.actionResolution.resolvedItems['drink-item'], '杏仁水');
  assert.equal(drink.authorizedEffects.hydration, 15);
  assert.deepEqual(drink.actionResolution.inventoryChanges, [
    { type: 'remove', name: '杏仁水', qty: 1, detail: 'drink-item' },
  ]);

  const battery = buildSceneCardFromContext({
    level,
    actionText: '给手电换电池',
    context: { inventory: [{ name: '备用电池' }, { name: '防水手电筒' }] },
    turnContract: {},
  });
  assert.equal(battery.actionResolution.authorized, true);
  assert.equal(battery.actionResolution.resolvedItems['replace-battery'], '备用电池');
  assert.deepEqual(battery.actionResolution.inventoryChanges, [
    { type: 'remove', name: '备用电池', qty: 1, detail: 'replace-battery' },
  ]);

  const pickup = buildSceneCardFromContext({
    level,
    actionText: '拾取地上的钥匙',
    context: { inventory: [] },
    turnContract: { actionObjects: ['地上的钥匙', '走廊'] },
  });
  assert.equal(pickup.actionResolution.authorized, true);
  assert.equal(pickup.actionResolution.resolvedItems['pickup-item'], '地上的钥匙');
  assert.deepEqual(pickup.actionResolution.inventoryChanges, [
    { type: 'add', name: '钥匙', qty: 1, detail: 'pickup-item' },
  ]);
});

test('无事件预结算是最终 SceneCard 的权威授权结果', () => {
  const card = buildSceneCardFromContext({
    level,
    actionText: '喝杏仁水',
    context: { inventory: [] },
    turnContract: {
      actionObjects: ['走廊'],
      actionResolution: {
        authorized: false,
        capabilityIds: ['drink-item'],
        failedCapabilityIds: ['drink-item'],
        failureReason: '预结算确认库存中没有杏仁水',
        resolvedItems: {},
      },
    },
    eventConstraint: '事件现场出现一瓶杏仁水',
  });

  assert.equal(card.actionResolution.authorized, false);
  assert.equal(card.actionResolution.failureReason, '预结算确认库存中没有杏仁水');
  assert.deepEqual(card.actionResolution.inventoryChanges, []);
  assert.deepEqual(card.authorizedEffects, { hp: 0, sanity: 0, energy: 0, hydration: 0 });
});

test('来源事实只保留完整句或完整条目，不在 160 字处制造残句', () => {
  const completeLongSentence = `${'神灵对来访者保持沉默，'.repeat(16)}只有完成既定仪式后才会响应。`;
  const card = buildSceneCardFromContext({
    level: {
      slug: 'level-c-complete-source',
      summary: [completeLongSentence],
      blocks: ['行动方式包括：'],
    },
    actionText: '观察神灵',
    context: {},
    turnContract: {},
  });

  assert.ok(card.levelFacts.allowedFacts.some((fact) => fact.replace(/[。]$/u, '') === completeLongSentence.replace(/[。]$/u, '')));
  assert.equal(card.levelFacts.allowedFacts.some((fact) => /包括[：:]$/u.test(fact)), false);
  assert.equal(card.levelFacts.allowedFacts.some((fact) => fact === completeLongSentence.slice(0, 160)), false);
});

test('层级编号与资料出处不会进入小说事实', () => {
  const card = buildSceneCardFromContext({
    level: {
      slug: 'level-c-archive-voice',
      summary: [
        'Level C-558是一个面积约七十六万平方公里、以干冷荒漠为主要地貌的层级。',
        '冷风将盐带到各处，枯萎草木因此而生，这段标注着摘自某协会《调查记录》的文字。',
        '盐湖旁是干冷荒漠，冷风将盐带到各处。',
      ],
      blocks: [],
    },
    actionText: '观察盐湖',
    context: {},
    turnContract: {},
  });
  const corpus = card.levelFacts.allowedFacts.join('\n');

  assert.doesNotMatch(corpus, /Level C-558|七十六万平方公里|摘自|协会|调查记录/u);
  assert.match(corpus, /干冷荒漠|冷风将盐带到各处/u);
});

test('建造历史和人员档案不会进入小说事实，只保留当下物理现场', () => {
  const card = buildSceneCardFromContext({
    level: {
      slug: 'level-archive-history',
      summary: [
        '该层级在维度迁移前最初建造于地底深处，科研人员长期驻留。',
        '本层级的建筑群主要由实验室与机械装置构成，金属撞击声持续回荡。',
        '没有公开档案记录最后一批人员的去向。',
      ],
      blocks: [],
    },
    actionText: '观察机械装置',
    context: {},
    turnContract: {},
  });
  const corpus = card.levelFacts.allowedFacts.join('\n');

  assert.doesNotMatch(corpus, /维度迁移|建造于|科研人员|公开档案|人员.*去向/u);
  assert.match(corpus, /实验室与机械装置|金属撞击声/u);
  assert.doesNotMatch(corpus, /本层级|该层级/u);
});

test('库存物品只进入准备策略，不会被误当成路径或撤退地标', () => {
  const card = buildSceneCardFromContext({
    level: {
      slug: 'level-inventory-choice',
      label: '库存选项测试',
      summary: ['金属平台通过一座窄桥连接另一片建筑，白雾遮住桥下空间。'],
      blocks: ['平台边缘没有墙面，桥面会在踩踏时轻微滑动。'],
    },
    actionText: '检查建筑入口',
    context: {
      isContinuation: false,
      inventory: [
        { name: '旧笔记本', qty: 1 },
        { name: '手电筒', qty: 1 },
      ],
    },
    turnContract: {
      sourceObjects: ['建筑', '金属平台', '窄桥'],
      actionObjects: ['建筑', '金属平台', '窄桥', '旧笔记本', '手电筒'],
      inventoryObjects: ['旧笔记本', '手电筒'],
      primaryAnchor: '建筑',
    },
  });
  const labels = card.choiceSeeds.map((choice) => choice.label);

  assert.ok(labels.some((label) => /取出旧笔记本/u.test(label)));
  assert.ok(labels.every((label) => !/(?:沿|穿过|贴着|绕开|退到|守住)(?:旧笔记本|手电筒)/u.test(label)));
});

test('候选行动避免材质方位式微观察，优先给出可支撑完整回合的搜索或空间行动', () => {
  const card = buildSceneCardFromContext({
    level: { slug: 'level-choice-scope', summary: ['木质栈桥连接候船亭，桥边有木柱与铁环。'], blocks: ['远处另有一条走廊通向出口。'], entities: [] },
    actionText: '观察木柱与栈桥的连接', context: { inventory: [], isContinuation: true }, turnContract: {},
  });
  const labels = card.choiceSeeds.map(({ label }) => label);
  assert.ok(labels.some((label) => /搜索|搜查|寻找/u.test(label)));
  assert.ok(labels.every((label) => !/核对.+材质与方位|比对.+相邻结构|是否保持原状/u.test(label)));
});

test('搜索结算给出三项具体发现并允许在当前场景内走动', () => {
  const card = buildSceneCardFromContext({
    level: { slug: 'level-search-result', summary: [
      '木质栈桥长约三十步，尽头连接候船亭。',
      '桥边木柱钉有铁环，铁环中穿着绳子。',
      '云层下方看不见地面，微风带着湿意。',
    ], blocks: [], entities: [] },
    actionText: '搜索栈桥周边已有的路线与物件', context: { inventory: [] }, turnContract: {},
  });
  assert.match(card.result, /这些明确发现/u);
  assert.equal(card.result.split('；').length, 3);
  assert.doesNotMatch(card.result, /仅限来源事实/u);
  assert.equal(card.narrativeActionAuthority.canRelocate, true);
  assert.match(card.authorizedConsequence, /当前场景完成搜索/u);
});
