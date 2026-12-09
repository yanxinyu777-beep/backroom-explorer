import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { applySourceItinerary } from './scene-itinerary.js';
import { buildSingleScenePrompt } from './scene-blocks.js';

// Contract-only fixture: no claim of actual acquired/approved game images.
function fixtureRoute() {
  const sourceIdentity = { sourceId: 'fixture', canon: 'fixture', levelSlug: 'level-fixture',
    sourcePage: 'https://example.test/level-fixture' };
  const reference = { id: 'connection', text: '测试连接', authority: 'source-text',
    sourceIdentity, textDigest: crypto.createHash('sha256').update('测试连接').digest('hex') };
  const steps = ['房间', '走廊', '前厅'].map((positionText, slot) => ({ slot, nodeId: `node-${slot}`,
    frameId: `frame-${slot}`, assetHash: String(slot).repeat(64), sourceIdentity,
    programSettled: { authorized: true, status: 'settled', positionText },
    localFacts: [{ id: `fact-${slot}`, text: `${positionText}墙面有条纹。`, authority: 'source-image-observation',
      observationStatus: 'confirmed', sourceIdentity, imageHash: String(slot).repeat(64), regionId: `node-${slot}` }],
    coreFactIds: [`fact-${slot}`], sourceFactRefs: [reference], knowledgeRules: [] }));
  const payload = { version: 'source-image-route-v1', mode: 'source-itinerary', planningStage: 'before-prose',
    operationId: 'fixture-only', sourceIdentity, currentNodeId: 'node-0',
    actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true }, steps,
    transitions: [0, 1].map((slot) => ({ fromNodeId: `node-${slot}`, toNodeId: `node-${slot + 1}`,
      passability: 'settled-safe', entersUnknownDeepWater: false, programSettled: { traversed: true },
      authority: 'program-selected-compatible-layout', localInstanceAuthority: { kind: 'program-local-instance' },
      connectivityRefs: [reference] })), status: 'planned-unreviewed',
    validation: { sourceBound: true, actualPixelsDecoded: true, imageLicenseTraceVerified: true,
      passabilityProgramProvided: true, sceneQualified: false } };
  const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { ...payload, digest, routeId: `source-route-${digest.slice(0, 24)}`, reviewGroups: [] };
}
const card = () => ({ levelSlug: 'level-fixture', action: '穿过走廊进入前厅',
  actionResolution: { authorized: true, actionKind: 'traverse', capabilityIds: [], resolvedItems: {} },
  narrativeActionAuthority: { canRelocate: true, inventoryItems: [], sceneObjects: ['房间'] },
  levelFacts: { allowedFacts: ['不能把旧房间规则当新前厅所见。'] }, protagonist: {},
  forbiddenTerms: ['条纹', '怪物'], newFact: '旧房间', newQuestion: '旧疑问' });

test('服务器已授权三节点事实贯通短任务、校验及终点，不继承旧场景异常', () => {
  const before = card(); const route = fixtureRoute();
  const next = applySourceItinerary(before, { route, currentNodeId: 'node-0', sourcePage: route.sourceIdentity.sourcePage });
  assert.equal(buildSingleScenePrompt(next), next.journeyWritingTask.user);
  assert.match(buildSingleScenePrompt(next), /起初.*房间/u);
  assert.match(buildSingleScenePrompt(next), /路上.*走廊/u);
  assert.match(buildSingleScenePrompt(next), /到达.*前厅/u);
  assert.equal(next.currentPosition, '前厅');
  assert.equal(next.newQuestion, '');
  assert.ok(next.levelFacts.validationFacts.some((value) => value.includes('前厅')));
  assert.deepEqual(next.forbiddenTerms, ['怪物']);
  assert.equal(before.newQuestion, '旧疑问');
  assert.equal(next.imageItinerary.qualityVerified, undefined);
});

test('观察、未授权移动、错起点/层级/来源及改过路线不能进入行程创作', () => {
  const route = fixtureRoute(); const options = { route, currentNodeId: 'node-0', sourcePage: route.sourceIdentity.sourcePage };
  for (const [input, supplied] of [
    [{ ...card(), narrativeActionAuthority: { canRelocate: false } }, options],
    [{ ...card(), actionResolution: { authorized: false } }, options],
    [{ ...card(), levelSlug: 'another-level' }, options],
    [card(), { ...options, currentNodeId: 'node-2' }],
    [card(), { ...options, sourcePage: 'https://another.example/level' }],
  ]) assert.throws(() => applySourceItinerary(input, supplied), /SOURCE_ITINERARY_ACTION_OR_START_UNBOUND/u);
  route.steps[2].programSettled.positionText = '陌生终点';
  assert.throws(() => applySourceItinerary(card(), options), /SOURCE_ROUTE_PLAN_CHANGED/u);
});
