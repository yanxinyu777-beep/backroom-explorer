import { buildKnowledgeFrame, hasLeadingKnowledgeCondition,
  partitionKnowledgeUnits, partitionKnowledgeSentences } from './knowledge-frame.js';
import { hasNoActivationPrerequisites } from '../source-unit-conditions.js';

const text = value => typeof value === 'string' ? value.trim() : '';
const SHA256 = /^[a-f0-9]{64}$/u;

// A leading past/future frame does not describe today's local availability.
// Do not reject an independent current rule merely for mentioning a future
// noun later in its text; full-unit condition/ref checks remain unchanged.
export function hasNonCurrentClaimTime(value = '') {
  return /^(?:(?:但(?:是)?|然而|不过|而)\s*)?(?:(?:这里|此处|这儿|房间里|本层级|整个层级)(?:在)?\s*)?(?:将来|未来|明天|后天|以后|往后|过去|从前|以前|当年|曾经|原先|那时)/u.test(String(value).trim());
}

// These three checks were moved intact from referent-authority. Presence
// continues to apply its own original role/instance rules after calling them.
export function sourceClaimScopeIdentity(card) {
  return card.sourceScope || card.levelFacts?.sourceScope || null;
}

export function isValidSourceClaimRef(ref, scope, records) {
  if (!ref || !Number.isInteger(ref.entryIndex) || ref.entryIndex < 0 || text(ref.text).length < 4
    || !text(ref.url) || ref.url !== scope?.sourceUrl) return false;
  if (Array.isArray(records) && records.length) {
    const record = records.find(entry => entry.entryIndex === ref.entryIndex);
    if (!record || record.text !== ref.text || record.sourceRef?.url && record.sourceRef.url !== ref.url) return false;
  }
  return true;
}

export function isValidSourceClaimScope(scope, card) {
  const retained = card.levelFacts?.validationSourceRecords;
  return card.levelFacts?.sourceScopeAudit?.scopeValid !== false && scope?.version === 1
    && text(scope.levelSlug) && (!card.levelSlug || scope.levelSlug === card.levelSlug)
    && text(scope.sourceUrl) && text(scope.archiveVersion) && SHA256.test(scope.archiveHash || '')
    && ['source-arrival', 'session-choice', 'settled-move'].includes(scope.selectionReason)
    && Array.isArray(scope.sourceRefs) && scope.sourceRefs.length > 0
    && scope.sourceRefs.every(ref => Number.isInteger(ref?.entryIndex) && ref.entryIndex >= 0 && text(ref.text).length >= 4
      && (!Array.isArray(retained) || !retained.length || retained.some(record => record.entryIndex === ref.entryIndex && record.text === ref.text)));
}

const VIEW_BUCKETS = ['currentObservations', 'currentRules', 'conditionalRules', 'phaseRules',
  'otherPlace', 'epistemic', 'archiveOnly', 'unboundDescriptions'];
const CURRENT_BUCKET_ROLE = Object.freeze({ currentObservations: 'observation', currentRules: 'known-rule' });
const CURRENT_DISPOSITION = Object.freeze({ observation: 'current-observation', 'known-rule': 'known-rule-not-action' });
const plainData = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).every(key => typeof key === 'string'
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')));

function currentLiteral(value, scope = null) {
  const frame = buildKnowledgeFrame([value]);
  const elsewhere = value.match(/(?:另(?:一|外)(?:间|个|处|片|段)(?:的)?|别的|其他的?)(?:房间|区域|房屋|走廊|地带|水池|平台)/u)?.[0];
  return !hasLeadingKnowledgeCondition(value) && !hasNonCurrentClaimTime(value) && !frame.reported.length && !frame.conditional.length
    && !frame.uncertain.length && !/曾经|过去|昔日|从前|原先|原本|以前|那时/u.test(value)
    && (!elsewhere || text(scope?.location).includes(elsewhere) || text(scope?.region).includes(elsewhere));
}

// Check the complete governing source unit, not just an authentic substring.
// Otherwise a short "没有出口" cut from "如果开灯，没有出口" would acquire
// current authority when the caller omitted the condition field. A later,
// independent conditional sentence must not erase an earlier current fact.
function currentParentContains(unit, scope) {
  const parent = unit.sourceRef.text;
  const original = text(unit.originalText || unit.text);
  const qualifiedParts = partitionKnowledgeUnits(parent).flatMap(partition => partitionKnowledgeSentences(partition));
  let cursor = 0;
  for (const part of qualifiedParts) {
    const start = parent.indexOf(part, cursor);
    if (start < 0) continue;
    cursor = start + part.length;
    if (!currentLiteral(part, scope)) continue;
    // Unlike an action trigger, an exception is valid current knowledge, but
    // its consequent cannot be detached and promoted into an absolute claim.
    const exceptionPrefix = part.match(/^(?:除了|除去|除)[^，,。！？；]{1,80}[，,]/u)?.[0];
    if (exceptionPrefix && !original.startsWith(exceptionPrefix)) continue;
    if (unit.sourceRef.charStart !== undefined) {
      if (unit.sourceRef.charStart >= start && unit.sourceRef.charEnd <= cursor) return true;
    } else if (part.includes(original)) return true;
  }
  return false;
}

function unitFailure(unit, scope, retained, bucket = '') {
  if (!plainData(unit) || !plainData(unit.sourceRef)) return 'non_data_source_unit';
  if (!['observation', 'known-rule'].includes(unit.role)) return 'non_current_source_role';
  if (bucket && CURRENT_BUCKET_ROLE[bucket] !== unit.role) return 'non_current_source_bucket';
  for (const key of ['disposition', 'validationDisposition']) {
    if (Object.hasOwn(unit, key) && unit[key] !== undefined
      && unit[key] !== CURRENT_DISPOSITION[unit.role]) return 'non_current_source_disposition';
  }
  for (const key of ['conditions', 'region', 'location', 'remoteSubject']) {
    if (unit[key] !== undefined && unit[key] !== null && typeof unit[key] !== 'string') return 'invalid_source_qualifier';
  }
  if (unit.distanceScopeReached !== undefined && unit.distanceScopeReached !== null
    && typeof unit.distanceScopeReached !== 'boolean') return 'invalid_source_qualifier';
  if (unit.conditions || !hasNoActivationPrerequisites(unit)) return 'unsettled_source_condition';
  if (!isValidSourceClaimRef(unit.sourceRef, scope, retained)) return 'unbound_source_reference';
  const original = text(unit.originalText || unit.text);
  // originalText being authentic does not authenticate a changed unit.text.
  // Negative propositions are parsed from this complete literal only.
  if (!original || text(unit.text) !== original || !unit.sourceRef.text.includes(original)) return 'unit_text_not_proven';
  const ref = unit.sourceRef;
  if (ref.charStart !== undefined || ref.charEnd !== undefined) {
    if (!Number.isInteger(ref.charStart) || !Number.isInteger(ref.charEnd) || ref.charStart < 0
      || ref.charEnd <= ref.charStart || ref.charEnd > ref.text.length
      || ref.text.slice(ref.charStart, ref.charEnd).trim() !== original) return 'source_interval_mismatch';
  }
  if (!currentLiteral(original, scope) || !currentParentContains(unit, scope)) return 'qualified_source_literal';
  if (unit.region && (typeof unit.region !== 'string' || unit.region !== scope.region)) return 'other_source_region';
  if (unit.location && (typeof unit.location !== 'string'
    || !text(scope.location).includes(unit.location) && !text(scope.region).includes(unit.location))) return 'other_source_location';
  if (unit.distanceMeters !== undefined && unit.distanceMeters !== null
    && (!Number.isFinite(unit.distanceMeters) || unit.distanceMeters < 0
      || unit.distanceMeters > 0 && unit.distanceScopeReached !== true)) return 'unreached_source_distance';
  if (unit.remoteSubject && unit.distanceScopeReached !== true) return 'unreached_source_subject';
  return '';
}

/** Current, source-bound proposition records, not source-name recurrence.
 * This is intentionally separate from referent presence: an unconditional
 * negative known-rule can apply without installing an object beside me.
 * Typed failures never fall back to allowedFacts, old prose or noun lists. */
export function collectBoundSourceClaimRecords(card = {}) {
  const level = card.levelFacts || {}; const scope = sourceClaimScopeIdentity(card);
  const typed = Boolean(scope || Array.isArray(level.writingUnits) || Array.isArray(level.sourceImageWritingUnits)
    || level.validationSourceView || card.imageItinerary);
  const records = [], rejected = [];
  if (!typed) {
    for (const [index, value] of (Array.isArray(level.allowedFacts) ? level.allowedFacts : []).entries()) {
      if (typeof value !== 'string' || !value.trim() || !currentLiteral(value)) continue;
      records.push({ text: value, kind: 'legacy-source', unitId: `legacy:${index}`, role: 'observation',
        sourceRef: null, conditions: '', activationRefs: [], region: '', location: '' });
    }
  } else if (!plainData(scope) || !isValidSourceClaimScope(scope, card)) rejected.push({ reason: 'invalid_source_scope' });
  else {
    const view = level.validationSourceView;
    const units = view ? plainData(view) && VIEW_BUCKETS.every(key => !Object.hasOwn(view, key) || Array.isArray(view[key]))
      ? VIEW_BUCKETS.flatMap(bucket => (view[bucket] || []).map(unit => ({ unit, bucket }))) : []
      : (Array.isArray(level.writingUnits) ? level.writingUnits : []).map(unit => ({ unit, bucket: '' }));
    for (const { unit, bucket } of units) {
      const reason = unitFailure(unit, scope, level.validationSourceRecords, bucket);
      if (reason) { rejected.push({ unitId: plainData(unit) ? text(unit.id) : '', reason }); continue; }
      records.push({ text: unit.originalText || unit.text, kind: 'bound-source-unit', unitId: unit.id,
        sourceRef: { ...unit.sourceRef }, role: unit.role, conditions: unit.conditions ?? '',
        activationRefs: unit.activationRefs ?? [], region: unit.region || '', location: unit.location || '',
        distanceMeters: unit.distanceMeters ?? null, remoteSubject: unit.remoteSubject || '',
        distanceScopeReached: unit.distanceScopeReached === true,
        ...(bucket ? { sourceBucket: bucket } : {}),
        ...(Object.hasOwn(unit, 'disposition') ? { disposition: unit.disposition } : {}),
        ...(Object.hasOwn(unit, 'validationDisposition') ? { validationDisposition: unit.validationDisposition } : {}) });
    }
  }
  return { version: 'source-claim-authority-v1', typed, scope, records, rejected,
    grantsQualityApproval: false };
}
