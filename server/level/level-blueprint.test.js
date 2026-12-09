import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLevelFacts } from '../domain/level-facts.js';
import { buildLevelBlueprint, isRestrictedLevelBlueprint } from './level-blueprint.js';

function connectedLevel(evidenceOrder = 'normal') {
  const evidence = [
    { kind: 'operableObject', canonical: '入口', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室通向出口。' },
    { kind: 'operableObject', canonical: '走廊', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室通向出口。' },
    { kind: 'operableObject', canonical: '观察室', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室通向出口。' },
    { kind: 'operableObject', canonical: '出口', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室通向出口。' },
  ];
  return {
    slug: 'level-blueprint-test',
    label: 'Level Blueprint Test',
    summarySource: 'wiki',
    sources: { primary: 'https://example.test/level-blueprint-test' },
    summary: ['入口通过走廊连接观察室，观察室通向出口。'],
    sourceContract: {
      entities: [],
      portableItems: [],
      hazards: [],
      operableObjects: ['入口', '走廊', '观察室', '出口'],
      visualCues: ['走廊', '观察室'],
      spatialAnchors: ['入口', '出口'],
      pathObjects: ['走廊'],
      evidence: evidenceOrder === 'reverse' ? [...evidence].reverse() : evidence,
    },
  };
}

test('builds stable entrance nodes and documented movement edges', () => {
  const blueprint = buildLevelBlueprint(compileLevelFacts(connectedLevel()));
  const repeated = buildLevelBlueprint(compileLevelFacts(connectedLevel('reverse')));
  const entrance = blueprint.nodes.find((node) => node.type === 'entrance');

  assert.ok(entrance);
  assert.equal(blueprint.edges.every((edge) => edge.type === 'move' && edge.mode === 'documented'), true);
  assert.ok(blueprint.edges.length >= 2);
  assert.deepEqual(
    blueprint.nodes.map((node) => node.nodeId),
    repeated.nodes.map((node) => node.nodeId),
  );
  assert.deepEqual(
    blueprint.edges.map((edge) => edge.edgeId),
    repeated.edges.map((edge) => edge.edgeId),
  );
  assert.deepEqual(blueprint.entities, []);
});

test('returns a restricted blueprint instead of creating a fallback corridor', () => {
  const blueprint = buildLevelBlueprint(
    compileLevelFacts({
      slug: 'level-empty-evidence',
      label: 'Level Empty Evidence',
      sourceContract: {
        operableObjects: ['门'],
        visualCues: ['门'],
        spatialAnchors: [],
        pathObjects: ['门'],
        evidence: [],
      },
    }),
  );

  assert.equal(isRestrictedLevelBlueprint(blueprint), true);
  assert.deepEqual(blueprint.nodes, []);
  assert.deepEqual(blueprint.edges, []);
  assert.ok(blueprint.restrictions.reasons.includes('no_documented_movement_edge'));
});
