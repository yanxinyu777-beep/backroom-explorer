import { createSourceSemanticReviewPlan, createSourceSemanticReviewReceipt,
  SOURCE_SEMANTIC_REVIEW_VERSION } from './source-semantic-review.js';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';
import { compareRevision, revisionMetrics } from './revision-progress.js';

export const LOCAL_FIRST_REVIEW_VERSION = 'local-repair-before-full-review-v4-source-recomposition';
const contextKey = plan => JSON.stringify(Object.fromEntries(Object.entries(plan.binding)
  .filter(([key]) => key !== 'narrativeSha256')));
const proseOnly = new Set(['semantic_conclusion_repetition', 'semantic_evidence_repetition', 'appearance_restatement_loop',
  'dynamic_phrase_repetition', 'memory_repetition', 'paragraph_lead_repetition',
  'first_person_pronoun_overuse', 'paragraph_first_person_overuse', 'run_on_sentences',
  'narrative_report_voice', 'narrative_too_short', 'narrative_under_literary_floor']);

// Fewer counted errors must not hide a DIFFERENT unsupported fact or action.
// Exact surviving protected evidence must already exist in the repair base.
function protectedDetails(inspection) {
  const rows = [];
  for (const issue of inspection.qualityResult?.errors || []) {
    if (!['high', 'critical'].includes(issue.severity) || proseOnly.has(issue.code)) continue;
    const details = issue.unsupportedDetails?.length ? issue.unsupportedDetails : issue.details;
    if (!Array.isArray(details) || !details.length) return null;
    for (const detail of details) {
      if (!(typeof detail === 'string' && detail.trim()
        || detail && typeof detail.evidence === 'string' && detail.evidence.trim())) return null;
      rows.push(JSON.stringify([issue.code, detail]));
    }
  }
  return rows;
}

function retainsOnlyOldProtectedFaults(before, after) {
  const next = protectedDetails(after);
  if (!next) return false;
  if (!next.length) return true;
  const previous = protectedDetails(before);
  if (!previous) return false;
  const counts = new Map();
  for (const row of previous) counts.set(row, (counts.get(row) || 0) + 1);
  for (const row of next) {
    if (!counts.get(row)) return false;
    counts.set(row, counts.get(row) - 1);
  }
  return true;
}

/** Normal web budget, unchanged. Repair known program faults BEFORE paying
 * for a semantic review. No model diagnosis exists yet to erase or rebind.
 * The exact final body still receives the complete existing six-kind review;
 * its progress view shares that response, not a second identical request.
 * No rejected text, local score or simulated result grants publication. */
export async function runLocalFirstReviewedDraft({ card, scene, inspection, remainingCalls,
  request, repair, recompose, signal, onDiagnostic = null, onProgress = null, maxDrafts = 4 }) {
  if (!Number.isSafeInteger(maxDrafts) || maxDrafts < 1 || maxDrafts > 4) throw new TypeError('Invalid maximum prose drafts');
  const initialPlan = createSourceSemanticReviewPlan(card, scene.narrative);
  const originalContext = contextKey(initialPlan);
  const capacity = () => Math.max(0, Math.floor(Number(remainingCalls()) || 0));
  const sameContext = text => contextKey(createSourceSemanticReviewPlan(card, text)) === originalContext;
  let current = { scene, inspection }; let repairCalls = 0;
  let retained = current; let workingBaseUses = 0;
  let failedRevision = null; let recompositionCalls = 0;
  let metrics = revisionMetrics(scene, inspection);
  const seen = new Set([metrics.digest]); const history = [];
  const record = async data => { history.push(data); await onDiagnostic?.(data); };
  const stop = status => {
    const plan = createSourceSemanticReviewPlan(card, retained.scene.narrative);
    return { ...retained,
      inspection: { ...retained.inspection, passed: false, qualityResult: {
        ...retained.inspection.qualityResult, valid: false,
        errors: [...(retained.inspection.qualityResult?.errors || []), {
          code: 'source_semantic_review_incomplete', severity: 'high', category: 'source-review',
          message: `尚未完成可展示正文的完整审查（${status}）；本地修订结果不是合格证明。`,
        }] } },
      receipt: createSourceSemanticReviewReceipt(plan, null, { status: 'not_run_local_defects' }),
      diagnostic: { version: LOCAL_FIRST_REVIEW_VERSION, sourceReviewVersion: SOURCE_SEMANTIC_REVIEW_VERSION,
        status, publicationReady: false, reviewCompleted: false, localRepairCalls: repairCalls,
        repairCalls, workingBaseUses, recompositionCalls, draftCount: repairCalls + 1, maxDrafts, reviewCalls: 0, sourceReviewCalls: 0,
        progressReviewCalls: 0, attempts: history, literaryAcceptance: false, factualProof: false } };
  };
  if (!initialPlan.eligible) return stop('ineligible_source_input');
  while (!current.inspection.passed && capacity() >= 2 && repairCalls + 1 < maxDrafts) {
    signal?.throwIfAborted();
    if (!sameContext(current.scene.narrative)) return stop('changed_review_context');
    const recomposing = Boolean(failedRevision);
    onProgress?.({ phase: recomposing ? 'source_anchored_recomposition' : 'local_defect_repair',
      draftAttempt: repairCalls + 2, draftLimit: maxDrafts,
      message: recomposing ? '上稿有改善、也引入了新错误。正在按原场景素材另写一稿，仍保留最终审查。'
        : '先修复已定位的正文错误；仍为最终全文审查保留请求…' });
    const edit = { ...current, issues: [], sourceIssues: [], reviewPlan: null, draftAttempt: repairCalls + 2, maxDrafts };
    repairCalls++;
    if (recomposing) recompositionCalls++;
    const candidate = await (recomposing ? recompose({ ...edit, failedRevision }) : repair(edit));
    signal?.throwIfAborted();
    if (!candidate?.scene || !candidate.inspection) return stop('local_repair_result_incomplete');
    if (!sameContext(candidate.scene.narrative)) return stop('changed_review_context');
    const nextMetrics = revisionMetrics(candidate.scene, candidate.inspection);
    const decision = compareRevision(metrics, nextMetrics, seen);
    const protectedEvidenceRetained = retainsOnlyOldProtectedFaults(current.inspection, candidate.inspection);
    const accepted = !candidate.unpublishedOnly && decision.accepted && protectedEvidenceRetained
      && (!recomposing || candidate.inspection.passed);
    // BEFORE any semantic diagnosis exists, a strictly improving, fully
    // localized but still rejected draft may be another repair INPUT. Keep
    // the best separately; never promote new evidence or call it corrected.
    // Original card/source and every current negative are handed over again.
    // The existing reviewed pipeline still owns all post-review negatives.
    // The small shortfall is a structural failure, not a reason to silently
    // replay the unchanged draft. Only measured non-length improvement with
    // no other regression can spend the last repair slot on this working
    // input. It cannot be published, become the best, or be reviewed as-is.
    const shortenedWorkingInput = candidate.unpublishedOnly === true && !candidate.inspection.passed
      && nextMetrics.han >= 500 && nextMetrics.han < 620
      && decision.reason === 'regression' && decision.improved.length > 0
      && decision.regressed.every(code => code === 'narrative_under_literary_floor')
      && protectedDetails(candidate.inspection) !== null && capacity() >= 2 && repairCalls + 1 < maxDrafts;
    const workingInputSelected = !recomposing && (shortenedWorkingInput || (!candidate.unpublishedOnly && decision.accepted
      && !protectedEvidenceRetained && protectedDetails(candidate.inspection) !== null));
    await record({ stage: 'local_revision_decision', draftAttempt: repairCalls + 1,
      ...decision, accepted, protectedEvidenceRetained, workingInputSelected, recomposing,
      reason: accepted ? decision.reason : shortenedWorkingInput ? 'unpublished_shorter_improved_input_only'
        : workingInputSelected ? 'unpublished_progress_input_only'
          : recomposing ? 'source_recomposition_rejected'
            : candidate.unpublishedOnly || !decision.accepted ? decision.reason : 'new_or_unlocated_protected_fault',
      before: metrics, candidate: nextMetrics, localCheckOnly: true, grantsQualityApproval: false });
    seen.add(nextMetrics.digest);
    if (!accepted && !workingInputSelected) {
      // Improved several measured defects, but new ones make the edit unsafe.
      // Once only, permit a different strategy from original material, not
      // another edit of either rejected chapter. Reserve the last slot for
      // the real final review. Identical/no-progress repairs still stop.
      if (!recomposing && recompose && !candidate.unpublishedOnly && decision.reason === 'regression'
        && decision.improved.length >= 2 && capacity() >= 2 && repairCalls + 1 < maxDrafts) {
        failedRevision = decision;
        continue;
      }
      return stop(recomposing ? 'local_recomposition_rejected' : 'local_repair_no_safe_improvement');
    }
    if (accepted) retained = candidate;
    else workingBaseUses++;
    current = candidate; metrics = nextMetrics;
  }
  if (!sameContext(current.scene.narrative)) return stop('changed_review_context');
  if (!current.inspection.passed || current.unpublishedOnly) return stop('local_defects_unresolved');
  if (capacity() < 1) return stop('final_review_not_run_budget');
  const reviewed = await runIterativeSourceReviewedDraft({ card, ...current, remainingCalls, request, repair,
    signal, onDiagnostic, onProgress, maxDrafts: maxDrafts - repairCalls });
  return { ...reviewed, diagnostic: { ...reviewed.diagnostic,
    version: LOCAL_FIRST_REVIEW_VERSION, finalReviewPipelineVersion: reviewed.diagnostic.version,
    localRepairCalls: repairCalls, recompositionCalls, localWorkingBaseUses: workingBaseUses,
    draftCount: repairCalls + reviewed.diagnostic.draftCount, maxDrafts,
    repairCalls: repairCalls + reviewed.diagnostic.repairCalls,
    attempts: [...history, ...reviewed.diagnostic.attempts] } };
}
