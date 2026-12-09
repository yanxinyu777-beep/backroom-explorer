// Isolated homepage and browser-save regression. No real player profile,
// generation provider, image service, or network archive is used.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { createPendingGeneration, pinPendingOpeningLevel, storePendingGeneration } from '../src/pending-generation.js';

const level = { slug: 'level-c-770', title: 'Level C-770 - “净室”' };
const scene = { narrative: '这里只用于离线测试主页、存档和状态，不用作游戏正文。'.repeat(30),
  suggestedActions: ['原地观察'], sceneImages: [] };
const saved = { runId: 'isolated-homepage-save', turnCount: 7, levelTurn: 3, elapsedMinutes: 26,
  currentLevel: level, currentScene: scene, player: { hp: 95, energy: 71 }, inventory: [], history: [], logs: [] };
const saveBytes = JSON.stringify(saved);
const fixtureStorage = new Map([['backrooms-save-v1', saveBytes]]);
const storage = { getItem: key => fixtureStorage.get(key), setItem: (key, value) => fixtureStorage.set(key, value) };
const staleStart = pinPendingOpeningLevel(createPendingGeneration('start', saved, 'isolated-completed-opening'), level);
assert.ok(storePendingGeneration({ ...staleStart, candidate: saved }, storage));
assert.ok(storePendingGeneration(createPendingGeneration('action', saved, 'isolated-pending-action', { action: '原地观察' }), storage));

const starts = [];
const errors = [];
const app = createApp({ logger: { error() {}, warn() {} }, services: {
  getPrimarySourceLevel: async () => ({ ...level, ...buildSourceLevelIntro(level) }),
  startRunStreaming: async (_emit, options) => {
    starts.push(options.levelSlug || '');
    throw Object.assign(new Error('isolated homepage startup fixture'), { code: 'SCENE_TEXT_HARD_FAILURE' });
  },
} });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-homepage-ui`;
let browser;
const exactButton = (page, name) => page.getByRole('button', { name, exact: true });
const assertHome = async (page, { existing = true } = {}) => {
  await page.getByRole('heading', { level: 1, name: '后室探索', exact: true }).waitFor();
  await exactButton(page, '开始新游戏').waitFor();
  if (existing) await exactButton(page, '继续游戏').waitFor();
  else assert.equal(await exactButton(page, '继续游戏').count(), 0);
  assert.equal(await page.locator('h1.level-title').count(), 0);
  assert.equal(await page.getByRole('region', { name: '新开局进度' }).count(), 0);
  assert.equal(await page.locator('.story-reading').count(), 0);
};
const monitor = async page => {
  const calls = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (url.origin !== origin) {
      errors.push(`Unexpected external request to ${url.origin}`);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) calls.push({ path: url.pathname, search: url.search, method: request.method(),
      existing: request.headers()['x-require-existing-generation'] || null });
    return route.continue();
  });
  return calls;
};
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const clean = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const cleanCalls = await monitor(clean);
  await clean.goto(origin); await assertHome(clean, { existing: false });
  assert.deepEqual(cleanCalls, []);
  await clean.close();

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const calls = await monitor(page);
  await page.addInitScript(entries => {
    if (!localStorage.getItem('backrooms-save-v1')) for (const [key, value] of entries) localStorage.setItem(key, value);
    window.__testStoreWrites = [];
    for (const method of ['setItem', 'removeItem', 'clear']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (...args) { window.__testStoreWrites.push([method, args[0]]); return original.apply(this, args); };
    }
  }, [...fixtureStorage]);
  const stored = () => page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  const writes = () => page.evaluate(() => window.__testStoreWrites);
  await page.goto(origin); await assertHome(page);
  assert.deepEqual(calls, []); assert.deepEqual(await writes(), []); assert.equal(await stored(), saveBytes);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: `${output}/homepage-with-save.png` });

  const introResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/library/levels/${level.slug}`);
  await exactButton(page, '继续游戏').click();
  await page.getByRole('heading', { level: 1, name: level.title, exact: true }).waitFor();
  assert.equal((await introResponse).status(), 200);
  assert.ok(calls.every(({ path }) => path === `/api/library/levels/${level.slug}` || path === '/api/story/reading' || path === '/api/generation/status'));
  assert.equal(await stored(), saveBytes);
  await exactButton(page, '返回主页').click(); await assertHome(page);
  assert.equal(await stored(), saveBytes);

  const atReload = calls.length;
  await page.reload(); await assertHome(page);
  assert.equal(calls.length, atReload); assert.deepEqual(await writes(), []); assert.equal(await stored(), saveBytes);

  await exactButton(page, '开始新游戏').click();
  await page.getByRole('region', { name: '新开局进度' }).getByRole('alert').waitFor();
  assert.deepEqual(starts, ['']);
  assert.deepEqual(calls.slice(atReload), [{ path: '/api/session/start/stream', search: '', method: 'GET', existing: null }]);
  assert.equal(await stored(), saveBytes); assert.deepEqual(errors, []);
  const report = { passed: true, blankAndSavedVisitsOpenHomepage: true, reloadOpensHomepage: true,
    landingMakesNoGameRequestsOrStorageWrites: true, continueOnlyLoadsExistingSave: true,
    returnHomeLeavesProgressUntouched: true, newGameUsesRandomEntryWithoutReplacingSaveOnFailure: true,
    realProvidersCalled: 0, realPlayerSaveReadOrWritten: false };
  await writeFile(`${output}/verification.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, ...report }));
} finally { await browser?.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
