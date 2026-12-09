import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createVisualProviderRequest } from './visual-provider-request.js';

const freeModel = 'glm-4.1v-thinking-flash';
const response = () => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop' }] }) });

test('持密钥审图HTTP边界仅允许唯一免费model，缺失/其它模型/包装器序列化替换均零花费拒绝', async () => {
  for (const body of [{}, null, { model: 'PAID_MODEL_AUDIT_FIXTURE' }, { model: 'glm-4.1v-thinking' },
    { model: [freeModel] }, { model: freeModel, toJSON: () => ({ model: 'PAID_MODEL_AUDIT_FIXTURE' }) }]) {
    const budget = new GenerationBudget(); let calls = 0; let cooldowns = 0;
    const request = createVisualProviderRequest({ endpoint: 'https://example.invalid/offline-model-fixture', apiKey: 'offline-only',
      cooldown: { ready: async () => { cooldowns++; }, defer: () => 0 },
      fetchImpl: async () => { calls++; return response(); } });
    await assert.rejects(withGenerationBudget(budget, () => request(body)), {
      code: 'IMAGE_REVIEW_MODEL_FORBIDDEN', retryable: false,
    });
    assert.equal(calls, 0); assert.equal(cooldowns, 0); assert.equal(budget.used.visionHttp, 0);
  }
});

test('免费model通过后固定同一份线请求，等待期间外部修改不能把实际HTTP变成其它model', async () => {
  const budget = new GenerationBudget(); const body = { model: freeModel, messages: [{ content: 'offline fixture' }] };
  let calls = 0;
  const request = createVisualProviderRequest({ endpoint: 'https://example.invalid/offline-model-fixture', apiKey: 'offline-only',
    cooldown: { ready: async () => { body.model = 'PAID_MODEL_AUDIT_FIXTURE'; }, defer: () => 0 },
    fetchImpl: async (_url, options) => { calls++; assert.equal(JSON.parse(options.body).model, freeModel); return response(); } });
  await withGenerationBudget(budget, () => request(body));
  assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
});
