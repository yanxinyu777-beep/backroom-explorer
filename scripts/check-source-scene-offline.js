// Current production adapter/native loader on real permanent sources/caches.
// No image QA, model HTTP, remote download, random selection or player action.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { primarySourceArchive } from '../server/primary-source-archive.js';
import { prepareSourceSceneCandidates } from '../server/images/source-scene-candidates.js';
import { loadSceneImageOriginal } from '../server/backrooms.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const ledger = '.cache/generation-ledger.json';
const before = sha(await readFile(ledger));
const output = `artifacts/source-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-scene-candidates-offline.json`;
const report = { scope: 'real-current-source-production-candidate-adapter-and-native-loader',
  sourceHttpCalls: 0, modelHttpCalls: 0, playerStateWrites: 0, sceneApprovalGranted: false,
  sameSceneThreeViewsProved: false, checks: [], passed: false };
try {
  for (const key of ['level-37', 'level-68', 'level-c-770', 'level-c-1870']) {
    const level = await primarySourceArchive.get(key); assert.ok(level && level.loreSource.truncated === false);
    const currentHash = sha(JSON.stringify(level));
    const prepared = await prepareSourceSceneCandidates(level);
    assert.equal(prepared.report.sourceHttpCalls, 0); assert.equal(prepared.report.modelHttpCalls, 0);
    const native = [];
    for (const candidate of prepared.candidates) {
      const local = await prepared.loadAsset(candidate), normal = await loadSceneImageOriginal(candidate);
      assert.equal(sha(local.buffer), candidate.assetHash); assert.equal(sha(normal.buffer), candidate.assetHash);
      assert.equal(candidate.qualityVerified, false); assert.equal(candidate.semanticReviewRequired, true);
      native.push({ url: candidate.url, assetHash: candidate.assetHash, width: candidate.width, height: candidate.height,
        sourceIdentity: candidate.sourceIdentity, creator: candidate.credit.creator, license: candidate.credit.license,
        adapterAndNormalLoaderSameRawBytes: local.buffer.equals(normal.buffer), finalTextApprovalGranted: false });
    }
    assert.equal(sha(JSON.stringify(await primarySourceArchive.get(key))), currentHash);
    report.checks.push({ key, sourceUnchanged: true, candidateCount: prepared.candidates.length,
      heldIdentities: prepared.heldIdentities, candidates: native, report: prepared.report });
  }
  // The retained pool original is a real candidate, not a fabricated synthetic
  // three-photo success. Missing others remain missing, not upscaled/relabelled.
  assert.ok(report.checks[0].candidates.some(c => c.assetHash === '1dae05d6281b865336b76e68ef097b25a06c19ff0b2e68e3257379eddef97f36'));
  assert.equal(report.checks.find(row => row.key === 'level-c-1870').candidateCount, 3);
  report.playerLedgerUnchanged = before === sha(await readFile(ledger)); assert.equal(report.playerLedgerUnchanged, true);
  report.passed = true;
} catch (error) { report.error = { code: error.code, message: error.message }; process.exitCode = 1; }
finally { await mkdir('artifacts/source-validation', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, passed: report.passed, counts: report.checks.map(c => ({ key: c.key, candidates: c.candidateCount })),
    playerLedgerUnchanged: report.playerLedgerUnchanged, error: report.error })); }
