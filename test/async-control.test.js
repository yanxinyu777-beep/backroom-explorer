import test from 'node:test';
import assert from 'node:assert/strict';
import { readWithIdleTimeout, waitForRetry } from '../src/async-control.js';

function clock() {
  const pending = new Map();
  let serial = 0;
  return {
    pending,
    setTimeout(callback) { pending.set(++serial, callback); return serial; },
    clearTimeout(id) { pending.delete(id); },
    tick() { for (const [id, callback] of [...pending]) { pending.delete(id); callback(); } },
  };
}

test('逐块读取 SSE 后不积累 90 秒定时器，包括流结束', async () => {
  const timers = clock();
  for (let i = 0; i < 100; i++) {
    const value = { done: i === 99, value: i };
    assert.equal(await readWithIdleTimeout({ read: async () => value }, 90000, timers), value);
    assert.equal(timers.pending.size, 0);
  }
});

test('读失败和读超时都清理定时器，超时仍向调用方报告', async () => {
  const timers = clock();
  await assert.rejects(readWithIdleTimeout({ read: async () => { throw new Error('connection lost'); } }, 90000, timers), /connection lost/);
  assert.equal(timers.pending.size, 0);
  const waiting = readWithIdleTimeout({ read: () => new Promise(() => {}) }, 90000, timers);
  const rejection = assert.rejects(waiting, /长时间无响应/u);
  timers.tick();
  await rejection;
  assert.equal(timers.pending.size, 0);
});

test('取消游戏立即结束重试等待，不留下定时器或继续生成', async () => {
  const timers = clock();
  const controller = new AbortController();
  const waiting = waitForRetry(1200, controller.signal, timers);
  const rejection = assert.rejects(waiting, { name: 'AbortError' });
  controller.abort();
  await rejection;
  assert.equal(timers.pending.size, 0);
  await assert.rejects(waitForRetry(1200, controller.signal, timers), { name: 'AbortError' });
  assert.equal(timers.pending.size, 0);
});

test('未取消的等待正常完成', async () => {
  const timers = clock();
  const controller = new AbortController();
  const waiting = waitForRetry(1200, controller.signal, timers);
  timers.tick();
  await waiting;
  controller.abort();
  assert.equal(timers.pending.size, 0);
});
