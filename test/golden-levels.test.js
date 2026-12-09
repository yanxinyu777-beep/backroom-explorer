import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GOLDEN_LEVELS,
  validateGoldenLevel,
  runGoldenLevelTests,
  generateGoldenTestReport,
} from '../server/golden-levels.js';
import { createEmptyLevelFacts } from '../server/level-facts.js';

test('GOLDEN_LEVELS 包含20个层级', () => {
  assert.equal(GOLDEN_LEVELS.length, 20);
});

test('每个金标层级都有必需字段', () => {
  for (const level of GOLDEN_LEVELS) {
    assert.ok(level.slug, `${level.title} 缺少 slug`);
    assert.ok(level.title, `${level.slug} 缺少 title`);
    assert.ok(level.expectedFacts, `${level.slug} 缺少 expectedFacts`);
    assert.ok(level.expectedIntroKeywords, `${level.slug} 缺少 expectedIntroKeywords`);
    assert.ok(Array.isArray(level.expectedIntroKeywords), `${level.slug} 的 expectedIntroKeywords 不是数组`);
  }
});

test('validateGoldenLevel 验证匹配的层级', () => {
  const goldenData = GOLDEN_LEVELS[1]; // Level 828
  const facts = createEmptyLevelFacts('level-828', '枕头堡');
  facts.space = ['封闭的建筑综合体', '由寝具构成'];
  facts.materials = ['枕头', '毛毯'];
  facts.sensoryRules = ['温度为8至12摄氏度'];
  facts.playability.category = 'safe-haven';

  const result = validateGoldenLevel('level-828', facts, goldenData);
  assert.equal(result.passed, true);
  assert.equal(result.slug, 'level-828');
});

test('validateGoldenLevel 检测缺失的关键词', () => {
  const goldenData = GOLDEN_LEVELS[1]; // Level 828
  const facts = createEmptyLevelFacts('level-828', '枕头堡');
  // 只设置最少的数据
  facts.space = ['一个空间'];

  const result = validateGoldenLevel('level-828', facts, goldenData);
  assert.ok(result.warnings.length > 0);
});

test('validateGoldenLevel 检测可游戏性不匹配', () => {
  const goldenData = GOLDEN_LEVELS[1]; // Level 828 应该是 safe-haven
  const facts = createEmptyLevelFacts('level-828', '枕头堡');
  facts.space = ['封闭的建筑综合体'];
  facts.playability.category = 'explorable'; // 错误的分类

  const result = validateGoldenLevel('level-828', facts, goldenData);
  assert.ok(result.warnings.some(w => w.includes('可游戏性')));
});

test('validateGoldenLevel 支持多个可接受的分类', () => {
  const goldenData = GOLDEN_LEVELS.find(l => l.slug === 'level-201'); // 可能是多种分类
  const facts = createEmptyLevelFacts('level-201', '失落之梦');
  facts.space = ['梦境空间'];
  facts.playability.category = 'observatory';

  const result = validateGoldenLevel('level-201', facts, goldenData);
  // 应该接受，因为 observatory 在预期范围内
  assert.ok(!result.warnings.some(w => w.includes('可游戏性')));
});

test('runGoldenLevelTests 处理缺失的层级', () => {
  const levelsWithFacts = [
    {
      slug: 'level-828',
      facts: createEmptyLevelFacts('level-828', '枕头堡'),
    },
  ];

  const results = runGoldenLevelTests(levelsWithFacts);
  assert.equal(results.length, 20);

  // level-828 应该被找到
  const level828Result = results.find(r => r.slug === 'level-828');
  assert.ok(level828Result);

  // 其他层级应该报告未找到
  const missingLevels = results.filter(r => r.errors.includes('层级未找到'));
  assert.equal(missingLevels.length, 19);
});

test('generateGoldenTestReport 生成正确的统计', () => {
  const results = [
    { slug: 'level-1', passed: true, warnings: [], errors: [] },
    { slug: 'level-2', passed: true, warnings: ['warning'], errors: [] },
    { slug: 'level-3', passed: false, warnings: [], errors: ['error'] },
    { slug: 'level-4', passed: true, warnings: [], errors: [] },
  ];

  const report = generateGoldenTestReport(results);
  assert.equal(report.total, 4);
  assert.equal(report.passed, 2);
  assert.equal(report.passedWithWarnings, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.passRate, '50.0');
});

test('金标层级涵盖不同类型', () => {
  const categories = new Set();

  for (const level of GOLDEN_LEVELS) {
    const category = level.expectedFacts.playability?.category;
    if (Array.isArray(category)) {
      category.forEach(c => categories.add(c));
    } else if (category) {
      categories.add(category);
    }
  }

  // 应该包含至少3种不同的分类
  assert.ok(categories.size >= 3, `只有 ${categories.size} 种分类`);

  // 应该包含 explorable 和 safe-haven
  assert.ok(categories.has('explorable'));
  assert.ok(categories.has('safe-haven'));
});

test('金标层级包含经典层级', () => {
  const slugs = GOLDEN_LEVELS.map(l => l.slug);

  // 应该包含 Level 0 和 Level 828
  assert.ok(slugs.includes('level-0'), '缺少 Level 0');
  assert.ok(slugs.includes('level-828'), '缺少 Level 828');
});
