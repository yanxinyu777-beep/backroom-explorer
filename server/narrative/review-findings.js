import crypto from 'node:crypto';
import { inspectExplicitFindingTargets, normalizeFindingTargetId } from './finding-targets.js';

// One address space for every kind of diagnosis. These are bounded negative
// observations, never an occurrence, source attribution or quality approval.
export const REVIEW_FINDINGS_VERSION = 'bound-sentence-findings-v7-display-targets';
export const REVIEW_FINDINGS_LIMIT = 9;
const SINGLE_KINDS = new Set(['fact', 'action', 'state', 'grammar']);
const RELATION_KINDS = new Set(['repeat', 'link']);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const stableFinding = value => Array.isArray(value) ? value.map(stableFinding)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stableFinding(value[key])])) : value;
export const unresolvedFindingId = value => hash(JSON.stringify(stableFinding(value)));
export const isReviewRelation = value => RELATION_KINDS.has(value?.kind);

export function hasUninspectedReviewContent(value) {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0 || Reflect.ownKeys(value).some(key => key !== 'length');
  return typeof value === 'object' ? Reflect.ownKeys(value).length > 0 : true;
}

export function reviewParagraphSpans(text) {
  let cursor = 0;
  return text.split(/\n\s*\n+/u).filter(part => part.trim()).map((raw, index) => {
    const rawStart = text.indexOf(raw, cursor); const clean = raw.trim();
    const start = rawStart + raw.indexOf(clean); cursor = rawStart + raw.length;
    return { number: index + 1, text: clean, start, end: start + clean.length };
  });
}

export function reviewSentenceSpans(narrative) {
  const spans = []; let start = 0;
  const push = end => {
    const raw = narrative.slice(start, end); const original = raw.trim();
    if (!original) return;
    const located = start + raw.indexOf(original);
    spans.push({ id: `T${spans.length + 1}`, original, start: located,
      end: located + original.length, originalSha256: hash(original) });
  };
  for (let cursor = 0; cursor < narrative.length; cursor++) {
    const char = narrative[cursor];
    if (char === '\n') { push(cursor); start = cursor + 1; continue; }
    if (!'。！？'.includes(char)) continue;
    let end = cursor + 1;
    while (end < narrative.length && '”’」』'.includes(narrative[end])) end++;
    push(end); start = end; cursor = end - 1;
  }
  push(narrative.length);
  return spans;
}

function boundSpan(plan, id, paragraphs) {
  const span = plan.spans.find(value => value.id === id);
  if (!span) return null;
  const parent = paragraphs.find(part => span.start >= part.start && span.end <= part.end);
  return parent ? { ...span, paragraph: parent.number, paragraphSha256: hash(parent.text),
    paragraphStart: parent.start, paragraphEnd: parent.end } : null;
}

function grammarPreference(reason) {
  const preference = /多(?:搭配|用于|用来)|(?:通常|一般)(?:搭配|用于|用来)|更(?:自然|合适|流畅|顺畅|贴切|生动)|不够(?:自然|流畅|顺畅|生动)|生硬|(?:建议|最好|应当|应该|宜)[^。；]{0,18}(?:改|用|写|换|删|搭配)/u.test(reason);
  const definite = /不能(?:作|表示|指)|不是[^。；]{0,12}(?:意思|含义)|不(?:表示|意为)|(?:意思|含义)[^。；]{0,16}(?:无关|矛盾|错误)|缺少(?:主语|谓语|宾语)|漏(?:了|掉)(?:主语|谓语|宾语)|(?:主语|谓语|宾语)[^。；]{0,8}(?:缺失|残缺)/u.test(reason);
  return preference && !definite;
}

const denseDataArray = value => Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
  && Reflect.ownKeys(value).length === value.length + 1 && Array.from({ length: value.length }, (_, index) =>
    Object.getOwnPropertyDescriptor(value, String(index))).every(descriptor => descriptor
      && Object.hasOwn(descriptor, 'value') && descriptor.enumerable);

function copyFindingWireData(value, seen = new Set()) {
  if (value === null || ['string', 'boolean'].includes(typeof value)
    || typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || seen.has(value) || seen.size > 40
    || ![Object.prototype, null, Array.prototype].includes(Object.getPrototypeOf(value))) throw new TypeError('non_json_finding');
  if (Array.isArray(value) && !denseDataArray(value)) throw new TypeError('non_json_finding');
  seen.add(value); const copied = Array.isArray(value) ? [] : {};
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('non_json_finding');
    Object.defineProperty(copied, key, { value: copyFindingWireData(descriptor.value, seen), enumerable: true, writable: true, configurable: true });
  }
  seen.delete(value); return copied;
}

export function decodeBoundReviewFindings(plan, items, { limit = REVIEW_FINDINGS_LIMIT } = {}) {
  const issues = []; const suggestions = []; const rejected = []; const normalizations = []; const protocolHolds = []; const unboundFindings = [];
  const result = () => ({ protocolValid: rejected.length === 0, issues, suggestions, rejected, normalizations, protocolHolds, unboundFindings });
  if (!plan?.eligible || typeof plan.narrative !== 'string' || !Array.isArray(plan.spans)
    || plan.binding?.narrativeSha256 !== hash(plan.narrative)
    || JSON.stringify(plan.spans) !== JSON.stringify(reviewSentenceSpans(plan.narrative))) {
    rejected.push('invalid_sentence_registry'); return result();
  }
  if (!Array.isArray(items) || items.length > limit) {
    rejected.push('finding_capacity');
    if (Array.isArray(items)) protocolHolds.push('uninspected_finding_tail');
    else if (hasUninspectedReviewContent(items)) protocolHolds.push('uninspected_finding_container');
    return result();
  }
  const paragraphs = reviewParagraphSpans(plan.narrative);
  const knownSourceIds = new Set((plan.sources ?? []).map(value => value.id));
  const allowedFields = new Set(['kind', 'sentence', 'related', 'reason', 'sourceIds']);
  const normalizeId = (value, field) => {
    const id = normalizeFindingTargetId(value);
    if (id !== value) normalizations.push({ field, from: value, to: id });
    return id;
  };
  const add = (collection, value, key) => {
    const prior = collection.find(item => item.findingKey === key);
    if (!prior) { collection.push({ ...value, findingKey: key }); return; }
    prior.reasons ??= [prior.reason];
    if (!prior.reasons.includes(value.reason)) prior.reasons.push(value.reason);
    prior.reason = prior.reasons.join('\n');
    prior.sourceIds = [...new Set([...(prior.sourceIds ?? []), ...(value.sourceIds ?? [])])];
    prior.mergedReports = (prior.mergedReports || 0) + 1;
    normalizations.push({ field: 'issues', disposition: 'merged-negative-reports', findingKey: key });
  };
  for (const [index, item] of items.entries()) {
    // A rejected nonempty item may still contain a real diagnosis. Keeping
    // only its format error lets an empty same-packet retry erase that risk.
    // Hold the uninspected content, without guessing its kind/T address or
    // promoting its raw reason into a factual error or stylistic veto.
    const holdUninspected = (code, content = item) => {
      if (hasUninspectedReviewContent(content)) protocolHolds.push(`uninspected_finding:${index}:${code}`);
    };
    const rejectUninspected = code => { rejected.push(code); holdUninspected(code); };
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || !['kind', 'sentence', 'reason'].every(key => Object.hasOwn(item, key))) {
      rejectUninspected('issue_fields'); continue;
    }
    const itemErrors = [];
    const unknownFields = Reflect.ownKeys(item).filter(key => !allowedFields.has(key));
    if (unknownFields.length) {
      rejected.push('issue_fields'); itemErrors.push('issue_fields');
      for (const key of unknownFields) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!Object.hasOwn(descriptor, 'value')) holdUninspected('issue_fields');
        else holdUninspected('issue_fields', descriptor.value);
      }
    }
    const { kind, reason } = item;
    const relation = RELATION_KINDS.has(kind);
    if (!relation && !SINGLE_KINDS.has(kind)) { rejectUninspected('issue_kind'); continue; }
    const sentence = normalizeId(item.sentence, 'sentence');
    const span = typeof sentence === 'string' ? boundSpan(plan, sentence, paragraphs) : null;
    if (!span) { rejectUninspected('unbound_sentence'); continue; }
    if (typeof reason !== 'string' || reason.trim().length < (relation ? 12 : 6) || reason.length > 220) {
      rejectUninspected('issue_reason'); continue;
    }
    const targetConflict = inspectExplicitFindingTargets({ kind, sentence, related: item.related, reason });
    if (!targetConflict.compatible) {
      let rawFinding; let rawFindingCaptureError = false;
      try { rawFinding = copyFindingWireData(item); }
      catch {
        // Non-JSON runtime fixtures cannot trigger getters while being saved.
        // The actual provider's complete JSON item is retained without this
        // fallback; an uninspectable descriptor remains an explicit hold.
        rawFinding = { kind, sentence: item.sentence, reason }; rawFindingCaptureError = true;
      }
      rejectUninspected('conflicting_explicit_target');
      unboundFindings.push({ index, code: 'conflicting_explicit_target', rawFinding, targetConflict,
        ...(rawFindingCaptureError ? { rawFindingCaptureError: true } : {}) });
      continue;
    }
    let sourceIds = Object.hasOwn(item, 'sourceIds') ? item.sourceIds : [];
    if (!denseDataArray(sourceIds) || sourceIds.length > knownSourceIds.size
      || new Set(sourceIds).size !== sourceIds.length
      || sourceIds.some(id => typeof id !== 'string' || !knownSourceIds.has(id))) {
      rejected.push('unknown_source_reference'); itemErrors.push('unknown_source_reference');
      holdUninspected('unknown_source_reference', sourceIds);
      // Invalid non-authorizing metadata is not a source citation, but must
      // not erase the negative whose T sentence/reason are already bound.
      sourceIds = [];
    }
    const fragments = [...reason.matchAll(/[“「『"]([^”」』"]{2,48})[”」』"]/gu)]
      .map(match => match[1]).filter(fragment => span.original.includes(fragment));
    if (kind === 'grammar' && !fragments.length) { rejectUninspected('unlocated_reason'); continue; }
    let value = { ...span, kind, sentence, related: null, reason: reason.trim(), fragments: [...new Set(fragments)],
      sourceIds: [...sourceIds], narrativeSha256: plan.binding.narrativeSha256, bindingSha256: plan.bindingSha256,
      ...(itemErrors.length ? { protocolErrors: itemErrors } : {}),
      ...(kind === 'fact' && !sourceIds.length ? { sourceReferenceMode: 'no-provided-support-alleged' } : {}) };
    let key = `${kind}:${span.id}`;
    if (relation) {
      const otherId = normalizeId(item.related, 'related');
      const other = typeof otherId === 'string' ? boundSpan(plan, otherId, paragraphs) : null;
      if (!other || other.id === span.id) {
        rejectUninspected('unbound_progress_relation');
        let rawFinding, rawFindingCaptureError = false;
        try { rawFinding = copyFindingWireData(item); }
        catch { rawFinding = { kind, sentence: item.sentence, reason }; rawFindingCaptureError = true; }
        const binding = JSON.parse(JSON.stringify(plan.binding));
        const record = { index, code: 'unbound_progress_relation', rawFinding,
          binding, bindingSha256: plan.bindingSha256, packetSha256: plan.packetSha256 ?? '',
          narrativeSha256: plan.binding.narrativeSha256, target: { ...span },
          ...(rawFindingCaptureError ? { rawFindingCaptureError: true } : {}) };
        unboundFindings.push({ ...record, id: unresolvedFindingId(record) });
        continue;
      }
      const [first, second] = span.start < other.start ? [span, other] : [other, span];
      if (first.end > second.start) { rejectUninspected('unbound_progress_relation'); continue; }
      if (span.id !== second.id) normalizations.push({ field: 'relation', disposition: 'explicit-pair-text-order',
        from: [sentence, otherId], to: [second.id, first.id] });
      value = { ...value, ...second, sentence: second.id, related: first.id, first, second };
      key = `${kind}:${first.id}:${second.id}`;
    } else if (Object.hasOwn(item, 'related') && item.related === '') {
      normalizations.push({ field: 'related', from: '', to: null });
    } else if (Object.hasOwn(item, 'related') && item.related !== null) {
      // A malformed extra relation does not erase a single-kind finding
      // whose T span and reason already bind. Do not guess S -> sourceId or
      // T -> a different kind; retain the raw reply separately, keep this
      // negative and hold any nonempty uninspected field across retries.
      rejected.push('unexpected_related_sentence');
      value.protocolErrors = [...new Set([...(value.protocolErrors ?? []), 'unexpected_related_sentence'])];
      if (hasUninspectedReviewContent(item.related)) protocolHolds.push(`uninspected_single_related:${span.id}`);
    }
    if (kind === 'grammar' && grammarPreference(reason)) {
      add(suggestions, { ...value, disposition: 'unproven_word_preference' }, key); continue;
    }
    add(issues, value, key);
  }
  return result();
}

// Preserve already bound negatives across a SAME-packet format retry. This
// has no power to make a response complete, assign a new source, or move a
// finding onto another draft. Rebind every exact span before merging reasons.
export function preserveBoundReviewFindings(plan, current, priorIssues = []) {
  if (!priorIssues.length) return current;
  const combined = [...priorIssues, ...(current?.issues ?? [])];
  const paragraphs = reviewParagraphSpans(plan.narrative);
  const sameSpan = (value, expected) => expected && value && Object.entries(expected)
    .every(([key, item]) => value[key] === item);
  const rejected = [];
  const wire = [];
  for (const issue of combined) {
    const span = boundSpan(plan, issue.id, paragraphs);
    if (!span || issue.bindingSha256 !== plan.bindingSha256
      || issue.narrativeSha256 !== plan.binding.narrativeSha256
      || !sameSpan(issue, span)
      || isReviewRelation(issue) && (!sameSpan(issue.first, boundSpan(plan, issue.related, paragraphs))
        || !sameSpan(issue.second, span))) {
      rejected.push('changed_prior_finding'); continue;
    }
    for (const reason of issue.reasons ?? [issue.reason]) wire.push({ kind: issue.kind,
      sentence: issue.sentence ?? issue.id, related: issue.related ?? null, reason,
      sourceIds: issue.sourceIds ?? [] });
  }
  const merged = decodeBoundReviewFindings(plan, wire, { limit: REVIEW_FINDINGS_LIMIT * 4 });
  const errors = [...(current?.rejected ?? []), ...rejected, ...merged.rejected];
  return { ...current, protocolValid: Boolean(current?.protocolValid && !errors.length),
    issues: merged.issues, rejected: [...new Set(errors)],
    protocolHolds: [...new Set([...(current?.protocolHolds ?? []), ...merged.protocolHolds])],
    unboundFindings: [...(current?.unboundFindings ?? []), ...merged.unboundFindings],
    normalizations: [...(current?.normalizations ?? []), ...merged.normalizations,
      { field: 'issues', disposition: 'preserved-same-packet-negatives', count: priorIssues.length }] };
}
