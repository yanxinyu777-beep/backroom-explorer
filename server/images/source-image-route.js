import crypto from 'node:crypto';
import { isIP } from 'node:net';
import sharp from 'sharp';

export const SOURCE_IMAGE_ROUTE_VERSION = 'source-image-route-v1';
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const SHA256 = /^[a-f0-9]{64}$/u;
// Existing image contracts use a 24-hex truncated SHA; new diagnostics may
// retain a full SHA. Both are content bindings, never arbitrary labels/FNV.
const FINAL_TEXT_DIGEST = /^(?:[a-f0-9]{24}|[a-f0-9]{64})$/u;
const SOURCE_KEYS = ['sourceId', 'canon', 'levelSlug', 'sourcePage'];
const RASTER_TYPES = new Set(['jpeg', 'png', 'webp', 'avif']);

function failure(code) {
  return Object.assign(new Error(code), { code, retryable: false });
}
function requireCondition(condition, code) { if (!condition) throw failure(code); }
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}
function safeSourceUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw failure('SOURCE_ROUTE_INVALID_URL'); }
  requireCondition(url.protocol === 'https:' && !url.username && !url.password && !url.search
    && !isIP(url.hostname) && !/(?:^|\.)(?:localhost|local)$/u.test(url.hostname), 'SOURCE_ROUTE_INVALID_URL');
  return url.toString();
}
function assertIdentity(identity) {
  requireCondition(identity && SOURCE_KEYS.every((key) => text(identity[key])), 'SOURCE_ROUTE_IDENTITY_MISSING');
  safeSourceUrl(identity.sourcePage);
}
function sameIdentity(first, second) {
  return first && second && SOURCE_KEYS.every((key) => first[key] === second[key])
    && (!first.archiveVersion || first.archiveVersion === second.archiveVersion);
}
function assertBoundReference(reference, identity) {
  requireCondition(reference && text(reference.id) && text(reference.text)
    && SHA256.test(reference.textDigest || '') && hash(reference.text) === reference.textDigest
    && sameIdentity(identity, reference.sourceIdentity), 'SOURCE_ROUTE_REFERENCE_UNBOUND');
}
function assertCredit(frame, identity) {
  const credit = frame.credit;
  requireCondition(credit?.imageLicenseVerified === true && credit.permissionScope === 'this-image'
    && credit.sourcePage === identity.sourcePage && credit.imageUrl === frame.sourceUrl
    && text(credit.creator) && text(credit.license) && text(credit.licenseUrl)
    && text(credit.sourceStatement) && text(credit.modifications), 'SOURCE_ROUTE_LICENSE_UNVERIFIED');
  safeSourceUrl(credit.licenseUrl);
}

/** Pure local computation. Actual bytes, not gallery membership or boolean
 * metadata, establish acquisition, dimensions and a matching image identity.
 * Decodability is NOT a person/watermark/semantic/quality approval. */
export async function verifySourceRouteFramePixels(frame, sourceIdentity) {
  assertIdentity(sourceIdentity);
  requireCondition(sameIdentity(sourceIdentity, frame?.sourceIdentity), 'SOURCE_ROUTE_SOURCE_MISMATCH');
  safeSourceUrl(frame.sourceUrl);
  assertCredit(frame, sourceIdentity);
  const buffer = frame.assetBuffer;
  requireCondition(Buffer.isBuffer(buffer) && buffer.length > 0 && buffer.length <= 10 * 1024 * 1024,
    'SOURCE_ROUTE_PIXELS_UNAVAILABLE');
  requireCondition(SHA256.test(frame.assetHash || '') && hash(buffer) === frame.assetHash,
    'SOURCE_ROUTE_PIXEL_HASH_MISMATCH');
  let metadata;
  try {
    const image = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
    metadata = await image.metadata();
    // Decode actual pixels too: a header with an attractive size is not a
    // proof that the complete original file can be displayed.
    await image.resize(16, 16, { fit: 'inside' }).raw().toBuffer();
  } catch { throw failure('SOURCE_ROUTE_RASTER_INVALID'); }
  requireCondition(RASTER_TYPES.has(metadata.format) && metadata.width >= 1024 && metadata.height >= 932,
    'SOURCE_ROUTE_RESOLUTION_TOO_LOW');
  requireCondition(metadata.width === frame.width && metadata.height === frame.height,
    'SOURCE_ROUTE_PIXEL_METADATA_MISMATCH');
  return { assetHash: frame.assetHash, bytes: buffer.length, width: metadata.width,
    height: metadata.height, format: metadata.format, pixelDecodeVerified: true };
}

function assertLocalFacts(frame, sourceIdentity) {
  requireCondition(text(frame.frameId) && text(frame.nodeId) && Array.isArray(frame.localFacts)
    && frame.localFacts.length > 0 && Array.isArray(frame.coreFactIds) && frame.coreFactIds.length > 0,
    'SOURCE_ROUTE_LOCAL_FACTS_MISSING');
  const ids = new Set();
  for (const fact of frame.localFacts) {
    requireCondition(text(fact.id) && !ids.has(fact.id) && text(fact.text)
      && fact.authority === 'source-image-observation' && fact.observationStatus === 'confirmed'
      && fact.imageHash === frame.assetHash && fact.regionId === frame.nodeId
      && sameIdentity(sourceIdentity, fact.sourceIdentity), 'SOURCE_ROUTE_OBSERVATION_UNBOUND');
    ids.add(fact.id);
  }
  requireCondition(frame.coreFactIds.every((id) => ids.has(id)), 'SOURCE_ROUTE_CORE_FACT_MISSING');
  for (const ref of frame.sourceFactRefs ?? []) assertBoundReference(ref, sourceIdentity);
  for (const rule of frame.knowledgeRules ?? []) {
    requireCondition(rule.authority === 'source-text-knowledge', 'SOURCE_ROUTE_KNOWLEDGE_ROLE');
    assertBoundReference(rule.sourceRef, sourceIdentity);
  }
}

function assertLocalInstance(authority, identity, sourceIds) {
  requireCondition(authority?.kind === 'program-local-instance' && authority.scope === 'current-route'
    && text(authority.decisionId) && sameIdentity(identity, authority.sourceIdentity)
    && Array.isArray(authority.basisRefIds) && authority.basisRefIds.length > 0
    && authority.basisRefIds.every((id) => sourceIds.has(id)), 'SOURCE_ROUTE_LOCAL_INSTANCE_UNBOUND');
}

/** Synchronous stale-plan integrity check for the writing/adapter layers.
 * SHA is a content binding, not an authentication signature for client input. */
export function assertSourceImageRouteIntegrity(route) {
  requireCondition(route?.version === SOURCE_IMAGE_ROUTE_VERSION && route.mode === 'source-itinerary'
    && route.status === 'planned-unreviewed' && route.planningStage === 'before-prose'
    && route.steps?.length === 3 && route.transitions?.length === 2
    && route.validation?.sceneQualified === false, 'SOURCE_ROUTE_PLAN_INVALID');
  const { digest, routeId, reviewGroups, ...payload } = route;
  requireCondition(hash(JSON.stringify(payload)) === digest && routeId === `source-route-${digest.slice(0, 24)}`,
    'SOURCE_ROUTE_PLAN_CHANGED');
  return route;
}

/** The model never selects a route. Inputs must be server-settled before prose.
 * This first schema supports three distinct local nodes; stationary three-shot
 * scenes deliberately remain outside this API. It grants no display approval. */
export async function compileSourceImageRoute({ sourceIdentity, actionAuthority, currentNodeId,
  frames, selectedFrameIds, routeEdges, connectivityRefs, planningStage, operationId } = {}) {
  assertIdentity(sourceIdentity);
  requireCondition(planningStage === 'before-prose' && text(operationId), 'SOURCE_ROUTE_NOT_PREPLANNED');
  requireCondition(actionAuthority?.canTraverseLocalRoute === true
    && actionAuthority.matchedCurrentNode === true, 'SOURCE_ROUTE_MOVEMENT_UNAUTHORIZED');
  requireCondition(Array.isArray(selectedFrameIds) && selectedFrameIds.length === 3
    && new Set(selectedFrameIds).size === 3 && Array.isArray(frames), 'SOURCE_ROUTE_THREE_STEPS_REQUIRED');
  requireCondition(Array.isArray(routeEdges) && routeEdges.length === 2
    && Array.isArray(connectivityRefs) && connectivityRefs.length > 0, 'SOURCE_ROUTE_CONNECTIONS_MISSING');
  connectivityRefs.forEach((ref) => assertBoundReference(ref, sourceIdentity));
  const refMap = new Map(connectivityRefs.map((ref) => [ref.id, ref]));
  requireCondition(refMap.size === connectivityRefs.length, 'SOURCE_ROUTE_REFERENCE_DUPLICATE');
  const frameMap = new Map(frames.map((frame) => [frame.frameId, frame]));
  requireCondition(frameMap.size === frames.length, 'SOURCE_ROUTE_FRAME_DUPLICATE');
  const chosen = selectedFrameIds.map((id) => frameMap.get(id));
  requireCondition(chosen.every(Boolean), 'SOURCE_ROUTE_FRAME_UNKNOWN');
  requireCondition(chosen[0].nodeId === currentNodeId, 'SOURCE_ROUTE_START_MISMATCH');
  requireCondition(new Set(chosen.map((frame) => frame.nodeId)).size === 3
    && new Set(chosen.map((frame) => frame.assetHash)).size === 3, 'SOURCE_ROUTE_NOT_DISTINCT_LOCAL_NODES');

  const steps = [];
  for (const [slot, frame] of chosen.entries()) {
    assertLocalFacts(frame, sourceIdentity);
    requireCondition(frame.programSettled?.status === 'settled' && frame.programSettled.authorized === true
      && text(frame.programSettled.positionText)
      && (frame.programSettled.visited === undefined || frame.programSettled.visited === true)
      && (frame.programSettled.nodeId === undefined || frame.programSettled.nodeId === frame.nodeId),
      'SOURCE_ROUTE_NODE_UNSETTLED');
    const acquisition = await verifySourceRouteFramePixels(frame, sourceIdentity);
    steps.push({ slot, nodeId: frame.nodeId, frameId: frame.frameId, sourceIdentity: clone(sourceIdentity),
      assetHash: frame.assetHash, sourceUrl: frame.sourceUrl, acquisition,
      localFacts: clone(frame.localFacts), coreFactIds: [...frame.coreFactIds],
      sourceFactRefs: clone(frame.sourceFactRefs ?? []), knowledgeRules: clone(frame.knowledgeRules ?? []),
      unconfirmedProperties: clone(frame.unconfirmedProperties ?? []),
      credit: clone(frame.credit), programSettled: clone(frame.programSettled) });
  }
  const transitions = routeEdges.map((edge, index) => {
    requireCondition(edge.fromNodeId === steps[index].nodeId && edge.toNodeId === steps[index + 1].nodeId,
      'SOURCE_ROUTE_EDGE_ORDER');
    requireCondition(edge.passability === 'settled-safe' && edge.entersUnknownDeepWater === false
      && edge.programSettled?.traversed === true, 'SOURCE_ROUTE_PASSABILITY_UNSETTLED');
    requireCondition(Array.isArray(edge.connectivityRefIds) && edge.connectivityRefIds.length > 0
      && edge.connectivityRefIds.every((id) => refMap.has(id)), 'SOURCE_ROUTE_CONNECTION_REFERENCE_MISSING');
    requireCondition(['program-selected-compatible-layout', 'source-explicit-path'].includes(edge.authority),
      'SOURCE_ROUTE_EDGE_AUTHORITY');
    const refs = edge.connectivityRefIds.map((id) => refMap.get(id));
    if (edge.authority === 'program-selected-compatible-layout') {
      requireCondition(refs.every((ref) => ref.scope === 'general-layout' && ref.permitsLocalInstantiation === true),
        'SOURCE_ROUTE_GENERAL_RULE_NOT_PERMISSION');
      assertLocalInstance(edge.localInstanceAuthority, sourceIdentity, new Set(edge.connectivityRefIds));
    } else {
      requireCondition(refs.some((ref) => ref.scope === 'explicit-connection'
        && ref.fromNodeId === edge.fromNodeId && ref.toNodeId === edge.toNodeId), 'SOURCE_ROUTE_EXPLICIT_PATH_UNPROVED');
    }
    return { fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId, authority: edge.authority,
      connectivityRefs: clone(refs), passability: edge.passability,
      entersUnknownDeepWater: edge.entersUnknownDeepWater,
      localInstanceAuthority: clone(edge.localInstanceAuthority ?? null), programSettled: clone(edge.programSettled) };
  });
  const payload = { version: SOURCE_IMAGE_ROUTE_VERSION, mode: 'source-itinerary',
    planningStage, operationId, sourceIdentity: clone(sourceIdentity),
    actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true }, currentNodeId,
    steps, transitions, status: 'planned-unreviewed',
    validation: { sourceBound: true, actualPixelsDecoded: true, imageLicenseTraceVerified: true,
      passabilityProgramProvided: true, sceneQualified: false } };
  const digest = hash(JSON.stringify(payload));
  return freeze({ ...payload, routeId: `source-route-${digest.slice(0, 24)}`, digest,
    reviewGroups: steps.map((step) => ({ groupId: step.nodeId, nodeId: step.nodeId,
      slots: [step.slot], spatialPolicy: 'same-local-scene' })) });
}

/** Bind independently certified, already-occurred narrative segments to the
 * frozen route. Do not infer occurrence from a noun or a future plan; the
 * narrative framework provides these certificates after its own validators. */
export function createSourceRouteReviewGroups(route, { narrativeNodeBindings,
  currentEvidenceByNode, finalTextDigest, completedTransitions } = {}) {
  assertSourceImageRouteIntegrity(route);
  requireCondition(FINAL_TEXT_DIGEST.test(finalTextDigest || '') && Array.isArray(narrativeNodeBindings)
    && narrativeNodeBindings.length === 3 && currentEvidenceByNode,
    'SOURCE_ROUTE_NARRATIVE_BINDINGS_MISSING');
  requireCondition(Array.isArray(completedTransitions) && completedTransitions.length === 2
    && completedTransitions.every((edge, index) => edge.fromNodeId === route.transitions[index].fromNodeId
      && edge.toNodeId === route.transitions[index].toNodeId && edge.occurred === true
      && edge.routeDigest === route.digest && edge.finalTextDigest === finalTextDigest),
    'SOURCE_ROUTE_TRANSITIONS_NOT_NARRATED');
  const groups = route.steps.map((step, index) => {
    const binding = narrativeNodeBindings[index];
    const evidence = currentEvidenceByNode[step.nodeId];
    requireCondition(binding?.nodeId === step.nodeId && binding.occurrence === 'observed-after-settlement'
      && binding.routeDigest === route.digest && binding.finalTextDigest === finalTextDigest
      && sameIdentity(route.sourceIdentity, binding.sourceIdentity), 'SOURCE_ROUTE_NODE_NOT_NARRATED');
    requireCondition(text(binding.narrativeText) && evidence?.nodeId === step.nodeId
      && evidence.routeDigest === route.digest && evidence.finalTextDigest === finalTextDigest
      && evidence.authority === 'validated-current-node' && sameIdentity(route.sourceIdentity, evidence.sourceIdentity)
      && text(evidence.text) && Array.isArray(evidence.confirmedFactIds)
      && step.coreFactIds.every((id) => evidence.confirmedFactIds.includes(id)), 'SOURCE_ROUTE_LOCAL_EVIDENCE_MISSING');
    return { groupId: step.nodeId, nodeId: step.nodeId, slots: [index],
      spatialPolicy: 'same-local-scene', sourceIdentity: clone(route.sourceIdentity),
      routeDigest: route.digest, finalTextDigest, frameId: step.frameId, assetHash: step.assetHash,
      narrativeText: binding.narrativeText, evidenceText: evidence.text,
      localFacts: clone(step.localFacts), coreFactIds: [...step.coreFactIds],
      unconfirmedProperties: clone(step.unconfirmedProperties ?? []), credit: clone(step.credit) };
  });
  return freeze({ version: SOURCE_IMAGE_ROUTE_VERSION, mode: 'source-itinerary',
    routeId: route.routeId, routeDigest: route.digest, finalTextDigest, groups,
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true,
      transitions: clone(route.transitions) }, status: 'pending-pixel-semantic-review', sceneQualified: false });
}
