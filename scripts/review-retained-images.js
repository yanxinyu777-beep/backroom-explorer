// Explicit one-HTTP recovery audit of frozen pixels/materials. It does not
// reset the player's original ledger, compose text or regenerate images.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { loadEnvironment } from '../server/config.js';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
import { reviewSceneImageSet, preserveStoredProtocolRejections, VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from '../server/images/scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';

if (process.argv.some((arg, index) => index > 1 && arg !== '--live' && !/^--job=[a-f0-9]{64}$/u.test(arg)
  && !/^--approval=[a-z][a-z0-9-]{0,63}$/u.test(arg))) throw new Error('RETAINED_REVIEW_CLI_ARGUMENT_INVALID');
const id = process.argv.find((arg) => arg.startsWith('--job='))?.slice(6);
const approval = process.argv.find((arg) => arg.startsWith('--approval='))?.slice(11) || '';
if (!process.argv.includes('--live')) {
  console.log(JSON.stringify({ jobs: (await retainedReviewStore.list()).map((job) => ({ id: job.id,
    createdAt: job.createdAt, model: job.input.model, reviewVersion: job.input.reviewVersion })), modelCalls: 0 }));
  process.exit(0);
}
if (!id || VISUAL_REVIEW_MODEL !== 'glm-4.1v-thinking-flash') throw new Error('RETAINED_REVIEW_EXPLICIT_FREE_JOB_REQUIRED');
loadEnvironment();
const job = await retainedReviewStore.readJob(id);
if (!job || job.input.model !== VISUAL_REVIEW_MODEL || job.input.reviewVersion !== VISUAL_REVIEW_VERSION) throw new Error('RETAINED_REVIEW_JOB_STALE');
const report = { clientDate: '2026-10-10', scope: 'explicit-one-free-retained-review', jobId: id,
  playerLedgerWrittenByThisAudit: false, playerSaveChanged: false, textCalls: 0, imageGenerationCalls: 0, localChecks: [],
  ...(approval ? { approval } : {}) };
async function ledgerHash() {
  try { return crypto.createHash('sha256').update(await readFile('.cache/generation-ledger.json')).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
const ledgerBefore = await ledgerHash();
const budget = new GenerationBudget({ limits: { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 1,
  textMs: 0, totalMs: 180000 } });
try {
  const buffers = await retainedReviewStore.loadBuffers(job);
  for (const [index, buffer] of buffers.entries()) {
    const quality = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, semanticReview: 'joint',
      visualSpec: { evidenceText: job.input.evidence,
        semanticContract: buildImageSemanticContract({ currentEvidence: job.input.evidence, narrative: job.input.evidence }) } });
    report.localChecks.push({ index, passed: quality.valid, issues: quality.issues, assetHash: job.input.assetHashes[index] });
    if (!quality.valid || quality.score < 80) throw Object.assign(new Error('RETAINED_REVIEW_LOCAL_REJECTED'), { code: 'RETAINED_REVIEW_LOCAL_REJECTED' });
  }
  // Durable one-shot receipt prevents a CLI rerun/restart from quietly
  // granting another independent allowance for this same frozen input.
  await retainedReviewStore.claimOneRepairAudit(job, { approval });
  const checked = await withGenerationBudget(budget, () => reviewSceneImageSet(buffers, { evidence: job.input.evidence,
    shots: job.input.shots, generationLabels: job.input.generationLabels }));
  const result = preserveStoredProtocolRejections(checked, await retainedReviewStore.readProtocolFailure(job), {
    evidence: job.input.evidence, shots: job.input.shots, generationLabels: job.input.generationLabels });
  await retainedReviewStore.recordResult(job, result);
  report.completedVerdict = true; report.qualified = result.valid;
  report.issues = [...result.setIssues, ...result.images.flatMap((image) => image.issues)];
} catch (error) {
  await retainedReviewStore.recordProtocolFailure(job, error);
  report.error = { code: error.code, reason: error.reason, status: error.status, providerCode: error.providerCode,
    reviewFailurePhase: error.reviewFailurePhase };
  report.protocolDiagnostics = error.reviewProtocolHistory?.map(({ phase, finalCharacters, finalAvailable, truncated, finishReason }) =>
    ({ phase, finalCharacters, finalAvailable, truncated, finishReason }));
}
report.budget = budget.snapshot();
// Concurrent ordinary player actions may update that file; a whole-file hash
// change is not evidence that this independent audit wrote/reset its ledger.
report.playerLedgerFileChangedDuringAudit = ledgerBefore !== await ledgerHash();
const output = `artifacts/image-validation/2026-10-10-retained-review-${id.slice(0, 12)}${approval ? `-${approval}` : ''}.json`;
await mkdir('artifacts/image-validation', { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, ...report }));
if (!report.qualified) process.exitCode = 1;
