// Experimental native-pixel evidence only, never production scene approval.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { detectPeople, PERSON_DETECTOR_VERSION } from '../../server/images/person-detector.js';
import { compileRoomBlueprint, verifyBlueprintBinding } from './room-blueprint.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** A missing/incomplete/unavailable model result is never a negative result.
 * Separate scripts share this exact predicate rather than infer that the
 * generic pixel checker happened to run a narrative-specific detector. */
export async function inspectPrototypePeople(buffer, { detect = detectPeople } = {}) {
  const result = { sha256: sha(buffer), checked: false, valid: false };
  try {
    const metadata = await sharp(buffer, { failOn: 'error' }).metadata();
    if (!Number.isInteger(metadata.width) || !Number.isInteger(metadata.height)) fail('IMAGE_NATIVE_PIXELS_UNAVAILABLE');
    result.originalPixels = { width: metadata.width, height: metadata.height, format: metadata.format };
    result.personDetection = await detect(buffer);
    if (result.personDetection?.version !== PERSON_DETECTOR_VERSION || !Array.isArray(result.personDetection?.people))
      fail('PERSON_EVIDENCE_INCOMPLETE');
    result.checked = true; result.valid = result.personDetection.people.length === 0;
  } catch (error) {
    result.error = { code: error.code || 'PERSON_EVIDENCE_INCOMPLETE', phase: error.detectorPhase || null,
      message: error.message };
  }
  return result;
}

/** Bind colour policy to the actual archived current-source phase, not a
 * copied C-770 sentence or a level-id branch. Legacy sample manifests can
 * compile their archived source, but cannot turn a different phase white. */
export function prototypeColourPolicy(manifest, archive) {
  const canonical = manifest?.source?.canon === archive?.canon && manifest?.source?.sourceId === archive?.sourceId;
  const legacy = manifest?.version === 'offline-room-photography-v1' && !manifest.blueprint
    && manifest?.source?.canon === archive?.sourceId && !manifest.source.sourceId;
  if (manifest?.prototypeOnly !== true || manifest.productionIntegrated !== false
    || manifest.source?.archiveHash !== archive?.sourceHash || manifest.source.key !== archive?.key
    || !canonical && !legacy) fail('PROTOTYPE_SOURCE_BINDING_INVALID');
  const blueprint = manifest.blueprint || compileRoomBlueprint(archive);
  verifyBlueprintBinding(blueprint, { archive });
  if (blueprint.source.archiveHash !== manifest.source.archiveHash || blueprint.source.key !== manifest.source.key
    || blueprint.phase !== manifest.source.phase) fail('PROTOTYPE_SOURCE_PHASE_MISMATCH');
  const evidence = blueprint.source.evidence.filter(row => ['white-tile', 'white-light'].includes(row.feature));
  const enabled = blueprint.family === 'white-ceramic-bathroom' && blueprint.phase === 'before-bathing'
    && ['white-tile', 'white-light'].every(feature => evidence.some(row => row.feature === feature));
  return { sourceHash: archive.sourceHash, sourceScopeHash: blueprint.sourceScopeHash,
    family: blueprint.family, phase: blueprint.phase, sourceValidated: true,
    whiteSurfaceEvidence: enabled ? evidence.map(row => row.text).join('\n') : '',
    whiteSurfaceEnabled: enabled,
    reason: enabled ? 'validated-current-white-tile-and-white-light-phase' : 'not-current-white-ceramic-bathroom-phase' };
}
