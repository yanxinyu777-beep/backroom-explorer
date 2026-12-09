import test from 'node:test';
import assert from 'node:assert/strict';
import { callWithDeadline } from './model-deadline.js';

test('单次创作超时传递取消给上游，不仅放弃等待', async () => {
  let upstream;
  await assert.rejects(callWithDeadline((signal) => {
    upstream = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, { timeoutMs: 10, label: 'test_timeout' }), { code: 'SCENE_MODEL_TIMEOUT' });
  assert.equal(upstream.aborted, true);
});

test('用户取消和正常完成互相隔离；已取消不创建新请求', async () => {
  const parent = new AbortController();
  let upstream;
  const work = callWithDeadline((signal) => { upstream = signal; return new Promise(() => {}); }, { signal: parent.signal, timeoutMs: 1000, label: 'timeout' });
  parent.abort(new Error('user_cancelled'));
  await assert.rejects(work, /user_cancelled/u);
  assert.equal(upstream.aborted, true);
  await assert.rejects(callWithDeadline(() => { throw new Error('must_not_run'); }, { signal: parent.signal, timeoutMs: 1, label: 'timeout' }), /user_cancelled/u);
  assert.equal(await callWithDeadline(async () => 'done', { timeoutMs: 1000, label: 'timeout' }), 'done');
});
