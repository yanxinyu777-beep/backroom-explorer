// Opt-in real, local inference. No image generation, model download, or save changes.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectPeople, ensurePersonDetectorReady } from '../server/images/person-detector.js';
import { checkImageQuality } from '../server/images/quality-filter.js';

const fixtures = [
  ['232b027cad12c51b50e5c49f60b9f75f1462fe8d', true],
  ['d244cb14bf433a47a2a8afa70e6359b6d45e88fb', true],
  ['73ca4a45cecee9929813fe6aa7aac10765583423', false],
  ['e6a4adcc31c2c34611b73b2179f9f61b9365d406', false],
  ['814c6e0d55d96da95a02361269a9e57c2163dfad', false],
];
await ensurePersonDetectorReady();
const records = [];
for (const [id, expectedPerson] of fixtures) {
  const bytes = await readFile(path.resolve('.cache/cogview', `${id}.img`));
  const started = performance.now();
  const detection = await detectPeople(bytes);
  const elapsedMs = Math.round(performance.now() - started);
  const cachedAt = performance.now();
  await detectPeople(bytes);
  const cacheMs = Math.round(performance.now() - cachedAt);
  // Isolate the no-person rule from other semantic requirements; this fixture
  // must not be represented as full scene/literary/visual acceptance.
  const quality = await checkImageQuality(bytes, { minWidth: 1024, minHeight: 932, checkText: false,
    visualSpec: { evidenceText: '没有人物的场景', semanticContract: { evidencePresent: true, allowFigures: false } },
  });
  const record = { id, expectedPerson, detectedPerson: detection.people.length > 0,
    elapsedMs, cacheMs, detection, acceptedByGate: quality.valid, gateIssues: quality.issues };
  records.push(record);
  console.log(JSON.stringify(record));
}
const passed = records.every((record) => record.detectedPerson === record.expectedPerson
  && (record.expectedPerson ? !record.acceptedByGate : record.acceptedByGate));
const output = path.resolve('artifacts/image-validation', `${new Date().toISOString().replace(/[:.]/gu, '-')}-people.json`);
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({ passed, scope: 'five fixed local people fixtures, not full image semantics', records }, null, 2));
console.log(JSON.stringify({ passed, output }));
if (!passed) process.exitCode = 1;
