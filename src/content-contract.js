import { hasDisplayableOriginalSet } from './image-credit.js';
// Shared by server and browser. Bump when old persisted introductions must be
// recompiled; refreshing facts does not discard the player's narrative/save.
export const LEVEL_INTRO_VERSION = 20;
// Memories are optional, allocation history is source-scoped, and narrative
// position cannot be inferred from an unchosen viewpoint in the prose.
// Source/action/state/grammar review uses the operation's fixed saved budget,
// including review calls; a new policy cannot refill a previous operation.
// Repair reserves a final review of the exact final text, not an old draft.
// Source writing packets exclude article-address prose; sentence-only repair
// cannot conceal unresolved whole-chapter faults. Old cached drafts need the
// new text path, without recompiling or inventing an introduction revision.
// Real-time prose must not be pushed into a repeated doubt/mystery arc by
// every fact or by a water/shop/forest archetype. No prewritten prose is used.
// Full source quantities/conditions retain their original scope throughout
// the writer adapter. Bounded review contexts retain complete source parents.
// The default retains four calls: repair known program defects before full
// review, reserving a review of the exact final body. Its progress/source
// views share that actual six-kind answer, not duplicate requests. The
// prospective candidate reviews each full draft. Complete pre-prune defects
// remain available to repair; no old operation allowance is refilled.
// Real-time character memories commit only with a successful illustrated
// turn. Prose, action and image evidence share one past/current projection;
// the same final review classifies new facts versus an existing memory ID.
// Entering a layer is an initial observation, not an extra exploration turn.
// Its zero action cost must already be true in writing/review authority;
// local state from the layer just left is not current scene continuity.
// Final review uses server sentence IDs; spatial returns from a flashback
// remain current observations, and pronominal surface laws keep their scope.
// Source/grammar findings arrive BEFORE a repair, not after spending its slot.
// Final approval still binds the exact repaired full text.
// Every writing/editing request carries the player's action responsibility
// at system priority; ordinary needs are grounded in actual state/action.
// Literal server sentence references survive numeric-only model output;
// alleging an unsupported new fact must not force a fabricated source ID.
// Exact empty unused memory placeholders may be adapted without losing
// negative findings; real decisions and unknown fields remain strict. Pure
// observation has an explicit verb scope, not an invented immobility state.
// Both full-body reviews now share one T address space. Same-packet format
// retries preserve exact negatives; final review includes repeat/link too.
// Ordinary predicate negation is local, not a license for later real acts.
// Review sources are losslessly grouped, not converted to coverage duties.
// Bound structural findings permit scene reconstruction; a local error does
// not mandate a new scene. Both writers share the same factual materials.
// Operation limits are now persisted, not inferred from today's defaults.
// The prospective four-draft candidate reviews every actual full draft; the
// default/old operations retain their original allowance. Current recall is
// not autobiographical past; uninspected nonempty findings cannot be erased.
// Spark native completion is evidenced by its real HTTP contract, not a
// fabricated finish_reason. Comparison continuations and negative ability
// complements now share explicit clause scope with image/source checks.
// Negative propositions require the same bound subject/scope; an explicit
// review target conflict cannot redirect an edit to another sentence. Live
// character memories have the same permission during creation and repair.
// Literary feelings do not settle injuries, debts or additional penalties.
// Located repairs preserve all other model-authored paragraphs verbatim;
// ordinary narrative verbs are not task reports or new body-state evidence.
// Current visible objects may have a few neutral static visual details.
// This is authorial latitude, not source evidence or a new settlement.
// Writer, source critic and image comparison share that exact boundary.
// A malformed review is not a new prose defect. One bound correction may
// use only the operation's remaining allowance; no empty reply clears a
// previous negative. Ordinary-life comparisons and property-origin modifiers
// do not install current objects, events or additional memory episodes.
// An actual reach toward an object is an action even when its grip fails.
// A source condition/report is not present perception in the writer packet.
// Bound concrete symptom and appearance-loop repairs keep unaffected prose.
export const SCENE_TEXT_CONTRACT_VERSION = 55;
export const SCENE_TEXT_VALIDATOR_VERSION = 'scene-source-actor-scope-v52-contact-length';
export const SCENE_IMAGE_CONTRACT_VERSION = 29;
// Every source now carries the shot focus into joint pixel review. Provider
// originals are no longer blindly footer-cropped; old approvals are stale.
// User permits a small verified AI-generation label. Raw OCR evidence stays
// explicit; all other overlays/person/geometry/final-text gates still apply.
// Old approvals could have included remembered objects in current evidence.
// Invalidate their evidence interpretation, not the original image bytes.
// Spatial deictics now return to the present just like explicit time cues.
// A visual excerpt/cache binding is not a review of the full final story.
// Current approvals require that story in the actual final review request.
// A complete JSON object is not a complete provider answer: every positive
// observation needs an explicit normal ending. Current scene/source scope,
// not a room in memories or an auxiliary summary, owns the drawing facts.
// Original observation keys stay stable so old negatives remain readable.
// A conditional/hypothetical clause cannot become current evidence merely
// because its consequent says "in front of me". Local tactile predictions
// also cannot hide a later independent assertion from text-world checks.
// Inscribed quotations are not current physical scenery. This invalidates
// the old evidence interpretation, not retained pixels or their negatives.
// Dependent comparison clauses are not current depicted facts; independent
// present assertions remain checked. Retain originals and old negatives.
// Neutral authored appearances must match the final prose; they do not
// authorize more objects, changed materials, weaker pixels or new rules.
export const SCENE_IMAGE_QUALITY_VERSION = 'pixel-person-joint-original-ocr-v27-current-modifier-scope';

// Supplementing pictures is still the text turn's operation, not a new turn.
// Old saves may only have an image id; keep that id rather than minting one.
export function sceneImageOperationId(scene = {}) {
  const id = scene.generationOperationId || scene.imageGenerationOperationId;
  return typeof id === 'string' ? id.trim().slice(0, 128) : '';
}

// Budgeted real-time prose may advance the game without being described as
// independently reviewed. Keep its exact body, operation and destination
// separate from the stronger source-review certificate.
const playableTextKinds = new Set(['start', 'continue', 'transition']);
export function readPlayableSceneText(scene, { operationId, kind, levelSlug } = {}) {
  const record = scene?.playableText;
  if (scene?.textContractVersion !== SCENE_TEXT_CONTRACT_VERSION || scene.textQuality?.passed !== false
    || scene.textQuality?.sourceReview || scene.characterMemoryProposal
    || record?.version !== 1 || record.mode !== 'budget-best' || !playableTextKinds.has(record.kind)
    || typeof record.operationId !== 'string' || !record.operationId.trim() || record.operationId.length > 128
    || record.operationId !== scene.generationOperationId
    || (operationId !== undefined && record.operationId !== operationId)
    || (kind !== undefined && record.kind !== kind) || (levelSlug !== undefined && record.levelSlug !== levelSlug)
    || typeof record.levelSlug !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(record.levelSlug)
    || typeof record.narrativeSha256 !== 'string' || !/^[a-f\d]{64}$/iu.test(record.narrativeSha256)
    || typeof scene.narrative !== 'string' || scene.narrative.length > 12000
    || (scene.narrative.match(/\p{Script=Han}/gu)?.length ?? 0) < 500) return null;
  return record;
}

// Synchronous stale-content check, not an authenticity signature. The server
// also retains SHA-256 digests; no secret or trust decision rests on this hash.
export function sceneTextFingerprint(scene = {}) {
  const values = [scene.narrative, scene.situation, scene.statusText, ...(Array.isArray(scene.changed) ? scene.changed : [])];
  const text = [...new Set(values.map((value) => String(value ?? '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim()).filter(Boolean))].join('；');
  let first = 2166136261;
  let second = 5381;
  for (const char of text) {
    first = Math.imul(first ^ char.codePointAt(0), 16777619) >>> 0;
    second = (Math.imul(second, 33) ^ char.codePointAt(0)) >>> 0;
  }
  return `${text.length}:${first.toString(16)}:${second.toString(16)}`;
}

export function hasCurrentImageCertificates(images, scene) {
  if (!hasDisplayableOriginalSet(images, scene)) return false;
  const digest = images[0]?.semanticContractDigest;
  const textDigest = images[0]?.finalTextDigest;
  const fingerprint = scene ? sceneTextFingerprint(scene) : null;
  return Boolean(digest) && images.every((image) => image?.qualityVerified === true
    && image.semanticReviewRequired !== true && image.visualReviewStatus === 'joint-reviewed'
    && image.qualityVersion === SCENE_IMAGE_QUALITY_VERSION
    && image.semanticContractDigest === digest && Boolean(textDigest) && image.finalTextDigest === textDigest
    && (!fingerprint || image.finalTextFingerprint === fingerprint));
}
