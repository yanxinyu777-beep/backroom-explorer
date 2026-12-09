// Wire-format adaptation only. It cannot choose a sentence, classify a memory,
// resolve a negative finding, or make a review complete. Keep the raw reply
// untouched so diagnostics can retain the actual provider response separately.
const SINGLE_KINDS = new Set(['fact', 'action', 'state', 'grammar']);

function isDensePlainDataArray(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return true;
}

function copyWithValue(value, key, replacement) {
  // Descriptors preserve unknown/non-enumerable/symbol metadata rather than
  // silently dropping it via JSON round-tripping or an object spread.
  const descriptors = Object.getOwnPropertyDescriptors(value);
  descriptors[key] = { ...descriptors[key], value: replacement };
  return Object.create(Object.getPrototypeOf(value), descriptors);
}

export function normalizeReviewWireEnvelope(response) {
  const normalizations = []; const protocolHolds = [];
  const result = value => ({ response: value, normalizations, protocolHolds });
  let envelope = response;
  if (Array.isArray(response)) {
    // Check BEFORE copying: map/JSON.stringify would erase extra properties
    // or holes which may carry uninspected negative information.
    if (!isDensePlainDataArray(response)) {
      protocolHolds.push('uninspected_bare_array_envelope');
      return result(response);
    }
    envelope = { issues: response };
    normalizations.push({ field: 'response', disposition: 'wrapped-bare-issues-array',
      from: 'array', to: 'object-with-issues' });
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    if (envelope != null && (typeof envelope !== 'string' || envelope.trim().length > 0)) {
      protocolHolds.push('uninspected_review_wire_value');
    }
    return result(envelope);
  }
  const issuesDescriptor = Object.getOwnPropertyDescriptor(envelope, 'issues');
  // Missing/non-array containers remain exactly as received. Core validation
  // owns their rejection and persistent hold; never guess object -> [object].
  if (!issuesDescriptor || !Object.hasOwn(issuesDescriptor, 'value')
    || !Array.isArray(issuesDescriptor.value)) return result(envelope);
  const issues = issuesDescriptor.value;
  if (!isDensePlainDataArray(issues)) {
    protocolHolds.push('uninspected_issues_array');
    return result(envelope);
  }
  const copied = Array.from({ length: issues.length }, (_, index) => {
    const item = Object.getOwnPropertyDescriptor(issues, String(index)).value;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const kind = Object.getOwnPropertyDescriptor(item, 'kind');
    const related = Object.getOwnPropertyDescriptor(item, 'related');
    if (!kind || !Object.hasOwn(kind, 'value') || !SINGLE_KINDS.has(kind.value)
      || !related || !Object.hasOwn(related, 'value') || related.value !== '') return item;
    normalizations.push({ field: `issues[${index}].related`, disposition: 'empty-single-related-as-null',
      from: '', to: null });
    return copyWithValue(item, 'related', null);
  });
  // In particular, do not add memory:'new' to a wrapped bare array. Existing
  // memory classification and all source/action/state checks still apply.
  return result(copyWithValue(envelope, 'issues', copied));
}
