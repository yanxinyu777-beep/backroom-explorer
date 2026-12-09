import { mkdir, writeFile } from 'node:fs/promises';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
const catalog = await loadLevel37DevelopmentRouteCatalog();
const report = { clientDate: '2026-10-08', checkedAt: new Date().toISOString(),
  scope: 'actual-source-originals-only', sourceIdentity: catalog.sourceIdentity,
  networkCalls: 0, modelHttpCalls: 0, sceneQualified: false, images: [] };
for (const frame of catalog.frames.slice(0, 3)) {
  const evidenceText = frame.localFacts.map((fact) => fact.text).join('；');
  const quality = await checkImageQuality(frame.assetBuffer, { minWidth: 1024, minHeight: 932,
    checkText: true, semanticReview: 'joint', visualSpec: { evidenceText,
      semanticContract: buildImageSemanticContract({ levelSlug: catalog.sourceIdentity.levelSlug,
        narrative: evidenceText, currentEvidence: evidenceText }) } });
  report.images.push({ nodeId: frame.nodeId, assetHash: frame.assetHash,
    sourceUrl: frame.sourceUrl, credit: frame.credit, quality });
  console.log(JSON.stringify({ nodeId: frame.nodeId, pixelQualityValid: quality.valid,
    score: quality.score, issues: quality.issues, width: quality.metrics.width, height: quality.metrics.height,
    hasText: quality.metrics.hasText, people: quality.metrics.personDetection?.people?.length }));
}
await mkdir('artifacts/image-validation', { recursive: true });
const artifact = 'artifacts/image-validation/2026-10-08-source-original-pixel-quality.json';
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact, sceneQualified: false, modelHttpCalls: 0 }));
