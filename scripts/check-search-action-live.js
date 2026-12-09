// One bounded real action integration. Isolated state, real retained source
// and pixels. --live is mandatory; new pixels additionally require the
// explicit --allow-new-images flag, still within production action limits.
import crypto from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { createLevelResourceCache } from '../server/level-resource-cache.js';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../src/content-contract.js';
import { continueStoryStreaming } from '../server/story.js';
import { buildContinuationContext } from '../server/story.js';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { applyTurn } from '../src/gameState.js';
import { prepareTurnCommit } from '../src/turn-commit.js';
import { buildSceneImages } from '../server/backrooms.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';

const replayArg = process.argv.slice(2).find((arg) => /^--replay=2026-[\dTZ-]+-search-action-live\.json$/u.test(arg));
if (process.argv.slice(2).some((arg) => !['--live', '--allow-new-images', replayArg].includes(arg))) throw new Error('INVALID_ARGUMENT');
if (!process.argv.includes('--live')) { console.log(JSON.stringify({ scope: 'single-isolated-search-action', modelCalls: 0,
  note: 'Use --live only for the explicit bounded integration.' })); process.exit(0); }
loadEnvironment();
const jobId = '3d987ed278ea14b2d7c6545616fe5b79a6bd9d28ba6a2de5f0e3a162060121b8';
const job = await retainedReviewStore.readJob(jobId); const verdict = await retainedReviewStore.readResult(job);
if (!verdict?.valid) throw new Error('EXISTING_REAL_IMAGE_VERDICT_REQUIRED');
const level = await createLevelResourceCache().get('level-c-770');
if (!level) throw new Error('REAL_SOURCE_REQUIRED');
const operationId = `isolated-search-${crypto.randomUUID()}`;
const inventoryNames = ['手电筒', '杏仁水', '绷带', '旧笔记本', '短铅笔', '备用电池'];
const previous = { narrative: job.input.evidence, situation: '', statusText: '位于本层卫生间。',
  temporaryAnchor: '房间', suggestedActions: ['找食物'], sceneImages: [] };
const ids = ['d5ff2b11f8309ee2f205823a1ce4b7d450f6b32a', '94ae0cdc654ddd51709ff992e782d9fb1c18edb4', '05d3ba3401acca51479b09cac7c942e784a9c521'];
for (const [index, id] of ids.entries()) {
  const bytes = await readFile(`.cache/cogview/${id}.img`);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== job.input.assetHashes[index]) throw new Error('ORIGINAL_PIXEL_BINDING_REQUIRED');
}
previous.sceneImages = ids.map((id) => ({ id, source: 'generated', url: `/api/images/generated/${id}`, qualityVerified: true,
  qualityScore: 100, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed',
  semanticContractDigest: job.id, finalTextDigest: 'isolated-retained-material-state', finalTextFingerprint: sceneTextFingerprint(previous) }));
const state = { runId: operationId, currentLevel: level, currentScene: previous, turnCount: 0, levelTurn: 0,
  action: '找食物', player: { hp: 100, sanity: 100, energy: 80, hydration: 80 }, inventory: inventoryNames.map((name) => ({ name, quantity: 1 })),
  logs: [], history: [], elapsedMinutes: 0, transitionWindow: { soft: 99, hard: 99 } };
// A separate scoped integration may exercise normal missing-picture repair;
// it never resets a player's spent operation. Without the explicit flag this
// diagnostic remains retained-pixels-only. Both modes are below game limits.
const allowNewImages = process.argv.includes('--allow-new-images');
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, ...(replayArg ? { textCalls: 1, textHttp: 1 } : {}), imageHttp: allowNewImages ? GENERATION_LIMITS.imageHttp : 0, visionHttp: allowNewImages ? GENERATION_LIMITS.visionHttp : 1 } });
const ledgerHash = async () => crypto.createHash('sha256').update(await readFile('.cache/generation-ledger.json')).digest('hex');
const before = await ledgerHash(); const original = JSON.stringify(state);
const report = { scope: 'single-isolated-real-search-and-retained-image-action', action: state.action, playerSaveChanged: false,
  priorSceneIsRetainedMaterialFixture: true, imageGenerationHttpLimit: budget.limits.imageHttp, visionHttpLimit: budget.limits.visionHttp, events: [] };
const signal = AbortSignal.timeout(420000);
try {
  const next = await withGenerationBudget(budget, async () => {
    let payload;
    if (replayArg) {
      const retained = JSON.parse(await readFile(`artifacts/gameplay-validation/${replayArg.slice(9)}`, 'utf8'));
      if (!retained.narrative || !retained.textQuality?.passed) throw new Error('REAL_RETAINED_PROSE_REQUIRED');
      report.textOrigin = 'retained-real-Spark-prose-revalidated-by-production-pruning';
      report.scope = 'isolated-retained-real-text-and-original-pixels-production-replay';
      report.originalHan = retained.han; report.textReplayOnly = true;
      const generated = await generateSceneWithSceneCard({ level, actionText: state.action, context: buildContinuationContext(state),
        singleDraft: true, splitDrafting: false, signal, modelComplete: async () => retained.narrative });
      const { _sceneCard, _qualityResult, ...scene } = generated;
      payload = { scene: { ...scene, textQuality: { score: _qualityResult.score, passed: _qualityResult.valid,
        errors: _qualityResult.errors, warnings: _qualityResult.warnings } } };
      report.events.push('retained_text_revalidated');
    } else await continueStoryStreaming(state, (event, data) => { report.events.push(event);
      if (event === 'progress') console.log(JSON.stringify({ phase: data.phase, message: data.message }));
      if (event === 'complete') payload = data;
    }, { signal });
    if (!payload?.scene) throw new Error('REAL_ACTION_COMPLETE_REQUIRED');
    payload.scene.generationOperationId = operationId;
    report.narrative = payload.scene.narrative; report.han = (report.narrative.match(/\p{Script=Han}/gu) || []).length;
    report.textQuality = payload.scene.textQuality; report.actionKind = payload.scene._sceneCard?.actionResolution?.actionKind;
    return prepareTurnCommit(applyTurn(state, state.action, payload), { operationId, signal,
      previousScene: previous, previousLevelSlug: level.slug,
      fetchImages: async (candidate) => buildSceneImages(candidate.currentLevel, { ...candidate.currentScene,
        runId: operationId, sceneKey: `isolated-search:${operationId}`, turnCount: candidate.turnCount,
        levelTurn: candidate.levelTurn, actionText: state.action, previousScene: candidate.previousScene,
        previousLevelSlug: candidate.previousLevelSlug, generationAttempt: candidate.generationAttempt, signal }),
    });
  });
  report.completed = true; report.sceneImages = next.currentScene.sceneImages.length; report.turnCount = next.turnCount;
  report.effects = next.currentScene.effects; report.imageIds = next.currentScene.sceneImages.map((image) => image.id);
  report.allImagesRebound = next.currentScene.sceneImages.every((image) => image.reboundFromPreviousScene);
} catch (error) { report.completed = false; report.error = { code: error.code, message: error.message,
  budgetKind: error.budgetKind, reasons: error.imageReasons, reviewFailurePhase: error.reviewFailurePhase };
  if (error.rejectedNarrative) report.rejectedNarrative = error.rejectedNarrative;
  if (error.qualityResult) report.quality = error.qualityResult;
}
report.budget = budget.snapshot(); report.originalFixtureStateUnchanged = original === JSON.stringify(state);
report.playerLedgerFileUnchanged = before === await ledgerHash();
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-search-action-live.json`;
await mkdir('artifacts/gameplay-validation', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, completed: report.completed, han: report.han, images: report.sceneImages,
  error: report.error, budget: report.budget, playerLedgerFileUnchanged: report.playerLedgerFileUnchanged }));
if (!report.completed) process.exitCode = 1;
