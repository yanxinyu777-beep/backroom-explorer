import { hasCurrentImageCertificates } from '../../src/content-contract.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet } from './verified-candidates.js';

// Reuse ORIGINAL pixels, not their old approval. New body/shot/source bindings
// are earned again. If the room/state changed, rejection falls back to missing
// shot acquisition under this same action's budget. Prior save is immutable.
export async function rebindPreviousSceneImages(previousScene, {
  visualSpecs, evidence, finalText, loadAsset, signal, qualityCheck, reviewer,
  retainCandidates = false, onRejected,
} = {}) {
  const previous = previousScene?.sceneImages;
  if (!hasCurrentImageCertificates(previous, previousScene)
    || previous.some((image) => image.mode === 'source-itinerary' || image.visualReviewMode === 'source-itinerary')
    || !Array.isArray(visualSpecs) || visualSpecs.length !== 3) return [];
  const verified = await verifyImageCandidates(previous.map((image, promptSlot) => ({ ...image, promptSlot })),
    { visualSpecs, loadAsset, signal, qualityCheck, onRejected });
  const candidates = (images) => images.map((image) => ({ ...image, semanticReviewRequired: true,
    visualReviewStatus: 'candidate-awaiting-joint-review', reboundFromPreviousScene: false }));
  if (verified.length !== 3) return retainCandidates ? candidates(verified) : [];
  const checked = await reviewVerifiedSceneImageSet(verified, { loadAsset, evidence, finalText, signal, ...(reviewer ? { reviewer } : {}) });
  if (checked.valid) return verified.map((image, promptSlot) => ({ ...image, promptSlot,
    semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed', reboundFromPreviousScene: true }));
  for (const item of checked.rejections || []) onRejected?.(item.image, item.image.promptSlot, item.issues);
  return retainCandidates ? candidates(verified.filter((image) => !checked.rejected.includes(image))) : [];
}
