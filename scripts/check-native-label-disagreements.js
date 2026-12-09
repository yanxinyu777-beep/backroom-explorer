// Real failed originals -> five native scans -> current policy, no model HTTP.
// Freeze raw OCR only on explicit flag; it is candidate evidence, not approval.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, constants } from 'node:fs/promises';
import { detectImageText } from '../server/images/native-text-detector.js';
import { assessGenerationLabelPolicy, buildGenerationLabelEvidence, validateGenerationLabelEvidence } from '../server/images/generation-label-policy.js';

if (process.argv.slice(2).some((arg) => arg !== '--freeze-fixture')) throw new Error('INVALID_ARGUMENT');
const ids = ['5742a60ffe5d56e301becf730be724f633e70a3f', '530d57e46cdf3498f31c736ee8e27a03b1f5f79d', '010060f5f855d5ce5d5f92a23fdefdf44c172121'];
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const report = { scope: 'real-native-ocr-disagreement-candidate-evidence-not-image-approval',
  modelRequests: 0, playerSaveChanged: false, grantsQualityApproval: false, items: [] };
for (const [index, id] of ids.entries()) {
  const bytes = await readFile(`.cache/cogview/${id}.img`); const result = await detectImageText(bytes);
  const policy = assessGenerationLabelPolicy(result); const evidence = buildGenerationLabelEvidence(result);
  if (result.assetHash !== hash(bytes)) throw new Error('ACTUAL_OCR_PIXEL_BINDING_CHANGED');
  if (evidence) validateGenerationLabelEvidence(evidence, { assetHash: result.assetHash, width: result.width, height: result.height });
  report.items.push({ id, assetHash: hash(bytes), result, policy, evidence,
    expectedCandidateReviewRequired: index !== 1, pixelsUnchanged: hash(await readFile(`.cache/cogview/${id}.img`)) === hash(bytes) });
}
await mkdir('artifacts/image-validation', { recursive: true });
const output = `artifacts/image-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-native-disagreements.json`;
await writeFile(output, JSON.stringify(report, null, 2));
if (process.argv.includes('--freeze-fixture')) {
  await mkdir('test/fixtures/ai-corner-native-disagreements-v1', { recursive: true });
  for (const id of ids) await copyFile(`.cache/cogview/${id}.img`, `test/fixtures/ai-corner-native-disagreements-v1/${id}.img`, constants.COPYFILE_EXCL);
  await writeFile('test/fixtures/ai-corner-native-disagreements-v1/manifest.json', JSON.stringify(report, null, 2), { flag: 'wx' });
}
console.log(JSON.stringify({ output, modelRequests: 0, grantsQualityApproval: false,
  items: report.items.map((item) => ({ id: item.id, overlayRejected: item.policy.overlayRejected,
    pending: item.policy.pendingNativeDisagreements.length, pixelsUnchanged: item.pixelsUnchanged })) }));
