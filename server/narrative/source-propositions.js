// Conservative, source-derived assertion matching. Noun recurrence is not
// factual recurrence: match a whole short predicate, not a list of objects.
// This is a local replay diagnostic, never a replacement for grounding or
// human literary/visual review.
const CONDITION = /^(?:若|如果|假如|倘若|一旦|当|只有|仅当|除非|在(?:某些|一些|部分|少数|特定)|有些|某些|部分|少数)/u;
const NOT_CURRENT = /(?:想要|想去|希望|盼望|打算|准备|决定去|计划|如果|假如|倘若|也许|可能|据说|传闻|听说|记忆里|回忆里|那时|曾经|从前)/u;
const DENIAL = /没有|并未|未曾|不曾|不会|不能|不再|不是|并非|不/u;
const DENIAL_UNITS = /没有|并未|未曾|不曾|不会|不能|不再|不是|并非|不/gu;
const PREDICATE = /(?:是|有|在|为|会|能|铺|贴|嵌|覆|伸|立|连|通|起伏|荡漾|呈|泛着|不冷不热|变|无声|温度|颜色|位于|较暗|明亮|昏暗|弯曲)/u;
const CURRENT_PROPERTY_PREDICATE = /(?:是|有|在|为|呈|位于|立在|延伸|伸展|露出|泛着|铺|贴|嵌|弯|发亮|发暗|较暗|明亮|昏暗|垂着|伸出)/u;
const UNCONFIRMED_BINDING = /似乎|仿佛|好像|像是|疑似|没在/u;
const REPRESENTATION = /倒影|影子|图案|画像|照片|模型|投影|画着|绘着|印着/u;
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const GRAMMATICAL_TERM = /^(?:的|了|着|与|和|或|都|均|皆|是|有|在|为|上|下|中|位于|一道|一片|一连串)$/u;
const han = (value) => (String(value ?? '').match(/[\p{Script=Han}]/gu) ?? []).join('');

// Only grammatical/material paraphrases are unified. Keep named locations,
// quantities, conditions, negations and source identity outside this matcher.
export function normalizeSourceProposition(value = '', { factualBinding = false } = {}) {
  const input = factualBinding ? (String(value ?? '').match(/[\p{Script=Han}\d]/gu) ?? []).join('') : han(value);
  const normalized = input
    .replace(/被([^的]{1,12}?)(?:贴满|铺满|覆盖)(?:的)?(.+)$/u, '$2铺$1')
    .replace(/墙面|墙壁|墙体/gu, '墙')
    .replace(/天花板/gu, '顶')
    .replace(/(?:水体|水色)/gu, '水')
    .replace(/蓝绿色(?:调)?|蓝绿(?:色调)?/gu, '蓝绿')
    .replace(/圆柱形立柱|圆柱形柱体|圆柱形柱子/gu, '圆柱')
    .replace(/立柱|柱体|柱子|柱身/gu, '柱')
    .replace(/下半部分|下半部|下半截|下部分/gu, '下部')
    .replace(/浸没在|浸在|浸于|没入|位于|泡在|沉在/gu, '在')
    .replace(/水里面|水里/gu, '水中')
    .replace(/左右(?:两侧|两边)?|两边/gu, '两侧')
    .replace(/左边/gu, '左侧').replace(/右边/gu, '右侧')
    .replace(/左墙/gu, '左侧墙').replace(/右墙/gu, '右侧墙')
    .replace(/一个(?:接|挨)一个|一连串|接连/gu, '连续')
    .replace(/顺着/gu, '沿').replace(/伸展/gu, '延伸')
    .replace(/长方形/gu, '矩形')
    .replace(/木质|木制/gu, '木').replace(/铁质|铁制/gu, '铁')
    .replace(/石质|石制/gu, '石')
    .replace(/(?:铺有|铺着|铺满|铺上|贴满|贴着|嵌着|覆盖着|覆盖了)/gu, '铺')
    .replace(/白色瓷砖|白瓷砖/gu, '白瓷砖');
  return (factualBinding ? normalized : normalized
    // Editorial recurrence is paragraph-local to this source/level. Ignore
    // its archive subject shell HERE ONLY; the strict factual/image binding
    // keeps scope, numbers and role ownership and must not reuse this alias.
    .replace(/(?:整个)?(?:该|本|此)?层级(?:内部|内|中)?/gu, '')
    .replace(/(?:无数|广阔|彼此|所有|全部|各处|四周|这里|此处|相同|一样|唯一的|除此之外|而成)/gu, ''))
    .replace(/[的了着与和都均皆也又]/gu, '');
}

// These are visible assertion roles, not a scenic whitelist. Attributes must
// modify the same physical head: "dark wall, white rail" cannot certify a
// source's "dark rail" merely because all three words occur in one clause.
const VISIBLE_HEAD = /瓷砖|门框|灯管|灯具|圆柱|扶手|台阶|拱洞|亮斑|水道|墙|顶|地面|柱|门|窗|水|桥|绳|铁环|石像|树|草|衣服|桌|椅/gu;
const PROTECTED_ATTRIBUTES = [
  { type: 'color', pattern: /蓝绿|白色|黑色|深色|浅色|蓝色|绿色|红色|黄色|灰色|青色|褐色/gu },
  { type: 'shape', pattern: /圆形|矩形|方形|球形|三角形/gu },
  { type: 'material', pattern: /金属|玻璃|塑料|混凝土|木|铁|石/gu },
  { type: 'side', pattern: /两侧|左侧|右侧/gu },
  { type: 'sequence', pattern: /连续/gu },
];

function attributePairs(normalized) {
  const heads = [...normalized.matchAll(VISIBLE_HEAD)].map((match) => ({ text: match[0], index: match.index,
    end: match.index + match[0].length }));
  const pairs = [];
  for (const attribute of PROTECTED_ATTRIBUTES) {
    for (const match of normalized.matchAll(attribute.pattern)) {
      const end = match.index + match[0].length;
      const after = heads.find((head) => head.index >= end && head.index - end <= 12);
      const gap = after ? normalized.slice(end, after.index) : '';
      const before = heads.filter((head) => head.end <= match.index).at(-1);
      // A prenominal modifier can contain other modifiers/counts, but cannot
      // cross a spatial verb, another clause or a conjunction to a new head.
      const preGapInvalid = attribute.type === 'side'
        ? /在|呈|为|延伸|里|中|旁|边|外|内|却|而|沿|向|往|从|至/u.test(gap)
        : /在|是|有|呈|为|铺|贴|映|反射|延伸|里|中|旁|边|外|内|却|而|沿|向|往|从|至/u.test(gap);
      let head = after && !preGapInvalid ? after : null;
      if (attribute.type === 'side') {
        // "左侧有露出水面的短台阶": 水 is the location inside a
        // prenominal relative clause, not the noun modified by 左侧.
        // Preserve that syntactic ownership when the author writes the
        // normal alternate order "左侧的短台阶露出水面". This does NOT
        // let "左侧水面...右侧台阶" borrow the left modifier.
        const relativeHead = heads.find((candidate) => candidate.index >= end
          && candidate.index - end <= 28
          && /^(?:有|是|可见|能看见)?(?:露出|高出|伸出|浸在|沉在|在|位于)(?:水面|水中|水下|水上|墙边|门内|门外)[\d一二两三四五六七八九十百段截级个根条道短长大小细粗露出]{0,8}$/u
            .test(normalized.slice(end, candidate.index)));
        if (relativeHead) head = relativeHead;
      }
      const postGap = before ? normalized.slice(before.end, match.index) : '';
      if (!head && before && postGap.length <= 16
        && (attribute.type === 'sequence' && !/在|有|是|呈|为|旁|边|外|内/u.test(postGap)
          || /^(?:是|呈|为|泛|泛出|泛起|有)?$/u.test(postGap))) head = before;
      pairs.push({ type: attribute.type, attribute: match[0], head: head?.text ?? null });
    }
  }
  return pairs;
}

function preservesBindingRoles(source, candidate) {
  const required = attributePairs(source);
  const offered = attributePairs(candidate);
  if (required.some((item) => item.head
    ? !offered.some((other) => other.type === item.type && other.attribute === item.attribute && other.head === item.head)
    // Unknown heads have no safe role analysis. An exact complete assertion
    // can still establish itself; isolated shared attributes cannot.
    : !candidate.includes(source))) return false;
  // Preserve a complete location assertion, including its physical subject.
  // A column's reflection in water is not the column's lower part in water.
  const position = source.match(/^(.+?)在(.+)$/u);
  if (position) {
    const subject = position[1]; const location = position[2];
    const at = candidate.indexOf(`${subject}在`);
    const inverse = candidate.indexOf(`${location}有${subject}`);
    if (at < 0 && inverse < 0 || at >= 0 && !candidate.slice(at + subject.length + 1).includes(location)) return false;
  }
  return true;
}

function sourceAssertionCandidates(value = '') {
  const input = String(value);
  const parts = [...input.matchAll(/[^。！？；，,\n]+/gu)].map((match) => ({
    raw: match[0], assertionText: match[0], start: match.index, end: match.index + match[0].length }));
  const result = [...parts];
  for (let index = 0; index < parts.length - 1; index++) {
    const left = parts[index]; const right = parts[index + 1];
    if (!/^[\s，,]+$/u.test(input.slice(left.end, right.start))
      || left.raw.length + right.raw.length > 180) continue;
    result.push({ raw: input.slice(left.start, right.end),
      assertionText: `${left.raw.trim()} ${right.raw.trim()}`, start: left.start, end: right.end });
  }
  return result;
}

function carryUniquePartSubject(source, candidate) {
  const normalized = normalizeSourceProposition(source, { factualBinding: true });
  const subject = normalized.match(/^(.{1,16}?)(?:下部|上部|顶部|底部)(?:在|是|有|呈)/u)?.[1];
  if (!subject) return candidate;
  // Only the immediately adjacent clause's unique physical subject can
  // carry over to its part. "圆柱与桌子...下半截" is ambiguous and stays
  // unestablished. Do not obtain a subject from an earlier paragraph.
  const adjacent = String(candidate).match(/^(.+?)\s+((?:其(?:的)?|它(?:的)?)?(?:下半部分|下半部|下半截|下部分|下部|上半部分|上半部|上半截|上部|顶部|底部).+)$/u);
  if (!adjacent || /和|与|以及|、|还有|另有/u.test(adjacent[1])) return candidate;
  const left = normalizeSourceProposition(adjacent[1], { factualBinding: true });
  const at = left.indexOf(subject);
  if (at < 0 || at > 12 || left.indexOf(subject, at + subject.length) >= 0) return candidate;
  const suffix = left.slice(at + subject.length);
  if (!/^(?:立|站|泡|浸|沉)?在(?:水中|水下|水面|地面|墙边|门内|门外)$/u.test(suffix)) return candidate;
  const part = adjacent[2].replace(/^(?:其(?:的)?|它(?:的)?)/u, '');
  return `${adjacent[1]} ${subject}${part}`;
}

function mereAttributeList(value) {
  if (!value.includes('、')) return false;
  // Enumeration punctuation can join subjects (墙面、柱面有亮斑), but
  // "左侧、露出水面、短台阶" is still a catalogue. A predicate embedded
  // in a listed modifier cannot supply the missing asserted subject.
  return value.split('、').every((part) => ![...part.matchAll(VISIBLE_HEAD)]
    .some((head) => CURRENT_PROPERTY_PREDICATE.test(part.slice(head.index + head[0].length)))
    && !/^(?:左侧|右侧|两侧|前方|后方)(?:是|有|可见|露出)/u.test(part));
}

function nearestSubstringDistance(source, target) {
  let previous = Array(target.length + 1).fill(0);
  for (let left = 1; left <= source.length; left++) {
    const next = [left];
    for (let right = 1; right <= target.length; right++) next[right] = Math.min(
      previous[right] + 1, next[right - 1] + 1,
      previous[right - 1] + (source[left - 1] === target[right - 1] ? 0 : 1));
    previous = next;
  }
  return Math.min(...previous);
}

export function splitSourcePropositions(facts = []) {
  const unique = new Map();
  for (const value of facts) {
    for (const sentence of String(value ?? '').match(/[^。！？；]+[。！？；]?/gu) ?? []) {
      const complete = sentence.trim();
      // A condition's consequent is not an unconditional scenic property.
      if (CONDITION.test(complete)) continue;
      for (const part of complete.split(/[，,]/u)) {
        const claim = part.trim();
        const normalized = normalizeSourceProposition(claim);
        if (normalized.length < 6 || normalized.length > 70 || !PREDICATE.test(claim)
          || CONDITION.test(claim) || NOT_CURRENT.test(claim)) continue;
        if (!unique.has(normalized)) unique.set(normalized, { text: claim, normalized });
      }
    }
  }
  return [...unique.values()];
}

/** A positive match requires the subject/property assertion, not merely the
 * object name. It is intentionally conservative about paraphrases. A false
 * negative is "not established", never permission to invent a fact. */
export function matchSourceProposition(claim, evidenceText = '', { allowFuture = false, factualBinding = false } = {}) {
  const text = typeof claim === 'string' ? claim : claim?.text ?? '';
  const normalized = normalizeSourceProposition(text, { factualBinding });
  // "长方形" -> "矩形" shortens an otherwise complete visible predicate;
  // binding still requires roles and the predicate below, never nouns alone.
  if (normalized.length < (factualBinding ? 5 : 6) || normalized.length > 100 || !PREDICATE.test(text)) return null;
  for (const supplied of sourceAssertionCandidates(evidenceText)) {
    const clause = supplied.assertionText.trim();
    if (!allowFuture && NOT_CURRENT.test(clause)) continue;
    if (factualBinding && mereAttributeList(clause)) continue;
    const candidate = normalizeSourceProposition(factualBinding
      ? carryUniquePartSubject(text, clause) : clause, { factualBinding });
    if (candidate.length < normalized.length * 0.7 || candidate.length > 220
      || !PREDICATE.test(clause) && !CURRENT_PROPERTY_PREDICATE.test(clause)) continue;
    // A negated predicate must not match an affirmative source assertion.
    if (DENIAL.test(text) !== DENIAL.test(clause)) continue;
    if (factualBinding) {
      if (UNCONFIRMED_BINDING.test(clause)
        || REPRESENTATION.test(clause) && !REPRESENTATION.test(text)
        || [...text.matchAll(DENIAL_UNITS)].length !== [...clause.matchAll(DENIAL_UNITS)].length
        || !preservesBindingRoles(normalized, candidate)) continue;
      // Local image binding is stricter than an editing diagnostic. Numeric
      // counts, exclusivity and absolute scope cannot disappear through the
      // small paraphrase distance; another object's number is not a match.
      const quantities = text.match(/\d+(?:\.\d+)?|[一二两三四五六七八九十]+(?=个|根|条|道|扇|只|张|层)/gu) ?? [];
      if (quantities.some((quantity) => !clause.includes(quantity))
        || /各(?:有|为|是|放|摆|设)/u.test(text) && !/各|分别|每侧|每边|左右都|两侧都|两边都/u.test(clause)
        || /唯一|仅有|只有/u.test(text) && !/唯一|仅有|只有/u.test(clause)
        || /所有|全部|每[一个块]/u.test(text) && !/所有|全部|每[一个块]/u.test(clause)) continue;
    }
    const allowance = normalized.length >= 12 ? Math.min(3, Math.floor(normalized.length * 0.18)) : 1;
    // Boundaries before segmentation prevent ICU's "面有" or "墙是"
    // becoming a false content anchor. We retain the original full assertion
    // and separately protect its side/quantity/property roles above.
    const lexicalAnchors = factualBinding ? [...new Set([...segmenter.segment(normalized.replace(/是|有|在|为|沿|呈|各/gu, ' '))]
      .filter(({ isWordLike, segment }) => isWordLike && !GRAMMATICAL_TERM.test(segment))
      .map(({ segment }) => normalizeSourceProposition(segment, { factualBinding: true })).filter(Boolean))] : [];
    // Adjective order and simple existence/copula paraphrases are natural.
    // ALL source-derived anchors plus an actual current property predicate
    // are required; merely naming objects is insufficient. Other new traits
    // in this clause still go through complete physical/image grounding.
    const propertyAssertion = lexicalAnchors.length >= 3 && lexicalAnchors.every((anchor) => candidate.includes(anchor))
      && CURRENT_PROPERTY_PREDICATE.test(clause);
    if (candidate.includes(normalized) || !factualBinding && nearestSubstringDistance(normalized, candidate) <= allowance || propertyAssertion) {
      return { text: supplied.raw.trim().replace(/[。！？；，,\n]+$/u, ''), normalized, distanceBudget: allowance };
    }
  }
  return null;
}

export function findSourcePropositionRestatements(narrative = '', facts = []) {
  const paragraphs = String(narrative).split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length < 4) return [];
  const repeated = splitSourcePropositions(facts).map((claim) => {
    const matches = paragraphs.map((paragraph, index) => {
      const match = matchSourceProposition(claim, paragraph);
      return match ? { index, evidence: match.text } : null;
    }).filter(Boolean);
    return { claim: claim.text, normalized: claim.normalized,
      paragraphIndices: matches.map(({ index }) => index),
      paragraphs: matches.map(({ evidence }) => evidence) };
  }).filter((item) => item.paragraphIndices.length >= 2);
  // Returning to one motif twice can acquire a new personal meaning. One
  // complete proposition explained three times, or two independently repeated
  // propositions, is actual factual rebroadcast rather than a noun quota.
  if (!repeated.some((item) => item.paragraphIndices.length >= 3) && repeated.length < 2) return [];
  return [{ code: 'semantic_fact_restatement', detector: 'source-proposition-recurrence', severity: 'high',
    message: '同一组来源断言在多个段落完整重说，提到别的材料也不能把复述算成推进；每条事实只展开一次，其余写不同的已知关系与人物处境。',
    details: repeated.slice(0, 6) }];
}
