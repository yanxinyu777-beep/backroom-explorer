// A narrow consistency check for EXPLICIT diagnostic targets in the reason.
// It is not semantic alignment, fact checking or permission to rebind a T id.
export const FINDING_TARGETS_VERSION = 'explicit-finding-targets-v2-display-brackets';
const RELATIONS = new Set(['repeat', 'link']);
const idPattern = 'T[1-9]\\d*(?![A-Za-z0-9_])';
const idListPattern = `${idPattern}(?:\\s*(?:与|和|及|、|以及)\\s*${idPattern})*`;
const referencePattern = new RegExp(`(?<![A-Za-z0-9_])${idPattern}`, 'gu');
const neutral = /^(?:(?:显然|明显|确实|已经|仍然|仍|又|再次|却|才|也|均|都|相互|互相|彼此)\s*){0,4}/u;
const nominal = /^(?:\s*(?:句子|句|中|里|之间|间|的|表述|断言|说法|叙述|描写|描述|内容|原句|动作|状态|用词|搭配|因果关系|因果|衔接|关系|指代|这两句|两句)){0,8}\s*/u;
const problem = /^(?:(?:存在|有)(?:(?:明显|显著|严重|一处|一个|多处)(?:的)?)?(?:语病|(?:搭配|逻辑|时态|语法|指代|衔接|事实|动作|状态)?(?:错误|问题|矛盾|冲突))|超出|缺少|缺乏|无(?:来源|依据|根据)|没有(?:任何)?(?:来源|依据|根据|交代|推进)|不(?:符合|符|一致|成立|通顺)|有误|错误|越权|凭空|擅自|虚构|混淆|误(?:用|把|将|称|写|认)|重复|反复|复述|照抄|矛盾|冲突|断裂|脱节|未交代|残缺|遗漏|省略|(?:无法|不能|未能)(?:承接|照应|解释|衔接))/u;
const subject = new RegExp(`^(?:[（(]\\s*)?(?:(?:前句|后句|句子)\\s*)?(${idListPattern})`, 'u');
const assignment = new RegExp(`^(?:[（(]\\s*)?(?:问题|错误|语病|越权动作|无依据断言|问题句|错误句)(?:发生|出现)?(?:在|位于|是|为|指向|定位于|定位为)\\s*[:：]?\\s*(${idListPattern})`, 'u');
// A problem used as a quoted/reported proposition is not itself a diagnosis:
// “T6存在语病的说法并不成立” discusses and denies that proposition.
const nominalizedDiagnosis = /^(?:的)?(?:说法|判断|认定|诊断|指控|结论|假设|可能性|条件)/u;
// Display decoration is not a different address. Do not trim, coerce objects,
// guess zero-padded identifiers or accept arbitrary surrounding text.
export const normalizeFindingTargetId = value => Number.isSafeInteger(value) && value > 0 ? `T${value}`
  : typeof value === 'string' && /^\[T[1-9]\d*\]$/u.test(value) ? value.slice(1, -1) : value;

function maskQuotedData(reason) {
  return reason.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, quoted => {
    // Quoting just the address is still an address; quoting a whole alleged
    // assertion is data, not a new diagnosis by the reviewer.
    const inside = quoted.slice(1, -1);
    return /^\s*(?:T[1-9]\d*|\[T[1-9]\d*\])\s*$/u.test(inside) ? ` ${inside} ` : ' '.repeat(quoted.length);
  }).replace(/\[T[1-9]\d*\]/gu, id => ` ${id.slice(1, -1)} `);
}

export function inspectExplicitFindingTargets({ kind, sentence, related, reason } = {}) {
  const declaredTargets = [normalizeFindingTargetId(sentence), ...(RELATIONS.has(kind) ? [normalizeFindingTargetId(related)] : [])]
    .filter(value => typeof value === 'string' && /^T[1-9]\d*$/u.test(value));
  const text = typeof reason === 'string' ? reason : '';
  const masked = maskQuotedData(text); const targets = new Map();
  const add = (id, start, role) => {
    const key = `${start}:${id}`;
    if (!targets.has(key)) targets.set(key, { id, start, end: start + id.length, role,
      original: text.slice(start, start + id.length) });
  };
  for (const part of masked.matchAll(/[^，,。；;！？!?\n]+/gu)) {
    const clean = part[0].trim(); const offset = part.index + part[0].indexOf(clean);
    // A standalone question does not assert a target, even if its quoted
    // predicate would be a defect in a declarative clause.
    if (/[？?]/u.test(masked[part.index + part[0].length] || '')) continue;
    const assigned = assignment.exec(clean);
    if (assigned) {
      const listStart = assigned[0].length - assigned[1].length;
      for (const reference of assigned[1].matchAll(referencePattern)) {
        add(reference[0], offset + listStart + reference.index, 'explicit-target-assignment');
      }
    }
    const head = subject.exec(clean);
    if (!head) continue;
    let rest = clean.slice(head[0].length);
    rest = rest.replace(nominal, '').replace(neutral, '');
    const diagnosed = problem.exec(rest);
    if (!diagnosed) continue;
    if (nominalizedDiagnosis.test(rest.slice(diagnosed[0].length))) continue;
    for (const reference of head[0].matchAll(referencePattern)) add(reference[0], offset + reference.index, 'diagnosed-subject');
    // A directed relation has two diagnostic ends, e.g. T8重复T6 or
    // T8无法承接T6. Other references later in the explanation stay context.
    if (RELATIONS.has(kind) && /^(?:重复|反复|复述|照抄|(?:无法|不能|未能)(?:承接|照应|解释|衔接))/u.test(diagnosed[0])) {
      const remainder = rest.slice(diagnosed[0].length);
      const object = new RegExp(`^\\s*(?:了\\s*)?(${idPattern})`, 'u').exec(remainder);
      if (object) {
        const restStart = clean.length - rest.length;
        const position = restStart + diagnosed[0].length + object[0].lastIndexOf(object[1]);
        add(object[1], offset + position, 'diagnosed-relation-object');
      }
    }
  }
  const explicitTargets = [...targets.values()].sort((a, b) => a.start - b.start);
  const contextReferences = [...masked.matchAll(referencePattern)].filter(reference => !targets.has(`${reference.index}:${reference[0]}`))
    .map(reference => ({ id: reference[0], start: reference.index, end: reference.index + reference[0].length,
      original: text.slice(reference.index, reference.index + reference[0].length), role: 'context-or-unclassified' }));
  const conflicts = explicitTargets.filter(reference => !declaredTargets.includes(reference.id));
  return { version: FINDING_TARGETS_VERSION, declaredTargets: [...new Set(declaredTargets)], explicitTargets,
    contextReferences, conflicts, compatible: conflicts.length === 0, grantsRebinding: false };
}
