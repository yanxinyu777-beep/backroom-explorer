import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createStreamingNativeInspection } from '../experiments/local-scene-sample/streaming-inspection.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = ['01-wide', '02-detail', '03-close'];
const bytes = ids.map(id => Buffer.from(id));
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(overrides = {}) {
  const events = []; let setChecks = 0; const failures = [];
  const stream = createStreamingNativeInspection({ expectedIds: ids, deadlineEpochMs: 1000000,
    assertActive: () => {}, textDetector: async original => { events.push(['text', original.toString()]); return { text: [] }; },
    personDetector: async original => { events.push(['person', original.toString()]); return { people: [] }; },
    inspectImage: async (original, options) => {
      await options.textDetector(original); await options.personDetector(original);
      events.push(['quality', original.toString(), [...options.previousHashes]]);
      return { local: { valid: true, metrics: { perceptualHash: `hash-${original}` } },
        person: { checked: true, valid: true, sha256: sha(original) } };
    },
    inspectSet: async originals => { setChecks++; events.push(['set', originals.map(value => value.toString())]); return { outliers: [] }; },
    onFailure: error => failures.push(error), ...overrides });
  return { stream, events, failures, setChecks: () => setChecks };
}
const add = (stream, index, original = bytes[index]) => stream.register(ids[index], original, { sha256: sha(original) });

test('fake stream: first frozen image starts and completes checks before remaining originals exist, with ordered duplicate history', async () => {
  const { stream, events, setChecks } = setup();
  add(stream, 0); await tick();
  assert.equal(stream.snapshot().images[0].status, 'complete');
  assert.equal(stream.snapshot().registeredImages, 1); assert.equal(setChecks(), 0);
  add(stream, 1); add(stream, 2);
  const result = await stream.finish();
  assert.equal(result.passedNativeChecks, true); assert.equal(result.independentlyQualityAccepted, false);
  assert.equal(result.images.length, 3); assert.equal(setChecks(), 1);
  assert.deepEqual(events.filter(([kind]) => kind === 'quality').map(([, id, history]) => [id, history]), [
    [ids[0], []], [ids[1], [`hash-${ids[0]}`]], [ids[2], [`hash-${ids[0]}`, `hash-${ids[1]}`]],
  ]);
  assert.equal(events.filter(([kind]) => kind === 'text').length, 3);
  assert.equal(events.filter(([kind]) => kind === 'person').length, 3);
});

test('fake stream: exact pre-seal reconnect reuses work; finish is pinned and never repeats final set check', async () => {
  const { stream, events, setChecks } = setup();
  add(stream, 0); add(stream, 0, Buffer.from(bytes[0])); add(stream, 1); add(stream, 2);
  const first = stream.finish(); assert.equal(first, stream.finish()); await first;
  assert.equal(events.filter(([kind]) => kind === 'person').length, 3); assert.equal(setChecks(), 1);
});

test('fake stream: changed SHA, replacement, wrong order, duplicate original or a fourth image cannot start extra work', async () => {
  for (const kind of ['sha', 'replace', 'order', 'duplicate', 'fourth']) {
    const { stream, events } = setup();
    if (kind === 'fourth') ids.forEach((_, i) => add(stream, i));
    else if (kind !== 'sha' && kind !== 'order') add(stream, 0);
    const before = events.length;
    if (kind === 'sha') assert.throws(() => stream.register(ids[0], bytes[0], { sha256: 'f'.repeat(64) }), /SHA_MISMATCH/u);
    if (kind === 'replace') assert.throws(() => add(stream, 0, Buffer.from('different')), /REPLACED/u);
    if (kind === 'order') assert.throws(() => add(stream, 1), /ORDER/u);
    if (kind === 'duplicate') assert.throws(() => add(stream, 1, bytes[0]), /DUPLICATE/u);
    if (kind === 'fourth') assert.throws(() => stream.register(undefined, bytes[1], { sha256: sha(bytes[1]) }), /ORDER/u);
    assert.equal(events.length, before); await stream.drain();
    assert.equal(stream.snapshot().failed, true);
  }
});

test('fake stream: final callback failure is pinned and diagnostic callbacks cannot overwrite original identity', async () => {
  const setError = new Error('full colour check unavailable');
  const { stream, failures } = setup({
    inspectImage: async original => ({ id: 'forged', sha256: 'f'.repeat(64), native: 'forged',
      local: { valid: true, metrics: {} }, person: { checked: true, valid: true, sha256: sha(original) } }),
    inspectSet: async () => { throw setError; }
  });
  ids.forEach((_, i) => add(stream, i));
  await assert.rejects(stream.finish(), error => error === setError);
  assert.equal(failures.length, 1); assert.equal(stream.snapshot().failed, true);
  assert.deepEqual(stream.snapshot().images.map(image => image.id), ids);
  assert.ok(stream.snapshot().images.every((image, index) => image.sha256 === sha(bytes[index]) && image.native !== 'forged'));
});

test('fake stream: detector failure is retained, not an empty result, retry or unhandled early rejection', async () => {
  for (const reason of [new Error('native unavailable'), null, undefined]) {
    let calls = 0;
    const { stream, failures } = setup({ textDetector: () => { calls++; return Promise.reject(reason); } });
    add(stream, 0); await tick();
    assert.equal(stream.snapshot().failed, true); assert.equal(failures.length, 1);
    assert.throws(() => add(stream, 1));
    await stream.drain(); assert.equal(calls, 1);
    assert.equal(stream.snapshot().images[0].status, 'rejected');
  }
});

test('fake stream: original expiry rejects even a late successful native result and prevents queued quality and further registrations', async () => {
  let release; let expired = false; let checks = 0;
  const { stream } = setup({ assertActive: () => { if (expired) throw new Error('original deadline expired'); },
    textDetector: () => new Promise(resolve => { release = resolve; }),
    inspectImage: async (original, options) => { checks++; await options.textDetector(original); throw new Error('late work must not continue'); } });
  add(stream, 0); await tick(); expired = true; release({ text: [] }); await stream.drain();
  assert.equal(stream.snapshot().failed, true); assert.equal(checks, 1);
  assert.throws(() => add(stream, 1), /original deadline/u);
});

test('fake stream: missing images, incomplete/person-positive checks, wrong original or final colour rejection cannot finish successfully', async () => {
  for (const result of [undefined, { local: { valid: true }, person: { valid: true, checked: false } },
    { local: { valid: true }, person: { valid: false, checked: true } },
    { local: { valid: true }, person: { valid: true, checked: true, sha256: 'f'.repeat(64) } }]) {
    const { stream } = setup({ inspectImage: async () => result });
    add(stream, 0); add(stream, 1); add(stream, 2);
    await assert.rejects(stream.finish(), /REJECTED_OR_INCOMPLETE/u); await stream.drain();
  }
  const missing = setup(); add(missing.stream, 0);
  await assert.rejects(missing.stream.finish(), /THREE_ORIGINALS_REQUIRED/u); await missing.stream.drain();
  const badSet = setup({ inspectSet: async () => ({ outliers: [2] }) });
  ids.forEach((_, i) => add(badSet.stream, i));
  await assert.rejects(badSet.stream.finish(), /FINAL_SET_REJECTED/u);
});

test('fake stream: caller mutation cannot change a registered original, and abort blocks every subsequent lookup', async () => {
  const controller = new AbortController(); let held;
  const { stream } = setup({ signal: controller.signal, textDetector: async original => { held = original; return { text: [] }; } });
  const mutable = Buffer.from(bytes[0]); add(stream, 0, mutable); mutable.fill(0);
  assert.equal(held.toString(), ids[0]);
  controller.abort(new Error('explicit original operation cancellation'));
  await stream.drain(); assert.equal(stream.snapshot().failed, true);
  assert.throws(() => add(stream, 1), /cancellation/u);
});

test('fake stream: native failure diagnostics retain timeout phase and reason without losing the original identity', async () => {
  const error = Object.assign(new Error('native inference timeout'), {
    code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'inference', detectorReason: 'timeout' });
  const { stream } = setup({ personDetector: async () => { throw error; } });
  add(stream, 0); await stream.drain();
  const result = stream.snapshot();
  assert.equal(result.failure.detectorPhase, 'inference');
  assert.equal(result.failure.detectorReason, 'timeout');
  assert.equal(result.images[0].native.person.error.detectorReason, 'timeout');
  assert.equal(result.images[0].sha256, sha(bytes[0]));
});
