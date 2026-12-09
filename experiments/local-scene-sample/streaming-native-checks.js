// Explicit opt-in native adapter. The ordinary renderer never imports this
// module. Use the existing native validators, not a relaxed second checker.
import { createStreamingNativeInspection } from './streaming-inspection.js';
import { inspectPrototypePeople, prototypeColourPolicy } from './native-inspection.js';
import { checkImageQuality } from '../../server/images/quality-filter.js';
import { assessWhiteSurfaceConsistency } from '../../server/images/white-surface-consistency.js';
import { createPersonDetectorSession, PERSON_DETECTOR_VERSION } from '../../server/images/person-detector.js';
import { detectImageText, NATIVE_TEXT_DETECTOR_VERSION } from '../../server/images/native-text-detector.js';

export function createStreamingNativeChecks({ world, archive, ...options }) {
  const colourPolicy = prototypeColourPolicy({ prototypeOnly: true, productionIntegrated: false,
    source: world.recipe.source, blueprint: world.blueprint }, archive);
  const owner = createPersonDetectorSession();
  try {
    const stream = createStreamingNativeInspection({ ...options,
      textDetector: detectImageText, personDetector: owner.detect,
      inspectImage: async (buffer, { previousHashes, textDetector, personDetector, signal }) => {
        const local = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, checkText: true,
          checkDuplicates: true, existingHashes: previousHashes, semanticReview: 'local', textDetector, personDetector, signal });
        const person = await inspectPrototypePeople(buffer, { detect: personDetector });
        return { local, person };
      },
      inspectSet: buffers => assessWhiteSurfaceConsistency(buffers, { evidence: colourPolicy.whiteSurfaceEvidence }) });
    return { stream, close: owner.close, colourPolicy,
      detectorVersions: { person: PERSON_DETECTOR_VERSION, text: NATIVE_TEXT_DETECTOR_VERSION } };
  } catch (error) {
    void owner.close(); throw error;
  }
}
