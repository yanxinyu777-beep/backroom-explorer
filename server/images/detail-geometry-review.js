import { extractFinalVisualReviewContent, VISUAL_REVIEW_MODEL } from './scene-visual-review.js';

export const DETAIL_GEOMETRY_REVIEW_VERSION = 'single-original-detail-v1';
function invalid(phase) { return Object.assign(new Error('IMAGE_DETAIL_REVIEW_INVALID'), {
  code: 'IMAGE_DETAIL_REVIEW_INVALID', phase, retryable: false,
}); }

// A small flat verdict for one photograph. No missing-field defaults, string
// coercion, overall-looking-fine flag or inferred approval of other shots.
export function extractDetailGeometryContent(raw) {
  let source = String(raw ?? '').trim();
  if (source.startsWith('<think>')) {
    const end = source.indexOf('</think>');
    if (end < 0 || source.slice(7, end).includes('<think>')) throw invalid('thinking_wrapper');
    source = source.slice(end + 8).trim();
    if (!source || source.startsWith('<think>') || source.startsWith('</think>')) throw invalid('thinking_wrapper');
  }
  // Strip one complete OUTER code fence before the final-content adapter;
  // the adapter's multi-verdict rule intentionally rejects arbitrary prose.
  source = source.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/u, '$1').trim();
  return extractFinalVisualReviewContent(source, { model: VISUAL_REVIEW_MODEL });
}

export function parseDetailGeometryReview(raw) {
  const final = extractDetailGeometryContent(raw);
  let result;
  try { result = JSON.parse(final.replace(/^```(?:json)?\s*|\s*```$/gu, '').trim()); }
  catch { throw invalid('json'); }
  if (!result || typeof result.observed !== 'string' || !result.observed.trim()
    || result.observed.length > 1800 || !Array.isArray(result.issues)
    || !result.issues.every((issue) => typeof issue === 'string' && issue.trim() && issue.length <= 500)
    || result.issues.length > 12 || ['uncertain', 'containerConnected', 'faucetConnected', 'packagingTextReadable']
      .some((field) => typeof result[field] !== 'boolean')) throw invalid('fields');
  const checked = { observed: result.observed, issues: [...result.issues], uncertain: result.uncertain,
    containerConnected: result.containerConnected, faucetConnected: result.faucetConnected,
    packagingTextReadable: result.packagingTextReadable };
  if (!checked.containerConnected) checked.issues.push('容器、瓶盖或泵头未确认具有正常连接或支撑');
  if (!checked.faucetConnected) checked.issues.push('水龙头零件未确认具有正常连接与形状');
  if (checked.packagingTextReadable) checked.issues.push('瓶身存在可辨认文字或字母，超出允许AI角标范围');
  // An optimistic boolean cannot override an explicit contrary observation.
  // Absence statements (无悬空、异常形状或错接) remain genuine negatives.
  for (const clause of checked.observed.split(/[，。；]/u)) {
    for (const match of clause.matchAll(/悬空|悬浮|漂浮|分离|未连接|不相连|无连接|脱离|断开|无支撑|错接|穿插|畸形|异常形状/gu)) {
      if (!/(?:无|没有|未见|不存在|不是|并非)[^，。；]{0,18}$/u.test(clause.slice(0, match.index)))
        checked.issues.push('实际观测存在分离、异常连接或形状，正向布尔判断不能覆盖');
    }
  }
  if (/疑似|可能|无法确认|不能确认|看不清|无法看清/u.test(checked.observed)) checked.uncertain = true;
  if (checked.uncertain) checked.issues.push('局部构造或可读文字仍不确定');
  checked.issues = [...new Set(checked.issues)];
  return { ...checked, valid: !checked.uncertain && !checked.issues.length,
    model: VISUAL_REVIEW_MODEL, version: DETAIL_GEOMETRY_REVIEW_VERSION };
}
