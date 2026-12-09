import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonDetector } from './person-detector.js';
import { checkImageQuality } from './quality-filter.js';
import { normalizeVerifiedGeneratedImages, loadSceneImageOriginal, reviewCompletedSceneImages } from '../backrooms.js';
import { verifyImageCandidates } from './verified-candidates.js';
import { readGeneratedImageAsset } from '../cogview.js';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { createNativeTextDetector, NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('shared native queue: cancellation while queued starts no inference and does not block another operation', async () => {
  let release; const calls = [];
  const detect = createPersonDetector({ run: async bytes => {
    calls.push(bytes.toString()); if (bytes.toString() === 'head') await new Promise(resolve => { release = resolve; });
    return { people: [] };
  } });
  const head = detect(Buffer.from('head')); await tick();
  const controller = new AbortController(), reason = new Error('original operation expired');
  const aborted = detect(Buffer.from('queued'), { signal: controller.signal });
  const observed = assert.rejects(aborted, error => error === reason);
  const next = detect(Buffer.from('next-operation'));
  controller.abort(reason); await observed; assert.deepEqual(calls, ['head']);
  release(); await head; await next; assert.deepEqual(calls, ['head', 'next-operation']);
});

test('shared native queue: one cancelled coalesced caller cannot cancel another live owner of the same bytes', async () => {
  let release; const calls = [];
  const detect = createPersonDetector({ run: async bytes => {
    calls.push(bytes.toString()); if (bytes.toString() === 'head') await new Promise(resolve => { release = resolve; });
    return { people: [] };
  } });
  const head = detect(Buffer.from('head')); await tick();
  const a = new AbortController(), b = new AbortController();
  const original = Buffer.from('shared-image');
  const first = detect(original, { signal: a.signal }); const second = detect(original, { signal: b.signal });
  const rejected = assert.rejects(first, /operation ended/u);
  a.abort(new Error('operation ended')); await rejected;
  release(); await head; assert.deepEqual((await second).people, []);
  assert.deepEqual(calls, ['head', 'shared-image']);
  await detect(original); assert.equal(calls.length, 2);
});

test('shared native queue: running cancellation returns promptly, keeps other waiters and never issues another inference', async () => {
  let release; let calls = 0;
  const detect = createPersonDetector({ run: () => { calls++; return new Promise(resolve => { release = resolve; }); } });
  const controller = new AbortController(), bytes = Buffer.from('running-image');
  const first = detect(bytes, { signal: controller.signal }); const other = detect(bytes);
  await tick(); controller.abort(new Error('cancel only my operation'));
  await assert.rejects(first, /cancel only/u); assert.equal(calls, 1);
  release({ people: [] }); await other;
  await detect(bytes); assert.equal(calls, 1);
  await assert.rejects(detect(bytes, { signal: controller.signal }), /cancel only/u);
  assert.equal(calls, 1);
});

test('shared native queue: all coalesced owners cancel before admission, and no dead waiter prevents later independent work', async () => {
  let release; const calls = [];
  const detect = createPersonDetector({ run: async bytes => {
    calls.push(bytes.toString()); if (bytes.toString() === 'head') await new Promise(resolve => { release = resolve; });
    return { people: [] };
  } });
  const head = detect(Buffer.from('head')); await tick();
  const controllers = [new AbortController(), new AbortController()];
  const jobs = controllers.map(controller => detect(Buffer.from('cancelled-by-both'), { signal: controller.signal }));
  const done = Promise.allSettled(jobs); controllers.forEach(controller => controller.abort());
  await done; release(); await head; await tick();
  assert.deepEqual(calls, ['head']);
  await detect(Buffer.from('cancelled-by-both'));
  assert.deepEqual(calls, ['head', 'cancelled-by-both']);
});

const original = { id: 'a'.repeat(40), source: 'generated' };
const specs = [{ slot: 0, visualSpec: { semanticContract: { evidencePresent: true } } }];
const normalize = (signal, deps) => normalizeVerifiedGeneratedImages([original], specs, 'cancel-fixture', [], 0, '', signal, deps);

test('all generated layers: operation signal reaches original loader and quality checker; existing native gates stay unchanged', async () => {
  const controller = new AbortController(); let reads = 0; let checks = 0;
  const result = await normalize(controller.signal, {
    loadAsset: async (id, options) => { reads++; assert.equal(id, original.id); assert.equal(options.signal, controller.signal); return { buffer: Buffer.from('fixture') }; },
    qualityCheck: async (_bytes, options) => { checks++; assert.equal(options.signal, controller.signal);
      assert.equal(options.minWidth, 1024); assert.equal(options.minHeight, 932); assert.equal(options.checkText, true);
      assert.equal(options.semanticReview, 'joint'); return { valid: false, score: 0, issues: ['synthetic-rejection'] }; }
  });
  assert.deepEqual(result, []); assert.equal(reads, 1); assert.equal(checks, 1);
});

test('all generated layers: cancelling before, during original read or during check cannot publish, retry or poison rejection feedback', async () => {
  for (const phase of ['before', 'read', 'check']) {
    const controller = new AbortController(), reason = new Error(`cancel-${phase}`); let reads = 0; let checks = 0;
    if (phase === 'before') controller.abort(reason);
    await assert.rejects(normalize(controller.signal, {
      loadAsset: async () => { reads++; if (phase === 'read') controller.abort(reason); return { buffer: Buffer.from('fixture') }; },
      qualityCheck: async () => { checks++; controller.abort(reason); return { valid: false, issues: [] }; }
    }), error => error === reason);
    assert.equal(reads, phase === 'before' ? 0 : 1); assert.equal(checks, phase === 'check' ? 1 : 0);
  }
});

test('native quality: cancellation after real decode or OCR is not a watermark/quality rejection and starts no person inference', async () => {
  const pixels = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#dddddd' } }).png().toBuffer();
  const controller = new AbortController(), reason = new Error('cancelled while OCR completing'); let people = 0;
  await assert.rejects(checkImageQuality(pixels, { minWidth: 1, minHeight: 1, signal: controller.signal,
    textDetector: async () => { controller.abort(reason); return { available: false }; },
    personDetector: async () => { people++; return { people: [] }; }
  }), error => error === reason);
  assert.equal(people, 0);
});

test('original delivery: pre-cancelled generated reads do not load assets; completed late local reads do not escape cancellation', async () => {
  const controller = new AbortController(), reason = new Error('closed original operation'); controller.abort(reason);
  await assert.rejects(readGeneratedImageAsset('a'.repeat(40), { signal: controller.signal }), error => error === reason);
  const another = new AbortController(); let reads = 0;
  await assert.rejects(loadSceneImageOriginal(original, { signal: another.signal,
    loadGeneratedOriginal: async (_id, options) => { reads++; assert.equal(options.signal, another.signal);
      another.abort(reason); return { buffer: Buffer.from('late original') }; }
  }), error => error === reason);
  assert.equal(reads, 1);
});

test('shared OCR: cancelling one coalesced consumer leaves the native process alive for another owner', async () => {
  let release, jobSignal, calls = 0;
  const detector = createNativeTextDetector({ run: async (bytes, options) => {
    calls++; jobSignal = options.signal; await new Promise(resolve => { release = resolve; });
    return { version: NATIVE_TEXT_DETECTOR_VERSION, available: true, complete: true, assetHash: sha(bytes),
      watermarkDetected: false, sceneText: [] };
  } });
  const bytes = Buffer.from('shared-OCR-original'); const a = new AbortController(), b = new AbortController();
  const first = detector(bytes, { signal: a.signal }), second = detector(bytes, { signal: b.signal }); await tick();
  const rejected = assert.rejects(first, /only A/u); a.abort(new Error('only A cancelled')); await rejected;
  assert.equal(jobSignal.aborted, false); release();
  assert.equal((await second).complete, true); assert.equal(calls, 1);
});

test('shared OCR: when all owners cancel the running child gets cancellation; a fresh owner never joins its dead promise', async () => {
  let began, calls = 0;
  const detector = createNativeTextDetector({ run: async (bytes, { signal }) => {
    calls++;
    if (calls === 1) await new Promise((_resolve, reject) => {
      began = true; signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return { available: true, complete: true, assetHash: sha(bytes), watermarkDetected: false, sceneText: [] };
  } });
  const bytes = Buffer.from('cancel-and-rejoin'), controller = new AbortController();
  const first = detector(bytes, { signal: controller.signal }); await tick(); assert.equal(began, true);
  const stopped = assert.rejects(first, /original owner ended/u);
  controller.abort(new Error('original owner ended'));
  const fresh = detector(bytes); await stopped;
  assert.equal((await fresh).complete, true); assert.equal(calls, 2);
});

test('shared detector: input mutation while queued cannot bind another pixel result to the original SHA', async () => {
  let release; const seen = [];
  const detect = createPersonDetector({ run: async bytes => {
    seen.push(bytes.toString()); if (bytes.toString() === 'head') await new Promise(resolve => { release = resolve; });
    return { people: [] };
  } });
  const head = detect(Buffer.from('head')); await tick();
  const bytes = Buffer.from('immutable'); const pending = detect(bytes); bytes.fill(0);
  release(); await head; await pending;
  assert.deepEqual(seen, ['head', 'immutable']);
  await detect(Buffer.from('immutable')); assert.equal(seen.length, 2);
});

test('official candidates and final joint review also stop after late cancellation, not only generated pictures', async () => {
  const controller = new AbortController(), reason = new Error('source operation cancelled'); let checks = 0;
  await assert.rejects(verifyImageCandidates([{ id: 'source-fixture' }], {
    signal: controller.signal, visualSpecs: specs.map(spec => spec.visualSpec),
    loadAsset: async () => { controller.abort(reason); return { buffer: Buffer.from('late source') }; },
    qualityCheck: async () => { checks++; return { valid: true }; }
  }), error => error === reason);
  assert.equal(checks, 0);
  const final = new AbortController();
  await assert.rejects(reviewCompletedSceneImages([{}, {}, {}], 'unit-final-binding', 'unit evidence', final.signal, {
    jointReview: async () => { final.abort(reason); return { valid: true }; }
  }), error => error === reason);
});
