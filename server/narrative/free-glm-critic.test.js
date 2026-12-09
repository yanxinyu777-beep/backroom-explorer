import test from 'node:test';
import assert from 'node:assert/strict';
import { completeGroundedCritic, FREE_GLM_CRITIC_MODEL, FREE_GLM_CRITIC_ENDPOINT } from './free-glm-critic.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../generation-budget.js';
import { createBigModelReviewRuntime } from '../bigmodel-review-runtime.js';
import { bigModelReviewRuntime } from '../bigmodel-review-runtime.js';
import { createProviderCooldown } from '../images/provider-cooldown.js';
import { reviewSceneImageSet } from '../images/scene-visual-review.js';
const task = { system: 'same short system', user: 'full source/action/state and [T1] original ending', reviewStage: 'source-semantic', maxTokens: 3000, temperature: 0.1 };
const frame = (content = '{"issues":[]}', finish = 'stop') => ({ model: FREE_GLM_CRITIC_MODEL,
  choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content, reasoning_content: 'private reasoning is not verdict' } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(),
  text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload) });
function setup() {
  let now = 0; let calls = 0; const requests = []; const metadata = []; const evidence = [];
  const budget = new GenerationBudget({ now: () => now, limits: { ...GENERATION_LIMITS, textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0 } });
  const cooldown = createProviderCooldown({ now: () => now, wait: async ms => { now += ms; } });
  const runtime = createBigModelReviewRuntime({ cooldown });
  let next = response(frame());
  const dependencies = { apiKey: 'PRIVATE-FAKE-KEY', runtime, fetchImpl: async (url, options) => {
    calls++; requests.push({ url, options }); return typeof next === 'function' ? next() : next;
  } };
  const invoke = (input = task) => withGenerationBudget(budget, () => completeGroundedCritic({ ...input,
    onResponseMetadata: value => metadata.push(value), onResponseEvidence: value => evidence.push(value) }, dependencies));
  return { budget, runtime, metadata, evidence, requests, invoke, calls: () => calls,
    setNext: value => { next = value; }, setNow: value => { now = value; } };
}

test('free critic sends the exact original text task once and charges text, never image/vision', async () => {
  const s = setup(); assert.deepEqual(await s.invoke(), { issues: [] });
  assert.equal(s.calls(), 1); assert.deepEqual(s.budget.used, { textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0 });
  assert.equal(s.requests[0].url, FREE_GLM_CRITIC_ENDPOINT);
  const body = JSON.parse(s.requests[0].options.body);
  assert.deepEqual(body, { model: FREE_GLM_CRITIC_MODEL, stream: false, max_tokens: 3000, temperature: 0.1,
    messages: [{ role: 'system', content: task.system }, { role: 'user', content: task.user }] });
  assert.equal(s.evidence[0].providerPayload.choices[0].message.reasoning_content, 'private reasoning is not verdict');
  assert.equal(s.evidence[0].rawContent, '{"issues":[]}'); assert.equal(s.metadata[0].completionEvidence.complete, true);
  assert.equal(s.metadata[0].requestSha256, s.evidence[0].requestSha256);
  assert.doesNotMatch(JSON.stringify(s.metadata), /PRIVATE|reasoning|same short system|full source/);
  await assert.rejects(s.invoke(), { code: 'GENERATION_BUDGET_EXHAUSTED' }); assert.equal(s.calls(), 1);
});

test('critic rejects authorship, model/endpoint overrides and malformed task before charging or fetch', async () => {
  for (const input of [{ ...task, reviewStage: 'prose' }, { ...task, reviewStage: 'edit' }, { ...task, outputMode: 'prose' },
    { ...task, model: 'paid-model' }, { ...task, endpoint: 'https://example.test' }, { ...task, user: '' },
    { ...task, maxTokens: 3001 }, { ...task, temperature: 0.8 }]) {
    const s = setup(); await assert.rejects(s.invoke(input), { code: 'FREE_GLM_CRITIC_INPUT' });
    assert.equal(s.calls(), 0); assert.equal(s.budget.used.textCalls, 0);
  }
  const s = setup(); await assert.rejects(completeGroundedCritic(task, { apiKey: 'fake', runtime: s.runtime }), { code: 'FREE_GLM_CRITIC_BUDGET_REQUIRED' });
});

test('malformed/duplicate JSON and unusual termination preserve complete raw negative payload privately', async () => {
  for (const [content, finish, expected] of [['{"issues":[{"reason":"negative"}],"issues":[]}', 'stop', 'FREE_GLM_CRITIC_JSON_INVALID'],
    ['{"issues":[]} junk negative tail', 'stop', 'FREE_GLM_CRITIC_JSON_INVALID'],
    ['<think>negative</think>{"issues":[]}', 'stop', 'FREE_GLM_CRITIC_JSON_INVALID'],
    ['{"issues":[{"kind":"fact","sentence":"T1","reason":"negative"}]}', 'length', 'FREE_GLM_CRITIC_INCOMPLETE'],
    ['{"issues":[]}', null, 'FREE_GLM_CRITIC_INCOMPLETE']]) {
    const s = setup(); s.setNext(response(frame(content, finish)));
    await assert.rejects(s.invoke(), { code: expected }); assert.equal(s.calls(), 1);
    assert.equal(s.evidence[0].rawContent, content); assert.equal(s.evidence[0].providerPayload.choices[0].message.content, content);
    assert.equal(s.budget.used.visionHttp, 0); assert.equal(s.metadata.length, 1);
  }
});

test('unknown response JSON fields are not silently discarded', async () => {
  const s = setup(); s.setNext(response(frame('{"issues":[],"unknown":{"negative":"retain"}}')));
  assert.deepEqual(await s.invoke(), { issues: [], unknown: { negative: 'retain' } });
});

test('wrong model, tool output, refusal, multiple choices and output cap cannot claim complete', async () => {
  const variants = [p => { p.model = 'different'; }, p => { p.choices.push(p.choices[0]); },
    p => { p.choices[0].message.tool_calls = [{ function: 'negative' }]; },
    p => { p.choices[0].message.refusal = 'cannot judge'; }, p => { p.choices[0].delta = {}; },
    p => { p.usage.completion_tokens = 3000; p.usage.total_tokens = 3100; }];
  for (const mutate of variants) {
    const s = setup(); const payload = frame(); mutate(payload); s.setNext(response(payload));
    await assert.rejects(s.invoke(), { code: 'FREE_GLM_CRITIC_INCOMPLETE' });
    assert.equal(s.evidence.length, 1); assert.equal(s.metadata[0].completionEvidence.complete, false);
  }
});

test('provider 429/overload/network failures make exactly one attempt and preserve fixed budget/start', async () => {
  for (const next of [response({ error: { code: '1305', message: 'private error' } }, 200), response({}, 429),
    () => { throw new TypeError('private network'); }, response('provider non JSON negative', 200)]) {
    const s = setup(); s.setNext(next); await assert.rejects(s.invoke());
    assert.equal(s.calls(), 1); assert.equal(s.budget.used.textHttp, 1); assert.equal(s.budget.startedAt, 0);
  }
});

test('queue/cooldown/response elapsed time belongs to original text deadline; no late verdict', async () => {
  const queued = setup(); let release; const gate = new Promise(resolve => { release = resolve; });
  const busy = queued.runtime.queue.run(() => gate); const pending = queued.invoke();
  await new Promise(resolve => setImmediate(resolve)); queued.setNow(270001); release(); await busy;
  await assert.rejects(pending, { code: 'GENERATION_BUDGET_EXHAUSTED' }); assert.equal(queued.calls(), 0);
  const cooled = setup(); cooled.runtime.cooldown.defer('270'); cooled.setNow(269999);
  // A custom ready hook simulates elapsed cooldown with the original clock.
  cooled.runtime.cooldown.ready = async () => { cooled.setNow(270001); };
  await assert.rejects(cooled.invoke(), { code: 'GENERATION_BUDGET_EXHAUSTED' }); assert.equal(cooled.calls(), 0);
  const late = setup(); late.setNext(() => { late.setNow(270001); return response(frame()); });
  await assert.rejects(late.invoke(), { code: 'GENERATION_BUDGET_EXHAUSTED' }); assert.equal(late.calls(), 1);
  assert.equal(late.evidence.length, 1); assert.equal(late.metadata[0].completionEvidence.complete, false);
});

test('cancelled queued critic cannot spend HTTP or interfere with another review owner', async () => {
  const s = setup(); let release; const gate = new Promise(resolve => { release = resolve; });
  const busy = s.runtime.queue.run(() => gate); const controller = new AbortController();
  const pending = s.invoke({ ...task, signal: controller.signal });
  const rejected = assert.rejects(pending, /cancel owner/); controller.abort(new Error('cancel owner')); await rejected;
  assert.equal(s.calls(), 0); assert.equal(s.budget.used.textHttp, 0); release(); await busy;
});

test('private diagnostics are awaited but their mutations cannot manufacture normal completion', async () => {
  const s = setup(); let saved = false;
  const payload = frame('{"issues":[]}', 'length');
  await assert.rejects(withGenerationBudget(s.budget, () => completeGroundedCritic({ ...task,
    onResponseEvidence: async evidence => { await new Promise(resolve => setImmediate(resolve)); saved = true;
      evidence.providerPayload.choices[0].finish_reason = 'stop'; },
    onResponseMetadata: metadata => { metadata.completionEvidence.complete = true; },
  }, { ...s.dependencies, apiKey: 'offline-key', runtime: s.runtime, fetchImpl: async () => response(payload) })), { code: 'FREE_GLM_CRITIC_INCOMPLETE' });
  assert.equal(saved, true);
});

test('actual visual and text review entry points share the singleton queue and keep their own ledgers', async () => {
  const previousKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-shared-review-only';
  const visualBudget = new GenerationBudget(), criticBudget = new GenerationBudget();
  let release; let announce; const gate = new Promise(resolve => { release = resolve; }); const started = new Promise(resolve => { announce = resolve; });
  let criticCalls = 0; const visualPayload = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
    images: [0, 1, 2].map(index => ({ index, observed: '白色瓷砖空间，灯光稳定。', counts: {}, issues: [], uncertain: false })), setIssues: [] }) } }] };
  try {
    const buffers = [0, 1, 2].map(index => Buffer.from(`offline-shared-v41-${index}`));
    const visual = withGenerationBudget(visualBudget, () => reviewSceneImageSet(buffers, {
      evidence: '白色瓷砖空间，灯光稳定。', amendmentStore: { read: async () => [] }, observationStore: { read: async () => null },
      fetchImpl: async () => { announce(); await gate; return { ok: true, status: 200, json: async () => visualPayload }; },
    }));
    await started;
    const critic = withGenerationBudget(criticBudget, () => completeGroundedCritic(task, { apiKey: 'offline-key',
      fetchImpl: async () => { criticCalls++; return response(frame()); } }));
    await new Promise(resolve => setImmediate(resolve)); assert.equal(criticCalls, 0);
    assert.deepEqual(bigModelReviewRuntime.queue.snapshot(), { active: 1, waiting: 1 });
    release(); assert.equal((await visual).valid, true); assert.deepEqual(await critic, { issues: [] });
    assert.equal(visualBudget.used.visionHttp, 1); assert.equal(visualBudget.used.textHttp, 0);
    assert.equal(criticBudget.used.textHttp, 1); assert.equal(criticBudget.used.visionHttp, 0);
  } finally { release?.(); if (previousKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previousKey; }
});
