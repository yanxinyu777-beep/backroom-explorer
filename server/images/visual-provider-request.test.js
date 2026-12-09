import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisualProviderRequest, visualProviderFailure, VISUAL_PROVIDER_RETRY_LIMIT, FREE_VISUAL_PROVIDER_MODEL } from './visual-provider-request.js';
import { createProviderCooldown } from './provider-cooldown.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';

function setup() {
  let now = 0; const waits = [];
  const cooldown = createProviderCooldown({ now: () => now,
    wait: async (ms) => { waits.push(ms); now += ms; } });
  return { cooldown, waits, budget: new GenerationBudget({ now: () => now }), now: () => now };
}
const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status,
  headers: new Headers({ 'retry-after': '1' }), json: async () => payload });
const overload = { error: { code: '1305', message: 'fixture overloaded, not scene semantics' } };
const success = { choices: [{ message: { content: 'fixture-format-data' } }] };

test('提供方200内1305与429/5xx均是暂时可用性；额度和鉴权不是语义失败且不重试', () => {
  assert.equal(VISUAL_PROVIDER_RETRY_LIMIT, 1);
  for (const [payload, status, reason] of [[overload, 200, 'provider_overloaded'],
    [{ error: { code: '1302' } }, 200, 'concurrency_limit'], [{}, 429, 'rate_limit'], [{}, 503, 'provider_unavailable']]) {
    const error = visualProviderFailure(payload, status);
    assert.equal(error.reason, reason); assert.equal(error.retryable, true);
    assert.equal(error.semanticFailure, false); assert.equal(error.stage, 'vision-provider');
  }
  for (const [payload, status] of [[{ error: { code: '1113' } }, 429], [{ error: { code: '1308' } }, 200],
    [{ error: { code: '1310' } }, 200], [{}, 401], [{}, 403], [{}, 400]]) {
    assert.equal(visualProviderFailure(payload, status).retryable, false);
  }
});

test('一次冷却后的传输重试保留完全相同请求，不更新账本或把过载当坏格式', async () => {
  const { cooldown, waits, budget } = setup(); const bodies = [];
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
    fetchImpl: async (_, options) => { bodies.push(options.body); return response(bodies.length === 1 ? overload : success); } });
  const body = { model: FREE_VISUAL_PROVIDER_MODEL, messages: [{ content: 'sealed-route-and-pixels' }] };
  const result = await withGenerationBudget(budget, () => request(body));
  assert.deepEqual(result, success); assert.equal(bodies.length, 2); assert.equal(bodies[0], bodies[1]);
  assert.equal(budget.used.visionHttp, 2); assert.equal(budget.startedAt, 0); assert.deepEqual(waits, [1000]);
  assert.deepEqual(body, { model: FREE_VISUAL_PROVIDER_MODEL, messages: [{ content: 'sealed-route-and-pixels' }] });
});

test('连续过载至多两HTTP，失败仍明确暂时可用性，不泄露原错误消息或消耗格式修正', async () => {
  const { cooldown, waits, budget } = setup(); let calls = 0;
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
    fetchImpl: async () => { calls++; return response(overload); } });
  await assert.rejects(withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })), (error) => {
    assert.equal(error.code, 'IMAGE_REVIEW_UNAVAILABLE'); assert.equal(error.retryable, true);
    assert.equal(error.reason, 'provider_overloaded'); assert.equal(error.transportRetries, 1);
    assert.equal(error.formatAttempts, undefined); assert.equal(error.reviewOutput, undefined);
    assert.doesNotMatch(error.message, /fixture overloaded/); return true;
  });
  assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2); assert.deepEqual(waits, [1000]);
});

test('仅剩一次visionHTTP或额度错误时不再发HTTP，冷却不新建行动预算', async () => {
  for (const quota of [false, true]) {
    const { cooldown, waits, budget } = setup(); budget.used.visionHttp = quota ? 0 : 3;
    let calls = 0;
    const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
      fetchImpl: async () => { calls++; return response(quota ? { error: { code: '1113' } } : overload); } });
    await assert.rejects(withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })),
      { code: 'IMAGE_REVIEW_UNAVAILABLE', retryable: !quota, reason: quota ? 'quota_limit' : 'provider_overloaded' });
    assert.equal(calls, 1); assert.deepEqual(waits, []); assert.equal(budget.used.visionHttp, quota ? 1 : 4);
  }
});

test('网络中断最多一次冷却重试；用户取消与无效提供方JSON不机械修格式', async () => {
  const { cooldown, waits, budget } = setup(); let calls = 0;
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
    fetchImpl: async () => { calls++; if (calls === 1) throw new TypeError('fixture network detail'); return response(success); } });
  assert.deepEqual(await withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })), success);
  assert.equal(calls, 2); assert.deepEqual(waits, [30000]);
  const controller = new AbortController(); controller.abort(new Error('fixture user cancel'));
  const canceled = createVisualProviderRequest({ cooldown, signal: controller.signal,
    fetchImpl: async () => { assert.fail('Canceled review must not fetch'); } });
  await assert.rejects(canceled({}), /fixture user cancel/);
  const isolated = setup(); let invalidCalls = 0;
  const invalid = createVisualProviderRequest({ ...isolated, endpoint: 'https://example.test/fixture', apiKey: 'fixture-only',
    fetchImpl: async () => { invalidCalls++; return { ok: true, status: 200, json: async () => { throw new SyntaxError('fixture envelope'); } }; } });
  await assert.rejects(withGenerationBudget(isolated.budget, () => invalid({ model: FREE_VISUAL_PROVIDER_MODEL })),
    { code: 'IMAGE_REVIEW_PROVIDER_INVALID', retryable: false, semanticFailure: false });
  assert.equal(invalidCalls, 1);
});

test('传输重试必须保留后续实际必做阶段，四阶段占满时一次过载只耗一次而不挤掉终审', async () => {
  const { cooldown, waits, budget } = setup(); let calls = 0;
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
    reserveRemainingRequests: () => 3, reviewStage: () => 'wide-openings',
    fetchImpl: async () => { calls++; return response(overload); } });
  await assert.rejects(withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })),
    { code: 'IMAGE_REVIEW_UNAVAILABLE', reason: 'provider_overloaded', transportRetries: 0 });
  assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1); assert.deepEqual(waits, []);
  assert.equal(budget.startedAt, 0); assert.equal(budget.limits.visionHttp, 4);
});

test('已知后续阶段缺额在任何HTTP前明确hold，缓存真实省下的额度才容许原账内重试', async () => {
  const { cooldown, budget } = setup(); let calls = 0; let reserved = 3;
  budget.used.visionHttp = 1;
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/fixture', apiKey: 'fixture-only', cooldown,
    reserveRemainingRequests: () => reserved, reviewStage: () => 'independent-pixels',
    fetchImpl: async () => { calls++; return response(calls === 1 ? overload : success); } });
  await assert.rejects(withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })), {
    code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', reviewStage: 'independent-pixels', requiredRequests: 4, remainingRequests: 3,
  });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 1);
  reserved = 1;
  assert.deepEqual(await withGenerationBudget(budget, () => request({ model: FREE_VISUAL_PROVIDER_MODEL })), success);
  assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 3);
  assert.equal(budget.startedAt, 0); assert.equal(budget.limits.visionHttp, 4);
});
