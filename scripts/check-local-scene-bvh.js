// Actual full-native GPU geometry A/B, not a mocked intersection or photo pass.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const code = new Map(await Promise.all(['renderer.js', 'scene.js', 'glaze-profile.js', 'rounded-box.js'].map(async name =>
  [name, await readFile(`experiments/local-scene-sample/${name}`)])));
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://local').pathname.slice(1);
  if (!name) { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Offline GPU geometry A/B</title>'); return; }
  if (!code.has(name)) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', 'text/javascript'); response.end(code.get(name));
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const output = `artifacts/local-scene-bvh/${new Date().toISOString().replace(/[:.]/gu, '-')}.json`;
const report = { scope: 'actual-native-1024-gpu-intersection-ab-not-photorealism-acceptance',
  providerRequests: 0, externalRequests: 0, playerStateWrites: 0, images: [], passed: false };
let browser;
try {
  const options = { headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-gl=angle', '--use-angle=gl'] };
  try { browser = await chromium.launch(options); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ ...options, channel: 'msedge' }); }
  const page = await browser.newPage();
  await page.route('**/*', async route => { if (!route.request().url().startsWith(`${base}/`)) { report.externalRequests++; await route.abort(); } else await route.continue(); });
  await page.goto(base);
  report.images = await page.evaluate(async () => {
    const { createRenderer } = await import('./renderer.js'); const { buildScene } = await import('./scene.js');
    const world = buildScene(); const make = async accelerator => {
      const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 1024;
      return createRenderer(canvas, world, { accelerator });
    };
    const linear = await make('linear'), bvh = await make('bvh'); const rows = [];
    for (const camera of world.recipe.cameras) {
      linear.setCamera(camera); const first = linear.readGeometry();
      bvh.setCamera(camera); const second = bvh.readGeometry();
      let changed = 0, maxNormalDifference = 0, maxDistanceDifference = 0, nonFinite = 0;
      for (let pixel = 0; pixel < 1024 * 1024; pixel++) {
        const start = pixel * 4;
        const normalDifference = Math.max(...[0, 1, 2].map(axis => Math.abs(first[start + axis] - second[start + axis])));
        const distanceDifference = Math.abs(first[start + 3] - second[start + 3]);
        if (![...first.slice(start, start + 4), ...second.slice(start, start + 4)].every(Number.isFinite)) nonFinite++;
        if (normalDifference > 1e-5 || distanceDifference > 1e-5) changed++;
        maxNormalDifference = Math.max(maxNormalDifference, normalDifference); maxDistanceDifference = Math.max(maxDistanceDifference, distanceDifference);
      }
      rows.push({ camera: camera.id, nativePixels: 1024 * 1024, changed, nonFinite,
        maxNormalDifference, maxDistanceDifference, device: bvh.device.renderer, accelerator: bvh.transport.bvh });
    }
    return rows;
  });
  assert.equal(report.images.length, 3); assert.equal(report.externalRequests, 0);
  for (const row of report.images) { assert.equal(row.changed, 0); assert.equal(row.nonFinite, 0); }
  report.passed = true;
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  await browser?.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
  await mkdir('artifacts/local-scene-bvh', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }));
}
