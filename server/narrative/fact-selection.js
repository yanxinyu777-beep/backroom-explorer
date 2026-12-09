import { areRuntimeFactsSemanticallyDuplicate } from '../runtime-fact-contract.js';

// The retained evidence card may be richer than the prose prompt. Complete
// source paragraphs stay intact here so conditions are never cut away; the
// later development selector atomizes them and sends only six concise facts
// to the writer. A 1,000-character archive budget routinely crowded out the
// decisive sound/hazard paragraph after two long visual descriptions.
export const NARRATIVE_FACT_LIMITS = Object.freeze({ count: 12, chars: 4800 });
const terms = (value) => [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(String(value))]
  .filter((part) => part.isWordLike && part.segment.length >= 2 && !/^(?:观察|查看|检查|周围|环境|设备|进行|一个|这里|什么|是否|所有|每样|东西|物件|样样|如此|此处|一切|都有|拥有|存在|本身|显现|带有)$/u.test(part.segment))
  .map((part) => part.segment);
const category = (value) => /是(?:一[个种类只名])?[^。！？]{0,12}实体/u.test(value) ? 'entity'
  : /必须|要求|免费|结算|不得|无法|不能|一旦|只有|只要|当.+时|若|否则|之后|之前|能力/u.test(value) ? 'rule'
  : /声音|水声|人声|回声|噪音|消音/u.test(value) ? 'sound'
    : /光线|明亮|黑暗|昏暗/u.test(value) ? 'light'
      : /温度|冷|热/u.test(value) ? 'temperature'
        : /气味|颜色|潮湿/u.test(value) ? 'sensory' : 'space';

// Select complete, diverse evidence, not a page prefix. More archive data
// does not mean sending the entire article to a limited model.
export function chooseNarrativeFacts(candidates, action = '', limits = NARRATIVE_FACT_LIMITS,
  { isPreviouslyProvided = null } = {}) {
  const unique = [];
  for (const candidate of candidates) {
    const line = String(candidate || '').replace(/^\d+[.、]\s*/u, '').trim();
    if (!line || /^(?:资源|資源|生存难度|生存難度)[：:]\s*\d/u.test(line) || /最为重要的是|有一套.{0,20}(?:遵守|规则)|被要求遵守的规则/u.test(line)) continue;
    const duplicate = unique.findIndex((prior) => areRuntimeFactsSemanticallyDuplicate(prior, line));
    if (duplicate < 0) unique.push(line);
    else if (line.length > unique[duplicate].length) unique[duplicate] = line;
  }
  const targetTerms = terms(action);
  const pending = unique.map((line, index) => ({ line, index, kind: category(line), vocabulary: new Set(terms(line)),
    previouslyProvided: typeof isPreviouslyProvided === 'function' && isPreviouslyProvided(line) }));
  const selected = [];
  const covered = new Set();
  const kinds = new Set();
  let chars = 0;
  while (pending.length && selected.length < limits.count) {
    const ranked = pending.map((entry) => {
      const matched = targetTerms.filter((term) => entry.line.includes(term)).length;
      const novel = [...entry.vocabulary].filter((term) => !covered.has(term)).length;
      const overlap = 1 - novel / Math.max(1, entry.vocabulary.size);
      const conditional = /[不未无非仅只若当须必禁否则]|之前|之后|\d/u.test(entry.line);
      const tooRedundant = !conditional && selected.length > 0 && overlap > 0.8;
      const score = matched * 4 + (kinds.has(entry.kind) ? 0 : 3) + Math.min(3, novel / 3)
        - (entry.previouslyProvided ? 4 : 0)
        + (/免费|离开.{0,24}(?:必须|结算)|请勿|严禁/u.test(entry.line) ? 5 : 0)
        + (/门厅|入口处|内含|放着|摆放|包含|设有|位于/u.test(entry.line) ? 2 : 0);
      return { ...entry, score, tooRedundant };
    }).filter((entry) => !entry.tooRedundant && chars + entry.line.length <= limits.chars)
      .sort((a, b) => b.score - a.score || a.index - b.index);
    if (!ranked.length) break;
    const picked = ranked[0];
    selected.push(picked.line);
    chars += picked.line.length;
    kinds.add(picked.kind);
    picked.vocabulary.forEach((term) => covered.add(term));
    pending.splice(pending.findIndex((entry) => entry.index === picked.index), 1);
  }
  return { facts: selected, audit: { candidates: candidates.length, deduplicated: unique.length, selected: selected.length, chars, categories: [...kinds], limit: limits } };
}
