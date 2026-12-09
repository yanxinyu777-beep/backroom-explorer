// Read-only stage acceptance against the actual local web service. This does
// not start a story, generate/review pictures, or load a real browser profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { readSourceLevelIntro } from '../src/level-intro.js';
import { LEVEL_INTRO_VERSION } from '../src/content-contract.js';

const base = 'http://localhost:3001';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const files = ['.cache/generation-ledger.json', '.cache/story-memory.json'];
const protectedBefore = await Promise.all(files.map(async name => ({ name, sha256: hash(await readFile(name)) })));
const output = `artifacts/source-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-archive-stage`;
await mkdir(output, { recursive: true });
const report = { scope: 'primary-source-library-read-only-stage', base,
  startedAt: new Date().toISOString(), introVersion: LEVEL_INTRO_VERSION,
  literaryAcceptance: false, imageAcceptance: false, completeGameAcceptance: false,
  pageErrors: [], forbiddenRequests: [], requests: [], levels: [], screenshots: [], passed: false };
const storage = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b))));
let browser;
try {
  const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(10000) });
  assert.equal(health.status, 200); report.healthStatus = health.status;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (!/Executable doesn't exist/u.test(error.message)) throw error;
    browser = await chromium.launch({ headless: true, channel: 'msedge' });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await context.addInitScript(() => {
    if (!localStorage.getItem('archive-stage-seeded')) {
      // Invalid sentinels intentionally detect mounting the game loader or
      // clearing its state. They are never placed in the user's own profile.
      localStorage.setItem('backrooms-save-v1', 'archive-stage-sentinel-save');
      localStorage.setItem('backrooms-pending-generation-v1', 'archive-stage-sentinel-pending');
      localStorage.setItem('archive-stage-seeded', 'true');
    }
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    const allowed = url.origin === base && (url.pathname === '/' || url.pathname === '/favicon.ico'
      || url.pathname.startsWith('/assets/') || /^\/api\/library\/levels(?:\/level-[a-z\d.-]+)?$/iu.test(url.pathname));
    if (!allowed || route.request().method() !== 'GET') {
      report.forbiddenRequests.push({ method: route.request().method(), url: url.href });
      return route.abort('blockedbyclient');
    }
    report.requests.push(url.pathname + url.search);
    await route.continue();
  });
  await page.goto(`${base}/?view=archive`);
  const dialog = page.getByRole('dialog', { name: '后室档案馆' });
  await dialog.waitFor({ state: 'visible' });
  const beforeStorage = await storage(page);
  assert.equal(beforeStorage['backrooms-save-v1'], 'archive-stage-sentinel-save');
  const search = dialog.getByRole('textbox', { name: '搜索层级、实体或关键词' });
  const checks = [
    ['level-10', ['无限延伸的麦田', '木材和钉子', '被认为是可以安全饮用的', '报告称其带有泥土的味道']],
    ['level-11', ['温暖又干燥', '永远停滞在白天', '第 11 效应', '杏仁水', '大型核电站', '对这些发电厂的研究']],
    ['level-c-770', ['洗手台', '沐浴露', '十七摄氏度', '在沐浴前', '没有标签信息', '被证实没有任何的危害性']],
  ];
  for (const [slug, expected] of checks) {
    await search.fill(slug);
    const card = dialog.locator('.dossier-card');
    await card.first().waitFor({ state: 'visible' });
    assert.equal(await card.count(), 1, slug);
    const loaded = page.waitForResponse(response => response.url() === `${base}/api/library/levels/${slug}` && response.status() === 200);
    await card.click();
    await loaded;
    const panel = dialog.getByRole('region', { name: '层级介绍' });
    await panel.getByRole('heading', { name: '空间概貌', exact: true }).waitFor();
    const expand = panel.getByRole('button', { name: /展开更多来源条目/u });
    if (await expand.count()) await expand.click();
    const text = await panel.innerText();
    for (const phrase of expected) assert.ok(text.includes(phrase), `${slug}: missing ${phrase}`);
    assert.equal(await panel.getByRole('link', { name: /原始条目/u }).getAttribute('href'),
      `https://backrooms-wiki-cn.wikidot.com/${slug}`);
    for (const heading of ['空间概貌', '环境与感官', '规则与特性', '风险与生存'])
      assert.equal(await panel.getByRole('heading', { name: heading, exact: true }).count(), 1);
    const response = await page.request.get(`${base}/api/library/levels/${slug}`);
    assert.equal(response.status(), 200);
    const { level, readOnly, generationRequests } = await response.json();
    assert.equal(readOnly, true); assert.equal(generationRequests, 0);
    assert.equal(level.levelIntroContractVersion, LEVEL_INTRO_VERSION);
    const items = readSourceLevelIntro(level).flatMap(group => group.items);
    for (const item of items) {
      assert.ok(item.evidence.includes(item.text));
      assert.equal(item.evidence, level.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim());
      assert.equal(item.sourceRef.url, level.loreSource.url);
      assert.ok(text.includes(item.text), `${slug}: actual source item not rendered`);
    }
    assert.deepEqual(await storage(page), beforeStorage);
    const screenshot = `${slug}-desktop.png`;
    await dialog.locator('.dossier-body').evaluate(node => node.scrollTo(0, 0));
    await page.screenshot({ path: `${output}/${screenshot}`, fullPage: true });
    report.screenshots.push(screenshot);
    report.levels.push({ slug, items: items.length, archiveHash: level.levelIntroSource.archiveHash,
      sourceUrl: level.loreSource.url, sourceEvidenceMatched: true });
    await dialog.getByRole('button', { name: '← 返回目录', exact: true }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill('level-11');
  await dialog.locator('.dossier-card').first().waitFor({ state: 'visible' });
  const mobileLoaded = page.waitForResponse(response => response.url() === `${base}/api/library/levels/level-11` && response.status() === 200);
  await dialog.locator('.dossier-card').click();
  await mobileLoaded;
  await dialog.getByRole('region', { name: '层级介绍' }).getByRole('heading', { name: '空间概貌', exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.screenshot({ path: `${output}/level-11-mobile.png`, fullPage: true });
  report.screenshots.push('level-11-mobile.png');
  await page.reload();
  await dialog.waitFor({ state: 'visible' });
  assert.deepEqual(await storage(page), beforeStorage);
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.forbiddenRequests, []);
  report.storageUnchanged = true; report.reloadVerified = true; report.mobileNoHorizontalOverflow = true;
  report.passed = true;
} catch (error) {
  report.error = { name: error.name, message: error.message };
  process.exitCode = 1;
} finally {
  await browser?.close();
  report.protectedFilesUnchanged = JSON.stringify(protectedBefore) === JSON.stringify(
    await Promise.all(files.map(async name => ({ name, sha256: hash(await readFile(name)) }))));
  report.passed &&= report.protectedFilesUnchanged;
  if (!report.passed) process.exitCode = 1;
  report.completedAt = new Date().toISOString();
  await writeFile(`${output}/result.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, passed: report.passed, levels: report.levels,
    protectedFilesUnchanged: report.protectedFilesUnchanged, error: report.error,
    forbiddenRequests: report.forbiddenRequests, literaryAcceptance: false, imageAcceptance: false }));
}
