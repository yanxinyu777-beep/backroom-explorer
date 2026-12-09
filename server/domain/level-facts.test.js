import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLevelFacts } from './level-facts.js';

function mappedLevel(overrides = {}) {
  return {
    slug: 'level-map-test',
    label: 'Level Map Test',
    summarySource: 'wiki',
    sources: { primary: 'https://example.test/level-map-test' },
    summary: ['入口通过走廊连接观察室，观察室一侧有出口。'],
    sourceContract: {
      entities: [],
      portableItems: [],
      hazards: [],
      operableObjects: ['入口', '走廊', '观察室', '出口'],
      visualCues: ['走廊', '观察室'],
      spatialAnchors: ['入口', '出口'],
      pathObjects: ['走廊'],
      evidence: [
        { kind: 'operableObject', canonical: '入口', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室一侧有出口。' },
        { kind: 'operableObject', canonical: '走廊', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室一侧有出口。' },
        { kind: 'operableObject', canonical: '观察室', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室一侧有出口。' },
        { kind: 'operableObject', canonical: '出口', source: 'wiki', excerpt: '入口通过走廊连接观察室，观察室一侧有出口。' },
      ],
    },
    ...overrides,
  };
}

test('compiles an entrance with source-backed evidence', () => {
  const facts = compileLevelFacts(mappedLevel());
  const entrance = facts.entrances[0];

  assert.equal(entrance.name, '入口');
  assert.equal(entrance.source, 'wiki');
  assert.equal(entrance.sourceRef, 'https://example.test/level-map-test');
  assert.match(entrance.evidence[0].excerpt, /入口通过走廊/u);
});

test('keeps entity-free Levels entity-free when a source contract is authoritative', () => {
  const facts = compileLevelFacts(
    mappedLevel({
      entities: ['Seed Entity That Must Not Leak'],
      sourceContract: {
        ...mappedLevel().sourceContract,
        evidence: [
          ...mappedLevel().sourceContract.evidence,
          { kind: 'entity', canonical: '实体', source: 'wiki', excerpt: '该区域没有实体。', polarity: 'negated' },
        ],
      },
    }),
  );

  assert.deepEqual(facts.entities, []);
  assert.equal(facts.entityPolicy, 'none-documented');
});

test('drops declared objects that have no corresponding evidence', () => {
  const facts = compileLevelFacts(
    mappedLevel({
      summary: [],
      blocks: [],
      sourceContract: {
        entities: [],
        portableItems: [],
        hazards: [],
        operableObjects: ['无证据的门'],
        visualCues: ['无证据的门'],
        spatialAnchors: [],
        pathObjects: ['无证据的门'],
        evidence: [],
      },
    }),
  );

  assert.deepEqual(facts.operableObjects, []);
  assert.deepEqual(facts.visibleObjects, []);
  assert.ok(facts.restrictions.reasons.includes('operable_objects_missing_evidence'));
});

test('rejects dangling contract evidence instead of compiling a truncated fact', () => {
  const facts = compileLevelFacts(
    mappedLevel({
      summary: [],
      blocks: [],
      sourceContract: {
        entities: [],
        portableItems: [],
        hazards: [],
        operableObjects: ['神眠塔', '残句对象'],
        visualCues: ['神眠塔', '残句对象'],
        spatialAnchors: ['神眠塔'],
        pathObjects: [],
        evidence: [
          {
            kind: 'operableObject',
            canonical: '神眠塔',
            source: 'wiki',
            sourceRef: 'https://example.test/complete',
            excerpt: '神眠塔位于街道尽头。',
          },
          {
            kind: 'operableObject',
            canonical: '残句对象',
            source: 'wiki',
            sourceRef: 'https://example.test/truncated',
            excerpt: '行动方式包括：',
          },
        ],
      },
    }),
  );

  assert.deepEqual(facts.operableObjects.map((fact) => fact.name), ['神眠塔']);
  assert.equal(facts.evidence.some((entry) => entry.canonical === '残句对象'), false);
  assert.ok(facts.restrictions.reasons.includes('operable_objects_missing_evidence'));
  assert.equal(facts.operableObjects[0].sourceRef, 'https://example.test/complete');
});

test('source contract generated from text keeps named architecture provenance', () => {
  const facts = compileLevelFacts({
    slug: 'level-dynamic-facts',
    url: 'https://example.test/level-dynamic-facts',
    summary: ['白石桥连接月眠塔，塔下立着星轨碑。'],
  });

  for (const name of ['白石桥', '月眠塔', '星轨碑']) {
    const fact = facts.operableObjects.find((entry) => entry.name === name);
    assert.equal(fact?.sourceRef, 'https://example.test/level-dynamic-facts');
    assert.match(fact?.evidence[0]?.excerpt ?? '', /白石桥|月眠塔|星轨碑/u);
  }
});
