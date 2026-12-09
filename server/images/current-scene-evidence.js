import { projectNarrativeMemorySpans, isKnowledgeRecallSentence } from '../narrative/memory-marker.js';
import { splitAssertionClauses } from '../narrative/assertion-scope.js';
// Memories/comparisons/questions bind the cache but are not visible objects.
const REPORTED_CASE = /^(?:旧案例|旧例|旧记录|报告(?:称|中)|据(?:报告|记录|资料)|(?:某|数名|两名|部分)流浪者|流浪者称)/u;
const VISUAL = /洗手台|洗手盆|浴缸|浴盆|洗浴用品|卫生间|浴室|商店|便利店|仓库|教堂|办公室|大厅|厨房|卧室|车站|车厢|墙|门|窗|走廊|通道|管道|管线|管路|镜面|镜子|楼梯|台阶|地面|地毯|天花板|灯|光|影|水|草|建筑|房间|机器|售货机|收银机|设备|货架|柜|台面|池|砖|金属|雪|街|树|天空|扫描器|道路|铜板|轮廓|表面|材质|可见|矗立|铺着|木板|柱子|支柱|立柱|木柱|木梁|亭|栏杆|屋檐|屋顶|海|岛|沙|棕榈|山|洞穴|岩|森林|荒原|冰原|沙漠|沼泽/u;
const RETURN = /回过神|回到眼前|回到现场|眼前的|此刻的|现在的|这里的|^(?:但|而|可|然而)?(?:这里|现在|如今)|收回思绪|(?:把|将)(?:这份|那段|这些|那些)?(?:回忆|思绪)(?:压回|收起|拉回|推开)|回忆到此为止|记忆散去/u;
const UNSEEN = /(?:如果|假如|要是|若是|倘若|一旦|也许|或许|可能|万一|未必|据说|听说|口述|讲述|据.{0,12}称|文档说|平时|平日|家里|原以为|本以为|想要|想象|猜想|怀疑|打算|但愿|盼望|希望|不知|不知道|看不见|无法看清)/u;
const EVERYDAY_COMPARISON = /日常里|日常生活中|平时(?:我|在)|平常(?:我|在)|以前(?:我|在|遇到)|过去(?:我|在)|往常(?:我|在)/u;

// Unlike a clause-local tactile prediction, an outer condition, quotation,
// future plan or attributed guess still owns its following clauses. A bare
// deictic ("眼前的") inside that frame is not a return to observed reality.
const OUTER_SPECULATIVE_SCOPE = /^(?:(?:但(?:是)?|然而|不过|可是|而)?(?:如果|假如|假设|假定|要是|若是|倘若|一旦|万一|除非)|据说|听说|据[^，,。！？；]{0,16}(?:称|说|口述|讲述)|文档说|(?:我)?(?:猜(?:想|测)?|怀疑|设想|打算|计划|准备)|明天|明日|未来|将来|稍后|待会儿?|等会儿?|下一步|接下来|[“‘「『"][^”’」』"]*(?:可能|或许|也许|如果|假如|假设)|[^，,。！？；“‘「『"]{0,20}(?:说(?:道)?|问(?:道)?|喊(?:道)?|告诉我|提醒我|叮嘱我)[：:]?[“‘「『"])/u;

const VISUAL_QUOTE_PAIRS = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]);
const WRITTEN_QUOTE_PREFIX = /(?:(?:写(?:着|有|道)|刻(?:着|有)|印(?:着|有))(?:(?:[一二两三四五六七八九十\d]+)?(?:行|句|段|个)?(?:文字|字样|标语|话|字))?|(?:文字|字样|标语)(?:是|为))[：:\s]*$/u;

// A wall's inscription is a visible carrier, not an assertion that every
// noun inside its quotation exists in the room. Locate balanced quotations
// before sentence splitting so their punctuation/deictics cannot leak out.
// Unknown/unclosed quotations retain the old factual inspection, not an
// exemption. Ordinary quoted object names and spoken claims are unchanged.
function writtenVisualSentences(value) {
  const stack = []; const ranges = [];
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor--) slashes++;
    if (slashes % 2) continue;
    if (stack.length && char === stack.at(-1).close) {
      const quoted = stack.pop();
      if (!stack.length && quoted.written) ranges.push({ start: quoted.start, end: index + 1 });
      continue;
    }
    if (VISUAL_QUOTE_PAIRS.has(char)) {
      const prior = ranges.at(-1);
      const coordinated = prior && /^[，,\s]*(?:和|与|及|或|以及|、)[，,\s]*$/u.test(value.slice(prior.end, index))
        && !/[。！？；]\s*$/u.test(value.slice(prior.start + 1, prior.end - 1));
      stack.push({ start: index, close: VISUAL_QUOTE_PAIRS.get(char),
        written: !stack.length && (WRITTEN_QUOTE_PREFIX.test(value.slice(0, index)) || coordinated) });
    }
  }
  if (!ranges.length) return (value.match(/[^。！？；]+[。！？；]?/gu) ?? [])
    .map(text => ({ text, originalText: text.trim() }));
  const atStart = new Map(ranges.map(range => [range.start, range]));
  const sentences = []; let start = 0; let text = '';
  const push = end => {
    if (text.trim()) sentences.push({ text, originalText: value.slice(start, end).trim() });
    start = end; text = '';
  };
  for (let index = 0; index < value.length; index++) {
    const quoted = atStart.get(index);
    if (quoted) {
      // Keep the entire literal original for diagnostics/full-text binding;
      // only the inspection projection omits the quotation, without adding
      // replacement prose, punctuation, objects or source authority.
      if (/[。！？；]\s*$/u.test(value.slice(quoted.start + 1, quoted.end - 1))) push(quoted.end);
      index = quoted.end - 1;
      continue;
    }
    text += value[index];
    if (/[。！？；]/u.test(value[index])) push(index + 1);
  }
  push(value.length);
  return sentences;
}

function isLocalTactilePrediction(clause) {
  const match = clause.trim().match(/^([^，,。！？；：:“”‘’「」『』"]{1,30})摸上去(?:可能|或许|也许)[^，,。！？；]+[。；]?$/u);
  return Boolean(match && VISUAL.test(match[1]) && !UNSEEN.test(match[1])
    && !/[我你他她]|认为|觉得|看起来|似乎/u.test(match[1]));
}

function isIndependentTactileAssertion(clause) {
  const text = clause.trim().replace(/^(?:但(?:是)?|然而|不过|可是|而)/u, '');
  const match = text.match(/^([^，,。！？；：:“”‘’「」『』"]{1,30}?)(?:的)?(?:触感|手感|摸上去)([^，,。！？；]{1,40})[。；]?$/u);
  return Boolean(match && VISUAL.test(match[1])
    && !/^(?:和|与|跟|比|像|如同|仿佛|同样|那么|则|就)|[我你他她]/u.test(match[1])
    && !UNSEEN.test(text) && !OUTER_SPECULATIVE_SCOPE.test(text)
    && !/应该|估计|大概|想必|多半|似乎|看起来|会|[？?]/u.test(match[2]));
}

// Chinese sensory comparisons need not contain 像: “不是那种…的冷，
// 是…时/一…就…的清爽” describes an experience, not installed objects.
// Require the entire contrast sentence and a generic temporal scenario;
// a following actual assertion is not swallowed by this narrow frame.
function contrastExperienceComparison(sentence) {
  const text = sentence.trim();
  return /^(?:不是|并非)(?:那种|一种)?[^，,。！？；]{1,35}的(?:冷|凉|热|寒冷|温暖|疼痛|清爽|感觉)[，,]\s*(?:而)?是[^。！？；]{2,160}的(?:冷|凉|热|寒冷|温暖|疼痛|清爽|凉爽|感觉)[。！？；]?$/u.test(text)
    && /(?:时候|时|过后|之后|一[^，,。！？；]{1,18}就)/u.test(text)
    && !/(?:随后我|于是我|现在我|此刻我|我已经|我刚刚|眼前出现)/u.test(text);
}

const CARRIED_ONLY = /(?:手里|手中|掌心|掌中|口袋里|衣袋里|背包里|包里|衣袋中|口袋中|背包中)(?:的|那|这|仍|还)|(?:我|我的)(?:正|仍|还|紧紧|下意识)?(?:握|攥|拿着|持着)|(?:我)?(?:握|攥|拿)(?:着|紧)?(?:手电|笔记|铅笔|杏仁水)/u;
const PLACED_IN_SCENE = /(?:放在|放到|搁在|搁到|摆在|挂在|落在|躺在|留在)(?:[^。；，]{0,16})(?:台面|洗手台|地面|地上|桌|柜|架|墙|池边|浴缸)/u;
const BARE_VISUAL_HEAD = new RegExp(`^(?:${VISUAL.source})(?:面|壁|角|边缘|边沿|身|板|子)?$`, 'u');
const CURRENT_HEAD_ATTRIBUTE = /^(?:(?:此刻|现在|眼下)(?:都|均|也|仍|还)?|都|均|也|仍|还)(?:(?:很|十分|非常|显得|看起来|依旧|仍然)?(?:干净|洁净)|(?:有|没有|沾有|沾着|布满)(?:了|着)?(?:一层|厚厚的?|许多|很多|少量|一些|一点)?(?:灰尘|积灰|污渍|污垢))[。；]?$/u;

function isExplicitVisualHead(value, visualTerms) {
  const head = value.replace(/^(?:连|这|那)?(?:一|这|那)?(?:面|片|处|个|扇|座|间|条)?/u, '').trim();
  if (/^(?:物品|物件|物体|东西|表面|材质|轮廓|可见|矗立|铺着)$/u.test(head)) return false;
  return BARE_VISUAL_HEAD.test(head) || visualTerms.some(term => typeof term === 'string' && term.length >= 2 && term === head);
}

function finalObservedState(text) {
  // One subject undergoing an explicit, ordered transition is not several
  // simultaneously required palettes. Retain its subject and final state.
  return text.replace(/((?:天光|天空|灯光|光线|墙面|水面|屏幕)[^。！？；]*?)(?:先是|起初是|最初是)[^。！？；]*?(?:最后|最终)([^。！？；]+)/gu, '$1现在$2');
}

export function isSceneSettingEvidence(text = '') {
  return /^(?:这(?:里)?(?:是|是一|有)|眼前(?:是|有)|整片|这(?:座|间|条|片)|四周)|(?:房间|走廊|道路|通道|街道|水池|岛屿|海域|洞穴|森林|山脉|海|岛).{0,40}(?:主体|相连|环绕|围绕|连接|构成|呈现.*形)/u.test(text);
}

export function isFlatWaterEvidence(text = '') {
  return /(?:海面|水面|海上)[^。；]{0,16}(?:没有起伏|完全平整|没有波浪|无法激起任何波浪)|(?:平整|平展|静止无波)的?(?:海面|水面|海)/u.test(text);
}

export const WATER_SURFACE_VANTAGE_MARKER = '本轮取景边界：机位在水面以上';
const WATER_VANTAGE_SEQUENCE = /^(?:(?:随后|然后|接着|紧接着|随即|旋即|于是|转眼|转瞬|下一刻|此刻|此时|眼下|现在|但(?:是)?|而|却)\s*)+/u;
const COMPLETED_WATER_ENTRY = /^(?:(?:已经|已|刚刚|刚|又|便|就|径直|纵身|不慎|猛地|一下子|从[^。！？；，]{1,9}(?:上|边|旁|沿))\s*){0,4}(?:潜入|潜进|沉入|跃入|跃进|跳入|落入|跌入|掉进|走进|滑进|踏进|游进)(?:了|到)?(?:水下|水里|水中|水底|海水|海里|海中|海底|池水|池里|池中)/u;

/** A water surface in the text does not authorize an underwater camera.
 * Bind only an explicit, present first-person standing support in a settled
 * observation; don't infer the vantage from a level name, archive or recall. */
export function findAboveWaterVantage(narrative = '', action = '', evidence = '', { footPlacement = true } = {}) {
  if (!/^(?:原地)?(?:观察|打量|环顾|看看)/u.test(String(action).trim())
    || /(?:往前|走到|移动|下水|潜入|下潜|游向|靠近|涉水|跃入)/u.test(action)
    || !/海面|水面|海平面/u.test(evidence)) return null;
  const fragments = projectNarrativeMemorySpans(narrative).current.flatMap(span =>
    splitAssertionClauses(span.text, { omitComparisons: true }).map(({ text }) => text.trim()));
  const anchored = new Set();
  let precedingStanding = false;
  for (const fragment of fragments) {
    const continued = fragment.replace(WATER_VANTAGE_SEQUENCE, '');
    if (OUTER_SPECULATIVE_SCOPE.test(fragment) || OUTER_SPECULATIVE_SCOPE.test(continued) || UNSEEN.test(fragment)) {
      precedingStanding = false;
      continue;
    }
    // “随后我潜入了水里” ends the standing view. An omitted subject is
    // enough only for the directly following action after “我站在…”.
    // Seeing a diver, a wish, or denying a dive is not a self transition.
    if (continued.startsWith('我') ? COMPLETED_WATER_ENTRY.test(continued.slice(1))
      : precedingStanding && COMPLETED_WATER_ENTRY.test(continued)) return null;
    if (!continued) continue; // Bare “随后，” is not a new subject.
    const supportNames = '砖石路|石砖路|石板路|木板路|栈道|栈桥|桥面|码头|临水平台|岸边|岸上';
    const support = continued.match(new RegExp('^我(?:正|仍|还|刚|已经|就)?(?:站在|立在)[^。！？；，]{0,14}?('+supportNames+')(?:上|边缘)?(?:$|时$)','u'))?.[1]
      // Completed adjustment, not a road merely seen ahead or a proposed
      // move. “我把脚往…上收了收” establishes the same physical support.
      || footPlacement && continued.match(new RegExp('^我(?:把|将)(?:双脚|两脚|脚)(?:往|向)('+supportNames+')(?:上|上面)(?:收了收|挪了挪|收了回来)$','u'))?.[1];
    if (support) anchored.add(support);
    precedingStanding = Boolean(support);
  }
  if (anchored.size !== 1) return null;
  const [support] = anchored;
  const material = support.match(/^(?:砖石|石砖|石板|木板)/u)?.[0] || '';
  return { support, material };
}

export function describeObservedVisualConstraints(evidence = '') {
  const constraints = [];
  // Quiet water can still have ripples. Enforce flatness only when the
  // observed statement explicitly excludes surface relief or waves.
  if (isFlatWaterEvidence(evidence)) {
    constraints.push('所述水面静止平整，不画波浪或起伏的波纹');
  }
  if (/(?:只有|唯一)[^。；]{0,14}(?:一[棵颗株]|棕榈|植物|树木)/u.test(evidence)) {
    constraints.push('只画所述唯一植物，不添加其他树木、灌木、盆栽或花草');
  }
  return constraints.join('；');
}

// Natural photographic names, not a taxonomy exercise. This is a projection
// only; the unmodified final prose remains the review/cache authority.
export function photographicObjectNames(text = '') {
  return String(text).replace(/(?:棕榈科)?棕榈属植物/gu, '棕榈树');
}

export function extractCurrentVisualEvidence(narrative = '', { visualTerms = [], photographicOnly = false, retainOriginal = false } = {}) {
  const evidence = [];
  const scope = projectNarrativeMemorySpans(narrative);
  for (const { paragraphIndex } of scope.paragraphs) {
    // The notebook, action and visual paths share these exact authored spans.
    // Never run another broad "remembering" state machine over them. Keep
    // disjoint fragments separate so retained quotations remain literal
    // source substrings, not text silently joined across an omitted memory.
    const fragments = scope.current.filter((span) => span.paragraphIndex === paragraphIndex);
    let reporting = false;
    for (const { text: sentence, originalText } of fragments.flatMap(({ text }) => writtenVisualSentences(text))) {
      if (contrastExperienceComparison(sentence)) continue;
      // A remembered rule is indirect knowledge for this sentence only. It
      // does not hide subsequent present observations/actions in this room.
      if (isKnowledgeRecallSentence(sentence)) continue;
      if (REPORTED_CASE.test(sentence.trim())) reporting = true;
      if (/^(?:眼前|现在|此刻|这里的|我看见|我看到)/u.test(sentence.trim())) reporting = false;
      if (reporting) continue;
      let speculative = false;
      let outerSpeculative = false;
      let localTactilePrediction = false;
      let comparingPast = false;
      let explicitPhotographicHead = false;
      const kept = [];
      // Qualifiers apply from their clause onward, not backwards to an
      // already observed fact. Temporal memory scope was settled above.
      for (const { text: clause } of splitAssertionClauses(sentence, { omitComparisons: true })) {
        if (OUTER_SPECULATIVE_SCOPE.test(clause.trim())
          || speculative && /^(?:那么|那就|则)/u.test(clause.trim())) {
          speculative = true; outerSpeculative = true; localTactilePrediction = false;
        }
        if (RETURN.test(clause) && !outerSpeculative) {
          speculative = false; localTactilePrediction = false; comparingPast = false;
        }
        // A one-sentence daily-life comparison is not a multi-paragraph
        // recollection. Do not let an artificial lake in that comparison turn
        // the current sea into a city, or hide later current palm evidence.
        if (EVERYDAY_COMPARISON.test(clause)) comparingPast = true;
        if (comparingPast) continue;
        if (UNSEEN.test(clause) || /下一步|接下来|准备|打算|计划|灯会随之|[？?]/u.test(clause)) {
          localTactilePrediction = !speculative && isLocalTactilePrediction(clause);
          speculative = true;
        } else if (localTactilePrediction && !outerSpeculative && isIndependentTactileAssertion(clause)) {
          // Restore only an explicitly independent assertion; omitted
          // subjects and comparisons still inherit the earlier prediction.
          speculative = false; localTactilePrediction = false;
        }
        if (speculative) continue;
        let observed = clause.replace(/得不?$/u, '')
        .replace(/\s+/gu, ' ').trim();
        if (photographicOnly && /^我/u.test(observed)) {
          // The picture shows what I see, not me seeing/sitting/searching or
          // declining to take it. Preserve an explicit observed environmental
          // assertion and its negation; project out personal action clauses.
          const perception = observed.match(/^我(?:看见|看到|注意到|发现)(?:的是)?/u);
          const gazeTarget = observed.match(/^我(?:的)?(?:目光|视线)(?:正|仍|又)?(?:在|落在|停在|投向|转向)(.+?)(?:来回扫过|扫过|扫视|停留|徘徊|游移)?[。；]?$/u)
            || observed.match(/^我(?:正|仍|又)?(?:盯着|看着|望着|望向|注视着|注视)(.+)$/u);
          const occupiedPlace = observed.match(/^我(?:坐|站|蹲|躺)(?:着)?在(.+)$/u)
            || observed.match(/^我(?:靠着|靠在|倚着|倚在|扶着|走在|贴着)(.+)$/u);
          const relativePlace = /^我(?:的)?(?:面前|眼前|身后|脚下|头顶)/u.test(observed);
          if (perception) observed = observed.slice(perception[0].length);
          else if (gazeTarget) observed = gazeTarget[1];
          else if (occupiedPlace) observed = occupiedPlace[1];
          else if (/^我(?:把|将)/u.test(observed) && PLACED_IN_SCENE.test(observed)) observed = observed.replace(/^我(?:把|将)/u, '');
          else if (relativePlace) observed = observed.replace(/^我(?:的)?/u, '');
          else continue;
        }
        const clauseVisual = VISUAL.test(observed) || visualTerms.some((term) => typeof term === 'string' && term.length >= 2 && observed.includes(term));
        const inheritedAttribute = /^(?:先是|起初是|最初是|最后|最终|接着|呈|泛着|显得|是|为)?[^。]{0,8}(?:白色|灰白|蓝绿|紫灰|浅金|橙|黑色|半圆|圆形|方形|平整|崭新)/u.test(observed);
        // A local historical modifier may leave a bare current noun followed
        // by its own current predicate. Inherit only from that immediately
        // explicit head, not a relation, unnamed object or another predicate.
        const inheritedCurrentAttribute = explicitPhotographicHead && CURRENT_HEAD_ATTRIBUTE.test(observed);
        explicitPhotographicHead = photographicOnly && isExplicitVisualHead(observed, visualTerms);
        const mentalOnly = /自嘲|手足无措|心(?:里|底|中|神|却)|身体.{0,12}(?:发木|发麻)|^(?:我知道|我明白|我觉得|我以为|不再去想)/u.test(observed);
        // Hidden/carried player equipment binds the text, not the background
        // of a person-free photo. Explicit placements stay scene evidence;
        // environmental clauses (e.g. an illuminated wall) are kept separately.
        const carriedOnly = CARRIED_ONLY.test(observed) && !PLACED_IN_SCENE.test(observed);
        // Text-world validators need the entire asserted sentence, including
        // tactile/mental qualifiers. Only the drawing projection may remove
        // non-photographic clauses; never narrow the factual quality gate.
        if (observed && (!photographicOnly || !mentalOnly && !carriedOnly && (clauseVisual || inheritedAttribute || inheritedCurrentAttribute))) kept.push(observed);
      }
      const observed = finalObservedState(kept.join('，').replace(/[。；]$/u, ''));
      // The source contract contributes unusual original names. A fixed noun
      // list alone cannot describe all levels. Terms still need an observed
      // clause: memories, reports and imagined objects were removed above.
      const recognized = VISUAL.test(observed) || visualTerms.some((term) => typeof term === 'string' && term.length >= 2 && observed.includes(term));
      const gazeOnly = /^(?:我(?:的)?|我的)?(?:目光|视线)[^。]{0,25}(?:脚下|远处|四周|前方)[。]?$/u.test(observed)
        && !/墙|门|窗|地面|水|海|岛|树|山|机器/u.test(observed);
      if (recognized && !gazeOnly && observed.length >= 4 && !evidence.some((item) => item.text === observed)) {
        evidence.push({ paragraphIndex, text: observed,
          ...(retainOriginal ? { originalText } : {}) });
      }
    }
  }
  return evidence;
}

const CORE_OBJECTS = [
  ['洗手台', /洗手台|洗手盆|洗手池|洗脸盆|盥洗盆|台盆/u], ['浴缸', /浴缸|浴盆/u],
  ['水池', /泳池|水池/u], ['柱子', /柱子|支柱|立柱|柱体/u],
  ['楼梯', /楼梯|台阶|阶梯/u], ['机器', /机器|售货机|收银机|扫描器/u],
  ['棕榈', /棕榈|椰树/u], ['岛屿', /岛屿|小岛|海岛/u],
];

// Major current, visible anchors only. A mentioned absence, remembered rule,
// future target or stowed object is not a required photographic subject.
export function currentSceneCoreObjects(evidence = '') {
  return CORE_OBJECTS.filter(([, pattern]) => String(evidence).split(/[，。；]/u).some((clause) => {
    const match = clause.match(pattern);
    return match && !/(?:没有|未见|不见|不含|不存在|看不到|看不见|无法确认|未确认|疑似)[^，。；]{0,10}$/u.test(clause.slice(0, match.index))
      && !/^(?:未出现|不可见|不存在|不在画面)/u.test(clause.slice(match.index + match[0].length));
  })).map(([name]) => name).slice(0, 4);
}

export function selectDistributedEvidence(evidence, count = 6) {
  if (evidence.length <= count) return evidence;
  if (count <= 1) return evidence.slice(0, Math.max(0, count));
  const setting = evidence.find(({ text }) => isSceneSettingEvidence(text));
  const pool = setting ? evidence.filter((item) => item !== setting) : evidence;
  const slots = count - (setting ? 1 : 0);
  const picked = Array.from({ length: slots }, (_, index) => pool[Math.round(index * (pool.length - 1) / Math.max(1, slots - 1))]);
  return setting ? [setting, ...picked] : picked;
}

const PHOTOGRAPHIC_SUBJECTS = [
  /棕榈|椰树/u, /岛屿|小岛|海岛|座岛|形的岛/u, /海面|海水|海洋|海平面|片海/u,
  /沙砾|沙粒|沙面|沙地|沙滩/u, /山|岩石|岩壁/u,
  /草地|草丛|草坪/u, /树|森林/u, /天空|天幕|云层/u,
  /房间|大厅|卫生间|浴室|商店|仓库|教堂/u,
  /门|窗/u, /墙|天花板/u, /走廊|通道|道路|街道/u,
  /台阶|楼梯|桥|亭|平台|柱子|支柱|立柱/u, /洗手台|洗手盆/u, /浴缸|浴盆/u,
  /水池|泳池/u, /瓷砖|方砖|地毯|木板|混凝土|金属/u,
  /灯光|白光|天光|阳光|光线|照明/u, /机器|扫描器|售货机|设备/u,
];

// Distributed paragraph sampling preserves temporal coverage but can omit a
// defining subject entirely. Reserve coverage of concrete visual families
// before filling remaining slots by paragraph position. No new fact is made.
export function selectPhotographicEvidence(evidence = [], { count = 6, chars = 520 } = {}) {
  const subjectIds = (text) => PHOTOGRAPHIC_SUBJECTS.flatMap((pattern, index) => {
    const match = text.match(pattern);
    if (!match || /(?:没有|不见|未见|看不到|不存在)[^，。；]{0,10}$/u.test(text.slice(0, match.index))) return [];
    return [index];
  });
  const pool = evidence.map((item, index) => ({ ...item, index, subjects: subjectIds(item.text) }));
  const chosen = [];
  const seen = new Set();
  let used = 0;
  const add = (item) => {
    if (!item || chosen.includes(item) || chosen.length >= count || used + item.text.length > chars) return false;
    chosen.push(item); used += item.text.length;
    item.subjects.forEach((id) => seen.add(id));
    return true;
  };
  const setting = pool.filter(({ text }) => isSceneSettingEvidence(text))
    .sort((a, b) => b.subjects.length - a.subjects.length || a.index - b.index)[0];
  add(setting);
  while (chosen.length < count) {
    const ranked = pool.filter((item) => !chosen.includes(item) && used + item.text.length <= chars)
      .map((item) => ({ item, gain: item.subjects.filter((id) => !seen.has(id)).length }))
      .filter(({ gain }) => gain > 0)
      .sort((a, b) => b.gain - a.gain || a.item.index - b.item.index);
    if (!ranked.length) break;
    add(ranked[0].item);
  }
  for (const sample of selectDistributedEvidence(evidence, count)) add(pool.find((item) => item.index === evidence.indexOf(sample)));
  return chosen.map(({ index, subjects, ...item }) => item);
}
