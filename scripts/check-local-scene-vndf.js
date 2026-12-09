// Same native world/camera/BRDF/light/512 samples, two independent sequence
// replicas of each estimator. Compare raw radiance before denoising/tone map.
// The four A/B PNGs are an experiment, NOT the game's three-picture set.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { buildScene } from '../experiments/local-scene-sample/scene.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const cameraId = process.argv.find(arg => arg.startsWith('--only='))?.slice(7) || '03-basin';
const samples = Number(process.argv.find(arg => arg.startsWith('--samples='))?.slice(10) || 512);
assert.ok(Number.isInteger(samples) && samples >= 512 && samples <= 2048);
const world = buildScene(); assert.ok(world.recipe.cameras.some(camera => camera.id === cameraId));
const sourceBytes = new Map([['renderer.js', await readFile('experiments/local-scene-sample/renderer.js')],
  ['glaze-profile.js', await readFile('experiments/local-scene-sample/glaze-profile.js')],
  ['rounded-box.js', await readFile('experiments/local-scene-sample/rounded-box.js')],
  ['world.json', Buffer.from(JSON.stringify(world))]]);
const output = `artifacts/local-scene-vndf/${new Date().toISOString().replace(/[:.]/gu, '-')}`;
await mkdir(output, { recursive: true });
const report = { version: 'same-native-raw-radiance-ndf-vndf-replicas-v1', createdAt: new Date().toISOString(),
  prototypeOnly: true, productionIntegrated: false, source: world.recipe.source,
  worldHash: sha(sourceBytes.get('world.json')), renderCode: Object.fromEntries([...sourceBytes].map(([key, value]) => [key, sha(value)])),
  camera: world.recipe.cameras.find(camera => camera.id === cameraId), samplesPerPixel: samples, sequenceSeeds: [17, 127],
  dimensions: [1024, 1024], externalRequests: 0, generatedModelRequests: 0, paidRequests: 0, saveWrites: 0,
  comparisonSpace: 'raw linear radiance before native denoising/exposure/tone-map',
  limitation: 'Finite Monte Carlo A/B cannot certify exact absence of bias or photorealism. Means are checked against measured sampling uncertainty; no material/light/geometry/camera change, no brightness clipping.',
  images: [], regions: [], errors: [], samplingMeansCompatible: false, independentlyQualityAccepted: false };
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://local').pathname.slice(1);
  if (!name) { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Offline native VNDF A/B</title>'); return; }
  if (!sourceBytes.has(name)) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'text/javascript'); response.end(sourceBytes.get(name));
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  const options = { headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-gl=angle', '--use-angle=gl'] };
  try { browser = await chromium.launch(options); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ ...options, channel: 'msedge' }); }
  const page = await browser.newPage();
  await page.route('**/*', async route => {
    if (!route.request().url().startsWith(`${base}/`)) { report.externalRequests++; await route.abort(); } else await route.continue();
  });
  page.on('console', message => console.log(message.text()));
  await page.goto(base);
  const result = await page.evaluate(async ({ cameraId, samples }) => {
    const { createRenderer } = await import('./renderer.js');
    const world = await fetch('./world.json').then(response => response.json());
    const camera = world.recipe.cameras.find(camera => camera.id === cameraId), frames = [], details = [];
    for (const normalSampling of ['ndf', 'vndf']) {
      const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 1024;
      const renderer = await createRenderer(canvas, world, { normalSampling });
      for (const seed of [17, 127]) {
        renderer.setCamera(camera, { seed }); const started = performance.now();
        for (let index = 0; index < samples; index += 2) {
          await renderer.batch(Math.min(2, samples - index));
          if (index % 64 === 0) console.log(`${normalSampling}/seed${seed}: ${index + 2}/${samples}`);
        }
        const raw = renderer.readRadiance();
        if (!raw.every(value => Number.isFinite(value) && value >= 0)) throw new Error('NONFINITE_OR_NEGATIVE_RAW_RADIANCE');
        frames.push(raw); renderer.present();
        details.push({ normalSampling, seed, elapsedMs: Math.round(performance.now() - started),
          png: renderer.png(), transport: renderer.transport, device: renderer.device });
      }
    }
    // Fixed before running, in top-left photographic pixel coordinates.
    // Replicas cancel actual scene features instead of smoothing them away.
    const regions = [
      ['whole', 0, 0, 1024, 1024], ['wall', 32, 32, 260, 230],
      ['porcelain-basin', 340, 400, 690, 580], ['chrome-tap', 505, 108, 622, 345],
      ['cabinet', 70, 775, 500, 940],
    ];
    const luminance = (frame, offset) => frame[offset] * .2126 + frame[offset + 1] * .7152 + frame[offset + 2] * .0722;
    const rows = regions.map(([name, x0, y0, x1, y1]) => {
      let count = 0, aMeanSum = 0, bMeanSum = 0, aDifferenceSquares = 0, bDifferenceSquares = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const offset = ((1023 - y) * 1024 + x) * 4;
        const a0 = luminance(frames[0], offset), a1 = luminance(frames[1], offset),
          b0 = luminance(frames[2], offset), b1 = luminance(frames[3], offset);
        count++; aMeanSum += (a0 + a1) / 2; bMeanSum += (b0 + b1) / 2;
        aDifferenceSquares += (a0 - a1) ** 2; bDifferenceSquares += (b0 - b1) ** 2;
      }
      const ndfVariance = aDifferenceSquares / (2 * count), vndfVariance = bDifferenceSquares / (2 * count),
        ndfMean = aMeanSum / count, vndfMean = bMeanSum / count,
        independentCombinedStandardError = Math.sqrt(aDifferenceSquares + bDifferenceSquares) / (2 * count),
        meanDifference = vndfMean - ndfMean;
      return { name, bounds: [x0, y0, x1, y1], nativePixels: count, ndfMean, vndfMean, meanDifference,
        independentCombinedStandardError, meanZ: independentCombinedStandardError ? meanDifference / independentCombinedStandardError : null,
        ndfVariance, vndfVariance, varianceRatio: vndfVariance / ndfVariance,
        ndfNoiseRms: Math.sqrt(ndfVariance), vndfNoiseRms: Math.sqrt(vndfVariance) };
    });
    return { details, rows };
  }, { cameraId, samples });
  report.regions = result.rows;
  for (const detail of result.details) {
    const pixels = Buffer.from(detail.png, 'base64'), metadata = await sharp(pixels).metadata();
    assert.equal(metadata.width, 1024); assert.equal(metadata.height, 1024);
    const file = `${cameraId}-${detail.normalSampling}-seed${detail.seed}.png`;
    await writeFile(`${output}/${file}`, pixels);
    const { png, ...identity } = detail;
    report.images.push({ file, ...identity, sha256: sha(pixels), bytes: pixels.length,
      width: metadata.width, height: metadata.height, nativeCameraRender: true });
  }
  report.samplingMeansCompatible = report.regions.every(row => Math.abs(row.meanDifference)
    <= Math.max(6 * row.independentCombinedStandardError, row.ndfMean * .001));
  assert.equal(report.externalRequests, 0); assert.equal(report.samplingMeansCompatible, true,
    'Raw radiance means disagree beyond measured sampling uncertainty; retain both results for diagnosis');
} catch (error) { report.errors.push(error.message); process.exitCode = 1; }
finally {
  await browser?.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
  await writeFile(`${output}/manifest.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, images: report.images.map(image => ({ file: image.file, elapsedMs: image.elapsedMs })),
    regions: report.regions, samplingMeansCompatible: report.samplingMeansCompatible, errors: report.errors }));
}
