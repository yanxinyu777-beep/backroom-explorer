// Actual web/HTTP/storage flow with isolated services. Replays the observed
// Level 922 rejection on one new operation, then supplies an explicit known-
// good test candidate. Does not use the player's browser or any providers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { spendGenerationBudget, WEB_BEST_DRAFT_LIMITS } from '../server/generation-budget.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { createPendingGeneration, pinPendingOpeningLevel } from '../src/pending-generation.js';
import { LEVEL_INTRO_VERSION, SCENE_IMAGE_CONTRACT_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, sceneTextFingerprint } from '../src/content-contract.js';
import { ENTRY_OBSERVATION_ACTION } from '../server/domain/entry-scene.js';

const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const bestReading = process.argv.includes('--best-draft');
const retained = await json('artifacts/text-validation/replay-2026-11-27T06-58-29-541Z-level-922-4489475a-931e-4ca5-bbb3-d7d3d5d36b86.json');
const folder = 'data/primary-source-archive-v1/level-922/';
const archived = await json(folder + (await json(folder + 'current.json')).sourceHash + '.json');
const corpus = await readPrimarySourceFixture();
const level = raw => { const normalized = normalizeRuntimeLevel(raw); return { ...normalized, ...buildSourceLevelIntro(normalized), gallery: [] }; };
const [oldLevel, failingLevel, newLevel] = [level(corpus.entries.find(row => row.level.slug === 'level-c-770').level),
  level(archived.level), level(corpus.entries.find(row => row.level.slug === 'level-0').level)];
const content = label => `这是${label}的隔离流程测试文本，不是模型创作或文学性验收。`.repeat(26);
const scene = (body, operationId = '') => ({ narrative: body, situation: '隔离测试场景。', statusText: '隔离场景已完成。',
  actionText: ENTRY_OBSERVATION_ACTION, suggestedActions: ['原地观察'], sceneImages: [],
  generationOperationId: operationId, imageGenerationOperationId: operationId,
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION,
  levelIntroVersion: LEVEL_INTRO_VERSION, effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION, sourceReview: { completed: true,
    progressReviewCompleted: true, narrativeSha256: sha(body), sourceSha256: sha('explicit test substitute') } } });
const images = body => [0, 1, 2].map(slot => ({ id: `fixture-${slot}`, source: 'generated', url: `/fixture-image/${slot}`,
  promptSlot: slot, assetHash: String(slot + 1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
  semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'isolated-test',
  finalTextDigest: 'isolated-test', finalTextFingerprint: sceneTextFingerprint(body) }));
const base = { runId: 'old-game', currentLevel: oldLevel, currentScene: scene(content('原存档')), turnCount: 3, levelTurn: 3,
  elapsedMinutes: 20, player: { hp: 95, energy: 80, sanity: 90, hydration: 80 }, inventory: [], history: [], logs: [],
  pendingTransition: null, visitedLevels: [{ slug: oldLevel.slug, title: oldLevel.title, visits: 1 }], discovered: { entities: [], organizations: [], items: [] } };
base.currentScene.sceneImages = images(base.currentScene);
const closedOpening = pinPendingOpeningLevel(createPendingGeneration('start', base, 'previously-closed-op'),
  { slug: 'level-c-82', title: '旧候选 Level C-82' });
const config = loadConfig({ LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'isolated-never-sent',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra' });
const tracked = ['.cache/generation-ledger.json', '.cache/story-memory.json'];
const digestTracked = () => Promise.all(tracked.map(async file => sha(await readFile(file))));
const prior = await digestTracked();
const calls = [], imageOps = [], errors = [], attemptedExternal = [], unexpected = [];
const release = Promise.withResolvers();
const releaseImages = Promise.withResolvers();
const fixtureLevels = bestReading ? [failingLevel, oldLevel, newLevel] : [failingLevel, newLevel];
const app = createApp({ serveWeb: false, runtimeConfig: config, logger: { log() {}, warn() {}, error() {} },
  ...(bestReading ? { newOperationLimits: WEB_BEST_DRAFT_LIMITS } : {}), services: {
  getLevelData: async slug => { const result = [oldLevel, ...fixtureLevels].find(row => row.slug === slug); assert.ok(result, slug); return result; },
  startRunStreaming: async (emit, opts) => {
    assert.equal(opts.levelSlug, '', 'a new opening lets the server decide the random level');
    const selected = fixtureLevels[calls.length]; assert.ok(selected, 'no automatic third opening');
    const fails = selected === failingLevel;
    calls.push({ id: opts.generationOperationId, slug: selected.slug });
    await opts.onLevelSelected(selected);
    const turnId = `opening-for-${selected.slug}`;
    const complete = { ...base, turnId, runId: `new-game-${selected.slug}`, currentLevel: selected,
      currentScene: scene(content('新一局'), opts.generationOperationId), turnCount: 0, levelTurn: 0, elapsedMinutes: 0 };
    if (bestReading && selected === newLevel) {
      complete.currentScene.textQuality = { passed: false, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION };
      complete.currentScene.playableText = { version: 1, mode: 'budget-best', kind: 'start',
        operationId: opts.generationOperationId, levelSlug: selected.slug, narrativeSha256: sha(complete.currentScene.narrative) };
    }
    emit('meta', { ...complete, currentScene: { ...complete.currentScene, narrative: '' } });
    emit('progress', { message: '正在验收本次新开局正文…' });
    spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
    if (bestReading && selected === oldLevel) throw new Error('isolated-no-provider-response');
    if (fails) {
      await release.promise;
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
      if (bestReading) for (let attempt = 2; attempt < 6; attempt++) {
        spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
      }
      throw Object.assign(new Error('held Level 922 replay'), { code: 'SCENE_TEXT_HARD_FAILURE', modelCalls: 2,
        proseDraftCount: 2, qualityResult: retained.quality, ...(bestReading ? { storyReading: {
          level: { slug: selected.slug, title: selected.title }, narrative: retained.rejectedNarrative, sourceUrl: '', references: [],
        } } : {}) });
    }
    emit('complete', complete);
  },
  buildSceneImages: async (selected, input) => {
    assert.equal(selected.slug, newLevel.slug);
    assert.equal(input.narrative, content('新一局'));
    imageOps.push(selected.slug);
    if (bestReading) await releaseImages.promise;
    return images(input);
  },
} });
const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (new URL(input instanceof Request ? input.url : String(input)).origin !== origin) {
    attemptedExternal.push('node'); throw new Error('ISOLATED_OPENING_UI_ONLY');
  }
  return nativeFetch(input, init);
};
const bundle = path.resolve(process.env.BACKROOM_TEST_WEB_DIST || 'dist');
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-${bestReading ? 'best-draft' : 'opening-restart'}-ui`;
const streamRequests = [];
let browser;
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ save, previous }) => {
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', '1');
    localStorage.setItem('backrooms-save-v1', JSON.stringify(save));
    localStorage.setItem('backrooms-pending-generations-v1', JSON.stringify({ version: 1, entries: { start: previous } }));
    localStorage.setItem('backrooms-generation-hold-v1:' + previous.operationId, JSON.stringify({ stage: 'closed', code: 'quality_check_failed' }));
  }, { save: base, previous: closedOpening });
  await page.route('**/*', async route => {
    const req = route.request(); const url = new URL(req.url()); const pathname = url.pathname;
    if (url.origin !== origin) { attemptedExternal.push('browser'); return route.abort(); }
    if (pathname === '/') return route.fulfill({ path: path.join(bundle, 'index.html'), contentType: 'text/html; charset=utf-8' });
    if (/^\/assets\/[\w.-]+$/u.test(pathname)) return route.fulfill({ path: path.join(bundle, pathname.slice(1)),
      contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    if (pathname.startsWith('/fixture-image/')) return route.fulfill({ contentType: 'image/svg+xml', body:
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="${['#826', '#286', '#628'][Number(pathname.at(-1))]}"/></svg>` });
    if (pathname === '/api/session/start/stream') {
      streamRequests.push({ operationId: req.headers()['x-generation-operation'], existing: req.headers()['x-require-existing-generation'] ?? null, query: url.search });
    } else if (!['/api/images/regenerate-scene', '/api/generation/status', '/api/story/reading'].includes(pathname) && !pathname.startsWith('/api/library/levels/')) {
      if (pathname.startsWith('/api/')) unexpected.push(pathname);
    }
    return route.continue();
  });
  await page.goto(origin);
  const save = () => page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  const previous = await save();
  const continueGame = page.getByRole('button', { name: '继续游戏', exact: true });
  const assertHome = async () => {
    await page.getByRole('heading', { name: '后室探索', exact: true }).waitFor();
    await continueGame.waitFor();
    await page.getByRole('button', { name: '开始新游戏', exact: true }).waitFor();
    assert.equal(await page.locator('h1.level-title').count(), 0);
  };
  await assertHome();
  assert.deepEqual(streamRequests, []);
  await continueGame.click();
  const restart = page.getByRole('button', { name: '放弃候选并重新开始', exact: true });
  const notice = page.getByRole('region', { name: '新开局进度' });
  await restart.click();
  await notice.getByText(/Level 922/).waitFor();
  await notice.getByRole('status').filter({ hasText: '正在验收本次新开局正文' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '正在准备新开局…' }).isDisabled(), true);
  assert.equal(await save(), previous);
  release.resolve();
  const best = page.getByRole('region', { name: '本轮最佳稿' });
  if (bestReading) {
    await notice.getByRole('alert').filter({ hasText: '本次操作已结束' }).waitFor();
    assert.equal(await best.count(), 0, 'old read-only artifact is no longer an alternate story screen');
  } else {
    await notice.getByRole('alert').filter({ hasText: '经过2稿、2次模型调用' }).waitFor();
    assert.match(await notice.innerText(), /场景细节缺少依据/u);
  }
  assert.equal(await restart.isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: '确定', exact: true }).isEnabled(), true);
  assert.equal(await save(), previous);
  assert.deepEqual(imageOps, []);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: `${output}/01-922-stopped.png` });
  if (bestReading) await page.evaluate(() => localStorage.removeItem('backrooms-story-reading-v1:start'));
  await page.reload();
  await assertHome();
  await continueGame.click();
  if (bestReading) await notice.getByRole('alert').filter({ hasText: '本次操作已结束' }).waitFor();
  else await notice.getByRole('alert').filter({ hasText: '新开局正文未通过检查，本次没有进入配图' }).waitFor();
  assert.equal(await save(), previous);
  assert.equal(streamRequests.length, 1, 'reload cannot restart this operation');
  if (bestReading) {
    await restart.click();
    const reference = page.getByRole('region', { name: '本轮资料' });
    await reference.getByRole('link', { name: '查看原始层级资料' }).waitFor();
    assert.match(await reference.innerText(), /没有收到可读的新正文/u);
    assert.equal(await save(), previous);
    assert.deepEqual(imageOps, []);
    assert.equal(await best.count(), 0, 'respect the new opening identity');
  }
  await restart.click();
  if (bestReading) {
    const pending = page.getByRole('region', { name: '本轮正文' });
    await pending.getByText('三张配图还未全部通过', { exact: false }).waitFor();
    assert.ok((await pending.innerText()).includes(content('新一局')));
    assert.equal(await save(), previous);
    assert.equal(await pending.locator('img').count(), 0);
    releaseImages.resolve();
  }
  await page.locator('h1.level-title').filter({ hasText: newLevel.title }).waitFor();
  const committed = JSON.parse(await save());
  assert.equal(committed.currentLevel.slug, newLevel.slug);
  assert.equal(committed.currentScene.sceneImages.length, 3);
  if (bestReading) {
    assert.equal(committed.currentScene.playableText.mode, 'budget-best');
    assert.equal(committed.currentScene.textQuality.passed, false);
    assert.equal(await best.count(), 0);
  }
  assert.equal(committed.turnCount, 0);
  assert.equal(await notice.count(), 0);
  assert.deepEqual(imageOps, [newLevel.slug]);
  assert.deepEqual(calls.map(row => row.slug), fixtureLevels.map(row => row.slug));
  assert.equal(new Set([...streamRequests.map(row => row.operationId), closedOpening.operationId]).size, fixtureLevels.length + 1);
  assert.ok(streamRequests.every(row => row.existing === null && row.query === ''));
  await page.screenshot({ path: `${output}/02-restarted.png` });
  await page.reload();
  await assertHome();
  assert.equal(streamRequests.length, fixtureLevels.length);
  await continueGame.click();
  await page.locator('h1.level-title').filter({ hasText: newLevel.title }).waitFor();
  assert.deepEqual(errors, []); assert.deepEqual(unexpected, []); assert.deepEqual(attemptedExternal, []);
  assert.deepEqual(await digestTracked(), prior);
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, actualRemoteCalls: 0,
    retainedLevel922FailureVisible: true, oldSavePreservedOnFailure: true, reloadRepeatsNoGeneration: true,
    homeOnEveryReload: true, continueDoesNotStartAnotherTurn: true,
    ...(bestReading ? { noBestDraftPanel: true, missingProseShowsReferences: true, playableProseNormalCommit: true } : {}),
    explicitRestartPublished: committed.currentLevel.slug, syntheticImages: committed.currentScene.sceneImages.length,
    productionRecordsUnchanged: true, distinctOpeningRequests: streamRequests.length }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, passed: true, published: committed.currentLevel.slug, opens: calls.length }));
} finally {
  release.resolve();
  releaseImages.resolve();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  globalThis.fetch = nativeFetch;
}
