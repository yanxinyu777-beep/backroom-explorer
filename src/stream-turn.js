export function createPendingTurn(baseSave, payload = {}) {
  const turnId = String(payload?.turnId ?? '').trim();
  const scene = payload?.scene && typeof payload.scene === 'object'
    ? payload.scene
    : payload;
  if (!baseSave || !turnId || !scene || typeof scene !== 'object') {
    throw new Error('invalid_pending_turn');
  }

  return {
    turnId,
    baseRunId: baseSave.runId,
    baseTurnCount: baseSave.turnCount,
    baseLevelTurn: baseSave.levelTurn,
    scene: {
      ...baseSave.currentScene,
      ...scene,
      sceneImages: Array.isArray(scene.sceneImages) ? scene.sceneImages.filter(Boolean) : [],
    },
  };
}

export function updatePendingTurnImages(pendingTurn, payload = {}) {
  const turnId = String(payload?.turnId ?? '').trim();
  if (!pendingTurn || !turnId || pendingTurn.turnId !== turnId) {
    return pendingTurn;
  }
  return {
    ...pendingTurn,
    scene: {
      ...pendingTurn.scene,
      sceneImages: Array.isArray(payload.sceneImages)
        ? payload.sceneImages.filter(Boolean)
        : [],
    },
  };
}

export function buildDisplayedSave(save, pendingTurn) {
  if (!save || !pendingTurn || pendingTurn.baseRunId !== save.runId) {
    return save;
  }
  return {
    ...save,
    currentScene: pendingTurn.scene,
  };
}
