import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLD_IRON_SYSTEM_PROMPT,
  LITERARY_STYLE_BRIEF,
} from './cold-iron-prompt.js';

test('全局文学契约保留游戏硬规则', () => {
  assert.match(COLD_IRON_SYSTEM_PROMPT, /设定、物品和结算以材料为准/);
  assert.match(COLD_IRON_SYSTEM_PROMPT, /开头完成玩家所选动作一次/u);
  assert.match(COLD_IRON_SYSTEM_PROMPT, /至少650个汉字/);
  assert.match(COLD_IRON_SYSTEM_PROMPT, /800至1000/);
  assert.match(COLD_IRON_SYSTEM_PROMPT, /具体余波/);
  assert.match(COLD_IRON_SYSTEM_PROMPT, /第一人称/);
  assert.ok(COLD_IRON_SYSTEM_PROMPT.length < 600, '弱模型系统提示应保持短小');
});

test('文学契约要求小说感但不虚构玩家身世', () => {
  assert.match(LITERARY_STYLE_BRIEF, /清醒/);
  assert.match(LITERARY_STYLE_BRIEF, /个人立场藏在选词和判断里/);
  assert.match(LITERARY_STYLE_BRIEF, /外部事实严格服从材料/);
  assert.match(LITERARY_STYLE_BRIEF, /人的感受可以鲜明/);
  assert.match(LITERARY_STYLE_BRIEF, /比喻少而准/);
  assert.doesNotMatch(LITERARY_STYLE_BRIEF, /1至14次/);
});
