import { createHash } from 'node:crypto';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { isCurrentLoreEntry, projectLoreEntries } from './lore-source.js';
import { explainRuntimeFactRejection, splitRuntimeFactSentences } from './runtime-fact-contract.js';
import { LEVEL_REFERENCE_PATTERN_SOURCE, levelIdentifierKey } from './level-identity.js';
import { hasLeadingKnowledgeCondition } from './narrative/knowledge-frame.js';
import { LEVEL_INTRO_VERSION } from '../src/content-contract.js';
import { INTRO_GROUPS, INTRO_ITEM_LIMIT, INTRO_DOCUMENT_LIMIT, INTRO_DOCUMENT_GENRES, sourceIntroUrl, sourceIntroReliabilityEntry } from '../src/source-intro-contract.js';
import { introTopicalUnits, selectIntroHighlights, introEntryNature, introListLead, introNeedsAntecedent, projectIntroDocumentNature } from './intro-excerpts.js';
import { phaseRequirements } from './source-turn-scope.js';

export { INTRO_GROUPS } from '../src/source-intro-contract.js';
const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const headingContext = (headings = []) => headings.map((name) => clean(name).replace(/[：:]+$/u, ''))
  .filter((name) => name && !/^(?:描述|概述|概览|信息)$/u.test(name)).join(' / ');
function namedParagraphPlace(paragraph) {
  const name = paragraph.match(/^([^，。！？；]{2,28})(?:位于|坐落在|坐落于|座落于|建在|位处)/u)?.[1] || '';
  return name && !/^(?:Level|(?:本|该|此)层级)/iu.test(name)
    && /城|镇|街|区|塔|殿|楼|亭|桥|房|院|岛|海|地|公园|学校/u.test(name) ? name : '';
}

const excludedIntroSection = (entry) => entry.section?.some((name) => /入口|出口|基地|组织|前哨|历史|日志|访谈|附录|作者|修订|报告|记录|理论/u.test(name));
const archiveDecoration = (text) => !/\p{Script=Han}/u.test(text)
  || /\{\$|\[\[include|生存難?度|生存难度|生存等级|生存等級|等级等級|(?:资源|資源|环境|環境|实体|實體|逃离|逃離)[：:]\s*\d\s*\/\s*\d/u.test(text)
  || /^(?:作者|译者|校对|校閱|批评|由.{0,25}(?:撰写|审阅|绿灯)|父页面用了|内容警告|图源|图片来源|©|CC[- ]BY)/iu.test(text)
  || /(?:CC[- ]BY|版权声明|许可协议|创作灵感|本文作者|本文参考|拍摄者|图片均为本人|AI.{0,12}辅助(?:写作|创作))/iu.test(text);

// Introduction-only metadata disambiguation. Never change the published
// quotation/evidence or the stricter runtime/writer/drinking authority.
function introMetadataRejection(text, slug, id, antecedent) {
  const metadataOnly = text.replace(/标签(?:信息)?/gu, (label, offset) => {
    const before = text.slice(0, offset); const clause = before.split(/[，。！？；]/u).at(-1);
    const object = /物品|用品|产品|容器|瓶|罐|盒|箱|毛巾|清洁球|牙刷|牙膏|衣物/u;
    return (object.test(before) || object.test(antecedent?.text || ''))
      && /(?:表面|包装|瓶身|外壳)(?:上)?[^，。！？；]{0,16}(?:有|无|没有|印着|印有|标有|贴着|缺少)[^，。！？；]{0,8}$/u.test(clause)
      ? '物件标记' : label;
  });
  let rejection = explainRuntimeFactRejection(metadataOnly, { currentSlug: slug });
  if (rejection === 'archive_history' && id === 'risk' && /安全(?:地)?(?:饮用|食用)/u.test(text)) {
    // A reported resource property is useful archive reading, not a current
    // observation. Other history, chrome, route and foreign-scope gates remain.
    const withoutReportMarker = metadataOnly.replace(/报告(?:显示|称|指出)/gu, '');
    rejection = explainRuntimeFactRejection(withoutReportMarker, { currentSlug: slug });
  }
  return rejection;
}

function documentCandidates(entries, url) {
  const candidates = [];
  for (const entry of entries) {
    const text = clean(entry.text); const genre = introEntryNature(entry);
    if (!INTRO_DOCUMENT_GENRES[genre] || text.length < 28 || text.length > 650 || archiveDecoration(text)
      || /作者|创作说明|后记|致谢|鸣谢|版权|结语/u.test((entry.section || []).join('/'))
      || introListLead(text)) continue;
    const informative = /空间|房间|街道|森林|海洋|海上|风|雨|天空|草|灯|水|建筑|地面|船|层级|俱乐部|球场|几何|现实|世界/u.test(text);
    const priority = (informative ? 3 : 0) + (/\bLevel\b/iu.test(text) ? 1 : 0)
      - (/^(?:父页面|由.{0,20}(?:撰写|审阅)|只(?:是)?提醒|作者)/u.test(text) ? 5 : 0);
    candidates.push({ genre, label: INTRO_DOCUMENT_GENRES[genre], text, evidence: text, priority,
      context: headingContext(entry.section), sourceRef: { url, entryIndex: entry.entryIndex, section: entry.section || [] } });
  }
  const selected = []; const genres = new Set(); let chars = 0;
  const ranked = candidates.sort((a, b) => b.priority - a.priority || a.sourceRef.entryIndex - b.sourceRef.entryIndex);
  for (const item of ranked) {
    if (selected.length >= INTRO_DOCUMENT_LIMIT) break;
    if (chars + item.text.length > 1200 || genres.has(item.genre)) continue;
    const { priority, ...publicItem } = item; selected.push(publicItem); genres.add(item.genre); chars += item.text.length;
  }
  for (const item of ranked) {
    if (selected.length >= INTRO_DOCUMENT_LIMIT) break;
    if (chars + item.text.length > 1200 || selected.some((prior) => prior.sourceRef.entryIndex === item.sourceRef.entryIndex)) continue;
    const { priority, ...publicItem } = item; selected.push(publicItem); chars += item.text.length;
  }
  return selected.sort((a, b) => a.sourceRef.entryIndex - b.sourceRef.entryIndex);
}

// An article can compare its own climate with another level. Keep that whole
// source quotation, including the comparison; this never grants current-turn
// observation authority. An unbound "this level" or an independent foreign
// assertion is not a comparison about the page's subject.
function introLocalComparison(text, slug, antecedent) {
  if (splitRuntimeFactSentences(text).length !== 1 || hasLeadingKnowledgeCondition(text)) return false;
  const references = value => [...String(value).matchAll(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'))];
  const current = levelIdentifierKey(slug);
  const mentions = references(text);
  const foreign = mentions.filter(ref => levelIdentifierKey(ref[0]) !== current);
  if (!foreign.length) return false;
  const explicit = mentions[0]?.index === 0 && levelIdentifierKey(mentions[0][0]) === current;
  const prior = references(antecedent?.text || '');
  const contextual = /^(?:这一|这|本|该|此)层级/u.test(text)
    && prior[0]?.index === 0 && prior.every(ref => levelIdentifierKey(ref[0]) === current);
  if (!explicit && !contextual) return false;
  const comparison = text.match(new RegExp(`[，,](?:与|和|同)\\s*${LEVEL_REFERENCE_PATTERN_SOURCE}(?:\\s*的[^，。！？；;]{1,24})?\\s*(?:相反|相比|相似|相同|不同|一致|类似|相较)[^，。！？；;]*[。！？]?$`, 'iu'));
  const concession = text.match(/[，,](?:尽管|虽然)[^。！？；;]{1,160}[，,](?:例如|比如)[^。！？；;]{1,45}[。！？]?$/u);
  const tail = comparison || concession;
  if (!tail || foreign.some(ref => ref.index <= tail.index)) return false;
  // Only for detecting any OTHER runtime metadata reason, not for display or
  // fact collection. The published quotation and its evidence stay verbatim.
  const metadataOnly = text.replace(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'), 'Level 0');
  return !explainRuntimeFactRejection(metadataOnly, { currentSlug: 'level-0' });
}

// Runtime must not infer a current weather state from an arrival report.
// In the whole-level introduction, the literal time clause is useful, but
// removing it for metadata inspection must not excuse any real route or
// foreign level appearing in the same source unit.
function introLocalArrivalClimate(text, slug) {
  const prefix = text.match(new RegExp(`^(?:进入|切入)\\s*(${LEVEL_REFERENCE_PATTERN_SOURCE})\\s*(?:时|后)[，,]\\s*`, 'iu'));
  if (!prefix || levelIdentifierKey(prefix[1]) !== levelIdentifierKey(slug)) return false;
  const weather = text.slice(prefix[0].length);
  return /^(?:[^，。！？；]{0,12}(?:气候|天气|气温|温度|湿度)|(?:天空|空气)[^，。！？；]{0,12}(?:晴朗|多云|寒冷|干燥|潮湿))[^。！？；]{1,100}[。！？]/u.test(weather)
    && !/(?:入口|出口|通往|(?:进入|离开|切入|切出|抵达|前往|返回|来到)[^。！？；]{0,28}(?:层级|Level))/iu.test(weather)
    && !explainRuntimeFactRejection(weather, { currentSlug: slug });
}

function excerptAntecedent(entry, paragraph, text, projected, url, required = false) {
  if (!required && !introNeedsAntecedent(text)) return null;
  const offset = paragraph.indexOf(text);
  // A preceding whole unit in the SAME paragraph is the closest evidenced
  // antecedent; different-category presentation must not erase it.
  const before = offset > 0 ? introTopicalUnits(paragraph.slice(0, offset), entry.section).at(-1)?.text : '';
  let prior = before ? { ...entry, text: before, evidence: paragraph } : projected[entry.entryIndex - 1];
  if (!prior || (prior.section || []).join('/') !== (entry.section || []).join('/')
    || introEntryNature(prior) !== 'description' || excludedIntroSection(prior)) return null;
  let antecedent = clean(prior.text);
  if (antecedent.length > 650) {
    antecedent = introTopicalUnits(antecedent, prior.section).filter((unit) => unit.text.length <= 350 && !introNeedsAntecedent(unit.text)).at(-1)?.text || '';
  }
  if (!antecedent || archiveDecoration(antecedent) || introListLead(antecedent)) return null;
  return { text: antecedent, evidence: clean(prior.evidence || prior.text),
    sourceRef: { url, entryIndex: prior.entryIndex, section: prior.section || [] } };
}

function introductionUnits(paragraph, entry, slug, isLocalComparison = () => false) {
  const units = introTopicalUnits(paragraph, entry.section);
  const references = text => [...text.matchAll(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'))];
  const current = levelIdentifierKey(slug);
  const foreign = text => references(text).some(ref => levelIdentifierKey(ref[0]) !== current);
  if (!foreign(paragraph)) return units;

  // Scope crosses topical categories. Only complete, quote-balanced sentences
  // can bound a recovered excerpt; a semicolon or a quoted full stop cannot.
  const pairs = { '“': '”', '「': '」', '『': '』', '‘': '’', '"': '"' };
  const quotes = []; const sentences = []; let start = 0;
  for (let index = 0; index < paragraph.length; index++) {
    const char = paragraph[index];
    if (quotes.at(-1) === char) quotes.pop();
    else if (pairs[char]) quotes.push(pairs[char]);
    if (!quotes.length && /[。！？]/u.test(char)) {
      sentences.push({ start, end: index + 1, text: paragraph.slice(start, index + 1).trim(), complete: true });
      start = index + 1;
    }
  }
  if (start < paragraph.length) sentences.push({ start, end: paragraph.length, text: paragraph.slice(start).trim(), complete: false });

  const explicitCurrent = text => {
    const mentions = references(text); const first = mentions[0];
    if (!first || levelIdentifierKey(first[0]) !== current || introNeedsAntecedent(text)
      || hasLeadingKnowledgeCondition(text) || foreign(text) && !isLocalComparison(text)) return false;
    const before = text.slice(0, first.index);
    // "Level 11 ...", "在 Level 11 ...", or "无面灵是 Level 11 中的实体".
    // Mentioning Level 11 on a foreign map is not a new local subject.
    return /^(?:在\s*)?$/u.test(before)
      || /^[^，。！？；:：]{1,60}(?:是|为)\s*$/u.test(before)
        && !/^(?:那|这|本层|该层)/u.test(before)
        && /^\s*(?:中|内|里|的)/u.test(text.slice(first.index + first[0].length));
  };
  const qualifiesPrior = text => {
    const lead = text.replace(/^(?:(?:但是|然而|不过|可是|并且|而且|此外|另外|但)[，,]?\s*)+/u, '');
    return introNeedsAntecedent(lead) || hasLeadingKnowledgeCondition(lead)
      || /^(?:这|那|其|它|该|原因|缘由|条件|前提|限制|例外|仅|只)/u.test(lead)
      || /只有|仅当|仅在|只在|仅限|除非|一旦|否则|如果|假如|前提|条件|取决于|依赖于|因为|由于|原因|因此|因而/u.test(lead)
      || /上述|前述|前者|后者|(?:这[种些一]|那[种些]|该)(?:实体|生物|状态|现象|效应|效果|变化|结论|规则)/u.test(lead);
  };
  let foreignScope = false, localStart = 0;
  for (const [index, sentence] of sentences.entries()) {
    const anchor = explicitCurrent(sentence.text);
    const comparison = isLocalComparison(sentence.text) && (!foreignScope || anchor);
    if (foreign(sentence.text) && !comparison) {
      // A later qualification governs the earlier assertion too. Never turn
      // "不会攻击。这种状态仅在 Level 9 ..." into an unconditional rule.
      if (!foreignScope && qualifiesPrior(sentence.text)) {
        for (let prior = localStart; prior < index; prior++) sentences[prior].allowed = false;
      }
      sentence.allowed = false; foreignScope = true; localStart = index + 1;
    } else {
      if (foreignScope && anchor && sentence.complete) { foreignScope = false; localStart = index; }
      sentence.allowed = !foreignScope;
    }
  }

  let cursor = 0;
  return units.flatMap(unit => {
    const at = paragraph.indexOf(unit.text, cursor);
    if (at < 0) return [];
    const end = at + unit.text.length; cursor = end;
    const spans = sentences.filter(sentence => sentence.end > at && sentence.start < end);
    if (spans.every(sentence => sentence.allowed)) return [unit];
    if (!spans.some(sentence => sentence.allowed) || entry.knowledgeCondition
      || hasLeadingKnowledgeCondition(paragraph) || hasLeadingKnowledgeCondition(unit.text)) return [];
    const recovered = []; let from = null, until = null;
    const flush = () => {
      if (from === null) return;
      const text = paragraph.slice(from, until);
      if (explicitCurrent(text.trim()) || isLocalComparison(text.trim())) recovered.push(...introTopicalUnits(text, entry.section));
      from = null; until = null;
    };
    for (const sentence of spans) {
      if (!sentence.allowed || !sentence.complete || sentence.start < at || sentence.end > end) { flush(); continue; }
      if (from === null) from = sentence.start;
      until = sentence.end;
    }
    flush();
    // Every rescued region is a contiguous literal source interval. Normal
    // role, metadata, condition and source-reference gates still run below.
    return recovered;
  });
}

/** An introduction is a source excerpt, not an LLM composition or inferred fact. */
export function buildSourceLevelIntro(level = {}) {
  const url = sourceIntroUrl(level.loreSource?.url, level.slug);
  const sections = INTRO_GROUPS.map(([id, label]) => ({ id, label, items: [] }));
  const archive = level.loreSource;
  if (!url || archive?.version !== LORE_SOURCE_VERSION || !Array.isArray(archive.entries) || !archive.entries.length) {
    return { levelIntroSections: [], levelIntroSource: null, levelIntroContractVersion: LEVEL_INTRO_VERSION };
  }
  // The introduction describes the LEVEL, not only the player's current
  // sub-region. Retain paragraph boundaries and name sub-regions explicitly.
  const candidates = []; const seen = new Set();
  const projected = projectIntroDocumentNature(projectLoreEntries(archive.entries).map((entry, entryIndex) => ({ ...entry, entryIndex })));
  const phases = phaseRequirements(projected);
  const reliabilityEntry = sourceIntroReliabilityEntry(projected);
  const reliability = reliabilityEntry ? { text: reliabilityEntry.text, evidence: reliabilityEntry.text,
    sourceRef: { url, entryIndex: reliabilityEntry.entryIndex, section: reliabilityEntry.section || [] } } : null;
  const documents = documentCandidates(projected.filter((entry) => entry.entryIndex !== reliabilityEntry?.entryIndex), url);
  let quotedPreamble = false;
  projected.forEach((entry, index) => {
    const paragraph = clean(entry.text);
    if (entry.section?.length) quotedPreamble = false;
    if (!entry.section?.length && /^[“「『"]/u.test(paragraph)) quotedPreamble = true;
    if (quotedPreamble) { if (/[”」』"]\s*$/u.test(paragraph)) quotedPreamble = false; return; }
    if (introEntryNature(entry) !== 'description' || excludedIntroSection(entry) || archiveDecoration(paragraph)
      || entry.entryIndex === reliabilityEntry?.entryIndex) return;
    for (const unit of introductionUnits(paragraph, entry, level.slug,
      text => introLocalComparison(text, level.slug, excerptAntecedent(entry, paragraph, text, projected, url)))) {
      const text = clean(unit.text); const id = unit.id;
      // Evaluate complete topical units, not a whole mixed paragraph. A
      // speculative last sentence must not erase independent geography.
      if (!isCurrentLoreEntry({ ...entry, text })) continue;
      const antecedent = excerptAntecedent(entry, paragraph, text, projected, url, unit.antecedentRequired === true);
      if (unit.antecedentRequired && !antecedent) continue;
      const rejection = introMetadataRejection(text, level.slug, id, antecedent);
      const localComparison = rejection === 'cross_level' && introLocalComparison(text, level.slug, antecedent);
      const localArrivalClimate = rejection === 'route_instruction' && id === 'sensory'
        && introLocalArrivalClimate(text, level.slug);
      const localRiskCondition = rejection === 'route_instruction' && id === 'risk'
        && /不建议|不允许|不被允许|请勿|不得|严禁|禁止|危险|伤害|溺死|溺水|风险/u.test(text)
        && !/切入|切出|(?:进入|离开|返回|抵达)\s*Level/iu.test(text);
      const sourceAvailability = ['article_voice', 'personal_archive_voice'].includes(rejection)
        && /(?:总能|可以|能够|可|会).{0,24}(?:找到|获取|取用|获得|打开|摆放|提供|供应)/u.test(text)
        && /洗手台|浴缸|柜子|资源|食物|补给|物品|沐浴露|洗发水|毛巾|牙刷|牙膏/u.test(text)
        && !/童年|你曾|你的(?:过去|记忆|母亲|父亲)|(?:切入|切出|进入|返回|抵达)\s*Level/iu.test(text);
      // A restriction on staying here is survival knowledge, not an entry
      // tutorial. Keep the full original sentence; do not shorten away its
      // cause or bath-before-departure condition.
      const localResourceAdvice = id === 'risk'
        && /(?:食物|食品|资源|补给).{0,12}(?:匮乏|缺少|不足)/u.test(text)
        && /(?:尽快离开|不要.{0,12}逗留|不宜.{0,12}滞留)/u.test(text)
        && !/(?:切入|切出|抵达|返回|通往).{0,32}(?:的入口|的出口|即可|方法|方式)|(?:从|通过)\s*Level/iu.test(text);
      // A source introduction is not current-turn narration. Advice and
      // conditional physical rules belong here with their original wording;
      // they must not be filtered out by the stricter visible-NOW policy.
      const introductoryVoice = ['speculation', 'article_voice'].includes(rejection)
        || rejection === 'level_identity' && /[。.]\s*\S.{6,}/u.test(text)
        // Navigation/survival instructions address the reader as "你", but
        // are not that reader's invented personal history or a past episode.
        || rejection === 'personal_archive_voice' && ['anomaly', 'risk'].includes(id)
          && /^(?:在\s*Level\b|在(?:本|该|此)层级)/iu.test(text)
          && !/童年|小孩子|你曾|你的(?:过去|记忆|母亲|父亲)|不记得/u.test(text)
        || rejection === 'archive_history' && (/^研究表明/u.test(text)
          || id === 'risk' && /(?:没有任何人|无人|没有人).{0,12}报告/u.test(text));
      if (rejection && !introductoryVoice && !localRiskCondition && !sourceAvailability && !localResourceAdvice && !localComparison
        && !localArrivalClimate) continue;
      if (text.length < 6 || text.length > 1200 || introListLead(text) || /(?:如下|表现为|分为|主要包括|包括以下[^。！？]{0,12})[：:]?$/u.test(text)
        || /照片|拍摄|图注|图片|\{\$|等级等級|生存难度/u.test(text)) continue;
      if (text.length < 12 && !/^[^。！？]{1,10}(?:是|为|有|没有|无|呈|保持|恒定|降低|升高|收缩|膨胀|扭曲|停止|不变)[^。！？]*[。！？]$/u.test(text)) continue;
      if (/^(?:然而|但是|目前为止)[^。！？]{0,90}(?:在[“"]异常[”"]这一点|没有人能够说明为何|无人清楚[^。！？]{0,20}为何)/u.test(text)) continue;
      if (!sections.some((group) => group.id === id)) continue;
      const namedRegionContext = headingContext(entry.section) && /^该(?:地区|区域)/u.test(text);
      if (introNeedsAntecedent(text) && !antecedent && !namedRegionContext
        && !headingContext(entry.section).includes(text.match(/^(?:这些|这种|该)([^，。]{1,8})/u)?.[1] || '__unbound__')) continue;
      const phase = phases.get(index);
      const condition = entry.knowledgeCondition || phase;
      const namedPlace = namedParagraphPlace(paragraph);
      const context = [headingContext(entry.section), namedPlace, condition?.text].filter(Boolean).join(' / ');
      const key = `${id}|${context}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const priority = (/^(?:Level\b|(?:本|该|此)层级|空间|这个空间)/iu.test(text) ? 4 : 0)
        + (/主体|整体|组成|构成|相连而成/u.test(text) ? 4 : 0)
        - (/作用难以确认|无人清楚.{0,20}为何|在[“"]异常[”"]这一点/u.test(text) ? 3 : 0)
        - (condition ? 1 : 0);
      candidates.push({ id, text, context, evidence: paragraph, priority, sourceOffset: paragraph.indexOf(text), ...(antecedent ? { antecedent } : {}),
        sourceRef: { url, entryIndex: index, section: entry.section || [],
          ...(namedPlace ? { contextText: namedPlace } : {}),
          ...(condition ? { conditionEntryIndex: condition.entryIndex, conditionText: clean(condition.text) } : {}),
          ...(reliability ? { reliabilityEntryIndex: reliability.sourceRef.entryIndex, reliabilityText: reliability.text } : {}) } });
      if (phase) candidates.at(-1).sourceRef.phaseEntryIndex = phase.entryIndex;
    }
  });
  let totalChars = 0;
  const highlights = sections.map((section) => selectIntroHighlights(candidates.filter(({ id }) => id === section.id), section.id, INTRO_ITEM_LIMIT));
  // Reserve a first real excerpt for each section before adding details.
  for (let slot = 0; slot < INTRO_ITEM_LIMIT; slot++) {
    for (const [index, section] of sections.entries()) {
      const item = highlights[index][slot];
      if (!item || totalChars + item.text.length > 6000) continue;
      const { id, priority, sourceOffset, ...publicItem } = item;
      section.items.push(publicItem); totalChars += item.text.length;
    }
  }
  for (const section of sections) {
    section.emptyReason = '本次来源归档未整理出可核验的独立说明；不能据此推断安全、危险或不存在。';
  }
  const count = sections.reduce((sum, section) => sum + section.items.length, 0);
  return { levelIntroSections: sections, levelIntroStatus: count ? 'compiled' : 'source-limited',
    levelIntroDocuments: documents,
    levelIntroContractVersion: LEVEL_INTRO_VERSION,
    levelIntroStats: { candidateItems: candidates.length, selectedItems: count, selectedChars: totalChars },
    levelIntroSource: { url, label: '中文后室 Wikidot', archiveVersion: archive.version,
      archiveHash: createHash('sha256').update(JSON.stringify(archive.entries)).digest('hex'),
      partial: archive.truncated === true, region: '', ...(reliability ? { reliability } : {}) } };
}
