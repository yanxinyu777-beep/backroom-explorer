// Offline only. Bind an explicit independent observation to exact originals,
// retain the old machine verdict, and optionally freeze an unchanged fixture.
import { readFile, writeFile, mkdir, copyFile, constants } from 'node:fs/promises';
import crypto from 'node:crypto';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { pixelObservationAmendmentStore, PIXEL_PRESENT_OBJECTS } from '../server/images/pixel-observation-amendments.js';

const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2 || !/^--report=[a-zA-Z0-9_-]+\.json$/u.test(args[0])
  || args[1] && !/^--freeze-fixture=[a-z][a-z0-9-]{0,80}$/u.test(args[1])) throw new Error('EXACT_INSPECTION_REPORT_REQUIRED');
const reportPath = `artifacts/image-validation/${args[0].slice(9)}`;
const inspection = JSON.parse(await readFile(reportPath, 'utf8'));
if (!/^[a-f0-9]{64}$/u.test(inspection.jobId) || ![0, 1, 2].includes(inspection.originalIndex)
  || !Object.hasOwn(PIXEL_PRESENT_OBJECTS, inspection.object) || inspection.providerCalls !== 0
  || inspection.pixelsModified !== false || inspection.playerSaveChanged !== false
  || inspection.grantsQualityApproval !== false || inspection.grantsUniversalRejection !== false)
  throw new Error('INDEPENDENT_INSPECTION_INVALID');
const job = await retainedReviewStore.readJob(inspection.jobId);
const buffers = await retainedReviewStore.loadBuffers(job);
const buffer = buffers[inspection.originalIndex];
const actualHash = crypto.createHash('sha256').update(buffer).digest('hex');
if (actualHash !== inspection.assetHash || job.input.assetHashes[inspection.originalIndex] !== actualHash)
  throw new Error('INSPECTION_PIXEL_BINDING_CHANGED');
const previous = await retainedReviewStore.readResult(job);
const backup = `artifacts/image-validation/${job.id}-before-independent-presence-amendment.json`;
if (previous) {
  try { await writeFile(backup, JSON.stringify({ jobId: job.id, result: previous, inspection }, null, 2), { flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}
const receipt = await pixelObservationAmendmentStore.record({ buffer, object: inspection.object,
  observed: inspection.observed, inspector: inspection.inspector, evidenceRef: reportPath });
if (args[1]) {
  const base = `test/fixtures/${args[1].slice(17)}`;
  await mkdir('test/fixtures', { recursive: true });
  await copyFile(`.cache/source-original-assets/${actualHash}.img`, `${base}.img`, constants.COPYFILE_EXCL);
  await writeFile(`${base}.json`, JSON.stringify({ ...receipt, originalJobId: job.id,
    originalIndex: inspection.originalIndex, imageUnmodified: true, grantsQualityApproval: false,
    grantsUniversalRejection: false }, null, 2), { flag: 'wx' });
}
console.log(JSON.stringify({ jobId: job.id, index: inspection.originalIndex, factId: receipt.id,
  assetHash: actualHash, oldVerdictPreserved: Boolean(previous), providerCalls: 0, playerSaveChanged: false }));
