import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingAction, pendingActionMatches, loadPendingAction, storePendingAction, removePendingAction } from '../src/pending-action.js';
const storage = () => { const data = new Map(); return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), data }; };
const base = () => ({ runId: 'fixture-run', turnCount: 2, levelTurn: 1, currentLevel: { slug: 'level-fixture' }, currentScene: { narrative: '前一回合正文。' }, player: { hp: 95, energy: 80 }, inventory: [{ name: '杏仁水', quantity: 1 }] });
const candidate = (save) => ({ ...structuredClone(save), turnCount: 3, levelTurn: 2, currentScene: { narrative: '已完成但尚未提交的新正文。', sceneImages: [] }, player: { hp: 95, energy: 78 } });
test('图失败保留候选及原operation，刷新后恢复同动作而不再次改变原进度', () => {
  const save = base(); const original = structuredClone(save); const store = storage(); const pending = createPendingAction(save, '找食物', candidate(save), 'same-operation');
  assert.equal(storePendingAction(pending, store), true); assert.deepEqual(loadPendingAction(save, '找食物', store), pending);
  assert.equal(pending.candidate.player.energy, 78); assert.deepEqual(save, original);
});
test('介绍刷新不影响暂存；实际人物、库存、正文、回合或层级改变时不能覆盖新进度', () => {
  const save = base(); const pending = createPendingAction(save, '找食物', candidate(save), 'same-operation');
  assert.equal(pendingActionMatches(pending, { ...save, lastSavedAt: 'new', currentLevel: { ...save.currentLevel, levelIntro: '新介绍' } }), true);
  for (const changed of [{ ...save, turnCount: 3 }, { ...save, player: { hp: 10 } }, { ...save, inventory: [] }, { ...save, currentScene: { narrative: '另一正文' } }, { ...save, currentLevel: { slug: 'other' } }]) assert.equal(pendingActionMatches(pending, changed), false);
  assert.equal(pendingActionMatches(pending, save, '找出口'), false);
});
test('成功只清理同操作暂存，其他替代候选与原存档不删', () => {
  const save = base(); const store = storage(); store.setItem('backrooms-save-v1', JSON.stringify(save));
  const one = createPendingAction(save, '找食物', candidate(save), 'one'); const two = createPendingAction(save, '观察', candidate(save), 'two');
  storePendingAction(one, store); storePendingAction(two, store);
  assert.equal(removePendingAction({ ...one, operationId: 'foreign' }, store), false); assert.equal(removePendingAction(one, store), true);
  assert.equal(loadPendingAction(save, '找食物', store), null); assert.deepEqual(loadPendingAction(save, '观察', store), two);
  assert.deepEqual(JSON.parse(store.getItem('backrooms-save-v1')), save);
});
test('坏记录和不可写存储不假装已经保存，也不覆写原档', () => {
  const save = base(); const pending = createPendingAction(save, '找食物', candidate(save), 'one');
  const bad = { getItem: () => '{broken', setItem: () => assert.fail('No overwrite') };
  assert.throws(() => loadPendingAction(save, undefined, bad), /已停止新请求/u); assert.equal(storePendingAction(pending, bad), false);
  assert.throws(() => createPendingAction(save, '找食物', { ...candidate(save), turnCount: 99 }, 'one'), /invalid/);
});
