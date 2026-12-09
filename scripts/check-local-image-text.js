// Actual native OCR replay. No provider HTTP, signed URLs, image re-generation,
// original modification, visual approval, game save or service changes.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';

const probe = JSON.parse(await readFile('artifacts/image-validation/2026-10-09T02-14-22-834Z-stationary-generation-probe.json', 'utf8'));
const report = { clientDate: '2026-10-09', checkedAt: new Date().toISOString(),
  purpose: 'actual-native-ocr-regression-replay', modelHttpCalls: 0, networkCalls: 0,
  imagesApprovedForGame: 0, generated: [], sourceOriginals: [] };
const hash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
for (const [index, candidate] of (probe.candidates ?? []).entries()) {
  if (!/^[a-f0-9]{40}$/u.test(candidate.id)) throw new Error('Invalid retained probe identity');
  const buffer = await readFile(`.cache/cogview/${candidate.id}.img`); const before = hash(buffer);
  const quality = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, checkText: true,
    semanticReview: 'joint', visualSpec: probe.prompts[index].visualSpec });
  const result = { id: candidate.id, assetHash: before, pixelsUnchanged: before === hash(buffer),
    previousEdgeOnlyHasText: candidate.quality?.metrics?.hasText,
    physicalQualityValid: quality.valid, score: quality.score, issues: quality.issues,
    edgeOverlaySuspicion: quality.metrics.edgeOverlaySuspicion,
    textInspection: quality.metrics.textInspection, gameApproved: false };
  report.generated.push(result);
  console.log(JSON.stringify({ origin: 'retained-probe', id: candidate.id, physicalQualityValid: quality.valid,
    watermarkDetected: quality.metrics.watermarkDetected, score: quality.score, issues: quality.issues }));
}
const catalog = await loadLevel37DevelopmentRouteCatalog();
for (const frame of catalog.frames) {
  const buffer = frame.assetBuffer; const before = hash(buffer);
  const evidenceText = frame.localFacts.map((fact) => fact.text).join('；');
  const quality = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, checkText: true,
    semanticReview: 'joint', visualSpec: { evidenceText, semanticContract: buildImageSemanticContract({
      levelSlug: catalog.sourceIdentity.levelSlug, narrative: evidenceText, currentEvidence: evidenceText }) } });
  report.sourceOriginals.push({ nodeId: frame.nodeId, assetHash: before, pixelsUnchanged: before === hash(buffer),
    physicalQualityValid: quality.valid, score: quality.score, issues: quality.issues,
    textInspection: quality.metrics.textInspection, gameApproved: false });
  console.log(JSON.stringify({ origin: 'source-original', nodeId: frame.nodeId, physicalQualityValid: quality.valid,
    watermarkDetected: quality.metrics.watermarkDetected, score: quality.score, issues: quality.issues }));
}
await mkdir('artifacts/image-validation', { recursive: true });
const artifact = 'artifacts/image-validation/2026-10-09-native-ocr-replay.json';
await writeFile(artifact, JSON.stringify(report, null, 2));
const reproduced = report.generated.length === 3 && report.generated.every((image) => !image.physicalQualityValid
  && image.textInspection.watermarkDetected && image.pixelsUnchanged)
  && report.sourceOriginals.length === 4 && report.sourceOriginals.every((image) => image.physicalQualityValid
    && !image.textInspection.watermarkDetected && image.pixelsUnchanged);
console.log(JSON.stringify({ artifact, watermarkMissFixedOnThreeActualImages: reproduced,
  imagesApprovedForGame: 0, modelHttpCalls: 0, networkCalls: 0 }));
process.exitCode = reproduced ? 0 : 1;
