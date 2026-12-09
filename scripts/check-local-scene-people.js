// Explicit local-person evidence for experimental original pixels only.
// No game narrative contract, player state, remote model or image API calls.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { PERSON_DETECTOR_VERSION } from '../server/images/person-detector.js';
import { inspectPrototypePeople } from '../experiments/local-scene-sample/native-inspection.js';

const input = process.argv.find(arg => arg.startsWith('--input='))?.slice(8);
assert.ok(input, 'use --input=<prototype output directory>');
const directory = path.resolve(input);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = await readFile(path.join(directory, 'manifest.json'));
const manifest = JSON.parse(manifestBytes);
assert.equal(manifest.prototypeOnly, true); assert.equal(manifest.productionIntegrated, false);
assert.equal(manifest.images.length, 3); assert.deepEqual(manifest.errors, []);
const started = Date.now();
const report = { version: 'explicit-local-person-evidence-v1', createdAt: new Date().toISOString(),
  manifestHash: hash(manifestBytes), prototypeOnly: true, productionIntegrated: false,
  sourceKey: manifest.source.key, worldHash: manifest.worldHash,
  modelHttp: 0, generatedImageHttp: 0, saveWrites: 0, expectedDetector: PERSON_DETECTOR_VERSION,
  images: [], passed: false, independentlyQualityAccepted: false,
  limitation: 'Pinned local person detector at its 0.55 threshold only. Negative results do not prove photorealism, scene/fixture validity or narrative consistency.' };
for (const image of manifest.images) {
  assert.match(image.file, /^0[123]-[a-z-]+\.png$/u);
  const buffer = await readFile(path.join(directory, image.file)); assert.equal(hash(buffer), image.sha256);
  const result = { file: image.file, ...await inspectPrototypePeople(buffer) };
  assert.equal(hash(await readFile(path.join(directory, image.file))), image.sha256);
  report.images.push(result);
  console.log(`${image.file}: person checked=${result.checked}; valid=${result.valid}; count=${result.personDetection?.people?.length ?? 'unavailable'}`);
}
assert.equal(hash(await readFile(path.join(directory, 'manifest.json'))), report.manifestHash);
report.elapsedMs = Date.now() - started;
report.passed = report.images.every(image => image.checked && image.valid);
const output = path.join(directory, `person-inspection-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`);
await writeFile(output, JSON.stringify(report, null, 2));
console.log(`Report: ${output}`);
if (!report.passed) process.exitCode = 1;
