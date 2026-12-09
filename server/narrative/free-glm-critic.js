import crypto from 'node:crypto';
import { currentGenerationBudget, spendGenerationBudget } from '../generation-budget.js';
import { bigModelReviewRuntime } from '../bigmodel-review-runtime.js';
import { classifyBigModelProviderError } from '../images/bigmodel-provider-error.js';
import { FREE_VISUAL_PROVIDER_MODEL } from '../images/visual-provider-request.js';
import { parseStrictJsonObject } from '../strict-json-object.js';

export const FREE_GLM_CRITIC_MODEL = FREE_VISUAL_PROVIDER_MODEL;
export const FREE_GLM_CRITIC_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
export const FREE_GLM_CRITIC_VERSION = 'free-glm-text-critic-diagnostic-v1';
const stages = new Set(['initial-draft', 'source-semantic', 'narrative-progress']);
const allowedInput = new Set(['system', 'user', 'reviewStage', 'maxTokens', 'temperature', 'signal', 'onResponseEvidence', 'onResponseMetadata']);
const failure = (code, extra = {}) => Object.assign(new Error(code), { code, retryable: false, ...extra });
const numeric = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const nonempty = value => value !== undefined && value !== null && value !== ''
  && !(Array.isArray(value) && value.length === 0);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function checkInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw failure('FREE_GLM_CRITIC_INPUT');
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || !allowedInput.has(key)
    || !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) throw failure('FREE_GLM_CRITIC_INPUT');
  const { system, user, reviewStage, maxTokens = 3000, temperature = 0.1 } = input;
  if (typeof system !== 'string' || !system.trim() || typeof user !== 'string' || !user.trim()
    || !stages.has(reviewStage) || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 3000
    || temperature !== 0.1 || system.length + user.length > 30000
    || ['onResponseEvidence', 'onResponseMetadata'].some(key => input[key] !== undefined && typeof input[key] !== 'function')) {
    throw failure('FREE_GLM_CRITIC_INPUT');
  }
  return { system, user, reviewStage, maxTokens, temperature };
}

function metadataFor(payload, { status, httpOk, maxTokens, requestSha256, reviewStage, deadlineOpen, jsonValid }) {
  const choice = payload?.choices?.[0]; const message = choice?.message;
  const finish = choice?.finish_reason;
  const finishReason = ['stop', 'length', 'sensitive', 'content_filter', 'tool_calls', 'network_error'].includes(finish) ? finish : 'unknown';
  const promptTokens = numeric(payload?.usage?.prompt_tokens), completionTokens = numeric(payload?.usage?.completion_tokens);
  const flags = {
    httpSuccess: httpOk === true && Number.isInteger(status) && status >= 200 && status < 300,
    freeModelMatched: payload?.model === FREE_GLM_CRITIC_MODEL,
    singleAssistant: Array.isArray(payload?.choices) && payload.choices.length === 1 && choice?.index === 0 && message?.role === 'assistant',
    normalStop: finish === 'stop', noProviderError: !nonempty(payload?.error),
    noToolOrDelta: !Object.hasOwn(choice ?? {}, 'delta') && !nonempty(message?.tool_calls)
      && !nonempty(message?.function_call) && !nonempty(message?.refusal),
    nonemptyFinal: typeof message?.content === 'string' && Boolean(message.content.trim()),
    notTruncated: payload?.truncated !== true && choice?.truncated !== true && message?.truncated !== true,
    belowTokenLimit: completionTokens === null || completionTokens < maxTokens,
    deadlineOpen, jsonObjectValid: jsonValid,
  };
  return { provider: 'bigmodel-free-critic', model: FREE_GLM_CRITIC_MODEL, reviewStage, requestSha256, finishReason,
    promptTokens, completionTokens, totalTokens: numeric(payload?.usage?.total_tokens), requestedMaxTokens: maxTokens,
    tokenLimitReached: finish === 'length' || (completionTokens === null ? null : completionTokens >= maxTokens),
    completionEvidence: { version: FREE_GLM_CRITIC_VERSION, complete: Object.values(flags).every(value => value === true),
      basis: 'explicit-stop', flags },
  };
}

/** Diagnostic-only free critic. Never writes or rewrites prose, never falls
 * back to Spark, and never creates a quality receipt. One transport attempt.
 * dependencies exist for isolated fake-fetch tests, not user/model input. */
export async function completeGroundedCritic(input, { apiKey = process.env.BIGMODEL_API_KEY,
  fetchImpl = fetch, runtime = bigModelReviewRuntime, timeoutMs = 45000 } = {}) {
  const task = checkInput(input);
  const budget = currentGenerationBudget();
  if (!budget) throw failure('FREE_GLM_CRITIC_BUDGET_REQUIRED');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw failure('FREE_GLM_CRITIC_CREDENTIAL_MISSING');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 45000) throw failure('FREE_GLM_CRITIC_INPUT');
  const assertLive = () => {
    input.signal?.throwIfAborted?.();
    if (budget.remainingMs('textHttp') <= 0) throw budget.fail('textHttp_deadline');
  };
  assertLive();
  const body = JSON.stringify({ model: FREE_GLM_CRITIC_MODEL, stream: false, max_tokens: task.maxTokens,
    temperature: task.temperature, messages: [{ role: 'system', content: task.system }, { role: 'user', content: task.user }] });
  const requestSha256 = hash(body);
  const actionSignal = spendGenerationBudget('textCalls', input.signal);
  return runtime.queue.run(async () => {
    assertLive(); actionSignal?.throwIfAborted?.();
    await runtime.cooldown.ready(actionSignal); assertLive(); actionSignal?.throwIfAborted?.();
    const httpSignal = spendGenerationBudget('textHttp', actionSignal);
    const requestSignal = AbortSignal.any([AbortSignal.timeout(Math.min(timeoutMs, budget.remainingMs('textHttp'))),
      ...(httpSignal ? [httpSignal] : [])]);
    const started = performance.now(); let response; let rawProviderBody; let payload = null; let envelopeError = null;
    try {
      response = await fetchImpl(FREE_GLM_CRITIC_ENDPOINT, { method: 'POST', signal: requestSignal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body });
      budget.record('textHttp', response.status, Math.round(performance.now() - started));
      rawProviderBody = await response.text();
      try { payload = parseStrictJsonObject(rawProviderBody); }
      catch (error) { envelopeError = error.code ?? 'invalid_provider_json'; }
    } catch (error) {
      if (input.signal?.aborted) throw input.signal.reason ?? error;
      assertLive();
      budget.record('textHttp', requestSignal.aborted ? 'timeout' : 'network_error', Math.round(performance.now() - started));
      throw failure('FREE_GLM_CRITIC_UNAVAILABLE', { reason: requestSignal.aborted ? 'request_timeout' : 'network_unavailable', semanticFailure: false });
    }
    const rawContent = payload?.choices?.[0]?.message?.content;
    let result = null; let jsonError = null;
    try { result = parseStrictJsonObject(rawContent); }
    catch (error) { jsonError = { code: error.code ?? 'invalid_content_json', ...(error.duplicates ? { duplicates: error.duplicates } : {}) }; }
    const metadata = metadataFor(payload, { status: response.status, httpOk: response.ok, maxTokens: task.maxTokens,
      requestSha256, reviewStage: task.reviewStage, deadlineOpen: budget.remainingMs('textHttp') > 0 && !input.signal?.aborted,
      jsonValid: result !== null });
    // This callback is private and complete. Public metadata below contains
    // no source, body, reasoning text, credentials, provider ids or raw error.
    await input.onResponseEvidence?.({ version: FREE_GLM_CRITIC_VERSION, requestSha256, reviewStage: task.reviewStage,
      rawProviderBody, providerPayload: structuredClone(payload), rawContent: typeof rawContent === 'string' ? rawContent : null,
      ...(envelopeError ? { envelopeError } : {}), ...(jsonError ? { jsonError } : {}), metadata: structuredClone(metadata),
      diagnosticOnly: true, grantsQualityApproval: false });
    await input.onResponseMetadata?.(structuredClone(metadata));
    assertLive(); requestSignal.throwIfAborted();
    if (!response.ok || nonempty(payload?.error)) {
      const classified = classifyBigModelProviderError(payload, response.status);
      if (classified.retryable) runtime.cooldown.defer(response.headers?.get?.('retry-after'));
      throw failure('FREE_GLM_CRITIC_UNAVAILABLE', { ...classified, retryable: false, transportRetryable: classified.retryable });
    }
    if (envelopeError) throw failure('FREE_GLM_CRITIC_PROVIDER_INVALID');
    if (jsonError) throw failure('FREE_GLM_CRITIC_JSON_INVALID', { reviewTermination: metadata.completionEvidence });
    if (!metadata.completionEvidence.complete) throw failure('FREE_GLM_CRITIC_INCOMPLETE', {
      reviewResponse: result, reviewTermination: metadata.completionEvidence });
    return result;
  }, actionSignal);
}
