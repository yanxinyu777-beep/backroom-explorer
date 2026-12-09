import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';

// Both modes use a fresh isolated browser. Live mode verifies the actual
// running web product through read-only library endpoints, not game actions.
const liveServer = process.argv.includes('--live-server');
const server = liveServer ? null : createApp().listen(0, '127.0.0.1');
if (server) await once(server, 'listening');
const base = liveServer ? 'http://localhost:3001' : `http://127.0.0.1:${server.address().port}`;
let browser; const errors = []; const requests = [];
const output = `artifacts/source-validation/primary-source-product${liveServer ? '-live' : ''}-${new Date().toISOString().replace(/[:.]/gu, '-')}`;
await mkdir(output, { recursive: true });
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (!url.startsWith(`${base}/`)) { errors.push('external-request-blocked'); await route.abort(); return; }
    if (url.includes('/api/')) {
      const pathname = new URL(url).pathname; requests.push(pathname);
      if (!pathname.startsWith('/api/library/')) { await route.abort(); throw new Error('Source viewing must not generate a game'); }
    }
    await route.continue();
  });
  await page.goto(base);
  const originalSave = await page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  await page.getByRole('button', { name: '档案馆', exact: true }).click();
  const actualCatalog = await page.request.get(`${base}/api/library/levels`);
  assert.equal(actualCatalog.status(), 200);
  const catalog = await actualCatalog.json();
  assert.ok(catalog.catalogTotal >= 200, 'permanent source archive must retain the original full collection');
  await page.getByText(new RegExp(`${catalog.catalogTotal}份匹配档案`, 'u')).waitFor();
  assert.equal(await page.getByRole('tab', { name: '游戏信源 · Wikidot' }).getAttribute('aria-selected'), 'true');
  const search = page.getByPlaceholder('层级编号、实体，或“泳池”“声音”');
  await search.fill('Level 37');
  await page.getByText(/1份匹配档案/u).waitFor();
  await page.locator('.dossier-card').first().click();
  const intro = page.getByRole('region', { name: '层级介绍' });
  await intro.getByRole('heading', { name: '空间概貌', exact: true }).waitFor();
  assert.equal(await intro.getByRole('link', { name: /原始条目/u }).getAttribute('href'), 'https://backrooms-wiki-cn.wikidot.com/level-37');
  await page.screenshot({ path: `${output}/primary-level-37-desktop.png` });
  await page.getByRole('button', { name: '← 返回目录' }).click();
  await search.fill('Level 61');
  await page.locator('.dossier-card').first().getByRole('heading', { name: /^Level\s*61/u }).waitFor();
  await page.locator('.dossier-card').first().click();
  await intro.getByText(/已找到原始条目/u).waitFor();
  await intro.locator('summary').filter({ hasText: '原文叙述与资料' }).click();
  assert.ok(await intro.getByText(/不等同于已确认的规则/u).count());
  assert.ok(await intro.getByRole('heading', { name: /证言|文学|广告|宣传/u }).count());
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: `${output}/primary-level-61-mobile.png` });
  await page.getByRole('tab', { name: '其他版本 · Fandom' }).click();
  await search.fill('Level 37');
  await page.locator('.dossier-card').first().getByRole('heading', { name: 'Level 37', exact: true }).waitFor();
  assert.ok(await page.getByText(/Fandom 中文 · 独立版本/u).count());
  assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), originalSave);
  assert.deepEqual(errors, []);
  const report = { at: new Date().toISOString(), passed: true, liveServer, originalSaveUntouched: true,
    primaryWithoutGameGeneration: true, sourceCanonsSeparated: true, narrativeDocumentsVisible: true,
    desktop: '1280x960', mobile: '390x844', modelRequests: 0, externalRequests: 0,
    libraryRequests: requests.length, errors };
  await writeFile(`${output}/validation.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  if (server) { server.closeIdleConnections?.(); await new Promise((resolve) => server.close(resolve)); }
}
