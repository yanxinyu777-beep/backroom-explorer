import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { dossierLibrary } from '../server/dossier-library.js';

const catalog = JSON.parse(await readFile('.cache/source-dossiers-v1/index.json', 'utf8'));
const readStart = Date.now(); let editorialFacts = 0;
for (const entry of catalog.entries) {
  const dossier = await dossierLibrary.get(entry.id);
  assert.ok(dossier, `unreadable_dossier:${entry.pageTitle}`);
  assert.equal(dossier.validatedForGame, false);
  assert.equal(dossier.imagesVerified, false);
  editorialFacts += dossier.editorialCard.facts.length;
}
const fullRead = { records: catalog.entries.length, failures: 0, editorialFacts, elapsedMs: Date.now() - readStart };

const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser; const pageErrors = []; const apiCalls = []; const externalRequests = [];
const output = 'artifacts/source-validation/dossier-product';
await mkdir(output, { recursive: true });
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (!url.startsWith(`${base}/`)) { externalRequests.push(url); await route.abort(); return; }
    if (url.includes('/api/')) apiCalls.push(new URL(url).pathname);
    await route.continue();
  });
  await page.goto(base);
  const beforeSave = await page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  await page.getByRole('button', { name: '档案馆', exact: true }).click();
  await page.getByRole('tab', { name: '其他版本 · Fandom', exact: true }).click();
  await page.getByText(/2073份匹配档案/u).waitFor();
  await page.screenshot({ path: `${output}/desktop-catalog.png` });
  const search = page.getByPlaceholder('层级编号、实体，或“泳池”“声音”');
  await search.fill('Level 37');
  await page.locator('.dossier-card').first().getByRole('heading', { name: 'Level 37', exact: true }).waitFor();
  await page.locator('.dossier-card').first().click();
  await page.locator('.dossier-article').getByRole('heading', { name: 'Level 37', exact: true }).waitFor();
  await page.getByText(/声音急速衰减，不与平常一样产生回声/u).waitFor();
  await page.screenshot({ path: `${output}/desktop-level-37.png` });
  await page.getByRole('button', { name: 'Hydrolitis Plague →', exact: true }).click();
  await page.locator('.dossier-alias').getByRole('button', { name: 'Entity 11 →', exact: true }).waitFor();
  await page.locator('.dossier-alias').getByRole('button', { name: 'Entity 11 →', exact: true }).click();
  await page.locator('.dossier-article').getByRole('heading', { name: 'Entity 11', exact: true }).waitFor();
  await page.getByRole('button', { name: '← 返回目录', exact: true }).click();
  await search.fill('Level 37'); await search.fill('Level 88');
  await page.locator('.dossier-card').first().getByRole('heading', { name: 'Level 88', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').evaluate((dialog) => dialog.open), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '档案馆', exact: true }).click();
  await search.fill('Level 88');
  await page.locator('.dossier-card').first().getByRole('heading', { name: 'Level 88', exact: true }).waitFor();
  await page.screenshot({ path: `${output}/mobile-catalog.png` });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('.dossier-card').first().click();
  await page.locator('.dossier-article').getByRole('heading', { name: 'Level 88', exact: true }).waitFor();
  await page.getByText(/亚特兰蒂斯水瓶座餐馆/u).first().waitFor();
  await page.screenshot({ path: `${output}/mobile-level-88.png` });
  assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), beforeSave);
  assert.ok(apiCalls.every((url) => url.startsWith('/api/library/')));
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(pageErrors, []);
  const report = { at: new Date().toISOString(), desktop: '1440x1000', mobile: '390x844',
    catalogTotal: catalog.entries.length, fullRead, tested: ['search exact title', 'sound rule', 'entity alias and target', 'latest search wins', 'Escape', 'mobile overflow', 'unchanged save'],
    apiRequests: apiCalls.length, generationRequests: 0, externalRequests: 0, pageErrors, screenshots: output };
  await writeFile(`${output}/validation.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  server.closeIdleConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
