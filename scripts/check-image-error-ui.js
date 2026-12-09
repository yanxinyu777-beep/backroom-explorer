// Isolated UI fixture. No real profile, text/image generation or remote HTTP.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';

const archive = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
const raw = archive.entries.find(({ level }) => level.slug === 'level-c-1712').level;
const level = { ...raw, ...buildSourceLevelIntro(raw), gallery: [] };
const save = { runId: 'isolated-ocr-error-ui', turnCount: 0, levelTurn: 0, player: {}, inventory: [], logs: [],
  currentLevel: level, currentScene: { textContractVersion: 3,
    narrative: '隔离界面回归的测试存档，不是模型创作，不代表文学验收。'.repeat(40), suggestedActions: ['观察房间'], sceneImages: [] } };
const cause = '本地文字与水印检测未完成，已保留原图和原进度；不会把未检查图片当作合格图，也不会重复生图代替检测。';
let starts = 0; let imageRequests = 0;
const server = createApp({ services: { getLevelData: async () => level,
  startRunStreaming: async (emit) => { starts++; emit('meta', { ...save, runId: 'failed-new-run' });
    emit('error', { error: 'image_text_detector_unavailable', retryable: false, detail: cause }); },
} }).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const output = 'artifacts/image-validation/2026-10-10-ocr-error-ui';
await mkdir(output, { recursive: true });
let browser;
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error;
    browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem('backrooms-save-v1', JSON.stringify(value)), save);
  await page.route('**/*', async (route) => {
    assert.ok(route.request().url().startsWith(`${base}/`), 'Remote requests are forbidden in this UI fixture');
    if (route.request().url().includes('/api/images/')) { imageRequests++;
      return route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: 'image_text_detector_unavailable', retryable: false, detail: cause }) }); }
    await route.continue();
  });
  await page.goto(base);
  await page.getByRole('button', { name: '继续游戏', exact: true }).click();
  await page.getByText(cause, { exact: true }).waitFor();
  assert.equal(await page.locator('.save-compatibility-notice[role="status"]').count(), 1);
  assert.equal(await page.locator('[role="alert"]').filter({ hasText: '已接续原存档' }).count(), 0);
  await page.getByRole('button', { name: '重新开始', exact: true }).click();
  await page.getByText(`重新开始失败，原进度已保留：${cause}`, { exact: true }).waitFor();
  // Supporting image request and rollback must have the same error in state.
  // The retry control stays available, but the full explanation appears once.
  await page.locator('.image-operation button').waitFor();
  assert.equal(await page.locator('[role="alert"]').filter({ hasText: cause }).count(), 1);
  assert.equal(await page.locator('.image-operation span').filter({ hasText: cause }).count(), 0);
  const after = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
  assert.equal(after.runId, save.runId); assert.equal(after.currentScene.narrative, save.currentScene.narrative);
  assert.equal(starts, 1); assert.ok(imageRequests >= 2);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: `${output}/error-single-mobile.png`, fullPage: true });
  assert.deepEqual(errors, []);
  const report = { clientDate: '2026-10-10', passed: true, duplicateCauseVisibleOnce: true,
    legacySaveNoticeIsNonBlockingStatus: true,
    originalFixtureProgressRetained: true, modelCalls: 0, externalCalls: 0, starts, imageRequests, pageErrors: errors,
    note: 'Injected OCR failure in a new browser context, not a generated-picture acceptance.' };
  await writeFile(`${output}/verification.json`, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} finally { await browser?.close(); server.closeIdleConnections?.(); await new Promise((resolve) => server.close(resolve)); }
