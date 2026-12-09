import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAICliches, generateClicheReport } from '../server/cliche-detector.js';
import { validateSimplifiedSceneQuality } from '../server/narrative/simplified-quality.js';

test('否定危险和主观不安不是客观敌意，不按五个固定层号判为high', () => {
  const text = '没有危险，没有威胁，也没有什么恐怖的东西。我不安的只是，若这已经算是安全，我怎么还会觉得诡异。';
  for (const slug of ['level-828', 'level-283', 'level-c-770', 'level-0']) {
    const result = detectAICliches(text, slug);
    assert.equal(result.severity, 'none', slug);
    assert.equal(result.count, 0, slug);
    assert.equal(result.editorialHints[0].kind, 'emotion-word-density');
    assert.equal(result.editorialHints[0].factualVerdict, false);
    assert.equal(result.editorialHints[0].literaryVerdict, false);
    assert.match(generateClicheReport(result), /仅供编辑参考/u);
  }
});

test('情绪提示不是事实豁免，来源无实体时当前怪物断言仍被拒绝', () => {
  const result = validateSimplifiedSceneQuality({ narrative: '一个怪物从墙角跑出来，开始追逐我。',
    situation: '墙角有怪物。' }, { sceneCard: { levelSlug: 'level-828', action: '观察',
      levelFacts: { allowedFacts: ['房间里有柔软的枕头。'], entityPolicy: 'none-documented' } } });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(issue => issue.code === 'safe_level_forced_threat'));
});
