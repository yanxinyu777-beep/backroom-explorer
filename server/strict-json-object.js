const invalid = (code, extra = {}) => Object.assign(new SyntaxError(code), { code, ...extra });

/** Inspect valid JSON before duplicate object keys can be silently discarded.
 * Escaped names are compared as decoded strings. No wrapper/tail extraction. */
export function duplicateJsonKeys(source) {
  if (typeof source !== 'string') throw invalid('STRICT_JSON_INPUT');
  JSON.parse(source);
  let index = 0; const duplicates = [];
  const whitespace = () => { while (index < source.length && /\s/u.test(source[index])) index++; };
  const string = () => {
    const begin = index++;
    while (index < source.length) {
      if (source[index] === '\\') { index += 2; continue; }
      if (source[index++] === '"') return JSON.parse(source.slice(begin, index));
    }
    throw invalid('STRICT_JSON_STRING');
  };
  const value = (path, depth) => {
    if (depth > 40) throw invalid('STRICT_JSON_DEPTH');
    whitespace();
    if (source[index] === '{') {
      index++; whitespace(); const keys = new Set();
      if (source[index] === '}') { index++; return; }
      for (;;) {
        whitespace(); const key = string(); whitespace(); index++;
        if (keys.has(key)) duplicates.push(`duplicate_key:${path}.${key}`);
        keys.add(key); value(`${path}.${key}`, depth + 1); whitespace();
        if (source[index++] === '}') return;
      }
    }
    if (source[index] === '[') {
      index++; whitespace(); let item = 0;
      if (source[index] === ']') { index++; return; }
      for (;;) { value(`${path}[${item++}]`, depth + 1); whitespace(); if (source[index++] === ']') return; }
    }
    if (source[index] === '"') { string(); return; }
    while (index < source.length && !/[\s,\]}]/u.test(source[index])) index++;
  };
  value('result', 0); return duplicates;
}

export function parseStrictJsonObject(source) {
  const duplicates = duplicateJsonKeys(source);
  if (duplicates.length) throw invalid('STRICT_JSON_DUPLICATE_KEYS', { duplicates });
  const result = JSON.parse(source);
  if (result === null || typeof result !== 'object' || Array.isArray(result)) throw invalid('STRICT_JSON_OBJECT_REQUIRED');
  const finite = (value) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw invalid('STRICT_JSON_NONFINITE');
    if (value && typeof value === 'object') Object.values(value).forEach(finite);
  };
  finite(result); return result;
}
