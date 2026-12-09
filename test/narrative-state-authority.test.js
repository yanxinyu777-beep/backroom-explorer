import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapSceneWithNarrativeState, getNarrativeStateSummary } from '../server/narrative-state-wrapper.js';
import { advanceWounds, calculateMobility, createWound, healWound, narrativeStateToConstraints } from '../server/narrative-state.js';

test('文学措辞、否定、比较和玩家未结算意图不能制造债务伤势或伏笔', () => {
  for (const narrative of ['我并没有恐惧，也没有受伤或疲惫。',
    '等候的感觉像欠下一笔永远还不清的债。', '我想过承诺回来，但没有答应。',
    '我被恐惧压得无力；这只是一个比喻。']) {
    const scene = { narrative, effects: { hp: 0, sanity: 0, energy: 0 },
      unresolvedHook: '模型写出的一条尚未得到程序确认的新谜团。' };
    const state = { narrativeState: { debts: [], wounds: [], hooks: [] } };
    const before = JSON.stringify(state);
    const result = wrapSceneWithNarrativeState(scene, state, '我没有承诺，只是观察');
    assert.deepEqual(result.narrativeState.debts, [], narrative);
    assert.deepEqual(result.narrativeState.wounds, [], narrative);
    assert.deepEqual(result.narrativeState.unresolvedHooks, [], narrative);
    assert.equal(result.narrativeState.mobility, 100);
    assert.equal(JSON.stringify(state), before, 'unfinished illustrated turn must not mutate input state');
  }
});

test('数值消耗已由原结算负责，不再推导未经结算的持久伤势或额外行动惩罚', () => {
  const scene = { narrative: '我感到难受。', effects: { hp: -25, sanity: -25, energy: -30 } };
  const result = wrapSceneWithNarrativeState(scene, {}, '行走');
  assert.deepEqual(result.narrativeState.wounds, []);
  assert.equal(result.narrativeState.mobility, 100);
  assert.equal(result.scene, scene);
  assert.deepEqual(scene.effects, { hp: -25, sanity: -25, energy: -30 });
});

test('真实已存债务和伤势照原规则推进，重复计算同一输入不追加或覆盖记录', () => {
  const state = { narrativeState: { debts: [{ type: 'PROMISE', description: '已有承诺', ttl: 4 }],
    wounds: [createWound('PHYSICAL', '已结算旧伤', { intensity: 70, decay: 2 })],
    unresolvedHooks: [{ text: '已有程序线索', ttl: 4 }] } };
  const before = JSON.stringify(state);
  const scene = { narrative: '我无力兑现承诺。', effects: { hp: 0, sanity: 0, energy: 0 } };
  const first = wrapSceneWithNarrativeState(scene, state, '观察');
  const second = wrapSceneWithNarrativeState(scene, state, '观察');
  assert.equal(first.narrativeState.debts[0].ttl, 3);
  assert.equal(first.narrativeState.wounds[0].intensity, 68);
  assert.equal(first.narrativeState.unresolvedHooks[0].ttl, 3);
  assert.deepEqual(first.narrativeState, second.narrativeState);
  assert.equal(JSON.stringify(state), before);
  assert.equal(getNarrativeStateSummary(first.narrativeState).severeWounds, 1);
});

test('历史非数值强度留作未知证据，不生成NaN、不猜伤势强度也不偷偷删除', () => {
  const legacy = { type: 'mental', description: '历史未校核状态', intensity: 'moderate', decay: 1 };
  const advanced = advanceWounds([legacy]);
  assert.deepEqual(advanced, [legacy]);
  assert.equal(calculateMobility(advanced), null);
  const result = wrapSceneWithNarrativeState({ narrative: '我看着灯。', effects: {} },
    { narrativeState: { debts: [], wounds: [legacy], unresolvedHooks: [] } }, '观察');
  assert.equal(result.narrativeState.mobility, null);
  assert.deepEqual(result.narrativeState.wounds, [legacy]);
  assert.doesNotMatch(result.constraints, /NaN|null%|移动困难|精神受创/);
  assert.equal(getNarrativeStateSummary(result.narrativeState).unverifiedWounds, 1);
  assert.deepEqual(healWound([legacy], legacy, 30), [legacy]);
  assert.throws(() => createWound('PHYSICAL', '非法强度', { intensity: 'severe' }), TypeError);
  assert.doesNotMatch(narrativeStateToConstraints({ debts: [], wounds: [], mobility: null }), /null%|移动困难/);
});
