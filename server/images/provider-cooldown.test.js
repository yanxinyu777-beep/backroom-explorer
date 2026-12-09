import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderCooldown } from './provider-cooldown.js';
import { GenerationBudget } from '../generation-budget.js';

test('429冷却共享、遵循Retry-After且等待不占用或刷新生成账本', async () => {
  let now = 1000; const waits = [];
  const cooldown = createProviderCooldown({ now: () => now, wait: async (ms) => { waits.push(ms); now += ms; } });
  const budget = new GenerationBudget({ now: () => now });
  assert.equal(cooldown.defer(null), 30000);
  assert.equal(cooldown.defer('2'), 2000);
  await cooldown.ready(budget.signal('visionHttp'));
  assert.deepEqual(waits, [30000]);
  assert.equal(budget.startedAt, 1000);
  assert.equal(budget.used.visionHttp, 0);
  assert.equal(cooldown.defer('120'), 60000);
  await cooldown.ready();
  assert.deepEqual(waits, [30000, 60000]);
});

test('冷却期间取消，不启动下一次HTTP；已取消也立即退出', async () => {
  const cooldown = createProviderCooldown(); cooldown.defer('60');
  const controller = new AbortController();
  const pending = cooldown.ready(controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(cooldown.ready(controller.signal), { name: 'AbortError' });
});
