import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateChapterFacts, buildChapterPrompt } from './scene-chapters.js';

const facts = ['白色瓷砖铺满墙面。', '柱子从水下伸出。', '水面荡着涟漪。', '水波几乎无声。', '部分区域完全黑暗。', '缺少装备入深水容易溺亡。', '光线角度不一。', '各房间通过走廊相连。'];
const card = { writingFacts: facts, action: '观察周围', result: '看清当前位置', protagonist: { memoryCue: '记忆底稿：现实里杯壁有水汽，同事在旁边抱怨加班；只用这些细节成段' },
  narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [] }, levelFacts: { allowedFacts: [] } };

test('三次写作分配不同材料，不重复起稿，不把前文当新事实', () => {
  const allocation = allocateChapterFacts(card);
  assert.deepEqual(new Set(allocation.flat()), new Set(facts));
  assert.equal(allocation.flat().length, facts.length);
  const prompt = buildChapterPrompt(card, 2, '上一片段在这里结束。');
  assert.match(prompt, /行动已在开头兑现/u);
  assert.match(prompt, /不当事实/u);
  assert.doesNotMatch(prompt, /杯壁|同事/u);
  for (const stage of [1, 2, 3]) assert.ok(buildChapterPrompt(card, stage).length < 1100);
});

test('只有末片段获得已授权的记忆，来源事实和动作边界始终存在', () => {
  const prompt = buildChapterPrompt(card, 3);
  assert.match(prompt, /杯壁有水汽/u);
  assert.doesNotMatch(prompt, /只用这些细节成段/u);
  assert.match(prompt, /不自行触摸、探脚、移动/u);
  assert.match(prompt, /也可不写回忆/u);
  assert.doesNotMatch(prompt, /第二段只回忆|80至120字|以“我想起”/u);
  assert.throws(() => buildChapterPrompt(card, 4), RangeError);
  assert.deepEqual(allocateChapterFacts({}), [[], [], []]);
});
