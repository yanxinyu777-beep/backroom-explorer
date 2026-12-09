// Real cached originals -> normal image-quality function -> real Windows OCR.
// No remote source, text model, image generation, vision API or player save.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';

let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error('LOCAL_IMAGE_REPLAY_MUST_NOT_FETCH'); };
const catalog = await loadLevel37DevelopmentRouteCatalog();
const generated = ['d3b74b7beea5083f5c67c8adc03b03d1b4fba183',
  'ec927917fd239e0419702fa1b5fcb35da940e936', '4912f21684fdc92757065a25adccf55802ae07bc',
  'dfad7f41de23c99e4f7b5c303642cf7b9fed25c1'];
const rows = [
  ...generated.map((id) => ({ id, kind: 'real-runtime-failed-generated', load: () => readFile(`.cache/cogview/${id}.img`) })),
  ...catalog.frames.map((frame) => ({ id: frame.frameId, kind: 'retained-source-original', load: async () => frame.assetBuffer })),
];
const withPerson = process.argv.includes('--with-person');
const report = { recordedAt: new Date().toISOString(), scope: 'actual-default-image-quality-and-null-signal-ocr',
  withPerson,
  textCalls: 0, imageGenerationCalls: 0, visionCalls: 0, networkCalls: 0,
  note: 'Local inspection only; optional actual person stage does not grant final text-to-image or three-view approval.', items: [] };
const replayName = `${report.recordedAt.replace(/[:.]/gu, '-')}-native-image-pipeline-${withPerson ? 'person-' : ''}replay`;
const itemDirectory = `artifacts/image-validation/${replayName}-items`;
await mkdir(itemDirectory, { recursive: true });
await writeFile(`${itemDirectory}/started.json`, JSON.stringify({ ...report, expectedItems: rows.length }, null, 2), { flag: 'wx' });
for (const [index, row] of rows.entries()) {
  const itemStartedAt = performance.now();
  const bytes = await row.load(); const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  let quality; let error;
  const personStageEvidence = row.kind === 'real-runtime-failed-generated'
    ? JSON.parse(await readFile(`.cache/cogview/${row.id}.json`, 'utf8')).prompt
    : '白色瓷砖、水面的后室房间。';
  try { quality = await checkImageQuality(bytes, { minWidth: 1024, minHeight: 932,
    ...(index === 0 ? { signal: null } : {}),
    ...(withPerson ? { semanticReview: 'joint', visualSpec: { evidenceText: personStageEvidence,
      semanticContract: buildImageSemanticContract({ narrative: personStageEvidence }) } } : {}) }); }
  catch (caught) { error = { code: caught.code, reason: caught.reason,
    detectorPhase: caught.detectorPhase, detectorReason: caught.detectorReason, message: caught.message }; }
  const inspection = quality?.metrics?.textInspection;
  const item = { id: row.id, kind: row.kind, assetHash: hash, signalInput: index === 0 ? 'explicit-null' : 'default',
    pixelsPreserved: hash === crypto.createHash('sha256').update(bytes).digest('hex'),
    inspectionCompleted: inspection?.available === true && inspection?.complete === true,
    watermarkDetected: inspection?.watermarkDetected, width: quality?.metrics?.width, height: quality?.metrics?.height,
    localChecksPassed: quality?.valid, localIssues: quality?.issues,
    watermarkText: inspection?.watermarkLines?.map(({ text }) => text),
    elapsedMs: Math.round(performance.now() - itemStartedAt), error };
  if (withPerson) { item.personChecked = Array.isArray(quality?.metrics?.personDetection?.people);
    item.personDetections = quality?.metrics?.personDetection?.people?.length; }
  report.items.push(item);
  // Completed originals are evidence even if a later native subprocess fails.
  // These are new per-run records, never replacements for historical results.
  // Source frame IDs contain ':'; on Windows that names an NTFS stream,
  // not an ordinary evidence file. Keep the original ID inside the JSON.
  const itemFileId = row.id.replace(/[^a-z0-9._-]/giu, '_');
  await writeFile(`${itemDirectory}/${String(index + 1).padStart(2, '0')}-${itemFileId}.json`, JSON.stringify(item, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(item));
}
report.networkCalls = networkCalls;
report.passed = networkCalls === 0 && report.items.every((item) => item.inspectionCompleted && item.pixelsPreserved
  && (!withPerson || item.personChecked));
// A new local replay must not overwrite a historical diagnostic, regardless
// of whether its observed result changes after a Windows/runtime update.
const output = `artifacts/image-validation/${replayName}.json`;
await mkdir('artifacts/image-validation', { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, passed: report.passed, completed: report.items.filter((item) => item.inspectionCompleted).length,
  checked: report.items.length, detectedMarks: report.items.filter((item) => item.watermarkDetected).length,
  networkCalls, modelCalls: 0 }));
if (!report.passed) process.exitCode = 1;
