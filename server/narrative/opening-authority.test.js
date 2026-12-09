import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const inspect = opening => validateSimplifiedSceneQuality({ narrative: `${opening}\n\n白光落在墙面上。` },
  { sceneCard: { isFirstEntry: true } });
const blocked = result => result.errors.some(({ code }) => code === 'opening_report_hook');

test('真实首稿的完成切入不是完成观察任务；同词不构成硬性报告证据', () => {
  const result = inspect('我站在这间狭小的房间里，刚完成一次毫无预兆的切入，后颈还残留着眩晕感。');
  assert.equal(blocked(result), false);
  // This addresses one false diagnosis, not the rest of the real bad draft.
  assert.equal(result.valid, false);
});

test('普通观察与辨认可以是小说句子，不能因动词单独拒绝', () => {
  for (const opening of ['我观察那片灯影时，忽然想起出租屋里迟迟不肯换掉的灯泡。',
    '我确认自己还记得回家的路，却不敢把那条路想得太清楚。',
    '切入前，我刚完成表格的最后一笔核对，现在只剩一屋白光。']) {
    assert.equal(blocked(inspect(opening)), false, opening);
  }
});

test('明确任务交付话语与结算模板仍被拒绝，不以误报修复批准报告', () => {
  for (const opening of ['我完成了检查墙壁的任务。',
    '我按照本轮指令开始观察环境。',
    '我的视线追着前方，看清白色水池与相连走道在此刻显现的样貌。']) {
    assert.equal(blocked(inspect(opening)), true, opening);
  }
});
