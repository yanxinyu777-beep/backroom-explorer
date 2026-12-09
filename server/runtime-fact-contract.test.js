import assert from 'node:assert/strict';
import test from 'node:test';

import { enhanceLevelWithFacts, normalizeRuntimeLevel, LEVEL_FACTS_VERSION } from './level-enhancer.js';
import { SOURCE_CONTRACT_VERSION } from './source-contract.js';
import { sanitizeRuntimeFact } from './runtime-fact-contract.js';

test('网页欢迎语不冒充现场广播，但有明确物理载体的文字保留', () => {
  for (const text of ['欢迎光临商场，您好！', '尊敬的读者，欢迎阅读。', '欢迎来到白色大厅。']) {
    assert.equal(sanitizeRuntimeFact(text, { kind: 'narrative' }), '');
  }
  assert.match(sanitizeRuntimeFact('入口招牌上写着欢迎光临。', { kind: 'narrative' }), /招牌/u);
  assert.match(sanitizeRuntimeFact('广播不断播放欢迎光临。', { kind: 'narrative' }), /广播/u);
});

test('无区域分段的旧缓存同样重编译设备契约，不仅刷新层级介绍', () => {
  const level = normalizeRuntimeLevel({ slug: 'level-cached', summary: ['门厅内有一台自动售货机和一台手持扫描器。'],
    sourceContract: { version: 'old', operableObjects: ['门'], evidence: [], entities: [] } });
  assert.equal(level.sourceContract.version, SOURCE_CONTRACT_VERSION);
  assert.ok(level.sourceContract.operableObjects.includes('手持扫描器'));
});

test('编号身份、无编号跨层路线、评分和档案旁白不进入运行时事实', () => {
  for (const text of [
    '这里是后室的第一个层级，也因此，它的森林通往大多数的其它层级。',
    '森林通往大多数的其它层级。',
    '没有实体居住的层级不能由此抵达。',
    '实体：0/5，环境：1/5，危险：0/5。',
    '我们靠近森林的时候，你能听见空气中传来的风声。',
    '它们的玻璃墙壁永远不会消失。',
    '我用力推开玻璃门，向走廊前进。',
    '这类区域数量并不多，请尽可能避开，因为它们会使您陷入麻烦。',
  ]) assert.equal(sanitizeRuntimeFact(text, { kind: 'narrative' }), '', text);
  assert.match(sanitizeRuntimeFact('墓园内可能会生成多种实体。', { kind: 'anomaly' }), /可能会/u);
});

test('当前层级替换保留数量和完整条件，不制造一处许多或截掉句尾否定', () => {
  const options = { kind: 'space', currentSlug: 'level-123' };
  assert.equal(sanitizeRuntimeFact('Level 123为许多走廊结构的组合体。', options), '这里是许多走廊结构的组合体');
  assert.equal(sanitizeRuntimeFact('Level 123呈现为一片许多走廊结构的组合体。', options), '这里是许多走廊结构的组合体');
  assert.equal(sanitizeRuntimeFact('Level 123是一片森林。', options), '这里是一片森林');
  const sentence = `走廊${'一直向前延伸，'.repeat(50)}但房间内不会出现实体。`;
  assert.ok(sanitizeRuntimeFact(sentence, options).endsWith('但房间内不会出现实体'));
});

test('被排除的历史和跨层来源不能变成当前场景的材质', async () => {
  const result = await enhanceLevelWithFacts({
    slug: 'level-123',
    summary: ['这里是一片森林，树木之间有狭窄道路。'],
    blocks: ['科研人员曾经使用金属和混凝土建造实验室。', '通过玻璃门进入Level 456。'],
    facts: { materials: ['玻璃', '金属', '混凝土'] },
    levelIntro: ['旧介绍'],
    levelIntroVersion: LEVEL_FACTS_VERSION,
  });
  assert.doesNotMatch(result.levelIntro.join(''), /金属|混凝土|玻璃|实验室/u);
});

test('C-285 金标：只保留白色室内、亮度风险和已知实体', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-c-285',
    label: 'Level C-285',
    summary: ['Level C-285是完全处于室内环境的异常空间，建筑布局很像企业公司或医院，建筑以白色为主，窗外只能看到白色虚空。'],
    blocks: [
      '拍摄到Level C-285一处地方的图像。',
      'Level C-285是后室C层群的第285层。',
      '由于很少能看到除白色以外的其他颜色，因此亮度极高，会损伤视觉。可在其它层级获取治疗性物品。',
      '该层级可见的敌意实体主要为笑魇和钝人。',
      '关于组织的记录最早出现于1994年至1998年间。',
      '在Level 255中找到白色区域并停留，就会被传送到该层级。',
    ],
    entities: ['笑魇', '钝人'],
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.equal(level.levelIntroVersion, LEVEL_FACTS_VERSION);
  assert.match(intro, /室内|医院/u);
  assert.match(intro, /白色/u);
  assert.doesNotMatch(intro, /拍摄|第285层|治疗性物品|组织|1994|Level 255|传送/u);
  assert.equal(level.levelIntro.length, new Set(level.levelIntro).size);
});

test('C-876 金标：只保留孤岛庄园的当前空间与书写异常', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-c-876',
    label: 'Level C-876',
    summary: [
      'Level C-876为一被“爵士”私人拥有的庄园及其所在岛屿，应爵士要求，下文将其称为庄园。',
      '庄园位于一座孤岛上，岛屿南方存在森林，森林前方是一片草地，庄园前有溪流。',
    ],
    blocks: [
      'Level C-876为后室C层群的第876层。',
      '庄园拥有正常昼夜交替，溪流中的水可以正常饮用。',
      '一位叫安德森·克尔斯的人士自称拥有庄园并独自在此居住。',
      '在此层级中，任何书写的尝试均会失败。',
      '在迷宫入口处有一座木材质房屋。',
    ],
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.equal(level.levelIntroVersion, LEVEL_FACTS_VERSION);
  assert.match(intro, /孤岛|森林|草地|溪流/u);
  assert.match(intro, /书写.*失败/u);
  assert.doesNotMatch(intro, /爵士|下文|安德森|第876层|自称|私人拥有/u);
  assert.equal(level.levelIntro.length, new Set(level.levelIntro).size);
});

test('Level 930 历史型页面只保留当下可感知的建筑、材质与环境', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-930',
    label: 'Level 930',
    summary: [
      '该层级在进行维度迁移前，最初建造于地底深处。本层级的建筑群主要由实验室与机械装置两部分构成，设施已被绿色污浊侵蚀，金属撞击声在房间中回荡。',
      '该建筑深深埋葬于次级地下室，科研人员曾依靠人工系统工作。实验室内的荧光灯仍在嗡嗡作响。',
      '房间顶部设有通风系统，但设备已经停止运转。管道线缆藏在瓷砖墙壁和混凝土楼板之后。',
    ],
    blocks: [
      '设计者意图将Level 930打造成半为实验室半为坟墓的场所。',
      '” 尽管自动广播持续发出指令，生物组件在激活之日被消耗殆尽。',
      'Level 930原生实体共计157名。这个数值由前科学家、安保人员及医疗人员构成，他们于机器启动之日皆遭受了不可逆的腐化。',
    ],
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.match(intro, /实验室|机械装置/u);
  assert.match(intro, /金属|瓷砖|混凝土/u);
  assert.match(intro, /腐化人形实体/u);
  assert.doesNotMatch(intro, /维度迁移|最初建造|科研人员|设计者意图|激活之日|共计157名|前科学家|安保人员|^[”」』]/mu);
  assert.doesNotMatch(intro, /失败的?纪念碑|不会遗忘|记得一切|没有已知实体|安全层级/u);
  assert.equal(level.playability.category, 'explorable');
  assert.ok(level.levelIntro.length <= 4);
});

test('来源契约中的实体名称覆盖旧实体章节的损坏长句', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-930',
    label: 'Level 930',
    summary: ['Level 930的实验室里仍有荧光灯和停止运转的通风系统。'],
    entities: ['腐化人形实体'],
    sourceContract: { entities: ['腐化人形实体'] },
    facts: {
      identity: { slug: 'level-930', title: 'Level 930', canon: 'wikidot-cn' },
      space: ['Level 930的实验室里仍有荧光灯和停止运转的通风系统。'],
      materials: ['金属'],
      sensoryRules: ['荧光灯仍发出嗡鸣'],
      anomalies: [],
      hazards: [],
      entities: ['将这些实体称为幽灵是准确的和那机器指派给这些不情愿奴仆的差事，大多晦涩难懂'],
      resources: [],
      exits: [],
      playability: { playable: true, category: 'explorable', reason: '' },
      metadata: {},
    },
    levelIntro: ['旧介绍'],
    levelIntroVersion: LEVEL_FACTS_VERSION,
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.match(intro, /已知存在腐化人形实体/u);
  assert.doesNotMatch(intro, /幽灵是准确|晦涩难懂|不情愿奴仆/u);
});

test('层级编号替换为“这里”时不留下断裂空格', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-c-1356',
    label: 'Level C-1356',
    summary: ['Level C-1356 由许多的大型金属建筑所组成，建筑群悬浮在白色虚空中。'],
    blocks: ['金属地板直接放在横梁上方，走在上面时会轻微滑动。'],
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.match(intro, /这里由许多大型金属建筑组成/u);
  assert.doesNotMatch(intro, /这里\s+由|许多的|所组成/u);
});

test('Level 777 介绍保留赌场街道与消失异常，不展示悬空档案判断', async () => {
  const level = await enhanceLevelWithFacts({
    slug: 'level-777',
    label: 'Level 777',
    summary: [
      'Level 777是一条赌场林立的街道。街道两边从头到尾排满建筑，所有建筑的内部面积都显著大于外表尺寸。',
      '有时在眨眼间就会有一座赌场突然消失，并被一间新的赌场取代。甚至位于建筑内的人类也是基于同样的情况。因此，进入一间没有被特别列出的赌场会是十分危险的行为。那些消失的人均假定为已经死亡。',
      '取决于你进入的赌场，不同的荷官会接受不同赌注。',
    ],
  }, '');
  const intro = level.levelIntro.join('\n');

  assert.match(intro, /这里是一条赌场林立的街道/u);
  assert.match(intro, /赌场突然消失/u);
  assert.doesNotMatch(intro, /一处条|基于同样|因此|特别列出|假定|取决于你|你进入/u);
});
