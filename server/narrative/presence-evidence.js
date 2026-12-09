import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { currentNarrativeText, isKnowledgeRecallSentence } from './memory-marker.js';
import { buildReferentAuthority, currentSourcePresenceFacts, isReferentClassKnowledge } from './referent-authority.js';

// A noun in a capability rule is a class, not an installed instance. These
// shared referent families check actual assertions, not word frequencies or
// forbidden vocabulary. They apply equally to every level and to revisions.
const REFERENTS = [
  // Names identify concrete assertion families, not forbidden vocabulary.
  // "门厅" is a room name; it is not evidence for a door leaf or handle.
  ['门', /(?<![部专冷热入窍])门(?![厅诊类派槛道])|门(?:板|扇|把手|轴|框|缝|口)/u, undefined, true],
  ['窗', /窗(?:户|框|台|玻璃|缝)|(?<!橱)窗(?!口期)/u, undefined, true],
  ['指南针', /指南针|罗盘/u, undefined, true],
  ['定位设备', /GPS(?:定位器)?|定位器|定位仪/iu, undefined, true],
  ['无线电', /无线电(?:收发机)?|对讲机|收音机/u, undefined, true],
  ['站牌', /站牌|公交牌|电子站牌/u],
  ['围栏', /栅栏|围栏|护栏/u],
  ['花坛', /花坛|花圃/u],
  ['时钟', /挂钟|时钟|钟表|手表/u],
  ['电话', /电话机|电话|手机/u],
  ['屏幕', /屏幕|显示屏|显示器/u],
  ['相机', /摄像机|照相机|相机|摄像头/u],
  ['树木', /香樟|樟树|梧桐|槐树|松树|柳树|(?:枯|老|细|幼|大|小|棕榈|椰)树|(?:一|那|这)[棵颗株]树|树木|树叶|树根|树冠|树干|树枝/u, /树|棕榈|森林/u],
  ['草地', /草坪|草地|矮草|草丛/u],
  ['家具', /椅子|座椅|长椅|凳子|书桌|办公桌|餐桌|桌面/u],
  // A generic description of leisure or teaching facilities is not proof
  // of any particular named prop; test each independent object family.
  ['桌椅', /桌椅|桌子/u, /桌椅|桌子|书桌|办公桌|课桌|餐桌/u, true],
  ['黑板', /黑板/u, /黑板/u, true],
  ['秋千', /秋千/u, /秋千/u, true],
  ['滑梯', /滑梯/u, /滑梯/u, true],
  ['木马', /(?:旋转|摇摇)木马|木马(?!程序|病毒)/u, /木马/u, true],
  ['跷跷板', /[跷翘][跷翘]板/u, /[跷翘][跷翘]板/u, true],
  ['床铺', /床铺|床垫|床单/u],
  ['柜子', /衣柜|橱柜|储物柜|柜子/u],
  ['资料载体', /告示牌|标牌|标签|标语|告示|公告栏/u],
  ['插座', /插座|电源插口/u, /插座|电源|插口/u],
  ['沐浴露', /沐浴露/u],
  ['洗发水', /洗发水/u],
];

export function sourcePresenceEvidence(facts = []) {
  return currentSourcePresenceFacts(facts);
}

function hasPositiveMention(text, pattern) {
  return String(text).split(/[，。；]|(?:但(?:是)?|然而|却|不过)/u).some((clause) => {
    return [...clause.matchAll(new RegExp(pattern.source, `${pattern.flags.replace(/[gy]/gu, '')}g`))].some((match) => {
      const prefix = clause.slice(0, match.index);
      const wish = prefix.match(/(?:想(?:要)?|打算|准备|希望|盼望|恨不得|渴望|愿意)[^，。；]{0,16}$/u);
      const actual = prefix.match(/看见|看到|望见|看向|看着|握着|攥着|拿着|拿起|取出|掏出|安装着|扶着|扶住|贴在/u);
      // A desired object inside a noun phrase ("想摸门的私心") is not
      // an observed door. Earlier actual seeing/holding remains inspected.
      if (wish && (!actual || wish.index <= actual.index)) return false;
      return !/(?:没有|并没|没|并未|未曾|不曾|并无|未见|不见|看不到|不存在|不含|不是)[^，。；]{0,12}$/u.test(prefix)
        && !/^(?:并不|并未|不|未)(?:存在|出现)|^不存在/u.test(clause.slice(match.index + match[0].length));
    });
  });
}

const OWNED_ASSERTION = /(?:从(?:我的?|自己的?)?(?:口袋|衣袋|背包|包里|包中)|(?:我的?|自己(?:的)?)?(?:口袋|衣袋|背包)(?:里|中)|(?:我(?:的)?|自己(?:的)?)?(?:手里|手中|手心|掌心|手上)(?:的|握着|攥着|拿着)?|我(?:正|已|还|仍)?(?:握着|攥着|拿着|拿出|取出|掏出|摸出|抽出)|我(?:随身|身上|带着|带的))/u;
const OTHER_HOLDER = /(?:他|她|它|他们|她们|它们|店员|守卫|对方|男人|女人|孩子|流浪者)(?:的)?(?:口袋|衣袋|背包|手里|手中|掌心|手上)/u;
const NON_INSTANCE_CLAIM = /^(?:我)?(?:只要|要是|假设|假使|倘使|若(?!干)|希望|但愿|盼望|本想|想(?!起|到)|设想|打算|准备|恨不得|差点|险些)/u;
const ACTUAL_CLAUSE_START = /[，,](?=(?:(?:随后|于是|然后|但|而|可)(?:我)?|我)(?:伸手|抬手)?(?:拿起|取出|掏出|抽出|安装|看到|看见|望见|看向|握着|攥着|拿着|点击|点开|按下))/gu;
// A discrete deposit in a seam is a new thing, not a neutral description
// of the floor. Look for a concrete material-bearing object after an actual
// placement predicate, rather than giving the writer a list of banned nouns.
const ATTACHED_DEBRIS = /(?:接缝|缝隙|裂缝|砖缝|凹槽|孔洞)(?:里|中|内|间)?(?:还|仍|也|正|只)?(?:嵌|卡|夹|塞|留|积|粘|黏)(?:着|了|有|满)(?<object>[^，。！？；、：\s“”]{2,22}(?:碎片|碎屑|碎块|残片|残渣|渣|屑))(?=$|[，。！？；、])/gu;
const DEBRIS_MODIFIERS = /^(?:(?:一|两|几|数|多|小|少许)(?:粒|颗|片|块|堆|簇|撮|层|些|点)(?:的)?|(?:细碎|细小|零碎|细细|厚厚|薄薄|一小堆|一点点)的?)*/u;

function inspectAttachedDebris(visible, corpus) {
  const issues = [];
  for (const { text, originalText } of visible) for (const match of text.matchAll(ATTACHED_DEBRIS)) {
    const fragment = match.groups.object.replace(DEBRIS_MODIFIERS, '');
    if (fragment.length < 2 || /像|仿佛|好似|如果|或许|也许|疑似/u.test(fragment)) continue;
    const objectPattern = new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u');
    if (!hasPositiveMention(text, objectPattern) || hasPositiveMention(corpus, objectPattern)) continue;
    issues.push({ identity: `没有现场存在依据的${fragment}`, evidence: originalText || text,
      fragment, pruneMode: 'sentence' });
  }
  return issues;
}

export function findPresenceEvidenceIssues(narrative = '', card = {}) {
  const authority = buildReferentAuthority(card);
  if (!authority.enabled) return [];
  const corpus = authority.records.map(({ text }) => text).join('；');
  // Supply actual matched synonyms, not regex source strings. Projection
  // can then inspect GPS/罗盘 even if the image noun catalogue omitted them.
  const visualTerms = [...REFERENTS.flatMap(([, pattern]) => [...String(narrative)
    .matchAll(new RegExp(pattern.source, `${pattern.flags.replace(/[gy]/gu, '')}g`))].map((match) => match[0])),
  ...[...String(narrative).matchAll(ATTACHED_DEBRIS)].map(match => match[0])];
  // A wish governs its consequence, not an explicitly new completed action
  // after it. Sentence boundaries are an inspection projection only; the
  // authored paragraph and displayed text are never rewritten here.
  const inspectionText = currentNarrativeText(narrative).replace(ACTUAL_CLAUSE_START, '。');
  const visible = extractCurrentVisualEvidence(inspectionText, {
    visualTerms,
    retainOriginal: true,
  });
  const issues = inspectAttachedDebris(visible, corpus);
  for (const [name, pattern, sourcePattern = pattern, typedOnly = false] of REFERENTS) {
    // New production checks require the new source/instance contract. Tiny
    // legacy fixtures did not describe appliance parts; changing their world
    // interpretation would conflate contract migration with this repair.
    if (typedOnly && !authority.typed) continue;
    const present = hasPositiveMention(corpus, sourcePattern);
    const owned = hasPositiveMention(authority.ownedItems.join('；'), sourcePattern);
    for (const { text: assertion, originalText } of visible) {
      for (const clause of assertion.split(/[，,；;]/u)) {
        if (!hasPositiveMention(clause, pattern) || isReferentClassKnowledge(clause) || NON_INSTANCE_CLAIM.test(clause.trim())) continue;
        const held = OWNED_ASSERTION.test(clause) && !OTHER_HOLDER.test(clause);
        if (present && (!authority.typed || !held || owned)) continue;
        issues.push({ identity: `${held && authority.typed ? '没有实际库存依据' : '没有现场存在依据'}的${name}`,
          evidence: originalText || assertion, fragment: clause.match(pattern)?.[0] || name, pruneMode: 'sentence' });
      }
    }
  }
  return issues.filter((issue, index) => issues.findIndex((other) => other.identity === issue.identity
    && other.evidence === issue.evidence && other.fragment === issue.fragment) === index);
}

export function findInventoryEvidenceIssues(narrative = '', card = {}) {
  const items = card.narrativeActionAuthority?.inventoryItems;
  if (!Array.isArray(items)) return [];
  const categories = [
    [items.length > 0, /(?:口袋|背包|身上|随身)[^。；]{0,20}(?:什么也没有|什么都没有|空无一物|没有任何(?:东西|物品)|没(?:有)?带任何(?:有用的)?(?:东西|物品))/u],
    [items.some((item) => /水|饮料/u.test(item)), /(?:口袋|背包|身上|随身|我)[^。；]{0,18}(?:没有|没(?:有)?带)(?:任何|半点|一滴|一点|剩余的|可用的)?(?:水|饮水|能喝的)/u],
    [items.some((item) => /笔|刀|手电|工具|绷带/u.test(item)), /(?:口袋|背包|身上|随身|我)[^。；]{0,18}(?:没有|没(?:有)?带)(?:任何|半点|剩余的|可用的)?(?:工具|有用的东西)/u],
  ];
  const issues = [];
  for (const { text } of extractCurrentVisualEvidence(narrative, { visualTerms: ['口袋', '背包', '工具', '随身'] })) {
    for (const [hasItems, pattern] of categories) {
      const match = hasItems && text.match(pattern);
      if (match) issues.push({ identity: '正文否认实际库存', evidence: text,
        fragment: match[0], pruneMode: 'sentence' });
    }
  }
  return issues;
}

/** Explicit source invariants are two-sided constraints: permission to name
 * a persistent object is not permission to deny it. Scoped source records
 * only; inventory, capabilities, memories and optional procedures grant no
 * immutable stock. A limited search failure is not an existence denial. */
export function findSourcePresenceContradictions(narrative = '', card = {}) {
  const authority = buildReferentAuthority(card);
  const invariantRecords = authority.records.filter(({ kind, text }) => kind !== 'inventory' && kind !== 'legacy-context'
    && /总能|总是(?:有|放|摆|存在)|始终(?:有|放|摆|存在)|一直(?:有|放|摆|存在)|永远(?:有|放|摆|存在)/u.test(text));
  if (!invariantRecords.length) return [];
  const issues = [];
  for (const sentence of currentNarrativeText(narrative).match(/[^。！？；\n]+[。！？；]?/gu) ?? []) {
    if (isKnowledgeRecallSentence(sentence) || /(?:如果|假如|要是|也许|可能|担心|希望|想要|万一)/u.test(sentence)) continue;
    for (const [name, pattern, sourcePattern = pattern] of REFERENTS) {
      if (!invariantRecords.some(({ text }) => hasPositiveMention(text, sourcePattern))) continue;
      const clauses = sentence.split(/[，,]/u);
      const denial = clauses.some((clause) => {
        const match = clause.match(pattern); if (!match) return false;
        const before = clause.slice(0, match.index);
        const after = clause.slice(match.index + match[0].length);
        return /(?:没有|不存在|空无|不剩)(?:任何|一点|一瓶|一滴|半点)?$/u.test(before)
          || /^(?:也|全|全部|都|完全|根本|已经|早已)*(?:没有(?:了)?|不存在|消失了|不见了|没了)/u.test(after)
          || /别说[^，。]{0,8}$/u.test(before) && /[，,](?:就)?连[^，。]{0,24}(?:都没有|也没有|都没了)/u.test(sentence);
      });
      if (denial) issues.push({ identity: `否认来源保证存在的${name}`, evidence: sentence.trim(), fragment: name, pruneMode: 'sentence' });
    }
  }
  return issues;
}
