// Fixed, bounded follow-up to the retained 12/15-GET ledger. Offline by
// default. No arbitrary level/URL/budget flags, no retries or new allowance.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFile, mkdir, writeFile, appendFile } from 'node:fs/promises';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { collectSourceAssetCandidates, createSourceAssetAcquirer } from '../server/images/source-asset-acquirer.js';
import { createSourceTransferBudget } from '../server/images/source-transfer-budget.js';

const args = process.argv.slice(2);
if (args.some(arg => !['--live', '--configured-local-proxy'].includes(arg)) || new Set(args).size !== args.length
  || args.includes('--configured-local-proxy') && !args.includes('--live')) throw new Error('INVALID_ARGUMENT');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const baselinePath = 'artifacts/source-validation/2026-10-13T21-12-56-231Z-source-original-complete-ledger.json';
const baselineBytes = await readFile(baselinePath); const baseline = JSON.parse(baselineBytes);
assert.equal(baseline.version, 'offline-complete-source-original-ledger-v1');
assert.equal(baseline.limits.maxSourceGetAttempts, 15);
assert.equal(baseline.totals.sourceGetAttempts, 12);
assert.equal(baseline.totals.totalReceivedBytes, 2212853);
for (const input of baseline.inputFiles) assert.equal(hash(await readFile(input.path)), input.sha256);
const auditPath = 'artifacts/source-validation/source-image-shortlist-offline-20261016.json';
const auditBytes = await readFile(auditPath); const audit = JSON.parse(auditBytes);
const selected = audit.shortlist.find(row => row.slug === 'level-c-1870');
const level = await primarySourceArchive.get(selected.slug);
assert.equal(primarySourceContentHash(level), selected.primarySourceHash);
const sourceBefore = primarySourceContentHash(level);
const plan = collectSourceAssetCandidates({ archive: { entries: [{ slug: level.slug, level }] } });
const requested = selected.images.map(image => plan.candidates.find(candidate => candidate.sourceUrl === image.sourceUrl));
assert.equal(requested.length, 3); assert.equal(new Set(requested.map(row => row?.sourceUrl)).size, 3);
for (const candidate of requested) {
  assert.ok(candidate);
  assert.deepEqual(candidate.sourceIdentity, selected.sourceIdentity);
  assert.equal(candidate.credit.status, 'image-specific-retained-file-table');
  assert.equal(candidate.credit.permissionScope, 'this-image');
  assert.equal(candidate.credit.imageLicenseEvidenceRetained, true);
  assert.equal(candidate.credit.legalOrSceneApproval, false);
}
const remainingRequests = baseline.limits.maxSourceGetAttempts - baseline.totals.sourceGetAttempts;
const remainingBytes = baseline.limits.maxReceivedBytes - baseline.totals.totalReceivedBytes;
const preflight = { mode: 'offline', sourceHttp: 0, modelHttp: 0, approvedForDisplay: false,
  baselinePath, baselineSha256: hash(baselineBytes), auditSha256: hash(auditBytes),
  baselineRequests: 12, remainingRequests, remainingBytes, maxResponseBytes: baseline.limits.maxResponseBytes,
  requested: requested.map(row => ({ url: row.sourceUrl, sourceIdentity: row.sourceIdentity,
    creator: row.credit.creator, license: row.credit.license, nativeDimensionsKnown: false,
    sourceStatementRef: row.credit.sourceStatementRef })) };
if (!args.includes('--live')) { console.log(JSON.stringify(preflight)); process.exit(0); }

const directory = 'artifacts/source-validation/source-credit-originals-20261016';
await mkdir(directory, { recursive: true });
// A lost observer or partial run NEVER reopens these three remaining GETs.
await writeFile(`${directory}/once.json`, JSON.stringify({ ...preflight, mode: 'live-started',
  startedAt: new Date().toISOString(), pid: process.pid,
  implementationSha256: hash(await readFile(new URL(import.meta.url))) }, null, 2), { flag: 'wx' });
const ledgerBefore = hash(await readFile('.cache/generation-ledger.json'));
const proxy = args.includes('--configured-local-proxy') ? new ProxyAgent('http://127.0.0.1:7897') : null;
const transfer = createSourceTransferBudget({ maxRequests: remainingRequests, maxBytes: remainingBytes,
  maxResponseBytes: baseline.limits.maxResponseBytes,
  fetchImpl: proxy ? (url, options) => undiciFetch(url, { ...options, dispatcher: proxy }) : globalThis.fetch });
let reserved = 0; let result; let error;
try {
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: path.resolve('.cache/source-images'),
    maxAssets: 3, concurrency: 1, maxNetworkCalls: remainingRequests, maxRedirects: 0,
    maxBytes: baseline.limits.maxResponseBytes, batchTimeoutMs: 60000,
    networkFetch: async (url, options) => {
      assert.ok(requested.some(row => row.sourceUrl === url.toString()), 'no guessed/redirect/fallback original');
      assert.ok(reserved < remainingRequests);
      // Write-ahead reservation includes failures. A crash means an unresolved
      // reservation, not free requests. The stable once still blocks reruns.
      reserved++;
      await appendFile(`${directory}/requests.jsonl`, JSON.stringify({ globalRequest: 12 + reserved,
        sourceUrl: url.toString(), reservedAt: new Date().toISOString() }) + '\n');
      return transfer.fetch(url, options);
    } });
  result = await acquirer.acquire({ candidates: requested, live: true, signal: AbortSignal.timeout(60000) });
} catch (caught) { error = { code: caught.code || 'SOURCE_VALIDATION_FAILED', message: caught.message }; }
finally { await proxy?.close(); }
const snapshot = transfer.snapshot();
const report = { ...preflight, mode: 'bounded-follow-up-same-15-get-ledger', at: new Date().toISOString(),
  transport: proxy ? 'existing-local-proxy-7897' : 'direct', transfer: snapshot, reserved,
  combined: { maxRequests: 15, requests: 12 + snapshot.requests, maxBytes: baseline.limits.maxReceivedBytes,
    receivedBytes: baseline.totals.totalReceivedBytes + snapshot.receivedBytes, unresolvedReservations: reserved - snapshot.requests },
  result: result?.report ?? null, error: error ?? null,
  permanentSourceUnchanged: sourceBefore === primarySourceContentHash(await primarySourceArchive.get(level.slug)),
  baselineLedgerUnchanged: hash(await readFile(baselinePath)) === hash(baselineBytes),
  playerLedgerUnchanged: ledgerBefore === hash(await readFile('.cache/generation-ledger.json')),
  randomPoolChanged: false, playerSaveReadOrChanged: false, sameSceneThreeViewsProved: false,
  finalTextReviewed: false, approvedForDisplay: false, modelHttp: 0 };
await writeFile(`${directory}/result.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output: `${directory}/result.json`, combined: report.combined,
  results: result?.report.results, error: report.error, playerLedgerUnchanged: report.playerLedgerUnchanged }));
if (error || result?.report.distinctLicensedOriginals !== 3) process.exitCode = 1;
