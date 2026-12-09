import test from 'node:test';
import assert from 'node:assert/strict';
import { selectSceneSource } from './scene-source.js';
import { normalizeRuntimeLevel, getStableLevelIntro } from './level-enhancer.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';

test('区域事实、材质、行动、正文一致隔离，保留原始资料', () => {
  const level = {
    slug: 'level-test',
    blocks: [
      '青区的地面是绿色草地。青区的天空被白云覆盖。',
      '河流沿草地延伸，水面平静。',
      '赤区的地面由瓷砖铺成。赤区的温度很高。',
      '瓷砖之间有滚烫的管道。',
    ],
    levelIntro: ['以前的错误介绍'],
  };
  const original = structuredClone(level);
  const normalized = normalizeRuntimeLevel(level);
  assert.equal(normalized.sceneScope.active, '青区');
  assert.deepEqual(normalized.blocks, original.blocks);
  assert.deepEqual(level, original);
  assert.doesNotMatch(normalized.levelIntro.join(''), /赤区|瓷砖|滚烫|管道/u);
  assert.doesNotMatch(normalized.openingActions.join(''), /瓷砖|管道/u);
  const card = buildSceneCardFromContext({level: normalized, actionText:'观察草地',context:{},turnContract:{}});
  assert.doesNotMatch(card.levelFacts.allowedFacts.join(''), /赤区|瓷砖|滚烫|管道/u);
  assert.deepEqual(getStableLevelIntro(normalized), normalized.levelIntro);
});

test('区域选择稳定；只有一个地名不会误删普通来源', () => {
  const source = { summary:['白色走廊的地面是瓷砖。'], blocks:['房间内部很安静。'] };
  assert.deepEqual(selectSceneSource(source), {...source,scope:null});
});
