import test from 'node:test';
import assert from 'node:assert/strict';
import { detectMicroActionLoops, validateSimplifiedSceneQuality } from './simplified-quality.js';
import { planParagraphRepairs } from './paragraph-editor.js';
import { revisionMetrics, compareRevision, focusRevision } from './revision-progress.js';

test('身体名词、静态材质和否定触碰不是反复执行动作', () => {
  const text = ['指尖有旧伤，掌心沾着灰。', '鞋底湿透，鞋尖染上泥。', '手腕酸痛，手掌发冷。', '我没有按住它，也不再触碰墙面。', '如果用手指摸过裂口，可能伤到手腕。'].join('\n\n');
  assert.deepEqual(detectMicroActionLoops(text, '观察墙面'), []);
});

const prose = [
  '我用手指摸过木板，掌心按住边缘，指尖碰到接缝。',
  '栏杆外是成片的白云，低处没有可辨认的地面。',
  '手掌又按住木板，指尖再次蹭过边缘。',
  '小屋的屋檐遮住一部分天空。',
  '我用手指摸过木板，掌心按住接缝。',
  '长凳依靠木柱安放，没有人坐在那里。',
  '指尖再次蹭过木板，手掌继续按住边缘。',
  '木梯连接屋檐下的平台。',
  '我用手指摸过木板，掌心又按住边缘。',
  '视线越过栏杆，栈桥向云层更深处延伸。',
  '这一眼使我放弃立刻转身的打算。',
  '前方没有路牌。',
].join('\n\n');

test('真实结构同型：12段里5段触摸，保留首次结果，仅定位后4段且不再整篇重写', () => {
  const loops = detectMicroActionLoops(prose, '检查木板');
  const touch = loops.find((entry) => entry.family === '触摸检查');
  assert.deepEqual(touch.paragraphIndices, [0, 2, 4, 6, 8]);
  const issues = [{ code: 'action_microloop', severity: 'high', details: [touch] }];
  const plan = planParagraphRepairs(prose, issues);
  assert.deepEqual(plan.targets.map((entry) => entry.index), [2, 4, 6, 8]);
  assert.match(plan.targets[0].reasons.join(), /前文已经完成触摸检查/);
  assert.equal(plan.paragraphs[0], prose.split('\n\n')[0]);
});

test('复读和身体过量的部分减少被识别为进步，不必须一步从八次归零', () => {
  const getMetrics = (text) => {
    const quality = validateSimplifiedSceneQuality({ narrative: text });
    const errors = quality.errors.filter((issue) => ['action_microloop', 'body_channel_overuse'].includes(issue.code));
    return revisionMetrics({ narrative: text }, { passed: false, qualityResult: { errors } });
  };
  const previous = getMetrics(prose);
  const candidate = getMetrics(prose.replace('我用手指摸过木板，掌心又按住边缘。', '一块木牌钉在木柱上。'));
  assert.ok(candidate.defects.action_microloop < previous.defects.action_microloop);
  assert.ok(candidate.defects.body_channel_overuse < previous.defects.body_channel_overuse);
  assert.equal(compareRevision(previous, candidate).accepted, true);
  assert.equal(compareRevision(previous, { ...candidate, defects: { ...candidate.defects, unchosen_tool_action: 1 } }).accepted, false);
  const inspection = { qualityResult: { errors: [{ code: 'action_microloop', severity: 'high' }, { code: 'body_channel_overuse', severity: 'high' }] } };
  assert.equal(focusRevision(inspection, 2).errors.length, 2);
});
