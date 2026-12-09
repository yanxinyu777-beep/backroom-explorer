import test from 'node:test';
import assert from 'node:assert/strict';
import { planSentenceRepairs, sentenceReplacementVariants, buildSentenceEditorPrompt } from './sentence-editor.js';

test('仅改精确定位的完整句子，前后段落逐字锁定', () => {
  const before = '砖墙是白色。'.repeat(60);
  const after = '这里由走廊连接。'.repeat(30);
  const narrative = `${before}\n\n水泥地干燥又平整。我望着门框。\n\n${after}`;
  const plan = planSentenceRepairs(narrative, [{ code: 'unsupported_scene_assertion', severity: 'high', message: '缺少干燥的依据', details: ['水泥地干燥又平整'] }]);
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.targets[0].index, 0);
  assert.equal(plan.targets[0].sentenceIndex, 60);
  const variants = sentenceReplacementVariants(plan, { replacements: [{ index: plan.targets[0].index, text: '眼前只有崭新的水泥地。' }] });
  assert.equal(variants.length, 1);
  assert.equal(variants[0].narrative, `${before}\n\n眼前只有崭新的水泥地。我望着门框。\n\n${after}`);
  assert.ok(buildSentenceEditorPrompt(plan, { writingFacts: ['墙面白色。'], levelFacts: { allowedFacts: ['不应展示的旧实验。'] } }).includes('墙面白色'));
  assert.ok(!buildSentenceEditorPrompt(plan, { writingFacts: ['墙面白色。'], levelFacts: { allowedFacts: ['不应展示的旧实验。'] } }).includes('旧实验'));
});

test('多个离散句子用连续局部编号，不把全文位置交给弱模型猜测', () => {
  const narrative = ['正确句。'.repeat(10), '我伸手触摸了墙面。', '正确句。'.repeat(15), '我走回了另一间房。'].join('\n\n');
  const plan = planSentenceRepairs(narrative, [
    { code: 'unchosen_contact_action', severity: 'high', message: '未选接触', details: ['我伸手触摸了墙面'] },
    { code: 'unauthorized_relocation', severity: 'high', message: '未选移动', details: ['我走回了另一间房'] },
  ]);
  assert.deepEqual(plan.targets.map(({ index }) => index), [0, 1]);
  assert.deepEqual(plan.targets.map(({ sentenceIndex }) => sentenceIndex), [10, 26]);
});

test('含糊短词不定位，越权或重复索引拒绝，不删除整章补字', () => {
  assert.equal(planSentenceRepairs('我留在门前。', [{ code: 'stationary_report_loop', severity: 'high', details: ['留在'] }]), null);
  const plan = { narrative: '墙面是白色。'.repeat(110), targets: [{ index: 0, start: 0, end: 6 }], minimumNarrativeHan: 500 };
  assert.deepEqual(sentenceReplacementVariants(plan, { replacements: [{ index: 1, text: '新增' }] }), []);
  assert.deepEqual(sentenceReplacementVariants(plan, { replacements: [{ index: 0, text: '一' }, { index: 0, text: '二' }] }), []);
});

test('不能用前四个局部句子藏住整章反复汇报或未定位问题', () => {
  const narrative = '洗手台旁边嵌着一面大镜子。\n\n我只站在这里没有动作。';
  const exact = { code: 'unsupported_scene_assertion', severity: 'high', message: '无源镜子', details: ['洗手台旁边嵌着一面大镜子'] };
  assert.equal(planSentenceRepairs(narrative, [exact, {
    code: 'non_action_reassurance_loop', severity: 'high', message: '反复不行动', details: ['站在原地'],
  }]), null);
  assert.equal(planSentenceRepairs(narrative, [exact, {
    code: 'unsupported_direct_observation', severity: 'high', details: ['不在这份正文中的长句'],
  }]), null);
  const sentences = Array.from({ length: 5 }, (_, index) => `第${index}处墙面有一面大镜子。`);
  assert.equal(planSentenceRepairs(sentences.join(''), [{ ...exact, details: sentences }]), null);
});

test('局部事实修复给弱模型精确错误短语，不把全章类别列表粘给每一句', () => {
  const narrative = '洗手台旁边嵌着一面大镜子，白光照着墙面。';
  const plan = planSentenceRepairs(narrative, [{ code: 'unsupported_scene_assertion', severity: 'high',
    message: '全章还有镜面、接缝、功能等错误', details: [narrative], unsupportedDetails: [{
      evidence: narrative, fragment: '大镜子', identity: '镜面结构', pruneMode: 'sentence',
    }] }]);
  assert.match(plan.targets[0].reasons[0], /删除无来源的“大镜子”（镜面结构）/u);
  assert.doesNotMatch(plan.targets[0].reasons[0], /接缝|功能/u);
});
