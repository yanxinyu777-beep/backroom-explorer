import assert from 'node:assert/strict';
import test from 'node:test';
import { createProvidedSourceMaterial, mergeProvidedMaterialHistory, previouslyProvidedMaterial,
  prioritizeUnprovidedMaterials } from './provided-material.js';

const level = { slug: 'level-fixture', loreSource: { url: 'https://source.example/level-fixture', version: 'archive-v1' } };

test('提供过的素材不变成发现，跨源/换层/版本隔离且不含正文', () => {
  const material = createProvidedSourceMaterial(level, ['墙面铺白瓷砖。']);
  assert.equal(material.discoveries, undefined);
  assert.equal(material.narrative, undefined);
  assert.ok(!JSON.stringify(material).includes('白瓷砖'));
  assert.equal(previouslyProvidedMaterial(level, [material])('墙面铺白瓷砖。'), true);
  for (const alternate of [
    { ...level, slug: 'level-other' },
    { ...level, loreSource: { ...level.loreSource, url: 'https://other.example/level-fixture' } },
    { ...level, loreSource: { ...level.loreSource, version: 'archive-v2' } },
  ]) assert.equal(previouslyProvidedMaterial(alternate, [material])('墙面铺白瓷砖。'), false);
});

test('相同事实只归一标点，温水不等同新增不冷不热谓词，范围/条件/属性不串作已提供', () => {
  const material = createProvidedSourceMaterial(level, ['各处的水不冷不热，表面有轻微起伏。']);
  const known = previouslyProvidedMaterial(level, [material]);
  assert.equal(known('各处的水不冷不热, 表面有轻微起伏。'), true);
  assert.equal(known('这里均流淌着微波起伏的温水。'), false);
  assert.equal(known('房间的水不冷不热，表面有轻微起伏。'), false);
  assert.equal(known('水温恒定为十度。'), false);
  assert.equal(known('只有灯亮时，水温不冷不热。'), false);
});

test('优先新素材但保留旧事实，历史有界且不累计别源状态', () => {
  const facts = ['墙面铺白瓷砖。', '阶梯通向水底。'];
  const material = createProvidedSourceMaterial(level, [facts[0]]);
  assert.deepEqual(prioritizeUnprovidedMaterials(facts, level, [material]), [facts[1], facts[0]]);
  assert.deepEqual(facts, ['墙面铺白瓷砖。', '阶梯通向水底。']);
  const history = mergeProvidedMaterialHistory(level, Array(100).fill(material), material);
  assert.equal(history.length, 6);
  assert.ok(history.every(({ factDigests }) => factDigests.length <= 64));
});
