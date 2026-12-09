import crypto from 'node:crypto';
import { hasCompleteLore, isCurrentLoreEntry, projectLoreEntries, selectLoreForTurn } from './lore-source.js';
import { partitionKnowledgeUnits, partitionKnowledgeSentences, hasLeadingKnowledgeCondition, hasCircumstantialTimeCondition, buildKnowledgeFrame, isInvariantTimeFact, isSourceBehaviorKnowledge } from './narrative/knowledge-frame.js';
import { hasNoActivationPrerequisites } from './source-unit-conditions.js';

export const SOURCE_TURN_PROJECTION_VERSION = 'source-turn-v10-narrator-and-arrival-scope';

// Writer eligibility is an explicit source role, not a keyword guess made
// after shortening. Other roles remain in the full archive and validation
// packet, but must not come back through sensory/development fallbacks.
export const SOURCE_WRITING_ELIGIBLE_ROLES = Object.freeze([
  'observation', 'known-rule', 'conditional-knowledge', 'behavior-knowledge', 'distance-knowledge', 'viewpoint-knowledge',
]);
export function isSourceWritingUnitEligible(unit, { roles = SOURCE_WRITING_ELIGIBLE_ROLES } = {}) {
  return Boolean(unit && roles.includes(unit.role));
}
export function selectSourceWritingUnits(units = [], options = {}) {
  return units.filter((unit) => isSourceWritingUnitEligible(unit, options));
}

const validationDisposition = (role, scopeBound = true) => {
  if (role === 'observation') return scopeBound ? 'current-observation' : 'unbound-source-description';
  if (role === 'known-rule') return 'known-rule-not-action';
  if (role === 'conditional-knowledge') return 'conditional-not-triggered';
  if (role === 'behavior-knowledge') return 'conditional-not-triggered';
  if (role === 'phase-knowledge') return 'phase-not-triggered';
  if (['distance-knowledge', 'viewpoint-knowledge', 'location-knowledge', 'unreached-region'].includes(role)) return 'other-place-not-current';
  if (['reported', 'uncertain-knowledge', 'perception-example', 'narrated-experience', 'historical-record',
    'expedition-episode', 'unplaced-device-knowledge', 'entity-profile'].includes(role)) return 'epistemic-not-current';
  return 'archive-only';
};

/** Full original entries and applicable units serve different purposes.
 * Keep every entry for inspection; only known current rules enter the
 * current-rule bucket. No condition/phase activation is inferred here. */
export function buildSourceValidationView(projection = {}) {
  const units = [...(projection.observations || []), ...(projection.knowledge || []), ...(projection.withheld || [])];
  const bound = projection.audit?.scopeBound === true;
  const buckets = { currentObservations: [], currentRules: [], conditionalRules: [], phaseRules: [],
    otherPlace: [], epistemic: [], archiveOnly: [], unboundDescriptions: [] };
  const bucketByDisposition = { 'current-observation': 'currentObservations', 'known-rule-not-action': 'currentRules',
    'conditional-not-triggered': 'conditionalRules', 'phase-not-triggered': 'phaseRules',
    'other-place-not-current': 'otherPlace', 'epistemic-not-current': 'epistemic',
    'unbound-source-description': 'unboundDescriptions', 'archive-only': 'archiveOnly' };
  for (const unit of units) {
    const disposition = validationDisposition(unit.role, bound);
    buckets[bucketByDisposition[disposition]].push({ ...unit, validationDisposition: disposition });
  }
  return { version: SOURCE_TURN_PROJECTION_VERSION, sourceEntries: projection.validationEntries || [], ...buckets };
}

// A catalog indexes possible places. This record binds one visit to an
// existing place; a program-selected starting place is not a wiki claim.
const INITIAL_PLACES = /房间|门厅|大厅|走廊|街道|道路|草地|草原|岛屿|海岛|海面|庭院|公园|写字楼|学校|森林|丛林|山谷|盆地|沙漠|荒漠|雪原|平原|沼泽|洞穴|矿井|仓库|车站|平台|管道|水池|泳池|海湾|沙滩|沙洲|城市/u;
const clean = (text) => String(text || '').replace(/\s+/gu, ' ').trim();
const identity = (level) => ({ levelSlug: level.slug || '', sourceUrl: level.loreSource?.url || '',
  archiveVersion: level.loreSource?.version || '', archiveHash: crypto.createHash('sha256')
    .update(JSON.stringify(level.loreSource?.entries || [])).digest('hex') });
const proof = (entry, entryIndex) => ({ entryIndex, text: entry.text });
const indexedEntries = (level) => projectLoreEntries(level.loreSource?.entries || [])
  .map((entry, entryIndex) => ({ ...entry, entryIndex }));
const sourceEntries = (level) => indexedEntries(level).filter(isCurrentLoreEntry);
const excludedSection = (entry) => entry.section?.some((name) => /入口|出口|日志|记录|访谈|行动|历史|结语|附录|基地|前哨|社区/u.test(name));
const INCIDENT_HEADING = /(?:事件|事故|事变|调查经过|发现经过|时间线)[：:]?$/u;
const DISCOVERY_HISTORY_HEADING = /^(?:发现|层级发现|发现经过|发现过程|发现史|探索史)[：:]?$/u;
const DATED_ACCOUNT = /^(?:公元)?(?:19|20)\d{2}(?:年\s*\d{1,2}月(?:\d{1,2}[日号])?|[./-]\d{1,2}[./-]\d{1,2})(?=$|[.\s，,：:。]|\d{1,2}时|的(?:事件|事故)|晚?间)/u;
const PAST_INCIDENT_LEAD = /^(?:(?:自|在)[^。！？；]{0,22}(?:事件|事故|事变)(?:发生|结束)?(?:之)?后[，,]|事后证实|(?:他们|她们|孩子们|目击者|当事人)(?:说|称|回忆|报告)(?:[：:]|昨夜|前一晚|当时|此前))/u;
// A dated dossier can mix a date, testimony, sound cues and later reports
// in adjacent entries. Treat the entire exact section as archival evidence
// before splitting predicates. A sibling section and a heading with no
// dated account keep their normal roles.
function historicalEntries(entries) {
  const sections = entries.flatMap(entry => DATED_ACCOUNT.test(entry.text) && INCIDENT_HEADING.test(entry.section?.at(-1) || '')
    ? [entry.section] : []);
  return new Set(entries.filter(entry => DATED_ACCOUNT.test(entry.text) || PAST_INCIDENT_LEAD.test(entry.text)
    || entry.section?.some(name => DISCOVERY_HISTORY_HEADING.test(name))
    || sections.some(section => section.every((name, i) => name === entry.section?.[i]))).map(entry => entry.entryIndex));
}

const ENCLOSED_PLACE = /室内|内部|房间|卧室|教室|走廊|大厅|门厅/u;
const ENCLOSED_DESCRIPTION = /^(?:(?:这些|这类|该|此)?(?:建筑物?|房屋|楼房)|(?:(?:Level\s*[\w.-]+|(?:该|本|此)?(?:子)?层级)(?:的)?\s*)?(?:房间|卧室|教室|建筑物?|收容场所)?)(?:的)?内部(?:有|拥有|存在|设置|环境|的?(?:设施|布置|装饰|陈设|结构|构造|布局|家具))/iu;
const EXTERIOR_PLACE = /(?:庭院|院落|院子|屋外|户外|室外|城市|街区|街道|道路|马路|人行道|广场|(?:建筑|楼房)(?:的)?外部)$/u;
const EXTERIOR_DESCRIPTION = /^(?:外部景观|(?:建筑|房屋|楼房)(?:的)?外部|(?:外置|外设|外有)庭院)/u;
const EXTERIOR_OVERVIEW = /^(?:Level\s*[\w.-]+|(?:该|本|此)层级)[^。！？]{0,24}(?:由|是|为|呈现为|表现为)[^。！？]{0,25}(?:高层)?(?:建筑群|楼群)[^。！？]{0,65}(?:幕墙|外墙|楼间|楼间距)/iu;
const EXPLICIT_ARRIVAL_POSITION = /(?:^|[，,；;])\s*(?<arrival>(?:流浪者|探索者|进入者|玩家)?(?:在)?(?:进入|切入|抵达)(?:该|此|本|这一)?层级(?:之后|以后|后|时)?(?:总是|始终|必定)?(?:都会|均会|会|都)?(?:出现|处于|身处|来到|抵达|位于|落入)(?:在|于)?(?<location>[\p{Script=Han}]{2,22}?))(?=$|[，,。！？；;])/u;
// Some articles name the arrival point first, then define it by apposition.
// The physical feature after it is visible nearby, not the player's footing.
const APPOSITIVE_ARRIVAL = /(?:^|[。！？])\s*在(?:(?:该|此|本|这一)层级(?:的)?)?[“"「『]?(?<location>中心|中央|核心区|入口处)[”"」』]?[，,]\s*(?:也就是|也即是|亦即|即)\s*(?:所有|全部|每位|每个|每名)(?:流浪者|探索者|进入者)(?:在)?(?:进入|切入|抵达)(?:(?:该|此|本|这一)层级|这里|此处)时(?:所)?(?:处|在)(?:的)?(?:位置|地方|地点)[，,]/u;
const ARRIVAL_SIDE_SECTION = /^(?:森林|树林|林地|间歇泉(?:区)?|温泉(?:区)?|湖泊|溪流|湿地|洞穴|地底|边界地带|动物群|生物群|动物志)$/u;
const ARRIVAL_RECURRING_DECLARATION = /^(?:偶尔(?:[，,]|[—–-]{1,2})|(?:该|此|本)?层级内(?:最为)?显著的特征是频繁喷发)/u;
const ARRIVAL_CONTACT_TRIGGER = /[，,](?=(?:任何|每个|每位|所有)(?:靠近|接近|碰触|触碰)[^。！？；]{1,26}(?:会|感到|出现))/u;
const DEVICE_NETWORK = /(?:Wi-?Fi|无线网(?:络)?)(?:的)?\s*信号[^。！？；]{0,40}(?:满格|稳定|覆盖|断开|连接|强|弱)/iu;
const GENERIC_DEVICE_TIMING = /^(?:所有|全部|一切|每个|每一只|层级内的)\s*(?:钟表|钟|计时器|仪表|时钟)[^。！？；]{0,36}(?:定格|停在|停止|指向|同一时刻)/u;
const RECURRING_UNPLACED_DEVICE = /^(?:咖啡机|饮水机|打印机|机器|仪器|机械设备|设备|系统)(?:会|每隔[^，,。！？；]{0,15}|周期性|间歇性|不时|每当)[^。！？；]{0,32}(?:重复|启动|运转|冲泡|出现|发出|停机|运行|切换|作响)/u;
const DEVICE_TRIGGER = /^(?:幕墙|玻璃|墙[面壁]|设备|机器|机械|材料)[^，,。！？；]{0,18}在[^，,。！？；]{0,12}(?:接触|触碰|触摸|按下|通电|使用|加热)[^，,。！？；]{0,16}(?:之后|以后|后|时)(?:会|将|可|能够|[，,])/u;

// An enclosing viewpoint may be independently stated between a guess and
// an exit rule. Keep that exact clause; guessing the area/discovering an
// exit is not authority to place the player outside the referenced space.
function partitionArrivalPosition(text) {
  if (/^(?:若(?!干)|假如|倘若|一旦|只有|仅当|只在|仅在|除非|如果|据(?:称|说)|当[^，,。]{0,24}(?:时|后)[，,])/u.test(text)) return [{ text }];
  const match = EXPLICIT_ARRIVAL_POSITION.exec(text);
  if (!match || !INITIAL_PLACES.test(match.groups.location) && !ENCLOSED_PLACE.test(match.groups.location)) return [{ text }];
  const start = match.index + match[0].indexOf(match.groups.arrival);
  return [{ text: text.slice(0, start).replace(/[，,；;]\s*$/u, ''), arrivalRelated: true },
    { text: match.groups.arrival, arrivalPosition: match.groups.location },
    { text: text.slice(start + match.groups.arrival.length).replace(/^[，,；;。！？]\s*/u, ''), arrivalRelated: true }].filter(piece => piece.text);
}

// First-person expedition documents contain physical observations AND old
// visits. Require both an authored account and an explicitly autobiographical
// arrival. Start only from the first terrain chapter which contains an
// independently stated local property. We do not adopt the narrator's
// inventory, plans/actions, inflected metaphors or later named encounters.
function expeditionDiary(entries) {
  const heading = /^(?:抵达|到达|初抵|初次抵达|初入|初次进入|切入|初次切入|初到(?:此地)?|初来乍到)(?:[：:]|$)/u;
  const credit = entries.some(entry => /^(?:原作者|作者|撰写)[：:]/u.test(entry.text));
  const arrival = entries.find(entry => heading.test(entry.section?.at(-1) || '')
    && /(?:^|[。！？；，,])\s*我(?:的)?(?:抵达|来到|到达|切入|醒|进入|落入)/u.test(entry.text));
  if (!credit || !arrival) return null;
  const terrain = /^(?:沼泽地?|湿地|荒原|荒地|荒漠|平原|草原|草地|沙漠|沙洲|海滩|沙滩|雪原|冰原|冰面|森林|林地|树林|峡谷|山谷|盆地|洞穴|矿洞|城市|街道|走廊|大厅|庭院|院落|水池|泳池|湖面|水面)(?:[：:]|$)/u;
  const after = entries.filter(entry => entry.entryIndex > arrival.entryIndex);
  const local = after.find(entry => terrain.test(entry.section?.at(-1) || '') && partitionKnowledgeUnits(entry.text)
    .some(unit => !hasTrigger(unit) && diaryEnvironmentPieces(unit).some(piece => piece.diaryEnvironment)));
  return { localSection: local?.section || null, localEntry: local || null };
}

function diaryEnvironmentPieces(text) {
  // Detached, physically legible clauses can still describe this scope even
  // if the parent is a witness account. Keep only contiguous source text and
  // drop a literal narrator-relative opening, never a spatial/time qualifier.
  const terrain = /^(?:(?:这|那|此|该)(?:片|条|处|间|座|个)?(?:沼泽|草地|原野|洞穴|走廊|地面|树林|森林|山谷|湖面|水面|沙地|沙滩|庭院)|(?:水面|水|淤泥|泥潭|这里的空气|空气|地面|墙面|沙地|石壁|岩石|树木|四面八方都有|四周分布着))(?=[^。！？；])/u;
  const physical = /树木|浑浊|冰冷|黏稠|粘稠|停滞|薄膜|潮湿|干燥|寂静|安静|刺鼻|湿滑|沙砾|反光|光线|砖|覆盖|铺着|分布|凸出|伸出|颜色|材质|高度|狭窄|宽阔|水温/u;
  const episodic = /[我他她您你]|觉得|以为|像是|似乎|可能|据说|象征|猜测|念头|提醒|听说|记得|只要|每(?:走|当)|若|如果|正(?:在)?(?:变|向|消失)|开始|突然|为了|需要/u;
  return (text.match(/[^。！？]+[。！？]?/gu) || [text]).map(sentence => {
    const row = sentence.trim();
    const candidate = row.replace(/^(?:在我(?:的)?周围[，,]|我(?:的)?周围的)/u, '');
    return terrain.test(candidate) && physical.test(candidate) && !episodic.test(candidate)
      && candidate.length >= 8 && candidate.length <= 120 ? { text: candidate, diaryEnvironment: true } : { text: row };
  });
}
// A roster/residence identifies where somebody lives, not that the player
// has encountered them. Scene-local accounts of appearances are unaffected.
const RESIDENCE_ROSTER = /^(?:(?:一些|部分|某些|少数)(?:[^。！？；]{0,20})?(?:居住|定居|驻扎|栖息)(?:在|于)[^。！？；]{0,36}(?:实体|人员|居民)[^。！？；]{0,12}(?:有|包括)|(?:一些|部分|某些|少数)?(?:特殊实体|实体|居民|人员)[^。！？；]{0,12}(?:居住|定居|驻扎|栖息)(?:在|于)(?:[^。！？；]{0,16})(?:总部|基地|工作室|前哨站|聚居地))/u;
const LANDMARK_CATALOGUE = /^(?:(?:Level\s*[\w.-]+|本层级|该层级|这里)\s*(?:有|分布着|包含)[^。！？]{0,30}来自[^。！？]{0,20}(?:地标|名胜)|(?:这些|上述|所列)地标(?:可以|能够|可)被识别为)/iu;
const ALTERNATE_ROUTE = /^(?:有些|一些|少数|部分|某些)(?:人行道|道路|街道|走廊|廊道|楼梯|岔道|小径)[^。！？]{0,40}(?:通向|通往|连接|抵达)/u;
const RATING_LEGEND = /^(?:(?:(?:生存难度|生存難度|等级|等級)[：:]?){1,2}|(?:少量|大量|中量|少有|极少|无|未知|不明|数量未知)(?:轻微|严重|有害|有益|无害|危险|敌对|友好){0,2}实体)[。！]?$/u;
// A cross-level comparison is not a license to copy the other level. An
// explicitly asserted, independent appearance after the comparison can be
// used verbatim, with its exact interval in the unchanged source entry.
const COMPARATIVE_APPEARANCE = /^(?:而且|且|同时)?(?:(?:该|本|此)?(?:子)?层级|这里)(?:显现|具有|呈现出?)(?:了|与)?\s*Level\s+[\w.-]+\s*(?:相同|类似)的(?:性质|特性|现象)[，,](?<appearance>(?:在视觉(?:上|中)|从外观看)[^，,。！？；]{2,60}[。！？]?)$/iu;
// A trailing comparison to a different place cannot lend current authority
// to that place, nor should it hide a complete assertion about this one.
function partitionLocalInvariantComparison(text) {
  const match = /^(?<local>[^。！？；]{6,120}?)[，,]\s*(?<comparison>(?:尽管|虽然|即使)[^。！？；]*(?:(?:其他|有些|部分|某些)(?:子)?层级|Level\s*[\w.-]+)[^。！？；]*[。！？]?)$/iu.exec(text);
  const climate = /^(?<local>(?:Level\s*[\w.-]+|(?:该|本|此|这一)层级|这里)(?:\s*的)?(?:气候|空气|环境)(?:是|保持)?[^，,。！？；]{0,16}(?:温暖|冷冽|寒冷|凉爽|干燥|湿润|潮湿)的?)[，,]\s*(?<comparison>与\s*Level\s*[\w.-]+\s*(?:相反|不同)[。！？]?)$/iu.exec(text);
  const split = match && isInvariantTimeFact(match.groups.local) && !hasTrigger(match.groups.local) ? match : climate;
  return split ? [{ text: split.groups.local }, { text: split.groups.comparison, comparison: true }] : [{ text }];
}

function partitionExplicitViewpoints(text) {
  if (hasTrigger(text)) return [text];
  const sections = [];
  for (const sentence of text.match(/[^。！？]+[。！？]?/gu) ?? [text]) {
    const part = sentence.trim();
    if (!sections.length || ENCLOSED_DESCRIPTION.test(part) || EXTERIOR_DESCRIPTION.test(part)) sections.push(part);
    else sections[sections.length - 1] += sentence;
  }
  return sections;
}
const hasTrigger = (text) => hasLeadingKnowledgeCondition(text) || hasCircumstantialTimeCondition(text);
const independentSourceMaterials = (entry) => partitionKnowledgeUnits(entry.text).flatMap((unit) => partitionKnowledgeSentences(unit))
  .filter((unit) => {
    const frame = buildKnowledgeFrame([unit]);
    return !hasTrigger(unit) && !isSourceBehaviorKnowledge(unit) && !frame.reported.length && !frame.uncertain.length
      && !RESIDENCE_ROSTER.test(unit) && !LANDMARK_CATALOGUE.test(unit) && !ALTERNATE_ROUTE.test(unit);
  });
const initialMaterial = (entry) => independentSourceMaterials(entry)[0] || '';
const depthHeading = (text) => /\d+(?:\.\d+)?\s*(?:m|米)\s*[~～至–—-]|(?:水下|海底|深水|深层|深海)/iu.test(text);
function regionNames(level) {
  const legacy = selectLoreForTurn({ ...level, sceneScope: null }).availableSections;
  const named = sourceEntries(level).flatMap((entry) => entry.section?.length > 1 ? [entry.section.at(-1)] : [])
    .filter((name) => name.length <= 32 && !/入口|出口|规则|资源|基地|组织|记录|日志|历史|风险|温度|时间|光照|声音|附录/u.test(name)
      && (depthHeading(name) || /(?:区|区域|地带|域|室|厅|庭院|街道|公园)(?:[：:].*)?$/u.test(name)));
  return [...new Set([...legacy, ...named])];
}

// A source can describe an event-triggered state across several paragraphs
// without a fresh heading. Preserve that relation; proximity in the article
// is not proof this visit has activated it. No level IDs or invented names.
export function phaseRequirements(entries) {
  const requirements = new Map();
  let active = null;
  for (const entry of entries) {
    const section = (entry.section || []).join('/');
    if (active && (section !== active.section && !section.startsWith(`${active.section}/`)
      || /^(?:返回当前描述|恢复常态|回到原先|未触发时|正常状态下)/u.test(entry.text))) active = null;
    if (active) requirements.set(entry.entryIndex, active.ref);
    const transition = /(?:当|一旦|如果|若)[^。]{0,160}(?:转动|按下|启动|激活|触发|进入|穿过)[^。]{0,100}(?:时|后)[，,][^。]{0,40}(?:一切|世界|场景|环境).{0,12}(?:变了|改变|转换|切换)/u.test(entry.text);
    if (transition) active = { section, ref: proof(entry, entry.entryIndex) };
  }
  return requirements;
}

function appearanceCandidates(entry) {
  const list = entry.text.match(/(?:生成场景|可能的?外观|场景外观|外观).{0,30}(?:包括但不限于|包括|可能是|可以是)[：:]?([^。；]{1,120})/u)?.[1] || '';
  return [...new Set(list.match(new RegExp(INITIAL_PLACES.source, 'gu')) || [])];
}

function paragraphLocation(entry) {
  const enclosure = clean(entry.text).match(/^在([^，。；]{1,24}?)(?:之内|内部|里|中)(?:坐落|分布|设有|有)/u)?.[1];
  if (enclosure) return enclosure;
  const match = clean(entry.text).match(/^([^，。；]{2,24})(?:位于|坐落在|坐落于|座落于|建在|位处)/u);
  const name = match?.[1] || '';
  // Explicit located landmarks are not global furnishings. A level-ID
  // opening and generic "房间/建筑" declarations remain general material.
  return name && !/^(?:Level|该层级|本层级|此层级|这里|房间|建筑)/iu.test(name)
    && /城|镇|街|区|塔|殿|桥|楼|亭|廊|屋|房|院|沙洲|岛屿|海湾|公园|学校/u.test(name) ? name : '';
}

// Some articles describe physical variants inline, with no regional heading.
// A generic visit to a warehouse is not a visit to one of the dry warehouses,
// and a property of flooded portions does not establish water at this spot.
const DRY_SITE_DECLARATION = /(?:少数|部分|有些|某些|若干)(?<place>仓库|房间|库房|大厅|洞穴|地窖|地下室|区域|地带)(?:是)?(?:处于|保持|呈现)干燥(?:状态)?/u;
const DRY_SITE_REFERENCE = /^(?:这些|这类|上述|少数|部分|有些|某些|若干)干燥的?(?<place>仓库|房间|库房|大厅|洞穴|地窖|地下室|区域|地带)/u;
const PARTIAL_FLOOD = /^[^。！？；]{0,20}(?:积水|污水|海水)淹没(?:了)?[^。！？；]{0,20}(?:相当)?(?:一部分|部分|少数|某些|若干)的?(?:空间|区域|地带|仓库|房间|库房|大厅)/u;
const FLOOD_REFERENT = /^(?:据悉[，,]|据称[，,])?(?:这些|这种|此处的)?(?:积水|污水)(?:之中|中|内|的|含有|水位)/u;
const SOURCE_INSCRIPTION = /(?:字迹|文字|题字|笔迹)[^。！？]{0,100}(?:以下|如下)(?:词语|字样|文字)?[：:]$/u;
const SHORT_LITERAL_LABEL = /^(?:[\p{Script=Han}\da-z]{1,12}[。！？!?]\s*){0,3}[\p{Script=Han}\da-z]{1,12}[。！？!?]?$/iu;
const FRESH_LOCAL_PREDICATE = /^(?:这里|此处|本层级|Level\b)|(?:房间|门|墙|地面|灯)[^。]{0,5}(?:有|开|铺|挂|摆|覆盖|关闭)/iu;

function localVariantEntries(entries) {
  const known = new Map(); let previous = null;
  for (const entry of entries) {
    const section = JSON.stringify(entry.section || []);
    if (previous?.section !== section || previous?.index + 1 !== entry.entryIndex) previous = null;
    const dry = (DRY_SITE_REFERENCE.exec(entry.text) || DRY_SITE_DECLARATION.exec(entry.text))?.groups.place;
    const variant = dry ? { name: `干燥${dry}`, kind: 'dry' }
      : PARTIAL_FLOOD.test(entry.text) ? { name: '积水淹没的区域', kind: 'flood' }
      : previous?.kind === 'flood' && FLOOD_REFERENT.test(entry.text) ? previous
      : previous?.quote && SHORT_LITERAL_LABEL.test(entry.text) && !FRESH_LOCAL_PREDICATE.test(entry.text) ? previous : null;
    if (!variant) { previous = null; continue; }
    known.set(entry.entryIndex, variant);
    previous = { ...variant, section, index: entry.entryIndex, quote: Boolean(variant.quote || SOURCE_INSCRIPTION.test(entry.text)) };
  }
  return known;
}

function occupiedLocalVariant(scope, variant) {
  const location = `${scope.region} ${scope.location}`.replace(/的/gu, '');
  return variant.kind === 'flood' ? /(?:积水|水淹)(?:的)?(?:区域|地带|仓库|房间|库房|大厅|空间|区)/u.test(location)
    || /(?:积水|污水|海水)淹没/u.test(location) : location.includes(variant.name);
}

// A wiki may use second-person travel prose. These are the source narrator's
// past route, choices or bodily experience, not today's program-set state.
// Retain them for inspection, without offering them as player biography.
function narratedExperience(text) {
  return /^在此之前[，,](?:你|您)(?:也许|或许|可能)/u.test(text)
    || /(?:^|[，,])你(?:决定|选择了|屈服了|本可以|突然感到|被喂给)/u.test(text)
    || /(?:^|[，,])你的(?:双腿|腹中|大脑)(?:无力|空虚|在最后|已经)/u.test(text);
}

export function createInitialSourceScope(level = {}) {
  const base = { version: 1, ...identity(level), region: '', location: '', selectionReason: 'unbound', sourceRefs: [] };
  if (!hasCompleteLore(level)) return base;
  const diary = expeditionDiary(indexedEntries(level));
  if (diary) {
    if (!diary.localEntry) return base;
    const location = diary.localSection.at(-1);
    return { ...base, region: location, location, selectionReason: 'session-choice',
      sourceRefs: [proof(diary.localEntry, diary.localEntry.entryIndex)] };
  }
  const allEntries = sourceEntries(level);
  const phases = phaseRequirements(allEntries);
  const historical = historicalEntries(allEntries);
  const entries = allEntries.filter((entry) => !excludedSection(entry) && !entry.knowledgeCondition
    && !phases.has(entry.entryIndex) && !historical.has(entry.entryIndex));
  const regions = regionNames(level);
  const declaredArrival = entries.find(entry => APPOSITIVE_ARRIVAL.test(entry.text));
  if (declaredArrival) {
    const location = APPOSITIVE_ARRIVAL.exec(declaredArrival.text).groups.location;
    const region = declaredArrival.section?.find(name => regions.includes(name)) || '';
    return { ...base, region, location, selectionReason: 'source-arrival', sourceRefs: [proof(declaredArrival, declaredArrival.entryIndex)] };
  }
  const arrivalPattern = /(?:进入|切入).{0,16}(?:层级|这里|此处)[^。]{0,20}(?:最先|最初)到达|(?:最先|最初)到达的地方/u;
  const arrival = entries.find((entry) => independentSourceMaterials(entry).some((unit) => arrivalPattern.test(unit)));
  if (arrival) {
    const region = arrival.section?.find((name) => regions.includes(name)) || '';
    const location = region || independentSourceMaterials(arrival).find((unit) => arrivalPattern.test(unit))?.match(INITIAL_PLACES)?.[0] || '';
    if (location) return { ...base, region, location, selectionReason: 'source-arrival', sourceRefs: [proof(arrival, arrival.entryIndex)] };
  }
  for (const entry of entries) {
    const position = (entry.text.match(/[^。！？]+[。！？]?/gu) || []).flatMap(partitionArrivalPosition)
      .find((part) => part.arrivalPosition)?.arrivalPosition;
    if (!position) continue;
    const region = entry.section?.find(name => regions.includes(name)) || '';
    return { ...base, region, location: position, selectionReason: 'source-arrival', sourceRefs: [proof(entry, entry.entryIndex)] };
  }
  // A surface island is a legal program starting choice; do not start a
  // visit underwater merely because the first directory heading lists depth.
  const land = entries.find((entry) => /岛屿|海岛/u.test(initialMaterial(entry)) && /海上部分|水面以上|露出水面/u.test(initialMaterial(entry)));
  if (land) {
    const location = land.text.match(/海上部分|水面以上|露出水面/u)[0];
    return { ...base, location, selectionReason: 'session-choice', sourceRefs: [proof(land, land.entryIndex)] };
  }
  const region = regions.find((name) => !depthHeading(name));
  const regional = region && entries.find((entry) => entry.section?.includes(region) && initialMaterial(entry));
  if (regional) return { ...base, region, location: region, selectionReason: 'session-choice', sourceRefs: [proof(regional, regional.entryIndex)] };
  const candidate = entries.find((entry) => appearanceCandidates(entry).length);
  if (candidate) {
    const location = appearanceCandidates(candidate)[0];
    return { ...base, location, selectionReason: 'session-choice', sourceRefs: [proof(candidate, candidate.entryIndex)],
      candidateAppearance: { value: location, sourceRef: proof(candidate, candidate.entryIndex), certainty: 'source-candidate' } };
  }
  const global = entries.find((entry) => !entry.section?.some((name) => regions.includes(name))
    && independentSourceMaterials(entry).some((unit) => INITIAL_PLACES.test(unit)));
  if (global) {
    const location = independentSourceMaterials(global).find((unit) => INITIAL_PLACES.test(unit)).match(INITIAL_PLACES)[0];
    return { ...base, location, selectionReason: 'session-choice', sourceRefs: [proof(global, global.entryIndex)] };
  }
  return base;
}

export function validateSourceScope(level = {}, scope) {
  if (!scope || scope.version !== 1 || !hasCompleteLore(level)) return false;
  const expected = identity(level);
  if (!Object.keys(expected).every((key) => scope[key] === expected[key])) return false;
  if (!['source-arrival', 'session-choice', 'settled-move', 'unbound'].includes(scope.selectionReason)) return false;
  if (!Array.isArray(scope.sourceRefs) || scope.sourceRefs.length > 8) return false;
  if (scope.candidateAppearance) {
    const candidate = level.loreSource.entries[scope.candidateAppearance.sourceRef?.entryIndex];
    if (!candidate || candidate.text !== scope.candidateAppearance.sourceRef.text
      || !appearanceCandidates(candidate).includes(scope.candidateAppearance.value)
      || scope.candidateAppearance.certainty !== 'source-candidate') return false;
  }
  if (scope.distanceSourceRef !== undefined) {
    const ref = scope.distanceSourceRef;
    const entry = level.loreSource.entries[ref?.entryIndex];
    const keys = ['entryIndex', 'text', 'charStart', 'charEnd', 'measurementStart', 'meters', 'remoteSubject'];
    if (!entry || !ref || Object.keys(ref).length !== keys.length
      || !keys.every((key) => Object.hasOwn(ref, key))
      || !scope.sourceRefs.some((parent) => parent.entryIndex === ref.entryIndex && parent.text === ref.text)
      || !remoteDistances(entry.text).some((distance) => distance.meters >= 100
        && distance.remoteSubject && scope.location.includes(distance.remoteSubject)
        && keys.every((key) => distanceProof({ ...entry, entryIndex: ref.entryIndex }, distance)[key] === ref[key]))) return false;
  }
  if (!scope.region && !scope.location) return scope.selectionReason === 'unbound';
  if (!scope.sourceRefs.length) return false;
  const diary = expeditionDiary(indexedEntries(level));
  if (diary) {
    const entry = diary.localEntry;
    const location = diary.localSection?.at(-1);
    return Boolean(entry && scope.selectionReason === 'session-choice' && scope.region === location && scope.location === location
      && scope.sourceRefs.length === 1 && scope.sourceRefs[0].entryIndex === entry.entryIndex && scope.sourceRefs[0].text === entry.text);
  }
  const entries = sourceEntries(level);
  const phases = phaseRequirements(entries);
  const historical = historicalEntries(entries);
  return scope.sourceRefs.every((ref) => {
    const entry = level.loreSource.entries[ref?.entryIndex];
    return entry && ref.text === entry.text && isCurrentLoreEntry(entry) && !phases.has(ref.entryIndex) && !historical.has(ref.entryIndex)
      && (!scope.region || entry.section?.includes(scope.region))
      && (!scope.location || scope.location === scope.region || entry.text.includes(scope.location));
  });
}

const DISTANCE_SUBJECT = new RegExp(`储藏室|储物间|补给点|屏障|围墙|山脉|建筑|高塔|城墙|柜子|箱子|货架|补给|物资|${INITIAL_PLACES.source}`, 'u');

/** Read the number BEFORE examining its location qualifier. A greedy
 * “距...number” prefix used to consume the 50 in 500, yielding zero metres.
 * Length/height of an object is not evidence that it is far away. */
function remoteDistances(value) {
  const text = String(value || '');
  const distances = [];
  for (const match of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(km|千米|公里|米|m)(?![a-z])/giu)) {
    const at = match.index;
    const sentenceStart = Math.max(...['。', '！', '？', '\n'].map((mark) => text.lastIndexOf(mark, at - 1))) + 1;
    const ending = /[。！？\n]/u.exec(text.slice(at + match[0].length));
    const sentenceEnd = ending ? at + match[0].length + ending.index + 1 : text.length;
    const prefix = text.slice(sentenceStart, at);
    const suffix = text.slice(at + match[0].length, sentenceEnd);
    const relative = /(?:距离?|相距|离)[^。；，,\d]{0,32}$/u.test(prefix)
      && !/(?:探索|探查|行走|行进|步行|前进|行驶|飞行|航行|搜索)(?:的|总)?(?:路程|距离)(?:已|曾|约|达|达到|为|长达|超过|是)*\s*$/u.test(prefix);
    const radius = /半径(?:约为|大约为|为|是|约|大约)?\s*$/u.test(prefix);
    const direction = /(?:前方|后方|左方|右方|左侧|右侧|东侧|西侧|南侧|北侧|东北|西北|东南|西南|远处|近处)(?:大约|约|仅)?\s*$/u.test(prefix);
    const offset = /^(?:之外|以外|开外|外(?!墙|壳)|处|远)/u.test(suffix);
    if (!relative && !radius && !direction && !offset) continue;
    // A subject after the measurement is the destination, not the origin
    // in “距房间500米”. For “仓库位于500米外”, read the pre-locator noun.
    const afterSubject = suffix.match(DISTANCE_SUBJECT)?.[0] || '';
    const locator = /位于|坐落在|坐落于|设在|距离?|相距|离|在/u.exec(prefix);
    const beforeSubject = locator && locator.index > 0
      ? prefix.slice(0, locator.index).match(DISTANCE_SUBJECT)?.[0] || '' : '';
    distances.push({ meters: Number(match[1]) * (/km|千米|公里/iu.test(match[2]) ? 1000 : 1),
      remoteSubject: beforeSubject || afterSubject, measurementStart: at, sentenceStart, sentenceEnd });
  }
  return distances;
}

function distanceProof(entry, distance) {
  return { ...proof(entry, entry.entryIndex), charStart: distance.sentenceStart, charEnd: distance.sentenceEnd,
    measurementStart: distance.measurementStart, meters: distance.meters, remoteSubject: distance.remoteSubject };
}

function reachedDistanceScope(scope, entry, distance, entryDistances) {
  if (!distance || distance.meters < 100 || !distance.remoteSubject
    || scope.selectionReason !== 'settled-move' || !scope.location.includes(distance.remoteSubject)) return false;
  // Same noun is not same place: reaching one warehouse must not open the
  // supplies in another source paragraph's warehouse. The existing scope
  // already carries an exact immutable entry proof, so require it here.
  if (!scope.sourceRefs.some((ref) => ref.entryIndex === entry.entryIndex && ref.text === entry.text)) return false;
  if (scope.distanceSourceRef) return Object.entries(distanceProof(entry, distance))
    .every(([key, value]) => scope.distanceSourceRef[key] === value);
  // A generic target is insufficient to select between two same-named far
  // objects within ONE entry. Keep that ambiguity as knowledge, not access.
  return entryDistances.filter((candidate) => candidate.meters >= 100
    && candidate.remoteSubject === distance.remoteSubject).length === 1;
}

export function projectSourceTurn(level = {}, requestedScope, { strictLocalVariants = false } = {}) {
  const scope = validateSourceScope(level, requestedScope) ? requestedScope : createInitialSourceScope(level);
  const observations = [], knowledge = [], withheld = [];
  const diary = expeditionDiary(indexedEntries(level));
  const entries = diary ? indexedEntries(level) : sourceEntries(level);
  const phases = phaseRequirements(entries);
  const historical = historicalEntries(entries);
  const regions = regionNames(level);
  const localVariants = strictLocalVariants ? localVariantEntries(entries) : null;
  const arrivalSection = scope.selectionReason === 'source-arrival' && entries.find(entry =>
    scope.sourceRefs.some(ref => ref.entryIndex === entry.entryIndex && ref.text === entry.text)
    && APPOSITIVE_ARRIVAL.exec(entry.text)?.groups.location === scope.location)?.section;
  const onLand = /海上部分|水面以上|露出水面/u.test(scope.location);
  const exterior = EXTERIOR_PLACE.test(scope.location);
  const enclosed = !exterior && ENCLOSED_PLACE.test(scope.location);
  for (const entry of entries) {
    if (excludedSection(entry)) continue;
    const diaryLocal = Boolean(diary?.localSection && diary.localSection.length === entry.section?.length
      && diary.localSection.every((name, index) => name === entry.section[index]) && scope.region === diary.localSection.at(-1));
    const region = diaryLocal ? scope.region : entry.section?.find((name) => regions.includes(name)) || '';
    const localVariant = localVariants?.get(entry.entryIndex);
    const locatedAt = localVariant?.name || paragraphLocation(entry);
    const entryDistances = remoteDistances(entry.text);
    let inheritedDistance = null;
    // The branch headings label other scenery or background catalogues, not
    // a sighting at the specifically documented arrival point. This extra
    // proof applies only to scopes actually made from that source clause;
    // old forest/warehouse receipts still project exactly their old sources.
    const arrivalSideMaterial = arrivalSection?.length && entry.section?.length > arrivalSection.length
      && arrivalSection.every((name, i) => entry.section[i] === name)
      && ARRIVAL_SIDE_SECTION.test(entry.section[arrivalSection.length]);
    const regionalKnowledge = region && region !== scope.region || arrivalSideMaterial;
    // An explicit interior description scopes its remaining same-paragraph
    // furnishings. A matching noun elsewhere in the level cannot relocate
    // a player from an exterior starting point into a room.
    let view = /^(?:这些|这类|该|此)(?:建筑|房屋|楼房)(?:的)?内部/u.test(entry.text)
      || exterior && ENCLOSED_DESCRIPTION.test(entry.text) ? 'enclosed' : '';
    for (const [unitIndex, unit] of partitionKnowledgeUnits(entry.text).entries()) {
      const frame = buildKnowledgeFrame([unit]);
      // Complete permission/口述 qualifiers stay attached to their props.
      const pieces = diaryLocal && !hasTrigger(unit) ? diaryEnvironmentPieces(unit) : diary ? [{ text: unit }]
        : frame.reported.length || /口述|不允许|仅能通过|未经允许/u.test(unit)
        ? [{ text: unit }] : partitionKnowledgeSentences(unit)
          .flatMap(part => exterior || enclosed ? partitionExplicitViewpoints(part) : [part])
          .flatMap(partitionLocalInvariantComparison).flatMap(part => part.comparison ? [part] : partitionArrivalPosition(part.text))
          .flatMap(part => {
            const boundary = /[，,；;](?=(?:咖啡机|饮水机|打印机|机器|仪器|机械设备|设备|系统)(?:会|每隔|周期性|间歇性|不时|每当))/u.exec(part.text);
            return boundary && GENERIC_DEVICE_TIMING.test(part.text.slice(0, boundary.index))
              ? [{ text: part.text.slice(0, boundary.index) }, { text: part.text.slice(boundary.index + 1) }] : [part];
          }).flatMap(part => {
            const boundary = arrivalSection && APPOSITIVE_ARRIVAL.test(part.text) && ARRIVAL_CONTACT_TRIGGER.exec(part.text);
            return boundary ? [{ ...part, text: part.text.slice(0, boundary.index) },
              { text: part.text.slice(boundary.index + 1), arrivalContactTrigger: true }] : [part];
          });
      for (const [sentenceIndex, piece] of pieces.entries()) {
        const text = clean(piece.text);
        if (!text) continue;
        const explicitExterior = EXTERIOR_DESCRIPTION.test(text);
        if (explicitExterior) { inheritedDistance = null; view = 'exterior'; }
        else if (exterior && ENCLOSED_DESCRIPTION.test(text)) view = 'enclosed';
        const charStart = entry.text.indexOf(text);
        const pieceDistances = entryDistances.filter((distance) => distance.measurementStart >= charStart
          && distance.measurementStart < charStart + text.length);
        // Inherit only forward, and only in the same original paragraph.
        // “500m外有仓库。货架上有水。” must retain its remote warehouse;
        // the next independent source paragraph cannot inherit that place.
        const candidates = pieceDistances.length ? pieceDistances : inheritedDistance ? [inheritedDistance] : [];
        const distanceContext = candidates.find((distance) => distance.meters >= 100
          && !reachedDistanceScope(scope, entry, distance, entryDistances)) || candidates[0] || null;
        if (pieceDistances.length) inheritedDistance = pieceDistances.at(-1);
        const distance = distanceContext?.meters ?? null;
        const remoteSubject = distanceContext?.remoteSubject || '';
        const reachedRemote = reachedDistanceScope(scope, entry, distanceContext, entryDistances);
        const remoteKnowledge = distance >= 100 && !reachedRemote;
        const distanceSourceRef = distanceContext ? distanceProof(entry, distanceContext) : null;
        const condition = entry.knowledgeCondition?.text || '';
        const factual = condition ? `${condition}${/[：:]$/u.test(condition) ? '' : '：'}${text}` : text;
        const activationRef = phases.get(entry.entryIndex);
        const record = { id: `${entry.entryIndex}:${unitIndex}:${sentenceIndex}`, text: factual,
          originalText: factual, sourceRef: { ...proof(entry, entry.entryIndex), url: level.loreSource.url,
            section: entry.section || [], charStart, charEnd: charStart + text.length },
          entryIndex: entry.entryIndex, unitIndex, sentenceIndex, region,
          location: locatedAt,
          conditions: condition || (hasTrigger(text) ? text : ''), distanceMeters: distance,
          remoteSubject, distanceScopeReached: reachedRemote,
          ...(distanceSourceRef ? { distanceSourceRef } : {}),
          ...(activationRef ? { activationRefs: [activationRef] } : {}) };
        const conditional = hasTrigger(text);
        const rule = /必须|禁止|严禁|不得|请勿|风险|危险|溺|迷失|失温|致命|伤害|受伤|任何.{0,25}失败|没有(?:任何|已知)?(?:门|楼梯|通道|实体)/u.test(text)
          || /(?:无法|不能|不可|不可能)[^。；]{0,18}(?:进入|离开|移动|行走|接近|靠近|破坏|打开|关闭|摧毁|钻开|攀爬|呼吸|食用|饮用|抵达|切入|切出|控制|改变|使用|伤害|访问|通过|触摸|触碰|穿过)/u.test(text);
        // Failure to explain an observed property limits its cause, not its
        // existence. “无法找到涟漪的原因” is not a movement/access rule.
        if (/(?:无法|不能|未能|尚未|没有人)[^。；]{0,18}(?:找到|说明|解释|确定|查明|知道)[^。；]{0,18}(?:原因|来源|成因)|(?:原因|来源|成因)[^。；]{0,12}(?:不明|未知|无法确定)/u.test(text)) {
          record.epistemicQualifier = { scope: 'cause-only', certainty: 'unknown', sourceRef: record.sourceRef };
        }
        const unknownView = /^(?:从|站在|若是沿)[^。]{0,45}(?:内部|亭内|屋内|室内|后窗)/u.test(text)
          && !scope.location.includes(text.match(/亭|屋|室/u)?.[0] || '_unreachable_');
        const underwater = onLand && /海底部分|水下|海中|水底|海洋深处/u.test(text);
        const report = buildKnowledgeFrame([text]).reported.length > 0;
        const indirect = /口述|不允许|仅能通过|未经允许/u.test(text);
        const presentation = /^(?:原作者[：:]|译者[：:]|翻译[：:]|图片版权|在此[，,].{0,15}小编|好了[，,]|以上就是|看了这么多|更多推荐|感兴趣的(?:朋友|读者)|在这种情况下[，,].{0,8}我们)/u.test(text)
          && !/必须|务必|禁止|不得|请勿|否则/u.test(text);
        const uncertain = buildKnowledgeFrame([text]).uncertain.length > 0
          || /假说|假設|有观点|有觀點|被认为|被認為|被形容为|被形容爲|暂无.{0,12}解释|意义尚不明确/u.test(text)
          || /^(?:感觉|这感觉|那感觉)像是/u.test(text);
        const behavior = isSourceBehaviorKnowledge(text);
        const perceptionList = /(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(text);
        const unplacedDevice = DEVICE_NETWORK.test(text) || GENERIC_DEVICE_TIMING.test(text) || RECURRING_UNPLACED_DEVICE.test(text);
        const medicalProcedure = /^(?:小面积|大面积|初期|少量|轻度|局部)[^，。！？；]{0,16}(?:伤势|损伤|中毒|感染|增殖|腐蚀)[^。！？；]{0,30}(?:可|能够)通过[^。！？；]{0,24}(?:注射|用药|消毒|清创|包扎)/u.test(text);
        const entityProfile = entry.section?.some(name => /^(?:关于|有关)?(?:实体|生物|居民|怪物|异常生物)(?:介绍|概况|说明|信息|列表)?$/u.test(name))
          && /^(?:一种|一类|一群|某种)(?:类人型|人形|四足|未知|特殊|常见|异常)?(?:实体|生物|怪物)|(?:流浪者|探索者)(?:注意到|发现|看见|接近)它们/u.test(text);
        if (diary && (!piece.diaryEnvironment || condition || activationRef || !diaryLocal)) withheld.push({ ...record, role: 'expedition-episode' });
        else if (!entry.section?.length && (RATING_LEGEND.test(text)
          || arrivalSection && /^(?:逃离|环境|实体)[^：:]{0,2}[：:]\s*\d+\/\d+$/u.test(text))) withheld.push({ ...record, role: 'article-presentation' });
        else if (presentation) withheld.push({ ...record, role: 'article-presentation' });
        else if (historical.has(entry.entryIndex)) withheld.push({ ...record, role: 'historical-record' });
        else if (narratedExperience(text) && !conditional) knowledge.push({ ...record, role: 'narrated-experience' });
        else if (regionalKnowledge) withheld.push({ ...record, role: 'unreached-region' });
        else if (localVariant && !occupiedLocalVariant(scope, localVariant)) knowledge.push({ ...record, role: 'location-knowledge' });
        else if (piece.arrivalContactTrigger || arrivalSection && ARRIVAL_RECURRING_DECLARATION.test(text)) {
          knowledge.push({ ...record, role: 'conditional-knowledge', conditions: text });
        }
        else if (activationRef) knowledge.push({ ...record, role: 'phase-knowledge', conditions: activationRef.text });
        else if (piece.arrivalPosition) knowledge.push({ ...record, role: 'location-knowledge' });
        else if (piece.arrivalRelated && /^(?:地[上下])?[一二三四五六七八九十\d]+楼[^。！？]{0,22}(?:通向|出口|入口)/u.test(text)
          && !scope.location.includes(text.match(/^(?:地[上下])?[一二三四五六七八九十\d]+楼/u)?.[0] || '_unplaced_')) {
          knowledge.push({ ...record, role: 'location-knowledge' });
        }
        else if (unplacedDevice) knowledge.push({ ...record, role: 'unplaced-device-knowledge' });
        else if (entityProfile) knowledge.push({ ...record, role: 'entity-profile' });
        else if (DEVICE_TRIGGER.test(text)) knowledge.push({ ...record, role: 'conditional-knowledge', conditions: text });
        else if (medicalProcedure) knowledge.push({ ...record, role: 'known-rule' });
        else if (!enclosed && view === 'enclosed' || enclosed && (view === 'exterior' || EXTERIOR_OVERVIEW.test(text))
          || piece.comparison || RESIDENCE_ROSTER.test(text) || LANDMARK_CATALOGUE.test(text) || ALTERNATE_ROUTE.test(text)
          || !localVariant && locatedAt && !scope.location.includes(locatedAt) && !scope.region.includes(locatedAt)) knowledge.push({ ...record, role: 'location-knowledge' });
        else if (perceptionList) knowledge.push({ ...record, role: 'perception-example' });
        else if (uncertain && !conditional && !rule) knowledge.push({ ...record, role: 'uncertain-knowledge' });
        else if (behavior && !conditional && !rule && !report) knowledge.push({ ...record, role: 'behavior-knowledge' });
        else if (condition || report || indirect || remoteKnowledge || unknownView || underwater || conditional || rule) {
          knowledge.push({ ...record, role: condition ? 'perception-example' : report || indirect ? 'reported'
            : remoteKnowledge ? 'distance-knowledge' : underwater || unknownView ? 'viewpoint-knowledge'
              : conditional ? 'conditional-knowledge' : 'known-rule' });
        } else {
          const appearance = charStart >= 0 && text.match(COMPARATIVE_APPEARANCE)?.groups.appearance;
          const offset = appearance ? charStart + text.lastIndexOf(appearance) : -1;
          observations.push({ ...record, role: 'observation', ...(appearance ? {
            text: appearance, originalText: appearance,
            sourceRef: { ...record.sourceRef, charStart: offset, charEnd: offset + appearance.length },
          } : {}) });
        }
      }
    }
  }
  const allUnits = [...observations, ...knowledge, ...withheld];
  // Retention is truly complete, including documentary/credits/history.
  // Their inspection value is not present-tense authority for the writer.
  const validationEntries = projectLoreEntries(level.loreSource?.entries || []).map((entry, entryIndex) => ({ ...entry, entryIndex,
    sourceRef: { ...proof(entry, entryIndex), url: level.loreSource.url, section: entry.section || [] },
    applicability: allUnits.filter((unit) => unit.entryIndex === entryIndex).map((unit) => ({
      unitId: unit.id, role: unit.role, disposition: validationDisposition(unit.role, Boolean(scope.location || scope.region)),
      charStart: unit.sourceRef.charStart, charEnd: unit.sourceRef.charEnd,
      ...(unit.conditions ? { conditions: unit.conditions } : {}),
      ...(unit.activationRefs ? { activationRefs: unit.activationRefs } : {}),
      ...(unit.distanceSourceRef ? { distanceMeters: unit.distanceMeters, remoteSubject: unit.remoteSubject,
        distanceScopeReached: unit.distanceScopeReached, distanceSourceRef: unit.distanceSourceRef } : {}),
    })),
    archiveOnly: !allUnits.some((unit) => unit.entryIndex === entryIndex),
    ...(phases.has(entryIndex) ? { activationRefs: [phases.get(entryIndex)], conditions: phases.get(entryIndex).text } : {}),
  }));
  return { scope, observations, knowledge, withheld, writingUnits: [...observations, ...knowledge], validationEntries,
    audit: { projectionVersion: SOURCE_TURN_PROJECTION_VERSION, observationCount: observations.length, knowledgeCount: knowledge.length, withheldCount: withheld.length,
      scopeValid: validateSourceScope(level, scope), scopeBound: Boolean(scope.location || scope.region), selectionReason: scope.selectionReason } };
}

/** The caller's deterministic normalization/splitting preserves origin role.
 * This is not a claim validator and never re-infers knowledge from a digest.
 * Keep originalText/conditions for full review if a writer anchor is shortened. */
function copySourceUnit(unit, changes) {
  const descriptors = Object.getOwnPropertyDescriptors(unit);
  for (const [key, value] of Object.entries(changes)) descriptors[key] = {
    value, writable: true, configurable: true, enumerable: true,
  };
  // Unknown ordinary data and qualifiers survive. Accessors are copied, not
  // evaluated: the prerequisite gate will refuse to grant current authority.
  // This does not assert that every downstream serializer accepts accessors.
  return Object.create(Object.getPrototypeOf(unit), descriptors);
}

export function mapSourceWritingUnits(units = [], transform = (text) => text) {
  return units.flatMap((unit) => {
    const mapped = transform(unit.text, unit);
    const values = Array.isArray(mapped) ? mapped : [mapped];
    return values.filter((value) => typeof value === 'string' && value.trim()).map((text, index) => copySourceUnit(unit, {
      text: text.trim(), originalText: unit.originalText || unit.text,
      parentUnitId: unit.id, derivedIndex: index,
    }));
  });
}

const writingMatchKey = (value) => String(value || '').normalize('NFKC')
  .replace(/[\s，,。！？!?；;：:”“"「」『』（）()]+/gu, '');

/** Recover lineage for a final writer fact/complete-sentence bundle using
 * the caller's SAME deterministic transform. This is not semantic truth
 * checking: unknown/paraphrased fragments do not receive a guessed role.
 * No source is eligible merely because a similar phrase is nearby. */
export function matchSourceWritingUnits(value, units = [], { transform = (text) => text } = {}) {
  const target = writingMatchKey(value);
  if (!target) return { fullyCovered: false, units: [], roles: [], eligible: false, observationOnly: false };
  const mapped = mapSourceWritingUnits(units, transform).flatMap((unit) => {
    const whole = { unit, key: writingMatchKey(unit.text) };
    // The writer's final allocation splits complete sentences, while a
    // dependent “然而…” may keep them together in the source unit. Recover
    // those literal boundaries only AFTER current-observation scope was
    // established. Never strip a condition/report/distance from its outcome,
    // and never grant arbitrary substrings or altered quantities/negations.
    if (whole.key === target) return [whole];
    const sentences = unit.text.match(/[^。！？]+[。！？]?/gu) || [];
    if (sentences.length < 2) return [whole];
    const canDerive = unit.role === 'observation' && !unit.conditions && hasNoActivationPrerequisites(unit)
      && !(unit.distanceMeters >= 100 && unit.distanceScopeReached !== true);
    return [whole, ...sentences.map((sentence, index) => ({
      unit: copySourceUnit(unit, { text: sentence.trim(), sourceSentenceIndex: index, sourceSentenceParentId: unit.id }),
      key: writingMatchKey(sentence),
      // Qualified parents can reveal an ambiguous origin but cannot provide
      // coverage for a detached outcome. Keep their parent fields intact.
      provenanceOnly: !canDerive,
    }))];
  })
    .filter(({ key }) => key).sort((a, b) => b.key.length - a.key.length);
  const covered = new Set([0]);
  const edges = [];
  for (let offset = 0; offset < target.length; offset++) {
    if (!covered.has(offset)) continue;
    for (const { key, unit, provenanceOnly } of mapped) {
      if (provenanceOnly) continue;
      if (!target.startsWith(key, offset)) continue;
      const next = offset + key.length;
      covered.add(next);
      edges.push({ start: offset, end: next, unit });
    }
  }
  const reachesEnd = new Set(covered.has(target.length) ? [target.length] : []);
  const matches = [];
  // Preserve ALL complete derivations: an observation must not erase the
  // attribution/condition of an identical reported or phase-bound clause.
  for (const { start, end, unit } of [...edges].reverse()) {
    if (!reachesEnd.has(end)) continue;
    reachesEnd.add(start);
    if (!matches.includes(unit)) matches.push(unit);
  }
  if (covered.has(target.length)) {
    const completeSentences = new Set((String(value).match(/[^。！？]+[。！？]?/gu) || []).map(writingMatchKey));
    for (const { key, unit, provenanceOnly } of mapped) {
      if (!provenanceOnly || !completeSentences.has(key)) continue;
      if (!matches.includes(unit)) matches.push(unit);
    }
  }
  const roles = [...new Set(matches.map(({ role }) => role))];
  return { fullyCovered: covered.has(target.length), units: matches, roles,
    eligible: matches.length > 0 && matches.every((unit) => isSourceWritingUnitEligible(unit)),
    observationOnly: matches.length > 0 && matches.every((unit) => unit.role === 'observation'
      && !unit.conditions && hasNoActivationPrerequisites(unit)
      && !(unit.distanceMeters >= 100 && unit.distanceScopeReached !== true)) };
}

export function settledSourceScope(level, prior, resolution = {}, canRelocate = false) {
  const scope = validateSourceScope(level, prior) ? prior : createInitialSourceScope(level);
  if (!resolution.authorized || !canRelocate) return scope;
  const target = clean(resolution.target);
  if (!target) return scope;
  const regions = regionNames(level);
  const allEntries = sourceEntries(level);
  const phases = phaseRequirements(allEntries);
  const historical = historicalEntries(allEntries);
  const targetDistances = remoteDistances(target);
  const candidates = allEntries.flatMap((entry) => {
    if (excludedSection(entry) || entry.knowledgeCondition || phases.has(entry.entryIndex) || historical.has(entry.entryIndex)) return [];
    const material = independentSourceMaterials(entry).join('');
    // A hallucination, witness account, inaccessible interior or optional
    // trigger cannot donate its place merely because the target says it.
    if (!material || /口述|不允许|未经允许|不被允许|(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(material)
      || buildKnowledgeFrame([material]).uncertain.length) return [];
    const region = entry.section?.find((name) => regions.includes(name)) || '';
    const names = [...new Set([...(region ? [region] : []), paragraphLocation(entry),
      ...(material.match(new RegExp(INITIAL_PLACES.source, 'gu')) || [])])].filter(Boolean);
    return names.filter((name) => target.includes(name)).flatMap((name) => {
      const at = target.lastIndexOf(name);
      if (/(?:不去|不往|不进|不进入|不前往|远离|避开|避让)[^，。；]{0,8}$/u.test(target.slice(0, at))) return [];
      const distances = remoteDistances(entry.text).filter((distance) => distance.meters >= 100
        && distance.remoteSubject && name.includes(distance.remoteSubject));
      const requestedDistances = targetDistances.filter((distance) => !distance.remoteSubject
        || name.includes(distance.remoteSubject));
      const selected = requestedDistances.length ? distances.filter((distance) =>
        requestedDistances.some((requested) => requested.meters === distance.meters)) : distances;
      if (requestedDistances.length && !selected.length) return [];
      // Two same-named objects cannot be selected by source order alone.
      // Retain one candidate per exact measurement; ambiguity is resolved
      // below only by a real distance-qualified target, never by extra prose.
      return (selected.length ? selected : [null]).map((distance) => ({ entry, distance,
        location: name, region: name === region ? region : region || '', at,
        // A generic local noun should retain its explicitly sourced region,
        // not jump to a different same-named hallway in another chapter.
        currentRegion: region && region === scope.region ? 1 : 0 }));
    });
  }).sort((a, b) => b.at - a.at || b.location.length - a.location.length
    || b.currentRegion - a.currentRegion || a.entry.entryIndex - b.entry.entryIndex);
  const candidateScope = ({ entry, region, location, distance }) => {
    const next = { ...scope, region, location, selectionReason: 'settled-move', sourceRefs: [proof(entry, entry.entryIndex)] };
    delete next.distanceSourceRef;
    if (distance) next.distanceSourceRef = distanceProof(entry, distance);
    return next;
  };
  const found = candidates.find((candidate) => {
    const alternatives = candidates.filter((other) => other.location === candidate.location);
    if (alternatives.some((other) => other.distance)
      && new Set(alternatives.map(({ entry, distance }) => `${entry.entryIndex}:${distance?.measurementStart ?? 'local'}`)).size > 1) return false;
    return validateSourceScope(level, candidateScope(candidate));
  });
  if (!found) return scope; // No new location can be established by wording alone.
  const next = candidateScope(found);
  delete next.candidateAppearance; // A previous local appearance is not a new-place claim.
  return next;
}
