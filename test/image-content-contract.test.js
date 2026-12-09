import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCurrentImageCertificates, SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

const certified = i => ({ promptSlot: i, url: '/fixture/' + i, assetHash: String(i + 1).repeat(64),
  qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, visualReviewStatus: 'joint-reviewed', semanticReviewRequired: false, semanticContractDigest: 'scene-a', finalTextDigest: 'text-a' });

test('SSE直接返回三张新证书图片时不依赖客户端额外写版本号，不重复生成', () => {
  assert.equal(hasCurrentImageCertificates([0,1,2].map(certified)), true);
});

test('同一存档正文变更后不能沿用旧图，三张正文摘要也必须相同', () => {
  const scene = { narrative: '门已经关闭。', changed: ['铁门关闭'] };
  const images = [0,1,2].map(i => ({ ...certified(i), finalTextFingerprint: sceneTextFingerprint(scene) }));
  assert.equal(hasCurrentImageCertificates(images, scene), true);
  assert.equal(hasCurrentImageCertificates(images, { ...scene, narrative: '门已经打开。' }), false);
  images[2].finalTextDigest = 'another-text';
  assert.equal(hasCurrentImageCertificates(images, scene), false);
});

test('旧证书、缺失绑定、混合场景和不足三张均不能绕过升级检查', () => {
  assert.equal(hasCurrentImageCertificates([certified(0), certified(1)]), false);
  for (const patch of [{ qualityVerified: false }, { qualityVersion: 'old' }, { semanticReviewRequired: true }, { visualReviewStatus: undefined }, { semanticContractDigest: '' }, { semanticContractDigest: 'scene-b' }, { finalTextDigest: '' }]) {
    assert.equal(hasCurrentImageCertificates([certified(0), certified(1), { ...certified(2), ...patch }]), false);
  }
});

test('旧推测范围证书不静默升级为新版，判断不修改原图元数据', () => {
  const images = [0,1,2].map(i => ({ ...certified(i),
    qualityVersion: 'pixel-person-joint-original-ocr-v22-stop-and-current-source-scope' }));
  const before = structuredClone(images);
  assert.equal(hasCurrentImageCertificates(images), false);
  assert.deepEqual(images, before);
});
