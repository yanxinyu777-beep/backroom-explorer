import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';
import sharp from 'sharp';
import { verifySourceItineraryImageSet } from '../images.js';
import { compileSourceImageRoute } from './source-image-route.js';
import { verifyJourneyNarrativeBindings } from '../narrative/journey-occurrence.js';
import { buildCurrentSceneFinalText } from './semantic-gate.js';
import { checkImageQuality } from './quality-filter.js';
import { parseSourceItineraryVisualReview } from './scene-visual-review.js';
import { hasCurrentImageCertificates } from '../../src/content-contract.js';
import { imageParagraphSlots, readSourceImageCredit } from '../../src/image-credit.js';
import { isTrustedOfficialSceneSet } from './verified-candidates.js';

// Explicit offline synthetic protocol fixtures. The fake source facts and
// stubbed person/vision responses are not real image or literary acceptance.
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const identity = { sourceId: 'offline-image-fixture', canon: 'fixture', levelSlug: 'fixture-level',
  sourcePage: 'https://example.test/fixture', archiveVersion: 'fixture-v1' };
const positions = ['入口走廊', '给定走道', '圆拱终点'];
const facts = [['圆柱形结构立在水中', '墙面上有矩形亮斑'],
  ['两侧有深色扶手', '右侧是一片曲面墙'], ['前方是圆形拱洞', '左侧有露出的台阶']];
const buffers = await Promise.all([0, 1, 2].map((index) => sharp({ create: { width: 1024, height: 1024,
  channels: 3, background: { r: 70 + index * 35, g: 100, b: 120 } } }).png().toBuffer()));

async function fixture({ order = [0, 1, 2], operationId = 'fixture-turn-one' } = {}) {
  const text = '测试房间与走廊相连。';
  const ref = { id: 'fixture-connection', text, textDigest: hash(text), sourceIdentity: identity,
    scope: 'general-layout', permitsLocalInstantiation: true };
  const frames = buffers.map((assetBuffer, index) => {
    const nodeId = `node-${index}`; const assetHash = hash(assetBuffer);
    const sourceUrl = `https://example.test/original-${index}.png`;
    return { frameId: `frame-${index}`, nodeId, sourceIdentity: identity, assetBuffer, assetHash, sourceUrl,
      width: 1024, height: 1024,
      localFacts: facts[index].map((value, factIndex) => ({ id: `fact-${index}-${factIndex}`, text: value,
        authority: 'source-image-observation', observationStatus: 'confirmed', regionId: nodeId,
        imageHash: assetHash, sourceIdentity: identity })), coreFactIds: [`fact-${index}-0`, `fact-${index}-1`],
      sourceFactRefs: [ref], knowledgeRules: [], unconfirmedProperties: ['水深'],
      programSettled: { status: 'settled', authorized: true, positionText: positions[index] },
      credit: { imageLicenseVerified: true, permissionScope: 'this-image', sourcePage: identity.sourcePage,
        imageUrl: sourceUrl, creator: 'offline fixture', creatorLink: 'https://example.test/creator', license: 'fixture-only',
        licenseUrl: 'https://example.test/license', sourceStatement: 'synthetic offline fixture', modifications: '未修改原始像素' } };
  });
  const chosen = order.map((index) => frames[index]);
  const route = await compileSourceImageRoute({ sourceIdentity: identity, actionAuthority: { canTraverseLocalRoute: true,
    matchedCurrentNode: true }, currentNodeId: chosen[0].nodeId, frames,
    selectedFrameIds: chosen.map((frame) => frame.frameId),
    routeEdges: [0, 1].map((index) => ({ fromNodeId: chosen[index].nodeId, toNodeId: chosen[index + 1].nodeId,
      authority: 'program-selected-compatible-layout', connectivityRefIds: [ref.id], passability: 'settled-safe',
      entersUnknownDeepWater: false, programSettled: { traversed: true },
      localInstanceAuthority: { kind: 'program-local-instance', scope: 'current-route', decisionId: `${operationId}-${index}`,
        sourceIdentity: identity, basisRefIds: [ref.id] } })), connectivityRefs: [ref], planningStage: 'before-prose', operationId });
  const paragraphs = order.flatMap((original, slot) => [
    `${slot === 0 ? '我站在' : '我终于走到'}${positions[original]}。${facts[original].join('，')}。`,
    ['我还抱着一点希望。', '那点希望变得沉重了。', '我把没说出口的话留给下一次。'][slot],
  ]);
  const finalScene = { narrative: paragraphs.join('\n\n'), situation: '协议夹具，不是假称合格小说。', statusText: '抵达给定终点', changed: ['已结算行程'] };
  const binding = verifyJourneyNarrativeBindings({ route, finalScene });
  assert.equal(binding.valid, true, JSON.stringify(binding.errors));
  return { route, finalScene, finalText: buildCurrentSceneFinalText(finalScene), ...binding,
    loadAsset: async (step) => ({ buffer: buffers[Number(step.nodeId.slice(5))] }) };
}

function goodVisualVerdict(reviewPlan) {
  return parseSourceItineraryVisualReview(JSON.stringify({
    images: reviewPlan.groups.map((group, index) => ({ index, observed: group.localFacts.map((fact) => fact.text).join('，'),
      counts: {}, issues: [], uncertain: false,
      checks: { personAbsent: true, watermarkAbsent: true, readableTextAbsent: true, nodeMatch: true, uncertain: false },
      factChecks: group.coreFactIds.map((factId) => ({ factId,
        observed: group.localFacts.find((fact) => fact.id === factId).text, matched: true, uncertain: false })),
    })), setIssues: [], routeCheck: { nodeOrder: reviewPlan.groups.map((group) => group.nodeId),
      completedTransitions: reviewPlan.continuity.transitions.map((edge) => ({ fromNodeId: edge.fromNodeId,
        toNodeId: edge.toNodeId, completed: true, uncertain: false })), uncertain: false, issues: [] },
  }), reviewPlan);
}
const qualityCheck = (buffer, options) => checkImageQuality(buffer, { ...options,
  personDetector: async () => ({ version: 'fixture-only-not-real-person-detection', people: [] }),
  textDetector: async (pixels, dimensions) => ({ version: NATIVE_TEXT_DETECTOR_VERSION, available: true, complete: true,
    assetHash: hash(pixels), width: dimensions.width, height: dimensions.height,
    scannedRegions: ['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
    watermarkDetected: false, hasReadableText: false, lines: [], watermarkLines: [], sceneText: [], textAbsenceCertified: false }),
});
const reviewer = async (_, { reviewPlan }) => goodVisualVerdict(reviewPlan);
const storeAsset = async (buffer, { assetHash }) => {
  assert.equal(hash(buffer), assetHash);
  return { assetHash, url: `/api/images/source/${assetHash}`, originalPixelsVerified: true };
};
const dependencies = { qualityCheck, reviewer, storeAsset };

test('opt-in整组原像素重新检查后绑定最终稿，兼容既有前端证书并提供真实段落范围和署名', async () => {
  const input = await fixture(); let reads = 0;
  const result = await verifySourceItineraryImageSet({ ...input, loadAsset: async (step) => { reads++; return input.loadAsset(step); } }, dependencies);
  assert.equal(result.valid, true); assert.equal(result.images.length, 3); assert.equal(reads, 3);
  assert.equal(hasCurrentImageCertificates(result.images, input.finalScene), true);
  assert.equal(hasCurrentImageCertificates(result.images, { ...input.finalScene, situation: '不同最终稿' }), false);
  assert.equal(isTrustedOfficialSceneSet(result.images), false);
  assert.deepEqual(imageParagraphSlots(result.images, 6), [0, 2, 4]);
  assert.ok(result.images.every((image) => image.originalPixelsVerified === true && image.width === 1024
    && image.height === 1024 && image.routeDigest === input.route.digest));
  for (const image of result.images) {
    assert.equal(image.assetHash, hash(buffers[Number(image.nodeId.slice(5))]));
    assert.equal(image.url, `/api/images/source/${image.assetHash}`);
    assert.equal(input.finalScene.narrative.slice(image.narrativeBinding.start, image.narrativeBinding.end),
      input.narrativeNodeBindings[image.promptSlot].narrativeText);
    assert.equal(readSourceImageCredit(image).creator, 'offline fixture');
  }
});

test('最终内容、节点取证及范围陈旧在读取图片之前失败', async () => {
  for (const edit of [
    (input) => { input.finalText = '不是对应最终稿'; },
    (input) => { input.finalTextDigest = 'f'.repeat(24); },
    (input) => { input.narrativeNodeBindings[1].span.start++; },
    (input) => { input.currentEvidenceByNode['node-1'].text = '借用其他节点的窗户和盆栽'; },
  ]) {
    const input = await fixture(); edit(input); let reads = 0;
    await assert.rejects(verifySourceItineraryImageSet({ ...input, loadAsset: async () => { reads++; } }, dependencies));
    assert.equal(reads, 0);
  }
});

test('客户声称已到达但实际最终正文没有完成移动时失败，不能靠旧occurrence布尔通过', async () => {
  const input = await fixture();
  input.finalScene.narrative = input.finalScene.narrative.replace('我终于走到给定走道。', '我打算走到给定走道。');
  input.finalText = buildCurrentSceneFinalText(input.finalScene);
  const digest = crypto.createHash('sha256').update(input.finalText).digest('hex').slice(0, 24);
  input.finalTextDigest = digest;
  for (const record of [...input.narrativeNodeBindings, ...Object.values(input.currentEvidenceByNode), ...input.completedTransitions]) record.finalTextDigest = digest;
  await assert.rejects(verifySourceItineraryImageSet(input, dependencies), { code: 'SOURCE_ITINERARY_NARRATIVE_OCCURRENCE_REJECTED' });
});

test('实际原像素hash变了不可沿用metadata证书，不返回两图或换低质候选', async () => {
  const input = await fixture(); let vision = 0;
  await assert.rejects(verifySourceItineraryImageSet({ ...input, loadAsset: async (step) =>
    ({ buffer: step.nodeId === 'node-1' ? buffers[0] : buffers[Number(step.nodeId.slice(5))] }) },
  { ...dependencies, reviewer: async () => { vision++; } }), { code: 'SOURCE_ROUTE_PIXEL_HASH_MISMATCH', retryable: false });
  assert.equal(vision, 0); assert.equal(input.route.status, 'planned-unreviewed');
});

test('缺人物检测、疑似文字、低质量分数或NaN不能用valid:true通过', async () => {
  for (const change of [
    (quality) => { delete quality.metrics.personDetection; },
    (quality) => { quality.metrics.personDetection.people = [{ score: 0.98 }]; },
    (quality) => { quality.metrics.hasText = true; },
    (quality) => { quality.metrics.pixelAnalysisAvailable = false; },
    (quality) => { quality.score = 79; },
    (quality) => { quality.score = NaN; },
  ]) {
    const input = await fixture(); let vision = 0;
    await assert.rejects(verifySourceItineraryImageSet(input, { qualityCheck: async (buffer, options) => {
      const quality = await qualityCheck(buffer, options); change(quality); return quality;
    }, reviewer: async () => { vision++; } }), { code: 'SOURCE_ITINERARY_PIXEL_QUALITY_REJECTED' });
    assert.equal(vision, 0);
  }
});

test('人物检测故障原样上抛，不生新图或假装没有人物', async () => {
  const input = await fixture();
  await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
    qualityCheck: async () => { throw Object.assign(new Error('fixture unavailable'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' }); },
  }), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
});

test('逐节点及整路线语义失败不接受单一乐观valid字段，陈旧review摘要也失败', async () => {
  for (const edit of [
    (review) => { review.images[0].factChecks[0].matched = false; },
    (review) => { review.images[2].checks.watermarkAbsent = false; },
    (review) => { review.routeCheck.completedTransitions[0].completed = false; },
  ]) {
    const input = await fixture();
    await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
      reviewer: async (_, { reviewPlan }) => { const review = goodVisualVerdict(reviewPlan); edit(review); review.valid = true; return review; },
    }), { code: 'SOURCE_ITINERARY_SEMANTIC_REJECTED' });
  }
  const input = await fixture();
  await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
    reviewer: async (_, { reviewPlan }) => ({ ...goodVisualVerdict(reviewPlan), finalTextDigest: 'c'.repeat(24) }),
  }), { code: 'SOURCE_ITINERARY_REVIEW_STALE' });
});

test('合法续回合可复用上回合终点原图作为起点，但质量及新稿路线均重新绑定', async () => {
  let checks = 0; let reviews = 0;
  const deps = { storeAsset, qualityCheck: async (...args) => { checks++; return qualityCheck(...args); },
    reviewer: async (...args) => { reviews++; return reviewer(...args); } };
  const first = await fixture(); const previous = await verifySourceItineraryImageSet(first, deps);
  const next = await fixture({ order: [2, 1, 0], operationId: 'fixture-turn-two' });
  const result = await verifySourceItineraryImageSet(next, deps);
  assert.equal(result.images[0].rawUrl, previous.images[2].rawUrl);
  assert.equal(result.images[0].assetHash, previous.images[2].assetHash);
  assert.notEqual(result.routeDigest, previous.routeDigest);
  assert.notEqual(result.finalTextDigest, previous.finalTextDigest);
  assert.notEqual(result.semanticContractDigest, previous.semanticContractDigest);
  assert.equal(checks, 6); assert.equal(reviews, 2);
  assert.equal(hasCurrentImageCertificates(previous.images, next.finalScene), false);
  assert.equal(hasCurrentImageCertificates(result.images, next.finalScene), true);
});

test('原像素只在三图全部审核成功后固化；语义拒绝、篡改存储返回值或写入失败不返回半组', async () => {
  const input = await fixture(); let stores = 0;
  await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
    storeAsset: async () => { stores++; assert.fail('Rejected semantic set must not be stored'); },
    reviewer: async (_, { reviewPlan }) => { const review = goodVisualVerdict(reviewPlan);
      review.images[0].checks.personAbsent = false; return review; },
  }), { code: 'SOURCE_ITINERARY_SEMANTIC_REJECTED' });
  assert.equal(stores, 0);
  await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
    storeAsset: async (buffer, options) => { stores++; const record = await storeAsset(buffer, options);
      return { ...record, url: '/api/images/proxy?target=https://example.test/replaced.png' }; },
  }), { code: 'SOURCE_ITINERARY_IMMUTABLE_ASSET_REJECTED' });
  assert.equal(stores, 1);
  let writes = 0;
  await assert.rejects(verifySourceItineraryImageSet(input, { ...dependencies,
    storeAsset: async (buffer, options) => { if (++writes === 2) throw new Error('fixture store unavailable');
      return storeAsset(buffer, options); },
  }), /fixture store unavailable/);
  assert.equal(writes, 2); assert.equal(input.route.status, 'planned-unreviewed');
});

test('取消或缺连接不启动读取和视觉请求，失败不修改封存路线', async () => {
  const input = await fixture(); const controller = new AbortController(); controller.abort(new Error('fixture cancel'));
  let reads = 0;
  await assert.rejects(verifySourceItineraryImageSet({ ...input, signal: controller.signal,
    loadAsset: async () => { reads++; } }, dependencies), /fixture cancel/);
  assert.equal(reads, 0);
  input.completedTransitions[0].occurred = false;
  await assert.rejects(verifySourceItineraryImageSet(input, dependencies), { code: 'SOURCE_ROUTE_TRANSITIONS_NOT_NARRATED' });
  assert.equal(input.route.status, 'planned-unreviewed');
});
