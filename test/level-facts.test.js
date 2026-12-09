import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyLevelFacts,
  validateLevelFacts,
  assessPlayability,
  compileLevelIntro,
  createLevel828Example,
  computeContentHash,
  createFact,
} from '../server/level-facts.js';

test('createEmptyLevelFacts 创建正确的空结构', () => {
  const facts = createEmptyLevelFacts('level-0', 'The Lobby', 'wikidot-en');

  assert.equal(facts.identity.slug, 'level-0');
  assert.equal(facts.identity.title, 'The Lobby');
  assert.equal(facts.identity.canon, 'wikidot-en');
  assert.ok(Array.isArray(facts.space));
  assert.ok(Array.isArray(facts.materials));
  assert.equal(facts.playability.playable, true);
  assert.equal(facts.playability.category, 'explorable');
});

test('validateLevelFacts 验证必需字段', () => {
  const valid = createEmptyLevelFacts('level-0', 'The Lobby');
  const result = validateLevelFacts(valid);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});

test('validateLevelFacts 检测缺失字段', () => {
  const invalid = { identity: { slug: 'level-0' } }; // 缺少 title
  const result = validateLevelFacts(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.includes('title')));
});

test('validateLevelFacts 检测错误的数组类型', () => {
  const facts = createEmptyLevelFacts('level-0', 'Test');
  facts.space = 'not an array'; // 错误类型
  const result = validateLevelFacts(facts);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.includes('space')));
});

test('createFact 创建带证据的事实', () => {
  const fact = createFact(
    '温度为8至12摄氏度',
    '原文：环境温度保持在8-12°C之间',
    'description',
    'https://example.com/level-828'
  );

  assert.equal(fact.text, '温度为8至12摄氏度');
  assert.equal(fact.evidence, '原文：环境温度保持在8-12°C之间');
  assert.equal(fact.section, 'description');
  assert.ok(fact.hash.length === 16);
});

test('computeContentHash 生成一致的hash', () => {
  const content = 'test content';
  const hash1 = computeContentHash(content);
  const hash2 = computeContentHash(content);
  assert.equal(hash1, hash2);
  assert.equal(hash1.length, 16);
});

test('assessPlayability 识别数据不足的层级', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  // 空数据
  const result = assessPlayability(facts);
  assert.equal(result.playable, false);
  assert.equal(result.category, 'insufficient');
});

test('assessPlayability 识别安全层级', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  facts.space = ['广阔的房间', '柔软的地毯'];
  facts.sensoryRules = ['温暖', '安静'];
  facts.anomalies = ['轻微的光线变化'];
  // 无危险、无实体
  const result = assessPlayability(facts);
  assert.equal(result.playable, true);
  assert.equal(result.category, 'safe-haven');
});

test('assessPlayability 识别正常可探索层级', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  facts.space = ['工业走廊'];
  facts.sensoryRules = ['昏暗'];
  facts.hazards = ['潮湿的地面'];
  const result = assessPlayability(facts);
  assert.equal(result.playable, true);
  assert.equal(result.category, 'explorable');
});

test('compileLevelIntro 生成四段式介绍', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  facts.space = ['封闭的建筑', '由寝具构成'];
  facts.materials = ['枕头', '毛毯', '羽毛'];
  facts.sensoryRules = ['温度为8至12摄氏度', '环境安静'];
  facts.anomalies = ['寝具之间存在吸引力'];
  facts.hazards = [];
  facts.entities = [];
  facts.playability.category = 'safe-haven';

  const intro = compileLevelIntro(facts);

  // 应该包含空间、材质与异常；空数组不能反向证明“没有实体”。
  assert.ok(intro.includes('封闭的建筑'));
  assert.ok(intro.includes('枕头'));
  assert.ok(intro.includes('温度为8至12摄氏度'));
  assert.ok(intro.includes('寝具之间存在吸引力'));
  assert.ok(!intro.includes('没有已知实体'));
});

test('compileLevelIntro 限制每段的事实数量', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  facts.space = ['空间1', '空间2', '空间3', '空间4'];
  facts.materials = ['材质1', '材质2', '材质3', '材质4', '材质5'];
  facts.anomalies = ['异常1', '异常2', '异常3'];

  const intro = compileLevelIntro(facts);

  // 第一段最多2个空间描述
  const spaceMatches = (intro.match(/空间\d/g) || []).length;
  assert.ok(spaceMatches <= 2);

  // 材质最多3个
  const materialMatches = (intro.match(/材质\d/g) || []).length;
  assert.ok(materialMatches <= 3);

  // 异常最多2个
  const anomalyMatches = (intro.match(/异常\d/g) || []).length;
  assert.ok(anomalyMatches <= 2);
});

test('compileLevelIntro 清除来源句末的“其中包括”连接残片', () => {
  const facts = createEmptyLevelFacts('level-c-396', 'Level C-396');
  facts.space = [
    '该层是一片无边界草原，季节与外界不同，其中包括：',
    '春原草坪呈亮绿色，草丛中有青绿色花朵',
  ];
  facts.playability.category = 'safe-haven';

  const intro = compileLevelIntro(facts);
  assert.equal(intro.includes('包括：，'), false);
  assert.match(intro, /季节与外界不同。春原草坪/u);
});

test('createLevel828Example 生成完整的示例数据', () => {
  const facts = createLevel828Example();

  assert.equal(facts.identity.slug, 'level-828');
  assert.equal(facts.identity.title, '枕头堡');
  assert.ok(facts.space.length > 0);
  assert.ok(facts.materials.includes('枕头'));
  assert.ok(facts.sensoryRules.some(r => r.includes('温度')));
  assert.ok(facts.anomalies.some(a => a.includes('吸引力')));
  assert.equal(facts.hazards.length, 0);
  assert.equal(facts.entities.length, 0);
  assert.equal(facts.playability.category, 'safe-haven');

  const validation = validateLevelFacts(facts);
  assert.equal(validation.valid, true);
});

test('createLevel828Example 生成的介绍准确且稳定', () => {
  const facts = createLevel828Example();
  const intro1 = compileLevelIntro(facts);
  const intro2 = compileLevelIntro(facts);

  // 两次编译结果必须一致
  assert.equal(intro1, intro2);

  // 内容检查
  assert.ok(intro1.includes('建筑'));
  assert.ok(intro1.includes('寝具'));
  assert.ok(intro1.includes('枕头'));
  assert.ok(intro1.includes('8至12摄氏度'));
  assert.ok(intro1.includes('吸引力'));
  assert.ok(intro1.includes('钢琴声'));
  assert.ok(!intro1.includes('没有已知实体'));

  // 不应该包含危险描述（Level 828 是安全层）
  assert.ok(!intro1.includes('危险'));
  assert.ok(!intro1.includes('致命'));
  assert.ok(!intro1.includes('没有已知实体'));
});

test('validateLevelFacts 验证 playability.category 的有效值', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  facts.playability.category = 'invalid-category';

  const result = validateLevelFacts(facts);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.includes('playability.category')));
});

test('compileLevelIntro 处理空数据不崩溃', () => {
  const facts = createEmptyLevelFacts('level-test', 'Test');
  const intro = compileLevelIntro(facts);
  // 应该返回空字符串或不崩溃
  assert.equal(typeof intro, 'string');
});
