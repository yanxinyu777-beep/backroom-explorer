import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../index.js';
import { currentGenerationBudget, WEB_BEST_DRAFT_LIMITS } from '../generation-budget.js';
import { config } from '../config.js';
import { buildStableGeneratedPromptSpecs } from '../backrooms.js';
import { sceneTextFingerprint } from '../../src/content-contract.js';

const narrative = '眼前的白色瓷砖映着顶上的灯光。' + '隔离版程序夹具，不代表真实文学或像素验收。'.repeat(35);
const level = { slug: 'level-c-9081', title: '独立配图夹具', label: '独立配图夹具',
  url: 'https://fixture.invalid/level-c-9081', summary: ['白色瓷砖房间，灯光从顶上照下来。'], blocks: [], images: [] };
const makeScene = (kind, id) => ({ narrative, situation: '顶灯照着白色瓷砖。', statusText: '留在当前房间。',
  sceneTitle: '白色瓷砖房间', actionText: '原地观察', sourceScope: null,
  sceneImages: [], textQuality: { passed: false }, generationOperationId: id, imageGenerationOperationId: id,
  playableText: { version: 1, mode: 'budget-best', kind, operationId: id, levelSlug: level.slug,
    narrativeSha256: createHash('sha256').update(narrative).digest('hex') } });

test('未带终审凭据的可玩正文仍经原图文投影；前置替换正文、来源、场景时钟和身份均拒绝入绘', async t => {
  let builds = 0;
  let replays = 0;
  const runId = 'isolated-playable-image-turn';
  const planned = new Map();
  const server = createApp({ playableTextEnabled: true, newOperationLimits: WEB_BEST_DRAFT_LIMITS,
    runtimeConfig: { ...config, rateLimit: { ...config.rateLimit, max: 60 } },
    logger: { error() {} }, serveWeb: false, services: {
      startRun: async options => ({ currentLevel: level, currentScene: makeScene('start', options.generationOperationId),
        runId, turnCount: 0, levelTurn: 0 }),
      continueStory: async (_state, options) => ({ scene: makeScene('continue', options.generationOperationId),
        imageContext: { currentLevel: level, runId, turnCount: 1, levelTurn: 1 } }),
      enterPendingTransition: async (_state, options) => ({ currentLevel: level,
        currentScene: makeScene('transition', options.generationOperationId), runId, turnCount: 4, levelTurn: 0 }),
      buildSceneImages: async (sourceLevel, options) => {
        builds++;
        assert.deepEqual(sourceLevel, level);
        assert.equal(options.narrative, narrative);
        assert.equal(options.actionText, '原地观察');
        assert.equal(options.previousScene, null);
        assert.equal(options.visualContinuity, undefined);
        assert.deepEqual(currentGenerationBudget().used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
        const result = buildStableGeneratedPromptSpecs(sourceLevel, { ...options, action: options.actionText });
        assert.equal(result.length, 3);
        for (const { visualSpec } of result) assert.equal(visualSpec.semanticContract.finalTextFingerprint,
          sceneTextFingerprint(planned.get(options.operationId).currentScene));
        // Verify authority only; an HTTP fixture never manufactures pixels or certificates.
        return [];
      },
      replayRetainedSceneImages: async () => { replays++; return null; },
    } }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, id, payload, extra = {}) => fetch(base + url, { method: 'POST',
    body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': id, ...extra } });
  const headers = { 'X-Require-Existing-Generation': '1' };
  const previousLevel = { slug: 'level-9082' };
  const original = { runId, currentLevel: previousLevel, currentScene: {}, turnCount: 4,
    pendingTransition: { version: 2, awaitingEntry: true, fromLevel: previousLevel, toLevel: level } };

  for (const kind of ['start', 'continue', 'transition']) {
    const id = `playable-image-${kind}`;
    const generated = kind === 'start'
      ? await fetch(base + '/api/session/start', { headers: { 'X-Generation-Operation': id } })
      : await post(`/api/story/${kind}`, id, { ...original, action: '原地观察' });
    const result = await generated.json();
    assert.equal(generated.status, 200, JSON.stringify(result));
    const complete = kind === 'continue' ? { ...result.imageContext, currentScene: result.scene } : result;
    assert.equal(complete.currentScene.textQuality.passed, false);
    assert.equal(Object.hasOwn(complete.currentScene.textQuality, 'sourceReview'), false);
    const candidate = { ...complete, actionText: '原地观察' };
    planned.set(id, candidate);
    const { currentScene: scene } = candidate;
    const { playableText: _, ...missingMarker } = scene;
    const verifiedOnly = await post('/api/images/regenerate-scene', id, {
      ...candidate, currentLevel: { ...level, title: '客户端替换资料', imageNames: ['未经证实'] },
      visualContinuity: { hallucinated: true }, previousLevelSlug: level.slug, previousScene: { custom: '不可信旧景' },
    }, headers);
    const outcome = await verifiedOnly.json();
    assert.equal(verifiedOnly.status, 200, JSON.stringify(outcome));
    assert.deepEqual(outcome, { sceneImages: [] });
    const expectedBuilds = builds;
    for (const tampered of [
      { ...candidate, runId: 'other-run' },
      { ...candidate, turnCount: candidate.turnCount + 1 },
      { ...candidate, levelTurn: candidate.levelTurn + 1 },
      { ...candidate, currentLevel: previousLevel },
      { ...candidate, actionText: '进入陌生的走廊' },
      { ...candidate, currentScene: missingMarker },
      { ...candidate, currentScene: { ...scene, narrative: narrative + '虚构的走廊。' } },
      { ...candidate, currentScene: { ...scene, sourceScope: { location: '不在原现场' } } },
      { ...candidate, currentScene: { ...scene, imagePrompts: ['添加陌生窗户'] } },
    ]) {
      const response = await post('/api/images/regenerate-scene', id, tampered, headers);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, 'image_playable_story_binding_invalid');
    }
    const legacy = await post('/api/images/quick-scene', id, candidate, headers);
    assert.equal(legacy.status, 409);
    assert.equal((await legacy.json()).error, 'image_playable_story_requires_regenerate');
    assert.equal(builds, expectedBuilds);
  }
  const forgedId = 'playable-image-no-server-record';
  const forged = await post('/api/images/regenerate-scene', forgedId,
    { runId, currentScene: makeScene('start', forgedId), currentLevel: level, turnCount: 0, levelTurn: 0 });
  assert.equal(forged.status, 409);
  assert.equal((await forged.json()).error, 'image_playable_story_binding_invalid');
  const readId = 'playable-image-continue';
  const read = planned.get(readId);
  const readHeaders = { ...headers, 'X-Read-Only-Generation-Result': '1' };
  const tamperedRead = await post('/api/images/regenerate-scene', readId,
    { ...read, currentScene: { ...read.currentScene, situation: '冒充原场景' } }, readHeaders);
  assert.equal(tamperedRead.status, 409);
  assert.equal((await tamperedRead.json()).error, 'image_playable_story_binding_invalid');
  assert.equal(replays, 0);
  const originalRead = await post('/api/images/regenerate-scene', readId, read, readHeaders);
  assert.equal(originalRead.status, 409);
  assert.equal((await originalRead.json()).error, 'image_retained_result_unavailable');
  assert.equal(builds, 3);
  assert.equal(replays, 1);
});
