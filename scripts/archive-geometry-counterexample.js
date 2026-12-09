// Freeze genuine counterexample bytes and the already recorded independent
// inspection. No new model call, approval, regenerated pixel or save change.
import crypto from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
if (process.argv.slice(2).join(' ') !== '--freeze-fixture') throw new Error('EXPLICIT_FIXTURE_PUBLICATION_REQUIRED');
const jobId = 'ec1427b6f50fec9d6b8d2d91492ef4a1d13d90e9fb0876e977a85b6bc4c1ba5c';
const job = await retainedReviewStore.readJob(jobId); const buffers = await retainedReviewStore.loadBuffers(job);
const detail = JSON.parse(await readFile('artifacts/image-validation/2026-10-11T11-49-58-896Z-detail-review-ec1427b6f50f.json', 'utf8'));
const inspection = detail.independentVisualCheck; const hash = crypto.createHash('sha256').update(buffers[2]).digest('hex');
if (inspection?.status !== 'not-qualified' || inspection.assetHash !== hash || hash !== job.input.assetHashes[2]) throw new Error('REAL_COUNTEREXAMPLE_NOT_BOUND');
await writeFile('test/fixtures/near-geometry-original-v1.img', buffers[2], { flag: 'wx' });
await writeFile('test/fixtures/near-geometry-original-v1.json', JSON.stringify({
  version: 'real-near-geometry-counterexample-v1', originalJobId: jobId, originalIndex: 2, assetHash: hash,
  inspector: inspection.inspector, reason: inspection.observed, status: inspection.status,
  positiveModelVerdictPreservedIn: 'artifacts/image-validation/2026-10-11T11-49-58-896Z-detail-review-ec1427b6f50f.json',
  imageUnmodified: true, grantsQualityApproval: false,
}), { flag: 'wx' });
console.log(JSON.stringify({ assetHash: hash, frozenOriginal: true, providerCalls: 0 }));
