import {
  SOURCE_SEMANTIC_REVIEW_VERSION, createSourceSemanticReviewPlan, buildSourceSemanticReviewTask,
  decodeSourceSemanticReview, createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt,
  createSourceReviewCorrectionPlan, buildSourceReviewCorrectionTask, decodeSourceReviewCorrection,
} from './source-semantic-review.js';
import { createNarrativeProgressReviewPlan, createNarrativeProgressReviewReceipt,
  validateNarrativeProgressReviewReceipt } from './narrative-progress-review.js';
import { isReviewRelation, reviewParagraphSpans } from './review-findings.js';
import { revisionMetrics, compareRevision } from './revision-progress.js';
import crypto from 'node:crypto';

export const ITERATIVE_REVIEWED_DRAFT_VERSION = 'draft-bound-four-drafts-v4-retain-draft-on-timeout';
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const contextKey = plan => JSON.stringify(Object.fromEntries(Object.entries(plan.binding)
  .filter(([key]) => key !== 'narrativeSha256')));
const findingKey = issue => JSON.stringify([issue.kind, issue.reason,
  ...(isReviewRelation(issue) ? [issue.first.original, issue.first.paragraphSha256,
    issue.second.original, issue.second.paragraphSha256] : [issue.original, issue.paragraphSha256])]);
const uniqueFindings = issues => [...new Map(issues.map(issue => [findingKey(issue), issue])).values()];

// Exact old sentences AND complete local paragraphs remain negative evidence.
// Do not map an old T address to a new registry, or call changed prose fixed:
// every changed draft still needs its own actual full review below.
function unchangedFindings(issues, narrative, strictSentences = null) {
  const paragraphs = reviewParagraphSpans(narrative).map(part => ({ text: part.text, sha256: hash(part.text) }));
  const present = span => paragraphs.some(part => part.sha256 === span.paragraphSha256 && part.text.includes(span.original));
  return issues.filter(issue => {
    if (!isReviewRelation(issue)) return present(issue) || (['fact', 'action', 'state'].includes(issue.kind)
      && strictSentences?.has(issue.original));
    const first = narrative.indexOf(issue.first.original);
    return first >= 0 && narrative.indexOf(issue.second.original, first + issue.first.original.length) >= 0
      && present(issue.first) && present(issue.second);
  });
}

function findingError(issue, retained = false) {
  return { code: retained ? 'known_review_issue_unresolved' : isReviewRelation(issue)
    ? 'narrative_progress_issue_unresolved' : 'source_semantic_review_issue', severity: 'high',
  category: isReviewRelation(issue) ? 'narrative-progress' : 'source-review', message: issue.reason,
  excerpt: issue.original, start: issue.start, end: issue.end,
  narrativeSha256: issue.narrativeSha256, originalSha256: issue.originalSha256,
  paragraphSha256: issue.paragraphSha256, sourceIds: issue.sourceIds,
  ...(isReviewRelation(issue) ? { relatedExcerpt: issue.first.original } : {}) };
}

// A known negative must survive unchanged wording. For the next EDIT (not
// the review receipt), re-locate the exact sentence in the current body so
// the editor can still do a small patch. Ambiguous duplicates stay unbound.
function relocateForRepair(issue, plan) {
  if (isReviewRelation(issue) || issue.narrativeSha256 === plan.binding.narrativeSha256) return issue;
  const exact = plan.spans.filter(span => span.original === issue.original && span.originalSha256 === issue.originalSha256);
  if (exact.length !== 1) return issue;
  const span = exact[0];
  const parent = reviewParagraphSpans(plan.narrative).find(part => span.start >= part.start && span.end <= part.end);
  if (!parent) return issue;
  return { ...issue, id: span.id, sentence: span.id, start: span.start, end: span.end,
    narrativeSha256: plan.binding.narrativeSha256, paragraphSha256: hash(parent.text) };
}

// A missing second address cannot be turned into a relationship finding or
// an approval. If the response otherwise parsed, its exactly identified
// sentence can still be given to the next editor. Keep that same unresolved
// target blocked on any subsequent draft that retains it verbatim.
function actionableRelationTargets(receipt, plan) {
  if (receipt.status !== 'incomplete' || !receipt.issues.length || receipt.memoryHolds.length
    || !receipt.unboundFindings.length || receipt.protocolHolds.length !== receipt.unboundFindings.length
    || !receipt.rejected.length || !receipt.rejected.every(code => code === 'unbound_progress_relation')) return [];
  const targets = [];
  for (const finding of receipt.unboundFindings) {
    const { rawFinding, target, index } = finding;
    if (finding.code !== 'unbound_progress_relation' || !['link', 'repeat'].includes(rawFinding?.kind)
      || !target?.original || !receipt.protocolHolds.includes(`uninspected_finding:${index}:unbound_progress_relation`)
      || finding.narrativeSha256 !== plan.binding.narrativeSha256
      || !plan.spans.some(span => span.id === target.id && span.original === target.original
        && span.originalSha256 === target.originalSha256 && span.start === target.start && span.end === target.end)) return [];
    targets.push({ ...target, reason: typeof rawFinding.reason === 'string' ? rawFinding.reason.slice(0, 280) : '' });
  }
  return targets;
}

const isLocallyBrokenShortDraft = inspection => {
  const hard = (inspection.qualityResult?.errors ?? []).filter(issue => ['critical', 'high'].includes(issue.severity));
  return hard.some(issue => issue.code === 'narrative_too_short')
    && hard.some(issue => /^(?:unsupported_|unauthorized_|unchosen_|unowned_)/u.test(issue.code));
};

function joinedInspection(entry, { forRepair = false, status = 'review_not_qualified', localFindingsOnly = false } = {}) {
  const errors = [...(entry.inspection.qualityResult?.errors ?? [])];
  const selected = forRepair ? entry.allIssues.filter(issue => !isReviewRelation(issue)) : entry.allIssues;
  const retained = new Set(entry.unresolvedKnownIssues.map(findingKey));
  errors.push(...selected.map(issue => findingError(forRepair ? relocateForRepair(issue, entry.plan) : issue,
    retained.has(findingKey(issue)))));
  for (const issue of entry.relationTargets ?? []) errors.push({
    code: 'unbound_review_target_unresolved', severity: 'high', category: 'narrative-progress',
    message: '复核定位到这句，但未给出可确认的对应句。检查、修复此处衔接；不得照搬这一句。'
      + (issue.reason ? `复核原说明：${issue.reason}` : ''),
    excerpt: issue.original, start: issue.start, end: issue.end, originalSha256: issue.originalSha256,
    narrativeSha256: entry.plan.binding.narrativeSha256,
  });
  if (!localFindingsOnly && (!entry.receipt?.reviewCompleted || entry.receipt.protocolHolds.length || status === 'changed_review_context')) errors.push({
    code: 'source_semantic_review_incomplete', severity: 'high', category: 'source-review',
    message: `本稿的完整六类复核未完成（${status}），不能展示未审的新稿。` });
  for (const hold of entry.receipt?.memoryHolds ?? []) errors.push({ code: 'character_memory_overflow',
    severity: 'high', category: 'source-review', message: `人物往事复核未通过（${hold.reason}）。` });
  return { ...entry.inspection, passed: false, qualityResult: { ...entry.inspection.qualityResult,
    valid: false, score: Math.min(entry.inspection.qualityResult?.score ?? 0, 59), errors } };
}

function measuredMetrics(entry) {
  const metrics = revisionMetrics(entry.scene, entry.inspection);
  // revisionMetrics has weighted length/body amounts; additionally retain
  // multiple independent errors sharing one code, rather than overwriting it.
  const counts = {};
  for (const issue of entry.inspection.qualityResult?.errors ?? []) if (['high', 'critical'].includes(issue.severity)) {
    counts[issue.code] = (counts[issue.code] || 0) + 1;
  }
  for (const [code, count] of Object.entries(counts)) metrics.defects[code] = Math.max(metrics.defects[code] || 0, count);
  for (const issue of entry.allIssues) metrics.defects[`review_${issue.kind}`] = (metrics.defects[`review_${issue.kind}`] || 0) + 1;
  if (entry.relationTargets?.length) metrics.defects.review_unbound_relation = entry.relationTargets.length;
  metrics.passed = entry.ready;
  return metrics;
}

// This is a repair-input policy, not an alternate comparison or quality gate.
// Unknown defects are protected. In particular, link findings may concern
// false causes, conditions or referents, so they are not merely prose style.
const workingRepairCodes = new Set(['semantic_conclusion_repetition', 'semantic_evidence_repetition',
  'dynamic_phrase_repetition', 'memory_repetition', 'paragraph_lead_repetition',
  'first_person_pronoun_overuse', 'paragraph_first_person_overuse', 'run_on_sentences',
  'narrative_report_voice', 'narrative_too_short', 'narrative_under_literary_floor',
  'review_grammar', 'review_repeat']);

function protectedEvidence(entry) {
  const evidence = [];
  for (const issue of entry.inspection.qualityResult?.errors ?? []) {
    if (workingRepairCodes.has(issue.code)) continue;
    // A count or a generic code cannot prove that the remaining wrong fact
    // is the old one. Bind to complete localized evidence, not just its noun.
    const details = issue.unsupportedDetails?.length ? issue.unsupportedDetails : issue.details;
    if (!Array.isArray(details) || !details.length) return null;
    for (const detail of details) {
      if (!(typeof detail === 'string' && detail.trim()
        || detail && typeof detail === 'object' && typeof detail.evidence === 'string' && detail.evidence.trim())) return null;
      evidence.push(JSON.stringify([issue.code, detail]));
    }
  }
  for (const issue of entry.allIssues) {
    if (['grammar', 'repeat'].includes(issue.kind)) continue;
    evidence.push(`review:${findingKey(issue)}`);
  }
  // A non-program hard metric without localized evidence cannot be waived.
  const represented = new Set([...(entry.inspection.qualityResult?.errors ?? []).map(issue => issue.code),
    ...entry.allIssues.map(issue => `review_${issue.kind}`)]);
  if (Object.keys(entry.metrics.defects).some(code => !workingRepairCodes.has(code) && !represented.has(code))) return null;
  return evidence;
}

function workingBaseDecision(best, base, candidate, decision, checked, seen) {
  const deny = reason => ({ eligible: false, reason });
  if (decision.accepted || decision.reason !== 'regression' || !decision.improved.length
    || !decision.regressed.length || seen.has(candidate.metrics.digest)) return deny('no_new_measured_repair_progress');
  if (!candidate.receipt.reviewCompleted || !candidate.receipt.protocolValid
    || checked.rejected.some(reason => reason !== 'review_issues_unresolved')) return deny('full_bound_review_required');
  if (contextKey(candidate.plan) !== contextKey(best.plan) || contextKey(candidate.plan) !== contextKey(base.plan)) return deny('changed_review_context');
  if (!decision.regressed.every(code => workingRepairCodes.has(code))) return deny('protected_defect_regression');
  const againstBase = compareRevision(base.metrics, candidate.metrics, seen);
  if (!againstBase.improved.length || againstBase.regressed.some(code => !workingRepairCodes.has(code))) return deny('no_working_base_progress');
  const candidateEvidence = protectedEvidence(candidate);
  if (!candidateEvidence) return deny('unlocalized_protected_evidence');
  for (const prior of new Set([best, base])) {
    const previous = protectedEvidence(prior);
    if (!previous && candidateEvidence.length) return deny('unlocalized_protected_evidence');
    const available = new Map();
    for (const key of previous ?? []) available.set(key, (available.get(key) || 0) + 1);
    for (const key of candidateEvidence) {
      if (!available.get(key)) return deny('new_protected_evidence');
      available.set(key, available.get(key) - 1);
    }
  }
  return { eligible: true, reason: 'reviewed_local_prose_repair_only' };
}

/** Prospective profile only. A maximum, not four unconditional drafts.
 * One actual full source/action/state/grammar/repeat/link review follows each
 * draft. Its progress view is explicitly the SAME response, not an initial
 * receipt promoted to approval or a second independent model judgment.
 * The enclosing operation owns all request counts, HTTP retries and deadlines.
 */
export async function runIterativeSourceReviewedDraft({ card, scene, inspection, remainingCalls,
  request, repair, recoverTimedRepair = null, recomposeQuietly = null, bestEffort = false, onReadingCandidate = null,
  signal, onDiagnostic = null, onProgress = null, maxDrafts = 4, reserveRepairPair = false }) {
  if (!Number.isSafeInteger(maxDrafts) || maxDrafts < 1 || maxDrafts > 4) throw new TypeError('Invalid maximum prose drafts');
  const originalPlan = createSourceSemanticReviewPlan(card, scene.narrative);
  const originalContext = contextKey(originalPlan);
  const capacity = () => Math.max(0, Math.floor(Number(remainingCalls()) || 0));
  const contextUnchanged = narrative => contextKey(createSourceSemanticReviewPlan(card, narrative)) === originalContext;
  const history = []; const drafts = []; const decisions = []; const known = [];
  const knownRelationTargets = new Map();
  const stillHasRelationTargets = plan => plan.spans.filter(span => knownRelationTargets.has(span.original))
    .map(span => ({ ...span, reason: knownRelationTargets.get(span.original) }));
  // The production repair request tells the editor to fix the exact reported
  // sentences. Editing only a neighbour must not hide an unchanged claim.
  const stillPresent = plan => unchangedFindings(uniqueFindings(known), plan.narrative,
    reserveRepairPair ? new Set(plan.spans.map(span => span.original)) : null);
  const seen = new Set(); let best = null;
  let repairBase = null; let workingBaseUses = 0;
  let current = { scene, inspection }; let draftCount = 1; let repairCalls = 0; let reviewCalls = 0;
  let formatRetried = false; let stagnant = 0;
  let editTimeoutRecovered = false;
  let protocolCorrectionCalls = 0;
  const emptyEntry = candidate => ({ ...candidate, plan: createSourceSemanticReviewPlan(card, candidate.scene.narrative),
    receipt: null, progressReceipt: null, allIssues: [], unresolvedKnownIssues: [], relationTargets: [], ready: false });
  const record = async data => { history.push(data); await onDiagnostic?.(data); };
  const finish = status => {
    const entry = best ?? emptyEntry(current);
    const bound = entry.receipt && validateSourceSemanticReviewReceipt(entry.receipt, card, entry.scene.narrative).valid;
    const ready = Boolean(entry.ready && bound && contextUnchanged(entry.scene.narrative));
    const finalStatus = contextUnchanged(entry.scene.narrative) ? ready ? 'completed' : status : 'changed_review_context';
    const receipt = entry.receipt ?? createSourceSemanticReviewReceipt(entry.plan, null, { status: finalStatus });
    return { scene: entry.scene, inspection: ready ? entry.inspection : joinedInspection({ ...entry, receipt }, { status: finalStatus }),
      receipt, progressReceipt: entry.progressReceipt,
      diagnostic: { version: ITERATIVE_REVIEWED_DRAFT_VERSION, sourceReviewVersion: SOURCE_SEMANTIC_REVIEW_VERSION,
        status: finalStatus, publicationReady: ready, reviewCompleted: Boolean(ready),
        draftCount, maxDrafts, reviewCalls, sourceReviewCalls: reviewCalls, progressReviewCalls: 0, repairCalls,
        protocolCorrectionCalls, workingBaseUses, editTimeoutRecovered,
        ...(reserveRepairPair ? { schedule: 'first-review-then-edit-and-final' } : {}),
        progressSharesFullReviewResponse: true, attempts: history, drafts, decisions,
        unresolvedKnownIssues: entry.unresolvedKnownIssues,
        progressReview: { receipt: entry.progressReceipt, postRepairStatus: ready ? 'final_full_text_review_completed' : finalStatus },
        literaryAcceptance: false, factualProof: false } };
  };
  const review = async (plan, priorReceipt = null, retry = false, correctionPlan = null) => {
    const task = correctionPlan ? buildSourceReviewCorrectionTask(plan, correctionPlan) : buildSourceSemanticReviewTask(plan);
    if (!task || capacity() < 1) return createSourceSemanticReviewReceipt(plan, null, { status: task ? 'not_run_budget' : 'ineligible_input' });
    signal?.throwIfAborted();
    reviewCalls++;
    const early = reserveRepairPair && draftCount === 1;
    onProgress?.({ phase: 'source_semantic_review', draftAttempt: draftCount, draftLimit: maxDrafts,
      message: early ? '正在核对初稿；发现的问题会和本地检查结果一起自动修正…'
        : `正在完整复核第${draftCount}稿的来源、动作、状态、语病、重复与衔接…` });
    let response = null; let status = 'completed'; let error = null;
    try { response = await request({ ...task, reviewStage: 'source-semantic' }); }
    catch (failure) { if (signal?.aborted) throw failure;
      const incompleteTermination = failure.code === 'NARRATIVE_REVIEW_INCOMPLETE_TERMINATION';
      status = incompleteTermination ? 'incomplete_termination' : 'request_failed';
      if (incompleteTermination) response = failure.reviewResponse;
      error = { code: String(failure.code || 'NARRATIVE_REVIEW_REQUEST_FAILED'), message: String(failure.message || '').slice(0, 180) }; }
    const decoded = response == null ? null : correctionPlan
      ? decodeSourceReviewCorrection(plan, priorReceipt, response) : decodeSourceSemanticReview(plan, response);
    const receipt = createSourceSemanticReviewReceipt(plan, decoded,
      { status, priorReceipt });
    await record({ stage: 'source_semantic_review', reviewStage: correctionPlan ? 'same_draft_relation_correction'
      : retry ? 'same_draft_protocol_retry' : early ? 'first_draft_diagnosis' : 'draft_final',
      draftAttempt: draftCount, receipt, promptCharacters: task.system.length + task.user.length,
      ...(error ? { error } : {}) });
    return receipt;
  };

  while (true) {
    signal?.throwIfAborted();
    if (!contextUnchanged(current.scene.narrative)) return finish('changed_review_context');
    const plan = createSourceSemanticReviewPlan(card, current.scene.narrative);
    const progressPlan = createNarrativeProgressReviewPlan(card, current.scene.narrative);
    if (!plan.eligible || !progressPlan.eligible) return finish('ineligible_source_input');
    if (capacity() < 1) return finish('final_review_not_run_budget');
    // If earlier HTTP retries spent the extra slot, use the last two calls
    // to fix a known defect and review its replacement. Reviewing a draft
    // already held by the program cannot make it publishable.
    const thinFirstDraft = bestEffort && draftCount === 1 && typeof recomposeQuietly === 'function'
      && isLocallyBrokenShortDraft(current.inspection);
    const deferForKnownRepair = bestEffort && capacity() >= 2 && draftCount < maxDrafts
      && (thinFirstDraft || capacity() === 2
        && (!current.inspection.passed || stillPresent(plan).length > 0 || stillHasRelationTargets(plan).length > 0));
    let receipt;
    if (deferForKnownRepair) {
      receipt = createSourceSemanticReviewReceipt(plan, null, { status: 'deferred_for_local_repair' });
      await record({ stage: 'source_semantic_review_deferred', draftAttempt: draftCount,
        remainingCalls: capacity(), reason: thinFirstDraft ? 'incomplete_and_conflicts_with_scene'
          : 'reserve_repair_and_full_review' });
    } else receipt = await review(plan);
    // Only an empty malformed envelope may retry the exact same packet once.
    // A typed negative, unknown nonempty content or memory hold is not format.
    const keepRepairPair = reserveRepairPair && draftCount === 1 && !current.inspection.passed;
    if (!receipt.reviewCompleted && receipt.status === 'incomplete' && !formatRetried
      && (!keepRepairPair || capacity() >= 3)
      && !receipt.issues.length && !receipt.protocolHolds.length && !receipt.memoryHolds.length && capacity() >= 1) {
      formatRetried = true; receipt = await review(plan, receipt, true);
    }
    if (!deferForKnownRepair && !receipt.reviewCompleted && !formatRetried) {
      const correctionPlan = createSourceReviewCorrectionPlan(plan, receipt);
      const needsRepair = !current.inspection.passed || receipt.issues.length > 0
        || stillPresent(plan).length > 0 || stillHasRelationTargets(plan).length > 0;
      const requiredCalls = needsRepair ? 3 : 1;
      if (correctionPlan?.eligible && capacity() >= requiredCalls && buildSourceReviewCorrectionTask(plan, correctionPlan)) {
        formatRetried = true; protocolCorrectionCalls++;
        receipt = await review(plan, receipt, false, correctionPlan);
      } else if (correctionPlan?.eligible) await record({ stage: 'review_protocol_correction_not_run',
        draftAttempt: draftCount, requiredCalls, remainingCalls: capacity(),
        reason: capacity() < requiredCalls ? 'insufficient_safe_repair_budget' : 'correction_task_capacity' });
    }
    const unresolvedKnownIssues = stillPresent(plan);
    const allIssues = uniqueFindings([...unresolvedKnownIssues, ...receipt.issues]);
    const progressReceipt = createNarrativeProgressReviewReceipt(progressPlan,
      { ...receipt, issues: receipt.issues.filter(isReviewRelation) }, { status: receipt.status });
    const checked = validateSourceSemanticReviewReceipt(receipt, card, current.scene.narrative);
    const actionable = bestEffort ? actionableRelationTargets(receipt, plan) : [];
    for (const target of actionable) knownRelationTargets.set(target.original, target.reason);
    const relationTargets = stillHasRelationTargets(plan);
    const repairAfterPartialReview = actionable.length > 0 && capacity() >= 2 && draftCount < maxDrafts;
    // A parsed, empty wrong envelope carries no semantic finding to retain.
    // If local checks already located real faults, edit those instead of
    // spending the repair slot asking the same draft the same question.
    // An unparsed, truncated, held or nonempty review is never ignored: an
    // exactly located partial reply may diagnose a repair but cannot approve.
    const repairAfterEmptyReview = keepRepairPair && receipt.status === 'incomplete'
      && receipt.rejected.length > 0 && receipt.rejected.every(code => ['review_fields', 'finding_capacity'].includes(code))
      && !allIssues.length && !receipt.protocolHolds.length && !receipt.memoryHolds.length
      && !receipt.unboundFindings.length && capacity() >= 2;
    const entry = { ...current, plan, receipt, progressReceipt, unresolvedKnownIssues, allIssues, relationTargets,
      ready: Boolean(current.inspection.passed && checked.valid && !unresolvedKnownIssues.length && !relationTargets.length
        && validateNarrativeProgressReviewReceipt(progressReceipt, card, current.scene.narrative).valid) };
    const metrics = measuredMetrics(entry);
    const decision = best ? compareRevision(best.metrics, metrics, seen) : { accepted: true, reason: 'initial_draft', improved: [], regressed: [] };
    entry.metrics = metrics;
    const working = best && repairBase && contextUnchanged(current.scene.narrative)
      ? workingBaseDecision(best, repairBase, entry, decision, checked, seen)
      : { eligible: false, reason: 'initial_or_changed_context' };
    const measured = { draft: draftCount, ...decision, measuredOnly: true, literaryAcceptance: false };
    decisions.push(measured);
    drafts.push({ draft: draftCount, narrativeSha256: plan.binding.narrativeSha256, receipt, progressReceipt,
      programPassed: current.inspection.passed, unresolvedKnownIssues, relationTargets, metrics, decision: measured });
    known.push(...receipt.issues); seen.add(metrics.digest);
    const fullyReviewed = receipt.reviewCompleted && receipt.protocolValid
      && checked.rejected.every(reason => reason === 'review_issues_unresolved');
    onReadingCandidate?.(entry.scene, entry.inspection, { issues: [...allIssues, ...relationTargets.map(target => ({
      kind: 'link', original: target.original, reason: target.reason,
    }))], reviewCompleted: fullyReviewed });
    if (!best || decision.accepted && fullyReviewed && contextUnchanged(current.scene.narrative)) {
      best = entry; stagnant = 0;
    } else stagnant++;
    await record({ stage: 'reviewed_revision_decision', ...measured, metrics, consecutiveNoImprovement: stagnant,
      retainedBestNarrativeSha256: best.plan.binding.narrativeSha256, workingBase: working });
    if (!contextUnchanged(current.scene.narrative)) return finish('changed_review_context');
    if (entry.ready) { best = entry; return finish('completed'); }
    if ((!receipt.reviewCompleted || !receipt.protocolValid) && !repairAfterEmptyReview && !deferForKnownRepair && !repairAfterPartialReview) {
      return finish('full_review_incomplete');
    }
    if (!bestEffort && !working.eligible && (stagnant >= 2 || reserveRepairPair && draftCount > 1 && !decision.accepted)) {
      return finish(stagnant >= 2 ? 'consecutive_no_improvement' : 'edited_draft_no_measured_improvement');
    }
    if (draftCount >= maxDrafts) return finish('maximum_drafts_reached');
    // Both logical calls and real HTTP availability are supplied by the same
    // operation, so a retry cannot leave an unreviewed new draft publishable.
    if (capacity() < 2) return finish('insufficient_repair_and_review_budget');
    signal?.throwIfAborted();
    // A rejected candidate can reveal an error in a paragraph also present
    // verbatim in the retained best. Reverting the prose must not revert that
    // new knowledge: hand the applicable complete finding to the next editor.
    // Findings about newly invented candidate-only text do not migrate back.
    const applicable = stillPresent(best.plan);
    const ownFindings = new Set(best.receipt.issues.map(findingKey));
    best = { ...best, allIssues: uniqueFindings([...best.allIssues, ...applicable]),
      relationTargets: stillHasRelationTargets(best.plan),
      unresolvedKnownIssues: uniqueFindings([...best.unresolvedKnownIssues,
        ...applicable.filter(issue => !ownFindings.has(findingKey(issue)))]) };
    best.metrics = measuredMetrics(best);
    const base = working.eligible || deferForKnownRepair || repairAfterPartialReview ? entry : best;
    repairBase = base;
    if (repairAfterPartialReview) await record({ stage: 'repair_after_partially_located_review', draftAttempt: draftCount + 1,
      boundIssues: receipt.issues.length, unresolvedRelationTargets: relationTargets.length,
      workingNarrativeSha256: plan.binding.narrativeSha256, publicationReady: false, remainingCalls: capacity() });
    if (working.eligible) {
      workingBaseUses++;
      await record({ stage: 'reviewed_working_base_selected', draftAttempt: draftCount + 1,
        workingNarrativeSha256: base.plan.binding.narrativeSha256,
        retainedBestNarrativeSha256: best.plan.binding.narrativeSha256,
        measuredImprovementAccepted: false, publicationReady: false,
        remainingCalls: capacity(), reason: working.reason });
    }
    onProgress?.({ phase: 'source_review_repair', draftAttempt: draftCount + 1, draftLimit: maxDrafts,
      message: `正在按未解决问题修订第${draftCount + 1}稿；已保留本稿完整复核名额…` });
    const editInput = { scene: base.scene, inspection: joinedInspection(base, { forRepair: true,
      localFindingsOnly: repairAfterEmptyReview || deferForKnownRepair || repairAfterPartialReview }),
      issues: base.allIssues.filter(isReviewRelation), sourceIssues: base.allIssues.filter(issue => !isReviewRelation(issue)),
      reviewPlan: base.plan, draftAttempt: draftCount + 1, maxDrafts,
      previousAttempt: drafts.length > 1 ? { ...measured, consecutiveNoImprovement: stagnant,
        ...(working.eligible ? { measuredReason: measured.reason, repairBaseKind: 'reviewed-working',
          reason: `${measured.reason}；best未替换，本次仅修这份已完整复核的候选，仍未批准` } : {}) } : null };
    repairCalls++; draftCount++;
    let candidate;
    try {
      const freshTask = thinFirstDraft || bestEffort && !deferForKnownRepair && !repairAfterPartialReview
        && drafts.length > 1 && !decision.accepted && !working.eligible
        ? recomposeQuietly?.({ ...editInput, inspection: joinedInspection(entry, { forRepair: true, localFindingsOnly: true }) }) : null;
      candidate = await (freshTask ?? repair(editInput));
    }
    catch (error) {
      if (!recoverTimedRepair || signal?.aborted || error?.code !== 'SCENE_MODEL_TIMEOUT') throw error;
      // The missing response is charged, but not a new draft to review. Use
      // the same original/diagnosis and reserve a review of the replacement.
      // Never let a disconnected second HTTP request start an unrelated draft.
      await record({ stage: 'reviewed_edit_timed_out', draftAttempt: draftCount,
        retainedNarrativeSha256: base.plan.binding.narrativeSha256, remainingCalls: capacity() });
      if (editTimeoutRecovered || draftCount >= maxDrafts || capacity() < 2) return finish('repair_timeout_no_safe_capacity');
      const recover = recoverTimedRepair({ ...editInput, draftAttempt: draftCount + 1 });
      if (typeof recover?.run !== 'function') return finish('repair_timeout_no_local_recovery');
      editTimeoutRecovered = true;
      repairCalls++; draftCount++;
      onProgress?.({ phase: 'source_review_repair', draftAttempt: draftCount, draftLimit: maxDrafts,
        message: recover.mode === 'located-sentences'
          ? '上次修订响应超时；正在补写已定位的问题句，不重写全文…'
          : '上次修订响应超时；正在用当前场景的原始依据修复，不重抽层级…' });
      try { candidate = await recover.run(); }
      catch (failure) {
        if (signal?.aborted || failure?.code !== 'SCENE_MODEL_TIMEOUT') throw failure;
        await record({ stage: 'reviewed_edit_timed_out', draftAttempt: draftCount,
          retainedNarrativeSha256: base.plan.binding.narrativeSha256, remainingCalls: capacity() });
        return finish('repair_timeout_no_safe_capacity');
      }
    }
    const usable = next => typeof next?.scene?.narrative === 'string' && next.inspection;
    const repeated = next => usable(next) && (next.scene.narrative === base.scene.narrative
      || seen.has(revisionMetrics(next.scene, next.inspection).digest));
    // A duplicate is not worth another full review. If there is a genuinely
    // different source-only task and a final review slot, try that instead.
    if (bestEffort && (!usable(candidate) || repeated(candidate)) && draftCount < maxDrafts && capacity() >= 2) {
      const next = recomposeQuietly?.({ ...editInput, draftAttempt: draftCount + 1 });
      if (next) {
        repairCalls++; draftCount++;
        candidate = await next;
      }
    }
    if (!usable(candidate)) return finish('repair_result_incomplete');
    current = candidate;
    if (!contextUnchanged(candidate.scene.narrative)) return finish('changed_review_context');
    if (candidate.scene.narrative === base.scene.narrative) return finish('repair_no_change');
    if (seen.has(revisionMetrics(candidate.scene, candidate.inspection).digest)) return finish('repeated_repair_candidate');
    if (reserveRepairPair && !bestEffort && !candidate.inspection.passed) {
      const next = revisionMetrics(candidate.scene, candidate.inspection);
      const improved = compareRevision(revisionMetrics(base.scene, base.inspection), next, seen).accepted;
      // A partially fixed draft with a complete review/edit/review group
      // left is useful. One last review by itself cannot fix known faults.
      if (!improved || capacity() < 3 || draftCount >= maxDrafts) {
        await record({ stage: 'edited_draft_local_hold', draftAttempt: draftCount, defects: next.defects,
          measuredLocalImprovement: improved, remainingCalls: capacity() });
        return finish('edited_draft_failed_local_check');
      }
    }
  }
}
