// Independent picture-path test: an authored, source-checked control story
// is not a successful model-generated turn. Defaults to offline inspection.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { verifyJourneyNarrativeBindings } from '../server/narrative/journey-occurrence.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { applySourceItinerary } from '../server/narrative/scene-itinerary.js';
import { validateSimplifiedSceneQuality } from '../server/narrative/simplified-quality.js';
import { buildCurrentSceneFinalText } from '../server/images/semantic-gate.js';
import { verifySourceItineraryImageSet } from '../server/images.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { completeSituationFromNarrative } from '../server/narrative/scene-generator.js';
import '../server/config.js';

const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const planFile = flag('plan') || 'artifacts/gameplay-validation/2026-10-08T14-26-45-234Z-source-itinerary.json';
const manuscript = flag('manuscript') || 'docs/PROSE_REFERENCE_2026-10-09.md';
const route = JSON.parse(await readFile(planFile, 'utf8')).routePlan;
const document = await readFile(manuscript, 'utf8');
const blocks = [...document.matchAll(/```text\s*\n([\s\S]*?)\n```/gu)];
if (blocks.length !== 1) throw new Error('control_manuscript_requires_one_plain_text_block');
const narrative = blocks[0][1].trim();
const catalog = await loadLevel37DevelopmentRouteCatalog();
const archive = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
const level = archive.entries.find((entry) => entry.slug === route.sourceIdentity.levelSlug).level;
const actionText = '沿已确认的局部路径前进，经过扶手水道，到圆拱通道';
const context = { isContinuation: true, levelTurn: 1, inventory: [],
  currentSourceNodeId: route.currentNodeId, previousPosition: '圆柱水厅',
  player: { hp: 100, energy: 94, sanity: 92, hydration: 94 } };
const card = applySourceItinerary(buildSceneCardFromContext({ level, actionText, context,
  turnContract: { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } } }),
{ route, currentNodeId: route.currentNodeId, sourcePage: level.url });
const finalScene = { narrative, effects: { hp: 0, sanity: 0, energy: -3, hydration: -2 },
  situation: completeSituationFromNarrative('', narrative),
  suggestedActions: ['观察圆拱通道的延伸方向', '沿已走过的路线退回', '留在当前位置休息'],
  statusText: card.result, temporaryAnchor: card.currentPosition, changed: [],
  sceneTitle: '行程图片控制样本，不是实际游戏生成' };
const quality = validateSimplifiedSceneQuality(finalScene, { ...context, actionText, sceneCard: card });
const bindings = verifyJourneyNarrativeBindings({ route, finalScene });
const budget = new GenerationBudget();
const at = new Date().toISOString();
const output = path.resolve(flag('output') || `artifacts/image-validation/${at.replace(/[:.]/gu, '-')}-picture-feasibility.json`);
const report = { clientDate: '2026-10-09', at, purpose: 'independent-image-path-control',
  manuscript, planFile, routeDigest: route.digest,
  finalScene, han: (narrative.match(/\p{Script=Han}/gu) ?? []).length,
  narrativeMachineCheck: quality, bindings, providerInvoked: false,
  modelGeneratedText: false, realGameplayQualified: false, sceneImageSetQualified: false };
const checkpoint = async () => { await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2)); };
await checkpoint();
// Do not spend vision calls to diagnose a bad/short/unbound control body.
if (process.argv.includes('--live') && report.han >= 700 && quality.valid && bindings.valid) {
  await withGenerationBudget(budget, async () => {
    try {
      report.providerInvoked = true;
      const buffers = new Map(catalog.frames.map((frame) => [frame.assetHash, frame.assetBuffer]));
      report.images = await verifySourceItineraryImageSet({ route, finalScene, ...bindings,
        finalText: buildCurrentSceneFinalText(finalScene), loadAsset: (step) => buffers.get(step.assetHash) });
      report.sceneImageSetQualified = report.images.valid && report.images.images.length === 3;
    } catch (error) { report.error = { code: error.code || error.name, message: error.message,
      issues: error.issues, providerCode: error.providerCode, providerStatus: error.providerStatus,
      retryable: error.retryable, retryAfterMs: error.retryAfterMs }; }
    finally { report.budget = budget.snapshot(); await checkpoint(); }
  });
}
await checkpoint();
console.log(JSON.stringify({ artifact: output, han: report.han,
  narrativeMachineCheck: quality.valid, errors: quality.errors.map(({ code }) => code),
  bindingValid: bindings.valid, bindingErrors: bindings.errors.map(({ code }) => code),
  providerInvoked: report.providerInvoked, sceneImageSetQualified: report.sceneImageSetQualified,
  modelGeneratedText: false, realGameplayQualified: false, budget: report.budget?.used, error: report.error?.code }));
if (!quality.valid || !bindings.valid || process.argv.includes('--live') && !report.sceneImageSetQualified) process.exitCode = 1;
