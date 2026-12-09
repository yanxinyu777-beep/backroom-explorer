import assert from 'node:assert/strict';
import test from 'node:test';

import { enhanceLevelWithFacts } from './level-enhancer.js';

test('来源空间降级摘要不在字符上硬截断', async () => {
  const longBlock = [
    '铜板发出沉闷的轰鸣，整个空间开始旋转。',
    '楼外景象缓慢重塑，最终拼凑出完整的城镇轮廓。',
    '神灵端坐在神龛与经坛之上，聆听远方的祈祷并给予回应。',
    '神灵每响应',
  ].join('');
  const enhanced = await enhanceLevelWithFacts({
    slug: 'level-complete-fallback',
    label: '完整句测试层级',
    blocks: [
      'Level C-9999是后室C层群的第9999层。',
      longBlock,
      '一座完整的白石桥横跨河面并连接远处的月眠塔。',
    ],
  });

  assert.ok(enhanced.facts.space.length >= 2);
  assert.equal(enhanced.facts.space.some((line) => /神灵每响应$/u.test(line)), false);
  assert.equal(enhanced.facts.space.some((line) => /[：:]$/u.test(line)), false);
  assert.match(enhanced.facts.space[0], /铜板发出沉闷的轰鸣/u);
});

test('悬空标题不会进入来源空间降级摘要', async () => {
  const enhanced = await enhanceLevelWithFacts({
    slug: 'level-dangling-fallback',
    label: '悬空条目测试层级',
    blocks: [
      '区域结构包括如下：',
      '层级入口连接一座宽阔而且照明稳定的大厅。',
      '大厅后方存在一条可以完整通行的长走廊。',
    ],
  });

  assert.equal(enhanced.facts.space.some((line) => /包括如下[：:]?$/u.test(line)), false);
  assert.ok(enhanced.facts.space.some((line) => /入口连接一座宽阔/u.test(line)));
});
