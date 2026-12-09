import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { attachImages } from '../story.js';
import { createApp } from '../index.js';
import { loadConfig } from '../config.js';
import { buildStableGeneratedPromptSpecs } from '../backrooms.js';
import { extractLoreSource } from '../lore-source.js';
import { createInitialSourceScope } from '../source-turn-scope.js';

// Real loopback route wiring with no model, detector, asset or player-save
// access. Empty service results are not image approval or photo acceptance.
const logger = { error() {}, warn() {}, log() {} };
const runtimeConfig = loadConfig({ LLM_PROVIDER: 'spark-ultra',
  SPARK_API_PASSWORD: 'isolated-test-not-a-credential',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
  SPARK_MODEL: '4.0Ultra', STORY_RATE_LIMIT_MAX: '100' });
function fixture() {
  const level = { slug: 'level-background-wiring', label: 'Fixture', summary: [], blocks: [],
    loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1><h2>房间</h2>'
      + '<p>房间是进入层级后最先到达的地方。房间的墙面和地板均铺着白色瓷砖。</p>'
      + '<h2>浴室</h2><p>浴室的墙面和地板均铺着蓝色瓷砖。</p></div>',
    { url: 'https://source.invalid/level-background-wiring' }) };
  return { level, sourceScope: createInitialSourceScope(level) };
}
async function withServer(services, run) {
  const app = createApp({ runtimeConfig, logger, services, generationLedger: null });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally {
    server.closeIdleConnections?.();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

for (const route of ['quick-scene', 'regenerate-scene']) {
  test(`真实 HTTP ${route} 将已到 sourceScope 原样交给实际图片提示构建器`, async () => {
    const { level, sourceScope } = fixture(); let calls = 0;
    const currentScene = { sourceScope,
      narrative: '我站在房间中央。白色瓷砖映着白光。\n\n我记得过去公司的浴室，那里总有洗衣粉气味。' };
    await withServer({ buildSceneImages: async (selectedLevel, options) => {
      calls++; assert.deepEqual(selectedLevel, level); assert.deepEqual(options.sourceScope, sourceScope);
      assert.ok(options.signal instanceof AbortSignal);
      const specs = buildStableGeneratedPromptSpecs(selectedLevel, options);
      assert.equal(specs.length, 3);
      assert.doesNotMatch(specs.map(spec => spec.prompt + spec.visualSpec.evidenceText).join('\n'), /蓝色瓷砖/u);
      return [];
    } }, async base => {
      const response = await fetch(`${base}/api/images/${route}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentLevel: level, currentScene, runId: `isolated-${route}` }) });
      assert.equal(response.status, 200); assert.deepEqual(await response.json(), { sceneImages: [] });
    });
    assert.equal(calls, 1);
  });

  test(`真实 HTTP ${route} 不丢弃或偷偷修复过期 sourceScope`, async () => {
    const { level, sourceScope } = fixture(); const stale = { ...sourceScope, archiveHash: '0'.repeat(64) };
    let calls = 0;
    await withServer({ buildSceneImages: async (selectedLevel, options) => {
      calls++; assert.deepEqual(options.sourceScope, stale);
      return buildStableGeneratedPromptSpecs(selectedLevel, options);
    } }, async base => {
      const response = await fetch(`${base}/api/images/${route}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentLevel: level,
          currentScene: { sourceScope: stale, narrative: '我站在房间中央，白色墙面映着白光。' } }) });
      assert.equal(response.status, 409);
      const failure = await response.json();
      assert.equal(failure.error, 'image_source_scope_invalid'); assert.equal(failure.retryable, false);
      assert.doesNotMatch(failure.detail, /上游服务暂时不可用/u);
    });
    assert.equal(calls, 1);
  });
}

test('同步 attachImages 使用与网页相同的来源范围，未访问房间不进镜头', async () => {
  const {level, sourceScope} = fixture();
  const scene = {sourceScope, narrative:'我站在房间中央，白色瓷砖映着白光。', generationOperationId:'fixture-operation'};
  let captured;
  await attachImages(level, scene, 'fixture-run', 1, 1, '观察', async (received, options) => {
    captured = {options, specs:buildStableGeneratedPromptSpecs(received,options)}; return [];
  });
  assert.deepEqual(captured?.options.sourceScope,sourceScope);
  assert.equal(captured.options.operationId,scene.generationOperationId); assert.equal(captured.specs.length,3);
  assert.doesNotMatch(captured.specs.map(s=>s.prompt+' '+s.visualSpec.evidenceText).join('\n'),/蓝色瓷砖/u);
});
