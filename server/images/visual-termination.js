export const VISUAL_TERMINATION_VERSION = 'visual-response-stop-v1';

export function isCompleteVisualTermination(value, depth = 0) {
  if (depth > 8 || value?.version !== VISUAL_TERMINATION_VERSION || value.complete !== true) return false;
  if (value.kind === 'composed-observations') return Array.isArray(value.components) && value.components.length > 0
    && value.components.length <= 8 && value.components.every(item => isCompleteVisualTermination(item, depth + 1));
  return value.finishReason === 'stop';
}

// Reusing two already observed frames and a new single-image physical
// observation performs no new blind HTTP. Preserve each real termination;
// do not manufacture a provider finish_reason for the composed observation.
export function combineCompleteVisualTerminations(components) {
  if (!Array.isArray(components) || !components.length || components.length > 8) throw new TypeError('Invalid visual termination components');
  components.forEach(item => requireStoredVisualTermination(item, 'composed_observation'));
  return { version: VISUAL_TERMINATION_VERSION, kind: 'composed-observations', complete: true, components: structuredClone(components) };
}

/** A closed JSON object is not proof that the provider completed its answer.
 * Missing/unknown/sensitive/length endings stay diagnostic, never approval. */
export function requireCompleteVisualResponse(payload, phase = 'visual') {
  const finish = payload?.choices?.[0]?.finish_reason;
  const finishReason = ['stop', 'length', 'sensitive', 'tool_calls', 'network_error'].includes(finish) ? finish : 'unknown';
  const termination = { version: VISUAL_TERMINATION_VERSION, finishReason,
    complete: finishReason === 'stop' && payload?.truncated !== true && payload?.choices?.[0]?.truncated !== true };
  if (!isCompleteVisualTermination(termination)) throw Object.assign(new Error('图片复核答复未完整结束，原图与进度已保留。'), {
    code: 'IMAGE_REVIEW_INCOMPLETE', retryable: false, terminalFailure: true,
    reviewFailurePhase: `${phase}_termination`, termination,
  });
  return termination;
}

export function requireStoredVisualTermination(value, phase = 'visual') {
  if (!isCompleteVisualTermination(value)) throw Object.assign(new Error('原图片观察缺少完整结束证据，不能据此批准画面。'), {
    code: 'IMAGE_REVIEW_HOLD_TERMINATION_PENDING', retryable: false, reviewFailurePhase: `${phase}_termination_pending`,
  });
  return value;
}
