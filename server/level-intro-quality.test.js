import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLevelIntro, createEmptyLevelFacts } from './level-facts.js';

test('层级介绍去除重复材质和孤立连接句', () => {
  const facts = createEmptyLevelFacts('level-c-370', '泳池房');
  facts.space = ['灰白色的无限泳池房'];
  facts.materials = ['混凝土', '混凝土', '瓷砖'];
  facts.sensoryRules = ['温热水体上方有薄雾'];
  facts.anomalies = ['尽管这里没有探索价值', '通道会出现异常规整的重复'];
  facts.playability = { playable: true, category: 'safe-haven' };

  const intro = compileLevelIntro(facts);
  assert.match(intro, /混凝土、瓷砖/u);
  assert.doesNotMatch(intro, /混凝土、混凝土/u);
  assert.doesNotMatch(intro, /尽管这里/u);
  assert.match(intro, /异常规整的重复/u);
});
