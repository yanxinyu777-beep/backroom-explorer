import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { reviewCompletedSceneImages } from './backrooms.js';
import { SCENE_IMAGE_QUALITY_VERSION, isTrustedOfficialSceneSet } from './images/verified-candidates.js';

test('official gallery joint-reviewed metadata never skips current original-pixel review', async () => {
  const images = [0, 1, 2].map((index) => ({ source: 'wiki', id: `official-${index}`,
    rawUrl: `https://backrooms-wiki-cn.wdfiles.com/local--files/test/${index}.png`,
    qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityScore: 100,
    semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'old-optimistic-metadata' }));
  assert.equal(isTrustedOfficialSceneSet(images), true);
  let calls = 0;
  const binding = { levelSlug: 'protocol-fixture', sceneKey: crypto.randomUUID(), semanticContractDigest: crypto.randomUUID() };
  await assert.rejects(reviewCompletedSceneImages(images, binding, '封闭白瓷砖房间', undefined, {
    loadAsset: () => assert.fail('Protocol boundary fixture does not load a real photo'),
    jointReview: async (actual, { evidence }) => {
      calls++; assert.strictEqual(actual, images); assert.equal(evidence, '封闭白瓷砖房间');
      return { valid: false, rejected: [images[0]], issues: ['独立观测到无依据窗户'],
        rejections: [{ image: images[0], issues: ['独立观测到无依据窗户'] }] };
    },
  }), { code: 'SCENE_IMAGES_INCOMPLETE' });
  assert.equal(calls, 1);
  assert.ok(images.every((image) => image.semanticContractDigest === 'old-optimistic-metadata'));
});
