import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rebindPreviousSceneImages } from './rebind-previous-scene.js';
import { SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint, hasCurrentImageCertificates } from '../../src/content-contract.js';
function fixture() {
  const previous = { narrative: '原先的空房间。' };
  previous.sceneImages = [0, 1, 2].map((index) => ({ id: String(index), url:'/fixture/'+index, promptSlot:index,
    assetHash:createHash('sha256').update(String(index)).digest('hex'), source: 'generated', qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityScore: 100, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'old', finalTextDigest: 'old', finalTextFingerprint: sceneTextFingerprint(previous) }));
  const next = { narrative: '同一房间搜索，未获得补给。' }; const contract = { evidencePresent: true, digest: 'new-facts', finalTextDigest: 'new-body', finalTextFingerprint: sceneTextFingerprint(next) };
  return { previous, next, specs: [0, 1, 2].map(() => ({ evidenceText: '同一空房间', semanticContract: contract })) };
}
test('原三图须重走本地与新正文联合检查，不直接改旧证书，不改原存档', async () => {
  const { previous, next, specs } = fixture(); const before = structuredClone(previous); let local = 0; let joint = 0; const hashes = ['0000000000000000', 'ffffffffffffffff', 'ffff000000000000'];
  const result = await rebindPreviousSceneImages(previous, { visualSpecs: specs, evidence: '同一空房间', finalText: next.narrative, loadAsset: async (image) => ({ buffer: Buffer.from(image.id) }), qualityCheck: async (buffer) => { local++; return { valid: true, score: 100, metrics: { perceptualHash: hashes[Number(buffer.toString().at(-1))] } }; }, reviewer: async (_buffers, options) => { joint++; assert.equal(options.finalText, next.narrative); return { valid: true, setIssues: [], images: [] }; } });
  assert.equal(local, 3); assert.equal(joint, 1); assert.equal(result.length, 3); assert.ok(hasCurrentImageCertificates(result, next));
  assert.equal(hasCurrentImageCertificates(result, previous), false); assert.deepEqual(previous, before);
});
test('新场景不匹配、本地坏图、数量不足及旧行程三图不可复用，原图不改', async () => {
  const { previous, specs } = fixture(); const original = structuredClone(previous); const loadAsset = async (image) => ({ buffer: Buffer.from(image.id) }); const qualityCheck = async () => ({ valid: true, score: 100, metrics: {} });
  assert.deepEqual(await rebindPreviousSceneImages(previous, { visualSpecs: specs, evidence: '新场景', loadAsset, qualityCheck, reviewer: async () => ({ valid: false, setIssues: ['场景已变'], images: [] }) }), []);
  assert.deepEqual(previous, original);
  for (const images of [previous.sceneImages.slice(0, 2), previous.sceneImages.map((image) => ({ ...image, mode: 'source-itinerary' }))]) assert.deepEqual(await rebindPreviousSceneImages({ ...previous, sceneImages: images }, { visualSpecs: specs, loadAsset: async () => assert.fail('Do not load incomplete/itinerary sets') }), []);
  assert.deepEqual(await rebindPreviousSceneImages(previous, { visualSpecs: specs, loadAsset, qualityCheck: async () => ({ valid: false, score: 100, metrics: {} }), reviewer: async () => assert.fail('No review of bad local pixels') }), []);
});

test('一个旧镜头坏了保留另外两张候选原图与真实槽位，但不授予两图显示证书', async () => {
  const { previous, specs, next } = fixture(); const before = structuredClone(previous); const rejected = [];
  const result = await rebindPreviousSceneImages(previous, { retainCandidates: true, visualSpecs: specs,
    loadAsset: async (image) => ({ buffer: Buffer.from(image.id) }),
    qualityCheck: async (buffer) => ({ valid: buffer.toString() !== '1', score: 100,
      issues: buffer.toString() === '1' ? ['physical_geometry_uncertain'] : [], metrics: {} }),
    onRejected: (_, index, issues) => rejected.push({ index, issues }),
    reviewer: () => assert.fail('Two candidates are not a complete review set') });
  assert.deepEqual(result.map((image) => image.promptSlot), [0, 2]);
  assert.ok(result.every((image) => image.semanticReviewRequired && image.visualReviewStatus === 'candidate-awaiting-joint-review'));
  assert.equal(hasCurrentImageCertificates(result, next), false); assert.deepEqual(previous, before);
  assert.deepEqual(rejected, [{ index: 1, issues: ['physical_geometry_uncertain'] }]);
});

test('同一图片URL在本地检验和联合检验之间变了字节，不能拿前一次证书发布',async()=>{
  const {previous,specs,next}=fixture();let loads=0,reviewCalls=0;
  await assert.rejects(rebindPreviousSceneImages(previous,{visualSpecs:specs, evidence:'同一房间',finalText:next.narrative,
    loadAsset:async img=>({buffer:Buffer.from(++loads<=3 ? img.id : 'changed-'+img.id)}),
    qualityCheck:async()=>({valid:true,score:100,metrics:{}}),reviewer:async()=>{reviewCalls++;return {valid:true};}}),
    {code:'IMAGE_PIPELINE_INTERRUPTED'});
  assert.equal(reviewCalls,0);
});
