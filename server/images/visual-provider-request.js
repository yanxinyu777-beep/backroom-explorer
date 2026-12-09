import { currentGenerationBudget, spendGenerationBudget } from '../generation-budget.js';
import { classifyBigModelProviderError } from './bigmodel-provider-error.js';

export const VISUAL_PROVIDER_RETRY_LIMIT = 1;
export const FREE_VISUAL_PROVIDER_MODEL = 'glm-4.1v-thinking-flash';

// Minimum for genuinely NEW pixels in the three-shot source-free path.
// Wide: independent opening inspection + blind frame(s) + final joint review.
// Detail: blind frame(s) + final. Near: physical inspection + final; the
// actual receipt plan can require an additional outstanding blind review.
export function newSceneSetReviewFloor(slots) {
  const set=new Set(slots);
  if(!set.size || [...set].some(n=>!Number.isInteger(n)||n<0||n>2))throw new TypeError('Invalid prospective image slots');
  return 1+Number(set.has(0)||set.has(1))+Number(set.has(0))+Number(set.has(2));
}

export function assertVisualStageCapacity(requiredRequests, reviewStage = 'scene-review', budget = currentGenerationBudget()) {
  if (!Number.isInteger(requiredRequests) || requiredRequests < 1) throw new TypeError('Invalid visual stage request count');
  if (!budget) return;
  if (budget.remainingMs('visionHttp') <= 0) throw budget.fail('visionHttp_deadline');
  const remainingRequests = Math.max(0, budget.limits.visionHttp - budget.used.visionHttp);
  if (!remainingRequests) throw budget.fail('visionHttp');
  if (remainingRequests < requiredRequests) throw Object.assign(new Error('原图片复核额度不足以完成剩余检查，现有原图与进度已保留。'), {
    code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', retryable: false, reviewFailurePhase: 'stage_budget',
    reviewStage, requiredRequests, remainingRequests,
  });
}

// Provider transport availability is not a verdict about retained pixels.
// Never attach prompts, images, credentials, or the provider's raw message.
export function visualProviderFailure(payload, status) {
  return Object.assign(new Error('IMAGE_REVIEW_UNAVAILABLE'), {
    ...classifyBigModelProviderError(payload, status), code: 'IMAGE_REVIEW_UNAVAILABLE', stage: 'vision-provider',
  });
}

/** A transport retry repeats the same review request only after cooldown; it
 * never consumes a format-repair attempt, clears a real defect, changes the
 * sealed route, or renews the action ledger. One shared retry is available
 * across all format attempts made by a single reviewer call. */
export function createVisualProviderRequest({ endpoint, apiKey, fetchImpl = fetch,
  cooldown, signal, timeoutMs = 45000, reserveRemainingRequests = () => 0, reviewStage = () => 'scene-review', localOnly = false } = {}) {
  let transportRetries = 0;
  const reserved = () => {
    const count = typeof reserveRemainingRequests === 'function' ? reserveRemainingRequests() : reserveRemainingRequests;
    if (!Number.isInteger(count) || count < 0) throw new TypeError('Invalid visual stage reservation');
    return count;
  };
  const headroom = (waitMs = 0) => {
    const budget = currentGenerationBudget();
    return !budget || budget.used.visionHttp + reserved() < budget.limits.visionHttp
      && budget.remainingMs('visionHttp') > waitMs + 10000;
  };
  const assertCapacity = () => assertVisualStageCapacity(reserved() + 1, typeof reviewStage === 'function' ? reviewStage() : reviewStage);
  const request = async function request(body) {
    // Explicit local-only observers are protocol fixtures, not an uncharged
    // transport. Deny before cooldown, budget spend or fetch, even if a
    // supposedly local callback accidentally forwards to the real observer.
    if (localOnly) throw Object.assign(new Error('Local-only image observation cannot request HTTP.'), {
      code: 'IMAGE_REVIEW_LOCAL_ONLY_HTTP_FORBIDDEN', retryable: false,
    });
    signal?.throwIfAborted?.();
    // Check the actual wire payload, not just body.model: a wrapper's
    // toJSON/getter or an edit while awaiting cooldown must not switch a
    // credential-bearing request to another (possibly paid) model. Reuse
    // this same immutable serialized request for every transport retry.
    let wireBody;
    try {
      wireBody = JSON.stringify(body);
      if (JSON.parse(wireBody)?.model !== FREE_VISUAL_PROVIDER_MODEL) throw new TypeError();
    } catch {
      throw Object.assign(new Error('Only the configured free image-review model is permitted.'), {
        code: 'IMAGE_REVIEW_MODEL_FORBIDDEN', retryable: false,
      });
    }
    for (;;) {
      signal?.throwIfAborted?.();
      assertCapacity();
      await cooldown.ready(currentGenerationBudget()?.signal('visionHttp', signal) ?? signal);
      assertCapacity();
      const actionSignal = spendGenerationBudget('visionHttp', signal);
      const requestSignal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(actionSignal ? [actionSignal] : [])]);
      const started = performance.now();
      let response; let payload; let error;
      try {
        response = await fetchImpl(endpoint, { method: 'POST', signal: requestSignal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: wireBody });
        currentGenerationBudget()?.record('visionHttp', response.status, Math.round(performance.now() - started));
        try { payload = await response.json(); }
        catch {
          if (!response.ok) payload = {};
          else throw Object.assign(new Error('IMAGE_REVIEW_PROVIDER_INVALID'), {
            code: 'IMAGE_REVIEW_PROVIDER_INVALID', stage: 'vision-provider', retryable: false,
            reason: 'invalid_provider_response', semanticFailure: false,
          });
        }
        if (response.ok && !payload?.error) return payload;
        error = visualProviderFailure(payload, response.status);
      } catch (caught) {
        // An action/user abort is final, not an invitation to send a new HTTP.
        if (signal?.aborted || actionSignal?.aborted) throw signal?.reason ?? actionSignal?.reason ?? caught;
        if (caught?.code) throw caught;
        currentGenerationBudget()?.record('visionHttp', caught?.name === 'TimeoutError' ? 'timeout' : 'network_error',
          Math.round(performance.now() - started));
        error = Object.assign(new Error('IMAGE_REVIEW_UNAVAILABLE'), {
          code: 'IMAGE_REVIEW_UNAVAILABLE', retryable: true, stage: 'vision-provider', semanticFailure: false,
          reason: requestSignal.aborted ? 'request_timeout' : 'network_unavailable',
        });
      }
      if (error.retryable) error.retryAfterMs = cooldown.defer(response?.headers?.get('retry-after'));
      error.transportRetries = transportRetries;
      if (!error.retryable || transportRetries >= VISUAL_PROVIDER_RETRY_LIMIT || !headroom(error.retryAfterMs)) throw error;
      transportRetries++;
    }
  };
  request.hasCapacity = () => headroom();
  return request;
}
