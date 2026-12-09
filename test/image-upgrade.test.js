import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSceneImageUpgrade, persistSceneImageUpgrade } from '../src/image-upgrade.js';
import { sceneTextFingerprint, SCENE_IMAGE_QUALITY_VERSION, SCENE_IMAGE_CONTRACT_VERSION,
  sceneImageOperationId, hasCurrentImageCertificates } from '../src/content-contract.js';

const save = () => ({ runId: 'isolated-test', currentLevel: { slug: 'level-0' }, turnCount: 1,
  player: { hp: 87 }, currentScene: { narrative: '我看见黄色墙面。', situation: '一。二。三。',
    statusText: '已看清墙面', changed: [], imageContractVersion: 1,
    generationOperationId: 'original-text-turn', imageGenerationOperationId: 'old-image-id',
    sceneImages: [{ id: 'prior-image' }] } });
const images = (scene) => Array.from({ length: 3 }, (_, index) => ({ id: `image-${index}`, url: `/api/images/source/test-${index}`,
  promptSlot: index, assetHash: String(index+1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, semanticReviewRequired: false,
  visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'one-shared-scene',
  finalTextDigest: 'one-final-text', finalTextFingerprint: sceneTextFingerprint(scene) }));

test('后台补图只接收新证书且可以升级旧scene版本，不修改原save或重置operation', () => {
  const original = save(); const before = structuredClone(original); const result = images(original.currentScene);
  const next = prepareSceneImageUpgrade(original, result, { savedAt: 'test-time' });
  assert.deepEqual(original, before);
  assert.equal(next.currentScene.imageContractVersion, SCENE_IMAGE_CONTRACT_VERSION);
  assert.equal(next.currentScene.generationOperationId, 'original-text-turn');
  assert.equal(next.currentScene.imageGenerationOperationId, 'old-image-id');
  assert.equal(sceneImageOperationId(next.currentScene), 'original-text-turn');
  assert.deepEqual(next.player, original.player);
  assert.deepEqual(next.currentScene.sceneImages, result);
  assert.equal(next.lastSavedAt, 'test-time');
});

test('存储被拒绝时不发布；同一批证书可仅重试保存', () => {
  const original = save(); const before = structuredClone(original); const frames = images(original.currentScene);
  for (const write of [() => false, () => { throw Error('quota'); }]) {
    assert.throws(() => persistSceneImageUpgrade(original, frames, write), { code: 'IMAGE_UPGRADE_STORAGE_FAILED' });
    assert.deepEqual(original, before);
  }
  assert.deepEqual(persistSceneImageUpgrade(original, frames, () => true).currentScene.sceneImages, frames);
});

test('三张数量足够但OCR前旧证书、混合正文、缺证书或四图均不能覆盖原图与进度', () => {
  const original = save(); const before = structuredClone(original);
  for (const change of [
    (result) => { result[0].qualityVersion = 'pixel-person-joint-original-v15'; },
    (result) => { result[1].finalTextDigest = 'another-turn'; },
    (result) => { delete result[2].semanticContractDigest; },
    (result) => { result.push({ ...result[0], id: 'fourth' }); },
  ]) {
    const result = images(original.currentScene); change(result);
    assert.equal(hasCurrentImageCertificates(result, original.currentScene), false);
    assert.throws(() => prepareSceneImageUpgrade(original, result), { code: 'IMAGE_UPGRADE_CERTIFICATE_REJECTED', retryable: false });
    assert.deepEqual(original, before);
  }
});

test('请求后正文/摘要改变，旧回包不能写回；只更新介绍不错误拒绝', () => {
  const original = save(); const result = images(original.currentScene);
  for (const field of ['narrative', 'situation', 'statusText']) {
    const changed = { ...original, currentScene: { ...original.currentScene, [field]: '新正文相关内容。' } };
    assert.throws(() => prepareSceneImageUpgrade(changed, result), { code: 'IMAGE_UPGRADE_CERTIFICATE_REJECTED' });
  }
  const introOnly = { ...original, currentScene: { ...original.currentScene, levelIntro: ['新的真实介绍。'] } };
  assert.equal(prepareSceneImageUpgrade(introOnly, result).currentScene.sceneImages.length, 3);
  assert.equal(sceneImageOperationId({ imageGenerationOperationId: 'stable-legacy' }), 'stable-legacy');
});
