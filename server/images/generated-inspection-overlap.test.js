import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCogViewImageSet } from '../cogview.js';
import { GenerationBudget, spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createGeneratedInspectionOverlap } from './generated-inspection-overlap.js';

// Deliberately isolated timing doubles. No model HTTP, no real detector,
// no accepted artwork and no real asset or ledger write is implied.
const latch = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
const image = slot => ({ id: `fixture-${slot}`, source: 'generated' });
const plans = [{ slot: 1, prompt: 'fixture 1' }, { slot: 2, prompt: 'fixture 2' }];

test('槽1原件完成就查，而槽2仍等待；保留非连续批次的镜头编号与顺序', { timeout: 5000 }, async () => {
  const permitFirstWrite = latch(), permitSecond = latch(), firstInspect = latch(), permitInspection = latch(), secondQueued = latch();
  const persisted = new Set(); const seen = [];
  const overlap = createGeneratedInspectionOverlap({ inspect: async ({ image: original, spec, slot, batchIndex }) => {
    assert.ok(persisted.has(original.id), 'no native inspection can read an original before durable resolution');
    assert.equal(spec, plans[batchIndex]);
    seen.push([slot, batchIndex]);
    if (slot === 1) { firstInspect.release(); await permitInspection.promise; }
  } });
  const acquisition = generateCogViewImageSet({ promptSpecs: plans, onAssetReady: overlap.onAssetReady }, {
    resolveSlot: async ({ slot }) => {
      if (slot === 2) { secondQueued.release(); await permitSecond.promise; }
      else { assert.equal(slot, 1); await permitFirstWrite.promise; }
      const original = image(slot);
      persisted.add(original.id);
      return original;
    },
  });
  try {
    await secondQueued.promise;
    assert.deepEqual(seen, []);
    permitFirstWrite.release(); await firstInspect.promise;
    assert.deepEqual(seen, [[1, 0]]);
    assert.equal(persisted.has(image(2).id), false);
    permitSecond.release();
    assert.deepEqual(await acquisition, [image(1), image(2)], 'waiting native inspection must not block later acquisition');
    let complete = false;
    const inspection = overlap.finish().then(result => { assert.equal(result, undefined); complete = true; });
    assert.equal(complete, false);
    permitInspection.release(); await inspection;
    assert.deepEqual(seen, [[1, 0], [2, 1]]);
  } finally {
    for (const gate of [permitFirstWrite, permitSecond, permitInspection]) gate.release();
    await overlap.cancel();
  }
});

test('图片已留存但本地检查忙保持原错误，不会被变成生成失败、空槽或追加请求', async () => {
  const detectorBusy = Object.assign(new Error('unit native busy'), { code: 'IMAGE_DETECTOR_BUSY', retryable: false });
  const budget = new GenerationBudget(); const inspected = [];
  const overlap = createGeneratedInspectionOverlap({ inspect: async ({ slot }) => {
    inspected.push(slot);
    if (slot === 1) throw detectorBusy;
  } });
  try {
    await withGenerationBudget(budget, async () => {
      const result = await generateCogViewImageSet({ promptSpecs: plans, onAssetReady: overlap.onAssetReady }, {
        resolveSlot: async ({ slot }) => { spendGenerationBudget('imageHttp'); return image(slot); },
      });
      assert.deepEqual(result, [image(1), image(2)]);
      await assert.rejects(overlap.finish(), error => error === detectorBusy);
      assert.deepEqual(inspected, [1, 2]);
    });
    assert.equal(budget.used.imageHttp, 2); assert.equal(budget.used.visionHttp, 0);
  } finally { await overlap.cancel(); }
});

test('另外一槽生成故障时保留该故障，取消只通知本请求已登记的原件检查', async () => {
  const source = new AbortController(); const started = latch(); let localSignal; let checks = 0;
  const providerError = Object.assign(new Error('unit provider hold'), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', retryable: false });
  const overlap = createGeneratedInspectionOverlap({ signal: source.signal, inspect: ({ slot }, { signal }) => {
    assert.equal(slot, 1); checks++; localSignal = signal;
    started.release();
    return new Promise((_resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  } });
  const acquired = generateCogViewImageSet({ promptSpecs: plans, onAssetReady: overlap.onAssetReady }, {
    resolveSlot: async ({ slot }) => { if (slot === 2) { await started.promise; throw providerError; } return image(slot); },
  });
  try { await assert.rejects(acquired, error => error === providerError); }
  finally { await overlap.cancel(providerError); }
  assert.equal(source.signal.aborted, false);
  assert.equal(localSignal.reason, providerError);
  overlap.onAssetReady({ slot: 2 });
  assert.equal(checks, 1, 'a late event cannot start an unowned native check');
});

test('前景检查不提供正式批准；自定义生成未发事件时不阻塞，通知异常不是供应商错误', async () => {
  const overlap = createGeneratedInspectionOverlap({ inspect: async () => assert.fail('no event, no check') });
  assert.equal(await overlap.finish(), undefined);
  await overlap.cancel();
  const callbackError = new Error('unit observer failed'); let resolved = 0;
  await assert.rejects(generateCogViewImageSet({ promptSpecs: plans, onAssetReady: () => { throw callbackError; } }, {
    resolveSlot: async ({ slot }) => { resolved++; return image(slot); },
  }), error => error.code === 'IMAGE_PIPELINE_INTERRUPTED' && error.cause === callbackError && error.retryable === false);
  assert.equal(resolved, 2);
});

test('生成到检查间若原截止已过，跳过原生检查而非写成像素拒绝', async () => {
  let time = 1; const budget = new GenerationBudget({ now: () => time });
  await withGenerationBudget(budget, async () => {
    const overlap = createGeneratedInspectionOverlap({ inspect: async () => assert.fail('expired') });
    overlap.onAssetReady({ slot: 1 });
    time = budget.startedAt + budget.limits.totalMs;
    try { await assert.rejects(overlap.finish(), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' }); }
    finally { await overlap.cancel(); }
  });
});
