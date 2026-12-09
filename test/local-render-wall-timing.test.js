import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRenderPhaseTimer, LOCAL_RENDER_TIMING_VERSION } from '../scripts/local-render-wall-timing.js';

// All durations here are fake-clock observations, not render measurements.
test('fake clock: sequential phases retain return values and leave overhead unattributed', async () => {
  let clock = 20;
  const timer = createRenderPhaseTimer({ now: () => clock, scope: 'fake-camera' });
  clock += 3;
  const token = {};
  assert.equal(await timer.measure('cameraSetup', async () => { clock += 5; return token; }), token);
  clock += 7;
  assert.equal(timer.measureSync('imageHash', () => { clock += 11; return 'sha'; }), 'sha');
  clock += 2;
  const measured = timer.snapshot();
  assert.equal(measured.version, LOCAL_RENDER_TIMING_VERSION);
  assert.equal(measured.scope, 'fake-camera');
  assert.equal(measured.elapsedMs, 28);
  assert.equal(measured.measuredPhaseMs, 16);
  assert.equal(measured.unattributedMs, 12);
  assert.deepEqual(measured.phases, {
    cameraSetup: { startedAfterMs: 3, elapsedMs: 5, status: 'complete' },
    imageHash: { startedAfterMs: 15, elapsedMs: 11, status: 'complete' }
  });
  assert.throws(() => { measured.phases.cameraSetup.elapsedMs = 1; }, TypeError);
});

test('fake clock: failed operations keep partial elapsed evidence and propagate the same error', async () => {
  let clock = 100;
  const timer = createRenderPhaseTimer({ now: () => clock });
  const failure = new Error('injected failure; no browser or GPU');
  await assert.rejects(timer.measure('pngExport', async () => { clock += 19; throw failure; }), error => error === failure);
  const measured = timer.snapshot();
  assert.deepEqual(measured.phases.pngExport, { startedAfterMs: 0, elapsedMs: 19, status: 'failed' });
  assert.equal(measured.elapsedMs, 19);
  assert.equal(measured.unattributedMs, 0);
});

test('fake clock: phases cannot overlap, repeat names, or hide an active operation in a snapshot', async () => {
  let clock = 0;
  const timer = createRenderPhaseTimer({ now: () => clock });
  let finish;
  const pending = timer.measure('sampleLoop', () => new Promise(resolve => { finish = resolve; }));
  assert.throws(() => timer.snapshot(), /unfinished/u);
  assert.throws(() => timer.measureSync('present', () => {}), /sequential/u);
  clock = 10; finish(); await pending;
  assert.throws(() => timer.measureSync('sampleLoop', () => {}), /uniquely/u);
  assert.deepEqual(Object.keys(timer.snapshot().phases), ['sampleLoop']);
});

test('fake clock: externally supplied process-relative origin includes pre-helper initialization', () => {
  let clock = 37;
  const timer = createRenderPhaseTimer({ now: () => clock, startedAtMs: 12, scope: 'fake-initialization' });
  timer.measureSync('browserLaunch', () => { clock += 8; });
  const measured = timer.snapshot();
  assert.equal(measured.elapsedMs, 33);
  assert.equal(measured.unattributedMs, 25);
  assert.equal(measured.phases.browserLaunch.startedAfterMs, 25);
  assert.throws(() => createRenderPhaseTimer({ now: () => NaN }), /finite/u);
  clock = 11; assert.throws(() => timer.snapshot(), /monotonic/u);
});

test('static runner contract: legacy boundary and batch/camera/output checks remain intact', async () => {
  const runner = await readFile('scripts/render-local-scene-sample.js', 'utf8');
  for (const phase of ['cameraSetup', 'sampleLoop', 'present', 'pngExport', 'metadata', 'stats', 'pngWrite', 'imageHash']) {
    assert.match(runner, new RegExp(`cameraTimer\\.measure(?:Sync)?\\('${phase}'`, 'u'));
  }
  const start = runner.indexOf('const started = Date.now();');
  const pngWrite = runner.indexOf("cameraTimer.measure('pngWrite'");
  const imageHash = runner.indexOf("cameraTimer.measureSync('imageHash'");
  const elapsed = runner.indexOf('const elapsedMs = Date.now() - started;');
  const manifest = runner.indexOf('const checkpointStartedAtMs', elapsed);
  assert.ok(start >= 0 && start < pngWrite && pngWrite < imageHash && imageHash < elapsed && elapsed < manifest);
  assert.match(runner, /i < samples; i \+= 2/u);
  assert.match(runner, /Math\.min\(2, samples - i\)/u);
  assert.match(runner, /Math\.round\(\(Date\.now\(\) - started\) \/ 1000\)/u);
  assert.match(runner, /assert\.equal\(result\.width, 1024\); assert\.equal\(result\.height, 1024\)/u);
  assert.match(runner, /result\.entropy > 1/u);
  assert.match(runner, /report\.runnerCode = Object\.fromEntries\(\[\.\.\.runnerBytes\]/u);
  assert.match(runner, /'render-local-scene-sample\.js', 'local-render-wall-timing\.js'/u);
  assert.match(runner, /observedThroughCleanupAtProcessMs/u);
  assert.match(runner, /processObservedThroughFinalManifestMs/u);
  assert.match(runner, /not a complete game-turn or image-quality inspection budget/u);
});
