// Conservative local diagnostics, not a semantic judge or a literary score.
// Repeated fear is legitimate when new evidence changes the situation.
import { isAuthoredMemoryParagraph, isKnowledgeRecallSentence, projectNarrativeMemorySpans } from './memory-marker.js';
import { findComparisonScopeRanges, isWithinComparisonScope } from './assertion-scope.js';
import { reviewSentenceSpans } from './review-findings.js';
import { matchSourceProposition } from './source-propositions.js';
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const terms = (text) => new Set([...segmenter.segment(String(text))]
  .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1
    && !/^(?:这里|此处|一个|没有|什么|可以|已经|自己|这些|那些|所有|依旧|之前|之后|仍然|还是|只是|知道|觉得|明白|判断|规则|东西|物品|现在|时候|日常|曾经)$/u.test(segment))
  .map(({ segment }) => segment));
const CAUTION = /(?:猜测|猜想|推测|疑问|未知|谜团|隐患|谨慎|冒进|实证|确凿证据|拿不准|弄明白|琢磨清|运作逻辑|运转规律|稳妥|无法做出决定|没有.{0,5}答案)/gu;
const MEMORY = { test: (value) => isAuthoredMemoryParagraph(value) };
const STAGNANT_CONCLUSION = /(?:没有|没|未见|不见|看不出|无从|无法|仍未|还未|不出来)[^。！？]{0,24}(?:线索|变化|差别|答案|判断|分辨|确认|结论|动手)|(?:不急|不再)[^。！？]{0,20}(?:判断|答案|猜|结论)|(?:仍|还|依旧)[^。！？]{0,20}(?:没有变化|没有差别|没有线索|无从分辨)/u;
const STABILITY_CONCLUSION = /(?:可靠|稳当|稳稳|稳得|稳固|紧实|扎实|踏实|安稳|平稳|安心|放心|牢固|够稳|够清楚|心(?:里|头)?安定|安下心|不见[^。，；]{0,10}(?:晃动|松动|虚浮)|不会[^。，；]{0,14}(?:脱位|松脱|生变|断裂))/u;
// Match a claim's two indispensable parts, not individual scenic nouns. A
// corridor can recur as a setting; "uneven light leaves areas dark" should
// not be explained afresh in three different paragraphs.
const SOURCE_CLAIMS = [
  { name: '明暗', parts: [/光线|光源|光照|照明|明暗|亮光/u, /黑暗|暗处|暗区|阴影|昏暗|暗角/u] },
  { name: '消音', parts: [/声音|声响|噪音|水声|回声|声浪|人声/u, /安静|无声|消音|沉闷|褪去|变小|变低|压低/u] },
  { name: '通道连接', parts: [/房间|走廊|走道|通道|廊道/u, /相连|连接|交叠|分叉|穿插|延伸|铺开/u] },
];
const RISK_FORECAST = /(?:一旦|倘若|如果|贸然|必须承担|更难|只会|容易|甚至|会迅速|很快便会|无从)[^。！？]{0,90}(?:风险|危险|迷失|迷路|溺亡|溺死|耗尽|受伤|死亡|阻碍|后果|辨认|判断|去路|方向)/u;

// An explicit collective conclusion after the same trait was assigned to
// its members is redundant; returning to a motif in a new event is not.
const APPEARANCE = '半透明|不透明|透明|[深浅淡暗]?(?:红|橙|黄|绿|蓝|紫|白|黑|灰|褐|粉)(?:灰|绿|蓝|白|黄|黑|紫)?色|长方形|正方形|圆柱形|椭圆形|圆形|矩形|弧形';
const APPEARANCE_WORDS = new RegExp(APPEARANCE, 'gu');
const COLLECTIVE_APPEARANCE = /^(?<group>(?:这些|那些|它们|眼前这些|眼前那些)[^。！？；]{0,85}?)(?:全都(?:是|呈现?|为)|都(?:是|呈现?|为)|无一例外(?:都是|地呈现)|一律(?:是|呈现?))(?<description>[^，,。！？；]{1,38})[。！？]?$/u;
const SHARED_APPEARANCE = new RegExp('^(?:(?:和|与|同)[^，,。！？]{1,12}(?:一致|相同|一样|同色)的?)?(?:'
  + APPEARANCE + '){1,2}(?:的?(?:状态|外观|色泽|质地|形态|样子)|态)?$', 'u');
const NEARBY_BODY_ECHO = /(?:^|[，,])(?:[一那这][只头条个])?(?<modifier>庞大|巨大|硕大|细长|修长|瘦长|娇小|扁平)的[^，,。！？]{1,18}[，,]\s*\k<modifier>的(?:身躯|身体|躯体|轮廓)/u;
const NON_LITERAL_APPEARANCE = /如果|倘若|也许|可能|未见|并非|不是|没有|不再|[“”「」『』"]/u;

function findAppearanceRestatements(narrative, facts) {
  const body = String(narrative);
  const source = facts.map(fact => ({ words: terms(fact), traits: String(fact).match(APPEARANCE_WORDS) ?? [] }))
    .filter(row => row.traits.length);
  const projection = projectNarrativeMemorySpans(body);
  const current = reviewSentenceSpans(body).filter(span => projection.current.some(part => span.start >= part.start && span.end <= part.end)
    && !isKnowledgeRecallSentence(span.original) && !NON_LITERAL_APPEARANCE.test(span.original));
  const details = new Map();
  const note = (span, identity, fragment) => details.set(span.id,
    { evidence: span.original, start: span.start, end: span.end, originalSha256: span.originalSha256, identity, fragment });
  for (const [index, span] of current.entries()) {
    const bodyEcho = span.original.match(NEARBY_BODY_ECHO);
    if (bodyEcho && !isWithinComparisonScope(findComparisonScopeRanges(span.original), bodyEcho.index,
      bodyEcho.index + bodyEcho[0].length)) {
      note(span, '同一个体在相邻分句重复同一外观。留一次修饰，保留各自真正有用的动作。', bodyEcho.groups.modifier);
    }
    const collective = span.original.match(COLLECTIVE_APPEARANCE);
    if (!collective || !SHARED_APPEARANCE.test(collective.groups.description)) continue;
    const group = terms(collective.groups.group);
    const assertions = current.slice(Math.max(0, index - 5), index).map(site => {
      const comparisons = findComparisonScopeRanges(site.original);
      const traits = [...site.original.matchAll(APPEARANCE_WORDS)]
        .filter(match => !isWithinComparisonScope(comparisons, match.index, match.index + match[0].length))
        .map(match => match[0]);
      return { site, traits, words: terms(site.original) };
    });
    for (const { 0: trait } of [...collective.groups.description.matchAll(APPEARANCE_WORDS)].reverse()) {
      const bindings = source.filter(row => row.traits.includes(trait)
        && (collective.groups.group === '它们' || [...group].filter(word => row.words.has(word)).length >= 2));
      const preceding = bindings.map(row => assertions.filter(assertion => assertion.traits.includes(trait)
        && [...assertion.words].some(word => !row.traits.includes(word) && row.words.has(word))))
        .find(items => items.length >= 3);
      if (!preceding) continue;
      // Keep the first description and any new observation. If the last
      // list item also repeats the trait, keep its distinct subjects/actions.
      const last = preceding.at(-1);
      if (last.traits.filter(value => value === trait).length > 1) note(last.site,
        '前文已经交代共同外观；留不同个体和它们的动作，不逐个再说明同一外观。', trait);
      note(span, '本句总括前文已给各个体的同一外观；改写材料中不同的现场关系或人物反应，不用同义词重讲。', trait);
      break;
    }
  }
  return details.size ? [{ code: 'appearance_restatement_loop', severity: 'high',
    message: '正文反复确认同一外观；保留首次有效描述和不同动作，后文写不同的现场关系，不换词复述。',
    details: [...details.values()].slice(0, 3) }] : [];
}

function repeatedSourceClaims(paragraphs, facts) {
  const repeated = [];
  for (const claim of SOURCE_CLAIMS) {
    // Source activation prevents a generic word family from becoming a rule
    // for a level that never actually supplied that fact.
    if (!facts.some((fact) => claim.parts.every((part) => part.test(fact)))) continue;
    const indices = paragraphs.map((paragraph, index) => claim.parts.every((part) => part.test(paragraph)) ? index : -1)
      .filter((index) => index >= 0);
    if (indices.length < 2) continue;
    const impersonalExplanations = indices.filter((index) => !/我/u.test(paragraphs[index])
      && /(?:使|让|导致|因此|更难|难以|徒增|显得|一旦|必须|风险|危险)/u.test(paragraphs[index]));
    // Two report-style explanations are redundant. Otherwise allow a visual
    // motif to return several times as events change the scene; four complete
    // restatements are enough to reject even without report vocabulary.
    if (indices.length < 4 && impersonalExplanations.length < 2) continue;
    repeated.push({ claim: claim.name, paragraphIndices: indices, paragraphs: indices.map((index) => paragraphs[index]) });
  }
  return repeated;
}

export function findDevelopmentIssues(narrative, facts = [], { appearanceFacts = facts } = {}) {
  const paragraphs = String(narrative).split(/\n\s*\n+/u).map((text) => text.trim()).filter(Boolean);
  const errors = findAppearanceRestatements(narrative, appearanceFacts);
  if (paragraphs.length < 5) return errors;
  const sourceTerms = terms(facts.join('；'));
  const seenEvidence = new Set();
  const emptyCaution = [];
  const memories = [];
  const repeatedMemories = [];
  const stagnantConclusions = [];
  const stabilityConclusions = [];
  const repeatedCautionConclusions = [];
  const riskExposition = [];
  const paragraphEvidence = [];
  for (const text of paragraphs) {
    const vocabulary = terms(text);
    const evidence = [...vocabulary].filter((term) => sourceTerms.has(term));
    paragraphEvidence.push({ text, terms: new Set(evidence) });
    const novelty = evidence.filter((term) => !seenEvidence.has(term));
    evidence.forEach((term) => seenEvidence.add(term));
    if ((text.match(CAUTION)?.length || 0) >= 2 && !novelty.length) emptyCaution.push(text);
    if (MEMORY.test(text)) {
      // The supplied cue is a sensory contrast, not permission to invent a
      // household rule or a past conclusion (for example, that condensation
      // proved a drink was safe or at the right temperature).
      if (/(?:意味着|说明|代表)[^。！？]{0,30}(?:能|可以|适合|安全|温度)|(?:温度|水汽)[^。！？]{0,24}(?:能入口|适合入口|可以喝)/u.test(text)) repeatedMemories.push(text);
      const repeats = memories.some((old) => {
        const common = [...vocabulary].filter((term) => old.has(term)).length;
        return common >= 3 && common / Math.max(1, Math.min(old.size, vocabulary.size)) >= 0.22;
      });
      if (repeats) repeatedMemories.push(text);
      memories.push(vocabulary);
    }
    if (STAGNANT_CONCLUSION.test(text)) stagnantConclusions.push(text);
    if (STABILITY_CONCLUSION.test(text)) stabilityConclusions.push(text);
    if (/(?:未知|危险|风险|不敢|贸然|不可轻试|谨慎)/u.test(text)) repeatedCautionConclusions.push(text);
    const forecastSentences = (text.match(/[^。！？]+[。！？]?/gu) ?? [])
      .filter((sentence) => RISK_FORECAST.test(sentence));
    if (!/我/u.test(text) && forecastSentences.length >= 3) riskExposition.push({ text, forecastSentences });
  }
  if (emptyCaution.length >= 3) errors.push({ code: 'cognitive_reassurance_loop', severity: 'high',
    message: '多个段落反复停在猜测、谨慎和等待答案，未增加材料中的新证据；合并同一心理结论，用未展开的具体关系推进，不制造异常。', details: emptyCaution });
  if (repeatedMemories.length) errors.push({ code: 'memory_repetition', severity: 'high',
    message: '同一组往事和感慨被再次铺陈；保留最有用的一处，后文回到当前事实带来的不同认识。', details: repeatedMemories });
  if (stagnantConclusions.length >= 3) errors.push({ code: 'semantic_stagnation_loop', severity: 'high',
    message: '多段重复说没有变化、没有线索或无法判断；只保留一次未知，其余段落必须承载不同的具体事实或人物反应。', details: stagnantConclusions });
  if (stabilityConclusions.length >= 3) errors.push({ code: 'semantic_conclusion_repetition', severity: 'high',
    message: '三个以上段落反复得出“稳定/牢固/安心”的同一结论；只保留一处判断，其余段落改写不同的可见事实，若材料不足则缩写。', details: stabilityConclusions });
  if (repeatedCautionConclusions.length >= 4) errors.push({ code: 'cognitive_reassurance_loop', severity: 'high',
    message: '四个以上段落反复得出“未知、危险、不可贸然”的同一谨慎结论；只保留一处风险判断，其余段落必须写不同的现场事实或真实后果。',
    details: repeatedCautionConclusions.slice(1) });
  if (riskExposition.length) errors.push({ code: 'risk_exposition_stack', severity: 'high',
    message: '整段连续预告泛化风险，却没有本轮发生的具体变化；保留与眼前事实直接相关的一句，其余写现场。',
    details: riskExposition.map(({ text, forecastSentences }) => ({ paragraph: text, sentences: forecastSentences })) });
  const duplicatedEvidence = [];
  for (let left = 0; left < paragraphEvidence.length; left += 1) {
    for (let right = left + 1; right < paragraphEvidence.length; right += 1) {
      const a = paragraphEvidence[left].terms;
      const b = paragraphEvidence[right].terms;
      if (a.size < 5 || b.size < 5) continue;
      const common = [...a].filter((term) => b.has(term));
      if (common.length < 5 || common.length / Math.min(a.size, b.size) < 0.6) continue;
      duplicatedEvidence.push({ paragraphIndices: [left, right], commonTerms: common.slice(0, 10),
        paragraphs: [paragraphEvidence[left].text, paragraphEvidence[right].text] });
    }
  }
  // A weak model can evade exact-word overlap by rotating synonyms while
  // keeping nearly every paragraph on the same visual channel. Five of seven
  // paragraphs about water or white tile is still repetition, even when the
  // wording differs. These broad families are level-neutral and only trigger
  // at chapter-wide saturation.
  const evidenceFamilies = [
    { terms: ['水池', '池水', '水面', '水波', '水声', '温水', '水层', '池沿', '岸沿'], pattern: /水池|池水|水面|水波|水声|温水|水层|池沿|岸沿/u },
    { terms: ['白色', '白瓷', '瓷砖', '瓷面', '纯白', '白光', '这片白', '均匀的白'], pattern: /白色|白瓷|瓷砖|瓷面|纯白|白光|这片白|均匀的白/u },
    { terms: ['声音', '声响', '水声', '脚步声', '回声', '噪音', '低鸣', '响动'], pattern: /声音|声响|水声|脚步声|回声|噪音|低鸣|响动/u },
    { terms: ['光线', '照明', '亮光', '反光', '光影', '阴影', '明暗', '暗处', '黑暗', '亮处', '微光'], pattern: /光线|照明|亮光|反光|光影|阴影|明暗|暗处|黑暗|亮处|微光/u },
  ];
  for (const family of evidenceFamilies) {
    const indices = paragraphs.map((paragraph, index) => family.pattern.test(paragraph) && !MEMORY.test(paragraph) ? index : -1)
      .filter((index) => index >= 0);
    paragraphs.forEach((paragraph, index) => {
      if (MEMORY.test(paragraph)) return;
      const sentenceHits = (paragraph.match(/[^。！？]+[。！？]?/gu) ?? [])
        .filter((sentence) => family.pattern.test(sentence));
      // Three sentences may develop the assigned fact. Four or more means an
      // expansion has started restating its conclusion.
      if (sentenceHits.length >= 4) duplicatedEvidence.push({ paragraphIndices: [index, index], commonTerms: family.terms,
        paragraphs: [paragraph] });
    });
    if (indices.length < 5) continue;
    duplicatedEvidence.push({ paragraphIndices: indices, commonTerms: family.terms,
      paragraphs: indices.map((index) => paragraphs[index]) });
  }
  if (duplicatedEvidence.length) errors.push({ code: 'semantic_evidence_repetition', severity: 'high',
    message: '两个段落重复展开同一组现场事实；合并保留一次，另一段必须使用尚未展开的材料，材料不足则缩写。', details: duplicatedEvidence.slice(0, 4) });
  const repeatedFacts = [];
  const crossParagraphFacts = [];
  const factEntries = facts.map((fact) => ({ fact, factTerms: terms(fact) }));
  for (const { fact, factTerms } of factEntries) {
    if (factTerms.size < 3) {
      // ICU can segment a complete "右侧墙体有大曲面" into only two
      // content words. Do not drop that proposition, but require its whole
      // current assertion instead of lowering the word-overlap threshold.
      const matching = paragraphs.map((text, index) => {
        const found = matchSourceProposition(fact, text, { factualBinding: true });
        return found ? { text: found.text, index } : null;
      }).filter(Boolean);
      if (matching.length >= 2) crossParagraphFacts.push({ fact: String(fact).slice(0, 120),
        paragraphIndices: matching.map(({ index }) => index),
        paragraphs: matching.map(({ text }) => text), detector: 'complete-source-proposition' });
      continue;
    }
    const threshold = Math.max(2, Math.ceil(factTerms.size * 0.45));
    // Detect two sentences in one paragraph that both restate the same source
    // fact. Requiring source-term coverage avoids treating ordinary pronoun or
    // rhythm echoes as factual duplication.
    paragraphEvidence.forEach(({ text }, paragraphIndex) => {
      const sentenceMatches = (text.match(/[^。！？]+[。！？]?/gu) ?? [])
        .map((sentence) => ({ sentence, common: [...terms(sentence)].filter((term) => factTerms.has(term)) }))
        .filter(({ common }) => common.length >= threshold);
      if (sentenceMatches.length >= 2) repeatedFacts.push({ fact: String(fact).slice(0, 120),
        paragraphIndices: [paragraphIndex, paragraphIndex], commonTerms: sentenceMatches.slice(0, 2).map(({ common }) => common.slice(0, 8)),
        paragraphs: sentenceMatches.slice(0, 2).map(({ sentence }) => sentence) });
    });
    const matching = paragraphEvidence.map(({ text, terms: used }, index) => ({ text, index,
      common: [...factTerms].filter((term) => used.has(term)),
    })).filter(({ common }) => common.length >= threshold);
    const redundant = matching.filter((entry, position) => position === 0 || !factEntries.some((other) => {
      if (other.fact === fact || other.factTerms.size < 3) return false;
      const otherThreshold = Math.max(2, Math.ceil(other.factTerms.size * 0.45));
      const used = paragraphEvidence[entry.index].terms;
      return [...other.factTerms].filter((term) => used.has(term)).length >= otherThreshold;
    }));
    if (redundant.length >= 2) crossParagraphFacts.push({ fact: String(fact).slice(0, 120),
      paragraphIndices: redundant.map(({ index }) => index), commonTerms: redundant.map(({ common }) => common.slice(0, 8)),
      paragraphs: redundant.map(({ text }) => text) });
  }
  // Same policy as the source-proposition gate: one motif may return twice
  // with a different human meaning. Keep within-paragraph repetition strict,
  // and reject three restatements or two independently repeated source facts.
  if (crossParagraphFacts.some(({ paragraphIndices }) => paragraphIndices.length >= 3)
    || crossParagraphFacts.length >= 2) repeatedFacts.push(...crossParagraphFacts);
  if (repeatedFacts.length) errors.push({ code: 'semantic_fact_restatement', severity: 'high',
    message: '同一条来源事实被分到多个段落换词重说；每条事实只展开一次，结尾不再摘要前文。', details: repeatedFacts.slice(0, 4) });
  const repeatedClaims = repeatedSourceClaims(paragraphs, facts);
  if (repeatedClaims.length && !errors.some(({ code }) => code === 'semantic_fact_restatement')) {
    errors.push({ code: 'semantic_fact_restatement', severity: 'high',
      message: '同一来源事实的完整含义在多段里反复解释，换用近义词也不能当作新发现。', details: repeatedClaims });
  }
  return errors;
}
