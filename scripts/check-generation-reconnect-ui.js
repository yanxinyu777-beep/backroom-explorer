// Isolated delivery/reconnect tests, NOT literary/source/pixel acceptance.
// All prose, verdicts and SVG pixels below are explicit synthetic substitutes.
// The real player's profile is never opened. Temporary ledgers and completion
// stores are supplied explicitly; protected local ledgers are hashed only.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { loadConfig } from '../server/config.js';
import { createGenerationLedger } from '../server/generation-ledger.js';
import { createStoryCompletionStore } from '../server/retained-story-completions.js';
import { currentGenerationBudget, spendGenerationBudget } from '../server/generation-budget.js';
import { imageContentBlock } from '../server/images/bigmodel-provider-error.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { ENTRY_OBSERVATION_ACTION } from '../server/domain/entry-scene.js';
import { LEVEL_INTRO_VERSION, SCENE_IMAGE_CONTRACT_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

const hash = value => createHash('sha256').update(value).digest('hex');
async function protectedSnapshot() {
  const files = ['.cache/generation-ledger.json', '.cache/generation-ledger.json.pending', '.cache/story-memory.json'];
  try { for (const file of await readdir('.cache/story-completions')) files.push(`.cache/story-completions/${file}`); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const snapshot = {};
  for (const file of files.sort()) {
    try { snapshot[file] = hash(await readFile(file)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; snapshot[file] = null; }
  }
  return snapshot;
}
const protectedBefore = await protectedSnapshot();
const allowedOrigins = new Set(); const external = [];
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!allowedOrigins.has(url.origin) || url.hostname !== '127.0.0.1') {
    external.push(url.origin); throw new Error('isolated-ui-test-external-request-blocked');
  }
  return nativeFetch(input, options);
};
const { createApp } = await import('../server/index.js');
const corpus = await readPrimarySourceFixture();
const testLevel = slug => {
  const normalized = normalizeRuntimeLevel(corpus.entries.find(row => row.level.slug === slug).level);
  return { ...normalized, ...buildSourceLevelIntro(normalized), gallery: [] };
};
const level = testLevel('level-c-770');
const openingLevel = testLevel('level-c-868');
const textApproval = body => ({ passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
  sourceReview: { completed: true, progressReviewCompleted: true, narrativeSha256: hash(body),
    sourceSha256: hash('synthetic-source-binding-not-a-source-review') } });
const images = scene => [0, 1, 2].map(slot => ({ id: `synthetic-ui-${slot}`, source: 'generated',
  url: `/fixture-image/${slot}`, promptSlot:slot, assetHash:String(slot+1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
  semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed',
  semanticContractDigest: 'synthetic-not-a-pixel-review', finalTextDigest: 'synthetic-not-full-text-evidence',
  finalTextFingerprint: sceneTextFingerprint(scene) }));
const originalBody = '这是隔离恢复测试原有的正式存档正文，只用于操作与保存测试，不代表文学或图片质量。'.repeat(28);
const newBody = '这是隔离服务返回的完整测试替身正文，用于检查断流重连，不是可交付的真实游戏文学。'.repeat(28);
const makeScene = (body, operationId = '') => ({ narrative: body, situation: '明确的隔离测试场景。',
  statusText: '隔离服务已完成，不是实际质量验收。', suggestedActions: ['原地观察'],
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION,
  textQuality: textApproval(body), sceneImages: [], levelIntroVersion: LEVEL_INTRO_VERSION,
  generationOperationId: operationId, imageGenerationOperationId: operationId,
  effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } });
const config = loadConfig({ LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'synthetic-never-sent',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra',
  PORT: '3001', STORY_RATE_LIMIT_MAX: '100', STORY_RATE_LIMIT_WINDOW_MS: '60000',
  STORY_RATE_LIMIT_MAX_KEYS: '20', SSE_HEARTBEAT_MS: '1000' });
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-generation-reconnect-ui`;
await mkdir(output, { recursive: true });
// Optional isolated build: route only frontend artifacts to the browser,
// while all HTTP behavior still exercises the actual Express entrypoints.
// This avoids replacing files served by a concurrently open game.
const testDist = process.env.BACKROOM_TEST_WEB_DIST ? path.resolve(process.env.BACKROOM_TEST_WEB_DIST) : null;
if (testDist) await readFile(path.join(testDist, 'index.html'));
let browser; const reports = [];
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (!/Executable doesn't exist/u.test(error.message)) throw error;
    browser = await chromium.launch({ headless: true, channel: 'msedge' });
  }
  const scenarios = [
    ...['start', 'action'].flatMap(kind => [true, false].map(lostComplete => ({ kind, lostComplete }))),
    { kind: 'start', lostComplete: true, restartAs: 'expired' },
    { kind: 'start', lostComplete: false, restartAs: 'expired' },
    { kind: 'start', lostComplete: false, restartAs: 'expired', loseReadOnlyResponse: true },
    { kind: 'action', lostComplete: true, restartAs: 'missing' },
    { kind: 'action', lostComplete: false, firstImage: 'network' },
    { kind: 'action', lostComplete: false, firstImage: 'budget' },
    { kind: 'start', lostComplete: false, firstImage: 'budget' },
    { kind: 'start', lostComplete: false, firstImage: 'content-blocked' },
    { kind: 'action', lostComplete: false, firstImage: 'content-blocked' },
  ].filter(scenario => !process.argv.includes('--content-blocked-only') || scenario.firstImage === 'content-blocked');
  for (const { kind, lostComplete, restartAs, firstImage = 'busy', loseReadOnlyResponse = false } of scenarios) {
    const scenario = `${kind}-${lostComplete ? 'lost-complete' : 'image-resume'}${restartAs ? `-restart-${restartAs}` : ''}${firstImage === 'busy' ? '' : `-${firstImage}`}${loseReadOnlyResponse ? '-lost-read-only-response' : ''}`;
    const expire = restartAs === 'expired';
    const contentBlocked = firstImage === 'content-blocked';
    const loseApprovedImageResponse = expire && !lostComplete;
    const observedStart = Date.now(); const timings = [];
    const observe = phase => timings.push({ phase, elapsedMs: Date.now() - observedStart });
    const directory = await mkdtemp(path.join(tmpdir(), 'backroom-generation-ui-'));
    const ledgerFile = path.join(directory, 'generation-ledger.json');
    let writerCalls = 0; let imageReady = loseApprovedImageResponse; let imageServiceCalls = 0;
    let sealedImages; let replayCalls = 0;
    const operations = []; const imageOperations = []; const readOnlyImageRequests = []; const errors = []; const unexpected = []; const originalActions = [];
    const originalScene = makeScene(originalBody, `already-committed-${scenario}`);
    originalScene.sceneImages = kind === 'start' && !lostComplete ? [] : images(originalScene);
    const baseSave = { runId: `isolated-original-${scenario}`, currentLevel: level, currentScene: originalScene,
      turnCount: 2, levelTurn: 1, elapsedMinutes: 40, player: { hp: 90, sanity: 87, hydration: 70, energy: 75 },
      inventory: [{ name: '杏仁水', qty: 1 }], characterMemories: [{ id: 'M1', text: '我记得下班后在街边买晚饭。' }],
      history: [], logs: [], gameMeters: { exposure: 0 }, transitionWindow: { soft: 4, hard: 6 },
      pendingTransition: null, visitedLevels: [{ slug: level.slug, title: level.title, visits: 1 }],
      discovered: { entities: [], organizations: [], items: [] } };
    const writer = async (state, emit, options) => {
      writerCalls++;
      if (kind === 'start') {
        assert.equal(options.levelSlug, '', 'a fresh opening must leave layer selection to the server');
        await options.onLevelSelected?.(openingLevel);
      }
      for (let count = 0; count < 3; count++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); }
      const scene = makeScene(newBody, options.generationOperationId);
      scene.actionText = kind === 'start' ? ENTRY_OBSERVATION_ACTION : state.action;
      const turnId = `synthetic-${scenario}-turn`;
      const complete = kind === 'start' ? { ...baseSave, runId: `isolated-new-${scenario}`, turnCount: 0,
        levelTurn: 0, elapsedMinutes: 0, history: [], logs: [], currentLevel: openingLevel, currentScene: scene, turnId }
        : { scene, nextLevel: null, turnId };
      emit('meta', kind === 'start' ? { ...complete, currentScene: { ...scene, narrative: '', suggestedActions: [] } }
        : { turnId, sceneTitle: '隔离行动测试' });
      emit('narrative', { turnId, scene, ...scene }); emit('images', { turnId, sceneImages: [] }); emit('complete', complete);
    };
    const ledger = createGenerationLedger(ledgerFile);
    const makeApp = (mode) => createApp({ runtimeConfig: config, logger: { log() {}, warn() {}, error() {} },
      generationLedger: { ...ledger, load: () => mode === 'missing' ? [] : ledger.load().map(row => mode === 'expired'
        ? { ...row, startedAt: row.startedAt - row.limits.totalMs - 1000 } : row) },
      storyCompletionStore: createStoryCompletionStore({ directory: path.join(directory, 'completions') }),
      services: { getLevelData: async slug => { assert.equal(slug, level.slug); return level; },
        startRunStreaming: (emit, options) => writer(null, emit, options),
        continueStoryStreaming: writer,
        buildSceneImages: async (actualLevel, input) => {
          imageServiceCalls++;
          if (!imageReady && firstImage === 'budget') {
            const budget = currentGenerationBudget();
            for (let count = 0; count < budget.limits.visionHttp; count++) spendGenerationBudget('visionHttp');
            spendGenerationBudget('visionHttp');
          }
          if (!imageReady && contentBlocked) {
            spendGenerationBudget('imageHttp');
            throw imageContentBlock(1);
          }
          if (!imageReady) throw Object.assign(new Error('synthetic-busy-detector'), { code: 'IMAGE_DETECTOR_BUSY' });
          for (let count = 0; count < 3; count++) spendGenerationBudget('imageHttp');
          spendGenerationBudget('visionHttp');
          const accepted = images(input);
          if (loseApprovedImageResponse) sealedImages = { level: actualLevel.slug, key: input.sceneKey, body: input.narrative, accepted };
          return accepted;
        },
        replayRetainedSceneImages: async (actualLevel, input) => {
          replayCalls++;
          if (!sealedImages) return null;
          assert.equal(actualLevel.slug, sealedImages.level);
          assert.equal(input.sceneKey, sealedImages.key);
          assert.equal(input.narrative, sealedImages.body);
          return structuredClone(sealedImages.accepted);
        } } });
    let server = makeApp().listen(0, '127.0.0.1'); await once(server, 'listening');
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`; allowedOrigins.add(origin);
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    let page;
    try {
      page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      // A test observer is not the operation deadline. Cold local disk and
      // parallel browser/tests can exceed Playwright's implicit 30 seconds;
      // retain all exact counters/assertions and the real 270/420s ledger.
      page.setDefaultTimeout(60000);
      await page.addInitScript(save => {
        if (!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1', JSON.stringify(save));
        window.__openingTitles = [];
        new MutationObserver(() => {
          const title = document.querySelector('.level-title')?.textContent;
          if (title && window.__openingTitles.at(-1) !== title) window.__openingTitles.push(title);
        }).observe(document, { childList: true, subtree: true, characterData: true });
      }, baseSave);
      const endpoint = kind === 'start' ? '/api/session/start/stream' : '/api/story/continue/stream';
      await page.route('**/*', async route => {
        const request = route.request(); const url = new URL(request.url());
        if (url.origin !== origin) { external.push(url.origin); await route.abort(); return; }
        if (url.pathname.startsWith('/fixture-image/')) {
          const slot = Number(url.pathname.split('/').at(-1));
          return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="${['#ddd', '#bbb', '#999'][slot] || '#777'}"/></svg>` });
        }
        if (url.pathname === endpoint) {
          operations.push(request.headers()['x-generation-operation']);
          assert.equal(request.headers()['x-require-existing-generation'], operations.length > 1 ? '1' : undefined);
          assert.equal(url.search, '', 'reconnect may not replace the random opening with a requested level');
          if (lostComplete && operations.length === 1) {
            observe('intercepted-story-request');
            let response;
            try { response = await route.fetch({ timeout: 60000 }); }
            catch (error) {
              await writeFile(`${output}/${scenario}-interceptor-failure.json`, JSON.stringify({ scenario,
                message: error.message, timings, writerCalls, imageServiceCalls, reports }, null, 2));
              await route.abort(); return;
            }
            observe('whole-story-response-received');
            const text = await response.text();
            const cut = text.indexOf('event: images'); assert.ok(cut > text.indexOf('event: narrative'));
            return route.fulfill({ status: 200, contentType: 'text/event-stream', body: text.slice(0, cut) });
          }
          return route.continue();
        }
        if (url.pathname === '/api/images/regenerate-scene') {
          imageOperations.push(request.headers()['x-generation-operation']);
          assert.equal(request.headers()['x-require-existing-generation'], '1');
          if (request.headers()['x-read-only-generation-result'] === '1') {
            readOnlyImageRequests.push(imageOperations.at(-1));
            if (loseReadOnlyResponse && readOnlyImageRequests.length === 1) {
              const replay = await route.fetch({ timeout: 60000 });
              assert.equal(replay.status(), 200);
              assert.equal((await replay.json()).sceneImages.length, 3);
              return route.abort('connectionreset');
            }
          }
          if (firstImage === 'network' && imageOperations.length === 1) return route.abort('connectionreset');
          if (loseApprovedImageResponse && imageOperations.length === 1) {
            const approved = await route.fetch({ timeout: 60000 });
            assert.equal(approved.status(), 200);
            assert.equal((await approved.json()).sceneImages.length, 3);
            return route.fulfill({ status: 503, contentType: 'application/json',
              body: '{"retryable":false,"detail":"合格图回包中断"}' });
          }
          return route.continue();
        }
        if (['/api/generation/status', '/api/story/reading'].includes(url.pathname)) return route.continue();
        if (kind === 'start' && !lostComplete && url.pathname === '/api/story/continue/stream') {
          originalActions.push(request.postDataJSON().currentLevel.slug);
          return route.fulfill({ status: 503, contentType: 'application/json',
            body: '{"retryable":false,"detail":"原存档行动收到测试请求"}' });
        }
        if (url.pathname.startsWith('/api/levels/')) return route.continue();
        if (url.pathname.startsWith('/api/')) {
          unexpected.push(url.pathname); return route.fulfill({ status: 503, contentType: 'application/json',
            body: '{"retryable":false,"detail":"unexpected isolated test request"}' });
        }
        if (testDist && (url.pathname === '/' || /^\/assets\/[a-zA-Z\d._-]+$/u.test(url.pathname))) {
          const file = path.join(testDist, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
          const contentType = ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8' })[path.extname(file)];
          return route.fulfill({ path: file, ...(contentType ? { contentType } : {}) });
        }
        return route.continue();
      });
      await page.goto(origin);
      await page.getByRole('button', { name: '继续游戏', exact: true }).click();
      await page.getByRole('button', { name: '确定', exact: true }).waitFor();
      observe('initial-page-ready');
      const storedBefore = await page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
      if (kind === 'start') await page.getByRole('button', { name: '重新开始', exact: true }).click();
      else {
        await page.getByLabel('你准备做什么？').fill('原地观察');
        await page.getByRole('button', { name: '确定', exact: true }).click();
      }
      await page.getByRole('alert').filter({ hasText: lostComplete ? '事件流提前结束' : loseApprovedImageResponse ? '合格图回包中断'
        : contentBlocked ? '图片服务的内容审核拦截了第2张配图' : firstImage === 'budget' ? '图片复核请求已达到上限' : firstImage === 'network' ? '图片连接中断' : '本地图片检测正在处理其他原图' }).waitFor();
      observe('expected-held-state-visible');
      assert.equal(writerCalls, 1);
      assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
      if (kind === 'start') {
        assert.deepEqual(await page.evaluate(() => window.__openingTitles), [level.title]);
        assert.match(await page.getByLabel('新开局进度').innerText(), /海上漫步/);
        assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), level.title);
        if (!lostComplete && !restartAs && firstImage !== 'budget' && !contentBlocked) {
          await page.getByLabel('你准备做什么？').fill('原地观察');
          await page.getByRole('button', { name: '确定', exact: true }).click();
          await page.getByRole('alert').filter({ hasText: '原存档行动收到测试请求' }).waitFor();
          assert.deepEqual(originalActions, [level.slug]);
          assert.equal(operations.length, 1, 'old save action cannot trigger a new opening');
          assert.equal(imageOperations.length, 1, 'stale old save does not auto-request images');
        }
      }
      const identityBefore = await page.evaluate(() => localStorage.getItem('backrooms-pending-generations-v1'));
      assert.ok(identityBefore?.includes(operations[0]), 'intent must exist even when complete never arrived');
      const originalLedgerBytes = await readFile(ledgerFile, 'utf8');
      const ledgerBefore = JSON.parse(originalLedgerBytes).entries.find(row => row.used.textCalls === 3);
      assert.ok(ledgerBefore);
      if (contentBlocked) {
        assert.equal(ledgerBefore.used.imageHttp, 1);
        assert.equal(ledgerBefore.used.visionHttp, 0);
        assert.equal(imageServiceCalls, 1);
        assert.equal(imageOperations.length, 1);
      }
      if (restartAs) {
        server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
        server = makeApp(restartAs).listen(port, '127.0.0.1'); await once(server, 'listening');
        observe(`isolated-server-restarted-${restartAs}`);
      }
      await page.reload();
      await page.getByRole('button', { name: '继续游戏', exact: true }).click();
      if (restartAs === 'missing') {
        const blocked = page.getByRole('button', { name: '本次请求已停止', exact: true });
        await blocked.waitFor(); assert.ok(await blocked.isDisabled());
        assert.match(await page.getByRole('status').filter({ hasText: '找不到与本次恢复相符的原请求记录' }).innerText(), /不会重新生成/u);
        assert.equal(writerCalls, 1); assert.equal(operations.length, 1); assert.equal(imageServiceCalls, 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
        assert.equal(await readFile(ledgerFile, 'utf8'), originalLedgerBytes);
        await page.getByRole('button', { name: '放弃本次行动，保留原进度', exact: true }).click();
        assert.ok(await page.getByRole('button', { name: '确定', exact: true }).isEnabled());
        assert.deepEqual(errors, []); assert.deepEqual(unexpected, []); assert.deepEqual(external, []);
        reports.push({ scenario, passed: true, timings, originalLedgerUnchanged: true, originalSaveUnchanged: true,
          noNewStoryOrImageRequestAfterMissingLedger: true, newWriterCalls: 0, newImageServiceCalls: 0, externalRequests: 0 });
        continue;
      }
      const readOnly = expire || firstImage === 'budget' || contentBlocked;
      const resumeName = kind === 'start' ? readOnly ? '找回已验收的开局' : '继续完成本次开局'
        : readOnly ? '找回已验收的行动' : '继续完成本次行动';
      await page.getByRole('button', { name: resumeName, exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
      if (contentBlocked) {
        await page.getByRole('status').filter({hasText:'图片服务的内容审核已拦截本次配图'}).waitFor();
        assert.equal(imageOperations.length,1,'page reload must not try to generate or look up privately staged originals');
        await page.setViewportSize({width:390,height:844});
        await page.screenshot({path:`${output}/${scenario}-held-mobile.png`,fullPage:true});
      }
      if (kind === 'start') assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), level.title);
      imageReady = true;
      await page.getByRole('button', { name: resumeName, exact: true }).click();
      if (loseReadOnlyResponse) {
        await page.getByRole('alert').filter({ hasText: '图片连接中断' }).waitFor();
        assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
        assert.equal(imageServiceCalls, 1, 'a lost read-only response does not regenerate');
        await page.reload();
        await page.getByRole('button', { name: '继续游戏', exact: true }).click();
        await page.getByRole('button', { name: resumeName, exact: true }).click();
      }
      if (expire && lostComplete || firstImage === 'budget' || contentBlocked) {
        await page.getByRole('alert').filter({ hasText: '本次只读找回未生成' }).waitFor();
        assert.equal(writerCalls, 1);
        assert.equal(operations.length, lostComplete ? 2 : 1);
        assert.equal(imageServiceCalls, lostComplete ? 0 : 1);
        assert.equal(replayCalls, 1);
        assert.equal(imageOperations.length, lostComplete ? 1 : 2);
        assert.deepEqual(readOnlyImageRequests, [operations[0]]);
        assert.equal(new Set([...operations, ...imageOperations]).size, 1);
        assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
        assert.equal(await readFile(ledgerFile, 'utf8'), originalLedgerBytes);
        await page.reload();
        await page.getByRole('button', { name: '继续游戏', exact: true }).click();
        if (kind === 'start') {
          assert.match(await page.getByLabel('新开局进度').innerText(), /没有可取回的完整三图/u);
          assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), level.title);
          assert.deepEqual(await page.evaluate(() => window.__openingTitles), [level.title]);
          await page.getByRole('button', { name: '确定', exact: true }).waitFor();
        } else {
          assert.ok(await page.getByRole('button', { name: '本次请求已停止', exact: true }).isDisabled());
          await page.getByRole('button', { name: '放弃本次行动，保留原进度', exact: true }).click();
          assert.ok(await page.getByRole('button', { name: '确定', exact: true }).isEnabled());
        }
        assert.equal(await page.getByRole('button', { name: resumeName, exact: true }).count(), 0);
        assert.equal(imageOperations.length, lostComplete ? 1 : 2, 'refresh must not send another image POST');
        assert.deepEqual(errors, []); assert.deepEqual(unexpected, []); assert.deepEqual(external, []);
        await page.screenshot({ path: `${output}/${scenario}-desktop.png`, fullPage: true });
        reports.push({ scenario, passed: true, timings, expiredStoryRecovered: expire,
          originalLedgerUnchanged: true, originalSaveUnchanged: true, newWriterCalls: 0, newImageServiceCalls: 0,
          ...(contentBlocked?{initialSyntheticImageAttempts:1,moderationCode:1301,holdReasonVisibleAfterReload:true}:{}),
          readOnlyImageReplays: replayCalls, realTextModelsRequested: 0, realImageModelsRequested: 0,
          realVisionModelsRequested: 0, externalRequests: 0, proseOrPixelAcceptance: false });
        continue;
      }
      await page.waitForFunction(({ kind, runId }) => {
        const saved = JSON.parse(localStorage.getItem('backrooms-save-v1') || 'null');
        return saved?.currentScene?.sceneImages?.length === 3
          && (kind === 'start' ? saved.runId !== runId : saved.turnCount === 3);
      }, { kind, runId: baseSave.runId });
      await page.getByRole('button', { name: '确定', exact: true }).waitFor();
      observe('reconnected-turn-visible');
      const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
      if (kind === 'start') {
        assert.equal(stored.currentLevel.slug, openingLevel.slug);
        assert.deepEqual(await page.evaluate(() => window.__openingTitles), [level.title, openingLevel.title]);
      }
      assert.equal(writerCalls, 1, 'reload/reconnect must replay or use the candidate, never invoke the writer again');
      assert.equal(operations.length, lostComplete ? 2 : 1); assert.equal(imageOperations.length, (lostComplete ? 1 : 2) + Number(loseReadOnlyResponse));
      assert.equal(imageServiceCalls, loseApprovedImageResponse || firstImage === 'network' ? 1 : imageOperations.length);
      assert.equal(replayCalls, loseApprovedImageResponse ? 1 + Number(loseReadOnlyResponse) : 0);
      assert.deepEqual(readOnlyImageRequests, loseApprovedImageResponse ? Array(1 + Number(loseReadOnlyResponse)).fill(operations[0]) : []);
      assert.equal(new Set([...operations, ...imageOperations]).size, 1);
      assert.equal(stored.currentScene.narrative, newBody); assert.equal(stored.currentScene.sceneImages.length, 3);
      if (kind === 'action') assert.deepEqual(stored.player, baseSave.player);
      const ledgerAfter = JSON.parse(await readFile(ledgerFile, 'utf8')).entries.find(row => row.key === ledgerBefore.key);
      assert.equal(ledgerAfter.startedAt, ledgerBefore.startedAt); assert.equal(ledgerAfter.used.textCalls, 3);
      assert.equal(ledgerAfter.used.textHttp, 3); assert.equal(ledgerAfter.used.imageHttp, 3); assert.equal(ledgerAfter.used.visionHttp, 1);
      if (expire) assert.equal(await readFile(ledgerFile, 'utf8'), originalLedgerBytes);
      assert.deepEqual(errors, []); assert.deepEqual(unexpected, []); assert.deepEqual(external, []);
      await page.screenshot({ path: `${output}/${scenario}-desktop.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${output}/${scenario}-mobile.png`, fullPage: true });
      reports.push({ scenario, passed: true, observerTimeoutMs: 60000, timings,
        storyEndpointRequests: operations.length, writerServiceInvocations: writerCalls,
        imageEndpointRequests: imageOperations.length, sameOperation: true, oldSaveUnchangedUntilThreeImages: true,
        readOnlyImageReplays: replayCalls,
        startedAtUnchanged: true, textCalls: 3, textHttp: 3, syntheticImageHttp: 3, syntheticVisionHttp: 1,
        realTextModelsRequested: 0, realImageModelsRequested: 0, realVisionModelsRequested: 0,
        sourceNetworkRequests: 0, externalRequests: 0, proseOrPixelAcceptance: false });
    } catch (error) {
      await page?.screenshot({ path: `${output}/${scenario}-failure.png`, fullPage: true }).catch(() => {});
      await writeFile(`${output}/${scenario}-failure.json`, JSON.stringify({ scenario, message: error.message, timings,
        body: await page?.locator('body').innerText().catch(() => ''), writerCalls, imageServiceCalls,
        operations, imageOperations, errors, unexpected, external }, null, 2));
      throw error;
    } finally {
      await context.close(); allowedOrigins.delete(origin); server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  }
  assert.deepEqual(await protectedSnapshot(), protectedBefore, 'real completion/ledger files must not be modified');
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, reports,
    protectedRealCacheHashesUnchanged: true, protectedFiles: Object.keys(protectedBefore),
    note: 'Real caches hashed read-only only. Isolated browser contexts and temporary test stores. Not literary or pixel approval.' }, null, 2));
  console.log(JSON.stringify({ output, passed: true, reports }));
} finally {
  globalThis.fetch = nativeFetch; await browser?.close();
  assert.deepEqual(await protectedSnapshot(), protectedBefore, 'failure cleanup must also leave real caches unchanged');
}
