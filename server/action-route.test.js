import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extractLoreSource } from './lore-source.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { continueStory, continueStoryStreaming, resolveTurnMechanics } from './story.js';
import { createApp } from './index.js';
import { createGenerationLedger } from './generation-ledger.js';
import { createStoryCompletionStore } from './retained-story-completions.js';
import { WEB_BEST_DRAFT_LIMITS } from './generation-budget.js';

const archiveRoot = new URL('../data/primary-source-archive-v1/level-c-770/', import.meta.url);
const replayFile = new URL('../artifacts/text-validation/replay-2026-11-29T14-42-28-794Z-level-c-770-3d27eba4-43a2-4256-87a2-1753083010df.json', import.meta.url);
const sourceFile = new URL('d34472a246f7d76fd916a87d0bd0bb1ee422f04b3ebbc729ed36a4952c1b09ad.json', archiveRoot);
const loadJson = async url => JSON.parse(await readFile(url, 'utf8'));

test('C-770 真实失败行动同原档回放：不把旧提示的走廊写成已发生；两种入口零模型、零消耗', async () => {
  const [archive, replay] = await Promise.all([loadJson(sourceFile), loadJson(replayFile)]);
  assert.equal(replay.actionText, '贴着走廊推进到可回撤处');
  const level = normalizeRuntimeLevel(archive.level);
  const state = { runId: 'route-test-run', currentLevel: level, currentScene: { temporaryAnchor: '洗手台' },
    gameMeters: { evidence: 2, fatigue: 7 }, turnCount: 2, levelTurn: 2, player: { hp: 84, energy: 73 },
    inventory: [], action: replay.actionText };
  const base = structuredClone(state);
  const settled = resolveTurnMechanics({ level, context: { isContinuation: true, previousAnchor: '洗手台' },
    actionText: state.action, prevMeters: state.gameMeters, levelTurn: 2 });
  assert.equal(settled.actionResolution.failureCode, 'route_target_unverified');
  assert.equal(settled.actionResolution.actionKind, 'traverse');
  assert.equal(settled.actionResolution.target, '走廊');
  assert.deepEqual(settled.updatedMeters, state.gameMeters);
  assert.deepEqual(settled.turnEvents, []);
  const card = buildSceneCardFromContext({ level, actionText: '检查洗手台',
    context: { isContinuation: true, previousAnchor: '走廊' }, turnContract: { primaryAnchor: '走廊', pathObjects: ['走廊'] } });
  assert.doesNotMatch(card.choiceSeeds.map(({ label }) => label).join('|'), /走廊|周围路线|(?:所连|相连)区域/u);

  let writers = 0, sourceLoads = 0;
  const settings = { levelLoader: async () => { sourceLoads++; return level; },
    sceneGenerator: async () => { writers++; throw new Error('Route refusal must not call the writer'); } };
  const workingDirectory = await mkdtemp(path.join(tmpdir(), 'backroom-route-refusal-'));
  const ledger = createGenerationLedger(path.join(workingDirectory, 'generation-ledger.json'));
  const app = createApp({ serveWeb: false, newOperationLimits: WEB_BEST_DRAFT_LIMITS,
    generationLedger: ledger, storyCompletionStore: createStoryCompletionStore({ directory: path.join(workingDirectory, 'result') }),
    logger: { log() {}, warn() {}, error() {} }, services: {
      continueStory: (body, opts) => continueStory(body, { ...opts, ...settings }),
      continueStoryStreaming: (body, emit, opts) => continueStoryStreaming(body, emit, { ...opts, ...settings }),
    } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    for (const stream of [false, true]) {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const response = await fetch(`${origin}/api/story/continue${stream ? '/stream' : ''}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': stream ? 'route-sse' : 'route-json' },
        body: JSON.stringify(state) });
      if (!stream) {
        assert.equal(response.status, 422);
        const result = await response.json();
        assert.equal(result.error, 'action_route_unsupported');
        assert.equal(result.retryable, false);
        assert.match(result.detail, /未移动.*未调用模型/u);
      } else {
        const events = await response.text();
        assert.match(events, /event: error\s+data:.*"error":"action_route_unsupported"/u);
        assert.doesNotMatch(events, /event: (?:complete|narrative|images|meta)/u);
      }
    }
    assert.equal(writers, 0);
    assert.equal(sourceLoads, 0, 'verified current snapshot needs no source or detached refresh');
    for (const operation of ledger.load()) assert.ok(Object.values(operation.used).every(count => count === 0));
    assert.deepEqual(state, base);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('有当前路线才生成移动选项，穿行、靠近和原地观察仍可分别执行', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><p>这是一间大厅，走廊连接另一片相邻区域，墙上有荧光灯。</p><p>铁门被封死，无法通过。远处另有一条栈桥。</p></div>', { url: 'https://example.com/level-route-fixture' });
  const level = { slug: 'level-route-fixture', loreSource };
  const card = (actionText) => buildSceneCardFromContext({ level, actionText, context: { isContinuation: true } });
  const choice = card('看看荧光灯').choiceSeeds.find(({ label }) => label === '沿走廊走几步');
  assert.ok(choice);
  assert.equal(card(choice.label).actionResolution.authorized, true);
  assert.equal(card('顺着走廊推进到可回撤处').actionResolution.authorized, true);
  assert.equal(card('往前走').actionResolution.authorized, true);
  assert.match(card('往前走').result, /仍在原有场景/u);
  assert.match(card('往前走两步').result, /仍在原有场景/u);
  assert.equal(card('走进一片盐沼').actionResolution.failureCode, 'route_target_unverified');
  assert.equal(card('穿过封死的铁门').actionResolution.failureCode, 'route_target_unverified');
  assert.equal(card('沿栈桥走几步').actionResolution.failureCode, 'route_target_unverified');
  assert.equal(card('观察荧光灯').actionResolution.authorized, true);
});
