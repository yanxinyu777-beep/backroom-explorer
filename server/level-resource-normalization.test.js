import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLevelTextCollection } from './backrooms.js';

test('normalizes Miraheze string summaries into the same array shape as Wikidot', () => {
  assert.deepEqual(
    normalizeLevelTextCollection('第一段事实。\n\n第二段事实。', 3),
    ['第一段事实。', '第二段事实。'],
  );
});

test('normalizes translated block objects without leaking object stringification', () => {
  const blocks = normalizeLevelTextCollection([
    { type: 'heading', content: '描述' },
    { type: 'paragraph', content: '混凝土走廊向前延伸。' },
    { type: 'paragraph', content: '混凝土走廊向前延伸。' },
  ]);

  assert.deepEqual(blocks, ['描述', '混凝土走廊向前延伸。']);
  assert.ok(blocks.every((block) => !block.includes('[object Object]')));
});
