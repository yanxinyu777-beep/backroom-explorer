// Isolated state-flow fixture, NOT a literary/image acceptance. Never opens
// the player's profile or invokes an external source/text/image/review model.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';
import { continueStoryStreaming } from '../server/story.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, SCENE_IMAGE_QUALITY_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

const data = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
const raw = data.entries.find(({ level }) => level.slug === 'level-c-770').level;
const level = { ...raw, ...buildSourceLevelIntro(raw), gallery: [] };
const staleRoute = '贴着走廊推进到可回撤处';
const playableText = process.argv.includes('--playable-text');
const images = (scene) => [0, 1, 2].map((index) => ({ id: `fixture-${index}`, source: 'generated', url: `/fixture-image/${index}`,
  promptSlot:index, assetHash:String(index+1).repeat(64), qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityScore: 100,
  semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'fixture-binding',
  finalTextDigest: 'fixture-text', finalTextFingerprint: sceneTextFingerprint(scene) }));
const beforeScene = { narrative: '这是隔离流程的原始测试正文，不是模型生成，不作文学或图像质量验收。'.repeat(30),
  suggestedActions: ['找食物', staleRoute], textContractVersion: SCENE_TEXT_CONTRACT_VERSION, effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } };
beforeScene.sceneImages = images(beforeScene);
const save = { runId: 'isolated-action-stage', currentLevel: level, currentScene: beforeScene, turnCount: 0, levelTurn: 0,
  player: { hp: 100, sanity: 100, energy: 80, hydration: 100 }, inventory: [], logs: [], history: [] };
const nextScene = { narrative: '这是隔离流程中新一回合的测试正文，只用于检查等待、刷新和一次性提交，不作文学验收。'.repeat(30),
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, suggestedActions: ['观察房间'], sceneImages: [],
  effects: { hp: 0, sanity: 0, energy: -2, hydration: 0 }, inventoryChanges: [], timeAdvanceMinutes: 2 };
const hash = text => createHash('sha256').update(text).digest('hex');
nextScene.textQuality = { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
  sourceReview: { completed: true, progressReviewCompleted: true,
    narrativeSha256: hash(nextScene.narrative), sourceSha256: hash('synthetic source, not literary approval') } };
let textRequests = 0; const textOperations = []; const imageOperations = []; const refusedOperations = []; let imageReady = false;
const server = createApp({ services: { getLevelData: async () => level,
  continueStoryStreaming: async (body, emit, options) => {
    if (body.action === staleRoute) return continueStoryStreaming(body, emit, { ...options, refreshLevel: false,
      levelLoader: async () => level, sceneGenerator: async () => assert.fail('Unverified corridor reached the writer') });
    textRequests++; assert.equal(body.action, '找食物');
    const outputScene = playableText ? { ...nextScene, generationOperationId: options.generationOperationId,
      textQuality: { passed: false, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION }, playableText: { version: 1, mode: 'budget-best',
        kind: 'continue', operationId: options.generationOperationId, levelSlug: level.slug, narrativeSha256: hash(nextScene.narrative) } } : nextScene;
    const turnId = 'fixture-turn'; emit('narrative', { turnId, scene: outputScene }); emit('complete', { turnId, scene: outputScene }); },
} }).listen(0, '127.0.0.1');
await once(server, 'listening'); const base = `http://127.0.0.1:${server.address().port}`;
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-${playableText ? 'playable-' : ''}action-stage-ui`; await mkdir(output, { recursive: true });
let browser;
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => { if (!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1', JSON.stringify(value)); }, save);
  await page.route('**/*', async (route) => {
    const request = route.request(); const url = request.url(); assert.ok(url.startsWith(`${base}/`), 'No external HTTP in fixture');
    if (url.includes('/fixture-image/')) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#eeeeee"/></svg>' });
    if (url.includes('/api/story/continue/stream')) (request.postDataJSON()?.action === staleRoute ? refusedOperations : textOperations)
      .push(request.headers()['x-generation-operation']);
    if (url.includes('/api/images/regenerate-scene')) {
      imageOperations.push(request.headers()['x-generation-operation']); const body = request.postDataJSON();
      if (!imageReady) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'image_review_unavailable', retryable: false, detail: '隔离测试：复核暂未完成' }) });
      assert.equal(body.previousLevelSlug, level.slug); assert.equal(body.previousScene.narrative, beforeScene.narrative);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sceneImages: images(body.currentScene) }) });
    }
    await route.continue();
  });
  await page.goto(base); await page.getByRole('button', { name: '继续游戏', exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).waitFor();
  const originalSave = await page.evaluate(() => localStorage.getItem('backrooms-save-v1'));
  await page.locator('#action-input').fill(staleRoute);
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '当前场景还没有确认这条路线' }).waitFor();
  assert.equal(await page.locator('#action-input').isEditable(), true);
  assert.equal(await page.locator('#action-input').inputValue(), staleRoute);
  assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), originalSave);
  assert.equal(refusedOperations.length, 1); assert.equal(textRequests, 0); assert.equal(imageOperations.length, 0);
  await page.locator('#action-input').fill('找食物'); await page.getByRole('button', { name: '确定', exact: true }).click();
  await page.getByRole('button', { name: '继续完成本次行动', exact: true }).waitFor();
  assert.equal(textRequests, 1); let stored = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
  assert.equal(stored.turnCount, 0); assert.equal(stored.player.energy, 80); assert.equal(stored.currentScene.narrative, beforeScene.narrative);
  assert.equal(await page.locator('#action-input').isDisabled(), true);
  await page.reload(); await page.getByRole('button', { name: '继续游戏', exact: true }).click();
  await page.getByRole('button', { name: '继续完成本次行动', exact: true }).waitFor();
  assert.equal(textRequests, 1); imageReady = true;
  await page.getByRole('button', { name: '继续完成本次行动', exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).waitFor();
  stored = JSON.parse(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')));
  assert.equal(stored.turnCount, 1); assert.equal(stored.player.energy, 78); assert.equal(stored.currentScene.narrative, nextScene.narrative);
  assert.equal(stored.currentScene.sceneImages.length, 3); assert.equal(textRequests, 1);
  if (playableText) {
    assert.equal(stored.currentScene.playableText.kind, 'continue');
    assert.equal(stored.currentScene.textQuality.passed, false);
    assert.equal(await page.getByRole('region', { name: '本轮最佳稿' }).count(), 0);
  }
  assert.equal(imageOperations.length, 2); assert.equal(new Set([...textOperations, ...imageOperations]).size, 1);
  assert.deepEqual(errors, []); await page.screenshot({ path: `${output}/complete-desktop.png`, fullPage: true });
  const report = { output, passed: true, playableText, rejectedStaleRouteNoGeneration: true, rejectedActionImmediatelyEditable: true,
    textRequests, imageRequests: imageOperations.length, sameOperation: true,
    refreshResumedOnlyImages: true, finalTurn: stored.turnCount, finalEnergy: stored.player.energy,
    originalProgressRetainedWhilePending: true, sceneImages: 3, realModelCalls: 0, externalCalls: 0,
    note: 'Synthetic UI state-flow fixture; not generated prose/image acceptance.' };
  await writeFile(`${output}/verification.json`, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} finally { await browser?.close(); server.closeIdleConnections?.(); await new Promise((resolve) => server.close(resolve)); }
