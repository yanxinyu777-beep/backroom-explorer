import test from 'node:test';
import assert from 'node:assert/strict';
import { createBigModelReviewRuntime, bigModelReviewRuntime } from './bigmodel-review-runtime.js';

test('review runtime exposes one frozen shared queue and cooldown, with isolated factory for tests', async () => {
  assert.ok(Object.isFrozen(bigModelReviewRuntime));
  assert.equal(typeof bigModelReviewRuntime.queue.run, 'function');
  assert.equal(typeof bigModelReviewRuntime.cooldown.ready, 'function');
  const runtime = createBigModelReviewRuntime();
  assert.notEqual(runtime.queue, bigModelReviewRuntime.queue);
  let release; const gate = new Promise(resolve => { release = resolve; }); let active = 0; let max = 0;
  const work = name => runtime.queue.run(async () => { max = Math.max(max, ++active); if (name === 'vision') await gate; active--; return name; });
  const first = work('vision'); const second = work('text');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runtime.queue.snapshot(), { active: 1, waiting: 1 });
  release(); assert.deepEqual(await Promise.all([first, second]), ['vision', 'text']); assert.equal(max, 1);
});
