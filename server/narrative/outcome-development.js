import { currentNarrativeText } from './memory-marker.js';

const GOALS = [
  { id: 'food', label: '食物', pattern: /食物|食品|食粮|口粮|吃的|吃食|吃点|吃饭|可食用|可吃|充饥/u },
  { id: 'water', label: '饮水', pattern: /饮水|饮用水|可喝|能喝|杏仁水|瓶装水|矿泉水/u },
  { id: 'supplies', label: '补给', pattern: /补给|物资|资源|物件/u },
];
const NEGATIVE_RESULT = /(?:未|没能|没有|未能|没)[^，,。！？；]{0,8}(?:找到|寻到|搜到|翻到|取得|拿到|弄到|获得)|找不到|寻不到|搜不到|翻不到|一无所获|毫无收获|没有收获|什么(?:也|都)没找到|仍(?:然)?空手|两手空空/u;
const GENERAL_EMPTY = /一无所获|毫无收获|没有收获|什么(?:也|都)没找到|仍(?:然)?空手|两手空空/u;
const NOT_CURRENT = /(?:若是|如果|假如|倘若|要是|也许|可能|希望|盼望|担心|害怕|会不会)[^。！？；，,]{0,40}$/u;

/** Check a proposition bound to one actual server settlement, not noun
 * frequency. A first result plus one meaningful callback is allowed. A
 * third complete restatement is not a new event or a literary development.
 * Multi-node journeys are separate actions and cannot borrow this scope. */
export function findSettledOutcomeRestatements(narrative = '', card = {}) {
  if (card.actionResolution?.authorized !== true || card.actionResolution?.actionKind !== 'search'
    || card.imageItinerary || !NEGATIVE_RESULT.test(String(card.result || ''))) return [];
  const target = String(card.actionResolution.target || card.action || '');
  const specific = GOALS.filter(({ id, pattern }) => id !== 'supplies' && pattern.test(target));
  if (specific.length > 1) return []; // A compound goal needs independent settlements.
  const goal = specific[0] || GOALS.find(({ pattern }) => pattern.test(target));
  if (!goal) return [];
  // The result may contain different findings. A failure to obtain water
  // cannot turn an explicitly successful food search into a food failure.
  const scopedFailure = String(card.result).split(/[，,。！？；\n]/u)
    .some((clause) => NEGATIVE_RESULT.test(clause)
      && (goal.pattern.test(clause) || GENERAL_EMPTY.test(clause)));
  if (!scopedFailure) return [];
  const paragraphs = String(narrative).split(/\n\s*\n+/u).map((value) => value.trim()).filter(Boolean);
  const hits = [];
  for (const [index, paragraph] of paragraphs.entries()) {
    const current = currentNarrativeText(paragraph).replace(/[“「『][^”」』]*[”」』]/gu, '');
    const results = [];
    for (const sentence of current.match(/[^。！？；\n]+[。！？；]?/gu) ?? []) {
      for (const clause of sentence.split(/[，,]/u)) {
        const match = clause.match(NEGATIVE_RESULT);
        if (!match) continue;
        const prefix = clause.slice(0, match.index);
        if (NOT_CURRENT.test(prefix)
          || /(?:不算|不是|并非|并不是|并不|不会|谈不上|不能说|未必|不等于)[^，,]{0,6}$/u.test(prefix)
          || /(?:他|她|他们|她们|那个人|居民|同伴)[^，,]{0,12}$/u.test(prefix)) continue;
        // A named failed search for another target is not the same outcome.
        const otherGoal = GOALS.find(({ id, pattern }) => id !== goal.id && id !== 'supplies' && pattern.test(clause));
        if (otherGoal && !goal.pattern.test(clause)) continue;
        if (!goal.pattern.test(clause) && !GENERAL_EMPTY.test(match[0])) continue;
        results.push(sentence.trim());
      }
    }
    if (results.length) hits.push({ index, paragraph, results: [...new Set(results)] });
  }
  if (hits.length < 3) return [];
  return [{ code: 'settled_outcome_repetition', severity: 'high',
    message: `同一次${goal.label}搜索失败在${hits.length}个段落换词重说；保留第一次结果，后续段落展开不同事实或处境，不将饥饿等同于又一次搜索。`,
    details: [{ family: `未取得${goal.label}`, settledResult: String(card.result), goalFamily: goal.id,
      paragraphIndices: hits.map(({ index }) => index), paragraphs: hits.map(({ paragraph }) => paragraph),
      resultSentences: hits.map(({ results }) => results) }],
  }];
}
