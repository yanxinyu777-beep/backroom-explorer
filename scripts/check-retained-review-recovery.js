// Actual frozen game pixels through the production local/joint gates.
// An isolated EXPIRED ledger models the old closed action; no model HTTP is
// permitted and the real player's ledger/save are never written here.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet } from '../server/images/verified-candidates.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';

const args = process.argv.slice(2);
if (args.length !== 1 || !/^--job=[a-f0-9]{64}$/u.test(args[0])) throw new Error('EXACT_RETAINED_JOB_REQUIRED');
const id = args[0].slice(6); const job = await retainedReviewStore.readJob(id);
if (!job) throw new Error('RETAINED_JOB_MISSING');
const buffers = await retainedReviewStore.loadBuffers(job);
const report = { jobId: id, scope: 'actual-retained-pixels-production-gate-replay', testLedgerIsNotPlayerLedger: true,
  textCalls: 0, imageGenerationCalls: 0, visionHttpCalls: 0, playerSaveChanged: false };
const hashLedger = async () => crypto.createHash('sha256').update(await readFile('.cache/generation-ledger.json')).digest('hex');
const before = await hashLedger();
const budget = new GenerationBudget(); budget.startedAt -= GENERATION_LIMITS.totalMs + 1000; budget.used.visionHttp = 4;
try {
  const candidates = job.input.assetHashes.map((hash, index) => ({ id: hash, source: 'generated', promptSlot: index,
    url: `/api/images/source/${hash}` }));
  const loadAsset = async (image) => ({ buffer: buffers[job.input.assetHashes.indexOf(image.id)] });
  const contract = buildImageSemanticContract({ currentEvidence: job.input.evidence, narrative: job.input.evidence });
  const localRejections = [];
  const verified = await verifyImageCandidates(candidates, { loadAsset, onRejected: (image, index, issues) => localRejections.push({ index, assetHash: image.id, issues }), visualSpecs: job.input.shots.map((focusObject) => ({
    evidenceText: job.input.evidence, focusObject, semanticContract: contract })) });
  report.localQualified = verified.length; report.scores = verified.map((image) => image.qualityScore);
  report.localRejections = localRejections;
  const verdict = await withGenerationBudget(budget, () => reviewVerifiedSceneImageSet(verified, {
    loadAsset, evidence: job.input.evidence }));
  report.productionGateAccepted = verdict.valid; report.issues = verdict.issues;
} catch (error) { report.error = { code: error.code, budgetKind: error.budgetKind, reviewFailurePhase: error.reviewFailurePhase }; }
report.testLedger = budget.snapshot(); report.playerLedgerFileUnchanged = before === await hashLedger();
const output = `artifacts/image-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-production-retained-recovery-${id.slice(0, 12)}.json`;
await mkdir('artifacts/image-validation', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, ...report })); if (!report.productionGateAccepted) process.exitCode = 1;
