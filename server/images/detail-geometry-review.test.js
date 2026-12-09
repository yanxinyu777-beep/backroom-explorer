import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDetailGeometryReview } from './detail-geometry-review.js';

const good = { observed: '瓶盖与瓶口连接，水龙头各部件连接可见。', issues: [], uncertain: false,
  containerConnected: true, faucetConnected: true, packagingTextReadable: false };
test('单图细节审核只认完整明确判定，缺失和字符串布尔值不默认通过', () => {
  assert.equal(parseDetailGeometryReview(JSON.stringify(good)).valid, true);
  for (const bad of [{ ...good, uncertain: 'false' }, { ...good, faucetConnected: undefined },
    { ...good, observed: '' }, { ...good, issues: '' }, { valid: true }])
    assert.throws(() => parseDetailGeometryReview(JSON.stringify(bad)));
});
test('连接、可读文字、明确问题与不确定均不能被空issues覆盖', () => {
  for (const bad of [{ ...good, containerConnected: false }, { ...good, faucetConnected: false },
    { ...good, packagingTextReadable: true }, { ...good, observed: '瓶盖疑似有连接。' },
    { ...good, issues: ['悬浮零件'] }, { ...good, uncertain: true }])
    assert.equal(parseDetailGeometryReview(JSON.stringify(bad)).valid, false);
});
test('格式噪声不替代完整最终答复，也不从多份判定挑选通过', () => {
  assert.equal(parseDetailGeometryReview(`\x60\x60\x60json\n${JSON.stringify(good)}\n\x60\x60\x60`).valid, true);
  assert.throws(() => parseDetailGeometryReview(JSON.stringify(good).slice(0, -2)));
  assert.throws(() => parseDetailGeometryReview(`${JSON.stringify({ ...good, issues: ['错误连接'] })}\n${JSON.stringify(good)}`));
});

test('实际分离/异常观测不能被全true字段盖掉，明确无问题观测不误杀', () => {
  assert.equal(parseDetailGeometryReview(JSON.stringify({ ...good, observed: '瓶口上方有分离的小片，其他正常。' })).valid, false);
  assert.equal(parseDetailGeometryReview(JSON.stringify({ ...good, observed: '各器具无悬空、异常形状或错接。' })).valid, true);
});

test('完整思考前缀只保留最终JSON，未闭合/嵌套/第二个前缀不变成通过', () => {
  const final = `\x60\x60\x60json\n${JSON.stringify(good)}\n\x60\x60\x60`;
  assert.equal(parseDetailGeometryReview(`<think>Not a verdict.</think>\n${final}`).valid, true);
  for (const bad of [`<think>${final}`, `<think><think>Nested</think></think>${final}`,
    `<think>First</think><think>Second</think>${final}`]) assert.throws(() => parseDetailGeometryReview(bad));
});
