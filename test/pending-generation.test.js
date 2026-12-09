import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingGeneration, loadPendingGeneration, storePendingGeneration,
  removePendingGeneration, pendingGenerationMatches, pinPendingOpeningLevel, replacePendingOpening } from '../src/pending-generation.js';
import { createPendingAction, pendingActionMatches, pendingActionBaseKey, pendingActionIdentityKey,
  storePendingAction, loadPendingAction } from '../src/pending-action.js';

const KEY = 'backrooms-pending-generations-v1';
const storage = () => {
  const data = new Map();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};
const base = () => ({ runId: 'isolated-run', turnCount: 2, levelTurn: 1,
  currentLevel: { slug: 'level-fixture', loreSource: { entries: [{ text: '来源原句' }] } },
  currentScene: { narrative: '上一行动的已保存正文。', visualContinuity: { position: '原地' } },
  player: { hp: 95, energy: 80 }, inventory: [{ name: '杏仁水', qty: 1 }],
  characterMemories: [{ id: 'M1', text: '原有往事' }], history: [{ action: '旧动作' }],
  gameMeters: { exposure: 3 }, unknownFutureState: { keep: 1 } });
const candidate = save => ({ ...structuredClone(save), turnCount: 3, levelTurn: 2,
  currentScene: { narrative: '明确的测试正文替身，不是文学验收结果。', sceneImages: [] } });

test('开局在complete前也保留原op；刷新读取不需要候选或指定随机层级', () => {
  const store = storage(); const record = createPendingGeneration('start', null, 'original-opening');
  assert.equal(storePendingGeneration(record, store), true);
  const restored = loadPendingGeneration('start', null, store);
  assert.equal(restored.operationId, 'original-opening'); assert.equal(restored.candidate, undefined);
  assert.equal(restored.levelSlug, undefined); assert.equal(restored.input, undefined);
  assert.equal(pendingGenerationMatches(restored, 'start', base()), true, '旧存档只是开局失败时的回滚目标，不是重新抽层权限');
});

test('普通行动先保留原action+op，失去complete后刷新仍为同一请求', () => {
  const store = storage(); const save = base(); const original = structuredClone(save);
  const record = createPendingGeneration('action', save, 'original-action', { action: '观察墙面' });
  assert.equal(storePendingGeneration(record, store), true);
  assert.deepEqual(loadPendingGeneration('action', structuredClone(save), store), record);
  assert.equal(pendingGenerationMatches(record, 'action', save, '触摸墙面'), false);
  assert.deepEqual(save, original); assert.equal(record.candidate, undefined); assert.equal(record.input, undefined);
});

test('完整开局候选仅更新同一op，图失败后可读取原候选而不重写正文', () => {
  const store = storage(); const intent = createPendingGeneration('start', null, 'same-start');
  storePendingGeneration(intent, store);
  const completed = { ...intent, candidate: candidate(base()) };
  assert.equal(storePendingGeneration(completed, store), true);
  assert.deepEqual(loadPendingGeneration('start', null, store), completed);
  assert.equal(storePendingGeneration(createPendingGeneration('start', null, 'quota-reset-attempt'), store), false);
  assert.equal(loadPendingGeneration('start', null, store).operationId, 'same-start');
});

test('候选层级随原开局保存；不能换层或换掉已暂存的同一正文', () => {
  const store = storage(); const original = base();
  const intent = createPendingGeneration('start', original, 'same-start');
  const opening = pinPendingOpeningLevel(intent, { slug: 'level-c-868', title: '海上漫步' });
  assert.equal(storePendingGeneration(opening, store), true);
  assert.equal(loadPendingGeneration('start', original, store).openingLevel.title, '海上漫步');
  assert.throws(() => pinPendingOpeningLevel(opening, { slug: 'level-c-770' }), { code: 'OPENING_LEVEL_MISMATCH' });
  const completed = { ...opening, candidate: { ...candidate(original), currentLevel: { slug: 'level-c-868' } } };
  assert.equal(storePendingGeneration(completed, store), true);
  const changed = structuredClone(completed); changed.candidate.currentScene.narrative = '另一个正文。';
  assert.equal(storePendingGeneration(changed, store), false);
  assert.deepEqual(loadPendingGeneration('start', original, store), completed);
  assert.equal(original.currentLevel.slug, 'level-fixture');
});

test('只有明确移除原op之后才可以创建新随机开局，不能误删其他op', () => {
  const store = storage(); const first = createPendingGeneration('start', null, 'first');
  const second = createPendingGeneration('start', null, 'second'); storePendingGeneration(first, store);
  assert.equal(removePendingGeneration(second, store), false); assert.equal(storePendingGeneration(second, store), false);
  assert.equal(removePendingGeneration(first, store), true); assert.equal(storePendingGeneration(second, store), true);
  assert.equal(loadPendingGeneration('start', null, store).operationId, 'second');
});

test('明确放弃开局时以一次写入替换暂存，失败时不会丢掉旧候选或行动', () => {
  const store = storage(); const save = base();
  const first = pinPendingOpeningLevel(createPendingGeneration('start', save, 'first'), { slug: 'level-922' });
  const next = createPendingGeneration('start', save, 'second');
  const action = createPendingGeneration('action', save, 'keep-action', { action: '观察' });
  storePendingGeneration(first, store); storePendingGeneration(action, store);
  const bytes = store.getItem(KEY);
  const noSpace = { getItem: store.getItem, setItem: () => { throw new Error('quota'); } };
  assert.equal(replacePendingOpening(first, next, noSpace), false);
  assert.equal(store.getItem(KEY), bytes);
  assert.equal(replacePendingOpening({ ...first, operationId: 'other-tab' }, next, store), false);
  assert.equal(replacePendingOpening(first, next, store), true);
  assert.deepEqual(loadPendingGeneration('start', save, store), next);
  assert.deepEqual(loadPendingGeneration('action', save, store), action);
  assert.equal(replacePendingOpening(first, createPendingGeneration('start', save, 'stale-click'), store), false);
});

test('人物往事、来源、历史、位置、计量和未知字段变化均hold原op，不当作没有记录', () => {
  const save = base(); const store = storage();
  const record = createPendingGeneration('action', save, 'must-not-reset', { action: '观察' });
  storePendingGeneration(record, store); const before = store.getItem(KEY);
  const changes = [s => s.characterMemories[0].text = '新往事', s => s.currentLevel.loreSource.entries[0].text = '改源',
    s => s.history[0].action = '改旧动作', s => s.currentScene.visualContinuity.position = '别处',
    s => s.gameMeters.exposure++, s => s.unknownFutureState.keep++, s => s.player.hp--, s => s.inventory[0].qty++];
  for (const change of changes) {
    const changed = structuredClone(save); change(changed);
    assert.throws(() => loadPendingGeneration('action', changed, store), /原始进度已发生变化/u);
    assert.equal(loadPendingGeneration('action', changed, store, { allowChangedBase: true }).operationId, record.operationId);
  }
  assert.equal(store.getItem(KEY), before);
});

test('介绍/时间/key顺序不改新指纹；不同run和真正下一回合不会串账', () => {
  const save = base(); const record = createPendingGeneration('action', save, 'kept', { action: '观察' });
  const changed = structuredClone(save); changed.lastSavedAt = 'new';
  changed.currentLevel.levelIntro = ['展示介绍']; changed.currentScene.levelIntroVersion = 99;
  assert.equal(pendingGenerationMatches(record, 'action', Object.fromEntries(Object.entries(changed).reverse())), true);
  const store = storage(); storePendingGeneration(record, store);
  assert.equal(loadPendingGeneration('action', { ...save, runId: 'other' }, store), null);
  assert.equal(loadPendingGeneration('action', { ...save, turnCount: 3 }, store), null);
});

test('存储坏/不可写时，先暂存后请求的调用方不能发起模型，也不覆写坏数据', async () => {
  const save = base(); const record = createPendingGeneration('action', save, 'blocked', { action: '观察' });
  const broken = { getItem: () => '{broken', setItem: () => assert.fail('must preserve corrupt bytes') };
  const unwritable = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  let providerCalls = 0;
  for (const store of [broken, unwritable]) {
    if (storePendingGeneration(record, store)) providerCalls++;
  }
  assert.equal(providerCalls, 0);
  assert.throws(() => loadPendingGeneration('action', save, broken), /已停止新请求/u);
});

test('候选大写入失败不破坏先前小型intent，刷新仍可同op取回服务端结果', () => {
  const store = storage(); const intent = createPendingGeneration('start', null, 'durable-small-intent');
  storePendingGeneration(intent, store); const original = store.getItem(KEY);
  const quota = { getItem: store.getItem, setItem: () => { throw new Error('quota'); } };
  assert.equal(storePendingGeneration({ ...intent, candidate: candidate(base()) }, quota), false);
  assert.equal(store.getItem(KEY), original);
  assert.equal(loadPendingGeneration('start', null, store).operationId, intent.operationId);
});

test('保留无关未知旧记录，不覆盖或删除另一个run的原暂存', () => {
  const store = storage(); const foreign = { version: 99, original: 'must be retained' };
  store.setItem(KEY, JSON.stringify({ version: 1, entries: { unknown: foreign } }));
  const record = createPendingGeneration('action', base(), 'known', { action: '观察' });
  assert.equal(storePendingGeneration(record, store), true); removePendingGeneration(record, store);
  assert.deepEqual(JSON.parse(store.getItem(KEY)).entries.unknown, foreign);
});

test('部署版v1候选和entry原key仍可读取，同基线沿用原op而不升级成新预算', () => {
  const save = base(); const store = storage(); const legacy = {
    version: 1, baseKey: pendingActionBaseKey(save), action: '观察', operationId: 'old-v1-used-budget',
    createdAt: '2026-10-17T00:00:00.000Z', candidate: candidate(save),
  };
  assert.equal(pendingActionMatches(legacy, save, '观察'), true);
  storePendingAction(legacy, store); assert.equal(loadPendingAction(save, '观察', store).operationId, legacy.operationId);
  const intent = createPendingGeneration('action', save, loadPendingAction(save, undefined, store).operationId, { action: legacy.action });
  assert.equal(intent.operationId, legacy.operationId);
  assert.equal(storePendingGeneration(intent, store), true);
  assert.notEqual(pendingActionIdentityKey(save), pendingActionBaseKey(save));
  const modern = createPendingAction(save, '观察', candidate(save), 'new-v2');
  assert.equal(modern.version, 2); assert.equal(modern.baseKey, pendingActionIdentityKey(save));
});

test('旧v1同槽候选发生真实来源/往事变化则明确hold，记录原字节和旧op保留', () => {
  const save = base(); const store = storage(); const legacy = { version: 1, baseKey: pendingActionBaseKey(save),
    action: '观察', operationId: 'closed-old-case', createdAt: 'old', candidate: candidate(save) };
  storePendingAction(legacy, store); const before = new Map(store.data);
  const changed = structuredClone(save); changed.characterMemories[0].text = '另一往事';
  assert.throws(() => loadPendingAction(changed, undefined, store), /原行动候选/u);
  assert.deepEqual(store.data, before);
});
