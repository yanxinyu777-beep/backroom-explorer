import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { primarySourceArchive } from '../server/primary-source-archive.js';
import { createSourceLevelLibrary } from '../server/source-level-library.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { LEVEL_INTRO_VERSION } from '../src/content-contract.js';
import { readSourceLevelIntro, readSourceIntroDocuments, readSourceIntroReliability } from '../src/level-intro.js';
import { cleanIntroText } from '../src/source-intro-contract.js';

// This exercises real read-only source compilation and the actual React
// panel on loopback, isolated from the player's profile and model services.
async function protectedState() {
  const files = ['.cache/generation-ledger.json', '.cache/generation-ledger.json.pending', '.cache/story-memory.json',
    ...(await readdir('.cache/story-completions').catch(error => { if (error.code !== 'ENOENT') throw error; return []; }))
      .map(file => `.cache/story-completions/${file}`)];
  return Promise.all(files.sort().map(async file => [file, await readFile(file)
    .then(bytes => createHash('sha256').update(bytes).digest('hex'))
    .catch(error => { if (error.code !== 'ENOENT') throw error; return null; })]));
}
const protectedBefore = await protectedState();
const external = [];
let base;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input?.url ?? input);
  if (url.origin !== base) { external.push(url.origin); throw new Error('isolated-intro-external-request-blocked'); }
  return nativeFetch(input, options);
};
const [{ createApp }, levels] = await Promise.all([import('../server/index.js'), primarySourceArchive.list()]);
assert.equal(LEVEL_INTRO_VERSION, 20);
const notFoundSlug = 'level-4294967295';
const bySlug = new Map(levels.map(level => [level.slug, level]));
assert.equal(levels.length, bySlug.size);
assert.ok(levels.length >= 200);
let items = 0, documents = 0, paragraphs = 0, truncated = 0, antecedents = 0, conditions = 0, reliabilityNotes = 0;
const sectionTotals = {};
const empty = [];
const compiledLevels = new Map();
for (const level of levels) {
  const result = buildSourceLevelIntro(level);
  const compiled = { ...level, ...result, gallery: [] };
  compiledLevels.set(level.slug, compiled);
  const entries = level.loreSource.entries;
  paragraphs += entries.length;
  truncated += Number(level.loreSource.truncated === true);
  const verifiedSections = readSourceLevelIntro(compiled);
  assert.equal(verifiedSections.length, 4, level.slug);
  if (!verifiedSections.some((section) => section.items.length)) {
    assert.equal(compiled.levelIntroStatus, 'source-limited', level.slug);
    empty.push(level.slug);
  }
  const check = (item) => {
    const original = entries[item.sourceRef.entryIndex];
    assert.equal(item.evidence, cleanIntroText(original?.text), level.slug);
    assert.deepEqual(item.sourceRef.section, original.section, level.slug);
    assert.ok(item.evidence.includes(item.text), level.slug);
    assert.equal(item.sourceRef.url, result.levelIntroSource.url, level.slug);
  };
  assert.equal(result.levelIntroSections.flatMap(section => section.items).length,
    verifiedSections.flatMap(section => section.items).length, level.slug);
  for (const section of verifiedSections) {
    sectionTotals[section.id] = (sectionTotals[section.id] ?? 0) + section.items.length;
    for (const item of section.items) {
      check(item);
      if (item.antecedent) { check(item.antecedent); antecedents++; }
      if (item.sourceRef.conditionEntryIndex !== undefined) {
        assert.equal(item.sourceRef.conditionText, cleanIntroText(entries[item.sourceRef.conditionEntryIndex]?.text), level.slug);
        conditions++;
      }
      items++;
    }
  }
  const verifiedDocuments = readSourceIntroDocuments(compiled);
  assert.equal(verifiedDocuments.length, result.levelIntroDocuments.length, level.slug);
  for (const item of verifiedDocuments) { check(item); documents++; }
  const reliability = readSourceIntroReliability(compiled);
  if (result.levelIntroSource.reliability) { assert.ok(reliability, level.slug); check(reliability); reliabilityNotes++; }
}
const groupsIn = slug => Object.fromEntries(compiledLevels.get(slug).levelIntroSections.map(({ id, items }) => [id, items]));
const includes = (groups, id, pattern) => groups[id].some(({ text }) => pattern.test(text));
const coast = groupsIn('level-c-868'), cleanRoom = groupsIn('level-c-770');
assert.ok(includes(coast, 'anomaly', /巨鲸/u));
assert.ok(includes(coast, 'risk', /路的尽头.*吞没/u));
assert.ok(!includes(coast, 'risk', /巨鲸/u));
assert.ok(includes(cleanRoom, 'risk', /视距.*受限/u));
assert.ok(includes(cleanRoom, 'risk', /食物资源的?匮乏/u));
const level = bySlug.get('level-c-1712');
const alternateOpening = compiledLevels.get('level-c-868');
// Deliberate old save; the prose is a UI fixture, NOT a literary sample.
const save = { runId: 'ui-source-test', turnCount: 0, levelTurn: 0, player: {}, inventory: [],
  currentLevel: { ...level, levelIntroContractVersion: 19, gallery: [],
    introIsolationProbe: { preservedGameplayOnly: true } },
  currentScene: { textContractVersion: 3, narrative: '界面测试存档，不作为小说质量验收。'.repeat(40),
    levelIntroVersion: 10, levelIntro: ['故意植入的错误介绍。'], suggestedActions: ['观察房间'], sceneImages: [] }, logs: [] };
const detailLoads = [];
const originalIntroGate = Promise.withResolvers();
let listAttempts = 0, starts = 0, generationAttempts = 0;
const forbidGeneration = async () => { generationAttempts++; assert.fail('isolated archive test attempted new gameplay'); };
const library = createSourceLevelLibrary({
  loadLevels: async () => { listAttempts++; assert.fail('archive detail must not read the full index'); },
  loadLevel: async (slug) => {
    detailLoads.push(slug);
    if (slug === level.slug) await originalIntroGate.promise;
    return primarySourceArchive.get(slug);
  },
});
const server = createApp({ services: {
  getLevelData: async () => assert.fail('intro must use the local library, not the gameplay level loader'),
  buildSceneImages: forbidGeneration, continueStoryStreaming: forbidGeneration, enterPendingTransitionStreaming: forbidGeneration,
  getPrimarySourceLevel: library.get, listPrimarySourceLevels: library.list,
  startRunStreaming: async (emit, options) => { starts++; await options.onLevelSelected(alternateOpening);
    emit('meta', { ...save, runId: 'new-ui-run', turnId: 'source-intro-fixture-turn', currentLevel: alternateOpening,
      currentScene: { narrative: '', sceneImages: [] } });
    throw Object.assign(new Error('fixture quality failure'), { code: 'SCENE_TEXT_HARD_FAILURE' }); },
}, logger: { warn() {}, error() {}, log() {} } }).listen(0, '127.0.0.1');
await once(server, 'listening');
base = `http://127.0.0.1:${server.address().port}`;
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const output = `artifacts/source-validation/${stamp}-source-intro-ui`;
const testDist = process.env.BACKROOM_TEST_WEB_DIST ? path.resolve(process.env.BACKROOM_TEST_WEB_DIST) : null;
const errors = [];
const routePage = async (page) => {
  page.setDefaultTimeout(45000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort(); }
    if (url.pathname.startsWith('/api/images/')) { generationAttempts++; return route.abort(); }
    if (testDist && (url.pathname === '/' || /^\/assets\/[a-z0-9._-]+$/iu.test(url.pathname))) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(name)];
      if (type) return route.fulfill({ body: await readFile(path.join(testDist, name)), contentType: `${type}; charset=utf-8` });
    }
    return route.continue();
  });
};
let browser;
try {
  await mkdir(output, { recursive: true });
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  const saveBytes = JSON.stringify(save);
  const stored = page => page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  await page.addInitScript((value) => {
    if (!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1', value);
  }, saveBytes);
  await routePage(page);
  const pendingIntro = page.waitForRequest(`${base}/api/library/levels/${level.slug}`, { timeout: 10000 });
  await page.goto(base);
  await page.getByRole('button', { name: '继续游戏', exact: true }).click();
  await pendingIntro;
  const panel = page.getByRole('region', { name: '层级介绍' });
  await panel.getByText(/正在后台更新本层级档案/u).waitFor({ timeout: 10000 });
  assert.equal(await stored(page), saveBytes);
  await page.getByRole('button', { name: '重新开始', exact: true }).click({ timeout: 10000 });
  await page.getByText(/新开局未提交，仍在原存档：正文仍未达到展示要求/u).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.level-title').textContent(), level.title);
  assert.equal(await stored(page), saveBytes, 'failed staged opening keeps old save byte-for-byte');
  originalIntroGate.resolve();
  await panel.getByRole('heading', { name: '空间概貌', exact: true }).waitFor({ timeout: 10000 });
  assert.ok(await panel.locator('li').count() >= 3);
  assert.equal(await panel.getByText('故意植入的错误介绍。').count(), 0);
  assert.equal(await panel.getByRole('link', { name: /原始条目/u }).getAttribute('href'), level.loreSource.url);
  await panel.screenshot({ path: `${output}/source-intro-desktop.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((node) => node.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(node).position !== 'fixed').map((node) => ({ name: `${node.tagName}.${node.className}`, right: node.getBoundingClientRect().right, parentWidth: node.parentElement.getBoundingClientRect().width, width: getComputedStyle(node).width })).slice(0, 12));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), JSON.stringify(overflow));
  await panel.screenshot({ path: `${output}/source-intro-mobile.png` });
  assert.equal(await stored(page), saveBytes, 'reading a newer introduction cannot change the stored gameplay source or progress');
  assert.deepEqual(errors, []); assert.equal(starts, 1);
  assert.deepEqual(detailLoads, ['level-c-1712']);
  await page.close();

  // Exercise the actual React toggle and the source-limited upgrade in fresh
  // browser contexts, not in a real player's localStorage/profile.
  const makePage = async (slug, { obsolete = false, width = 1280 } = {}) => {
    const fixture = { ...save, runId: `ui-intro-${slug}`, currentLevel: { ...compiledLevels.get(slug),
      ...(obsolete ? { levelIntroContractVersion: 19, levelIntroSections: [], levelIntroSource: null } : {}) },
      currentScene: { ...save.currentScene } };
    const bytes = JSON.stringify(fixture);
    const tested = await browser.newPage({ viewport: { width, height: width < 500 ? 844 : 960 } });
    await tested.addInitScript((value) => {
      if (!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1', value);
    }, bytes);
    await routePage(tested);
    await tested.goto(base);
    await tested.getByRole('button', { name: '继续游戏', exact: true }).click();
    return { tested, bytes };
  };
  const { tested: detailPage, bytes: detailBytes } = await makePage('level-c-1235');
  const detailPanel = detailPage.getByRole('region', { name: '层级介绍' });
  await detailPanel.getByRole('heading', { name: '空间概貌', exact: true }).waitFor();
  const beforeCount = await detailPanel.locator('li').count();
  const toggle = detailPanel.getByRole('button', { name: /展开更多来源条目/u });
  await toggle.click();
  assert.equal(await detailPanel.getByRole('button', { name: '收起详细摘录' }).getAttribute('aria-expanded'), 'true');
  assert.ok(await detailPanel.locator('li').count() > beforeCount);
  assert.ok(await detailPanel.getByText(/当一位流浪者鬼使神差地转动/u).count() > 0, 'phase detail keeps its actual source trigger');
  await detailPanel.screenshot({ path: `${output}/source-intro-detail-desktop.png` });
  await detailPanel.getByRole('button', { name: '收起详细摘录' }).click();
  assert.equal(await detailPanel.locator('li').count(), beforeCount);
  assert.equal(await stored(detailPage), detailBytes);
  await detailPage.close();

  const limitedRaw = bySlug.get('level-61');
  const { tested: limitedPage, bytes: limitedBytes } = await makePage(limitedRaw.slug, { obsolete: true, width: 390 });
  const limitedFetches = () => detailLoads.filter(slug => slug === limitedRaw.slug).length;
  const limitedPanel = limitedPage.getByRole('region', { name: '层级介绍' });
  await limitedPanel.getByText(/已找到原始条目，但目前尚未整理出独立介绍/u).waitFor();
  assert.equal(await limitedPanel.getByRole('link', { name: /原始条目/u }).getAttribute('href'), limitedRaw.loreSource.url);
  assert.equal(await limitedPanel.locator('li').count(), 0);
  assert.equal(await limitedPanel.getByText(/加载失败|无法加载/u).count(), 0);
  assert.equal(await stored(limitedPage), limitedBytes);
  await limitedPanel.screenshot({ path: `${output}/source-intro-limited-mobile.png` });
  assert.equal(limitedFetches(), 1, 'valid source-limited data must not fetch in a React loop');
  await limitedPage.reload();
  await limitedPanel.getByText(/已找到原始条目/u).waitFor();
  assert.equal(limitedFetches(), 2, 'the read-only panel is loaded once per page without rewriting the save');
  assert.equal(await stored(limitedPage), limitedBytes);
  assert.deepEqual(errors, []);
  await limitedPage.close();
  for (const slug of ['level-c-868', 'level-c-770']) {
    const { tested, bytes } = await makePage(slug, { obsolete: true, width: 390 });
    const intro = tested.getByRole('region', { name: '层级介绍' });
    const group = heading => intro.locator('.level-summary-group').filter({ has: tested.getByRole('heading', { name: heading, exact: true }) });
    await intro.getByRole('heading', { name: '风险与生存', exact: true }).waitFor();
    assert.equal(await intro.locator('h3').count(), 4);
    if (slug === 'level-c-868') {
      await group('规则与特性').getByText(/巨鲸/u).first().waitFor();
      await group('风险与生存').getByText(/吞没/u).waitFor();
      assert.equal(await group('风险与生存').getByText(/巨鲸/u).count(), 0);
    } else {
      await group('风险与生存').getByText(/视距.*受限/u).waitFor();
      await group('风险与生存').getByText(/食物资源的?匮乏/u).waitFor();
    }
    assert.equal(await intro.getByRole('link', { name: /原始条目/u }).getAttribute('href'), bySlug.get(slug).loreSource.url);
    assert.equal(await stored(tested), bytes);
    assert.equal(detailLoads.filter(value => value === slug).length, 1);
    assert.ok(await tested.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await intro.screenshot({ path: `${output}/${slug}-mobile.png` });
    await tested.close();
  }
  assert.ok(!bySlug.has(notFoundSlug));
  const missing = await fetch(`${base}/api/library/levels/${notFoundSlug}`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'primary_source_not_cached');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(generationAttempts, 0);
  assert.equal(listAttempts, 0);
  assert.deepEqual(await protectedState(), protectedBefore);
  const report = { at: new Date().toISOString(), levels: levels.length, paragraphs, truncated, sourceItems: items,
    documents, antecedents, conditions, reliabilityNotes, sectionTotals, missingIntroductions: empty,
    sectionCounts: Object.fromEntries(['level-c-868', 'level-c-770'].map(slug => [slug,
      Object.fromEntries(Object.entries(groupsIn(slug)).map(([id, rows]) => [id, rows.length]))])),
    evidenceMismatches: 0, oldSaveBytesUnchanged: true, restartFailureRollback: true, delayedIntroSurvivesFailedRestart: true,
    desktop: '1280x960', mobile: '390x844', detailLoads, archiveListAttemptsDuringPageTests: listAttempts,
    missingArchiveReturns404: true, cacheHashesUnchanged: true, externalRequests: external.length,
    pageErrors: errors, modelCalls: 0, note: 'Restart failure is injected; source text is real. This is not a novel or generated-image acceptance test.' };
  report.expandCollapseVerified = true; report.phaseConditionKept = true;
  report.sourceLimitedUpgradeVerified = true; report.sourceLimitedFetchesAcrossReload = limitedFetches();
  await writeFile(`${output}/source-intro-ui.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, ...report }));
} finally {
  originalIntroGate.resolve();
  globalThis.fetch = nativeFetch;
  await browser?.close(); server.closeIdleConnections?.(); await new Promise(resolve => server.close(resolve));
}
