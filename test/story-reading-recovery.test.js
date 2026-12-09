import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRetainedStoryReading } from '../src/story-reading.js';
import { loadSave, storeLevelStay } from '../src/gameState.js';

test('找回终稿只发读取请求，忽略另一操作、另一层级和不完整回应', async () => {
  const operationId = 'lost-finish';
  const state = { currentLevel: { slug: 'level-11' }, action: '站着观察' };
  const binding = { kind: 'continue', operationId, levelSlug: 'level-11' };
  const reading = { version: 1, ...binding, level: { slug: 'level-11', title: '城市' },
    mode: 'best-draft', narrative: '这是用来验证断线恢复的原稿。', attempts: 6, reason: '仅供阅读', sourceUrl: '', references: [] };
  const { levelSlug, ...expected } = reading;
  const fetchWith = (payload, status = 200) => async (url, init) => {
    assert.equal(url, '/api/story/reading');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers['X-Generation-Operation'], operationId);
    assert.deepEqual(JSON.parse(init.body), { kind: 'continue', state });
    return status === 204 ? new Response(null, { status }) : Response.json(payload, { status });
  };
  assert.deepEqual(await fetchRetainedStoryReading(binding, { state, fetchImpl: fetchWith({ reading }) }), expected);
  for (const wrong of [{ ...reading, operationId: 'another' }, { ...reading, level: { slug: 'level-0', title: '另一个层级' } }]) {
    assert.equal(await fetchRetainedStoryReading(binding, { state, fetchImpl: fetchWith({ reading: wrong }) }), null);
  }
  assert.equal(await fetchRetainedStoryReading(binding, { state, fetchImpl: fetchWith(null, 204) }), null);
  assert.equal(await fetchRetainedStoryReading(binding, { state, fetchImpl: fetchWith({ reading, player: {} }) }), null);
});

test('留在原层只写放弃转层和保存时间，其他页更新后不能用旧进度覆盖', () => {
  const stored = { runId: 'run', currentLevel: { slug: 'level-11' }, turnCount: 8,
    player: { hp: 59 }, pendingTransition: { toLevel: { slug: 'level-0' } }, unknownLegacyKey: 1 };
  let saved = JSON.stringify(stored);
  let writes = 0;
  const browser = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => saved, setItem: (_key, value) => { writes++; saved = value; } } };
  try {
    const shown = loadSave();
    const newer = { ...stored, lastSavedAt: '2026-11-29T00:00:00Z', player: { hp: 64 } };
    saved = JSON.stringify(newer);
    assert.equal(storeLevelStay(shown), null);
    assert.equal(writes, 0);
    assert.deepEqual(JSON.parse(saved), newer);
    assert.equal(storeLevelStay(loadSave()).pendingTransition, null);
    assert.equal(writes, 1);
    const { lastSavedAt, ...body } = JSON.parse(saved);
    assert.ok(Number.isFinite(Date.parse(lastSavedAt)));
    assert.deepEqual(body, { ...stored, player: newer.player, pendingTransition: null });
  } finally {
    if (browser === undefined) delete globalThis.window;
    else globalThis.window = browser;
  }
});
