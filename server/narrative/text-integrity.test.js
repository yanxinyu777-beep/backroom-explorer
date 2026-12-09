import test from 'node:test';
import assert from 'node:assert/strict';
import { findTextIntegrityIssues } from './text-integrity.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('真实泳池稿的异常字符必须修整句；保留有来源的异文和普通英文', () => {
  const sentence = '想钻墙抵消掉امدۇ，显然做不到。';
  assert.deepEqual(findTextIntegrityIssues(sentence)[0].details, [sentence]);
  assert.equal(findTextIntegrityIssues('门牌写着 EXIT，旁边标记了 B2。').length, 0);
  assert.equal(findTextIntegrityIssues('门上刻着 مرحبا。', '门上的原文是 مرحبا。').length, 0);
  assert.equal(findTextIntegrityIssues('灯光�闪动。').length, 1);
  const result = validateSimplifiedSceneQuality({ narrative: sentence, situation: '' }, { sceneCard: { levelFacts: { allowedFacts: [] } } });
  assert.ok(result.errors.some(({ code }) => code === 'unsupported_text_fragment'));
});

test('删掉关联句后半截不能伪装成清理成功，正常并列与既然不误拦', () => {
  assert.equal(findTextIntegrityIssues('既不急着往前。')[0].code, 'unsupported_text_fragment');
  assert.deepEqual(findTextIntegrityIssues('既不急着往前，也不打算离开。既然没有答案，我便看着墙。'), []);
});

test('裁剪后的看向和孤立除了短语需要修整句，不删除主语来凑长度', () => {
  assert.ok(findTextIntegrityIssues('我抬头看向，一处街角显出模样。').length);
  assert.ok(findTextIntegrityIssues('目光扫过附近，除了零散的植物。').length);
  assert.deepEqual(findTextIntegrityIssues('目光扫过附近，除了零散的植物，再也没有别的东西。'), []);
  assert.deepEqual(findTextIntegrityIssues('我抬头看向街角。'), []);
});
