// Offline only. Reparse a retained real provider response against its exact
// pixels/materials. Never calls a model or reopens a player action allowance.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { replayStoredReviewProtocol, preserveStoredProtocolRejections } from '../server/images/scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';

const args = process.argv.slice(2);
if (args.length !== 1 || !/^--job=[a-f0-9]{64}$/u.test(args[0])) throw new Error('EXACT_RETAINED_JOB_REQUIRED');
const id = args[0].slice(6); const job = await retainedReviewStore.readJob(id);
if (!job) throw new Error('RETAINED_JOB_MISSING');
const report = { jobId: id, scope: 'offline-retained-final-response-replay', playerSaveChanged: false, textCalls: 0,
  imageGenerationCalls: 0, visionHttpCalls: 0, assetHashes: job.input.assetHashes };
const budget = new GenerationBudget({ limits: { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0,
  textMs: 0, totalMs: 60000 } });
const ledgerHash = async () => crypto.createHash('sha256').update(await readFile('.cache/generation-ledger.json')).digest('hex');
const before = await ledgerHash();
try {
  const buffers = await retainedReviewStore.loadBuffers(job);
  const protocol = await retainedReviewStore.readProtocolFailure(job);
  const options = { evidence: job.input.evidence, shots: job.input.shots, generationLabels: job.input.generationLabels };
  const parsed = await withGenerationBudget(budget, () => replayStoredReviewProtocol(protocol, buffers, options));
  if (!parsed) throw Object.assign(new Error('RETAINED_FINAL_RESPONSE_INCOMPLETE'), { code: 'RETAINED_FINAL_RESPONSE_INCOMPLETE' });
  const checked = preserveStoredProtocolRejections(parsed, protocol, options);
  await retainedReviewStore.recordResult(job, checked);
  report.completedVerdict = true; report.qualified = checked.valid;
  report.issues = [...checked.setIssues, ...checked.images.flatMap((image) => image.issues)];
} catch (error) { report.error = { code: error.code, reviewFailurePhase: error.reviewFailurePhase }; }
report.budget = budget.snapshot(); report.playerLedgerFileUnchanged = before === await ledgerHash();
const output = `artifacts/image-validation/2026-10-10-offline-retained-review-${id.slice(0, 12)}.json`;
await mkdir('artifacts/image-validation', { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }));
if (!report.qualified) process.exitCode = 1;
