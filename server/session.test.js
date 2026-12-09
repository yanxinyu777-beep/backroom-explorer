import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSessionStore,
  IdempotencyConflictError,
  RevisionConflictError,
} from './session/index.js';

const blueprint = {
  id: 'session-level',
  startNodeId: 'start',
  nodes: [{ id: 'start' }, { id: 'next' }],
  edges: [{ id: 'next-edge', from: 'start', to: 'next' }],
};

test('SessionStore commits an action once for a requestId and rejects stale revisions', () => {
  const store = createSessionStore();
  store.createSession({ sessionId: 'session-1', levelBlueprint: blueprint });

  const first = store.resolveTurn({
    sessionId: 'session-1', requestId: 'request-1', revision: 0, action: { text: '进入下一段', edgeId: 'next-edge' },
  });
  const replay = store.resolveTurn({
    sessionId: 'session-1', requestId: 'request-1', revision: 0, action: { text: '进入下一段', edgeId: 'next-edge' },
  });
  assert.equal(first.idempotent, false);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.worldState.revision, 1);
  assert.equal(store.getSession('session-1').worldState.revision, 1);

  assert.throws(
    () => store.resolveTurn({ sessionId: 'session-1', requestId: 'request-2', revision: 0, action: { text: '检查' } }),
    RevisionConflictError,
  );
});

test('SessionStore rejects a reused requestId with changed input', () => {
  const store = createSessionStore();
  store.createSession({ sessionId: 'session-2', levelBlueprint: blueprint });
  store.resolveTurn({ sessionId: 'session-2', requestId: 'request-a', revision: 0, action: { text: '检查' } });

  assert.throws(
    () => store.resolveTurn({ sessionId: 'session-2', requestId: 'request-a', revision: 1, action: { text: '进入', edgeId: 'next-edge' } }),
    IdempotencyConflictError,
  );
});
