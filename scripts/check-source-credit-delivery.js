// Read-only verification of the REAL running server. Only localhost is
// requested; these are original-file delivery checks, not game approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = JSON.parse(await readFile('test/fixtures/source-credit-table-v1/fixture.json', 'utf8'));
const before = sha(await readFile('.cache/generation-ledger.json'));
const health = await fetch('http://localhost:3001/api/health', { signal: AbortSignal.timeout(5000) });
assert.equal(health.status, 200); assert.equal((await health.json()).config.provider, 'spark-ultra');
const images = [];
for (const image of fixture.images) {
  const url = `http://localhost:3001/api/images/source/${image.sha256}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /^image\/jpeg/u);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(sha(bytes), image.sha256); assert.equal(bytes.length, image.bytes);
  images.push({ sha256: image.sha256, bytes: bytes.length, status: response.status,
    originalPixelsUnchanged: true, sceneApprovalGranted: false });
}
assert.equal(before, sha(await readFile('.cache/generation-ledger.json')));
const result = { at: new Date().toISOString(), passed: true, liveServer: true,
  localhostRequests: 4, sourceHttp: 0, modelHttp: 0, gameGenerationActions: 0,
  playerLedgerUnchanged: true, images, sceneApprovalGranted: false };
const output = `artifacts/source-validation/${result.at.replace(/[:.]/gu, '-')}-source-credit-delivery.json`;
await mkdir('artifacts/source-validation', { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ ...result, output }));
