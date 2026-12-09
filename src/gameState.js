import { STORAGE_KEYS } from './content.js';
import { applyCharacterMemoryProposal } from './character-memory.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, hasCurrentImageCertificates, readPlayableSceneText } from './content-contract.js';

// Loading an old save is not a content-generation or review operation.
// Keep its prose, images, citations and pending destination exactly as saved;
// current approval checks decide whether an explicit new operation is needed.

function migrateSave(save) {
  if (!save || typeof save !== 'object' || Array.isArray(save)) {
    return null;
  }

  return {
    ...save,
    narrativeState: save.narrativeState ?? save.currentScene?.narrativeState ?? null,
    visualContinuity: save.visualContinuity ?? save.currentScene?.visualContinuity ?? null,
    difficultyCurve: save.difficultyCurve ?? save.currentScene?.difficultyCurve ?? null,
    entityDirector: save.entityDirector ?? null,
    levelObjectives: Array.isArray(save.levelObjectives) ? save.levelObjectives : [],
    telemetry: normalizeTelemetry(save.telemetry, save),
    logs: Array.isArray(save.logs) ? save.logs : [],
  };
}

function readJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function classifyActionForTelemetry(action = '') {
  if (/(跑|冲|跳|攻击|强行|撞|撬开|追)/u.test(action)) {
    return 'risky';
  }
  if (/(搜索|搜查|寻找|翻|检查|取物|摸索)/u.test(action)) {
    return 'search';
  }
  if (/(观察|记录|倾听|确认|侦察|探路|标记)/u.test(action)) {
    return 'scout';
  }
  if (/(休息|等待|躲|隐蔽|停下|睡)/u.test(action)) {
    return 'rest';
  }
  if (/(喝|饮|包扎|治疗|补充)/u.test(action)) {
    return 'heal';
  }
  return 'move';
}

export function createInitialTelemetry(seed = {}) {
  return {
    startedAt: new Date().toISOString(),
    runId: seed.runId ?? '',
    turns: 0,
    actionDistribution: {},
    textScores: { count: 0, total: 0, min: 100, max: 0 },
    levelDurations: seed.currentLevel?.slug ? { [seed.currentLevel.slug]: 0 } : {},
    dangerTurns: {},
    deaths: {},
    recentTurns: [],
  };
}

function normalizeTelemetry(telemetry, seed = {}) {
  // A read cannot invent a different start time on every reload. Besides
  // being inaccurate, that would invalidate a retained entry's state binding.
  // New-run creation may call createInitialTelemetry explicitly; unknown
  // historical timestamps stay unknown and all compatibility defaults stable.
  const base = telemetry && typeof telemetry === 'object' ? telemetry : {
    runId: seed.runId ?? '',
    levelDurations: seed.currentLevel?.slug ? { [seed.currentLevel.slug]: 0 } : {},
  };
  return {
    startedAt: base.startedAt ?? '',
    runId: base.runId ?? seed.runId ?? '',
    turns: Number(base.turns ?? 0),
    actionDistribution: base.actionDistribution && typeof base.actionDistribution === 'object' ? base.actionDistribution : {},
    textScores:
      base.textScores && typeof base.textScores === 'object'
        ? {
            count: Number(base.textScores.count ?? 0),
            total: Number(base.textScores.total ?? 0),
            min: Number(base.textScores.min ?? 100),
            max: Number(base.textScores.max ?? 0),
          }
        : { count: 0, total: 0, min: 100, max: 0 },
    levelDurations: base.levelDurations && typeof base.levelDurations === 'object' ? base.levelDurations : {},
    dangerTurns: base.dangerTurns && typeof base.dangerTurns === 'object' ? base.dangerTurns : {},
    deaths: base.deaths && typeof base.deaths === 'object' ? base.deaths : {},
    recentTurns: Array.isArray(base.recentTurns) ? base.recentTurns.slice(-12) : [],
  };
}

function recordTurnTelemetry(save, action, scene, nextPlayer) {
  const telemetry = normalizeTelemetry(save.telemetry, save);
  const actionType = classifyActionForTelemetry(action);
  const score = Number(scene.textQuality?.score ?? 0);
  const levelSlug = save.currentLevel?.slug ?? 'unknown';
  const timeAdvance = Number(scene.timeAdvanceMinutes ?? 0);
  const nextScores = score > 0
    ? {
        count: telemetry.textScores.count + 1,
        total: telemetry.textScores.total + score,
        min: Math.min(telemetry.textScores.min, score),
        max: Math.max(telemetry.textScores.max, score),
      }
    : telemetry.textScores;

  return {
    ...telemetry,
    turns: telemetry.turns + 1,
    actionDistribution: {
      ...telemetry.actionDistribution,
      [actionType]: (Number(telemetry.actionDistribution[actionType]) || 0) + 1,
    },
    textScores: nextScores,
    levelDurations: {
      ...telemetry.levelDurations,
      [levelSlug]: (Number(telemetry.levelDurations[levelSlug]) || 0) + timeAdvance,
    },
    dangerTurns: {
      ...telemetry.dangerTurns,
      [scene.danger || 'unknown']: (Number(telemetry.dangerTurns[scene.danger || 'unknown']) || 0) + 1,
    },
    deaths: scene.death
      ? {
          ...telemetry.deaths,
          [scene.deathReason || '未知原因']: (Number(telemetry.deaths[scene.deathReason || '未知原因']) || 0) + 1,
        }
      : telemetry.deaths,
    recentTurns: [
      ...telemetry.recentTurns,
      {
        turn: (save.turnCount ?? 0) + 1,
        levelSlug,
        actionType,
        action,
        score,
        danger: scene.danger,
        deathRisk: scene.difficultyCurve?.deathRisk ?? scene.difficultyPressure?.deathRisk ?? 0,
        timeAdvance,
        hp: nextPlayer.hp,
        sanity: nextPlayer.sanity,
        energy: nextPlayer.energy,
        hydration: nextPlayer.hydration,
      },
    ].slice(-12),
  };
}

export function loadSave() {
  // Defaults exist only in memory. Reading, contract upgrades and invalid
  // legacy data are never permission to overwrite the original save bytes.
  return migrateSave(readJson(STORAGE_KEYS.save, null));
}

export function storeSave(save) {
  try {
    window.localStorage.setItem(STORAGE_KEYS.save, JSON.stringify(save));
    return true;
  } catch {
    return false;
  }
}

// Dismissing a destination does not upgrade a legacy save or write any
// in-memory scene defaults. Refuse to overwrite progress changed in another tab.
export function storeLevelStay(expected) {
  const raw = readJson(STORAGE_KEYS.save, null);
  const stored = migrateSave(raw);
  if (!stored || !expected?.pendingTransition?.toLevel?.slug
    || stored.runId !== expected.runId || stored.turnCount !== expected.turnCount
    || stored.lastSavedAt !== expected.lastSavedAt || stored.currentLevel?.slug !== expected.currentLevel?.slug
    || stored.pendingTransition?.toLevel?.slug !== expected.pendingTransition.toLevel.slug) return null;
  const next = { ...raw, pendingTransition: null, lastSavedAt: new Date().toISOString() };
  return storeSave(next) ? migrateSave(next) : null;
}

export function clearSave() {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.save);
    return true;
  } catch {
    return false;
  }
}

export function loadRecords() {
  return readJson(STORAGE_KEYS.records, []);
}

export function storeRecords(records) {
  try {
    window.localStorage.setItem(STORAGE_KEYS.records, JSON.stringify(records.slice(0, 12)));
    return true;
  } catch {
    return false;
  }
}

function clamp(number, min = 0, max = 100) {
  return Math.min(max, Math.max(min, Math.round(number)));
}

function mergeInventory(currentInventory, changes = []) {
  const map = new Map(
    (Array.isArray(currentInventory) ? currentInventory : []).map((item) => [
      item.name,
      { ...item, qty: Number(item.qty) || 0, detail: item.detail ?? '' },
    ]),
  );

  for (const change of changes) {
    const quantity = Math.max(1, Number(change.qty) || 1);
    const existing = map.get(change.name) ?? { name: change.name, qty: 0, detail: change.detail ?? '' };
    const nextQty = change.type === 'remove' ? existing.qty - quantity : existing.qty + quantity;
    if (nextQty <= 0) {
      map.delete(change.name);
      continue;
    }

    map.set(change.name, {
      ...existing,
      qty: nextQty,
      detail: change.detail || existing.detail || '',
    });
  }

  return [...map.values()].sort((left, right) => right.qty - left.qty || left.name.localeCompare(right.name, 'zh-CN'));
}

function mergeDiscoveryGroup(currentItems = [], incomingItems = []) {
  const map = new Map(currentItems.map((item) => [item.name, item]));
  incomingItems.forEach((item) => {
    map.set(item.name, {
      name: item.name,
      detail: item.detail || map.get(item.name)?.detail || '',
    });
  });
  return [...map.values()];
}

function mergeDiscoveries(current, incoming) {
  const currentValue = current && typeof current === 'object'
    ? current
    : { entities: [], organizations: [], items: [] };
  const incomingValue = incoming && typeof incoming === 'object'
    ? incoming
    : { entities: [], organizations: [], items: [] };
  return {
    entities: mergeDiscoveryGroup(currentValue.entities, incomingValue.entities),
    organizations: mergeDiscoveryGroup(currentValue.organizations, incomingValue.organizations),
    items: mergeDiscoveryGroup(currentValue.items, incomingValue.items),
  };
}

function touchVisitedLevels(visitedLevels, level) {
  const current = Array.isArray(visitedLevels) ? [...visitedLevels] : [];
  const index = current.findIndex((entry) => entry.slug === level.slug);
  if (index >= 0) {
    current[index] = {
      ...current[index],
      title: level.title,
      visits: (current[index].visits ?? 0) + 1,
    };
    return current;
  }

  return [...current, { slug: level.slug, title: level.title, visits: 1 }];
}

export function applyTurn(save, action, response) {
  const scene = response.scene;
  const previousImageIdentities = (Array.isArray(save.currentScene?.sceneImages)
    ? save.currentScene.sceneImages
    : [])
    .map((image) => String(image?.rawUrl ?? image?.url ?? image?.id ?? '').trim())
    .filter(Boolean);
  const nextPlayer = {
    hp: clamp((save.player?.hp ?? 100) + (scene.effects?.hp ?? 0)),
    sanity: clamp((save.player?.sanity ?? 100) + (scene.effects?.sanity ?? 0)),
    energy: clamp((save.player?.energy ?? 100) + (scene.effects?.energy ?? 0)),
    hydration: clamp((save.player?.hydration ?? 100) + (scene.effects?.hydration ?? 0)),
  };

  const nextInventory = mergeInventory(save.inventory, scene.inventoryChanges);
  const nextDiscovered = mergeDiscoveries(save.discovered, scene.discoveries);
  const nextElapsedMinutes = Number(save.elapsedMinutes ?? 0) + Number(scene.timeAdvanceMinutes ?? 0);
  const nextHistory = [
    ...(Array.isArray(save.history) ? save.history : []),
    {
      action,
      sceneTitle: scene.sceneTitle,
      summary: scene.statusText,
      levelSlug: save.currentLevel.slug,
      narrative: scene.narrative,
      situation: scene.situation,
    },
  ].slice(-12);

  const nextLogs = [
    ...(Array.isArray(save.logs) ? save.logs : []),
    {
      id: crypto.randomUUID(),
      type: 'scene',
      createdAt: new Date().toISOString(),
      levelSlug: save.currentLevel.slug,
      action,
      scene,
    },
  ];

  const nextSave = {
    ...save,
    player: nextPlayer,
    inventory: nextInventory,
    discovered: nextDiscovered,
    elapsedMinutes: nextElapsedMinutes,
    history: nextHistory,
    logs: nextLogs,
    recentImageIdentities: [
      ...(Array.isArray(save.recentImageIdentities) ? save.recentImageIdentities : []),
      ...previousImageIdentities,
    ].filter(Boolean).slice(-18),
    turnCount: Number(save.turnCount ?? 0) + 1,
    levelTurn: Number(save.levelTurn ?? 0) + 1,
    transitionWindow: response.nextTransitionWindow ?? save.transitionWindow,
    narrativeState: response.narrativeState ?? scene.narrativeState ?? save.narrativeState ?? null,
    visualContinuity: response.visualContinuity ?? scene.visualContinuity ?? save.visualContinuity ?? null,
    difficultyCurve: response.difficultyCurve ?? scene.difficultyCurve ?? save.difficultyCurve ?? null,
    entityDirector: response.entityDirector ?? save.entityDirector ?? null,
    levelObjectives: Array.isArray(response.levelObjectives) ? response.levelObjectives : save.levelObjectives ?? [],
    currentScene: scene,
    gameMeters: response.gameMeters ?? scene.gameMeters ?? save.gameMeters ?? null,
    turnEvents: response.turnEvents ?? scene.turnEvents ?? [],
    telemetry: recordTurnTelemetry(save, action, scene, nextPlayer),
    lastSavedAt: new Date().toISOString(),
  };

  if (response.nextLevel?.level) {
    const destination = response.nextLevel;
    const transitionText = String(destination.transitionHint ?? destination.scene?.transitionHint ?? '').trim();
    // An available destination is not a second scene in this operation. Keep
    // the exact reviewed current body, title, status and its image bindings.
    // Retain old complete pending data only for guarded read compatibility.
    nextSave.pendingTransition = {
      version: destination.scene ? 1 : 2,
      fromLevel: save.currentLevel,
      toLevel: destination.level,
      awaitingEntry: true,
      transitionHint: transitionText,
      nextTransitionWindow: destination.nextTransitionWindow ?? response.nextTransitionWindow,
      ...(destination.scene ? {
        nextScene: destination.scene,
        narrativeState: response.narrativeState ?? destination.scene.narrativeState ?? null,
        visualContinuity: response.visualContinuity ?? destination.scene.visualContinuity ?? null,
        difficultyCurve: response.difficultyCurve ?? destination.scene.difficultyCurve ?? null,
        entityDirector: response.entityDirector ?? null,
        levelObjectives: Array.isArray(response.levelObjectives) ? response.levelObjectives : [],
        gameMeters: response.gameMeters ?? destination.scene.gameMeters ?? null,
        turnEvents: response.turnEvents ?? destination.scene.turnEvents ?? [],
      } : {}),
    };
    nextSave.transitionWindow = save.transitionWindow;
    nextSave.gameMeters = scene.gameMeters ?? save.gameMeters ?? null;
    nextSave.turnEvents = scene.turnEvents ?? [];
    nextSave.logs = [
      ...nextLogs,
      {
        id: crypto.randomUUID(),
        type: 'transition',
        createdAt: new Date().toISOString(),
        from: save.currentLevel.title,
        to: destination.level.title,
        text: transitionText,
      },
    ];
  }

  return nextSave;
}

// A compatibility check for a fully generated legacy destination, not a new
// approval or authenticity signature. Missing/stale review summaries require
// the explicit entry request; three old image URLs are never enough.
export function hasCurrentSceneTextApproval(scene) {
  const quality = scene?.textQuality;
  const review = quality?.sourceReview;
  return scene?.textContractVersion === SCENE_TEXT_CONTRACT_VERSION
    && !scene.playableText
    && quality?.passed === true && quality.validatorVersion === SCENE_TEXT_VALIDATOR_VERSION
    && review?.completed === true && review.progressReviewCompleted === true
    && /^[a-f0-9]{64}$/iu.test(String(review.narrativeSha256 ?? ''))
    && /^[a-f0-9]{64}$/iu.test(String(review.sourceSha256 ?? ''));
}

export function hasScenePublicationText(scene, binding) {
  return hasCurrentSceneTextApproval(scene) || Boolean(readPlayableSceneText(scene, binding));
}

export function canResolvePendingTransition(save) {
  const pending = save?.pendingTransition;
  if (!save || !pending?.toLevel?.slug || !pending?.nextScene
    || (pending.fromLevel?.slug && pending.fromLevel.slug !== save.currentLevel?.slug)
    || !hasCurrentSceneTextApproval(pending.nextScene)
    || !hasCurrentImageCertificates(pending.nextScene.sceneImages, pending.nextScene)) return false;
  try {
    applyCharacterMemoryProposal(save.characterMemories ?? [], pending.nextScene);
    return true;
  } catch {
    return false;
  }
}

export function resolvePendingTransition(save) {
  const pending = save?.pendingTransition;
  if (!canResolvePendingTransition(save)) return save;

  const nextLevel = pending.toLevel;
  const nextScene = pending.nextScene;
  return {
    ...save,
    currentLevel: nextLevel,
    currentScene: nextScene,
    characterMemories: applyCharacterMemoryProposal(save.characterMemories ?? [], nextScene),
    levelTurn: 0,
    pendingTransition: null,
    transitionWindow: pending.nextTransitionWindow ?? save.transitionWindow,
    visitedLevels: touchVisitedLevels(save.visitedLevels, nextLevel),
    narrativeState: pending.narrativeState ?? nextScene.narrativeState ?? save.narrativeState ?? null,
    visualContinuity: pending.visualContinuity ?? nextScene.visualContinuity ?? save.visualContinuity ?? null,
    difficultyCurve: pending.difficultyCurve ?? nextScene.difficultyCurve ?? save.difficultyCurve ?? null,
    entityDirector: pending.entityDirector ?? save.entityDirector ?? null,
    levelObjectives: pending.levelObjectives ?? save.levelObjectives ?? [],
    gameMeters: pending.gameMeters ?? nextScene.gameMeters ?? save.gameMeters ?? null,
    turnEvents: pending.turnEvents ?? nextScene.turnEvents ?? [],
    lastSavedAt: new Date().toISOString(),
  };
}

export function createDeathRecord(save, reason) {
  const scene = save.currentScene ?? {};
  return {
    id: crypto.randomUUID(),
    diedAt: new Date().toISOString(),
    cause: reason || '未知原因死亡',
    turns: save.turnCount,
    elapsedMinutes: save.elapsedMinutes,
    lastLevel: save.currentLevel.title,
    visitedLevels: save.visitedLevels.map((entry) => entry.title),
    deathReview: scene.deathReview ?? null,
    telemetry: normalizeTelemetry(save.telemetry, save),
  };
}
