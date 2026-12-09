// Explicit offline QA hold. Retain the actual earlier model verdict and raw
// pixels. Never approve, call a provider, reset a ledger or write a player save.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import crypto from 'node:crypto';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { pixelQualityHoldStore } from '../server/images/pixel-quality-holds.js';

const args = process.argv.slice(2);
if (![2, 3].includes(args.length) || !/^--job=[a-f0-9]{64}$/u.test(args[0]) || !/^--index=[012]$/u.test(args[1])
  || args.length === 3 && !/^--detail-report=2026-[\dTZ-]+-detail-review-[a-f0-9]{12}\.json$/u.test(args[2]))
  throw new Error('EXACT_INSPECTION_TARGET_REQUIRED');
const id = args[0].slice(6); const index = Number(args[1].slice(8));
const job = await retainedReviewStore.readJob(id); if (!job) throw new Error('RETAINED_JOB_MISSING');
const buffers = await retainedReviewStore.loadBuffers(job);
const previous = await retainedReviewStore.readResult(job); if (!previous) throw new Error('RETAINED_VERDICT_MISSING');
const hold = { inspector: 'primary-agent-visual-inspection', status: 'pending-detail-inspection', index,
  assetHash: crypto.createHash('sha256').update(buffers[index]).digest('hex'),
  reason: '近景瓶盖、泵头与水龙头构造仍有目视疑点；未取得明确细节验收',
  playerSaveChanged: false, providerCalls: 0, grantsQualityApproval: false };
if (hold.assetHash !== job.input.assetHashes[index]) throw new Error('INSPECTION_PIXEL_BINDING_CHANGED');
if (args[2]) {
  const filename = args[2].slice('--detail-report='.length);
  const detail = JSON.parse(await readFile(`artifacts/image-validation/${filename}`, 'utf8'));
  const independent = detail.independentVisualCheck;
  if (detail.jobId !== id || detail.originalIndex !== index || detail.originalHash !== hold.assetHash
    || independent?.status !== 'not-qualified' || independent.assetHash !== hold.assetHash
    || independent.originalIndex !== index || !independent.observed) throw new Error('DETAIL_INSPECTION_DECISION_NOT_BOUND');
  hold.status = 'detail-reviewed-not-qualified';
  hold.reason = independent.observed;
  hold.detailReport = filename;
  hold.modelReturnedPositive = detail.verdict?.valid === true;
  // Source-independent uncertainty follows these bytes through regrouping,
  // rebind and restart, rather than only this three-image job's verdict.
  await pixelQualityHoldStore.record({ buffer: buffers[index], code: 'physical_geometry_uncertain',
    reason: hold.reason, inspector: hold.inspector, evidenceRef: `artifacts/image-validation/${filename}` });
}
const backup = `artifacts/image-validation/${id}-before-independent-detail-hold.json`;
await mkdir('artifacts/image-validation', { recursive: true });
try { await writeFile(backup, JSON.stringify({ jobId: id, result: previous, inspection: hold }, null, 2), { flag: 'wx' }); }
catch (error) { if (error.code !== 'EEXIST') throw error; }
const result = structuredClone(previous); result.valid = false;
const image = result.images.find((image) => image.index === index);
image.uncertain = true;
if (!image.issues.includes(hold.reason)) image.issues.push(hold.reason);
result.independentDetailHold = hold;
await retainedReviewStore.recordResult(job, result);
console.log(JSON.stringify({ jobId: id, index, verdictRetained: backup, pending: true,
  inspectionStatus: hold.status, originalPixelUnchanged: true, providerCalls: 0, playerSaveChanged: false }));
