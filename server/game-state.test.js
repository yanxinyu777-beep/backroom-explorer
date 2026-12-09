import assert from 'node:assert/strict';
import test from 'node:test';

import { applyTurn, canResolvePendingTransition, resolvePendingTransition, hasCurrentSceneTextApproval,
  loadSave, storeSave, clearSave } from '../src/gameState.js';
import { STORAGE_KEYS } from '../src/content.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  sceneTextFingerprint } from '../src/content-contract.js';

function makeSave() {
  return {
    runId: 'run-1',
    player: { hp: 100, sanity: 100, energy: 100, hydration: 100 },
    inventory: [], characterMemories: [],
    discovered: { entities: [], organizations: [], items: [] },
    elapsedMinutes: 0, history: [], logs: [], turnCount: 3, levelTurn: 5,
    currentLevel: { slug: 'level-a', title: 'Level A', label: 'Level A' },
    currentScene: { sceneTitle: '旧场景', narrative: '旧正文', suggestedActions: ['检查旧门缝'],
      sceneImages: [{ url: '/api/images/generated/old', source: 'generated', caption: '旧图' }] },
    visitedLevels: [{ slug: 'level-a', title: 'Level A', visits: 1 }],
    transitionWindow: { soft: 4, hard: 6 }, gameMeters: { exposure: 1 }, turnEvents: [], telemetry: { turns: [] },
  };
}

// Contract-shaped stubs test compatibility/atomic state only, not prose or
// image quality. No model, source, browser storage or network is used here.
function approved(scene) {
  const result = { ...scene, textContractVersion: SCENE_TEXT_CONTRACT_VERSION,
    textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
      sourceReview: { completed: true, progressReviewCompleted: true,
        narrativeSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64) } } };
  result.sceneImages = [0, 1, 2].map(id => ({ id: String(id), url:'/fixture/'+id, promptSlot:id, assetHash:String(id+1).repeat(64), qualityVerified: true,
    qualityVersion: SCENE_IMAGE_QUALITY_VERSION, visualReviewStatus: 'joint-reviewed',
    semanticReviewRequired: false, semanticContractDigest: 'route', finalTextDigest: 'text',
    finalTextFingerprint: sceneTextFingerprint(result) }));
  return result;
}

function makeTransitionResponse({ legacy = false } = {}) {
  const nextTransitionWindow = { soft: 3, hard: 5 };
  return {
    scene: { sceneTitle: '旧层结算', narrative: '旧层最后的护栏接缝向内缩了一厘米。',
      situation: '旧层正在失去参照。', statusText: '旧参照松动', suggestedActions: ['稳住护栏边缘'],
      sceneImages: [{ url: '/api/images/generated/old-turn', source: 'generated', caption: '旧层图' }],
      effects: { hp: 0, sanity: -1, energy: -1, hydration: 0 }, inventoryChanges: [], discoveries: {}, timeAdvanceMinutes: 1 },
    nextLevel: { level: { slug: 'level-b', title: 'Level B', label: 'Level B' }, awaitingEntry: true,
      transitionHint: '一条通往下一层的路径已确认。', nextTransitionWindow,
      ...(legacy ? { scene: approved({ sceneTitle: '新层开局', narrative: '新层的卵石街口正在被雾层分开。',
        situation: '卵石街口', statusText: '新空间', suggestedActions: ['检查卵石街口'],
        transitionHint: '已有经审校的目标正文元数据不应被覆盖。', effects: {} }) } : {}) },
    nextTransitionWindow, narrativeState: { phase: 'current' }, visualContinuity: { anchor: '当前护栏' },
    difficultyCurve: { pressure: 'medium' }, entityDirector: { threat: 'none' }, levelObjectives: ['确认当前参照'],
    gameMeters: { exposure: 0 }, turnEvents: [{ type: 'current' }],
  };
}

test('当前行动只保存bodyless待进入描述，不改已审正文/标题/状态/三图', () => {
  const save = makeSave(); const response = makeTransitionResponse();
  const before = structuredClone(save);
  const next = applyTurn(save, '沿护栏继续移动', response);
  assert.deepEqual(save, before);
  assert.equal(next.currentLevel.slug, 'level-a');
  assert.equal(next.currentScene, response.scene);
  assert.equal(next.currentScene.sceneType, undefined);
  assert.equal(next.currentScene.sceneTitle, '旧层结算');
  assert.deepEqual(next.currentScene.suggestedActions, ['稳住护栏边缘']);
  assert.deepEqual(next.currentScene.sceneImages, response.scene.sceneImages);
  assert.ok(next.recentImageIdentities.includes('/api/images/generated/old'));
  assert.deepEqual(next.pendingTransition, { version: 2, fromLevel: save.currentLevel,
    toLevel: response.nextLevel.level, awaitingEntry: true, transitionHint: response.nextLevel.transitionHint,
    nextTransitionWindow: { soft: 3, hard: 5 } });
  assert.equal(next.pendingTransition.nextScene, undefined);
  assert.equal(next.turnCount, 4); assert.equal(next.levelTurn, 6);
  assert.equal(next.player.sanity, 99); assert.equal(next.player.energy, 99);
  assert.equal(next.elapsedMinutes, 1);
  assert.deepEqual(next.transitionWindow, save.transitionWindow);
  assert.equal(resolvePendingTransition(next), next);
});

test('旧完整pending仅现行正文和三图凭据均通过才本地切换，不再修改其已审字段', () => {
  const response = makeTransitionResponse({ legacy: true });
  const pending = applyTurn(makeSave(), '沿护栏继续移动', response);
  const before = structuredClone(pending);
  assert.equal(canResolvePendingTransition(pending), true);
  const resolved = resolvePendingTransition(pending);
  assert.deepEqual(pending, before);
  assert.equal(resolved.currentLevel.slug, 'level-b');
  assert.deepEqual(resolved.currentScene, response.nextLevel.scene);
  assert.equal(resolved.currentScene.transitionHint, '已有经审校的目标正文元数据不应被覆盖。');
  assert.equal(resolved.levelTurn, 0); assert.equal(resolved.pendingTransition, null);
  assert.equal(resolved.turnCount, pending.turnCount);
  assert.deepEqual(resolved.player, pending.player); assert.deepEqual(resolved.inventory, pending.inventory);
  assert.deepEqual(resolved.history, pending.history); assert.deepEqual(resolved.logs, pending.logs);
  assert.deepEqual(resolved.transitionWindow, { soft: 3, hard: 5 });
  assert.equal(resolved.visitedLevels.some(entry => entry.slug === 'level-b'), true);
});

test('旧完整pending的文字版本/审校/三图任一过期都保留原数据，等待明确进入请求', () => {
  const pending = applyTurn(makeSave(), '沿护栏继续移动', makeTransitionResponse({ legacy: true }));
  const mutations = [
    scene => { scene.textContractVersion--; },
    scene => { scene.textQuality.validatorVersion = 'old'; },
    scene => { scene.textQuality.passed = false; },
    scene => { scene.textQuality.sourceReview.completed = false; },
    scene => { scene.textQuality.sourceReview.progressReviewCompleted = false; },
    scene => { delete scene.textQuality.sourceReview.narrativeSha256; },
    scene => { scene.sceneImages.pop(); },
    scene => { scene.sceneImages[0].qualityVersion = 'old'; },
    scene => { scene.narrative += '变更后的正文'; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(pending); mutate(value.pendingTransition.nextScene);
    const before = structuredClone(value);
    assert.equal(canResolvePendingTransition(value), false);
    assert.equal(resolvePendingTransition(value), value);
    assert.deepEqual(value, before);
    assert.ok(value.pendingTransition.nextScene);
  }
});

test('旧目的层记忆基线无效不会偷偷切层或改存档，走明确进入流程', () => {
  const pending = applyTurn(makeSave(), '沿护栏继续移动', makeTransitionResponse({ legacy: true }));
  pending.pendingTransition.nextScene.characterMemoryProposal = { version: 1,
    base: [{ id: 'M1', text: '我想起下班后回家。' }], additions: [] };
  assert.equal(canResolvePendingTransition(pending), false);
  assert.equal(resolvePendingTransition(pending), pending);
});

test('旧完整pending若属于不同起点，不能凭合格目标图文从另一层本地跳转', () => {
  const pending = applyTurn(makeSave(), '沿护栏继续移动', makeTransitionResponse({ legacy: true }));
  pending.pendingTransition.fromLevel = { slug: 'other-origin' };
  assert.equal(canResolvePendingTransition(pending), false);
  assert.equal(resolvePendingTransition(pending), pending);
});

test('目标目录暂空不撤销当前已完成行动，也不创建假的待进入层级', () => {
  const response = { ...makeTransitionResponse(), nextLevel: null, transitionUnavailable: true };
  const next = applyTurn(makeSave(), '沿护栏继续移动', response);
  assert.equal(next.currentScene, response.scene);
  assert.equal(next.pendingTransition, undefined);
  assert.equal(next.turnCount, 4); assert.equal(next.player.sanity, 99);
});

function withStoredBytes(raw, check) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const values = new Map(raw === undefined ? [] : [[STORAGE_KEYS.save, raw]]);
  const writes = []; const removals = [];
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { writes.push({ key, value }); values.set(key, value); },
    removeItem: key => { removals.push(key); values.delete(key); },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true,
    value: { localStorage, location: { origin: 'http://localhost.invalid' } } });
  try { return check({ values, writes, removals, localStorage }); }
  finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
}

test('全部层级统一保留旧正文与动作；命中过去抽象词也不清空，读取不写原存档字节', () => {
  const abstract = '边线参照、三枚没有对齐、结构腐坏、抽走依据、永久规则、窗口压短、外部叙事接口。';
  for (const slug of ['level-c-1025', 'level-c-770', 'level-37', 'level-c-1235', 'level-c-1388', 'level-0']) {
    const saved = makeSave(); saved.currentLevel.slug = slug;
    saved.currentScene = { ...saved.currentScene, textContractVersion: 2,
      narrative: `旧正文仍属于玩家：${abstract}`, situation: abstract, suggestedActions: ['继续检查旧参照'],
      actionFeedback: { summary: abstract }, impressionQuote: '  “原有引文与空格不应在读取时被修剪。”  ',
      providedSourceMaterial: [{ sourceRef: 'original-source', text: abstract }],
      textQuality: { passed: true, validatorVersion: 'legacy-validator' } };
    saved.logs = [{ type: 'scene', levelSlug: slug, scene: structuredClone(saved.currentScene) }];
    const raw = ` \n${JSON.stringify(saved, null, 3)}\n\t`;
    withStoredBytes(raw, ({ values, writes, removals }) => {
      const loaded = loadSave();
      assert.deepEqual(loaded.currentScene, saved.currentScene, slug);
      assert.deepEqual(loaded.logs, saved.logs, slug);
      assert.equal(loaded.currentScene.migrationError, undefined);
      assert.equal(hasCurrentSceneTextApproval(loaded.currentScene), false);
      assert.equal(loaded.currentScene.textContractVersion, 2);
      assert.equal(values.get(STORAGE_KEYS.save), raw);
      assert.deepEqual(writes, []); assert.deepEqual(removals, []);
    });
  }
});

test('短旧正文、缺旧动作、旧图及图库源数据原样保留，不补三图、不生造新合格凭据', () => {
  for (const sceneImages of [[], [{ url: '/old-only-one.png', source: 'wiki', zoom: 1.2 }],
    [{ url: 'https://old.example/a.jpg', source: 'scene' }, { url: 'https://old.example/a.jpg', source: 'scene' }],
    [{ url: '/1.png' }, { url: '/2.png' }, { url: '/3.png' }, { url: '/4.png' }],
    { originalInvalidImageData: '仍不可在读取时删除' }]) {
    const saved = makeSave();
    saved.currentLevel.gallery = [0, 1, 2].map(id => ({ source: 'wiki',
      rawUrl: `https://source.example/local--files/level-a/${id}.jpg`, attribution: `原作者${id}` }));
    saved.currentScene = { narrative: '冷。', suggestedActions: [], sceneImages,
      providedSourceMaterial: [{ sourceRef: 'archive-original', text: '原资料留存。' }] };
    const raw = JSON.stringify(saved);
    withStoredBytes(raw, ({ values, writes }) => {
      const loaded = loadSave();
      assert.deepEqual(loaded.currentScene, saved.currentScene);
      assert.deepEqual(loaded.currentLevel.gallery, saved.currentLevel.gallery);
      assert.equal(loaded.currentScene.textContractVersion, undefined);
      assert.equal(loaded.currentScene.textQuality, undefined);
      assert.equal(hasCurrentSceneTextApproval(loaded.currentScene), false);
      assert.equal(values.get(STORAGE_KEYS.save), raw); assert.deepEqual(writes, []);
    });
  }
});

test('旧pending目的层正文、配图、来源与往事原样保留，但不会在读取时冒充当前通过', () => {
  const saved = makeSave();
  saved.pendingTransition = { fromLevel: saved.currentLevel, toLevel: { slug: 'level-c-1025' },
    nextScene: { narrative: '边线参照没有消失。', situation: '窗口压短。', suggestedActions: ['检查原有栏杆'],
      textContractVersion: 1, textQuality: { passed: true, validatorVersion: 'old' },
      sceneImages: [{ url: '/old-destination.png', rawUrl: 'https://source.example/old.jpg', source: 'wiki' }],
      providedSourceMaterial: [{ sourceRef: 'archive-old', text: '旧来源正文。' }],
      characterMemoryProposal: { version: 1, base: [], additions: [] } } };
  const raw = `\n${JSON.stringify(saved, null, 2)}\n`;
  withStoredBytes(raw, ({ values, writes, removals }) => {
    const loaded = loadSave();
    assert.deepEqual(loaded.pendingTransition, saved.pendingTransition);
    assert.equal(hasCurrentSceneTextApproval(loaded.pendingTransition.nextScene), false);
    assert.equal(canResolvePendingTransition(loaded), false);
    assert.equal(resolvePendingTransition(loaded), loaded);
    assert.equal(values.get(STORAGE_KEYS.save), raw);
    assert.deepEqual(writes, []); assert.deepEqual(removals, []);
  });
});

test('损坏JSON和非对象输入读取不崩溃、不擦除、不重写；不完整对象仅作内存兼容', () => {
  for (const raw of ['{broken-json', '', 'null', '[]', '123', 'true', '"not-a-save"', undefined]) {
    withStoredBytes(raw, ({ values, writes, removals }) => {
      assert.equal(loadSave(), null);
      assert.equal(values.get(STORAGE_KEYS.save), raw);
      assert.deepEqual(writes, []); assert.deepEqual(removals, []);
    });
  }
  const raw = '{ "currentScene": null, "sourceArchive": {"keep":"raw"}, "logs": "legacy-invalid", "telemetry": 7 }';
  withStoredBytes(raw, ({ values, writes, removals, localStorage }) => {
    const loaded = loadSave();
    assert.equal(loaded.currentScene, null); assert.deepEqual(loaded.sourceArchive, { keep: 'raw' });
    assert.deepEqual(loaded.logs, []); assert.equal(hasCurrentSceneTextApproval(loaded.currentScene), false);
    assert.equal(values.get(STORAGE_KEYS.save), raw);
    assert.deepEqual(writes, []); assert.deepEqual(removals, []);
    localStorage.getItem = () => { throw new Error('read denied'); };
    assert.equal(loadSave(), null); assert.equal(values.get(STORAGE_KEYS.save), raw);
  });
});

test('内存兼容默认值不回写；只有显式storeSave或主动clearSave才操作正式存储', () => {
  const saved = makeSave(); delete saved.telemetry; delete saved.narrativeState;
  const raw = ` \n${JSON.stringify(saved)}\n`;
  withStoredBytes(raw, ({ values, writes, removals }) => {
    const loaded = loadSave();
    assert.ok(loaded.telemetry); assert.equal(loaded.narrativeState, null);
    assert.equal(values.get(STORAGE_KEYS.save), raw); assert.deepEqual(writes, []);
    loaded.currentScene.narrative += '内存副本';
    assert.equal(values.get(STORAGE_KEYS.save), raw);
    assert.equal(storeSave(loaded), true);
    assert.equal(writes.length, 1); assert.equal(writes[0].key, STORAGE_KEYS.save);
    assert.equal(values.get(STORAGE_KEYS.save), JSON.stringify(loaded));
    assert.deepEqual(removals, []);
    assert.equal(clearSave(), true); assert.deepEqual(removals, [STORAGE_KEYS.save]);
  });
});

test('旧存档缺少统计时间时，刷新不编造新开始时间或改变待进入操作的状态基线', () => {
  for (const telemetry of [undefined, { turns: 6 }, { startedAt: '2026-10-01T00:00:00.000Z', turns: 6 }]) {
    const saved = makeSave();
    if (telemetry === undefined) delete saved.telemetry;
    else saved.telemetry = telemetry;
    const raw = JSON.stringify(saved);
    withStoredBytes(raw, ({ values, writes }) => {
      const first = loadSave(); const second = loadSave();
      assert.deepEqual(first.telemetry, second.telemetry);
      assert.equal(first.telemetry.startedAt, telemetry?.startedAt ?? '');
      assert.equal(values.get(STORAGE_KEYS.save), raw); assert.deepEqual(writes, []);
    });
  }
});
