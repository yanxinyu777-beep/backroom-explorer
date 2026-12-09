import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorldState, parseActionPlan, resolveTurn } from './engine/index.js';

function makeCorridorBlueprint() {
  return {
    id: 'corridor',
    startNodeId: 'n0',
    resources: { energy: 7, health: 100 },
    nodes: [
      { id: 'n0', title: '入口' },
      { id: 'n1', title: '第一段' },
      { id: 'n2', title: '第二段' },
      { id: 'n3', title: '第三段' },
      { id: 'n4', title: '第四段' },
      { id: 'n5', title: '出口前' },
    ],
    edges: [
      { id: 'e01', from: 'n0', to: 'n1', resourceCost: { energy: 1 } },
      { id: 'e12', from: 'n1', to: 'n2', resourceCost: { energy: 1 } },
      { id: 'e23', from: 'n2', to: 'n3', resourceCost: { energy: 1 } },
      { id: 'e34', from: 'n3', to: 'n4', resourceCost: { energy: 1 } },
      { id: 'e45', from: 'n4', to: 'n5', resourceCost: { energy: 1 } },
    ],
  };
}

test('resolves five continuous moves only through the declared adjacent edge ids', () => {
  const blueprint = makeCorridorBlueprint();
  let state = createWorldState(blueprint);
  const route = ['e01', 'e12', 'e23', 'e34', 'e45'];

  for (const [index, edgeId] of route.entries()) {
    const resolution = resolveTurn(blueprint, state, { text: '前进', edgeId });
    assert.equal(resolution.stepResults[0].status, 'resolved');
    assert.equal(resolution.locationChange.traversed[0].edgeId, edgeId);
    assert.equal(resolution.worldState.currentNodeId, `n${index + 1}`);
    assert.equal(resolution.revision, index + 1);
    state = resolution.worldState;
  }

  assert.equal(state.resources.energy, 2);
  assert.equal(resolveTurn(blueprint, state, { text: '前进', edgeId: 'e01' }).stepResults[0].code, 'edge_not_adjacent');
});

test('parses compound Chinese actions and resolves inspect then take after entering', () => {
  const blueprint = {
    id: 'supply',
    startNodeId: 'entry',
    resources: { energy: 4 },
    nodes: [
      { id: 'entry', title: '入口' },
      {
        id: 'supply',
        title: '补给室',
        items: [{ id: 'battery', name: '备用电池', quantity: 2 }],
        entities: [{ id: 'mark', name: '墙上标记', revealWithinDistance: 0 }],
      },
    ],
    edges: [{ id: 'into-supply', from: 'entry', to: 'supply', resourceCost: { energy: 1 } }],
  };
  const plan = parseActionPlan({ text: '走进补给室，然后检查墙上标记，再取用备用电池', edgeId: 'into-supply' });
  assert.deepEqual(plan.steps.map((step) => step.type), ['move', 'inspect', 'take']);

  const resolution = resolveTurn(blueprint, createWorldState(blueprint), plan);
  assert.deepEqual(resolution.stepResults.map((step) => step.status), ['resolved', 'resolved', 'resolved']);
  assert.equal(resolution.worldState.inventory.battery, 1);
  assert.equal(resolution.worldState.items.battery.quantity, 1);
  assert.deepEqual(resolution.discoveries.entities, ['mark']);
  assert.equal(resolution.suggestedActions.some((action) => action.id === 'take:battery'), true);
});

test('accepts structured ActionPlan steps while keeping every move edge-bound', () => {
  const blueprint = makeCorridorBlueprint();
  const resolution = resolveTurn(blueprint, createWorldState(blueprint), {
    steps: [{ type: 'move', edgeId: 'e01' }, { type: 'inspect' }],
  });
  assert.deepEqual(resolution.stepResults.map((step) => step.status), ['resolved', 'resolved']);
  assert.equal(resolution.worldState.currentNodeId, 'n1');
});

test('requires edge ids and blocks all following compound steps after a failed move', () => {
  const blueprint = {
    id: 'locked-room',
    startNodeId: 'outside',
    nodes: [{ id: 'outside' }, { id: 'inside' }],
    edges: [{ id: 'locked-door', from: 'outside', to: 'inside', requirements: { flags: ['doorOpen'] } }],
  };
  const state = createWorldState(blueprint);
  const missingEdge = resolveTurn(blueprint, state, '深入门后，然后检查房间');
  assert.equal(missingEdge.stepResults[0].code, 'edge_id_required');
  assert.equal(missingEdge.stepResults[1].status, 'blocked');

  const denied = resolveTurn(blueprint, state, { text: '潜入房间，然后检查房间', edgeId: 'locked-door' });
  assert.equal(denied.stepResults[0].code, 'movement_denied');
  assert.equal(denied.stepResults[1].code, 'prior_step_failed');
  assert.equal(denied.worldState.currentNodeId, 'outside');
});

test('rules calculate resource limits, entity graph distances, and exit conditions', () => {
  const blueprint = {
    id: 'exit-rules',
    startNodeId: 'a',
    resources: { energy: 1 },
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    items: [{ id: 'key', locationNodeId: 'b', quantity: 1 }],
    entities: [{ id: 'watcher', locationNodeId: 'c', revealWithinDistance: 1 }],
    edges: [
      { id: 'a-b', from: 'a', to: 'b', resourceCost: { energy: 1 } },
      { id: 'b-c', from: 'b', to: 'c', exit: true, exitCondition: { items: { key: 1 } } },
    ],
  };
  const start = createWorldState(blueprint);
  assert.equal(start.entityDistances.watcher, 2);
  const toB = resolveTurn(blueprint, start, { text: '穿过通道', edgeId: 'a-b' });
  assert.equal(toB.worldState.resources.energy, 0);
  assert.equal(toB.worldState.entityDistances.watcher, 1);
  assert.deepEqual(toB.discoveries.entities, ['watcher']);
  assert.equal(toB.suggestedActions.find((action) => action.id === 'move:b-c').enabled, false);

  const take = resolveTurn(blueprint, toB.worldState, '取用 key');
  const exit = resolveTurn(blueprint, take.worldState, { text: '穿过出口', edgeId: 'b-c' });
  assert.equal(exit.locationChange.toNodeId, 'c');
  assert.equal(exit.stateEvents.some((event) => event.type === 'exit_reached'), true);
});
