import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareNativeInspectionBatch } from '../experiments/local-scene-sample/inspection-queue.js';
import { createPersonDetector } from '../server/images/person-detector.js';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { checkExistingVisualInputs } from '../scripts/check-local-scene-inputs.js';

const originals = () => ['first-original', 'second-original', 'third-original'].map(value => Buffer.from(value));

test('fake native queues: both detector families start for every original before ordered quality decisions', async () => {
  const bytes = originals(); const calls = []; const release = [];
  const detect = kind => value => {
    calls.push([kind, value.toString()]);
    return new Promise(resolve => release.push(() => resolve({ kind, hashInput: value.toString() })));
  };
  const batch = prepareNativeInspectionBatch(bytes, { textDetector: detect('text'), personDetector: detect('person') });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.map(([kind]) => kind), ['text', 'person', 'text', 'person', 'text', 'person']);
  release.forEach(done => done());
  for (const value of bytes) {
    assert.equal((await batch.textDetector(value)).hashInput, value.toString());
    assert.equal((await batch.personDetector(value)).hashInput, value.toString());
  }
  const report = await batch.drain();
  assert.equal(report.allSettled, true); assert.equal(report.allFulfilled, true);
  assert.equal(report.textJobs, 3); assert.equal(report.personJobs, 3);
});

test('fake detector: repeated consumers and identical original bytes share exactly one result, not another model call', async () => {
  const same = Buffer.from('same-original'); let text = 0; let person = 0;
  const batch = prepareNativeInspectionBatch([same, Buffer.from(same), same], {
    textDetector: async () => { text++; return { evidence: 'complete fake OCR' }; },
    personDetector: async () => { person++; return { evidence: 'complete fake people' }; }
  });
  assert.equal(await batch.textDetector(same), await batch.textDetector(Buffer.from(same)));
  assert.equal(await batch.personDetector(same), await batch.personDetector(Buffer.from(same)));
  assert.equal(text, 1); assert.equal(person, 1);
  assert.equal((await batch.drain()).uniqueOriginals, 1);
});

test('fake failure: synchronous and asynchronous failures settle safely and rethrow the SAME error without retrying', async () => {
  for (const synchronous of [true, false]) {
    const bytes = originals(); const error = new Error('injected native unavailable'); let calls = 0;
    const batch = prepareNativeInspectionBatch(bytes, {
      textDetector: () => { calls++; if (synchronous) throw error; return Promise.reject(error); },
      personDetector: async () => ({ people: [] })
    });
    const report = await batch.drain(); // no unhandled early rejection
    assert.equal(report.allSettled, true); assert.equal(report.allFulfilled, false);
    await assert.rejects(batch.textDetector(bytes[0]), actual => actual === error);
    await assert.rejects(batch.textDetector(bytes[0]), actual => actual === error);
    assert.equal(calls, 3);
  }
  for (const reason of [null, undefined, false, 'unavailable']) {
    const bytes = originals();
    const batch = prepareNativeInspectionBatch(bytes, { textDetector: () => Promise.reject(reason), personDetector: async () => ({ people: [] }) });
    assert.equal((await batch.drain()).allFulfilled, false);
    await batch.textDetector(bytes[0]).then(() => assert.fail('falsy rejection must not become success'), actual => assert.equal(actual, reason));
  }
});

test('fake queue: unknown or mutated bytes cannot borrow another original inspection; scheduled inputs are snapshots', async () => {
  const bytes = originals(); const inputs = [];
  const batch = prepareNativeInspectionBatch(bytes, {
    textDetector: async value => { inputs.push(value); return value.toString(); }, personDetector: async () => ({ people: [] })
  });
  bytes[0].fill(0);
  assert.equal(inputs[0].toString(), 'first-original');
  assert.throws(() => batch.textDetector(bytes[0]), /UNKNOWN_OR_CHANGED_ORIGINAL/u);
  assert.throws(() => batch.personDetector(Buffer.from('unregistered')), /UNKNOWN_OR_CHANGED_ORIGINAL/u);
  assert.equal(await batch.textDetector(Buffer.from('first-original')), 'first-original');
  await batch.drain();
});

test('fake queue: invalid batch or pre-aborted signal does not start work; later abort cannot create new work', async () => {
  let calls = 0; const detect = () => { calls++; return { people: [] }; };
  for (const invalid of [[], originals().slice(1), [null, ...originals().slice(1)]]) {
    assert.throws(() => prepareNativeInspectionBatch(invalid, { textDetector: detect, personDetector: detect }));
  }
  assert.equal(calls, 0);
  const cancelled = new AbortController(); cancelled.abort();
  assert.throws(() => prepareNativeInspectionBatch(originals(), { textDetector: detect, personDetector: detect, signal: cancelled.signal }));
  assert.equal(calls, 0);
  const controller = new AbortController(); const bytes = originals();
  const batch = prepareNativeInspectionBatch(bytes, { textDetector: detect, personDetector: detect, signal: controller.signal });
  assert.equal(calls, 6); controller.abort();
  assert.throws(() => batch.personDetector(bytes[0]));
  await batch.drain(); assert.equal(calls, 6);
});

test('existing serial person queue: prefetch does not create parallel person inference or repeated inference on consumption', async () => {
  const bytes = originals(); let active = 0; let maximum = 0; let calls = 0;
  const detector = createPersonDetector({ run: async () => {
    calls++; active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 2)); active--;
    return { version: 'fake-pinned-person', people: [] };
  } });
  const batch = prepareNativeInspectionBatch(bytes, { textDetector: async () => ({ available: true }), personDetector: detector });
  for (const value of bytes) { await batch.personDetector(value); await batch.personDetector(value); }
  await batch.drain(); assert.equal(maximum, 1); assert.equal(calls, 3);
});

const historicalSample = 'artifacts/local-scene-sample/2026-10-16T05-32-44-641Z';
const historicalBundle = 'artifacts/local-scene-sample/2026-10-19T15-24-45-758Z/streaming-concurrent-implementation-v1.zip';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Read only this hash-pinned, deflate-only fixture. It stores sizes in the
// local records; no extraction, external ZIP utility or general ZIP API.
function pinnedRenderCode(zip, names) {
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 6), 0);
    assert.equal(zip.readUInt16LE(offset + 8), 8);
    const size = zip.readUInt32LE(offset + 18);
    const outputSize = zip.readUInt32LE(offset + 22);
    const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26);
    const start = nameEnd + zip.readUInt16LE(offset + 28);
    const name = zip.toString('utf8', offset + 30, nameEnd);
    offset = start + size;
    if (!names.has(name)) continue;
    const bytes = inflateRawSync(zip.subarray(start, offset), { maxOutputLength: outputSize });
    assert.equal(bytes.length, outputSize);
    assert.ok(!entries.has(name), `duplicate archive member: ${name}`);
    entries.set(name, sha(bytes));
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.equal(entries.size, names.size);
  return entries;
}

test('read-only historical receipt: verify original frames and matching archived renderer bytes without reissuing approval', async () => {
  const [zip, rawReceipt, rawManifest] = await Promise.all([
    readFile(historicalBundle),
    readFile(`${historicalSample}/current-source-inputs-2026-10-19T14-54-30-524Z.json`),
    readFile(`${historicalSample}/manifest.json`),
  ]);
  assert.equal(sha(zip), '57283f20619af79c44c877d1fc00604e6f020725fc61132e6fb203fa6036ba8d');
  assert.equal(sha(rawReceipt), 'd409a9ac12c1575c09b305e781ea9e00ceb75dc4dc0cfebc7a3741484e7c51f1');
  const receipt = JSON.parse(rawReceipt), manifest = JSON.parse(rawManifest);
  assert.equal(sha(rawManifest), receipt.originalManifestSHA256);
  assert.equal(receipt.originalWorldHash, manifest.worldHash);
  assert.equal(receipt.geometryHash, manifest.geometryHash);
  assert.equal(receipt.sameGeometryLightsMaterialsCamerasAndShaders, true);
  assert.equal(receipt.colourPolicy.whiteSurfaceEnabled, true);
  const codeNames = new Set(['render.html', 'renderer.js', 'scene.js', 'glaze-profile.js', 'rounded-box.js']);
  const code = pinnedRenderCode(zip, codeNames);
  assert.deepEqual(new Map(receipt.code.map(({ file, sha256 }) => [file, sha256])), code);
  for (const [file, hash] of code) assert.equal(hash, manifest.renderCode[file], file);
  assert.equal(manifest.images.length, 3);
  const frames = await Promise.all(manifest.images.map(async image => {
    const hash = sha(await readFile(`${historicalSample}/${image.file}`));
    assert.equal(hash, image.sha256, image.file);
    return { file: image.file, sha256: hash, nativeCamera: image.camera.id, originalUnchanged: true };
  }));
  assert.deepEqual(receipt.images, frames);
  for (const flag of ['originalFilesChanged', 'independentlyQualityAccepted', 'approvedGameText', 'productionIntegrated']) {
    assert.equal(receipt[flag], false, flag);
  }
  for (const count of ['regeneratedImages', 'externalRequests', 'modelRequests', 'playerStateWrites']) {
    assert.equal(receipt[count], 0, count);
  }
});

test('current verifier rejects a changed renderer rather than rebinding old pixels or approving them', async () => {
  const manifest = JSON.parse(await readFile(`${historicalSample}/manifest.json`));
  const current = sha(await readFile('experiments/local-scene-sample/renderer.js'));
  assert.notEqual(current, manifest.renderCode['renderer.js']);
  await assert.rejects(checkExistingVisualInputs(historicalSample), error => {
    assert.equal(error.code, 'ERR_ASSERTION');
    assert.match(error.message, /renderer\.js differs from the code that rendered these actual pixels/u);
    assert.equal(error.actual, current);
    assert.equal(error.expected, manifest.renderCode['renderer.js']);
    return true;
  });
});

test('native queue scans the ordered original receipts and drains once', async () => {
  const script = await readFile('scripts/check-local-scene-sample.js', 'utf8');
  assert.match(script, /for \(const \[index, image\] of manifest\.images\.entries\(\)\)/u);
  assert.match(script, /existingHashes: report\.images\.map/u);
  assert.match(script, /sourceInputRecheck\.originalManifestSHA256, hash\(manifestBuffer\)/u);
  assert.match(script, /nativeQueue = await batch\.drain\(\)/u);
});
