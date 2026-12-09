import assert from 'node:assert/strict';
import test from 'node:test';

import { buildBeatMediaSpecs, validateBeatMediaSpecs } from './media/beat-media-spec.js';

function makeTurnResolution() {
  return {
    turnId: 'turn-media',
    beats: [
      {
        beatId: 'ceiling',
        visibleNodes: [{ nodeId: 'hall', label: '低矮走廊' }],
        visibleFacts: [{
          factId: 'ceiling-drip',
          nodeId: 'hall',
          text: '天花板滴下黑水',
          mentions: ['天花板', '黑水'],
        }],
        visualObjects: [{
          objectId: 'drain-pipe',
          label: '裂开的排水管',
          nodeId: 'hall',
          factId: 'ceiling-drip',
        }],
      },
      {
        beatId: 'stair',
        visibleNodes: [{ nodeId: 'landing', label: '楼梯平台' }],
        visibleFacts: [{
          factId: 'rail-wet',
          nodeId: 'landing',
          text: '扶手覆着冷凝水',
          mentions: ['扶手', '冷凝水'],
        }],
        visualObjects: [{
          objectId: 'handrail',
          label: '弯曲金属扶手',
          nodeId: 'landing',
          factId: 'rail-wet',
        }],
      },
    ],
  };
}

test('each BeatMediaSpec is bound to its beat, visible node, fact, and concrete object', () => {
  const resolution = makeTurnResolution();
  const specs = buildBeatMediaSpecs(resolution);

  assert.equal(specs.length, 2);
  assert.equal(specs[0].beatId, 'ceiling');
  assert.equal(specs[0].visibleNode.nodeId, 'hall');
  assert.equal(specs[0].visibleFact.factId, 'ceiling-drip');
  assert.equal(specs[0].visualObject.objectId, 'drain-pipe');
  assert.match(specs[0].prompt, /裂开的排水管/u);
  assert.equal(validateBeatMediaSpecs(resolution, specs).valid, true);
});

test('media validation rejects an image object rebound to a different beat fact', () => {
  const resolution = makeTurnResolution();
  const specs = buildBeatMediaSpecs(resolution);
  const invalid = specs.map((spec) => ({
    ...spec,
    visualObject: { ...spec.visualObject },
  }));
  invalid[0].visualObject.factId = 'rail-wet';

  const report = validateBeatMediaSpecs(resolution, invalid);
  assert.equal(report.valid, false);
  assert.ok(report.errors.some((error) => error.code === 'media_object_unbound'));
});
