import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSceneImages, buildStableGeneratedPromptSpecs, mergeVerifiedGeneratedScenePool,
  reviewCompletedSceneImages, SCENE_IMAGE_CACHE_VERSION } from '../backrooms.js';
import { verifyImageCandidates, SCENE_IMAGE_QUALITY_VERSION } from './verified-candidates.js';
import { SOURCE_SCENE_CANDIDATE_VERSION } from './source-scene-candidates.js';

const level = { slug: 'level-shot-slots-fixture', label: '镜头流程测试', gallery: [],
  summary: ['空房间里有洗手台，白色瓷砖在白光下泛光。'], blocks: [] };
const scene = (key) => ({ sceneKey: `unit:shot-slots:${key}`, runId: 'unit-shot-slots',
  narrative: '白光落在空房间的白色瓷砖和洗手台上。', actionText: '留在原地观察' });
const sourceImage = (index) => ({ source: 'wiki', id: `source-${index}`,
  rawUrl: `https://fixture.invalid/${index}.png`, sourceCandidateVersion: SOURCE_SCENE_CANDIDATE_VERSION });
const structuralDependencies = (sourceCount, qualityCheck) => ({
  sourceCandidates: async () => ({ candidates: Array.from({ length: sourceCount }, (_, index) => sourceImage(index)),
    heldIdentities: [], loadAsset: async ({ id }) => ({ buffer: Buffer.from(id) }) }),
  ensureDetector: async () => {},
  verifyCandidates: (candidates, options) => verifyImageCandidates(candidates, { ...options, qualityCheck }),
});
const accepted = (perceptualHash) => ({ valid: true, score: 100, metrics: { perceptualHash } });
const approvalFixture = (options) => {
  const specs = buildStableGeneratedPromptSpecs(level, { ...options, action: options.actionText });
  const digest = specs[0].visualSpec.semanticContract.digest;
  const binding = `${SCENE_IMAGE_CACHE_VERSION}|${options.sceneKey}|binding-${digest}`;
  const generated = (slot, perceptualHash) => ({ source: 'generated', id: `generated-${slot}`,
    promptSlot: slot, qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityScore: 100,
    semanticContractDigest: digest, perceptualHash, visualFocus: specs[slot].visualSpec.focusObject });
  return { specs, digest, binding, generated };
};

test('过滤不合格官方原图后，同一槽位的备选仍按实际核查镜头排序并进入终审', async () => {
  const options = scene('stable-source'); const { specs } = approvalFixture(options);
  const checked = new Map(); let reviewCalls = 0;
  const dependencies = structuralDependencies(4, async (buffer, { visualSpec }) => {
    const id = buffer.toString(); checked.set(id, [visualSpec.shot, visualSpec.focusObject]);
    return id === 'source-0' ? { valid: false, score: 0, issues: [] } : accepted();
  });
  const images = await buildSceneImages(level, options, { ...dependencies,
    generateImages: async () => assert.fail('a checked alternative already fills slot zero'),
    completedReview: (images, binding, evidence, signal, reviewOptions) =>
      reviewCompletedSceneImages(images, binding, evidence, signal, { ...reviewOptions,
        jointReview: async (reviewed) => {
          reviewCalls++;
          assert.deepEqual(reviewed.map((image) => image.id), ['source-3', 'source-1', 'source-2']);
          for (const image of reviewed) assert.deepEqual(checked.get(image.id), [image.promptSlot, image.visualFocus]);
          return { valid: true };
        } }),
  });
  assert.equal(reviewCalls, 1);
  assert.deepEqual(images.map((image) => image.visualFocus), specs.map((spec) => spec.visualSpec.focusObject));
  assert.ok(images.every((image) => image.visualReviewStatus === 'joint-reviewed'));
});

test('不同来源同一个槽位不算两张；只请求缺槽，失败不送终审，补齐后保留原两图', async () => {
  const options = scene('missing-slot'); const { digest, binding, generated } = approvalFixture(options);
  mergeVerifiedGeneratedScenePool(binding, [generated(0), generated(1)], digest);
  let generationCalls = 0; let reviewCalls = 0;
  const dependencies = { ...structuralDependencies(1, async () => accepted()),
    generateImages: async ({ promptSpecs }) => {
      generationCalls++;
      assert.deepEqual(promptSpecs.map((spec) => spec.slot), [2]);
      return [null];
    },
    completedReview: async (images) => { reviewCalls++; return images; },
  };
  await assert.rejects(buildSceneImages(level, options, dependencies), { code: 'SCENE_IMAGES_INCOMPLETE', verifiedCount: 2 });
  assert.equal(generationCalls, 1); assert.equal(reviewCalls, 0);
  mergeVerifiedGeneratedScenePool(binding, [generated(2)], digest);
  const images = await buildSceneImages(level, options, dependencies);
  assert.equal(generationCalls, 1); assert.equal(reviewCalls, 1);
  assert.deepEqual(images.map((image) => [image.promptSlot, image.id]), [[0, 'generated-0'], [1, 'generated-1'], [2, 'generated-2']]);
});

test('跨来源重复像素不占两个镜头；只能换用该镜头实际核查过的备选', async () => {
  const options = scene('cross-source-duplicate'); const { digest, binding, generated } = approvalFixture(options);
  const repeated = '0000000000000000';
  mergeVerifiedGeneratedScenePool(binding, [generated(0, repeated), generated(2, 'ffffffffffffffff')], digest);
  const images = await buildSceneImages(level, options, {
    ...structuralDependencies(2, async (buffer) => accepted(buffer.toString() === 'source-1' ? repeated : 'aaaaaaaaaaaaaaaa')),
    generateImages: async () => assert.fail('three slots can be filled without a new original'),
    completedReview: async (images) => images,
  });
  assert.deepEqual(images.map((image) => [image.promptSlot, image.id]), [[0, 'source-0'], [1, 'source-1'], [2, 'generated-2']]);
});
