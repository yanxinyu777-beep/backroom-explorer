import crypto from 'node:crypto';
import { SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../../src/content-contract.js';
import { verifyJourneyNarrativeBindings } from '../narrative/journey-occurrence.js';
import { assertSourceImageRouteIntegrity, createSourceRouteReviewGroups,
  verifySourceRouteFramePixels } from './source-image-route.js';
import { buildCurrentSceneFinalText, buildImageSemanticContract, currentSceneTextDigest } from './semantic-gate.js';
import { checkImageQuality } from './quality-filter.js';
import { storeSourceOriginalAsset } from '../source-original-assets.js';
import { reviewSourceItineraryImageSet, SOURCE_ITINERARY_REVIEW_VERSION,
  parseSourceItineraryVisualReview } from './scene-visual-review.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const normalize = (value) => String(value ?? '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
const rangeOf = (value) => value?.span ?? value?.narrativeBinding ?? value;
function fail(code, details = {}) {
  throw Object.assign(new Error(code), { code, retryable: false, stage: 'source-itinerary-images', ...details });
}

function validateOriginalBinding(received, actual) {
  if (received?.nodeId !== actual?.nodeId || normalize(received.narrativeText) !== normalize(actual.narrativeText)
    || received.routeDigest !== actual.routeDigest || received.finalTextDigest !== actual.finalTextDigest
    || received.narrativeDigest && received.narrativeDigest !== actual.narrativeDigest) fail('SOURCE_ITINERARY_STALE_NARRATIVE_BINDING');
  const supplied = rangeOf(received); const verified = rangeOf(actual);
  for (const key of ['start', 'end', 'paragraphStart', 'paragraphEnd']) {
    if (supplied?.[key] !== undefined && supplied[key] !== verified?.[key]) fail('SOURCE_ITINERARY_STALE_NARRATIVE_RANGE');
  }
}

/** Server-only, explicit opt-in: call with a route settled before prose, the
 * final unmodified scene, and the verifier's three node/two transition records.
 * loadAsset is an internal source reader, never a client-supplied URL/path.
 *
 * Actual originals are rechecked even if a previous turn used one of them.
 * The local person detector can reuse unchanged pixels, but route/text/vision
 * authority is earned for the new final draft. Failures cannot select another
 * route or return a partially approved set. No game state is changed here. */
export async function verifySourceItineraryImageSet({ route, finalScene, finalText,
  finalTextDigest, narrativeNodeBindings, currentEvidenceByNode, completedTransitions,
  loadAsset, signal } = {}, { qualityCheck = checkImageQuality,
  reviewer = reviewSourceItineraryImageSet, storeAsset = storeSourceOriginalAsset } = {}) {
  signal?.throwIfAborted?.();
  assertSourceImageRouteIntegrity(route);
  if (!finalScene || typeof finalScene.narrative !== 'string' || !finalScene.narrative.trim()
    || typeof loadAsset !== 'function') fail('SOURCE_ITINERARY_FINAL_INPUT_MISSING');
  const canonicalFinalText = buildCurrentSceneFinalText(finalScene);
  const canonicalDigest = currentSceneTextDigest(finalScene);
  if (normalize(finalText) !== canonicalFinalText || finalTextDigest !== canonicalDigest) fail('SOURCE_ITINERARY_FINAL_TEXT_MISMATCH');
  // This first validates all supplied source/route/fact/occurrence certificates.
  // It is not sufficient by itself: the actual final body is checked below.
  createSourceRouteReviewGroups(route, { narrativeNodeBindings, currentEvidenceByNode,
    completedTransitions, finalTextDigest });
  const verifiedNarrative = verifyJourneyNarrativeBindings({ route, finalScene,
    nodeRanges: narrativeNodeBindings.map((binding) => ({ nodeId: binding.nodeId, ...rangeOf(binding) })),
    transitionRanges: completedTransitions.map((edge) => ({ fromNodeId: edge.fromNodeId,
      toNodeId: edge.toNodeId, ...rangeOf(edge) })),
  });
  if (verifiedNarrative.valid !== true) fail('SOURCE_ITINERARY_NARRATIVE_OCCURRENCE_REJECTED', {
    issues: verifiedNarrative.errors ?? [] });
  if (verifiedNarrative.finalTextDigest !== canonicalDigest) fail('SOURCE_ITINERARY_VERIFIER_DIGEST_MISMATCH');
  verifiedNarrative.narrativeNodeBindings.forEach((binding, index) => validateOriginalBinding(narrativeNodeBindings[index], binding));
  for (const step of route.steps) {
    const supplied = currentEvidenceByNode[step.nodeId];
    const verified = verifiedNarrative.currentEvidenceByNode[step.nodeId];
    if (normalize(supplied?.text) !== normalize(verified?.text)
      || [...(supplied?.confirmedFactIds ?? [])].sort().join('\n') !== [...(verified?.confirmedFactIds ?? [])].sort().join('\n')) {
      fail('SOURCE_ITINERARY_STALE_NODE_EVIDENCE');
    }
  }
  const reviewPlan = createSourceRouteReviewGroups(route, { ...verifiedNarrative, finalTextDigest: canonicalDigest });
  const buffers = []; const qualities = []; const semanticContracts = [];
  for (const [index, step] of route.steps.entries()) {
    signal?.throwIfAborted?.();
    const asset = await loadAsset(step);
    const buffer = Buffer.isBuffer(asset) ? asset : asset?.buffer;
    const acquisition = await verifySourceRouteFramePixels({ ...step, assetBuffer: buffer,
      width: step.acquisition.width, height: step.acquisition.height }, route.sourceIdentity);
    if (acquisition.assetHash !== step.assetHash) fail('SOURCE_ITINERARY_ORIGINAL_CHANGED');
    const group = reviewPlan.groups[index];
    const contract = buildImageSemanticContract({ levelSlug: route.sourceIdentity.levelSlug,
      narrative: group.narrativeText, currentEvidence: group.evidenceText,
      sourceEvidence: group.localFacts.map((fact) => fact.text).join('；') });
    const quality = await qualityCheck(buffer, { minWidth: 1024, minHeight: 932,
      checkText: true, semanticReview: 'joint', personPolicy: 'forbid', signal,
      visualSpec: { evidenceText: `${group.evidenceText}；${group.localFacts.map((fact) => fact.text).join('；')}`,
        evidenceDigest: hash(group.evidenceText), semanticContract: contract } });
    signal?.throwIfAborted?.();
    if (quality?.valid !== true || !Number.isFinite(quality.score) || quality.score < 80
      || quality.issues?.length > 0 || quality.metrics?.pixelAnalysisAvailable !== true
      || quality.metrics.hasText !== false || quality.metrics.width !== acquisition.width
      || quality.metrics.height !== acquisition.height
      || !Array.isArray(quality.metrics.personDetection?.people)
      || quality.metrics.personDetection.people.length !== 0) fail('SOURCE_ITINERARY_PIXEL_QUALITY_REJECTED', {
      nodeId: step.nodeId, slot: index, issues: quality?.issues ?? ['missing_pixel_person_or_overlay_evidence'] });
    buffers.push(buffer); qualities.push(quality); semanticContracts.push(contract);
  }
  const generationLabels = qualities.map((quality) => quality.metrics.generationLabelEvidence ?? null);
  const reviewed = await reviewer(buffers, { reviewPlan, finalText: canonicalFinalText, signal, generationLabels });
  signal?.throwIfAborted?.();
  // A bound, negative independent observation may stop before a full route
  // verdict exists. Do not misreport this known source conflict as a stale
  // certificate (or require invented positive core/route checks to reject).
  if (reviewed?.valid === false && reviewed.grantsQualityApproval === false
    && Array.isArray(reviewed.images) && Array.isArray(reviewed.setIssues)) {
    const issues = [...reviewed.setIssues, ...reviewed.images.flatMap((image) => image.issues ?? [])];
    if (issues.length) fail('SOURCE_ITINERARY_SEMANTIC_REJECTED', { issues: issues.slice(0, 12) });
  }
  if (reviewed?.routeDigest !== route.digest || reviewed.finalTextDigest !== canonicalDigest
    || reviewed.version !== SOURCE_ITINERARY_REVIEW_VERSION || reviewed.mode !== 'source-itinerary') {
    fail('SOURCE_ITINERARY_REVIEW_STALE');
  }
  // Validate complete verdict records even when a custom internal reviewer is
  // used. Its optimistic valid:true must not bypass per-node/core/route checks.
  const review = parseSourceItineraryVisualReview(JSON.stringify(reviewed), reviewPlan, { generationLabels });
  if (!review.valid) fail('SOURCE_ITINERARY_SEMANTIC_REJECTED', {
    issues: [...review.setIssues, ...review.images.flatMap((image) => image.issues)].slice(0, 12) });
  // Store only after the complete set earns pixel and semantic approval.
  // Serve these exact reviewed bytes by hash: a later source refresh cannot
  // change the picture behind this turn's quality/route/text certificates.
  const storedAssets = [];
  for (const [index, step] of route.steps.entries()) {
    signal?.throwIfAborted?.();
    const stored = await storeAsset(buffers[index], { assetHash: step.assetHash });
    if (stored?.assetHash !== step.assetHash || stored.url !== `/api/images/source/${step.assetHash}`
      || stored.originalPixelsVerified !== true) fail('SOURCE_ITINERARY_IMMUTABLE_ASSET_REJECTED');
    storedAssets.push(stored);
  }
  signal?.throwIfAborted?.();
  const wholeContractDigest = hash(JSON.stringify({ version: SOURCE_ITINERARY_REVIEW_VERSION,
    routeDigest: route.digest, finalTextDigest: canonicalDigest, narrativeDigest: verifiedNarrative.narrativeDigest,
    groups: reviewPlan.groups.map((group) => ({ nodeId: group.nodeId, assetHash: group.assetHash,
      evidenceText: group.evidenceText, coreFactIds: group.coreFactIds })) })).slice(0, 24);
  const fingerprint = sceneTextFingerprint(finalScene);
  const images = route.steps.map((step, index) => {
    const binding = verifiedNarrative.narrativeNodeBindings[index];
    const span = rangeOf(binding);
    return { id: `${route.routeId}:${step.nodeId}:${step.assetHash.slice(0, 16)}`,
      source: 'wiki', rawUrl: step.sourceUrl, url: storedAssets[index].url,
      caption: `${['起点', '途中', '终点'][index]}：${step.programSettled.positionText}`, promptSlot: index,
      mode: 'source-itinerary', nodeId: step.nodeId, routeId: route.routeId, routeDigest: route.digest,
      frameId: step.frameId, assetHash: step.assetHash, originalPixelsVerified: true,
      width: step.acquisition.width, height: step.acquisition.height,
      qualityVerified: true, qualityScore: qualities[index].score, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
      generationLabelEvidence: generationLabels[index],
      perceptualHash: qualities[index].metrics.perceptualHash,
      semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed',
      visualReviewMode: 'source-itinerary', visualReviewVersion: SOURCE_ITINERARY_REVIEW_VERSION,
      semanticContractDigest: wholeContractDigest, nodeSemanticContractDigest: semanticContracts[index].digest,
      finalTextDigest: canonicalDigest, finalTextFingerprint: fingerprint,
      narrativeDigest: verifiedNarrative.narrativeDigest,
      narrativeBinding: { start: span.start, end: span.end, paragraphStart: span.paragraphStart,
        paragraphEnd: span.paragraphEnd, nodeId: step.nodeId },
      credit: structuredClone(step.credit), sourceIdentity: structuredClone(route.sourceIdentity) };
  });
  return { mode: 'source-itinerary', valid: true, images, routeId: route.routeId, routeDigest: route.digest,
    finalTextDigest: canonicalDigest, narrativeDigest: verifiedNarrative.narrativeDigest,
    semanticContractDigest: wholeContractDigest, sceneQualified: true, visualReviewVersion: SOURCE_ITINERARY_REVIEW_VERSION };
}
