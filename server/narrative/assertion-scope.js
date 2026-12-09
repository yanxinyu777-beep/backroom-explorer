// Syntax projections only: all spans are literal UTF16 substrings. They do
// not supply objects, source authority, actions or permission to publish.
const CLAUSE_END = /[，,。！？!?；;\n]/u;
const COMPARISON = /仿佛|如同|宛如|好似|(?<![图画影神雕塑肖摄录])像/u;
const TEMPORAL_SCENARIO = /(?:时候|之际|清晨|早晨|凌晨|傍晚|夜晚|深夜|午后|盛夏|寒冬|春天|夏天|秋天|冬天|(?:[\p{Script=Han}]{1,8})时)/u;
const CLOSED_COMPARISON = /(?:一样|一般|似的|那样|的(?!时候|时)[\p{Script=Han}]{1,14})\s*$/u;
// An existential continuation explicitly bound to a comparison's temporal
// scenario is not a fresh observation. Unknown continuations remain checked;
// an ordinary property after “水面像玻璃，泛着白光” is not omitted.
const DEPENDENT_SCENARIO_CONTINUATION = /^(?:(?:恰好|正好|正巧|恰巧|刚好|恰恰|偏偏)(?:地)?(?:又|也|还)?(?:有|是|让|使|令)|(?:那时|当时|那会儿|那个时候|那一刻))/u;
const EXPLICIT_PRESENT = /现在|如今|此刻|眼前|眼下|这里|这儿|此处/u;
const INDEPENDENT_RETURN = /(?:但(?:是)?|然而|不过|可是|而)(?=(?:现在|如今|此刻|眼前|眼下|这里|这儿|此处|我(?:看见|看到|发现|注意到)))/u;

function literalClauses(value) {
  const clauses = []; let start = 0;
  const push = end => {
    if (end > start) clauses.push({ start, end, text: value.slice(start, end) });
    start = end + 1;
  };
  for (let index = 0; index < value.length; index++) if (CLAUSE_END.test(value[index])) push(index);
  if (start < value.length) clauses.push({ start, end: value.length, text: value.slice(start) });
  return clauses;
}

export function findComparisonScopeRanges(value = '') {
  const text = String(value); const ranges = []; let openScenario = false;
  let previousEnd = 0;
  for (const clause of literalClauses(text)) {
    if (/[。！？!?；;\n]/u.test(text.slice(previousEnd, clause.start))) openScenario = false;
    previousEnd = clause.end;
    const leading = clause.text.length - clause.text.trimStart().length;
    const body = clause.text.slice(leading);
    if (openScenario && DEPENDENT_SCENARIO_CONTINUATION.test(body) && !EXPLICIT_PRESENT.test(body)) {
      const reset = body.match(INDEPENDENT_RETURN);
      const end = reset ? clause.start + leading + reset.index : clause.end;
      if (end > clause.start + leading) ranges.push({ start: clause.start + leading, end,
        text: text.slice(clause.start + leading, end), kind: 'comparison-dependent-continuation' });
      openScenario = !reset;
      continue;
    }
    openScenario = false;
    const comparison = body.match(COMPARISON);
    if (!comparison) continue;
    const start = clause.start + leading + comparison.index;
    const tail = text.slice(start + comparison[0].length, clause.end);
    const reset = tail.match(INDEPENDENT_RETURN);
    const end = reset ? start + comparison[0].length + reset.index : clause.end;
    if (end > start) ranges.push({ start, end, text: text.slice(start, end), kind: 'comparison' });
    openScenario = !reset && TEMPORAL_SCENARIO.test(tail) && !CLOSED_COMPARISON.test(tail);
  }
  return ranges;
}

export function isWithinComparisonScope(ranges, start, end = start + 1) {
  return Number.isInteger(start) && Number.isInteger(end) && end > start
    && ranges.some(range => start >= range.start && end <= range.end);
}

// A past habitual relative clause modifies a PRESENT noun; it is not a
// current property and not an autobiographical episode. Omit only the
// modifier through 的, never its head noun, preceding action or later clause.
const HISTORICAL_PROPERTY_MODIFIER = /(?:往日里?|往常|以往|以前|从前|过去|平日里?)(?:最)?(?:容易|经常|常常|总是|总会|易于|易|常)[\p{Script=Han}]{1,12}?的(?!(?:确|话|时候))(?=[\p{Script=Han}])/gu;
const NON_ACTUAL_MODIFIER_FRAME = /^(?:(?:但(?:是)?|然而|而|不过)?(?:如果|假如|假设|要是|倘若|一旦|万一|除非)|据说|听说|传闻|(?:我)?(?:想象|设想|猜想|假定|打算|计划|希望))/u;
const MODIFIER_QUOTES = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]);

export function findHistoricalPropertyModifierRanges(value = '') {
  const text = String(value); const quotes = []; let outside = '';
  // Mask quotations without changing UTF16 offsets. Malformed attribution
  // grants no additional omission, just as ambiguous memory frames do not.
  for (let index = 0; index < text.length; index++) {
    const char = text[index]; let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor--) slashes++;
    if (!(slashes % 2) && quotes.length && char === quotes.at(-1)) { quotes.pop(); outside += ' '; continue; }
    if (!(slashes % 2) && MODIFIER_QUOTES.has(char)) { quotes.push(MODIFIER_QUOTES.get(char)); outside += ' '; continue; }
    if (!(slashes % 2) && /[”’」』]/u.test(char) && !quotes.length) return [];
    outside += quotes.length ? ' ' : char;
  }
  if (quotes.length) return [];
  const comparisons = findComparisonScopeRanges(outside), ranges = [];
  for (const match of outside.matchAll(HISTORICAL_PROPERTY_MODIFIER)) {
    const start = match.index, end = start + match[0].length;
    if (EXPLICIT_PRESENT.test(match[0]) || isWithinComparisonScope(comparisons, start, end)) continue;
    const sentenceStart = Math.max(...['。', '！', '？', '!', '?', '；', ';', '\n'].map(mark => outside.lastIndexOf(mark, start - 1))) + 1;
    const frame = outside.slice(sentenceStart, start);
    if (frame.split(/[，,]/u).some(clause => NON_ACTUAL_MODIFIER_FRAME.test(clause.trim()))) continue;
    ranges.push({ start, end, text: text.slice(start, end), kind: 'historical-property-modifier' });
  }
  return ranges;
}

export function splitAssertionClauses(value = '', { omitComparisons = false } = {}) {
  const text = String(value); const clauses = literalClauses(text);
  if (!omitComparisons) return clauses;
  const comparisons = findComparisonScopeRanges(text);
  return clauses.flatMap(clause => {
    const result = []; let start = clause.start;
    for (const range of comparisons) {
      if (range.end <= start || range.start >= clause.end) continue;
      if (range.start > start) result.push({ start, end: range.start, text: text.slice(start, range.start) });
      start = Math.max(start, range.end);
    }
    if (start < clause.end) result.push({ start, end: clause.end, text: text.slice(start, clause.end) });
    return result;
  });
}

// A denied ability/help predicate has an action complement, not an event.
// Include the embedded protagonist token because some action patterns begin
// at 我. Explicit subsequent discourse boundaries end this scope; neither
// the earlier denial nor a later denial may hide a distinct completed act.
const DENIED_CAPABILITY = /(?:帮(?:助)?不了|帮不上|(?:无法|无力|没法|没有办法|没办法|没有能力|没能力|不能|不能够)(?:(?:再|也|还|真正|实际|有效|完全)(?:地)?)?(?:帮助?|使|让|助))(我|自己)/gu;
const COMPLEMENT_RETURN = /但(?:是)?|然而|不过|可是|却|接着|随后|然后|于是/u;

export function findDeniedCapabilityComplementRanges(value = '') {
  const text = String(value); const ranges = [];
  for (const clause of literalClauses(text)) {
    for (const marker of clause.text.matchAll(DENIED_CAPABILITY)) {
      const start = clause.start + marker.index + marker[0].length - marker[1].length;
      const after = clause.text.slice(marker.index + marker[0].length);
      const reset = after.match(COMPLEMENT_RETURN);
      const end = reset ? clause.start + marker.index + marker[0].length + reset.index : clause.end;
      if (end > start) ranges.push({ start, end, text: text.slice(start, end), kind: 'denied-capability-complement' });
    }
  }
  return ranges;
}

export function isWithinDeniedCapabilityComplement(value, start, end = start + 1) {
  return Number.isInteger(start) && Number.isInteger(end) && end > start
    && findDeniedCapabilityComplementRanges(value).some(range => start >= range.start && end <= range.end);
}
