import test from 'node:test';
import assert from 'node:assert/strict';
import { separateEditorialSignals, planEditorialRepairs } from './editorial-policy.js';
import { compareRevision } from './revision-progress.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('不同完整名词不能按共同子串收银合并为八次同义复读', () => {
  const narrative = ['收银员站在柜台后。收银机放在旁边。', '收银区包含一台设备。收银员抬头。', '收银机旁印着说明。收银区很宽。', '我看到收银员的衣服。收银机停着。', '柜台隔开两侧。'].join('\n\n');
  const issues = validateSimplifiedSceneQuality({ narrative }).errors.filter((issue) => issue.code === 'dynamic_phrase_repetition');
  assert.equal(issues.length, 0);
});

test('比喻及代词次数只作编辑信号；实际复读、篇幅和事实仍是硬问题', () => {
  const style = ['simile_overuse', 'focal_word_repetition', 'paragraph_first_person_overuse', 'first_person_pronoun_overuse'];
  const hard = ['narrative_too_short', 'unauthorized_relocation', 'unsupported_direct_observation', 'action_microloop', 'dynamic_phrase_repetition'];
  const errors = [...style, ...hard].map((code) => ({ code, severity: 'high' }));
  const warnings = [];
  separateEditorialSignals(errors, warnings);
  assert.deepEqual(errors.map((issue) => issue.code), hard);
  assert.deepEqual(new Set(warnings.map((issue) => issue.code)), new Set(style));
  assert.ok(warnings.every((issue) => issue.severity === 'low' && issue.category === 'editorial'));
});

test('可选润色只处理两段，不能用重写全文来追逐词频', () => {
  const paragraphs = ['我看门框，我记住门框。', '我看门缝，我想到门缝。', '我还在看，我听到风。', '光照着地面。', '远方露出一截台阶。'];
  const plan = planEditorialRepairs(paragraphs.join('\n\n'), [{ code: 'focal_word_repetition', details: [{ term: '门框' }, { term: '门缝' }] }]);
  assert.equal(plan.targets.length, 2);
  assert.deepEqual(plan.paragraphs, paragraphs);
});

test('可选润色必须实质降低编辑信号且硬规则不退步，否则保留原稿', () => {
  const previous = { digest: 'old', passed: true, han: 900, defects: {}, editorial: { simile_overuse: 2 } };
  assert.equal(compareRevision(previous, { ...previous, digest: 'same-quality' }).accepted, false);
  assert.equal(compareRevision(previous, { ...previous, digest: 'better', editorial: { simile_overuse: 1 } }).accepted, true);
  assert.equal(compareRevision(previous, { ...previous, digest: 'bad-facts', passed: false, editorial: {}, defects: { unauthorized_relocation: 1 } }).accepted, false);
});
