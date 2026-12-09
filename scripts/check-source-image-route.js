import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { compileSourceImageRoute, createSourceRouteReviewGroups, verifySourceRouteFramePixels } from '../server/images/source-image-route.js';

// Existing real pixels and source artifacts only. Settlement and narrative
// certificates must be supplied by the root framework; never synthesize them.
const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const output = path.resolve(flag('output') || 'artifacts/image-validation/2026-10-07-source-route-catalog.json');
const catalog = await loadLevel37DevelopmentRouteCatalog();
const frames = [];
for (const frame of catalog.frames) {
  frames.push({ frameId: frame.frameId, nodeId: frame.nodeId,
    acquisition: await verifySourceRouteFramePixels(frame, catalog.sourceIdentity),
    coreFacts: frame.localFacts.filter((fact) => frame.coreFactIds.includes(fact.id)),
    localFacts: frame.localFacts, unconfirmedProperties: frame.unconfirmedProperties,
    credit: frame.credit, sceneQualified: false });
}
const report = { clientDate: '2026-10-07', checkedAt: new Date().toISOString(),
  sampleScope: 'isolated-development-only', sourceIdentity: catalog.sourceIdentity,
  modelHttpCalls: { text: 0, generation: 0, vision: 0 }, actualFilesDecoded: frames.length,
  frames, connectivityRefs: catalog.connectivityRefs,
  catalogStatus: catalog.status, directPhotoAdjacencyProved: false,
  programSettlementProvided: Boolean(flag('settlement')), routePlan: null,
  sceneQualified: false, approvedSceneImageCount: 0 };
if (flag('settlement')) {
  try {
    const settlement = JSON.parse(await readFile(path.resolve(flag('settlement')), 'utf8'));
    report.routePlan = await compileSourceImageRoute({ sourceIdentity: catalog.sourceIdentity,
      frames: catalog.frames.map((frame) => ({ ...frame, programSettled: settlement.nodeSettlements?.[frame.nodeId] })),
      selectedFrameIds: settlement.selectedFrameIds, routeEdges: settlement.routeEdges,
      connectivityRefs: catalog.connectivityRefs, currentNodeId: settlement.currentNodeId,
      actionAuthority: settlement.actionAuthority, planningStage: settlement.planningStage,
      operationId: settlement.operationId });
    if (flag('bindings')) {
      const bindings = JSON.parse(await readFile(path.resolve(flag('bindings')), 'utf8'));
      report.reviewGroups = createSourceRouteReviewGroups(report.routePlan, bindings);
    }
  } catch (error) {
    report.rejection = String(error.code || 'SOURCE_ROUTE_DIAGNOSTIC_FAILED').replace(/[^a-z0-9_-]/giu, '').slice(0, 80);
    process.exitCode = 1;
  }
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({ output, sampleScope: report.sampleScope, actualFilesDecoded: frames.length,
  verifiedDimensions: frames.map((frame) => ({ frameId: frame.frameId, ...frame.acquisition })),
  programSettlementProvided: report.programSettlementProvided, routeCompiled: Boolean(report.routePlan),
  sceneQualified: false, approvedSceneImageCount: 0, modelHttpCalls: report.modelHttpCalls,
  ...(report.rejection ? { rejection: report.rejection } : {}) }, null, 2));
