import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STYLE_EXAMPLES,
  selectStyleCategory,
  getStyleExample,
  buildStyleReference,
} from './style-examples.js';

test('每个类别至少有一个范文', () => {
  for (const [category, examples] of Object.entries(STYLE_EXAMPLES)) {
    assert.ok(Array.isArray(examples), `${category} 应是数组`);
    assert.ok(examples.length >= 1, `${category} 至少一个范文`);
  }
});

test('首次进入选 first_entry', () => {
  const cat = selectStyleCategory({ action: '观察四周' }, { isContinuation: false });
  assert.equal(cat, 'first_entry');
});

test('追逐行动选 chase', () => {
  const cat = selectStyleCategory(
    { action: '快速逃跑', newPressure: '实体逼近' },
    { isContinuation: true },
  );
  assert.equal(cat, 'chase');
});

test('检查行动选 discovery', () => {
  const cat = selectStyleCategory(
    { action: '检查墙面的划痕' },
    { isContinuation: true },
  );
  assert.equal(cat, 'discovery');
});

test('层级切换选 level_transition', () => {
  const cat = selectStyleCategory(
    { action: '前进' },
    { isContinuation: true, isTransition: true },
  );
  assert.equal(cat, 'level_transition');
});

test('getStyleExample 返回非空字符串', () => {
  const example = getStyleExample('quiet_exploration', 'seed1');
  assert.ok(typeof example === 'string' && example.length > 20);
});

test('相同 seed 返回相同范文（可复现）', () => {
  const a = getStyleExample('discovery', 'fixed-seed');
  const b = getStyleExample('discovery', 'fixed-seed');
  assert.equal(a, b);
});

test('buildStyleReference 包含防复制提示', () => {
  const ref = buildStyleReference(
    { action: '检查墙面' },
    { isContinuation: true },
    'seed',
  );
  assert.match(ref, /不要复制/);
  assert.match(ref, /句子节奏/);
});

test('弱模型风格参照只提供结构占位符，不注入可复制场景素材', () => {
  const corpus = Object.values(STYLE_EXAMPLES).flat().join('\n');
  const forbidden = ['矿泉水', '水渍', '手电', '电池', '门缝', '脚印', '饼干', '绷带'];

  assert.match(corpus, /<[^>]+>/u);
  assert.match(corpus, /我/u);
  for (const term of forbidden) {
    assert.equal(corpus.includes(term), false, `范文不应注入 ${term}`);
  }
});
