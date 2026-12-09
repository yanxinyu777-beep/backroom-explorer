import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderQueue } from './provider-queue.js';
import { GenerationBudget, withGenerationBudget, spendGenerationBudget } from './generation-budget.js';

test('图片请求串行排队，取消中间等待不阻塞后续，也不串用其他操作预算', async () => {
  const queue = createProviderQueue(1);
  const budgets = [new GenerationBudget(), new GenerationBudget(), new GenerationBudget()];
  let release;
  const first = withGenerationBudget(budgets[0], () => queue.run(async () => {
    spendGenerationBudget('imageHttp');
    await new Promise((resolve) => { release = resolve; });
  }));
  await Promise.resolve();
  const controller = new AbortController();
  const second = withGenerationBudget(budgets[1], () => queue.run(() => spendGenerationBudget('imageHttp'), controller.signal));
  const third = withGenerationBudget(budgets[2], () => queue.run(() => spendGenerationBudget('imageHttp')));
  assert.deepEqual(queue.snapshot(), { active: 1, waiting: 2 });
  controller.abort();
  await assert.rejects(second, { name: 'AbortError' });
  release();
  await Promise.all([first, third]);
  assert.deepEqual(budgets.map((budget) => budget.used.imageHttp), [1, 0, 1]);
});
