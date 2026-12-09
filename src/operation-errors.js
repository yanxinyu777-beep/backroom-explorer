/** Keep one explanation when a main-operation rollback and its supporting
 * image request report the same cause. Distinct failures remain visible. */
export function repeatsOperationError(operationError, supportingError) {
  const clean = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
  const main = clean(operationError); const supporting = clean(supportingError);
  return Boolean(main && supporting && main.includes(supporting));
}

// Persist a disposition for the operation, not a provisional result or a
// new deadline. Only server-confirmed failures close a retry path. Transport
// loss and local detector failures don't prove there are no retained pixels.
const GENERATION_HOLD_KEY = 'backrooms-generation-hold-v1';
const CLOSED_CODES = new Set(['generation_original_unavailable', 'image_retained_result_unavailable',
  'story_completion_contract_stale', 'story_operation_input_conflict', 'story_draft_interrupted', 'image_source_scope_invalid',
  'image_slot_input_conflict', 'image_slot_original_unavailable',
  'image_current_scene_evidence_missing', 'quality_check_failed', 'writer_input_invalid',
  'TURN_TEXT_BINDING_INVALID', 'OPENING_COMMIT_INVALID', 'TRANSITION_COMMIT_INVALID']);
const READ_ONLY_CODES = new Set(['generation_budget_exhausted', 'image_review_stage_budget', 'image_review_presence_pending',
  'image_review_termination_pending', 'image_review_incomplete', 'image_generation_content_blocked']);
const VALID_CODE = /^[a-z][a-z\d_]{0,70}$/iu;

export function generationHoldForError(error, { readOnly = false, hasCandidate = false } = {}) {
  const code = error?.code;
  if (typeof code !== 'string' || !VALID_CODE.test(code)) return null;
  if (CLOSED_CODES.has(code) || (code === 'generation_budget_exhausted' && (readOnly
    || !hasCandidate && !/deadline/u.test(error.budgetKind || '')))) return { stage: 'closed', code };
  if (READ_ONLY_CODES.has(code) || (['image_generation_unavailable', 'image_review_unavailable'].includes(code)
    && error.reason === 'quota_limit')) return { stage: 'read-only', code };
  return null;
}

const holdStorageKey = operationId => typeof operationId === 'string' && operationId.length > 0 && operationId.length <= 128
  ? `${GENERATION_HOLD_KEY}:${encodeURIComponent(operationId)}` : '';
function validHold(value) {
  return (value?.stage === 'closed' || value?.stage === 'read-only') && typeof value.code === 'string' && VALID_CODE.test(value.code);
}
export function loadGenerationHold(operationId, storage) {
  try {
    const key = holdStorageKey(operationId);
    if (!key) return null;
    const value = JSON.parse((storage ?? globalThis.localStorage)?.getItem(key) ?? 'null');
    return validHold(value) ? value : null;
  } catch { return null; }
}
export function storeGenerationHold(operationId, hold, storage) {
  try {
    const key = holdStorageKey(operationId);
    if (!key || !validHold(hold)) return;
    const target = storage ?? globalThis.localStorage;
    // Do not revive a definitive miss after a different tab learns less.
    if (loadGenerationHold(operationId, target)?.stage === 'closed') return;
    target?.setItem(key, JSON.stringify({ stage: hold.stage, code: hold.code }));
  } catch { /* In-memory status and original server allowance still hold. */ }
}
export function clearGenerationHold(operationId, storage) {
  try { const key = holdStorageKey(operationId); if (key) (storage ?? globalThis.localStorage)?.removeItem(key); }
  catch { /* A stale status keyed to a completed ID cannot open a new one. */ }
}

export function closedGenerationMessage(hold) {
  if (hold?.code === 'story_reading_available') return '本次操作已结束，未更改存档；可以开始新的操作。';
  if (hold?.code === 'generation_original_unavailable') return '找不到与本次恢复相符的原请求记录；原进度和暂存已保留，不会重新生成。';
  if (hold?.code === 'story_draft_interrupted') return '先前写作已中断，没有可取回的完整文稿；本次不会从头再写，原进度和暂存保留。';
  if (hold?.code === 'image_retained_result_unavailable' || hold?.code === 'generation_budget_exhausted') {
    return '没有可取回的完整三图；原进度和暂存已保留，不再请求生成。';
  }
  return '本次请求已停止；原进度和暂存已保留，不再请求生成。';
}
