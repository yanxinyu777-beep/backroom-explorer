import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessAdvancedPlayability,
  filterPlayableLevels,
  groupLevelsByCategory,
  generatePlayabilityReport,
  LEVEL_CATEGORIES,
} from '../server/playability-filter.js';
import { createEmptyLevelFacts } from '../server/level-facts.js';

function makeFacts(overrides = {}) {
  const facts = createEmptyLevelFacts(
    overrides.slug || 'level-test',
    overrides.title || '测试层级'
  );
  Object.assign(facts, overrides);
  return facts;
}

test('assessAdvancedPlayability 识别正常可探索层级', () => {
  const facts = makeFacts({
    space: ['工业走廊', '生锈的管道'],
    sensoryRules: ['昏暗的光线'],
    hazards: ['潮湿的地面'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, true);
  assert.equal(result.category, LEVEL_CATEGORIES.EXPLORABLE);
});

test('assessAdvancedPlayability 识别安全层级', () => {
  const facts = makeFacts({
    space: ['温暖的房间', '柔软的地毯'],
    sensoryRules: ['安静', '温暖'],
    anomalies: ['轻微的光晕'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, true);
  assert.equal(result.category, LEVEL_CATEGORIES.SAFE_HAVEN);
});

test('assessAdvancedPlayability 识别时间异常层级', () => {
  const facts = makeFacts({
    space: ['无尽的白色空间'],
    sensoryRules: ['无声'],
    anomalies: ['时间在此完全停止', '无法感知时间流动'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, false);
  assert.equal(result.category, LEVEL_CATEGORIES.OBSERVATORY);
});

test('assessAdvancedPlayability 识别观测受限层级', () => {
  const facts = makeFacts({
    space: ['完全黑暗的空间'],
    anomalies: ['视觉完全失效', '无法观测周围'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, false);
  assert.equal(result.category, LEVEL_CATEGORIES.OBSERVATORY);
});

test('局部无法查明或无法看到外墙不等于整个层级无法观测', () => {
  const lobby = makeFacts({
    space: ['泛黄墙纸和潮湿地毯覆盖着相连的房间', '浸湿地毯的物质成分始终无法被查明', '墙纸下的虫影只有余光可以观测'],
    sensoryRules: ['荧光灯闪烁并发出嗡鸣'],
  });
  const gallery = makeFacts({
    space: ['展厅之间通过长短不一的走廊连接', '窗外空无一物，无法在任何角度观测到展馆外墙'],
    sensoryRules: ['展品上方有白色射灯'],
  });
  assert.equal(assessAdvancedPlayability(lobby).playable, true);
  assert.equal(assessAdvancedPlayability(gallery).playable, true);
});

test('assessAdvancedPlayability 识别纯叙事页面', () => {
  const facts = makeFacts({
    title: '约翰的日记',
    space: [],
    anomalies: [],
    resources: [],
  });

  const result = assessAdvancedPlayability(facts, { title: '约翰的日记' });
  assert.equal(result.playable, false);
  assert.equal(result.category, LEVEL_CATEGORIES.NARRATIVE);
});

test('assessAdvancedPlayability 识别瞬间致死层级', () => {
  const facts = makeFacts({
    space: ['扭曲的空间'],
    hazards: ['进入后瞬间死亡', '无法生存'],
    anomalies: ['被固定在原地无法移动'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, false);
  assert.equal(result.category, LEVEL_CATEGORIES.LETHAL);
});

test('assessAdvancedPlayability 识别无行动空间层级', () => {
  const facts = makeFacts({
    space: ['狭小的密室'],
    anomalies: ['进入后无法移动', '身体被完全固定'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, false);
  // 无行动空间但没有瞬间致死，归类为 insufficient
  assert.ok([LEVEL_CATEGORIES.INSUFFICIENT, LEVEL_CATEGORIES.LETHAL].includes(result.category));
});

test('assessAdvancedPlayability 有危险但可行动的层级仍可玩', () => {
  const facts = makeFacts({
    space: ['废弃的工厂', '锈蚀的走廊'],
    sensoryRules: ['刺鼻的气味'],
    entities: ['潜伏的实体'],
    hazards: ['腐蚀性液体'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.equal(result.playable, true);
  assert.equal(result.category, LEVEL_CATEGORIES.EXPLORABLE);
});

test('filterPlayableLevels 只保留可玩层级', () => {
  const levels = [
    { facts: makeFacts({ slug: 'level-1', space: ['走廊'], sensoryRules: ['昏暗'], hazards: ['湿滑'] }) },
    { facts: makeFacts({ slug: 'level-2', space: ['房间'], sensoryRules: ['安静'], anomalies: ['光晕'] }) },
    { facts: makeFacts({ slug: 'level-3', title: '玛丽的故事', space: [], anomalies: [], resources: [] }) },
    { facts: makeFacts({ slug: 'level-4', space: ['黑暗'], anomalies: ['时间完全停止'] }) },
  ];

  const playable = filterPlayableLevels(levels);
  // level-1（可探索）和 level-2（安全）应该保留
  assert.equal(playable.length, 2);
  assert.ok(playable.some(l => l.facts.identity.slug === 'level-1'));
  assert.ok(playable.some(l => l.facts.identity.slug === 'level-2'));
});

test('groupLevelsByCategory 正确分组', () => {
  const levels = [
    { facts: makeFacts({ slug: 'level-1', space: ['走廊'], sensoryRules: ['昏暗'], hazards: ['湿滑'] }) },
    { facts: makeFacts({ slug: 'level-2', space: ['房间'], sensoryRules: ['安静'], anomalies: ['光晕'] }) },
    { facts: makeFacts({ slug: 'level-3', title: '玛丽的故事', space: [], anomalies: [], resources: [] }) },
  ];

  const groups = groupLevelsByCategory(levels);
  assert.equal(groups[LEVEL_CATEGORIES.EXPLORABLE].length, 1);
  assert.equal(groups[LEVEL_CATEGORIES.SAFE_HAVEN].length, 1);
  assert.equal(groups[LEVEL_CATEGORIES.NARRATIVE].length, 1);
});

test('generatePlayabilityReport 生成正确报告', () => {
  const levels = [
    { facts: makeFacts({ slug: 'level-1', space: ['走廊'], sensoryRules: ['昏暗'], hazards: ['湿滑'] }) },
    { facts: makeFacts({ slug: 'level-2', space: ['房间'], sensoryRules: ['安静'], anomalies: ['光晕'] }) },
    { facts: makeFacts({ slug: 'level-3', title: '玛丽的故事', space: [], anomalies: [], resources: [] }) },
    { facts: makeFacts({ slug: 'level-4', space: ['黑暗'], anomalies: ['时间完全停止'] }) },
  ];

  const report = generatePlayabilityReport(levels);
  assert.equal(report.total, 4);
  assert.equal(report.playable, 2);
  assert.equal(report.categories.explorable, 1);
  assert.equal(report.categories.safeHaven, 1);
  assert.equal(report.categories.narrative, 1);
  assert.equal(report.categories.observatory, 1);
  assert.equal(report.playableRate, '50.0');
});

test('assessAdvancedPlayability 附带检查详情', () => {
  const facts = makeFacts({
    space: ['走廊'],
    sensoryRules: ['昏暗'],
  });

  const result = assessAdvancedPlayability(facts);
  assert.ok(result.checks);
  assert.equal(typeof result.checks.isTimeAnomalous, 'boolean');
  assert.equal(typeof result.checks.hasActionSpace, 'boolean');
});
