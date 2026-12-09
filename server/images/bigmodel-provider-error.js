// Error codes are provider availability, not scene/image content verdicts.
// Keep only bounded, non-sensitive diagnostic fields, never raw messages.
export const IMAGE_CONTENT_BLOCKED = 'IMAGE_GENERATION_CONTENT_BLOCKED';
export function imageContentBlock(slot) {
  return Object.assign(new Error('Provider content policy blocked this shot.'), {
    code: IMAGE_CONTENT_BLOCKED, status:400, providerCode:'1301', reason:'content_policy_blocked',
    retryable:false, semanticFailure:false, stage:'image-provider',
    ...(Number.isInteger(slot)&&slot>=0&&slot<=2?{slot}:{}) });
}
export function classifyBigModelProviderError(payload, status, { imageGeneration=false }={}) {
  const raw=payload?.error?.code;
  // This is a confirmed CogView transport refusal, NOT a verdict about
  // pixels (there are none). Do not infer it from a message or sanitized
  // substring, or change how any vision/text service classifies a response.
  if(imageGeneration && status===400 && (raw==='1301'||raw===1301))
    return { status,providerCode:'1301',reason:'content_policy_blocked',retryable:false,semanticFailure:false };
  const providerCode = String(payload?.error?.code ?? '').replace(/[^a-z0-9_-]/giu, '').slice(0, 32);
  const message = String(payload?.error?.message ?? '');
  const quota = /^(?:1113|1308|1310)$/u.test(providerCode) || /余额|额度|配额/u.test(message);
  const reason = quota ? 'quota_limit'
    : providerCode === '1305' || /访问量过大|服务过载/u.test(message) ? 'provider_overloaded'
    : providerCode === '1302' || /并发|速率限制/u.test(message) ? 'concurrency_limit'
    : status === 429 ? 'rate_limit'
    : status >= 500 && status <= 599 ? 'provider_unavailable' : 'provider_rejected';
  return { status, providerCode, reason,
    retryable: ['provider_overloaded', 'concurrency_limit', 'rate_limit', 'provider_unavailable'].includes(reason),
    semanticFailure: false };
}
