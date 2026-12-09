import { findHistoricalPropertyModifierRanges } from './assertion-scope.js';

// Shared by detection, normalization and paragraph editing. Keep this regex
// non-global: repeated .test calls must not depend on lastIndex.
export const MEMORY_MARKER = /(?:我)?(?:想起|记起|忆起|记得|回想|回忆)|我(?:像|仿佛|似乎)(?:又)?回到|记忆[里中]|脑海|那时|从前|以往|现实里|现实世界|切入前|曾经/u;

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
// A shared corridor/light/exit is not an episode from somebody's life. Cue
// matching needs specific episodic anchors, not three common scene nouns.
const GENERAL_SCENE_WORD = /^(?:光线|灯光|冷光|亮光|声音|空气|温度|走廊|道路|出口|方向|地方|这里|那里|眼前|远处|近处|那片|这一|那个|照得|慢慢|始终|现在|只是|已经|仍然|看到|看见|感觉|知道|明白|没有|不能|可以|需要|起来|那时|时候)$/u;
// Segmenters sometimes emit grammatical combinations such as "我把" as
// words. They contain no episodic identity and cannot be a memory anchor.
const GRAMMATICAL_CUE_FRAGMENT = /^(?:[我你他她它](?:把|将|从|向|朝|在|的|和|又|也)|(?:还|仍|也|又)?有(?:了|过)?|许多|很多|这些|那些|听来|证明)$/u;
export function isPrescribedMemoryParagraph(text = '', cue = '') {
  const cueTerms = [...new Set([...segmenter.segment(String(cue))]
    .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1
      && !/^(?:记忆底稿|记忆|底稿|只取|只用|这些|其中|一个|细节|自行|成句|成段|可以|放心|平常)$/u.test(segment)
      && !GENERAL_SCENE_WORD.test(segment) && !GRAMMATICAL_CUE_FRAGMENT.test(segment))
    .map(({ segment }) => segment))];
  const matches = cueTerms.filter((term) => String(text).includes(term)).length;
  return matches >= 3 || matches > 0 && MEMORY_MARKER.test(text);
}

// “想起” can recall a present task, not an episode of the protagonist's life.
// Keep the broad marker for candidate discovery; editing/removal must use the
// classified paragraph or sentence instead of deleting every marker hit.
const PERSONAL_PAST = /那时|从前|当时|以前|以往|曾经|小时候|童年|年少|少年时|切入前|现实(?:里|世界|中)|生前|前世|回到现实|记忆[里中]|(?:去年|前年|昨夜|昨天|那年|那天|那晚|那次|那个(?:夏天|冬天|春天|秋天))|(?:\d+|[一二两三四五六七八九十]+)年前|\d+岁/u;
const PERSONAL_SETTING = /母亲|父亲|妈妈|爸爸|妻子|丈夫|儿子|女儿|奶奶|爷爷|外婆|外公|同事|老师|公司|茶水间|办公室|出租屋|合租屋|家(?:里|中|门口|乡)|童年|放学|下班|加班|生日|婚礼|葬礼|年会/u;
const CURRENT_RECALL = /(?:文档|档案|资料|手册|说明|规则|记录|书|文章)(?:里|中|上|说|写|提)|(?:刚才|刚刚|前文|上文|本轮|本回合|这回合|上一轮|目前|当前|仍需|还需|下一步|接下来|玩家|所选|任务)|(?:需要|必须|应该|要先)(?:.{0,8})(?:确认|辨认|寻找|判断|观察|路线|行动)/u;
const RECALL_ACTION = /(?:想起|记起|忆起|记得|回想|回忆)/u;
const CURRENT_OBJECT = /(?:想起|记起|忆起|记得)(?:了)?(?:眼前|面前|当前|本层|这些|这条|这座|这片|这个|水池|柱子|走道|路线)/u;
// A recall verb whose direct object explicitly belongs to the present is a
// current recognition, not the beginning of an autobiographical episode.
// The deictic must follow the verb ("现在我想起小时候" is still past), and
// a genuine past anchor in the same clause keeps the mixed-time inspection.
const CURRENT_RECALL_OBJECT = /(?:想起|记起|忆起|记得|回想起|回忆起)(?:了)?[，,]?\s*(?:自己|我)?(?:眼下|此刻|现在|目前|当前|眼前|面前|本轮|本回合|这回合|这里|这儿|此处|这间(?:屋子|屋|房间|房|卫生间)(?:里|中))/u;
// In 把/将 + 现实里的X, the reality phrase modifies the object, not the
// time of this action. Mask only that marker for classification, preserving
// literal offsets and all current objects/actions in the inspection output.
function maskObjectOriginReality(value = '') {
  return String(value).replace(/((?:把|将)\s*)(现实(?:世界)?(?:里|中)?)(?=的[\p{Script=Han}A-Za-z0-9])/gu,
    (_, prefix, origin) => prefix + ' '.repeat(origin.length));
}
const hasPersonalPast = value => PERSONAL_PAST.test(maskObjectOriginReality(value));
// Recalling one's present inventory/condition is not an episode. Otherwise
// "我想起没带装备" hides the rest of a current-scene paragraph from action
// and physical checks. An explicit past time still owns a genuine flashback.
const CURRENT_STATE_RECALL = /(?:想起|记起|忆起|记得)(?:了)?(?:自己|我)?(?:没(?:有)?带|未携带|没(?:有)?准备|身上(?:还有|没有|只剩)|随身(?:还有|没有|只剩)|(?:背包|口袋|衣袋|库存)(?:里|中)?(?:还有|没有|只剩|空了))/u;
// A recalled proposition is knowledge, not an autobiographical episode.
// Explicit source nouns are useful but not required: "没人告诉过我…" is
// still epistemic speech, not a licence to hide the following current scene.
const EPISTEMIC_RECALL = /(?:没人|没有人|无人|谁也没|谁都没|从未有人|没有谁)[^。！？]{0,14}(?:说过|提过|讲过|告诉|解释|知道|弄清|证实|说明)|(?:想起|记起|忆起|记得|回想)(?:了)?(?:一个|这条|那条|那个|这个|这些|那些)?(?:道理|规律|规则|规定|禁令|风险|危险|条件|结论|问题|事实|说法)|(?:想起|记起|忆起|记得)(?:了)?[^。！？，,]{0,18}(?:在本层|在这里|在当前|在眼前)[^。！？]{0,18}(?:不能|无法|必须|应当|不可靠|失效)/u;
const CURRENT_CLAUSE_RETURN = /^(?:但|然而|而|可是)?(?:现在|如今|此刻|眼前|眼下|身边|(?:在)?(?:这里|这儿|此处)|回到现场)|^(?:随后|于是|然后)?我(?:伸手|抬手)?(?:拿起|取出|掏出|扶着|扶住|触摸|摸到|按在|走到|走进|走回|来到|抵达|到达)|^(?:我的|我)?(?:手|手掌|掌心|手指)(?:刚|已|又)?(?:贴上|贴在|按上|搭上|扶着|扶住)/u;

function isKnowledgeRecall(value = '') {
  return RECALL_ACTION.test(value)
    && (/(?:文档|档案|资料|手册|说明|规则|记录|书|文章)(?:里|中|上|说|写|提)/u.test(value) || EPISTEMIC_RECALL.test(value))
    && !PERSONAL_SETTING.test(value);
}

export function isKnowledgeRecallSentence(value = '') {
  if (!isKnowledgeRecall(value)) return false;
  const clauses = String(value).split(/[，,]/u);
  // Callers may omit indirect knowledge from visual inspection. They must
  // not omit an explicitly new completed act/observation after that citation.
  return !clauses.slice(1).some((clause) => CURRENT_CLAUSE_RETURN.test(clause.trim()));
}

/** Identify a personal-memory paragraph without granting factual authority.
 * Unknown past episodes remain memory candidates so quality checks can reject
 * them. A matching supplied cue works even without an explicit recall verb. */
export function isAuthoredMemoryParagraph(text = '', cue = '') {
  const literal = String(text).trim();
  const modifiers = findHistoricalPropertyModifierRanges(literal);
  let value = '', cursor = 0;
  for (const modifier of modifiers) { value += literal.slice(cursor, modifier.start); cursor = modifier.end; }
  value += literal.slice(cursor);
  const frame = memoryScopeClauses(value);
  if (!frame.malformed) for (const chunk of frame.clauses.filter(part => isOrdinaryComparisonClause(part.outside))) {
    value = value.slice(0, chunk.start) + ' '.repeat(chunk.end - chunk.start) + value.slice(chunk.end);
  }
  value = maskObjectOriginReality(value);
  if (!value) return false;
  if (cue && isPrescribedMemoryParagraph(value, cue)) return true;
  const sentences = value.match(/[^。！？!?]+[。！？!?]?/gu) ?? [value];
  return sentences.some((sentence) => {
    const recalls = RECALL_ACTION.test(sentence)
      || /记忆[里中]|脑海.{0,10}(?:浮现|闪过|涌出|涌上)/u.test(sentence);
    // A building's history is not a personal flashback: “这里曾经是泳池”
    // must remain scene prose, not be moved into the protagonist's memory slot.
    const personalTime = hasPersonalPast(sentence)
      && (recalls || PERSONAL_SETTING.test(sentence)
        || /(?:小时候|童年|切入前|现实(?:里|世界|中)|生前|前世)/u.test(sentence)
        || /(?:那时|从前|当时|以前|曾经|去年|前年|昨天|那年|那天|那晚|那次)[，,]?我|我(?:那时|从前|当时|以前|曾经|小时候|去年|昨天)/u.test(sentence));
    if (!recalls && !personalTime) return false;
    if (!personalTime && CURRENT_RECALL_OBJECT.test(sentence)) return false;
    // A family/work setting distinguishes a recalled personal episode from
    // remembered lore even when the model omits an explicit time marker.
    if (PERSONAL_SETTING.test(sentence)) return true;
    if (!personalTime && CURRENT_STATE_RECALL.test(sentence)) return false;
    if (isKnowledgeRecall(sentence)) return false;
    if (!personalTime && (CURRENT_RECALL.test(sentence) || CURRENT_OBJECT.test(sentence))) return false;
    // A recalled concrete experience may omit a location or explicit date,
    // e.g. “我想起杯壁水汽”. It is still a memory candidate, not authorization
    // to assert its facts. The supplied-memory validator makes that decision.
    return recalls || personalTime;
  });
}

// A clause-initial spatial deictic can bring the narrator back without the
// word 现在. Do not match a deictic embedded in an explicit past assertion
// (那时这里…), or inside the past speaker's masked quotation.
const TEMPORAL_RETURN = /现在|如今|此刻|眼前|眼下|^(?:但|然而|而|可是|可)?(?:身边|(?:在)?(?:这里|这儿|此处))|回到现场|回到眼前|回过神|收回思绪|记忆散去|回忆到此为止|(?:把|将)(?:这份|那段|这些|那些)?(?:回忆|思绪)(?:压回|收起|拉回|推开)/u;
const SPEECH_START = /(?:说(?:道)?(?!明|法|服|书)|问(?:道)?(?!题|候)|喊(?:道)?|叮嘱(?:我)?|告诉我|提醒(?:我)?)(?=[：:，,]|\s*$|(?:现在|如今|此刻|眼下|眼前|(?:在)?(?:这里|这儿|此处)|你|我|他|她|别|不要|快|趁|赶紧|先))/u;
const RECALL_CONNECTIVE = /(?:让我|使我|令我|才|却|便|又|也|忽然|随后|然后|不禁)$/u;
const QUOTE_CLOSE = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]);
const firstMemoryMarker = value => {
  const frame = maskObjectOriginReality(value);
  return [frame.match(MEMORY_MARKER), frame.match(PERSONAL_PAST)]
    .filter(Boolean).sort((left, right) => left.index - right.index)[0] || null;
};

/** Split at narrative punctuation, not the commas or full stops spoken by
 * somebody inside a quotation. The same mask also prevents a quoted word
 * such as “现在” or “切入前” from switching the narrator's time frame. */
function memoryScopeClauses(paragraph) {
  const clauses = []; const quotes = []; let start = 0;
  let outside = ''; let malformed = false;
  const push = (end) => {
    if (end > start) clauses.push({ start, end, text: paragraph.slice(start, end), outside });
    start = end; outside = '';
  };
  for (let index = 0; index < paragraph.length; index++) {
    const char = paragraph[index];
    const escaped = index > 0 && paragraph[index - 1] === '\\';
    if (!escaped && quotes.length && char === quotes.at(-1)) {
      quotes.pop(); outside += ' ';
      // A sentence-ending quotation can be followed immediately by an
      // unquoted present assertion, without another full stop after ”.
      if (!quotes.length && /[。！？；]/u.test(paragraph[index - 1] || '')) push(index + 1);
      continue;
    }
    if (!escaped && QUOTE_CLOSE.has(char) && (char !== '"' || !quotes.length)) {
      quotes.push(QUOTE_CLOSE.get(char)); outside += ' '; continue;
    }
    if (quotes.length) { outside += ' '; continue; }
    if (!escaped && /[”’」』]/u.test(char)) malformed = true;
    outside += char;
    if (/[，,。！？；\n]/u.test(char)) push(index + 1);
  }
  push(paragraph.length);
  return { clauses, malformed: malformed || quotes.length > 0 };
}

// Everyday reference frames are neither current inventory nor a newly
// authored episode. Recognize only a complete, clause-bounded comparison;
// a past word or a workplace noun alone grants no inspection exemption.
const ORDINARY_COMPARISON_ANCHOR = /写字楼|办公室|公司|茶水间|工位|现实|出租屋|合租屋|家里|通勤|上班|下班|外卖|咖啡|打印|母亲|父亲|童年/u;
const ORDINARY_COMPARISON_TIME = /日子|生活|午后|下午|清晨|早晨|夜晚|时光|日常|从前|以前|过去|现实|切入前|上班|下班|童年/u;
const COMPARISON_CURRENT_FRAME = /眼前|眼下|此刻|现在|目前|当前|这里|这儿|本层|本轮|本回合|刚才|刚刚|后室|层级|\bLevel|实体|杏仁水|切入(?:后|以后)|(?:上|前|第)[一二三四五六七八九十\d]+层/iu;
const COMPARISON_EPISODE = /想起|记起|记得|回忆|去年|前年|昨(?:天|夜|晚)|那(?:天|晚|次)|(?:某|那|上|这)(?:一)?次|第[一二两三四五六七八九十\d]+次|(?:\d+|[一二两三四五六七八九十]+)年前|\d+岁/u;

function isOrdinaryComparisonClause(outside) {
  const value = outside.trim().replace(/[，,。！？；\n]$/u, '').trim();
  const compared = value.match(/^(?:和|与|跟)([^，,。！？；\n]{1,180}?)(?:相比|比起来|比较起来)$/u)
    || value.match(/^(?:比起|相比于)([^，,。！？；\n]{1,180})$/u);
  if (compared) return ORDINARY_COMPARISON_ANCHOR.test(compared[1])
    && ORDINARY_COMPARISON_TIME.test(compared[1]) && !COMPARISON_CURRENT_FRAME.test(compared[1])
    && !COMPARISON_EPISODE.test(compared[1]);
  const denied = value.match(/^(?:(?:这里|这儿|此处|眼前的一切|这个地方|这间房间)(?:已经)?)?(?:不是|不再是|不像)((?:过去|从前|以前|现实里|切入前)[^，,。！？；\n]{1,160})$/u);
  return Boolean(denied && ORDINARY_COMPARISON_ANCHOR.test(denied[1])
    && ORDINARY_COMPARISON_TIME.test(denied[1]) && !COMPARISON_CURRENT_FRAME.test(denied[1])
    && !COMPARISON_EPISODE.test(denied[1]));
}

/** One source of temporal scope for prose, action, visual and notebook
 * inspection. Spans are exact UTF-16 half-open offsets into the unmodified
 * narrative; adjacent past clauses merge only inside their own paragraph.
 * This identifies authored past, never authorizes its factual content. */
export function projectNarrativeMemorySpans(text = '', cue = '') {
  const value = String(text); const past = []; const current = [];
  const paragraphs = []; const ambiguous = []; const comparisons = [];
  const modifierCandidates = findHistoricalPropertyModifierRanges(value), historicalModifiers = [];
  const addLiteral = (kind, start, end, paragraphIndex, projectionSuffix = '') => {
    const raw = value.slice(start, end); const trimmed = raw.trim();
    if (!trimmed) return;
    start += raw.indexOf(trimmed); end = start + trimmed.length;
    const list = kind === 'past' ? past : current;
    const prior = list.at(-1);
    if (prior && prior.paragraphIndex === paragraphIndex && !prior.projectionSuffix
      && start >= prior.end && !value.slice(prior.end, start).trim()) {
      prior.end = end; prior.text = value.slice(prior.start, end);
      if (projectionSuffix) prior.projectionSuffix = projectionSuffix;
    } else list.push({ start, end, text: value.slice(start, end), paragraphIndex,
      ...(projectionSuffix ? { projectionSuffix } : {}) });
  };
  const add = (kind, start, end, paragraphIndex, projectionSuffix = '') => {
    if (kind !== 'current') { addLiteral(kind, start, end, paragraphIndex, projectionSuffix); return; }
    let cursor = start;
    for (const modifier of modifierCandidates.filter(range => range.start >= start && range.end <= end)) {
      addLiteral(kind, cursor, modifier.start, paragraphIndex);
      historicalModifiers.push({ ...modifier, paragraphIndex }); cursor = modifier.end;
    }
    addLiteral(kind, cursor, end, paragraphIndex, projectionSuffix);
  };
  for (const [paragraphIndex, match] of [...value.matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]+)*/gu)].entries()) {
    const raw = match[0]; const paragraph = raw.trim();
    const offset = match.index + raw.indexOf(paragraph);
    paragraphs.push({ start: offset, end: offset + paragraph.length, paragraphIndex });
    const parsed = memoryScopeClauses(paragraph);
    const comparisonChunks = parsed.malformed ? [] : parsed.clauses.filter(chunk => isOrdinaryComparisonClause(chunk.outside));
    const addComparison = chunk => comparisons.push({ start: offset + chunk.start, end: offset + chunk.end,
      text: value.slice(offset + chunk.start, offset + chunk.end), paragraphIndex, kind: 'ordinary-comparison' });
    if (!isAuthoredMemoryParagraph(paragraph, cue)) {
      let cursor = 0;
      for (const chunk of comparisonChunks) {
        add('current', offset + cursor, offset + chunk.start, paragraphIndex);
        addComparison(chunk); cursor = chunk.end;
      }
      add('current', offset + cursor, offset + paragraph.length, paragraphIndex); continue;
    }
    if (parsed.malformed) {
      // An unmatched quotation cannot shield the remainder from program
      // checks or donate a truncated fragment to the permanent notebook.
      add('current', offset, offset + paragraph.length, paragraphIndex);
      ambiguous.push({ start: offset, end: offset + paragraph.length, reason: 'unbalanced_quote' });
      continue;
    }
    // Discovering a past episode somewhere in a paragraph does not put its
    // preceding observations into the past. PERSONAL_PAST and recall verbs
    // must use the same start boundary; otherwise “以前在出租屋…” is either
    // lost until a later “那时”, or swallows the whole current-scene prefix.
    let inMemory = false;
    const implicitCueStart = cue && !firstMemoryMarker(paragraph)
      ? [...paragraph.matchAll(/[^。！？!?]+[。！？!?]?/gu)]
        .find(sentence => isPrescribedMemoryParagraph(sentence[0], cue))?.index : undefined;
    let speaking = false;
    for (const [chunkIndex, chunk] of parsed.clauses.entries()) {
      if (!inMemory && comparisonChunks.includes(chunk)) {
        // Do not let a marker INSIDE a comparison start an episode or hide
        // the following current clause. Existing genuine flashbacks keep
        // their original temporal handling rather than becoming comparisons.
        addComparison(chunk); continue;
      }
      const outside = chunk.outside.replace(/[，,。！？；\n]$/u, '');
      const clause = chunk.text.replace(/[，,。！？；\n]$/u, '');
      // A recall verb can pause before its direct CURRENT object. Inspect
      // just the next comma-linked clause, never a quoted word or later
      // sentence, so “想起，这间屋里…” cannot hide present assertions.
      const recallFrame = outside + (/[，,]$/u.test(chunk.text)
        ? '，' + (parsed.clauses[chunkIndex + 1]?.outside || '') : '');
      const currentObjectRecall = CURRENT_RECALL_OBJECT.test(recallFrame) && !hasPersonalPast(recallFrame);
      const implicitCue = chunk.start === implicitCueStart;
      let markerFrame = outside;
      for (const modifier of modifierCandidates) {
        const start = modifier.start - offset - chunk.start, end = modifier.end - offset - chunk.start;
        if (start >= 0 && end <= outside.length) markerFrame = markerFrame.slice(0, start) + ' '.repeat(end - start) + markerFrame.slice(end);
      }
      const marker = firstMemoryMarker(markerFrame) || (implicitCue ? { 0: '', index: 0 } : null);
      const returnCue = outside.match(TEMPORAL_RETURN);
      const speech = outside.match(SPEECH_START);
      const explicitReturn = /回到现场|回到眼前|回过神|收回思绪|记忆散去|回忆到此为止|(?:把|将)(?:这份|那段|这些|那些)?(?:回忆|思绪)(?:压回|收起|拉回|推开)/u.test(outside);
      const pastSpeakerOwnsReturn = inMemory && !explicitReturn
        && (speaking || speech && speech.index < (returnCue?.index ?? Infinity));
      if (pastSpeakerOwnsReturn && /^(?:但|然而|而|可是|可)(?:现在|如今|此刻|眼下|眼前|(?:在)?(?:这里|这儿|此处))/u.test(outside.trim())) {
        // Without quotation marks, a contrasting first-person return may be
        // the narrator or the past speaker. Do not guess an exemption.
        inMemory = false; speaking = false;
        add('current', offset + chunk.start, offset + chunk.end, paragraphIndex);
        ambiguous.push({ start: offset + chunk.start, end: offset + chunk.end, reason: 'unquoted_speaker_return' });
        continue;
      }
      const returnsNow = returnCue && !pastSpeakerOwnsReturn;
      const markerInReturn = marker && returnCue && marker.index >= returnCue.index
        && marker.index < returnCue.index + returnCue[0].length;
      const startsMemory = marker && !markerInReturn && !currentObjectRecall && !isKnowledgeRecallSentence(outside)
        && (implicitCue || isAuthoredMemoryParagraph(clause, cue)
          || hasPersonalPast(outside) && /^(?:我)?(?:以前|以往|从前|那时|当时|曾经)$/u.test(outside.trim()));
      if (returnsNow && startsMemory && marker.index < returnCue.index) {
        // Both directions in one undelimited clause have no safe exact
        // boundary. Keep it inspectable; do not exempt the entire clause.
        inMemory = false; speaking = false;
        add('current', offset + chunk.start, offset + chunk.end, paragraphIndex);
        ambiguous.push({ start: offset + chunk.start, end: offset + chunk.end, reason: 'mixed_time_clause' });
        continue;
      }
      if (returnsNow) { inMemory = false; speaking = false; }
      if (startsMemory && (!returnCue || marker.index > returnCue.index || !returnsNow)) {
        let memoryStart = chunk.start;
        if (!inMemory && marker.index > 0) {
          const rawPrefix = outside.slice(0, marker.index);
          const prefix = rawPrefix.trim().replace(RECALL_CONNECTIVE, '');
          if (prefix.length >= 3 && !hasPersonalPast(prefix) && !isPrescribedMemoryParagraph(prefix, cue)) {
            const prefixStart = chunk.start + rawPrefix.indexOf(prefix);
            const prefixEnd = prefixStart + prefix.length;
            const punctuation = chunk.text.match(/[，,。！？；\n]$/u)?.[0] || '';
            add('current', offset + prefixStart, offset + prefixEnd, paragraphIndex, punctuation);
            memoryStart = prefixEnd;
          }
        }
        inMemory = true;
        add('past', offset + memoryStart, offset + chunk.end, paragraphIndex);
      } else add(inMemory ? 'past' : 'current', offset + chunk.start, offset + chunk.end, paragraphIndex);
      if (inMemory && speech) speaking = true;
      // A plainly attributed utterance may cross commas. After its complete
      // sentence, a later narrator's “那件东西现在…” is current again.
      if (/[。！？；][”’」』"]*\s*$/u.test(chunk.text)) speaking = false;
    }
  }
  return { past, current, comparisons, historicalModifiers, ambiguous, paragraphs };
}

/** An inspection projection only. The original narrative and span offsets
 * stay unchanged; punctuation on a current prefix retains legacy grammar. */
export function currentNarrativeText(text = '', cue = '') {
  const projection = projectNarrativeMemorySpans(text, cue);
  const result = [];
  for (const { paragraphIndex } of projection.paragraphs) {
    const spans = projection.current.filter((span) => span.paragraphIndex === paragraphIndex);
    if (spans.length) result.push(spans.map((span) => span.text + (span.projectionSuffix || '')).join(''));
  }
  return result.join('\n\n');
}

export function currentNarrativeClauses(text = '', cue = '') {
  return currentNarrativeText(text, cue).split(/[，,。！？；\n]+/u).map((clause) => clause.trim()).filter(Boolean);
}
