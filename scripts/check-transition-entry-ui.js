// Isolated browser flow only. Source data is fixed real corpus; all prose,
// image certificates and image pixels are explicit test substitutes.
// This never reads the player's browser profile or invokes any provider.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { ENTRY_OBSERVATION_ACTION } from '../server/domain/entry-scene.js';
import { LEVEL_INTRO_VERSION, SCENE_IMAGE_CONTRACT_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

const corpus = await readPrimarySourceFixture();
const getLevel = slug => ({ ...normalizeRuntimeLevel(corpus.entries.find(row => row.level.slug === slug).level), gallery: [] });
const current = getLevel('level-c-770');
const destination = getLevel('level-37');
const textHash = text => createHash('sha256').update(text).digest('hex');
const protectedFiles = ['.cache/generation-ledger.json', '.cache/story-memory.json'];
const protectedHashes = async () => Object.fromEntries(await Promise.all(protectedFiles.map(async file =>
  [file, textHash(await readFile(file))])));
const protectedBefore = await protectedHashes();
const nativeFetch = globalThis.fetch; const allowedOrigins = new Set(); const nodeExternal = [];
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== '127.0.0.1' || !allowedOrigins.has(url.origin)) {
    nodeExternal.push(url.origin); throw new Error('isolated-entry-ui-external-request-blocked');
  }
  return nativeFetch(input, options);
};
const textApproval = body => ({ passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
  sourceReview: { completed: true, progressReviewCompleted: true,
    narrativeSha256: textHash(body), sourceSha256: textHash('synthetic review binding, not an actual source review') } });
const images = scene => [0, 1, 2].map(id => ({ id: `ui-fixture-${id}`, source: 'generated', url: `/fixture-image/${id}`,
  promptSlot:id, assetHash:String(id+1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, semanticReviewRequired: false,
  visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'synthetic-not-a-pixel-review',
  finalTextDigest: 'synthetic-not-full-text-evidence', finalTextFingerprint: sceneTextFingerprint(scene) }));
const beforeBody = '这是隔离转层流程的已保存测试正文，仅验证界面和存档，不是文学验收样稿。'.repeat(30);
const targetBody = '这是目标层实时服务的隔离替身，只检查重连与图片等待，不代表真实生成质量。'.repeat(30);
const originalScene = { narrative: beforeBody, situation: '隔离测试旧层状态。', statusText: '旧层行动已经完成。',
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION,
  suggestedActions: ['原地观察'], textQuality: textApproval(beforeBody),
  effects: { hp: 0, sanity: 0, hydration: 0, energy: 0 } };
originalScene.sceneImages = images(originalScene);
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-transition-entry-ui`;
await mkdir(output, { recursive: true });
const testDist = process.env.BACKROOM_TEST_WEB_DIST ? path.resolve(process.env.BACKROOM_TEST_WEB_DIST) : null;
if (testDist) await readFile(path.join(testDist, 'index.html'));
let browser;
const reports = [];
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (!/Executable doesn't exist/u.test(error.message)) throw error;
    browser = await chromium.launch({ headless: true, channel: 'msedge' });
  }
  for (const scenario of ['image-resume', 'lost-complete', 'exhausted-image-review']) {
    const disconnectBeforeComplete = scenario === 'lost-complete';
    const exhausted = scenario === 'exhausted-image-review';
    let generatedTexts = 0;
    let imageReady = false;
    const entryOperations = [];
    const imageOperations = [];
    const errors = [];
    const external = [];
    const unexpected = [];
    const baseSave = { runId: `isolated-transition-${scenario}`, currentLevel: current,
      currentScene: originalScene, turnCount: 6, levelTurn: 6, elapsedMinutes: 120,
      player: { hp: 77, energy: 68, hydration: 63, sanity: 83 },
      inventory: [{ id: 'own-water', name: '杏仁水', quantity: 1 }],
      characterMemories: [{ id: 'M1', text: '我记得切入前，下班后常在街边买一份晚饭。' }],
      history: [{ action: '旧层最后的已结算动作', levelSlug: current.slug }], logs: [],
      visitedLevels: [{ slug: current.slug, title: current.title, visits: 1 }],
      pendingTransition: { version: 2, awaitingEntry: true, fromLevel: current, toLevel: destination,
        transitionHint: '隔离测试待进入描述，不是预写目标正文。', nextTransitionWindow: { soft: 4, hard: 6 } },
      transitionWindow: { soft: 4, hard: 6 }, discovered: { entities: [], organizations: [], items: [] } };
    const server = createApp({ services: {
      getLevelData: async slug => slug === destination.slug ? destination : current,
      enterPendingTransitionStreaming: async (state, emit, options) => {
        generatedTexts++;
        const scene = { narrative: targetBody, situation: '隔离测试目标层状态。', statusText: '目标开场已返回。',
          suggestedActions: ['原地观察'], textContractVersion: SCENE_TEXT_CONTRACT_VERSION,
          textQuality: textApproval(targetBody), sceneImages: [], actionText: ENTRY_OBSERVATION_ACTION,
          generationOperationId: options.generationOperationId, imageGenerationOperationId: options.generationOperationId,
          effects: { hp: 0, sanity: 0, hydration: 0, energy: 0 }, levelIntroVersion: LEVEL_INTRO_VERSION };
        const complete = { ...state, currentLevel: destination, currentScene: scene,
          pendingTransition: null, levelTurn: 0, turnId: `isolated-${scenario}-turn` };
        emit('meta', { ...complete, currentScene: { ...scene, narrative: '', suggestedActions: [] } });
        emit('narrative', { turnId: complete.turnId, scene, ...scene });
        emit('images', { turnId: complete.turnId, sceneImages: [] });
        emit('complete', complete);
      },
    } }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    allowedOrigins.add(origin);
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    let page;
    try {
      page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(save => {
        if (!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1', JSON.stringify(save));
      }, baseSave);
      await page.route('**/*', async route => {
        const request = route.request();
        const url = request.url();
        if (!url.startsWith(`${origin}/`)) { external.push(new URL(url).hostname); await route.abort(); return; }
        if (url.includes('/fixture-image/')) return route.fulfill({ contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#ddd"/></svg>' });
        if (url.includes('/api/story/transition/stream')) {
          entryOperations.push(request.headers()['x-generation-operation']);
          if (disconnectBeforeComplete && entryOperations.length === 1) {
            // The service completes normally, but the browser loses everything
            // after the reviewed narrative event. Reconnect must replay it.
            const response = await route.fetch();
            const text = await response.text();
            const cut = text.indexOf('event: images');
            assert.ok(cut > text.indexOf('event: narrative'));
            return route.fulfill({ status: 200, contentType: 'text/event-stream', body: text.slice(0, cut) });
          }
          return route.continue();
        }
        if (url.includes('/api/images/regenerate-scene')) {
          imageOperations.push(request.headers()['x-generation-operation']);
          const value = request.postDataJSON();
          assert.equal(value.currentLevel.slug, destination.slug);
          assert.equal(value.actionText, ENTRY_OBSERVATION_ACTION);
          assert.equal(request.headers()['x-require-existing-generation'], '1');
          if (exhausted) {
            const readOnly = imageOperations.length === 2;
            assert.equal(request.headers()['x-read-only-generation-result'], readOnly ? '1' : undefined);
            return route.fulfill({ status: readOnly ? 409 : 422, contentType: 'application/json', body: JSON.stringify(readOnly
              ? { error: 'image_retained_result_unavailable', detail: '没有可取回的完整三图', retryable: false }
              : { error: 'image_review_stage_budget', detail: '目标层图片复核额度不足', retryable: false }) });
          }
          if (!imageReady) return route.fulfill({ status: 503, contentType: 'application/json',
            body: JSON.stringify({ error: 'isolated_image_hold', retryable: false, detail: '隔离测试：目标图片暂未完成' }) });
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sceneImages: images(value.currentScene) }) });
        }
        if (new URL(url).pathname === '/api/story/reading') return route.continue();
        if (/\/api\/(?:story|session|images)\//u.test(url)) {
          unexpected.push(new URL(url).pathname);
          return route.fulfill({ status: 503, contentType: 'application/json', body: '{"retryable":false,"detail":"unexpected test request"}' });
        }
        const { pathname } = new URL(url);
        if (testDist && (pathname === '/' || /^\/assets\/[a-zA-Z\d._-]+$/u.test(pathname))) {
          const file = path.join(testDist, pathname === '/' ? 'index.html' : pathname.slice(1));
          const contentType = ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8' })[path.extname(file)];
          return route.fulfill({ path: file, ...(contentType ? { contentType } : {}) });
        }
        return route.continue();
      });
      await page.goto(origin);
      await page.getByRole('button', { name: '继续游戏', exact: true }).click();
      await page.getByRole('button', { name: '进入下一层', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '留在本层', exact: true }).count(), 0);
      const storedBefore = await page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
      await page.getByRole('button', { name: '进入下一层', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '进入下一层失败' }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
      assert.equal(generatedTexts, 1);
      await page.reload();
      await page.getByRole('button', { name: '继续游戏', exact: true }).click();
      if (exhausted) {
        await page.getByRole('button', { name: '找回已验收的下一层', exact: true }).click();
        await page.getByRole('alert').filter({ hasText: '没有可取回的完整三图' }).waitFor();
        await page.reload();
        await page.getByRole('button', { name: '继续游戏', exact: true }).click();
        assert.ok(await page.getByRole('button', { name: '本次请求已停止', exact: true }).isDisabled());
        assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
        assert.equal(generatedTexts, 1); assert.equal(entryOperations.length, 1); assert.equal(imageOperations.length, 2);
        assert.equal(new Set([...entryOperations, ...imageOperations]).size, 1);
        assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(unexpected, []);
        await page.screenshot({ path: `${output}/${scenario}-desktop.png`, fullPage: true });
        await page.getByRole('button', { name: '留在本层', exact: true }).click();
        await page.getByRole('button', { name: '确定', exact: true }).waitFor();
        const returned = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
        const { lastSavedAt: oldTimestamp, ...before } = JSON.parse(storedBefore);
        const { lastSavedAt: newTimestamp, ...after } = returned;
        assert.ok(Number.isFinite(Date.parse(newTimestamp)));
        assert.notEqual(newTimestamp, oldTimestamp);
        assert.deepEqual(after, { ...before, pendingTransition: null });
        assert.equal(generatedTexts, 1); assert.equal(entryOperations.length, 1); assert.equal(imageOperations.length, 2);
        reports.push({ scenario, passed: true, oldLevelAndSaveUnchanged: true, imageRequests: 2,
          canStayInOriginalLevel: true, resultReplayOnly: true, noExtraPostAfterClosure: true, modelCalls: 0, externalRequests: 0 });
        continue;
      }
      await page.getByRole('button', { name: '进入下一层', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), storedBefore);
      imageReady = true;
      await page.getByRole('button', { name: '进入下一层', exact: true }).click();
      await page.getByRole('button', { name: '确定', exact: true }).waitFor();
      const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
      assert.equal(generatedTexts, 1, 'reload/reconnect must not invoke the writer again');
      assert.equal(stored.currentLevel.slug, destination.slug); assert.equal(stored.turnCount, baseSave.turnCount);
      assert.equal(stored.levelTurn, 0); assert.equal(stored.pendingTransition, null);
      assert.equal(stored.currentScene.sceneImages.length, 3);
      assert.deepEqual(stored.player, baseSave.player); assert.deepEqual(stored.inventory, baseSave.inventory);
      assert.deepEqual(stored.characterMemories, baseSave.characterMemories); assert.deepEqual(stored.history, baseSave.history);
      assert.equal(new Set([...entryOperations, ...imageOperations]).size, 1);
      assert.equal(entryOperations.length, disconnectBeforeComplete ? 2 : 1);
      assert.equal(imageOperations.length, disconnectBeforeComplete ? 1 : 2);
      assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(unexpected, []);
      assert.deepEqual(nodeExternal, []);
      await page.screenshot({ path: `${output}/${scenario}-desktop.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${output}/${scenario}-mobile.png`, fullPage: true });
      reports.push({ scenario, passed: true, entryEndpointRequests: entryOperations.length,
        writerServiceInvocations: generatedTexts, imageRequests: imageOperations.length,
        sameOperation: true, oldSaveUnchangedDuringFailureAndReload: true, explorationTurnsAdded: 0,
        sourceModelsRequested: 0, realTextModelsRequested: 0, realImageModelsRequested: 0,
        realVisionModelsRequested: 0, externalRequests: 0,
        proseOrPixelAcceptance: false, note: 'Synthetic UI flow only; no real player profile or save was read.' });
    } catch (error) {
      await page?.screenshot({ path: `${output}/${scenario}-failure.png`, fullPage: true }).catch(() => {});
      await writeFile(`${output}/${scenario}-failure.json`, JSON.stringify({ scenario, message: error.message,
        body: await page?.locator('body').innerText().catch(() => ''), generatedTexts,
        entryOperations, imageOperations, errors, unexpected, external, nodeExternal }, null, 2));
      throw error;
    } finally {
      await context.close(); allowedOrigins.delete(origin); server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  }
  assert.deepEqual(await protectedHashes(), protectedBefore);
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, reports,
    protectedFilesUnchanged: true, protectedFiles }, null, 2));
  console.log(JSON.stringify({ output, passed: true, reports }));
} finally {
  globalThis.fetch = nativeFetch; await browser?.close();
  assert.deepEqual(await protectedHashes(), protectedBefore, 'failure cleanup must leave real caches unchanged');
}
