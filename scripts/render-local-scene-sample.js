import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { buildScene } from '../experiments/local-scene-sample/scene.js';
import { compileRoomBlueprint, verifyBlueprintBinding } from '../experiments/local-scene-sample/room-blueprint.js';
import { buildRoomWorld } from '../experiments/local-scene-sample/room-builder.js';
import { createRenderPhaseTimer, LOCAL_RENDER_TIMING_VERSION } from './local-render-wall-timing.js';
import { validateDiagnosticDeadline, COMPLETION_OBSERVER_VERSION } from '../experiments/local-scene-sample/completion-observer.js';
import { STREAMING_INSPECTION_VERSION } from '../experiments/local-scene-sample/streaming-inspection.js';

// Pair the two clocks at the same boundary. performance.timeOrigin+now is
// useful for chronology, but is not guaranteed to equal Date.now on Windows.
// Never compare one clock's origin with the other's reading to validate an
// absolute deadline, and never give a camera a fresh duration.
const moduleStartedAtEpochMs = Date.now();
const moduleStartedAtMs = performance.now();
const initializationTimer = createRenderPhaseTimer({ startedAtMs: moduleStartedAtMs, scope: 'initialization' });
// Fingerprint both host-side files before any rendering. Browser-side files
// remain served from the immutable byte snapshot below.
const runnerFiles = ['render-local-scene-sample.js', 'local-render-wall-timing.js'];
const runnerBytes = new Map(await Promise.all(runnerFiles.map(async name => [name,
  await readFile(fileURLToPath(new URL(name, import.meta.url)))])));
const flags = new Map(process.argv.slice(2).map(arg => { const [k, ...v] = arg.replace(/^--/u, '').split('='); return [k, v.join('=') || true]; }));
const samples = Number(flags.get('samples') || 512);
assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 2048);
const only = flags.get('only');
const sourceKey = flags.get('source');
const observeCompletion = flags.has('observe-completion');
const inspectStream = flags.has('inspect-stream');
const ceramicRimStudy = flags.has('study-ceramic-rim');
const resumeStudies=flags.get('resume-ceramic-capture');
assert.ok(!observeCompletion || flags.get('observe-completion') === true, 'completion observation must be explicitly enabled');
assert.ok(!inspectStream || flags.get('inspect-stream') === true, 'stream inspection must be explicitly enabled');
assert.ok(observeCompletion || inspectStream || !flags.has('diagnostic-deadline-epoch-ms'), 'a diagnostic deadline requires an explicit diagnostic mode');
const diagnosticDeadlineEpochMs = observeCompletion || inspectStream ? validateDiagnosticDeadline(Number(flags.get('diagnostic-deadline-epoch-ms')),
  { startedAtEpochMs: moduleStartedAtEpochMs, nowEpochMs: Date.now() }) : null;
const diagnosticMonotonicDeadlineMs = diagnosticDeadlineEpochMs === null ? null
  : moduleStartedAtMs + diagnosticDeadlineEpochMs - moduleStartedAtEpochMs;
if (observeCompletion && !inspectStream && !resumeStudies) assert.ok(typeof only === 'string' && samples === 1024,
  'the completion diagnostic is one explicitly selected native 1024-SPP camera, never a reduced-quality preview');
if (inspectStream) assert.ok(!only && typeof sourceKey === 'string' && samples === 1024,
  'stream inspection requires a source-bound full three-camera native 1024-SPP render');
if (resumeStudies) assert.ok(typeof resumeStudies==='string'
  && /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/u.test(resumeStudies)
  && ceramicRimStudy && observeCompletion && !inspectStream && !only && sourceKey && samples===1024,
  'only complete the missing native cameras of a pinned local ceramic diagnostic');
if (ceramicRimStudy) assert.ok(flags.get('study-ceramic-rim') === true && (inspectStream||resumeStudies) && observeCompletion,
  'the ceramic rim study uses the three original 1024-SPP views and the same bounded native verification');
let world, archive;
if (sourceKey) {
  assert.match(String(sourceKey), /^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu);
  const pointer = JSON.parse(await readFile(`data/primary-source-archive-v1/${sourceKey}/current.json`, 'utf8'));
  archive = JSON.parse(await readFile(`data/primary-source-archive-v1/${sourceKey}/${pointer.sourceHash}.json`, 'utf8'));
  const caption = flags.get('caption-file') ? await readFile(path.resolve(String(flags.get('caption-file'))), 'utf8') : undefined;
  const blueprint = compileRoomBlueprint(archive, { caption });
  verifyBlueprintBinding(blueprint, { archive }); world = buildRoomWorld(blueprint, { archive });
} else world = buildScene();
const sha = b => createHash('sha256').update(b).digest('hex');
const baselineWorldHash=sha(JSON.stringify(world));
if(ceramicRimStudy){
  const {withCeramicRimStudy}=await import('../experiments/local-scene-sample/ceramic-rim.js');
  world=withCeramicRimStudy(world);
}
const worldHash = sha(JSON.stringify(world));
archive ||= JSON.parse(await readFile(`data/primary-source-archive-v1/${world.recipe.source.key}/${world.recipe.source.archiveHash}.json`, 'utf8'));
assert.equal(archive.sourceHash, world.recipe.source.archiveHash);
assert.equal(archive.canon, 'wikidot');
const roomSource = archive.level.loreSource.entries[world.recipe.source.entryIndices[0]].text;
if (!sourceKey) { assert.match(roomSource, /11m2/u); assert.match(roomSource, /洗手台和浴缸/u); assert.match(roomSource, /光滑、洁白的瓷砖/u); }
const output = path.resolve(`artifacts/local-scene-sample/${new Date().toISOString().replace(/[:.]/gu, '-')}`);
await mkdir(output, { recursive: true });
const basePath = path.resolve('experiments/local-scene-sample');
const allowedFiles = new Set(['render.html', 'scene.js', 'renderer.js', 'glaze-profile.js', 'rounded-box.js', 'world.json']);
if (observeCompletion) allowedFiles.add('completion-observer.js');
if (ceramicRimStudy) allowedFiles.add('ceramic-rim.js');
// Serve immutable source bytes captured for this run, even if the experiment is
// edited during a long GPU job. The manifest fingerprints what actually ran.
const sourceBytes = new Map(await Promise.all([...allowedFiles].map(async name => [name,
  name === 'world.json' ? Buffer.from(JSON.stringify(world)) : await readFile(path.join(basePath, name))])));
const captured = new Map();
let captureReceipt;
if(resumeStudies){
  const previousDirectory=path.resolve('artifacts/local-scene-sample',resumeStudies);
  const bytes=await readFile(path.join(previousDirectory,'manifest.json')),previous=JSON.parse(bytes);
  assert.equal(previous.worldHash,worldHash);assert.equal(previous.rimExperiment?.baselineWorldHash,baselineWorldHash);
  assert.ok(previous.prototypeOnly && !previous.productionIntegrated && previous.nativeInspection
    && previous.samplesPerPixel===1024 && previous.errors?.length>0 && previous.images?.length>0 && previous.images.length<3);
  assert.deepEqual(previous.dimensions,[1024,1024]);
  for(const [k,data] of sourceBytes)assert.equal(previous.renderCode[k],sha(data),k);
  const ids=world.recipe.cameras.map(c=>c.id);
  for(const img of previous.images){
    const camera=world.recipe.cameras.find(c=>img.file===c.id+'.png');
    assert.ok(camera && !captured.has(camera.id) && img.nativeCameraRender && img.independentlyQualityAccepted===false);
    assert.deepEqual(img.camera,camera);assert.equal(img.worldHash,worldHash);
    const original=await readFile(path.join(previousDirectory,camera.id+'.png'));
    assert.equal(sha(original),img.sha256);
    const info=await sharp(original).metadata();assert.deepEqual([info.format,info.width,info.height],['png',1024,1024]);
    captured.set(camera.id,{img,original});
  }
  captureReceipt={manifestSha256:sha(bytes),sourceArtifact:resumeStudies,sourceDeadline:previous.completionObservation.absoluteDeadlineEpochMs,
    originalCameraIds:[...captured.keys()],newCameraIds:ids.filter(id=>!captured.has(id)),
    status:'captured-originals-only; new local experiment with separate deadline, no resubmission of a game turn'};
}
const server = createServer(async (req, res) => {
  const name = new URL(req.url, 'http://local').pathname.slice(1) || 'render.html';
  if (!allowedFiles.has(name)) { res.writeHead(404); res.end(); return; }
  try { const data = sourceBytes.get(name); res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html' : name.endsWith('.json') ? 'application/json' : 'text/javascript'); res.end(data); }
  catch { res.writeHead(500); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const report = { version: world.recipe.version, createdAt: new Date().toISOString(), prototypeOnly: true,
  productionIntegrated: false, source: world.recipe.source, interpretation: world.recipe.interpretation,
  worldHash, dimensions: [1024, 1024], croppedFromAnotherImage: false, generatedModelRequests: 0, paidRequests: 0,
  externalRequests: 0, saveWrites: 0, objects: world.objects.length, sourceExcerpt: roomSource,
  samplesPerPixel: samples, images: [], errors: [] };
if (world.blueprint) report.blueprint = world.blueprint;
if (ceramicRimStudy) report.rimExperiment={
  baselineWorldHash, mechanism:world.recipe.interpretation.ceramicRimStudy, grantsImageApproval:false,
  ...(captureReceipt?{boundedMissingCameraPass:captureReceipt}:{}),
};
report.geometryHash = sha(JSON.stringify({ objects: world.objects, room: world.recipe.interpretation.room,
  light: world.recipe.light, materialOverrides: world.materialOverrides || null }));
report.renderCode = Object.fromEntries([...sourceBytes].map(([name, data]) => [name, sha(data)]));
report.runnerCode = Object.fromEntries([...runnerBytes].map(([name, data]) => [name, sha(data)]));
report.completionObservation = { enabled: observeCompletion, version: COMPLETION_OBSERVER_VERSION,
  absoluteDeadlineEpochMs: diagnosticDeadlineEpochMs,
  scope: 'Optional completion wall observation only; original shader, finish, two-sample batches, seed, 1024-SPP and PNG path remain unchanged.' };
report.streamInspection = { enabled: inspectStream, version: STREAMING_INSPECTION_VERSION,
  absoluteDeadlineEpochMs: diagnosticDeadlineEpochMs, productionIntegrated: false,
  limitation: 'Render/native-check diagnostic only; excludes story generation and final external joint scene/fixture review.' };
report.timing = {
  version: LOCAL_RENDER_TIMING_VERSION,
  clock: 'Node performance.now; host-side monotonic wall milliseconds, not GPU timestamps',
  phaseScope: 'Each awaited operation includes IPC and any completion waits; sampleLoop includes progress logging.',
  legacyElapsedMsScope: 'Date.now before camera setup through PNG write and image SHA; excludes manifest writes and cleanup.',
  process: {
    timeOrigin: new Date(performance.timeOrigin).toISOString(),
    moduleBodyAtProcessMs: moduleStartedAtMs,
    readyForFirstCameraAtProcessMs: null,
    initializationFromModuleBodyMs: null,
    observedThroughCleanupAtProcessMs: null,
    cleanupMs: null,
    observationBoundary: 'After browser/server cleanup, before final manifest serialization/write, final logging, and natural process exit.'
  },
  initialization: null, cameraAttempts: [], manifestCheckpoints: []
};
report.postprocessing = { nativeResolution: true, geometryGuidedRadianceDenoising: true, resize: false, generativeRepaint: false };
let browser, browserClosing, diagnosticWatchdog, inspectionStream, nativeOwner;
const nativeController = new AbortController();
const originalNodeFetch = globalThis.fetch;
if (inspectStream) globalThis.fetch = async () => {
  report.externalRequests++;
  throw new Error('OFFLINE_NATIVE_DIAGNOSTIC_NETWORK_FORBIDDEN');
};
let diagnosticExpired = false;
const closeOwnBrowser = () => browser ? (browserClosing ||= browser.close()) : Promise.resolve();
const recordFailure = error => {
  const message = error?.message || String(error);
  if (!report.errors.includes(message)) report.errors.push(message);
  process.exitCode = 1;
};
const stopOwnWork = reason => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  if (!nativeController.signal.aborted) nativeController.abort(error);
  void nativeOwner?.close().catch(recordFailure);
  void closeOwnBrowser().catch(recordFailure);
};
const assertDiagnosticActive = () => {
  nativeController.signal.throwIfAborted();
  if (diagnosticDeadlineEpochMs !== null && (diagnosticExpired || Date.now() >= diagnosticDeadlineEpochMs
    || performance.now() >= diagnosticMonotonicDeadlineMs)) {
    diagnosticExpired = true;
    throw new Error('DIAGNOSTIC_ORIGINAL_DEADLINE_EXPIRED');
  }
};
try {
  assertDiagnosticActive();
  if (diagnosticDeadlineEpochMs !== null) {
    diagnosticWatchdog = setTimeout(() => {
      diagnosticExpired = true; process.exitCode = 1;
      const reason = new Error('DIAGNOSTIC_ORIGINAL_DEADLINE_EXPIRED');
      recordFailure(reason);
      // Close only this isolated diagnostic browser; never the player's tab
      // or the game service. A later step cannot create a fresh deadline.
      stopOwnWork(reason);
    }, Math.max(0, Math.min(diagnosticDeadlineEpochMs - Date.now(),
      diagnosticMonotonicDeadlineMs - performance.now())));
  }
  const angle = flags.get('hardware') === true ? 'd3d11' : flags.get('hardware') || (process.platform === 'win32' ? 'gl' : null);
  const options = { headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
    ...(angle ? ['--use-gl=angle', `--use-angle=${angle}`, '--enable-gpu'] : [])] };
  browser = await initializationTimer.measure('browserLaunch', async () => {
    try { return await chromium.launch(options); }
    catch (e) { if (!/Executable doesn't exist/u.test(e.message)) throw e; return chromium.launch({ ...options, channel: 'msedge' }); }
  });
  assertDiagnosticActive(); report.browserVersion = browser.version();
  const page = await initializationTimer.measure('browserPage', () => browser.newPage({ viewport: { width: 1024, height: 1024 } }));
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('console', message => { if (message.type() === 'warning' || message.type() === 'error') console.log(message.text()); });
  await page.route('**/*', async route => {
    if (!route.request().url().startsWith(`${base}/`)) { report.externalRequests++; await route.abort(); return; }
    await route.continue();
  });
  await initializationTimer.measure('pageAndRendererReady', async () => {
    await page.goto(base); await page.waitForFunction(() => window.sampleReady, { timeout: 20000 });
    report.device = await page.evaluate(() => window.sample.device);
    report.transport = await page.evaluate(() => window.sample.transport);
  });
  assertDiagnosticActive();
  assert.ok(report.transport?.version && report.transport?.materialParameterVersion,
    'the manifest must identify the actual light transport and material implementation');
  console.log(JSON.stringify({ output, device: report.device, samples, objects: world.objects.length }));
  const cameras = world.recipe.cameras.filter(c => (!only || c.id === only)&&!captured.has(c.id));
  assert.ok(cameras.length > 0);
  for(const {img,original} of captured.values()){
    await writeFile(path.join(output,img.file),original,{flag:'wx'});
    report.images.push({...img,exactOriginalRetained:true,originManifestSha256:captureReceipt.manifestSha256});
  }
  if (inspectStream) {
    assert.equal(cameras.length, 3);
    const inspectionFiles = ['experiments/local-scene-sample/streaming-inspection.js',
      'experiments/local-scene-sample/streaming-native-checks.js',
      'experiments/local-scene-sample/native-inspection.js', 'experiments/local-scene-sample/room-blueprint.js',
      'experiments/local-scene-sample/room-builder.js', 'server/images/quality-filter.js',
      'server/images/person-detector.js', 'server/images/person-detector-process.js',
      'server/images/native-text-detector.js', 'server/images/native-ocr-windows.ps1',
      'server/images/generation-label-policy.js', 'server/images/white-surface-consistency.js'];
    report.streamInspection.implementation = Object.fromEntries(await Promise.all(inspectionFiles.map(async file => [file, sha(await readFile(file))])));
    const { createStreamingNativeChecks } = await import('../experiments/local-scene-sample/streaming-native-checks.js');
    nativeOwner = createStreamingNativeChecks({ world, archive, expectedIds: cameras.map(camera => camera.id),
      deadlineEpochMs: diagnosticDeadlineEpochMs, startedAtMs: moduleStartedAtMs, now: () => performance.now(),
      signal: nativeController.signal, assertActive: assertDiagnosticActive,
      onFailure: error => { recordFailure(error); stopOwnWork(error); } });
    inspectionStream = nativeOwner.stream;
    report.streamInspection.colourPolicy = nativeOwner.colourPolicy;
    report.streamInspection.detectorVersions = nativeOwner.detectorVersions;
  }
  report.timing.initialization = initializationTimer.snapshot();
  report.timing.process.readyForFirstCameraAtProcessMs = performance.now();
  report.timing.process.initializationFromModuleBodyMs = report.timing.process.readyForFirstCameraAtProcessMs - moduleStartedAtMs;
  for (const camera of cameras) {
    // Preserve the legacy Date.now boundary and progress-log meaning. Phase
    // observations use a separate monotonic clock and do not change batch size.
    const started = Date.now();
    const cameraTimer = createRenderPhaseTimer({ scope: `camera:${camera.id}` });
    const attempt = { cameraId: camera.id, status: 'running', timing: null,
      startedAfterModuleMs: performance.now() - moduleStartedAtMs };
    report.timing.cameraAttempts.push(attempt);
    try {
      await cameraTimer.measure('cameraSetup', () => page.evaluate(c => window.sample.setCamera(c), camera));
      await cameraTimer.measure('sampleLoop', async () => {
        for (let i = 0; i < samples; i += 2) {
          assertDiagnosticActive();
          await page.evaluate(n => window.sample.batch(n), Math.min(2, samples - i));
          if (i % 16 === 0) console.log(`${camera.id}: ${Math.min(i + 2, samples)}/${samples} samples, ${Math.round((Date.now() - started) / 1000)}s`);
        }
      });
      assertDiagnosticActive();
      await cameraTimer.measure('present', () => page.evaluate(() => window.sample.present()));
      if (observeCompletion) attempt.completionObservation = await cameraTimer.measure('completionWall', () => page.evaluate(async deadlineEpochMs => {
        const { observeRenderCompletion } = await import('/completion-observer.js');
        const canvases = document.querySelectorAll('canvas');
        if (canvases.length !== 1) throw new Error('DIAGNOSTIC_REQUIRES_EXACTLY_ONE_CANVAS');
        return observeRenderCompletion(canvases[0], { deadlineEpochMs });
      }, diagnosticDeadlineEpochMs));
      assertDiagnosticActive();
      const png = await cameraTimer.measure('pngExport', async () => Buffer.from(await page.evaluate(() => window.sample.png()), 'base64'));
      assertDiagnosticActive();
      const meta = await cameraTimer.measure('metadata', async () => {
        const result = await sharp(png).metadata(); assert.equal(result.width, 1024); assert.equal(result.height, 1024); return result;
      });
      const statistics = await cameraTimer.measure('stats', async () => {
        const result = await sharp(png).stats(); assert.ok(result.entropy > 1, 'empty/solid output cannot be a sample'); return result;
      });
      const name = `${camera.id}.png`;
      assertDiagnosticActive();
      await cameraTimer.measure('pngWrite', () => writeFile(path.join(output, name), png));
      const imageHash = cameraTimer.measureSync('imageHash', () => sha(png));
      assertDiagnosticActive();
      const elapsedMs = Date.now() - started;
      attempt.status = 'complete'; attempt.timing = cameraTimer.snapshot();
      attempt.completedAfterModuleMs = performance.now() - moduleStartedAtMs;
      report.images.push({ file: name, camera, worldHash, sha256: imageHash, bytes: png.length,
        width: meta.width, height: meta.height, entropy: statistics.entropy, elapsedMs,
        timing: attempt.timing, nativeCameraRender: true, independentlyQualityAccepted: false });
    } catch (e) {
      attempt.status = 'failed'; attempt.timing = cameraTimer.snapshot(); throw e;
    }
    if (inspectionStream) {
      // Only a completely written native PNG can enter the detector queues.
      // Never inspect a live framebuffer or mark a partial manifest approved.
      assertDiagnosticActive();
      const image = report.images.at(-1), frozen = await readFile(path.join(output, image.file));
      assert.equal(sha(frozen), image.sha256);
      inspectionStream.register(camera.id, frozen, { sha256: image.sha256 });
      report.nativeInspection = inspectionStream.snapshot();
    }
    // A failed manifest checkpoint is not relabeled as a failed camera phase.
    const checkpointStartedAtMs = performance.now();
    const checkpoint = { afterCameraId: camera.id, status: 'running', elapsedMs: null,
      scope: 'Manifest serialization/write after legacy camera elapsedMs boundary; included in process wall clock.' };
    report.timing.manifestCheckpoints.push(checkpoint);
    try {
      await writeFile(path.join(output, 'manifest.json'), JSON.stringify(report, null, 2));
      checkpoint.status = 'complete';
    } finally {
      checkpoint.elapsedMs = performance.now() - checkpointStartedAtMs;
      if (checkpoint.status === 'running') checkpoint.status = 'failed';
    }
    const image = report.images.at(-1);
    console.log(`Saved ${image.file}: ${image.bytes} bytes, ${image.elapsedMs}ms`);
  }
  const expectedCount=captured.size+cameras.length;
  assert.equal(report.images.length,expectedCount);
  assert.equal(new Set(report.images.map(x => x.sha256)).size,expectedCount);
  if (inspectionStream) {
    report.nativeInspection = await inspectionStream.finish();
    for (const image of report.images) assert.equal(sha(await readFile(path.join(output, image.file))), image.sha256);
  }
  assertDiagnosticActive();
  assert.deepEqual(report.errors, []); assert.equal(report.externalRequests, 0);
} catch (e) {
  const error = nativeController.signal.aborted ? nativeController.signal.reason : e;
  recordFailure(error); console.error(error?.stack || String(error));
} finally {
  report.timing.initialization ||= initializationTimer.snapshot();
  try { await writeFile(path.join(output, 'manifest.json'), JSON.stringify(report, null, 2)); }
  catch (error) { recordFailure(error); }
  const cleanupStartedAtMs = performance.now();
  if (inspectStream && !nativeController.signal.aborted) nativeController.abort(new Error('OWNED_NATIVE_INSPECTION_CLOSED'));
  try {
    await nativeOwner?.close(); await inspectionStream?.drain();
    if (inspectionStream && !report.nativeInspection?.passedNativeChecks) report.nativeInspection = inspectionStream.snapshot();
  } catch (error) { recordFailure(error); }
  try { await closeOwnBrowser(); }
  catch (error) { recordFailure(error); }
  finally {
    server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
    clearTimeout(diagnosticWatchdog);
    globalThis.fetch = originalNodeFetch;
  }
  if (diagnosticDeadlineEpochMs !== null && (diagnosticExpired || Date.now() >= diagnosticDeadlineEpochMs
    || performance.now() >= diagnosticMonotonicDeadlineMs)) {
    recordFailure(new Error('DIAGNOSTIC_ORIGINAL_DEADLINE_EXPIRED'));
    if (report.nativeInspection) report.nativeInspection.passedNativeChecks = false;
  }
  report.timing.process.cleanupMs = performance.now() - cleanupStartedAtMs;
  report.timing.process.observedThroughCleanupAtProcessMs = performance.now();
  // This final snapshot includes cleanup and previous manifest writes. Its own
  // serialization/write cannot be included in the manifest it is creating.
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ timingVersion: LOCAL_RENDER_TIMING_VERSION,
    processObservedThroughFinalManifestMs: performance.now(),
    excludes: 'This log write and natural process exit; not a complete game-turn or image-quality inspection budget.' }));
  console.log(`Manifest: ${path.join(output, 'manifest.json')}`);
}
