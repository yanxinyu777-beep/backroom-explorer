// Offline consolidation of the COMPLETE bounded acquisition, including failed
// connections. This script cannot fetch, retry, resolve DNS or open a proxy.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commonsFilePage } from '../server/images/source-original-resolver.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const SOURCE_ORIGINAL_LEDGER_INPUTS = Object.freeze([
  ['initial-direct-connection-failures', '2026-10-13T20-33-49-798Z-source-original-resolution.json', 'metadata'],
  ['existing-proxy-query-rejection', '2026-10-13T20-37-47-322Z-source-original-resolution.json', 'metadata'],
  ['official-json-failure-capture', '2026-10-13T20-38-20-909Z-source-original-resolution.json', 'metadata'],
  ['fixed-public-original-metadata', '2026-10-13T20-39-49-760Z-source-original-resolution.json', 'metadata'],
  ['unchanged-native-original-files', '2026-10-13T20-41-39-877Z-source-original-assets.json', 'native-image'],
]);

/** Receipts are independently checked against immutable historical reports.
 * The first report did not retain a transport field. Mark its transport as a
 * documented inference, not invented original evidence. Plain hashes prove
 * local integrity and source identity, not authorship/signature authenticity. */
export async function buildSourceOriginalLedger({ projectRoot } = {}) {
  const root = path.resolve(projectRoot ?? fileURLToPath(new URL('../', import.meta.url)));
  const receipts = []; const stages = []; const inputFiles = [];
  let lastTimestamp = 0;
  for (const [stage, filename, kind] of SOURCE_ORIGINAL_LEDGER_INPUTS) {
    const relative = `artifacts/source-validation/${filename}`;
    const buffer = await readFile(path.join(root, relative));
    const historical = JSON.parse(buffer);
    assert.ok(Date.parse(historical.at) > lastTimestamp, 'historical stages must be chronological');
    lastTimestamp = Date.parse(historical.at);
    const rows = kind === 'metadata' ? historical.report.results : historical.resultSets.flatMap((set) => set.results);
    const transfer = historical.transfer;
    assert.equal(transfer.receipts.length, transfer.requests, 'failed GET attempts may not disappear');
    assert.equal(rows.length, transfer.requests, 'one original result must bind each transfer receipt');
    assert.equal(transfer.receipts.reduce((sum, row) => sum + row.receivedBytes, 0), transfer.receivedBytes);
    assert.ok(transfer.requests <= transfer.maxRequests);
    assert.ok(transfer.receivedBytes <= transfer.maxBytes);
    assert.equal(historical.approvedForDisplay, false);
    assert.equal(historical.userSaveReadOrChanged, false);
    if (kind === 'native-image') {
      assert.equal(historical.metadataNetworkCalls, 0);
      assert.equal(historical.modelRequests, 0);
      for (const set of historical.resultSets) assert.deepEqual(set.modelHttpCalls, { text: 0, generation: 0, vision: 0 });
    } else assert.equal(historical.report.modelCalls, 0);
    const transport = historical.transport || 'direct-task-fetch';
    inputFiles.push({ path: relative, sha256: digest(buffer), bytes: buffer.length, at: historical.at,
      originalReportPreserved: true });
    stages.push({ stage, kind, inputPath: relative, requests: transfer.requests, receivedBytes: transfer.receivedBytes,
      transport, transportEvidence: historical.transport ? 'recorded-in-historical-report'
        : 'documented-inference-from-initial-direct-collector-run; original-report-has-no-transport-field',
      stageLimits: { maxRequests: transfer.maxRequests, maxBytes: transfer.maxBytes, maxResponseBytes: transfer.maxResponseBytes } });
    for (const [index, recorded] of transfer.receipts.entries()) {
      const row = rows[index];
      assert.equal(recorded.request, index + 1);
      assert.ok(Number.isSafeInteger(recorded.receivedBytes) && recorded.receivedBytes >= 0);
      assert.ok(recorded.receivedBytes <= transfer.maxResponseBytes);
      assert.equal(row.approvalGranted, false);
      assert.equal(row.sourceIdentity.canon, 'wikidot');
      assert.equal(row.sourceIdentity.sourceId, 'wikidot-cn');
      const commons = kind === 'metadata' ? commonsFilePage(row.referencePage) : null;
      if (kind === 'metadata') {
        assert.ok(commons); assert.equal(recorded.host, 'commons.wikimedia.org');
        assert.equal(row.referenceId.length, 64);
        assert.equal(row.sourceIdentity.archiveHash.length, 64);
      } else {
        assert.equal(new URL(row.sourceUrl).hostname, recorded.host);
        assert.equal(row.bytes, recorded.receivedBytes);
        assert.equal(row.approvedForDisplay, false); assert.equal(row.semanticReviewComplete, false);
      }
      receipts.push({ request: receipts.length + 1, stageRequest: recorded.request, method: 'GET', kind, stage,
        inputReport: relative, at: historical.at, transport,
        transportEvidence: historical.transport ? 'recorded' : 'documented-inference-not-originally-recorded',
        host: recorded.host, httpStatus: recorded.status, receivedBytes: recorded.receivedBytes,
        sourceIdentity: row.sourceIdentity, status: row.status, reason: row.reason || null,
        approvalGranted: false,
        ...(kind === 'metadata' ? { referenceId: row.referenceId, referencePage: row.referencePage,
          canonicalFilePage: commons.canonicalFilePage, fileTitle: commons.fileTitle,
          apiEndpoint: 'https://commons.wikimedia.org/w/api.php', apiEndpointEvidence: 'collector-implementation; full-request-url-not-retained-in-stage-report',
          ...(row.resolution ? { resolution: row.resolution } : {}) }
          : { originalUrl: row.sourceUrl, originalUrlDigest: row.sourceUrlDigest,
            appearances: row.appearances, credit: row.credit,
            ...(row.originalSourceAttribution ? { originalSourceAttribution: row.originalSourceAttribution } : {}),
            assetHash: row.assetHash, width: row.width, height: row.height, contentType: row.contentType,
            bytesUnchanged: row.originalBytesUnchanged, immutableUrl: row.immutable.url }) });
    }
  }
  const fixtureRelative = 'test/fixtures/source-original-resolution-v1/fixture.json';
  const fixtureBytes = await readFile(path.join(root, fixtureRelative));
  const manifest = JSON.parse(await readFile(path.join(root, 'test/fixtures/source-original-resolution-v1/manifest.json'), 'utf8'));
  assert.equal(digest(fixtureBytes), manifest.sha256);
  const fixture = JSON.parse(fixtureBytes); const nativeFiles = [];
  for (const row of receipts.filter((item) => item.kind === 'native-image')) {
    const image = fixture.images.find((item) => item.assetHash === row.assetHash);
    assert.ok(image); assert.equal(image.originalUrl, row.originalUrl);
    const fixturePath = `test/fixtures/source-original-resolution-v1/${image.filename}`;
    const blob = await readFile(path.join(root, fixturePath));
    const immutablePath = `.cache/source-original-assets/${row.assetHash}.img`;
    const stored = await readFile(path.join(root, immutablePath));
    assert.equal(digest(blob), row.assetHash); assert.equal(digest(stored), row.assetHash);
    assert.equal(blob.length, row.receivedBytes); assert.equal(stored.length, row.receivedBytes);
    const sourceLevel = fixture.levels.find((item) => item.level.slug === row.sourceIdentity.levelSlug);
    assert.ok(sourceLevel);
    const loreHash = digest(JSON.stringify(sourceLevel.level.loreSource));
    if (row.originalSourceAttribution) assert.equal(loreHash, row.originalSourceAttribution.sourceIdentity.archiveHash);
    row.completeLoreHash = loreHash;
    row.completeLoreHashEvidence = row.originalSourceAttribution ? 'recorded-in-original-source-attribution'
      : 'computed-from-fixed-captured-source-record; not-claimed-as-original-transfer-field';
    nativeFiles.push({ assetHash: row.assetHash, bytes: blob.length, width: row.width, height: row.height,
      fixturePath, immutablePath, sourceIdentity: { ...row.sourceIdentity, archiveHash: loreHash },
      approvedForDisplay: false, permissionApprovalGranted: false, sceneApprovalGranted: false,
      visualLimitations: row.sourceIdentity.levelSlug === 'level-68'
        ? 'Independent local inspection found handwritten bottom-frame archive identifier and wall lettering; not OCR-qualified; no crop/erase.'
        : 'Native source file only; not three-view or current-final-prose approval.' });
  }
  const metadata = receipts.filter((row) => row.kind === 'metadata');
  const native = receipts.filter((row) => row.kind === 'native-image');
  const totals = { sourceGetAttempts: receipts.length, metadataGetAttempts: metadata.length,
    nativeImageGetAttempts: native.length, failedConnectionAttempts: receipts.filter((row) => row.httpStatus === null).length,
    metadataReceivedBytes: metadata.reduce((sum, row) => sum + row.receivedBytes, 0),
    nativeImageReceivedBytes: native.reduce((sum, row) => sum + row.receivedBytes, 0),
    totalReceivedBytes: receipts.reduce((sum, row) => sum + row.receivedBytes, 0),
    largestResponseBytes: Math.max(...receipts.map((row) => row.receivedBytes)) };
  assert.deepEqual(totals, { sourceGetAttempts: 12, metadataGetAttempts: 10, nativeImageGetAttempts: 2,
    failedConnectionAttempts: 3, metadataReceivedBytes: 17138, nativeImageReceivedBytes: 2195715,
    totalReceivedBytes: 2212853, largestResponseBytes: 1702346 });
  return { version: 'offline-complete-source-original-ledger-v1', auditedAt: new Date().toISOString(),
    scope: 'all-five-stages-including-initial-failed-connections; not-only-final-two-file-downloads',
    limits: { maxSourceGetAttempts: 15, maxReceivedBytes: 30 * 1024 * 1024, maxResponseBytes: 5 * 1024 * 1024 },
    totals, sourceGetAttemptsAddedByAudit: 0, modelRequestsAddedByAudit: 0,
    inputFiles, stages, receipts, nativeFiles,
    frozenFixture: { path: fixtureRelative, sha256: manifest.sha256, sourceRecordsAndPixelsUnchanged: true },
    evidenceLimitations: [
      'Initial direct report did not retain transport field; documented inference explicitly separated.',
      'First proxied metadata-rejection report did not retain full JSON; no later reply substituted as that attempt.',
      'Hashes are local integrity/provenance checks, not cryptographic authenticity signatures.',
      'Native bytes can be shared by URL/SHA; attribution, canon/source/loreHash and permission/quality/scene approval cannot.',
    ],
    approvedForDisplay: false, gameScenesApproved: 0, playerSaveReadOrChanged: false, closedPlayerBudgetReopened: false };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length > 2) throw new Error('SOURCE_LEDGER_AUDIT_ARGUMENT_INVALID');
  const ledger = await buildSourceOriginalLedger();
  const relative = `artifacts/source-validation/${ledger.auditedAt.replace(/[:.]/gu, '-')}-source-original-complete-ledger.json`;
  const output = path.resolve(fileURLToPath(new URL('../', import.meta.url)), relative);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(ledger, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output: relative, totals: ledger.totals, sourceGetAttemptsAddedByAudit: 0,
    approvedForDisplay: false, gameScenesApproved: 0 }));
}
