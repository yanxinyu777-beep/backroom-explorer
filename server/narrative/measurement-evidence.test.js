import test from 'node:test';
import assert from 'node:assert/strict';
import { unsupportedMeasurements } from './measurement-evidence.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('一点期待不是测量；有来源的建筑数量不是无依据精度', () => {
  const facts = ['九层神庙位于广场。七座黑塔沿河排开。'];
  assert.deepEqual(unsupportedMeasurements('一点期待，一点迟疑，一点光。九层神庙立在远处。七座黑塔沿河。', facts), []);
  assert.ok(unsupportedMeasurements('第六步，三分钟，两毫米，四十米，第五块。').length >= 5);
  assert.ok(unsupportedMeasurements('七座圆凳摆开。', facts).includes('七座'));
});

test('实体绝迹不等于实体威胁，但后一句真出现实体仍拒绝', () => {
  const context = { sceneCard: { levelFacts: { entityPolicy: 'none-documented', allowedFacts: [] } } };
  const check = (narrative) => validateSimplifiedSceneQuality({ narrative, situation: '' }, context).errors.some(({ code }) => code === 'safe_level_forced_threat');
  assert.equal(check('这里被称为实体绝迹。怪物没有出现。'), false);
  assert.equal(check('这里被称为实体绝迹。但实体从水中钻了出来。'), true);
});
