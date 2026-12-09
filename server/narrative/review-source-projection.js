/** A source INPUT renderer, never an output-review adapter or an authority
 * decision. Only top-level server S identifiers move to a private sidecar.
 * Every other JSON field and every authored source character is retained.
 */
export const REVIEW_SOURCE_PROJECTION_VERSION = 'review-source-projection-v1';

const GENERATED_SOURCE_ID = /^S[1-9]\d*$/u;
const ATTRIBUTE_PREFIX = '材料属性：';
const TEXT_PREFIX = '原文：';
const CONDITION_PREFIX = '条件：';
const SAME_CONDITION = '同条完整原文';
const own = (value, key) => Object.hasOwn(value, key);

function invalid(reason) {
  return Object.assign(new TypeError('Review source projection cannot be represented without loss.'), {
    code: 'REVIEW_SOURCE_PROJECTION_INVALID', reason,
  });
}

// JSON.stringify alone would invoke getters/toJSON, silently omit undefined
// or symbol fields, and convert non-finite numbers. Reject those values before
// copying. Canonical key order permits grouping equal JSON attributes
// without making their original field insertion order a semantic difference.
function jsonCopy(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw invalid('non_json_number');
    return value;
  }
  if (!value || typeof value !== 'object') throw invalid('non_json_value');
  if (ancestors.has(value)) throw invalid('circular_value');
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) {
    throw invalid('non_plain_json_value');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) throw invalid('symbol_property');
  const dataKeys = array ? keys.filter(key => key !== 'length') : keys;
  if (array && (dataKeys.length !== value.length
    || dataKeys.some((key, index) => key !== String(index)))) throw invalid('non_dense_json_array');
  const descriptors = dataKeys.map(key => [key, Object.getOwnPropertyDescriptor(value, key)]);
  if (descriptors.some(([, descriptor]) => !descriptor.enumerable || !own(descriptor, 'value'))) {
    throw invalid('non_data_json_property');
  }
  ancestors.add(value);
  try {
    if (array) return descriptors.map(([, descriptor]) => jsonCopy(descriptor.value, ancestors));
    return Object.fromEntries(descriptors.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, descriptor]) => [key, jsonCopy(descriptor.value, ancestors)]));
  } finally { ancestors.delete(value); }
}

function sourceRegistry(ids) {
  const seen = new Set();
  for (const id of ids) {
    if (id === null) continue;
    if (typeof id !== 'string' || !GENERATED_SOURCE_ID.test(id) || seen.has(id)) {
      throw invalid('source_identifier_registry');
    }
    seen.add(id);
  }
}

/** `text` is the only model-facing member. `sourceIds` is a positional,
 * SERVER-ONLY mapping for diagnostics/round-trip checks; never append the
 * returned whole object to a prompt. Source words such as S11 stay literal.
 * Non-S ids are not assumed to be program metadata and remain attributes.
 */
export function projectReviewSources(rows) {
  const sources = jsonCopy(rows);
  if (!Array.isArray(sources)) throw invalid('source_rows_not_array');
  const lines = []; const sourceIds = []; let previousAttributes = null;
  for (const row of sources) {
    if (!row || Array.isArray(row) || typeof row !== 'object' || typeof row.text !== 'string') {
      throw invalid('source_row_fields');
    }
    const generatedId = typeof row.id === 'string' && GENERATED_SOURCE_ID.test(row.id) ? row.id : null;
    sourceIds.push(generatedId);
    const attributes = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'text'
      && key !== 'conditions' && !(key === 'id' && generatedId !== null)));
    const serializedAttributes = JSON.stringify(attributes);
    if (serializedAttributes !== previousAttributes) {
      lines.push(`${ATTRIBUTE_PREFIX}${serializedAttributes}`);
      previousAttributes = serializedAttributes;
    }
    lines.push(`${TEXT_PREFIX}${JSON.stringify(row.text)}`);
    // Presence matters: false/null/empty are not the same as an absent field.
    if (own(row, 'conditions')) lines.push(`${CONDITION_PREFIX}${row.conditions === row.text
      ? SAME_CONDITION : JSON.stringify(row.conditions)}`);
  }
  sourceRegistry(sourceIds);
  return Object.freeze({ version: REVIEW_SOURCE_PROJECTION_VERSION,
    text: lines.join('\n'), sourceIds: Object.freeze(sourceIds) });
}

function readJson(source) {
  let parsed;
  try { parsed = JSON.parse(source); }
  catch { throw invalid('projection_json'); }
  const copied = jsonCopy(parsed);
  // The producer emits canonical JSON. This also refuses duplicate keys or
  // noncanonical hand-edited envelopes rather than silently taking the last.
  if (JSON.stringify(copied) !== source) throw invalid('noncanonical_projection_json');
  return copied;
}

/** Pure test/diagnostic inverse, not a parser for model responses and never a
 * means to approve sources, prose, contacts or an incomplete review receipt.
 */
export function restoreReviewSources(projection) {
  const projected = jsonCopy(projection);
  if (!projected || Array.isArray(projected) || typeof projected !== 'object'
    || Object.keys(projected).sort().join('|') !== 'sourceIds|text|version'
    || projected.version !== REVIEW_SOURCE_PROJECTION_VERSION || typeof projected.text !== 'string'
    || !Array.isArray(projected.sourceIds)) throw invalid('projection_fields');
  sourceRegistry(projected.sourceIds);
  const rows = []; let attributes = null; let canAcceptCondition = false;
  for (const line of projected.text === '' ? [] : projected.text.split('\n')) {
    if (line.startsWith(ATTRIBUTE_PREFIX)) {
      attributes = readJson(line.slice(ATTRIBUTE_PREFIX.length));
      if (!attributes || Array.isArray(attributes) || typeof attributes !== 'object'
        || own(attributes, 'text') || own(attributes, 'conditions')
        || typeof attributes.id === 'string' && GENERATED_SOURCE_ID.test(attributes.id)) {
        throw invalid('projection_attributes');
      }
      canAcceptCondition = false;
    } else if (line.startsWith(TEXT_PREFIX)) {
      if (!attributes) throw invalid('projection_attributes_missing');
      const text = readJson(line.slice(TEXT_PREFIX.length));
      if (typeof text !== 'string') throw invalid('projection_text_type');
      rows.push({ ...attributes, text });
      canAcceptCondition = true;
    } else if (line.startsWith(CONDITION_PREFIX)) {
      if (!canAcceptCondition) throw invalid('projection_condition_position');
      const source = line.slice(CONDITION_PREFIX.length);
      rows.at(-1).conditions = source === SAME_CONDITION ? rows.at(-1).text : readJson(source);
      canAcceptCondition = false;
    } else throw invalid('unknown_projection_line');
  }
  if (rows.length !== projected.sourceIds.length) throw invalid('projection_registry_length');
  for (const [index, row] of rows.entries()) {
    const id = projected.sourceIds[index];
    if (id === null) continue;
    if (own(row, 'id')) throw invalid('projection_identifier_collision');
    row.id = id;
  }
  const canonical = projectReviewSources(rows);
  if (canonical.text !== projected.text) throw invalid('noncanonical_projection_groups');
  return rows;
}
