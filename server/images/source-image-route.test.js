import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { compileSourceImageRoute, createSourceRouteReviewGroups, verifySourceRouteFramePixels, assertSourceImageRouteIntegrity } from './source-image-route.js';
import { buildSourceRouteCatalog } from './source-route-catalog.js';

// Synthetic contract fixtures only. A route compiled from these fixtures is
// explicitly not a semantic/quality certificate or a real game success.
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const identity = { sourceId: 'fixture-source', canon: 'fixture-canon', levelSlug: 'fixture-level', sourcePage: 'https://example.org/fixture-level' };
const buffers = await Promise.all([0, 1, 2].map((index) => sharp({ create: { width: 1024, height: 1024,
  channels: 3, background: { r: 70 + index * 20, g: 90, b: 100 } } }).png().toBuffer()));
const connection = { id: 'fixture:connected', text: '夹具中的房间与走廊相连。', textDigest: hash('夹具中的房间与走廊相连。'),
  sourceIdentity: identity, scope: 'general-layout', permitsLocalInstantiation: true };

function input() {
  const frames = buffers.map((assetBuffer, slot) => {
    const nodeId = `fixture-node-${slot}`;
    const sourceUrl = `https://example.org/fixture-${slot}.png`;
    const assetHash = hash(assetBuffer);
    return { frameId: `fixture-frame-${slot}`, nodeId, sourceIdentity: { ...identity },
      sourceUrl, assetBuffer, assetHash, width: 1024, height: 1024,
      localFacts: [{ id: `${nodeId}:core`, text: `第${slot}节点的测试观测。`, authority: 'source-image-observation',
        imageHash: assetHash, regionId: nodeId, observationStatus: 'confirmed', sourceIdentity: { ...identity } }],
      coreFactIds: [`${nodeId}:core`], sourceFactRefs: [structuredClone(connection)], knowledgeRules: [],
      unconfirmedProperties: ['水深'],
      credit: { imageLicenseVerified: true, permissionScope: 'this-image', imageUrl: sourceUrl,
        sourcePage: identity.sourcePage, creator: 'fixture creator', sourceStatement: '夹具许可声明，不是真图来源。',
        license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', modifications: '夹具未修改' },
      programSettled: { status: 'settled', authorized: true, positionText: '程序结算的夹具落脚点',
        visited: true, nodeId } };
  });
  return { sourceIdentity: { ...identity }, frames,
    selectedFrameIds: frames.map((frame) => frame.frameId), currentNodeId: frames[0].nodeId,
    actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true },
    connectivityRefs: [structuredClone(connection)], planningStage: 'before-prose', operationId: 'fixture-operation',
    routeEdges: [0, 1].map((slot) => ({ fromNodeId: frames[slot].nodeId, toNodeId: frames[slot + 1].nodeId,
      authority: 'program-selected-compatible-layout', connectivityRefIds: [connection.id],
      passability: 'settled-safe', entersUnknownDeepWater: false, programSettled: { traversed: true },
      localInstanceAuthority: { kind: 'program-local-instance', scope: 'current-route', decisionId: `fixture-decision-${slot}`,
        sourceIdentity: { ...identity }, basisRefIds: [connection.id] } })) };
}
function bindings(route) {
  const finalTextDigest = hash('fixture narrative, not literary acceptance');
  return { finalTextDigest,
    narrativeNodeBindings: route.steps.map((step) => ({ nodeId: step.nodeId, occurrence: 'observed-after-settlement',
      narrativeText: '只用于协议的夹具正文', sourceIdentity: identity, routeDigest: route.digest, finalTextDigest })),
    currentEvidenceByNode: Object.fromEntries(route.steps.map((step) => [step.nodeId, { nodeId: step.nodeId,
      text: '当前节点的已校验夹具取证，不是假称真图合格。', sourceIdentity: identity,
      authority: 'validated-current-node', routeDigest: route.digest, finalTextDigest,
      confirmedFactIds: [...step.coreFactIds] }])),
    completedTransitions: route.transitions.map((edge) => ({ fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId,
      occurred: true, routeDigest: route.digest, finalTextDigest })) };
}

test('explicitly settled three-node route is frozen, source-bound and never a display approval', async () => {
  const route = await compileSourceImageRoute(input());
  assert.equal(route.mode, 'source-itinerary'); assert.equal(route.steps.length, 3); assert.equal(route.transitions.length, 2);
  assert.equal(route.status, 'planned-unreviewed'); assert.equal(route.validation.sceneQualified, false);
  assert.equal(route.steps[0].acquisition.pixelDecodeVerified, true);
  assert.equal(route.steps[0].acquisition.width, 1024);
  assert.equal(route.qualityVerified, undefined);
  assert.equal(assertSourceImageRouteIntegrity(route), route);
  assert.equal(route.steps[0].assetBuffer, undefined);
  assert.ok(Object.isFrozen(route) && Object.isFrozen(route.steps[0].localFacts));
  const again = await compileSourceImageRoute(input());
  assert.equal(again.digest, route.digest);
});

test('stationary observation, unmatched current node and post-prose route creation are rejected', async () => {
  for (const edit of [
    (value) => { value.actionAuthority.canTraverseLocalRoute = false; },
    (value) => { value.actionAuthority.matchedCurrentNode = false; },
  ]) { const value = input(); edit(value); await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_MOVEMENT_UNAUTHORIZED' }); }
  const value = input(); value.planningStage = 'after-image-failure';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_NOT_PREPLANNED' });
});

test('catalog order cannot silently replace the actual current node or choose unknown/duplicate frames', async () => {
  let value = input(); value.currentNodeId = 'somewhere-else';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_START_MISMATCH' });
  value = input(); value.selectedFrameIds[2] = 'not-in-catalog';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_FRAME_UNKNOWN' });
  value = input(); value.selectedFrameIds[2] = value.selectedFrameIds[0];
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_THREE_STEPS_REQUIRED' });
});

test('world/source identity, actual hash, license and pixel facts cannot be assumed from URL membership', async () => {
  let value = input(); value.frames[1].sourceIdentity.canon = 'another-canon';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_SOURCE_MISMATCH' });
  value = input(); value.frames[1].assetHash = '0'.repeat(64);
  value.frames[1].localFacts[0].imageHash = value.frames[1].assetHash;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_PIXEL_HASH_MISMATCH' });
  value = input(); value.frames[1].credit.imageLicenseVerified = false;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_LICENSE_UNVERIFIED' });
  value = input(); value.frames[1].localFacts[0].observationStatus = 'uncertain';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_OBSERVATION_UNBOUND' });
});

test('actual raster decoding, dimensions and resolution remain mandatory', async () => {
  let value = input(); value.frames[0].width = 2048;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_PIXEL_METADATA_MISMATCH' });
  value = input(); value.frames[0].assetBuffer = Buffer.from('not an image'); value.frames[0].assetHash = hash(value.frames[0].assetBuffer);
  await assert.rejects(verifySourceRouteFramePixels(value.frames[0], identity), { code: 'SOURCE_ROUTE_RASTER_INVALID' });
  const small = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'white' } }).png().toBuffer();
  value = input(); value.frames[0].assetBuffer = small; value.frames[0].assetHash = hash(small);
  await assert.rejects(verifySourceRouteFramePixels(value.frames[0], identity), { code: 'SOURCE_ROUTE_RESOLUTION_TOO_LOW' });
});

test('unsafe or merely unconfirmed passage is never filled in as safe by the planner', async () => {
  for (const edit of [
    (edge) => { delete edge.passability; }, (edge) => { edge.passability = 'unknown'; },
    (edge) => { delete edge.entersUnknownDeepWater; }, (edge) => { edge.entersUnknownDeepWater = true; },
    (edge) => { edge.programSettled.traversed = false; },
  ]) {
    const value = input(); edit(value.routeEdges[0]);
    await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_PASSABILITY_UNSETTLED' });
  }
  const value = input(); delete value.frames[1].programSettled;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_NODE_UNSETTLED' });
  const minimal = input(); minimal.frames.forEach((frame) => {
    delete frame.programSettled.visited; delete frame.programSettled.nodeId;
  });
  assert.equal((await compileSourceImageRoute(minimal)).status, 'planned-unreviewed');
  const unauthorized = input(); unauthorized.frames[1].programSettled.authorized = false;
  await assert.rejects(compileSourceImageRoute(unauthorized), { code: 'SOURCE_ROUTE_NODE_UNSETTLED' });
});

test('general connectivity is not fixed photo adjacency or permission to instantiate every layout', async () => {
  let value = input(); value.routeEdges[0].authority = 'source-explicit-path';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_EXPLICIT_PATH_UNPROVED' });
  value = input(); value.connectivityRefs[0].permitsLocalInstantiation = false;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_GENERAL_RULE_NOT_PERMISSION' });
  value = input(); delete value.routeEdges[0].localInstanceAuthority;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_LOCAL_INSTANCE_UNBOUND' });
});

test('two connecting edges must preserve planned order and authentic source references', async () => {
  let value = input(); value.routeEdges[0].toNodeId = value.frames[2].nodeId;
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_EDGE_ORDER' });
  value = input(); value.routeEdges[0].connectivityRefIds = ['invented-reference'];
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_CONNECTION_REFERENCE_MISSING' });
  value = input(); value.connectivityRefs[0].text = 'A fake rewritten rule';
  await assert.rejects(compileSourceImageRoute(value), { code: 'SOURCE_ROUTE_REFERENCE_UNBOUND' });
});

test('review grouping permits different local geometry but only with ordered already-occurred evidence', async () => {
  const route = await compileSourceImageRoute(input());
  const result = createSourceRouteReviewGroups(route, bindings(route));
  assert.equal(result.groups.length, 3);
  assert.equal(result.continuity.distinctNodeGeometryMayDiffer, true);
  assert.ok(result.groups.every((group) => group.spatialPolicy === 'same-local-scene'));
  assert.deepEqual(result.groups[0].unconfirmedProperties, ['水深']);
  assert.equal(result.sceneQualified, false); assert.equal(result.status, 'pending-pixel-semantic-review');
  const short = bindings(route);
  short.finalTextDigest = short.finalTextDigest.slice(0, 24);
  short.narrativeNodeBindings.forEach((binding) => { binding.finalTextDigest = short.finalTextDigest; });
  Object.values(short.currentEvidenceByNode).forEach((evidence) => { evidence.finalTextDigest = short.finalTextDigest; });
  short.completedTransitions.forEach((edge) => { edge.finalTextDigest = short.finalTextDigest; });
  assert.equal(createSourceRouteReviewGroups(route, short).groups.length, 3);
  short.finalTextDigest = 'arbitrary-approval-label';
  assert.throws(() => createSourceRouteReviewGroups(route, short), { code: 'SOURCE_ROUTE_NARRATIVE_BINDINGS_MISSING' });
});

test('a future plan or a reordered story cannot bind images of completed arrival', async () => {
  const route = await compileSourceImageRoute(input());
  let bound = bindings(route); bound.narrativeNodeBindings[1].occurrence = 'future-plan';
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_NODE_NOT_NARRATED' });
  bound = bindings(route); bound.narrativeNodeBindings.reverse();
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_NODE_NOT_NARRATED' });
});

test('missing core facts, wrong node evidence and uncompleted connections cannot produce review groups', async () => {
  const route = await compileSourceImageRoute(input());
  let bound = bindings(route); bound.currentEvidenceByNode[route.steps[1].nodeId].confirmedFactIds = [];
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_LOCAL_EVIDENCE_MISSING' });
  bound = bindings(route); bound.currentEvidenceByNode[route.steps[1].nodeId].nodeId = route.steps[0].nodeId;
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_LOCAL_EVIDENCE_MISSING' });
  bound = bindings(route); bound.completedTransitions[0].occurred = false;
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_TRANSITIONS_NOT_NARRATED' });
});

test('later image failure cannot rewrite the frozen route or bind a different final draft', async () => {
  const route = await compileSourceImageRoute(input());
  const changed = structuredClone(route); changed.steps[2].nodeId = 'newly-invented-destination';
  assert.throws(() => createSourceRouteReviewGroups(changed, bindings(route)), { code: 'SOURCE_ROUTE_PLAN_CHANGED' });
  const bound = bindings(route); bound.currentEvidenceByNode[route.steps[2].nodeId].finalTextDigest = hash('other-draft');
  assert.throws(() => createSourceRouteReviewGroups(route, bound), { code: 'SOURCE_ROUTE_LOCAL_EVIDENCE_MISSING' });
});

test('catalog carries image-specific attribution and never assigns safe passage or visited state', () => {
  const value = input();
  const observations = { sourceId: identity.sourceId, canon: identity.canon, sourcePage: identity.sourcePage,
    level: identity.levelSlug, nodes: value.frames.map((frame) => ({ nodeId: frame.nodeId,
      imageUrl: frame.sourceUrl, localFile: 'untrusted-path-not-read', sha256: frame.assetHash,
      width: frame.width, height: frame.height, visibleProperties: [frame.localFacts[0].text], unconfirmedProperties: ['水深'] })) };
  const creditManifest = { ...observations, sourceStatement: 'test-only image credit', creator: 'fixture creator',
    license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    images: value.frames.map((frame) => ({ url: frame.sourceUrl, imageLicenseVerified: true })) };
  const catalog = buildSourceRouteCatalog({ sourceIdentity: identity, observations, creditManifest,
    sourceImageUrls: value.frames.map((frame) => frame.sourceUrl),
    assetBuffers: Object.fromEntries(value.frames.map((frame) => [frame.nodeId, frame.assetBuffer])),
    corePropertiesByNode: Object.fromEntries(value.frames.map((frame) => [frame.nodeId, [0]])) });
  assert.equal(catalog.sceneQualified, false); assert.equal(catalog.adjacencyVerified, false);
  assert.equal(catalog.frames[0].programSettled, undefined);
  assert.equal(catalog.frames[0].credit.modifications, '未修改原始像素');
  creditManifest.images[0].imageLicenseVerified = false;
  assert.throws(() => buildSourceRouteCatalog({ sourceIdentity: identity, observations, creditManifest,
    sourceImageUrls: value.frames.map((frame) => frame.sourceUrl), assetBuffers: {}, corePropertiesByNode: {} }),
  { code: 'SOURCE_CATALOG_MEDIA_UNLICENSED' });
});
