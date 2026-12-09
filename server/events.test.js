import assert from 'node:assert/strict';
import test from 'node:test';

import { eventsToConstraint, rollTurnEvents } from './events.js';

const quietMeters = {
  noiseLevel: 0,
  exposure: 0,
  entityAwareness: 0,
  consecutiveQuiet: 0,
  consecutiveExposed: 0,
  unresolvedHooks: [],
};

test('event roll may be empty when the Level has no sourced candidates', () => {
  const events = rollTurnEvents(quietMeters, {
    hazards: [],
    entities: [],
    finds: [],
    sourceContract: { operableObjects: [], pathObjects: [] },
  }, 0, { random: () => 0.99 });

  assert.deepEqual(events, []);
  assert.equal(eventsToConstraint(events, quietMeters, {}), '');
});

test('clue and path events bind to sourced objects instead of fixed templates', () => {
  const level = {
    hazards: [],
    entities: [],
    finds: [],
    sourceContract: {
      operableObjects: ['金属扶手'],
      pathObjects: ['楼梯'],
    },
  };
  const values = [0.1, 0];
  const events = rollTurnEvents(quietMeters, level, 1, {
    random: () => values.shift() ?? 0.99,
  });

  assert.equal(events[0]?.type, 'FIND_CLUE');
  assert.equal(events[0]?.objectName, '金属扶手');
  const constraint = eventsToConstraint(events, quietMeters, level);
  assert.match(constraint, /金属扶手/u);
  assert.doesNotMatch(constraint, /通风口|门后|脚印/u);
});

test('首次入层只建立来源场景，不叠加随机线索或实体事件', () => {
  const events = rollTurnEvents(quietMeters, {
    hazards: ['坍塌'],
    entities: ['猎犬'],
    finds: ['杏仁水'],
    sourceContract: { operableObjects: ['门'], pathObjects: ['走廊'] },
  }, 0, { random: () => 0 });

  assert.deepEqual(events, []);
});
