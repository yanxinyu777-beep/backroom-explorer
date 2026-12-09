import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDisplayedSave,
  createPendingTurn,
  updatePendingTurnImages,
} from '../src/stream-turn.js';

const baseSave = {
  runId: 'run-1',
  turnCount: 2,
  levelTurn: 2,
  currentScene: {
    narrative: '旧正文',
    sceneImages: [{ url: 'old.jpg' }],
  },
};

test('pending narrative replaces visible text without mutating the persisted base save', () => {
  const pending = createPendingTurn(baseSave, {
    turnId: 'turn-3',
    scene: { narrative: '新正文', suggestedActions: ['检查墙面编号'] },
  });
  const displayed = buildDisplayedSave(baseSave, pending);

  assert.equal(displayed.currentScene.narrative, '新正文');
  assert.deepEqual(displayed.currentScene.sceneImages, []);
  assert.equal(baseSave.currentScene.narrative, '旧正文');
  assert.deepEqual(baseSave.currentScene.sceneImages, [{ url: 'old.jpg' }]);
});

test('pending narrative preserves fast scene images from the stream payload', () => {
  const pending = createPendingTurn(baseSave, {
    turnId: 'turn-3',
    scene: {
      narrative: '新正文',
      sceneImages: [{ url: 'fast.jpg', source: 'scene' }],
      suggestedActions: ['检查墙面编号'],
    },
  });
  const displayed = buildDisplayedSave(baseSave, pending);

  assert.equal(displayed.currentScene.narrative, '新正文');
  assert.deepEqual(displayed.currentScene.sceneImages, [{ url: 'fast.jpg', source: 'scene' }]);
  assert.deepEqual(baseSave.currentScene.sceneImages, [{ url: 'old.jpg' }]);
});

test('pending images update only the matching turn', () => {
  const pending = createPendingTurn(baseSave, {
    turnId: 'turn-3',
    scene: { narrative: '新正文' },
  });
  const ignored = updatePendingTurnImages(pending, {
    turnId: 'turn-other',
    sceneImages: [{ url: 'wrong.jpg' }],
  });
  const updated = updatePendingTurnImages(ignored, {
    turnId: 'turn-3',
    sceneImages: [{ url: 'new.jpg' }],
  });

  assert.deepEqual(ignored.scene.sceneImages, []);
  assert.deepEqual(updated.scene.sceneImages, [{ url: 'new.jpg' }]);
});
