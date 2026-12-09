import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { assessWhiteSurfaceConsistency } from '../server/images/white-surface-consistency.js';
import { inspectPrototypePeople, prototypeColourPolicy } from '../experiments/local-scene-sample/native-inspection.js';
import { prepareNativeInspectionBatch } from '../experiments/local-scene-sample/inspection-queue.js';
import { detectPeople, PERSON_DETECTOR_VERSION } from '../server/images/person-detector.js';
import { detectImageText, NATIVE_TEXT_DETECTOR_VERSION } from '../server/images/native-text-detector.js';
import { checkExistingVisualInputs } from './check-local-scene-inputs.js';

const input = process.argv.find(a => a.startsWith('--input='))?.slice(8);
assert.ok(input, 'use --input=<prototype output directory>');
const directory = path.resolve(input);
const overlapNative = process.argv.includes('--overlap-native');
const manifestBuffer = await readFile(path.join(directory, 'manifest.json'));
const manifest = JSON.parse(manifestBuffer);
assert.equal(manifest.prototypeOnly, true); assert.equal(manifest.productionIntegrated, false);
const hash = b => createHash('sha256').update(b).digest('hex');
assert.equal(manifest.images.length, 3);
let recoveredCounterError=null;
if(process.argv.includes('--inspect-captured-originals')){
  // The earlier resume counted all images against only newly run cameras.
  // Accept no other kind of capture failure, and never edit the old report.
  const receipt=manifest.rimExperiment?.boundedMissingCameraPass;
  assert.match(receipt?.sourceArtifact??'',/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/u);
  assert.deepEqual(manifest.errors,[`Expected values to be strictly equal:\n\n3 !== ${receipt.newCameraIds.length}\n`]);
  assert.equal(manifest.externalRequests,0);assert.equal(manifest.samplesPerPixel,1024);
  assert.deepEqual(manifest.dimensions,[1024,1024]);
  const shots=[...receipt.originalCameraIds,...receipt.newCameraIds];
  assert.equal(shots.length,3);assert.equal(new Set(shots).size,3);
  assert.deepEqual(manifest.images.map(row=>row.file),shots.map(id=>id+'.png'));
  assert.ok(manifest.images.every(row=>row.width===1024&&row.height===1024&&row.worldHash===manifest.worldHash
    &&row.nativeCameraRender===true&&row.independentlyQualityAccepted===false));
  assert.equal(new Set(manifest.images.map(row=>row.sha256)).size,3);
  assert.deepEqual(manifest.timing.cameraAttempts.map(row=>row.cameraId),receipt.newCameraIds);
  assert.ok(manifest.timing.cameraAttempts.every(row=>row.status==='complete'));
  const earlier=await readFile(path.join(path.dirname(directory),receipt.sourceArtifact,'manifest.json'));
  assert.equal(hash(earlier),receipt.manifestSha256);
  const previous=JSON.parse(earlier);assert.equal(previous.worldHash,manifest.worldHash);
  assert.deepEqual(previous.renderCode,manifest.renderCode);
  for(const row of manifest.images.filter(row=>row.exactOriginalRetained)){
    assert.ok(previous.images.some(older=>older.file===row.file&&older.sha256===row.sha256));
    assert.equal(hash(await readFile(path.join(path.dirname(directory),receipt.sourceArtifact,row.file))),row.sha256);
  }
  assert.deepEqual(manifest.images.filter(row=>row.exactOriginalRetained).map(row=>row.camera.id),receipt.originalCameraIds);
  recoveredCounterError={manifestHash:hash(manifestBuffer),sourceManifestHash:receipt.manifestSha256,
    scope:'Checked intact PNGs after resumed-capture counter assertion, not after a rendering or detector failure.'};
}else assert.deepEqual(manifest.errors, []);
const started = Date.now();
assert.match(manifest.source.key, /^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu);
assert.match(manifest.source.archiveHash, /^[a-f\d]{64}$/u);
const archive = JSON.parse(await readFile(path.join('data/primary-source-archive-v1', manifest.source.key, `${manifest.source.archiveHash}.json`), 'utf8'));
const sourceInputRecheck = process.argv.includes('--recheck-current-source') || recoveredCounterError
  ? await checkExistingVisualInputs(directory,{verifiedCaptureHash:recoveredCounterError?.manifestHash}) : null;
if (sourceInputRecheck) assert.equal(sourceInputRecheck.originalManifestSHA256, hash(manifestBuffer));
const colourPolicy = sourceInputRecheck?.colourPolicy ?? prototypeColourPolicy(manifest, archive);
const report = { createdAt: new Date().toISOString(), prototypeOnly: true, productionIntegrated: false,
  version: 'explicit-native-source-bound-inspection-v2', colourPolicy,
  queueMode: overlapNative ? 'prefetch-two-independent-queues' : 'serial-baseline',
  sourceInputRecheck,
  ...(recoveredCounterError?{recoveredCounterError}:{}),
  detectorVersions: { person: PERSON_DETECTOR_VERSION, text: NATIVE_TEXT_DETECTOR_VERSION },
  manifestHash: hash(manifestBuffer), modelHttp: 0, generatedImageHttp: 0, saveWrites: 0,
  images: [], passed: false, independentlyQualityAccepted: false,
  limitation: 'Actual native OCR/size/duplicate, explicit pinned person detection and source-phase colour checks only. Negative detections do not certify absolute absence or prove photorealism, fixture geometry or actual narrative consistency.' };
const originals = [];
for (const image of manifest.images) {
  assert.match(image.file, /^0[123]-[a-z-]+\.png$/u);
  const buffer = await readFile(path.join(directory, image.file)); assert.equal(hash(buffer), image.sha256);
  originals.push(buffer);
}
// Fingerprint the actual implementation and source before either cold run.
// No inference dtype, thread count, threshold or region changes are allowed.
report.implementation = Object.fromEntries(await Promise.all([
  'scripts/check-local-scene-sample.js', 'experiments/local-scene-sample/inspection-queue.js',
  'scripts/check-local-scene-inputs.js', 'experiments/local-scene-sample/room-blueprint.js', 'experiments/local-scene-sample/room-builder.js',
  'experiments/local-scene-sample/native-inspection.js', 'server/images/quality-filter.js',
  'server/images/person-detector.js', 'server/images/person-detector-process.js',
  'server/images/native-text-detector.js', 'server/images/native-ocr-windows.ps1',
  'server/images/generation-label-policy.js', 'server/images/white-surface-consistency.js',
].map(async file => [file, hash(await readFile(file))])));
const batch = overlapNative ? prepareNativeInspectionBatch(originals, { textDetector: detectImageText, personDetector: detectPeople }) : null;
try {
  // Keep all final decisions in the original order. Eager Promise.all over
  // checkImageQuality would lose preceding hashes and miss duplicate pairs.
  for (const [index, image] of manifest.images.entries()) {
    const buffer = originals[index];
    const local = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, checkText: true,
      checkDuplicates: true, existingHashes: report.images.map(x => x.local.metrics?.perceptualHash).filter(Boolean), semanticReview: 'local',
      ...(batch ? { textDetector: batch.textDetector, personDetector: batch.personDetector } : {}) });
    const person = await inspectPrototypePeople(buffer, batch ? { detect: batch.personDetector } : {});
    assert.equal(person.sha256, image.sha256);
    report.images.push({ file: image.file, sha256: image.sha256, local, person });
    assert.equal(hash(await readFile(path.join(directory, image.file))), image.sha256);
    console.log(`${image.file}: native valid=${local.valid}; person checked=${person.checked}, valid=${person.valid}; issues=${JSON.stringify(local.issues)}`);
  }
  report.whiteSurfaces = await assessWhiteSurfaceConsistency(originals, { evidence: colourPolicy.whiteSurfaceEvidence });
  report.passed = report.images.every(image => image.local.valid && image.person.checked && image.person.valid)
    && report.whiteSurfaces.outliers.length === 0;
} catch (error) {
  report.failure = { code: error?.code || null, message: error?.message || String(error) };
  report.passed = false;
} finally {
  if (batch) report.nativeQueue = await batch.drain();
}
report.elapsedMs = Date.now() - started;
assert.equal(hash(await readFile(path.join(directory, 'manifest.json'))), report.manifestHash);
const output = path.join(directory, `native-inspection-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`);
await writeFile(output, JSON.stringify(report, null, 2));
console.log(`Report: ${output}`);
if (!report.passed) process.exitCode = 1;
