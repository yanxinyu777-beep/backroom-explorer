import crypto from 'node:crypto';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask, decodeSourceSemanticReview,
  SOURCE_SEMANTIC_REVIEW_SYSTEM, SOURCE_SEMANTIC_REVIEW_LIMITS } from './source-semantic-review.js';
import { isReviewRelation, reviewParagraphSpans } from './review-findings.js';

// A bound diagnosis, not acceptance. Both kinds of review use one actual
// source/full-body packet and one T registry; paragraph metadata stays local.
export const NARRATIVE_PROGRESS_REVIEW_VERSION = 'narrative-progress-v7-compact-assertion-findings';
export const NARRATIVE_PROGRESS_REVIEW_LIMITS = Object.freeze({
  narrativeCharacters: SOURCE_SEMANTIC_REVIEW_LIMITS.narrativeCharacters,
  taskCharacters: SOURCE_SEMANTIC_REVIEW_LIMITS.taskCharacters, paragraphs: 40,
  issues: SOURCE_SEMANTIC_REVIEW_LIMITS.issues,
});
export const NARRATIVE_PROGRESS_REVIEW_SYSTEM = SOURCE_SEMANTIC_REVIEW_SYSTEM;
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
};

export function createNarrativeProgressReviewPlan(card = {}, narrative = '') {
  const sourcePlan = createSourceSemanticReviewPlan(card, narrative);
  const paragraphs = reviewParagraphSpans(sourcePlan.narrative);
  const blockedReasons = [...sourcePlan.blockedReasons];
  if (paragraphs.length > NARRATIVE_PROGRESS_REVIEW_LIMITS.paragraphs) blockedReasons.push('progress_paragraph_capacity');
  return freeze({ version: NARRATIVE_PROGRESS_REVIEW_VERSION, sourcePlan,
    narrative: sourcePlan.narrative, spans: sourcePlan.spans, paragraphs,
    binding: sourcePlan.binding, bindingSha256: sourcePlan.bindingSha256,
    action: sourcePlan.action, blockedReasons, eligible: blockedReasons.length === 0,
    packetSha256: sourcePlan.packetSha256,
    sizing: { ...sourcePlan.sizing, paragraphs: paragraphs.length } });
}

export function buildNarrativeProgressReviewTask(plan) {
  return plan?.eligible && plan.version === NARRATIVE_PROGRESS_REVIEW_VERSION
    ? buildSourceSemanticReviewTask(plan.sourcePlan) : null;
}

export function decodeNarrativeProgressReview(plan, response) {
  if (!plan?.eligible || plan.version !== NARRATIVE_PROGRESS_REVIEW_VERSION) return freeze({
    protocolValid: false, bindingSha256: plan?.bindingSha256 ?? '', packetSha256: plan?.packetSha256 ?? '',
    issues: [], rejected: ['ineligible_progress_plan'] });
  const decoded = decodeSourceSemanticReview(plan.sourcePlan, response);
  return freeze({ ...decoded, issues: decoded.issues.filter(isReviewRelation) });
}

export function createNarrativeProgressReviewReceipt(plan, decoded = null, { status = 'completed' } = {}) {
  const protocolValid = Boolean(plan?.eligible && decoded?.protocolValid
    && decoded.bindingSha256 === plan.bindingSha256 && decoded.packetSha256 === plan.packetSha256
    && Array.isArray(decoded.issues) && decoded.issues.every(isReviewRelation)
    && Array.isArray(decoded.rejected) && !decoded.rejected.length
    && !(decoded.protocolHolds?.length) && !(decoded.unboundFindings?.length));
  const completed = status === 'completed' && protocolValid;
  const record = { version: NARRATIVE_PROGRESS_REVIEW_VERSION,
    bindingSha256: plan?.bindingSha256 ?? '', packetSha256: plan?.packetSha256 ?? '',
    narrativeSha256: plan?.binding?.narrativeSha256 ?? '', reviewCompleted: completed, protocolValid,
    status: completed ? 'completed' : status === 'completed' ? 'incomplete' : status,
    issues: decoded?.issues ?? [], rejected: decoded?.rejected ?? [],
    protocolHolds: decoded?.protocolHolds ?? [], unboundFindings: decoded?.unboundFindings ?? [],
    literaryAcceptance: false, factualProof: false };
  return freeze({ ...record, receiptSha256: hash(JSON.stringify(record)) });
}

export function validateNarrativeProgressReviewReceipt(receipt, card, narrative) {
  const plan = createNarrativeProgressReviewPlan(card, narrative);
  const { receiptSha256, ...record } = receipt ?? {};
  const valid = plan.eligible && receipt?.version === NARRATIVE_PROGRESS_REVIEW_VERSION
    && receipt.reviewCompleted === true && receipt.protocolValid === true && receipt.status === 'completed'
    && receipt.bindingSha256 === plan.bindingSha256 && receipt.packetSha256 === plan.packetSha256
    && receipt.narrativeSha256 === plan.binding.narrativeSha256
    && receipt.literaryAcceptance === false && receipt.factualProof === false
    && Array.isArray(receipt.issues) && receipt.issues.every(isReviewRelation)
    && Array.isArray(receipt.protocolHolds) && !receipt.protocolHolds.length
    && Array.isArray(receipt.unboundFindings) && !receipt.unboundFindings.length
    && hash(JSON.stringify(record)) === receiptSha256;
  return { valid: Boolean(valid), literaryAcceptance: false, factualProof: false };
}

export function unchangedProgressFindings(receipt, narrative = '') {
  const text = String(narrative ?? '');
  const paragraphs = reviewParagraphSpans(text).map(part => ({ text: part.text, sha256: hash(part.text) }));
  return (receipt?.issues ?? []).filter(issue => {
    const first = text.indexOf(issue.first.original);
    // Even same-paragraph pairs retain their complete parent context.
    // Changed context isn't approval: final full-text review still owns it.
    return first >= 0 && text.indexOf(issue.second.original, first + issue.first.original.length) >= 0
      && paragraphs.some(part => part.sha256 === issue.first.paragraphSha256 && part.text.includes(issue.first.original))
      && paragraphs.some(part => part.sha256 === issue.second.paragraphSha256 && part.text.includes(issue.second.original));
  });
}
