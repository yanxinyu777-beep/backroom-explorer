import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSourceOriginalLedger } from './audit-source-original-ledger.js';

test('历史源请求单账必须保留前3次失败并覆盖全部12次GET，而非只写最后2次图传输', async () => {
  const ledger = await buildSourceOriginalLedger();
  assert.equal(ledger.totals.sourceGetAttempts, 12); assert.equal(ledger.totals.metadataGetAttempts, 10);
  assert.equal(ledger.totals.nativeImageGetAttempts, 2); assert.equal(ledger.totals.failedConnectionAttempts, 3);
  assert.equal(ledger.totals.totalReceivedBytes, 2212853);
  assert.deepEqual(ledger.receipts.map((row) => row.request), Array.from({ length: 12 }, (_, index) => index + 1));
  assert.ok(ledger.receipts.slice(0, 3).every((row) => row.httpStatus === null && row.receivedBytes === 0
    && row.status === 'failed' && row.transportEvidence === 'documented-inference-not-originally-recorded'));
  assert.ok(ledger.receipts.slice(3, 7).every((row) => row.httpStatus === 200 && row.status === 'failed'));
  assert.ok(ledger.receipts.slice(7, 10).every((row) => row.status === 'resolved'));
  assert.equal(ledger.inputFiles.length, 5); assert.ok(ledger.inputFiles.every((item) => /^[a-f0-9]{64}$/u.test(item.sha256)));
  assert.ok(ledger.nativeFiles.every((row) => row.width >= 1024 && row.height >= 932 && row.approvedForDisplay === false));
  assert.equal(ledger.sourceGetAttemptsAddedByAudit, 0); assert.equal(ledger.modelRequestsAddedByAudit, 0);
});
