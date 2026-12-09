import {
  SOURCE_SEMANTIC_REVIEW_VERSION, createSourceSemanticReviewPlan, buildSourceSemanticReviewTask,
  decodeSourceSemanticReview, createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt,
  createSourceReviewCorrectionPlan, buildSourceReviewCorrectionTask, decodeSourceReviewCorrection,
} from './source-semantic-review.js';
import {
  createNarrativeProgressReviewReceipt,
  validateNarrativeProgressReviewReceipt, unchangedProgressFindings,
} from './narrative-progress-review.js';
import {
  createInitialDraftReviewPlan, buildInitialDraftReviewTask, createInitialDraftReviewReceipt,
  validateInitialDraftReviewReceipt, unchangedInitialSourceFindings,
} from './initial-draft-review.js';
import { isReviewRelation } from './review-findings.js';

export const REVIEWED_DRAFT_PIPELINE_VERSION = 'draft-bound-unified-diagnosis-repair-final-v8-bound-correction';

function holdInspection(inspection, receipt, status, progress, unresolved, checked, sourceUnresolved = []) {
  const findings = receipt?.issues?.length ? receipt.issues.map(issue => ({
    code: isReviewRelation(issue) ? 'narrative_progress_issue_unresolved' : 'source_semantic_review_issue',
    severity: 'high', category: isReviewRelation(issue) ? 'narrative-progress' : 'source-review',
    message: issue.reason, excerpt: issue.original, start: issue.start, end: issue.end,
    ...(isReviewRelation(issue) ? { relatedExcerpt: issue.first.original } : {}),
    sourceIds: issue.sourceIds,
  })) : checked.valid || checked.rejected?.includes('character_memory_capacity') ? [] : [{
    code: 'source_semantic_review_incomplete', severity: 'high', category: 'source-review',
    message: `最终正文的来源、动作与语病复核未完成（${status}），不能以旧分数代替。`,
  }];
  if (checked.rejected?.includes('character_memory_capacity')) findings.push({ code: 'character_memory_overflow', severity: 'high',
    category: 'source-review', message: '人物往事已满，本次仍写入了新的经历；原人物事实保持不变。' });
  if (!progress.valid) findings.push({ code: 'narrative_progress_review_incomplete', severity: 'high',
    category: 'narrative-progress', message: '原稿的叙事重复与衔接诊断未完成，不能以来源审查代替。' });
  findings.push(...unresolved.map(issue => ({ code: 'narrative_progress_issue_unresolved',
    severity: 'high', category: 'narrative-progress', message: issue.reason,
    excerpt: issue.second.original, relatedExcerpt: issue.first.original })));
  findings.push(...sourceUnresolved.map(issue => ({ code: 'initial_source_issue_unresolved', severity: 'high',
    category: 'source-review', message: issue.reason, excerpt: issue.original, sourceIds: issue.sourceIds })));
  return { ...inspection, passed: false, qualityResult: { ...inspection.qualityResult, valid: false,
    score: Math.min(inspection.qualityResult?.score ?? 0, 59),
    errors: [...(inspection.qualityResult?.errors ?? []), ...findings] } };
}

export async function runSourceReviewedDraft({ card, scene, inspection, remainingCalls,
  request, repair, signal, onDiagnostic = null, onProgress = null }) {
  // Same four-call operation: draft, combined initial diagnosis, at most one
  // targeted repair, final six-kind whole-body review. No provider,
  // ledger, fallback prose or hidden allowance lives in this module.
  const history = [];
  let reviewCalls = 0; let progressReviewCalls = 0; let sourceReviewCalls = 0; let repairCalls = 0;
  let reviewRecoveryUsed = false; let protocolCorrectionCalls = 0;
  let current = { scene, inspection };
  const originalNarrative = scene.narrative;
  const initialPlan = createInitialDraftReviewPlan(card, originalNarrative);
  const progressPlan = initialPlan.progressPlan;
  let initialReceipt = createInitialDraftReviewReceipt(initialPlan, null, { status: 'not_run_budget' });
  let progressReceipt = createNarrativeProgressReviewReceipt(progressPlan, null, { status: 'not_run_budget' });
  let assessment = null;
  const capacity = () => Math.max(0, Math.floor(Number(remainingCalls()) || 0));
  const record = async (kind, stage, data) => {
    history.push({ kind, stage, ...data });
    await onDiagnostic?.({ stage: kind, reviewStage: stage, ...data });
  };
  const perform = async (task, kind, label) => {
    if (signal?.aborted) throw signal.reason;
    onProgress?.({ phase: kind, message: kind === 'narrative_progress_review'
      ? '正在检查是否换话重复同一发现，以及前后叙述是否接得上…'
      : kind === 'initial_draft_review' ? '正在一次定位初稿的事实、动作、语病与重复问题…'
      : '正在核对最终全文的来源、动作、状态、语病、重复与衔接…' });
    reviewCalls++;
    let response = null; let status = 'completed'; let error = null;
    try { response = await request({ ...task, reviewStage: label }); }
    catch (failure) {
      if (signal?.aborted) throw failure;
      const incompleteTermination = failure.code === 'NARRATIVE_REVIEW_INCOMPLETE_TERMINATION';
      status = incompleteTermination ? 'incomplete_termination' : 'request_failed';
      if (incompleteTermination) response = failure.reviewResponse;
      error = { code: String(failure.code || 'NARRATIVE_REVIEW_REQUEST_FAILED'),
        message: String(failure.message || '').slice(0, 180) };
    }
    return { response, status, error };
  };
  const reviewProgress = async stage => {
    const task = buildInitialDraftReviewTask(initialPlan);
    if (!task || capacity() < 2) return;
    progressReviewCalls++;
    const result = await perform(task, 'initial_draft_review', 'initial-draft');
    initialReceipt = createInitialDraftReviewReceipt(initialPlan, result.response, { status: result.status,
      priorReceipt: progressReviewCalls > 1 ? initialReceipt : null });
    progressReceipt = initialReceipt.progressReceipt;
    await record('initial_draft_review', stage, { receipt: initialReceipt,
      promptCharacters: task.system.length + task.user.length, blockedReasons: initialPlan.blockedReasons,
      ...(result.error ? { error: result.error } : {}) });
  };
  const reviewSource = async (stage, correctionPlan = null) => {
    const plan = createSourceSemanticReviewPlan(card, current.scene.narrative);
    const task = correctionPlan ? buildSourceReviewCorrectionTask(plan, correctionPlan) : buildSourceSemanticReviewTask(plan);
    let decoded = null; let status = !task ? 'ineligible_input' : 'not_run_budget'; let error = null;
    if (task && capacity() >= 1) {
      sourceReviewCalls++;
      const result = await perform(task, 'source_semantic_review', 'source-semantic');
      status = result.status; error = result.error;
      if (result.response != null) decoded = correctionPlan
        ? decodeSourceReviewCorrection(plan, assessment?.receipt, result.response) : decodeSourceSemanticReview(plan, result.response);
    }
    const priorReceipt = assessment?.receipt ?? (initialReceipt.bindingSha256 === plan.bindingSha256
      ? initialReceipt.sourceReceipt : null);
    const receipt = createSourceSemanticReviewReceipt(plan, decoded, { status, priorReceipt });
    assessment = { plan, receipt, decoded };
    await record('source_semantic_review', stage, { receipt, sourceUnitCount: plan.sources.length,
      promptCharacters: task ? task.system.length + task.user.length : null,
      blockedReasons: plan.blockedReasons, ...(error ? { error } : {}) });
  };
  const finish = status => {
    if (!assessment) {
      const plan = createSourceSemanticReviewPlan(card, current.scene.narrative);
      assessment = { plan, receipt: createSourceSemanticReviewReceipt(plan, null, { status }) };
    }
    const checked = validateSourceSemanticReviewReceipt(assessment.receipt, card, current.scene.narrative);
    const progress = validateNarrativeProgressReviewReceipt(progressReceipt, card, originalNarrative);
    const initialValid = validateInitialDraftReviewReceipt(initialReceipt, card, originalNarrative);
    // Exact negative spans remain evidence even if another field made that
    // response incomplete. Completion and negative retention are independent.
    const unresolved = unchangedProgressFindings(progressReceipt, current.scene.narrative);
    const sourceUnresolved = unchangedInitialSourceFindings(initialReceipt, initialPlan, current.scene.narrative);
    const ready = current.inspection.passed && checked.valid && initialValid && progress.valid && !unresolved.length && !sourceUnresolved.length;
    return { scene: current.scene,
      inspection: ready ? current.inspection : holdInspection(current.inspection, assessment.receipt, status, progress, unresolved, checked, sourceUnresolved),
      receipt: assessment.receipt, progressReceipt,
      diagnostic: { version: REVIEWED_DRAFT_PIPELINE_VERSION, sourceReviewVersion: SOURCE_SEMANTIC_REVIEW_VERSION,
        status: ready ? 'completed' : status, reviewCompleted: checked.reviewCompleted, publicationReady: ready,
        reviewCalls, progressReviewCalls, sourceReviewCalls, repairCalls, attempts: history,
        protocolCorrectionCalls,
        initialReview: initialReceipt,
        unresolvedInitialSourceIssues: sourceUnresolved,
        progressReview: { receipt: progressReceipt,
          postRepairStatus: repairCalls ? unresolved.length ? 'known_relation_unchanged'
            : assessment.receipt.reviewCompleted ? 'final_full_text_review_completed' : 'edited_final_review_incomplete'
            : 'original_diagnosed' },
        literaryAcceptance: false, factualProof: false } };
  };

  if (!initialPlan.eligible) return finish('ineligible_source_input');
  // A three-fragment draft has only one review slot left. Its actual final
  // source check may run, but cannot pretend the progress diagnosis happened
  // or mint a fifth request. The normal web path uses a single draft.
  if (capacity() < 2) {
    await reviewSource('final_without_progress');
    return finish('insufficient_progress_and_final_review_budget');
  }
  await reviewProgress('initial');
  // One protocol retry, still reserving the final source review. Protocol
  // failure is not a reason to rewrite or gamble on an empty issues list.
  if (!initialReceipt.reviewCompleted && initialReceipt.status === 'incomplete' && capacity() >= 2
    && !initialReceipt.sourceIssues.length && !progressReceipt.issues.length
    && !initialReceipt.sourceReceipt?.protocolHolds.length && !initialReceipt.sourceReceipt?.memoryHolds.length) {
    reviewRecoveryUsed = true; await reviewProgress('protocol_retry');
  }
  if (!initialReceipt.reviewCompleted && !reviewRecoveryUsed) {
    const plan = initialPlan.sourcePlan;
    const correctionPlan = createSourceReviewCorrectionPlan(plan, initialReceipt.sourceReceipt);
    const requiredCalls = !current.inspection.passed || initialReceipt.sourceIssues.length || progressReceipt.issues.length ? 3 : 1;
    const task = correctionPlan?.eligible ? buildSourceReviewCorrectionTask(plan, correctionPlan) : null;
    if (task && capacity() >= requiredCalls) {
      reviewRecoveryUsed = true; protocolCorrectionCalls++; sourceReviewCalls++;
      const result = await perform(task, 'source_semantic_review', 'source-semantic');
      initialReceipt = createInitialDraftReviewReceipt(initialPlan, result.response, { status: result.status,
        priorReceipt: initialReceipt, correction: true });
      progressReceipt = initialReceipt.progressReceipt;
      await record('source_semantic_review', 'initial_relation_correction', { receipt: initialReceipt.sourceReceipt,
        promptCharacters: task.system.length + task.user.length, ...(result.error ? { error: result.error } : {}) });
      // This was a NEW full six-kind review of the exact unedited body. Do
      // not spend another identical review or claim two independent checks.
      if (current.inspection.passed && initialReceipt.reviewCompleted && !initialReceipt.sourceIssues.length && !progressReceipt.issues.length) {
        assessment = { plan, receipt: initialReceipt.sourceReceipt };
        return finish('completed');
      }
    } else if (correctionPlan?.eligible) await record('review_protocol_correction_not_run', 'initial', {
      requiredCalls, remainingCalls: capacity(), reason: task ? 'insufficient_safe_repair_budget' : 'correction_task_capacity' });
  }
  if (!validateInitialDraftReviewReceipt(initialReceipt, card, originalNarrative)) {
    return finish('progress_review_incomplete');
  }
  const needsRepair = !current.inspection.passed || progressReceipt.issues.length > 0 || initialReceipt.sourceIssues.length > 0;
  if (needsRepair) {
    if (capacity() < 2) return finish('insufficient_repair_and_review_budget');
    if (signal?.aborted) throw signal.reason;
    onProgress?.({ phase: 'source_review_repair', message: '正在修订完整缺陷清单；已为最终来源复核保留一次请求…' });
    const before = current.scene.narrative;
    repairCalls++;
    const initialSourceErrors = initialReceipt.sourceIssues.map(issue => ({
      code: 'initial_source_review_issue', severity: 'high', category: 'source-review',
      message: issue.reason, excerpt: issue.original, start: issue.start, end: issue.end, sourceIds: issue.sourceIds,
      narrativeSha256: issue.narrativeSha256, originalSha256: issue.originalSha256,
      paragraphSha256: issue.paragraphSha256,
    }));
    const repairInspection = initialSourceErrors.length ? { ...current.inspection, passed: false,
      qualityResult: { ...current.inspection.qualityResult, valid: false,
        errors: [...(current.inspection.qualityResult?.errors || []), ...initialSourceErrors] } } : current.inspection;
    const candidate = await repair({ scene: current.scene, inspection: repairInspection,
      issues: progressReceipt.issues, sourceIssues: initialReceipt.sourceIssues, reviewPlan: initialPlan.sourcePlan });
    if (!candidate?.scene || !candidate.inspection) return finish('repair_result_incomplete');
    current = candidate;
    if (current.scene.narrative === before) return finish('repair_no_change');
    if (capacity() < 1) return finish('final_review_not_run_budget');
  }
  await reviewSource('final');
  // Only an incomplete final protocol on an unedited draft may consume the
  // remaining fourth slot. No editing follows the final whole-text review.
  if (!reviewRecoveryUsed && !repairCalls && !assessment.receipt.reviewCompleted && assessment.receipt.status === 'incomplete'
    && !assessment.receipt.issues.length && !assessment.receipt.protocolHolds.length && !assessment.receipt.memoryHolds.length
    && capacity() >= 1) { reviewRecoveryUsed = true; await reviewSource('final_protocol_retry'); }
  if (!reviewRecoveryUsed && !assessment.receipt.reviewCompleted && current.inspection.passed && !assessment.receipt.issues.length) {
    const correctionPlan = createSourceReviewCorrectionPlan(assessment.plan, assessment.receipt);
    if (correctionPlan?.eligible && capacity() >= 1 && buildSourceReviewCorrectionTask(assessment.plan, correctionPlan)) {
      reviewRecoveryUsed = true; protocolCorrectionCalls++;
      await reviewSource('final_relation_correction', correctionPlan);
    }
  }
  return finish('final_review_not_qualified');
}
