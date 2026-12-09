// Offline only. Reads already acquired public source originals, runs the
// existing local detector, and prepares input for the root's bounded tests.
// Does not invoke a provider, create a route/body, publish pictures, change a
// player save, or start/restart the web service. --draft is root-supplied data.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { verifySourceRouteFramePixels, assertSourceImageRouteIntegrity,
  createSourceRouteReviewGroups } from '../server/images/source-image-route.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { buildImageSemanticContract, buildCurrentSceneFinalText } from '../server/images/semantic-gate.js';
import { verifyJourneyNarrativeBindings } from '../server/narrative/journey-occurrence.js';
import { GENERATION_LIMITS } from '../server/generation-budget.js';

const flag = (name) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
if (process.argv.includes('--live')) throw new Error('This script is offline-only; live calls belong to the root coordinator.');
const catalog = await loadLevel37DevelopmentRouteCatalog();
const report = { clientDate: '2026-10-09', checkedAt: new Date().toISOString(),
  scope: 'image-feasibility-offline-only-not-product-acceptance', networkCalls: 0, modelHttpCalls: 0,
  images: [], sourceIdentity: catalog.sourceIdentity, qualifiedSceneCount: 0,
  stationary: { availableCertifiedSameSceneSets: 0, inputCapabilityProved: false,
    reason: 'Each acquired original is one separate pictured area, not three camera angles of one bound scene.',
    currentFreeEngine: 'cogview-3-flash', currentImplementedReferenceImageControl: false,
    sameSceneGeometryGuarantee: false,
    rootExperiment: { initialGeneratedSlots: 3, maxAdditionalGeneratedSlotsAfterConcreteChange: 3,
      noBlindRegeneration: true, expectedVisionHttp: 1, shareExistingActionBudget: true,
      noCropReuseOrLowerQuality: true, automaticSwitchToItineraryForbidden: true },
    researchedReferenceCandidate: { model: 'Qwen-Image-Edit', owner: 'Qwen',
      officialDemo: 'https://huggingface.co/spaces/Qwen/Qwen-Image-Edit',
      documentedReferenceInput: true, documentedSeed: true, testedFromThisMachine: false,
      quotaDocumentation: 'https://huggingface.co/docs/hub/spaces-zerogpu',
      unauthenticatedDailyGpuSeconds: 120, unauthenticatedQueuePriority: 'low',
      continuousFreeProductReliabilityProved: false, connectedToProduct: false },
  },
  itinerary: { originalAcquisitionReady: false, finalNarrativeBindingsReady: false,
    semanticQualified: false, directPhotoAdjacencyProved: false },
  providerProfile: { visionModel: 'glm-4.6v-flash', imageModel: 'cogview-3-flash',
    productionActionLimitsUnchanged: GENERATION_LIMITS,
    expectedVisionHttpPerSet: 1, transportRetryLimit: 1, formatRepairLimit: 1,
    maxVisionHttpForOneReviewCall: 3, allRetriesWithinSameActionBudget: true,
    unavailableProviderIsNotImageSemanticFailure: true, personPolicy: 'forbid' },
};
for (const frame of catalog.frames) {
  const acquisition = await verifySourceRouteFramePixels(frame, catalog.sourceIdentity);
  const evidenceText = frame.localFacts.map((fact) => fact.text).join('；');
  const quality = await checkImageQuality(frame.assetBuffer, { minWidth: 1024, minHeight: 932,
    checkText: true, semanticReview: 'joint', personPolicy: 'forbid',
    visualSpec: { evidenceText, semanticContract: buildImageSemanticContract({
      levelSlug: catalog.sourceIdentity.levelSlug, narrative: evidenceText, currentEvidence: evidenceText }) } });
  report.images.push({ frameId: frame.frameId, nodeId: frame.nodeId, assetHash: frame.assetHash,
    sourceUrl: frame.sourceUrl, acquisition, localFacts: frame.localFacts, coreFactIds: frame.coreFactIds,
    unconfirmedProperties: frame.unconfirmedProperties, credit: frame.credit, quality,
    pixelQualityOnlyNotSemanticOrSameSceneCertificate: true });
}
report.itinerary.originalAcquisitionReady = report.images.filter((image) => image.quality.valid).length >= 3;
if (flag('draft')) {
  const draft = JSON.parse(await readFile(path.resolve(flag('draft')), 'utf8'));
  try {
    const route = assertSourceImageRouteIntegrity(draft.routePlan ?? draft.route);
    if (!draft.finalScene?.narrative) throw Object.assign(new Error('Missing root-supplied final draft'), { code: 'MISSING_FINAL_SCENE' });
    if (['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion'].some((key) => route.sourceIdentity[key] !== catalog.sourceIdentity[key])
      || route.steps.some((step) => !report.images.some((image) => image.assetHash === step.assetHash
        && image.nodeId === step.nodeId && image.quality.valid))) {
      throw Object.assign(new Error('Supplied route does not match acquired originals'), { code: 'ROUTE_ORIGINALS_UNBOUND' });
    }
    const binding = verifyJourneyNarrativeBindings({ route, finalScene: draft.finalScene,
      ...(draft.nodeRanges ? { nodeRanges: draft.nodeRanges } : {}),
      ...(draft.transitionRanges ? { transitionRanges: draft.transitionRanges } : {}) });
    report.itinerary.binding = binding;
    if (binding.valid) {
      report.itinerary.finalNarrativeBindingsReady = true;
      report.itinerary.finalText = buildCurrentSceneFinalText(draft.finalScene);
      report.itinerary.reviewPlan = createSourceRouteReviewGroups(route, binding);
      report.itinerary.liveVerifierInput = { route, finalScene: draft.finalScene,
        finalText: report.itinerary.finalText, ...binding };
      report.itinerary.note = 'Use actual buffers looked up by these existing SHA hashes; never re-create route/arrival to fit image verdicts.';
    }
  } catch (error) { report.itinerary.inputRejection = error.code ?? 'INPUT_REJECTED'; }
}
const output = path.resolve(flag('output') || 'artifacts/image-validation/2026-10-09-image-feasibility-offline.json');
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact: output, actualOriginalsChecked: report.images.length,
  localPixelQualityPassCount: report.images.filter((image) => image.quality.valid).length,
  stationarySameSceneSetCount: 0, qualifiedSceneCount: 0,
  itineraryOriginalsReady: report.itinerary.originalAcquisitionReady,
  itineraryBindingsReady: report.itinerary.finalNarrativeBindingsReady,
  inputRejection: report.itinerary.inputRejection, networkCalls: 0, modelHttpCalls: 0 }));
