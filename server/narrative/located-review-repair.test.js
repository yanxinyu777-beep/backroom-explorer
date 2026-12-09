import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRepairPacket } from './repair-packet.js';
import { buildLocatedReviewRepairTask, applyLocatedReviewRepair } from './located-review-repair.js';
import { assembleSourceReviewRepairResponse, buildSourceReviewRepairTask } from './scene-generator.js';

const narrative = '白光留在墙上。\n\n我按了按墙面，想起从前住过的地方。\n\n那一份微小的惦念没有消失。';
const make = (text = narrative) => {
  const packet = compileRepairPacket(text, { qualityResult: { errors: [{ code: 'unchosen_contact_action',
    severity: 'high', message: '没有结算按墙。', details: ['我按了按墙面'] }] } });
  return buildLocatedReviewRepairTask({ narrative: text, packet, material: '只能观察，墙面有水雾。' });
};
const replacement = '我看着墙面的薄雾，想起从前住过的地方，那个房间也曾让我安心。';

test('局部JSON修复由程序锁定其它段，保留原段落分隔与全文复核需要', () => {
  const task = make(); assert.deepEqual(task.plan.targets, [2]);
  const result = applyLocatedReviewRepair(task.plan, { replacements: [{ paragraph: 2, text: replacement }] });
  assert.equal(result.valid, true);
  assert.equal(result.narrative, narrative.replace('我按了按墙面，想起从前住过的地方。', replacement));
  assert.deepEqual(result.appliedParagraphs, [2]);
  assert.match(task.system, /只回JSON/u); assert.match(task.user, /P2/u);
});

test('整篇压缩、漏段、重复段、越权编辑与短补丁均不能覆盖原稿', () => {
  const task = make();
  for (const response of [{ narrative: '压缩全篇。' }, { replacements: [] },
    { replacements: [{ paragraph: 1, text: replacement }] },
    { replacements: [{ paragraph: 2, text: '白墙。' }] },
    { replacements: [{ paragraph: 2, text: replacement, reason: '额外内容' }] },
    { replacements: [{ paragraph: 2, text: `${replacement}\n\n另起未授权段。` }] }]) {
    const result = applyLocatedReviewRepair(task.plan, response);
    assert.equal(result.valid, false); assert.equal(result.narrative, narrative);
  }
});

test('未定位或全篇关系不能冒充局部修复，原始问题不会被省略', () => {
  for (const errors of [[{ code: 'unlocated', severity: 'high', details: ['不在正文中'] }],
    [{ code: 'narrative_under_literary_floor', severity: 'high', message: '整篇不足。' }]]) {
    const packet = compileRepairPacket(narrative, { qualityResult: { errors } });
    assert.equal(buildLocatedReviewRepairTask({ narrative, packet, material: '' }), null);
  }
  const task = make();
  assert.equal(applyLocatedReviewRepair({ ...task.plan, narrative: narrative + '改动。' },
    { replacements: [{ paragraph: 2, text: replacement }] }).valid, false);
});

test('错误片段随准确段号保留，不再只给弱模型一个泛泛的物理类别', () => {
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [{ code: 'unsupported_scene_assertion',
    severity: 'high', message: '无依据断言。', details: ['我按了按墙面'],
    unsupportedDetails: [{ identity: '接触', evidence: '我按了按墙面', fragment: '按了按墙面' }] }] } });
  const task = buildLocatedReviewRepairTask({ narrative, packet, material: '仅观察。' });
  assert.match(task.user, /问题片段="按了按墙面"/u);
  assert.equal(task.user.split(narrative.split('\n\n')[1]).length - 1, 1);
});

test('实际修订收口不再把目标P1内容重排进锁定P2，也不全篇删词改句', () => {
  const original = '第一段只作离线接线测试。\n\n第二段必须原样锁定。\n\n第三段也保持原样。';
  const packet = compileRepairPacket(original, { qualityResult: { errors: [{
    code: 'awkward_prose', severity: 'high', message: '只修第一段。', details: ['第一段只作离线接线测试。'],
  }] } });
  const task = buildLocatedReviewRepairTask({ narrative: original, packet, material: '只修测试指定段。' });
  const replacement = '白光先落在墙上。' + '这一句只是在验证程序会不会把局部段落移动到锁定段，并不代表任何实际文学或事实批准。'.repeat(2);
  const result = assembleSourceReviewRepairResponse(task, { replacements: [{ paragraph: 1, text: replacement }] },
    { isFirstEntry: true });
  assert.equal(result.assembly.valid, true);
  assert.equal(result.scene.narrative, original.replace(packet.paragraphs[0].text, replacement));
  assert.equal(result.scene.narrative.split('\n\n')[1], '第二段必须原样锁定。');
});

test('计划中的目标、最低字数和定位也绑定原计划，不能悄悄改锁定范围', () => {
  const task = make();
  for (const corrupted of [{ ...task.plan, targets: [1] }, { ...task.plan, minimumNarrativeHan: 0 },
    { ...task.plan, paragraphs: task.plan.paragraphs.map((part, index) => index === 1 ? { ...part, end: part.end + 1 } : part) }]) {
    assert.equal(applyLocatedReviewRepair(corrupted, { replacements: [{ paragraph: 2, text: replacement }] }).reason, 'stale_plan');
  }
});

test('未定位的阻塞套话或机械诊断必须完整进入全篇修订，不能藏在锁定段外', () => {
  const inspection = { passed: false, qualityResult: { errors: [{ code: 'unchosen_contact_action',
    severity: 'high', message: '没有结算按墙。', details: ['我按了按墙面'] }] },
    clicheCheck: { cliches: { severity: 'high', count: 3, phrases: ['离线套话原始诊断'] },
      mechanical: { severity: 'high', count: 2, issues: ['离线机械原始诊断'] } } };
  const task = buildSourceReviewRepairTask({ action: '观察墙面', writingFacts: ['墙面有水雾。'] },
    { narrative }, inspection);
  assert.equal(task.plan, null);
  assert.match(task.user, /结构性修订/u);
  assert.match(task.user, /离线套话原始诊断/u);
  assert.match(task.user, /离线机械原始诊断/u);
});
