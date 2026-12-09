import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { observeRenderCompletion, validateDiagnosticDeadline, COMPLETION_OBSERVER_VERSION } from '../experiments/local-scene-sample/completion-observer.js';

// These are fake GL calls, not rendering, timing or image-quality evidence.
function harness({ statuses = [10], preserve = true, lost = false, error = 0, syncAvailable = true } = {}) {
  const calls = []; const sync = {}; let clock = 100; let yielded = false;
  const gl = { NO_ERROR: 0, SYNC_GPU_COMMANDS_COMPLETE: 3,
    ALREADY_SIGNALED: 10, CONDITION_SATISFIED: 11, TIMEOUT_EXPIRED: 12, WAIT_FAILED: 13,
    getContextAttributes: () => ({ preserveDrawingBuffer: preserve }),
    isContextLost: () => lost,
    getError: () => error,
    fenceSync(condition, flags) { calls.push(['fence', condition, flags]); return syncAvailable ? sync : null; },
    flush() { calls.push(['flush']); },
    clientWaitSync(actual, flags, timeout) {
      assert.equal(actual, sync); assert.equal(flags, 0); assert.equal(timeout, 0);
      assert.equal(yielded, true, 'even the first poll must follow a browser task'); yielded = false;
      calls.push(['poll', flags, timeout]); return statuses.shift() ?? 12;
    },
    deleteSync(actual) { assert.equal(actual, sync); calls.push(['delete']); }
  };
  const canvas = { getContext(kind) { assert.equal(kind, 'webgl2'); return gl; } };
  const options = { deadlineEpochMs: 200, now: () => clock,
    yieldTask: async delay => { calls.push(['yield', delay]); yielded = true; clock += Math.max(1, delay); } };
  return { canvas, options, calls, gl, advance: n => { clock += n; } };
}

test('fake fence: first and subsequent polls yield actual tasks, use zero timeout and delete the same sync', async () => {
  const fake = harness({ statuses: [12, 12, 11] });
  const result = await observeRenderCompletion(fake.canvas, fake.options);
  assert.equal(result.version, COMPLETION_OBSERVER_VERSION); assert.equal(result.polls, 3);
  assert.deepEqual(fake.calls, [['fence', 3, 0], ['flush'], ['yield', 0], ['poll', 0, 0],
    ['yield', 16], ['poll', 0, 0], ['yield', 16], ['poll', 0, 0], ['delete']]);
  assert.equal(result.deadlineEpochMs, 200);
});

test('fake fence: already-signaled status is accepted only after the first yielded task', async () => {
  const fake = harness();
  assert.equal((await observeRenderCompletion(fake.canvas, fake.options)).polls, 1);
  assert.deepEqual(fake.calls.at(-1), ['delete']);
});

test('fake fence: the original deadline expires without re-creation, longer waits or a second fence', async () => {
  const fake = harness({ statuses: Array(20).fill(12) });
  fake.options.deadlineEpochMs = 120;
  await assert.rejects(observeRenderCompletion(fake.canvas, fake.options), /ORIGINAL_DEADLINE_EXPIRED/u);
  assert.equal(fake.calls.filter(([name]) => name === 'fence').length, 1);
  assert.equal(fake.calls.filter(([name]) => name === 'delete').length, 1);
  assert.ok(fake.calls.filter(([name]) => name === 'yield').every(([, delay]) => delay <= 16));
});

test('fake fence: buffer persistence, context loss and existing GL errors fail before any fence', async () => {
  for (const [settings, message] of [[{ preserve: false }, /PRESERVED_DRAWING_BUFFER/u],
    [{ lost: true }, /CONTEXT_LOST/u], [{ error: 1280 }, /WEBGL_ERROR_1280/u],
    [{ syncAvailable: false }, /FENCE_UNAVAILABLE/u]]) {
    const fake = harness(settings);
    await assert.rejects(observeRenderCompletion(fake.canvas, fake.options), message);
    assert.ok(!fake.calls.some(([name]) => name === 'poll'));
    assert.ok(!fake.calls.some(([name]) => name === 'delete'));
  }
});

test('fake fence: wait failure, unexpected status, task failure and late context loss all clean up', async () => {
  for (const status of [13, 999]) {
    const fake = harness({ statuses: [status] });
    await assert.rejects(observeRenderCompletion(fake.canvas, fake.options), /WAIT_FAILED|UNKNOWN_FENCE_STATUS/u);
    assert.deepEqual(fake.calls.at(-1), ['delete']);
  }
  for (const fail of ['task', 'context', 'gl']) {
    const fake = harness();
    fake.options.yieldTask = async () => {
      if (fail === 'task') throw new Error('injected task failure');
      if (fail === 'context') fake.gl.isContextLost = () => true;
      if (fail === 'gl') fake.gl.getError = () => 1282;
    };
    await assert.rejects(observeRenderCompletion(fake.canvas, fake.options));
    assert.deepEqual(fake.calls.at(-1), ['delete']);
  }
});

test('deadline validation uses one origin, rejects missing, stale, fractional, reset or over-420s deadlines', () => {
  const origin = { startedAtEpochMs: 1000000, nowEpochMs: 1001000 };
  assert.equal(validateDiagnosticDeadline(1420000, origin), 1420000);
  for (const bad of [undefined, true, NaN, Infinity, 1001000, 1420001, 1420000.5, '1420000']) {
    assert.throws(() => validateDiagnosticDeadline(bad, origin), /ORIGINAL_ABSOLUTE_DEADLINE/u);
  }
  assert.throws(() => validateDiagnosticDeadline(1420000, { ...origin, nowEpochMs: 999999 }));
  assert.throws(() => validateDiagnosticDeadline(1420000, { ...origin, nowEpochMs: 1420000 }));
});

test('static diagnostic contract: no readback, encoding, drawing, sampling or renderer mutations in observer', async () => {
  const helper = await readFile('experiments/local-scene-sample/completion-observer.js', 'utf8');
  assert.doesNotMatch(helper, /\.readPixels\(|\.toDataURL\(|\.drawArrays\(|\.batch\(|\.setCamera\(|\.finish\(/u);
  assert.match(helper, /setTimeout\(resolve, delay\)/u);
  assert.match(helper, /await yieldTask\(0\)/u);
  const runner = await readFile('scripts/render-local-scene-sample.js', 'utf8');
  assert.match(runner, /flags\.has\('observe-completion'\)/u);
  assert.match(runner, /validateDiagnosticDeadline\(Number\(flags\.get\('diagnostic-deadline-epoch-ms'\)\)/u);
  assert.match(runner, /const moduleStartedAtEpochMs = Date\.now\(\)/u);
  assert.match(runner, /startedAtEpochMs: moduleStartedAtEpochMs/u);
  assert.match(runner, /moduleStartedAtMs \+ diagnosticDeadlineEpochMs - moduleStartedAtEpochMs/u);
  assert.doesNotMatch(runner, /diagnosticDeadlineEpochMs - performance\.timeOrigin/u);
  assert.match(runner, /cameraTimer\.measure\('completionWall'/u);
  assert.match(runner, /clearTimeout\(diagnosticWatchdog\)/u);
  assert.match(runner, /const closeOwnBrowser = /u);
  assert.match(runner, /flags\.has\('inspect-stream'\)/u);
  assert.match(runner, /nativeOwner = createStreamingNativeChecks\(/u);
  assert.match(runner, /stopOwnWork\(reason\)/u);
  assert.match(runner, /await nativeOwner\?\.close\(\); await inspectionStream\?\.drain\(\)/u);
  assert.ok(runner.indexOf('inspectionStream.register(camera.id, frozen') > runner.indexOf("cameraTimer.measure('pngWrite'"));
  const adapter = await readFile('experiments/local-scene-sample/streaming-native-checks.js', 'utf8');
  assert.match(adapter, /existingHashes: previousHashes/u);
  assert.match(adapter, /owner = createPersonDetectorSession\(\)/u);
  assert.match(runner, /OFFLINE_NATIVE_DIAGNOSTIC_NETWORK_FORBIDDEN/u);
  assert.match(runner, /passedNativeChecks = false/u);
});
