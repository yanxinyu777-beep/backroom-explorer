import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { runSceneImageOperation } from '../index.js';
import { createImageOperationSignal } from './image-operation-signal.js';
import { reviewCompletedSceneImages } from '../backrooms.js';

const expired = error => error?.code === 'GENERATION_BUDGET_EXHAUSTED' && error.budgetKind === 'total_deadline';
const level = { slug: 'level-unit-route' };

test('独立补图路由编排拒绝无视取消后晚到的成功，不能依赖某个具体生成器才遵守总期限', async () => {
  let now = 419900;
  const budget = new GenerationBudget({ now: () => now }); budget.startedAt = 0;
  const route = new AbortController(); let calls = 0;
  await withGenerationBudget(budget, () => assert.rejects(runSceneImageOperation(level, { signal: route.signal }, {
    buildSceneImages: async (_selected, options) => {
      calls++; assert.ok(options.signal instanceof AbortSignal); assert.notEqual(options.signal, route.signal);
      now = 420001; return [{}, {}, {}];
    }, replayRetainedSceneImages: async () => assert.fail('live work cannot use the closed replay exception'),
  }), expired));
  assert.equal(calls, 1); assert.equal(budget.startedAt, 0); assert.equal(route.signal.aborted, false);
});

test('独立补图路由闭账只调用明确只读回放，缺准确批准就停止，原计数不改', async () => {
  const budget = new GenerationBudget({ now: () => 420001 }); budget.startedAt = 0; budget.used.visionHttp = 4;
  let replays = 0;
  await withGenerationBudget(budget, () => assert.rejects(runSceneImageOperation(level, {}, {
    buildSceneImages: async () => assert.fail('closed operation cannot enter fresh build'),
    replayRetainedSceneImages: async () => { replays++; return null; },
  }), expired));
  assert.equal(replays, 1); assert.equal(budget.used.visionHttp, 4); assert.deepEqual(budget.requests, []);
});

test('共用期限信号只安排原绝对期限的剩余毫秒，并主动取消尚未完成的本地等待', async () => {
  let now = 419900, callback; const delays = []; let cleared = 0, seenSignal;
  const budget = new GenerationBudget({ now: () => now }); budget.startedAt = 0;
  const operation = createImageOperationSignal(undefined, { budget,
    schedule: (fn, ms) => { callback = fn; delays.push(ms); return 42; },
    unschedule: timer => { assert.equal(timer, 42); cleared++; },
  });
  let started;
  const began = new Promise(resolve => { started = resolve; });
  const pending = operation.run(async signal => { seenSignal = signal; started(); await new Promise(() => {}); });
  const stopped = assert.rejects(pending, expired);
  await began; now = 420001; callback(); await stopped;
  assert.deepEqual(delays, [100]); assert.equal(cleared, 1);
  assert.equal(seenSignal.aborted, true); assert.equal(seenSignal.reason.code, 'GENERATION_BUDGET_EXHAUSTED');
});

test('总期限后审图晚到的positive不能写入封存批准，也不能被下一次只读恢复利用', async () => {
  let now = 419900, writes = 0;
  const budget = new GenerationBudget({ now: () => now }); budget.startedAt = 0;
  await withGenerationBudget(budget, () => assert.rejects(reviewCompletedSceneImages([{}, {}, {}], 'unit-late-review',
    '白瓷砖空房间。', undefined, { reviewStore: { recordResult: async () => { writes++; } },
      jointReview: async (_images, { reviewStore }) => {
        now = 420001; await reviewStore.recordResult({}, { valid: true }); return { valid: true };
      },
    }), expired));
  assert.equal(writes, 0); assert.deepEqual(budget.requests, []);
});
