import { createHash } from 'node:crypto';
import { checkImageQuality, hammingDistance } from './quality-filter.js';
import { reviewSceneImageSet, reviewPixelGroundedSceneImageSet, validateStoredSceneReview, replayStoredReviewProtocol, preserveStoredProtocolRejections,
  VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from './scene-visual-review.js';
import { PIXEL_OBSERVATION_VERSION, readRetainedSourceFraming, retainIndividualPixelObservations, inspectPixelPresenceAmendments,
  canCompletePendingPresenceReview, pendingPresenceReviewError } from './scene-visual-review.js';
import { pixelObservationAmendmentStore } from './pixel-observation-amendments.js';
import { pixelObservationStore } from './pixel-observation-store.js';
import { retainedReviewStore } from './retained-review-store.js';
import { currentGenerationBudget } from '../generation-budget.js';
import { pixelQualityHoldStore, pixelQualityHoldIssues } from './pixel-quality-holds.js';
import { assessWhiteSurfaceConsistency } from './white-surface-consistency.js';
import { interruptedImagePipeline } from './scene-image-slots.js';
import {shotForOriginalHash,originalPhotoHold} from './source-shot-observations.js';
import {observedStationarySlots} from './stationary-source-selection.js';

export { SCENE_IMAGE_QUALITY_VERSION } from '../../src/content-contract.js';
import { SCENE_IMAGE_QUALITY_VERSION } from '../../src/content-contract.js';

export function isTrustedOfficialSceneSet(images) {
  return Array.isArray(images) && images.length === 3
    && images.every((image) => image?.source === 'wiki'
      && image.mode !== 'source-itinerary' && image.visualReviewMode !== 'source-itinerary'
      && image.qualityVerified
      && image.qualityVersion === SCENE_IMAGE_QUALITY_VERSION
      && image.qualityScore >= 80
      && image.semanticReviewRequired !== true
      && image.visualReviewStatus === 'joint-reviewed'
      && Boolean(image.rawUrl)
      && Boolean(image.semanticContractDigest)
      && image.semanticContractDigest === images[0].semanticContractDigest);
}

/** Official galleries and local packs must earn the same current-scene
 * certificate as generated pixels. Prior metadata is never a bypass. */
export async function verifyImageCandidates(candidates, {
  loadAsset, visualSpecs = [], signal, qualityCheck = checkImageQuality, limit = 3, onRejected,
} = {}) {
  const results = await Promise.all((candidates ?? []).slice(0, limit).map(async (candidate, index) => {
    const visualSpec = visualSpecs[index] ?? visualSpecs[0];
    if (!visualSpec?.semanticContract?.evidencePresent) return null;
    try {
      signal?.throwIfAborted();
      const asset = await loadAsset(candidate);
      signal?.throwIfAborted?.();
      if (!asset?.buffer) return null;
      const assetHash = createHash('sha256').update(asset.buffer).digest('hex');
      if (candidate.assetHash != null && candidate.assetHash !== assetHash) throw interruptedImagePipeline();
      // Check the bytes, too: an unclassified remote alias doesn't get a
      // second chance to pass the same wide photo off as a surface detail.
      if (candidate.source === 'wiki') {
        const slot=candidate.promptSlot??index, hold=originalPhotoHold(assetHash);
        const framing=shotForOriginalHash(assetHash)??await readRetainedSourceFraming(assetHash);
        signal?.throwIfAborted();
        const roles=observedStationarySlots(framing,slot===2?visualSpec.focusObject:'');
        if (hold || roles && !roles.includes(slot)) {
          onRejected?.(candidate,index,[hold??'已核原件的取景或主体与本镜头不符']);return null;
        }
      }
      const quality = await qualityCheck(asset.buffer, { minWidth: 1024, minHeight: 932, checkText: true, visualSpec, semanticReview: 'joint', signal });
      signal?.throwIfAborted();
      if (!quality.valid || quality.score < 80) { onRejected?.(candidate, index, quality.issues || []); return null; }
      return { ...candidate, assetHash,
        promptSlot: candidate.promptSlot ?? index, qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
        semanticReviewRequired: true,
        qualityScore: quality.score, perceptualHash: quality.metrics.perceptualHash,
        generationLabelEvidence: quality.metrics.generationLabelEvidence ?? null,
        visualFocus: String(visualSpec.focusObject || ''),
        semanticContractDigest: visualSpec.semanticContract.digest,
        finalTextDigest: visualSpec.semanticContract.finalTextDigest,
        finalTextFingerprint: visualSpec.semanticContract.finalTextFingerprint };
    } catch (error) {
      if (signal?.aborted || error?.code === 'IMAGE_PIPELINE_INTERRUPTED' || String(error?.code ?? '').startsWith('IMAGE_DETECTOR_')
        || String(error?.code ?? '').startsWith('IMAGE_REVIEW_HOLD_')
        || String(error?.code ?? '').startsWith('IMAGE_REVIEW_LABEL_')) throw error;
      return null;
    }
  }));
  const accepted = [];
  for (const candidate of results.filter(Boolean)) {
    if (candidate.perceptualHash && accepted.some((prior) => prior.perceptualHash
      && hammingDistance(prior.perceptualHash, candidate.perceptualHash) <= 5)) continue;
    accepted.push(candidate);
  }
  return accepted;
}

/** A three-shot set is displayable only after all pixels are available and
 * the joint review confirms that the views describe one current scene. */
export async function reviewVerifiedSceneImageSet(images, {
  loadAsset, evidence, finalText, signal, reviewer = reviewPixelGroundedSceneImageSet, reviewStore = retainedReviewStore,
  qualityHoldStore = pixelQualityHoldStore,
  amendmentStore = pixelObservationAmendmentStore,
  observationStore = pixelObservationStore,
  fetchImpl, cooldown, onlyReplay = false, retainedJob = null,
} = {}) {
  if (Array.isArray(images) && images.some((image) => image?.mode === 'source-itinerary'
    || image?.visualReviewMode === 'source-itinerary')) {
    return { valid: false, rejected: images, issues: ['itinerary_requires_node_bound_reviewer'] };
  }
  if ((onlyReplay || reviewer === reviewPixelGroundedSceneImageSet)
    && (typeof finalText !== 'string' || !finalText.trim() || finalText.length > 10000))
    throw Object.assign(new Error('IMAGE_REVIEW_INPUT'), { code: 'IMAGE_REVIEW_INPUT', retryable: false });
  if (!Array.isArray(images) || images.length !== 3 || images.some((image) => !image?.qualityVerified)) {
    return { valid: false, rejected: images ?? [], issues: ['incomplete_verified_set'] };
  }
  const assets = await Promise.all(images.map((image) => loadAsset(image)));
  signal?.throwIfAborted?.();
  if (assets.some((asset) => !Buffer.isBuffer(asset?.buffer) || !asset.buffer.length)) {
    if (onlyReplay) return { valid: false, rejected: images, issues: ['unavailable_pixels'] };
    // Access failure is not proof of a flaw in the image. Preserve the
    // original/revision, and do not spend another generation request.
    throw interruptedImagePipeline();
  }
  const buffers = assets.map((asset) => asset.buffer);
  if (images.some((image,index) => image.assetHash != null && image.assetHash !== createHash('sha256').update(buffers[index]).digest('hex'))) {
    if (onlyReplay) return { valid:false, rejected:images, issues:['unavailable_pixels'] };
    throw interruptedImagePipeline();
  }
  const amended = await inspectPixelPresenceAmendments(buffers, evidence, { amendmentStore, observationStore });
  const pendingPresence = amended.pendingPresenceReview && !amended.knownSourceConflict;
  if (pendingPresence && (reviewer !== reviewPixelGroundedSceneImageSet || !canCompletePendingPresenceReview())) {
    throw pendingPresenceReviewError(amended);
  }
  if (!amended.valid && !pendingPresence) {
    const rejections = amended.images.filter((item) => item.issues.length).map((item) => ({ image: images[item.index], issues: item.issues }));
    return { valid: false, rejected: rejections.map(({ image }) => image), rejections,
      issues: rejections.flatMap(({ issues }) => issues) };
  }
  if (!onlyReplay && reviewer === reviewPixelGroundedSceneImageSet) await retainIndividualPixelObservations(buffers, images.map((image) => image.generationLabelEvidence ?? null), { observationStore });
  const light = await assessWhiteSurfaceConsistency(buffers, { evidence });
  if (light.outliers.length) {
    const rejections = light.outliers.map((index) => ({ image: images[index], issues: light.issues }));
    return { valid: false, rejected: rejections.map(({ image }) => image), rejections, issues: light.issues,
      whiteSurfaceConsistency: light };
  }
  const holds = await Promise.all(buffers.map((buffer) => qualityHoldStore.read(buffer)));
  if (holds.some(Boolean)) {
    const rejections = holds.flatMap((hold, index) => hold ? [{ image: images[index], issues: pixelQualityHoldIssues(hold) }] : []);
    return { valid: false, rejected: rejections.map(({ image }) => image), rejections,
      issues: rejections.flatMap(({ issues }) => issues) };
  }
  const shots = images.map((image) => image.visualFocus || '');
  const generationLabels = images.map((image) => image.generationLabelEvidence ?? null);
  let retained; let previous; let protocolFailure; let partialProtocolVeto;
  let preservedPriorApproval = false;
  let allowLegacyPixelObservation = false;
  if (onlyReplay || reviewer === reviewSceneImageSet || reviewer === reviewPixelGroundedSceneImageSet) {
    // Preserve the exact local images/materials before a provider or budget
    // failure. This does not open a budget or certify the candidate set.
    if (onlyReplay && !retainedJob) return { valid: false, rejected: images, issues: ['retained_review_unavailable'] };
    retained = onlyReplay ? retainedJob : await reviewStore.retain({ buffers, evidence, finalText, shots, generationLabels,
      model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION });
    previous = await reviewStore.readResult(retained);
    if (onlyReplay && (previous?.valid !== true || previous.pixelObservation?.version !== PIXEL_OBSERVATION_VERSION))
      return { valid: false, rejected: images, issues: ['retained_pixel_proof_unavailable'] };
    preservedPriorApproval = previous?.valid === true;
    // Newly earned approvals must contain the independent pixel phase. An
    // exact old approval can still be READ under its already closed ledger;
    // migration must not spend/reset the player's exhausted budget. Its
    // object/count/label/current-material verdict is revalidated below.
    const budget = currentGenerationBudget();
    const ledgerClosed = budget && (budget.used.visionHttp >= budget.limits.visionHttp
      || budget.remainingMs('visionHttp') <= 0);
    allowLegacyPixelObservation = Boolean(ledgerClosed);
    if (reviewer === reviewPixelGroundedSceneImageSet && previous?.valid
      && previous.pixelObservation?.version !== PIXEL_OBSERVATION_VERSION && !ledgerClosed)
      previous = null;
    if (pendingPresence) previous = null;
    protocolFailure = await reviewStore.readProtocolFailure?.(retained);
    if (!onlyReplay && !previous && protocolFailure) {
      const replayed = await replayStoredReviewProtocol(protocolFailure, buffers, { evidence, finalText, shots, generationLabels, observationStore });
      if (replayed?.incompletePixelReview) partialProtocolVeto = replayed;
      else previous = replayed;
    }
  }
  // Read-only recovery cannot fall through to a source-free or source-aware
  // model stage, even if an observation vanished or new evidence invalidates
  // the stored result. No budget check substitutes for this explicit boundary.
  if (onlyReplay && !previous) return { valid: false, rejected: images, issues: ['retained_review_unavailable'] };
  let review;
  try {
    review = partialProtocolVeto || (previous ? await validateStoredSceneReview(previous, buffers, { evidence, finalText, shots, generationLabels, allowLegacyPixelObservation,
      amendmentStore, observationStore })
      : await reviewer(buffers, { evidence, finalText, signal, shots, generationLabels, amendmentStore, observationStore, fetchImpl, cooldown }));
  } catch (error) {
    if (retained) { if (!onlyReplay) await reviewStore.recordProtocolFailure?.(retained, error); error.reviewJobId = retained.id; }
    throw error;
  }
  review = preserveStoredProtocolRejections(review, protocolFailure, { evidence, shots, generationLabels });
  if (review.pendingPresenceReview) {
    const error = pendingPresenceReviewError(review);
    if (retained) error.reviewJobId = retained.id;
    throw error;
  }
  if (!onlyReplay && retained && !previous && !preservedPriorApproval && !review.incompletePixelReview) await reviewStore.recordResult(retained, review);
  if (review.valid) return { valid: true, rejected: [], issues: [] };
  const wholeSetFailed = review.setIssues.length > 0;
  const rejected = wholeSetFailed ? images : review.images
    .filter((item) => item.uncertain || item.issues.length > 0)
    .map((item) => images[item.index]);
  return {
    valid: false,
    rejected,
    ...(review.incompletePixelReview && rejected.length===1 && rejected[0]===images[2]
      && Number.isInteger(review.minimumReviewForNewNear) ? {minimumReviewForNewNear:review.minimumReviewForNewNear} : {}),
    rejections: rejected.map((image) => ({ image, issues: [
      ...review.setIssues,
      ...review.images.filter((item) => images[item.index] === image).flatMap((item) => item.issues),
    ] })),
    issues: [...review.setIssues, ...review.images.flatMap((item) => item.issues)].slice(0, 6),
  };
}
