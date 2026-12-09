import crypto from 'node:crypto';
import {
  createSourceSemanticReviewPlan, buildSourceSemanticReviewTask, decodeSourceSemanticReview,
  SOURCE_SEMANTIC_REVIEW_SYSTEM, createSourceSemanticReviewReceipt, isBoundSourceReviewReceipt,
  decodeSourceReviewCorrection,
} from './source-semantic-review.js';
import {
  createNarrativeProgressReviewPlan,
  createNarrativeProgressReviewReceipt,
} from './narrative-progress-review.js';
import { isReviewRelation } from './review-findings.js';

// A single initial diagnosis, not an extra call or an approval. Keep final
// source review bound to the actual repaired text in its existing protocol.
export const INITIAL_DRAFT_REVIEW_VERSION = 'initial-source-progress-diagnosis-v7-bound-correction';
export const INITIAL_DRAFT_REVIEW_SYSTEM = SOURCE_SEMANTIC_REVIEW_SYSTEM;
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
};
export function createInitialDraftReviewPlan(card, narrative) {
  const sourcePlan = createSourceSemanticReviewPlan(card, narrative);
  const progressPlan = createNarrativeProgressReviewPlan(card, narrative);
  const task = buildSourceSemanticReviewTask(sourcePlan);
  const blockedReasons = [...new Set([...sourcePlan.blockedReasons, ...progressPlan.blockedReasons])];
  return freeze({ version: INITIAL_DRAFT_REVIEW_VERSION, sourcePlan, progressPlan,
    bindingSha256: sourcePlan.bindingSha256, blockedReasons,
    eligible: Boolean(task && !blockedReasons.length), task,
    packetSha256: sourcePlan.packetSha256 });
}

export function buildInitialDraftReviewTask(plan) {
  return plan?.eligible && plan.version === INITIAL_DRAFT_REVIEW_VERSION ? plan.task : null;
}

function isBoundInitialEnvelope(receipt, plan) {
  if (!receipt || !plan?.eligible) return false;
  const { receiptSha256, ...record } = receipt;
  return receipt.version === INITIAL_DRAFT_REVIEW_VERSION && receipt.bindingSha256 === plan.bindingSha256
    && receipt.packetSha256 === plan.packetSha256 && receipt.narrativeSha256 === plan.sourcePlan.binding.narrativeSha256
    && receipt.evidenceOnly === true && receipt.publicationReady === false
    && receipt.literaryAcceptance === false && receipt.factualProof === false
    && receiptSha256 === hash(JSON.stringify(record)) && isBoundSourceReviewReceipt(receipt.sourceReceipt, plan.sourcePlan);
}

export function createInitialDraftReviewReceipt(plan, response, { status = 'completed', priorReceipt = null, correction = false } = {}) {
  let decoded = correction ? decodeSourceReviewCorrection(plan?.sourcePlan, priorReceipt?.sourceReceipt, response)
    : decodeSourceSemanticReview(plan?.sourcePlan, response);
  const priorBound = !priorReceipt || isBoundInitialEnvelope(priorReceipt, plan);
  if (!priorBound) decoded = { ...decoded, protocolValid: false,
    rejected: [...decoded.rejected, 'changed_prior_initial_review'] };
  const source = createSourceSemanticReviewReceipt(plan?.sourcePlan, decoded, {
    status, priorReceipt: priorBound ? priorReceipt?.sourceReceipt ?? null : null });
  const progress = { ...source, issues: source.issues.filter(isReviewRelation) };
  const valid = Boolean(plan?.eligible && source.protocolValid);
  const completed = status === 'completed' && valid;
  const record = { version: INITIAL_DRAFT_REVIEW_VERSION,
    bindingSha256: plan?.bindingSha256 ?? '', packetSha256: plan?.packetSha256 ?? '',
    narrativeSha256: plan?.sourcePlan?.binding?.narrativeSha256 ?? '',
    reviewCompleted: completed, protocolValid: valid,
    status: completed ? 'completed' : status === 'completed' ? 'incomplete' : status,
    sourceIssues: source.issues.filter(issue => !isReviewRelation(issue)),
    sourceSuggestions: source.suggestions, sourceReceipt: source,
    protocolNormalizations: source.protocolNormalizations,
    progressReceipt: createNarrativeProgressReviewReceipt(plan?.progressPlan, progress,
      { status: completed ? 'completed' : status === 'completed' ? 'incomplete' : status }),
    rejected: source.rejected,
    evidenceOnly: true, publicationReady: false, literaryAcceptance: false, factualProof: false };
  return freeze({ ...record, receiptSha256: hash(JSON.stringify(record)) });
}

export function validateInitialDraftReviewReceipt(receipt, card, narrative) {
  const plan = createInitialDraftReviewPlan(card, narrative);
  const { receiptSha256, ...record } = receipt ?? {};
  return Boolean(plan.eligible && receipt?.version === INITIAL_DRAFT_REVIEW_VERSION
    && receipt.reviewCompleted && receipt.protocolValid && receipt.status === 'completed'
    && receipt.bindingSha256 === plan.bindingSha256 && receipt.packetSha256 === plan.packetSha256
    && receipt.narrativeSha256 === plan.sourcePlan.binding.narrativeSha256
    && receipt.evidenceOnly === true && receipt.publicationReady === false
    && receipt.literaryAcceptance === false && receipt.factualProof === false
    && receiptSha256 === hash(JSON.stringify(record)) && isBoundInitialEnvelope(receipt, plan)
    && JSON.stringify(receipt.sourceIssues) === JSON.stringify(receipt.sourceReceipt.issues.filter(issue => !isReviewRelation(issue)))
    && JSON.stringify(receipt.progressReceipt.issues) === JSON.stringify(receipt.sourceReceipt.issues.filter(isReviewRelation)));
}

export function unchangedInitialSourceFindings(receipt, plan, narrative = '') {
  const paragraphs = String(narrative).split(/\n\s*\n+/u).map(value => value.trim()).filter(Boolean);
  return (receipt?.sourceIssues ?? []).filter(issue => {
    const context = plan.progressPlan.paragraphs.find(part => issue.start >= part.start && issue.end <= part.end);
    // Unchanged full local context proves a diagnosis was not addressed.
    // Changed wording/context is NOT proof of correction: the final review
    // and all program gates still independently own the repaired full text.
    return context && paragraphs.includes(context.text) && context.text.includes(issue.original);
  });
}
