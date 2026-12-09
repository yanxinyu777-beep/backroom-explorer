import assert from 'node:assert/strict';
import test from 'node:test';

import { createBeatPlan, validateTurnResolution } from './narrative/beat-plan.js';
import {
  NarrativeRenderer,
  assertValidModelBeatOutput,
  renderNarrativeFallback,
  validateModelBeatOutput,
} from './narrative/narrative-renderer.js';

function makeTurnResolution() {
  return {
    turnId: 'turn-42',
    beats: [
      {
        beatId: 'lamp-check',
        visibleNodes: [{ nodeId: 'corridor', label: '检修走廊' }],
        visibleFacts: [{
          factId: 'lamp-flicker',
          nodeId: 'corridor',
          text: '顶灯每隔三秒闪烁',
          mentions: ['顶灯', '每隔三秒'],
        }],
        visualObjects: [{
          objectId: 'lamp',
          label: '剥落漆面的顶灯',
          nodeId: 'corridor',
          factId: 'lamp-flicker',
        }],
      },
      {
        beatId: 'door-signal',
        visibleNodes: [{ nodeId: 'service-door', label: '蓝色检修门' }],
        visibleFacts: [{
          factId: 'door-vibration',
          nodeId: 'service-door',
          text: '门缝传来持续震动',
          mentions: ['门缝', '持续震动'],
        }],
        visualObjects: [{
          objectId: 'door-handle',
          label: '锈蚀的门把手',
          nodeId: 'service-door',
          factId: 'door-vibration',
        }],
      },
    ],
  };
}

function validModelOutput() {
  return {
    beats: [
      { beatId: 'lamp-check', text: '顶灯在检修走廊里每隔三秒暗下又亮起。' },
      { beatId: 'door-signal', text: '蓝色检修门的门缝仍在持续震动。' },
    ],
  };
}

test('BeatPlan binds each fact and visual object to a visible node from TurnResolution', () => {
  const plan = createBeatPlan(makeTurnResolution());
  const firstBeat = plan.beats[0];

  assert.equal(plan.type, 'BeatPlan');
  assert.equal(firstBeat.visibleFacts[0].nodeId, firstBeat.visibleNodes[0].id);
  assert.equal(firstBeat.visualObjects[0].nodeId, firstBeat.visibleNodes[0].id);
  assert.equal(firstBeat.visualObjects[0].factId, firstBeat.visibleFacts[0].id);
  assert.equal(validateTurnResolution(makeTurnResolution()).valid, true);
});

test('model output must cover each beat and cannot leak a fact from another beat', () => {
  const resolution = makeTurnResolution();
  const accepted = validateModelBeatOutput(resolution, validModelOutput());
  const leaked = validateModelBeatOutput(resolution, {
    beats: [
      { beatId: 'lamp-check', text: '顶灯每隔三秒闪烁，蓝色检修门也在远处发亮。' },
      { beatId: 'door-signal', text: '门缝持续震动，蓝色检修门没有移动。' },
    ],
  });

  assert.equal(accepted.valid, true);
  assert.deepEqual(Object.keys(accepted.rendered.textByBeatId), ['lamp-check', 'door-signal']);
  assert.equal(leaked.valid, false);
  assert.ok(leaked.errors.some((error) => error.code === 'fact_leakage'));
});

test('model state mutation fields are rejected rather than merged into the resolution', () => {
  const output = { ...validModelOutput(), position: '门后' };

  assert.throws(
    () => assertValidModelBeatOutput(makeTurnResolution(), output),
    (error) => error.code === 'model_state_mutation',
  );
});

test('NarrativeRenderer uses its model path and fallback remains explicit and deterministic', async () => {
  let calls = 0;
  const renderer = new NarrativeRenderer({
    requestModel: async ({ schema }) => {
      calls += 1;
      assert.deepEqual(schema, { beats: [{ beatId: 'string', text: 'string' }] });
      return validModelOutput();
    },
  });
  const resolution = makeTurnResolution();
  const rendered = await renderer.render(resolution);
  const fallbackA = renderNarrativeFallback(resolution);
  const fallbackB = renderNarrativeFallback(resolution);

  assert.equal(calls, 1);
  assert.equal(rendered.source, 'model');
  assert.equal(fallbackA.source, 'fallback');
  assert.deepEqual(fallbackA, fallbackB);
});
