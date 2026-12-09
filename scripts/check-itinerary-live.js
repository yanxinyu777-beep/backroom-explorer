// Isolated, opt-in development scene; never reads/modifies player localStorage,
// shrinks the random pool, changes the live server or approves a failed draft.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { compileSourceImageRoute } from '../server/images/source-image-route.js';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { verifyJourneyNarrativeBindings } from '../server/narrative/journey-occurrence.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { buildCurrentSceneFinalText } from '../server/images/semantic-gate.js';
import { verifySourceItineraryImageSet } from '../server/images.js';
import '../server/config.js';

const catalog = await loadLevel37DevelopmentRouteCatalog();
const chosen = catalog.suggestedFrameOrder.map((id) => catalog.frames.find((frame) => frame.frameId === id));
const positions = [
  { positionText: '圆柱水厅', movementTargets: ['圆柱水厅', '圆柱厅'] },
  { positionText: '扶手水道', movementTargets: ['扶手水道', '扶手通道', '带扶手的水道'] },
  { positionText: '圆拱通道', movementTargets: ['圆拱通道', '圆拱水道', '拱洞通道'] },
];
const operationId = `validation-itinerary-${crypto.randomUUID()}`;
// A source-compatible session instance, not a claim about the photos' actual
// adjacency or a measurement of depicted water. This isolated game instance
// selects shallow peripheral footing and does not enter unknown deep water.
// No new platform, material, item, entity or layer rule is created.
const instance = { kind: 'program-local-instance', scope: 'current-route', decisionId: operationId,
  sourceIdentity: catalog.sourceIdentity, basisRefIds: catalog.connectivityRefs.map(({ id }) => id) };
const plan = await compileSourceImageRoute({ sourceIdentity: catalog.sourceIdentity,
  frames: catalog.frames.map((frame) => ({ ...frame,
    programSettled: { status: 'settled', authorized: true, visited: true, nodeId: frame.nodeId,
      ...positions[chosen.findIndex((chosenFrame) => chosenFrame.nodeId === frame.nodeId)] } })),
  selectedFrameIds: catalog.suggestedFrameOrder, currentNodeId: chosen[0].nodeId,
  actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true },
  planningStage: 'before-prose', operationId, connectivityRefs: catalog.connectivityRefs,
  routeEdges: [0, 1].map((index) => ({ fromNodeId: chosen[index].nodeId, toNodeId: chosen[index + 1].nodeId,
    authority: 'program-selected-compatible-layout', connectivityRefIds: instance.basisRefIds,
    passability: 'settled-safe', entersUnknownDeepWater: false,
    localInstanceAuthority: instance, programSettled: { traversed: true,
      chosenFooting: 'session-selected-shallow-periphery', sourceClaimsExactDepth: false } })),
});
const raw = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
const level = raw.entries.find((entry) => entry.slug === 'level-37').level;
const budget = new GenerationBudget();
const at = new Date().toISOString();
const workshop = process.argv.includes('--workshop');
const routeChapters = process.argv.includes('--route-chapters');
const writingTaskMode = routeChapters ? 'route-chapters' : workshop ? 'workshop' : 'standard';
const report = { clientDate: '2026-10-09', at, mode: 'isolated-development-only',
  writingTaskMode,
  routePlan: plan, directPhotoAdjacencyProved: false, sourceClaimsExactDepth: false,
  sourceCompatibleLocalInstanceSelected: true, modelInvoked: false, qualified: false };
const output = path.resolve('artifacts/gameplay-validation', `${at.replace(/[:.]/gu, '-')}-source-itinerary.json`);
const checkpoint = async () => { await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2)); };
await checkpoint();
if (process.argv.includes('--live')) {
  process.env.TEXT_DIAGNOSTICS = 'true';
  await withGenerationBudget(budget, async () => {
    try {
      report.modelInvoked = true;
      const scene = await generateSceneWithSceneCard({ level,
        actionText: '沿已确认的局部路径前进，经过扶手水道，到圆拱通道',
        context: { isContinuation: true, levelTurn: 1, currentSourceNodeId: chosen[0].nodeId,
          previousPosition: '圆柱水厅', previousOutcome: '在圆柱水厅入口看清了柱体与亮斑',
          player: { hp: 100, energy: 94, sanity: 92, hydration: 94 }, inventory: [], },
        turnContract: { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } },
        sourceRoute: plan, singleDraft: true,
        writingTaskMode,
        supportFactIdsByNode: workshop || routeChapters ? Object.fromEntries(plan.steps.map((step) => [step.nodeId,
          step.localFacts.filter((fact) => !step.coreFactIds.includes(fact.id)).slice(routeChapters ? -2 : -1).map(({ id }) => id)])) : {},
        onProgress: (progress) => { (report.progress ??= []).push(progress);
          if (progress.phase === 'model_call') console.log(JSON.stringify({ phase: 'creative-call', attempt: progress.attempt })); },
      });
      const { _sceneCard, _qualityResult, _revisionHistory, ...finalScene } = scene;
      report.finalScene = finalScene; report.machineQuality = _qualityResult; report.revisions = _revisionHistory;
      report.bindings = verifyJourneyNarrativeBindings({ route: plan, finalScene });
      report.han = (finalScene.narrative.match(/\p{Script=Han}/gu) ?? []).length;
      console.log(JSON.stringify({ stage: 'text', han: report.han, bindingValid: report.bindings.valid }));
      await checkpoint();
      // Pixel review is optional and never performed for an unbound draft.
      if (process.argv.includes('--images') && report.bindings.valid) {
        const byHash = new Map(catalog.frames.map((frame) => [frame.assetHash, frame.assetBuffer]));
        report.images = await verifySourceItineraryImageSet({ route: plan, finalScene,
          finalText: buildCurrentSceneFinalText(finalScene), ...report.bindings,
          loadAsset: (step) => byHash.get(step.assetHash) });
      }
    } catch (error) {
      report.error = { code: error.code || error.name, message: error.message,
        ...(error.qualityResult ? { quality: error.qualityResult } : {}),
        ...(error.rejectedNarrative ? { rejectedNarrative: error.rejectedNarrative } : {}),
        ...(error.issues ? { issues: error.issues } : {}) };
    } finally { report.budget = budget.snapshot(); await checkpoint(); }
  });
}
report.note = 'Even machine completion requires independent literary/original-pixel acceptance. Never published to player save.';
await checkpoint();
console.log(JSON.stringify({ artifact: output, modelInvoked: report.modelInvoked,
  textComplete: Boolean(report.finalScene), imageComplete: report.images?.images?.length === 3,
  qualified: false, budget: report.budget?.used, error: report.error?.code }));
if (process.argv.includes('--live') && (!report.finalScene || report.error)) process.exitCode = 1;
