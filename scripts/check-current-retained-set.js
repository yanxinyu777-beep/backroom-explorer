// Bounded quality validation of exact retained originals through CURRENT
// production gates. No story/image generation, no player ledger reset.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet } from '../server/images/verified-candidates.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
import { VISUAL_REVIEW_MODEL, PIXEL_OBSERVATION_VERSION } from '../server/images/scene-visual-review.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';
const args = process.argv.slice(2);
if (args.some((arg) => !['--live', '--offline'].includes(arg) && !/^--job=[a-f0-9]{64}$/u.test(arg))
  || args.includes('--live') && args.includes('--offline')) throw new Error('INVALID_ARGUMENT');
if (!args.includes('--live') && !args.includes('--offline')) { console.log(JSON.stringify({ modelRequests: 0 })); process.exit(0); }
const id = args.find((arg) => arg.startsWith('--job='))?.slice(6); if (!id) throw new Error('EXACT_RETAINED_INPUT_REQUIRED');
loadEnvironment();
const job = await retainedReviewStore.readJob(id); const buffers = await retainedReviewStore.loadBuffers(job);
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const before = hash(await readFile('.cache/generation-ledger.json'));
const offline = args.includes('--offline');
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, textCalls: 0, textHttp: 0, imageHttp: 0,
  ...(offline ? { visionHttp: 0 } : {}) } });
const report = { scope: offline ? 'offline-exact-originals-production-review-no-model-http' : 'isolated-exact-existing-originals-current-production-review', jobId: id,
  currentModel: VISUAL_REVIEW_MODEL, pixelVersion: PIXEL_OBSERVATION_VERSION, originalHashes: job.input.assetHashes,
  playerSaveChanged: false, bodyChanged: false, originalActionReopened: false };
try {
  await withGenerationBudget(budget, async () => {
    const contract = buildImageSemanticContract({ currentEvidence: job.input.evidence, narrative: job.input.evidence });
    const candidates = job.input.assetHashes.map((id, index) => ({ id, promptSlot: index,
      source: 'generated', url: `/api/images/source/${id}` }));
    const loadAsset = async (image) => ({ buffer: buffers[job.input.assetHashes.indexOf(image.id)] });
    const localRejections = [];
    const verified = await verifyImageCandidates(candidates, { loadAsset, onRejected: (image, index, issues) => localRejections.push({ index, assetHash: image.id, issues }),
      visualSpecs: job.input.shots.map((focusObject) => ({ evidenceText: job.input.evidence, focusObject, semanticContract: contract })) });
    report.localQualified = verified.length;
    report.localRejections = localRejections;
    report.review = await reviewVerifiedSceneImageSet(verified, { loadAsset, evidence: job.input.evidence });
    report.qualified = report.review.valid;
  });
} catch (error) { report.error = { code: error.code, phase: error.reviewFailurePhase, budgetKind: error.budgetKind,
  reviewJobId: error.reviewJobId }; }
report.budget = budget.snapshot();
report.allOriginalsUnchanged = (await retainedReviewStore.loadBuffers(job)).every((bytes, index) => hash(bytes) === job.input.assetHashes[index]);
report.playerLedgerFileUnchanged = before === hash(await readFile('.cache/generation-ledger.json'));
await mkdir('artifacts/image-validation', { recursive: true });
const output = `artifacts/image-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-current-retained-set-${id.slice(0,12)}.json`;
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, qualified: report.qualified || false, localQualified: report.localQualified,
  issues: report.review?.issues, error: report.error, budget: report.budget,
  allOriginalsUnchanged: report.allOriginalsUnchanged, playerLedgerFileUnchanged: report.playerLedgerFileUnchanged }));
if (!report.qualified) process.exitCode = 1;
