import { activeNarrativeItems } from './action-authority.js';
import { buildKnowledgeFrame, isInvariantTimeFact, partitionKnowledgeUnits } from './knowledge-frame.js';
import { atomizeDevelopmentFacts, consolidateWritingFacts, selectDevelopmentFacts, selectRepresentativeWritingFacts, isSourceAddressOrDocumentProse, isSourceResourceConstraint, isOpenSourceAvailability } from './development-plan.js';
import { selectWritingEvidence } from './writing-evidence.js';
import { prioritizeUnprovidedMaterials, createProvidedSourceMaterial } from './provided-material.js';
import { matchSourceWritingUnits, selectSourceWritingUnits } from '../source-turn-scope.js';
import { sourceSurfaceSubjectNotes } from './material-evidence.js';
import { LIVE_CHARACTER_MEMORY_POLICY, liveCharacterMemoryPrompt } from './character-memory.js';
import { buildReferentAuthority } from './referent-authority.js';
import { collectBoundSourceClaimRecords } from './source-claim-authority.js';

const RISK_FACT = /(?:危险|风险|迷路|迷失|溺亡|溺死|致命|受伤|死亡|不得|禁止|不建议|缺少装备|没有装备)/u;
// Allocate distinct photographable surfaces/details within the bound scene.
// Do not reserve slots for material names in records of construction, tours,
// checks, mechanisms or intermittent events.
const FIRST_LOOK_SURFACES = [
  /(?:标线|划线|画线|油漆|涂料).{0,20}(?:颜色|痕迹|带|条)|(?:黄色|白色|红色|蓝色|褪色).{0,12}(?:标线|划线|画线|油漆|涂料)/u,
  /(?:路灯|街灯|荧光灯|灯管|灯具|壁灯|顶灯|天窗|窗户)[^。！？]{0,60}(?:亮|熄|关|照|透|光|反射)/u,
  /(?:混凝土|水泥|石板|砖石|瓷砖|金属|玻璃|木板|沙砾|砂石|碎石)[^。！？]{0,14}(?:人行道|地面|路面|墙面|地板|台阶|海滩|沙滩)|(?:人行道|地面|路面|墙面|地板|台阶|海滩|沙滩)[^。！？]{0,24}(?:铺|嵌|砌|覆盖|质地|粗糙|平整|光滑)/u,
  /(?:空气|环境|气候|水温|温度|海风|微风|风声)[^。！？]{0,16}(?:温暖|凉爽|寒冷|闷热|干燥|清凉|湿润|恒定|平缓|微弱)/u,
];

// A weak writer must not receive an example's invented room/objects alongside
// the actual scene. Give voice instructions without a second factual scene.
export const SCENE_PROSE_SYSTEM = '写普通人第一人称冒险小说。围绕一个关注点讲连续场面；后文承接已有认识，不重做情绪结论。句子自然准确。允许具体偏爱、抱怨、自嘲。事实据材料，想法与日常比较非事件。只输出正文。';

function distinctFacts(sceneCard) {
  const seen = new Set();
  const inventory = sceneCard?.narrativeActionAuthority?.inventoryItems;
  const noElectricalItem = Array.isArray(inventory) && !inventory.some((item) => /手电|手机|无线电|相机|电脑|仪器|设备|电筒|终端/u.test(item));
  return (sceneCard?.writingFacts ?? sceneCard?.developmentFacts ?? [])
    .map((fact) => String(fact ?? '').trim())
    .filter((fact) => {
      if (noElectricalItem && /(?:流浪者携带|机械结构).{0,10}设备/u.test(fact)) return false;
      const key = fact.replace(/[\s。！？；，,]+/gu, '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}

/** Keep the writer's packet smaller than the archive used for validation.
 * Whole historical experiments are useful knowledge, but not mandatory
 * scenery. Never truncate a rule's condition or manufacture a new fact. */
export function compileSceneWritingFacts(card = {}) {
  const sourceUnits = card.levelFacts?.writingUnits;
  const eligible = sourceUnits ? selectSourceWritingUnits(sourceUnits) : null;
  const transform = (text) => atomizeDevelopmentFacts([text]).map((atom) => atom.text);
  const safeDerived = (fact) => !sourceUnits || (() => {
    const original = matchSourceWritingUnits(fact, sourceUnits);
    if (original.fullyCovered) return original.eligible;
    const lineage = matchSourceWritingUnits(fact, sourceUnits, { transform });
    return lineage.fullyCovered && lineage.eligible;
  })();
  const completeFacts = card.levelFacts?.writingSourceFacts ?? card.levelFacts?.validationFacts ?? card.levelFacts?.allowedFacts ?? [];
  // Scope the COMPLETE units before selecting sensory sentences. Splitting
  // raw lists first detached examples from their hallucination/report/region
  // parent and silently promoted the later light/sound to today's scene.
  const scopedCompleteFacts = selectWritingEvidence(completeFacts, card, { maxFacts: Infinity }).facts.filter(safeDerived);
  const developmentFacts = (card.developmentFacts ?? []).filter(safeDerived);
  const allowedFacts = (card.levelFacts?.allowedFacts ?? []).filter(safeDerived);
  const timeInvariants = [...selectWritingEvidence(developmentFacts, card, { maxFacts: Infinity }).facts,
    ...scopedCompleteFacts]
    .filter(isInvariantTimeFact);
  const available = selectWritingEvidence([
    ...developmentFacts, ...allowedFacts, ...(eligible?.map(({ text }) => text) ?? []),
  ], card, { maxFacts: Infinity });
  const scoped = { facts: selectDevelopmentFacts(available.facts.filter(safeDerived), card.action || '', 14),
    withheld: available.withheld };
  // Unperformed conditional rules remain useful knowledge, not observations.
  // Unreached lighting/time/viewpoints do not become this visit's scenery.
  const withheldRules = scoped.withheld.filter((fact) =>
    /^(?:若|如果|假如|一旦|当)[^。]{0,180}[，,]/u.test(fact)
    && !/夜间|夜晚|白天|白日|黎明|黄昏|午夜|天黑|入夜|若是沿|从.{0,8}(?:内部|亭内|室内)向|站在.{0,12}(?:亭内|室内|屋内)/u.test(fact));
  const candidates = [...new Set([
    ...selectWritingEvidence(timeInvariants, card).facts,
    ...scoped.facts.filter(isInvariantTimeFact),
    ...scoped.facts, ...withheldRules,
  ])];
  // A mixed source paragraph can put concrete light/sound/temperature after
  // a long class rule. Reserve those complete sensory sentences from the
  // archive instead of spending all six writer slots on dormant experiments.
  const senseCandidates = scopedCompleteFacts.flatMap(partitionKnowledgeUnits).flatMap((fact) =>
    buildKnowledgeFrame([fact]).reported.length ? [] : String(fact).match(/[^。！？]+[。！？]?/gu) ?? [])
    .filter((fact) => /光照|温度(?:保持|恒定)|水温|除[^。；]{0,40}(?:声音|噪音)|阳光充足|微波|涟漪|水波(?:不再发出|几乎无声)/u.test(fact));
  const senses = selectDevelopmentFacts(atomizeDevelopmentFacts(selectWritingEvidence(senseCandidates, card).facts)
    .map(({ text }) => text)
    .filter((fact) => /光照|温度(?:保持|恒定)|水温|除[^。；]{0,40}(?:声音|噪音)|阳光充足|微波|涟漪|水波(?:不再发出|几乎无声)|表面.{0,8}轻微起伏/u.test(fact)), card.action || '', 3, { distinctFamiliesOnly: true });
  // Establish the actual chosen place before optional page-wide knowledge.
  // Keep complete observation sentences from its source paragraphs, including
  // geometry in a neighbouring sentence (e.g. OVERHEAD lines, not cables
  // invented underfoot). This is source selection, not an authored outline.
  const location = String(card.sourceScope?.location || card.levelFacts?.sourceScope?.location || '').trim();
  const localEntries = new Set(location.length >= 2 && sourceUnits
    ? sourceUnits.filter(unit => unit.role === 'observation' && unit.text.includes(location))
      .map(unit => unit.sourceRef?.entryIndex).filter(Number.isInteger) : []);
  const footing = localEntries.size ? consolidateWritingFacts(scopedCompleteFacts.filter(fact => {
    const match = matchSourceWritingUnits(fact, sourceUnits, { transform });
    return match.observationOnly && match.units.some(unit => localEntries.has(unit.sourceRef?.entryIndex));
  }), { limit: 4, maxChars: 700 }) : [];
  // The built-in look has no concrete target. Prefer visible material
  // dimensions over repeated place names, keeping each full source unit.
  const visible = card.isEntryObservation === true && location && sourceUnits
    ? selectWritingEvidence(selectSourceWritingUnits(sourceUnits, { roles: ['observation'] }).map(({ text }) => text),
      card, { maxFacts: Infinity }).facts.flatMap(fact => {
        if (fact.length > 180 || !FIRST_LOOK_SURFACES.some(pattern => pattern.test(fact)) || !safeDerived(fact)) return [];
        const lineage = matchSourceWritingUnits(fact, sourceUnits, { transform });
        return lineage.observationOnly ? [{ fact,
          inLocalEntry: lineage.units.some(unit => localEntries.has(unit.sourceRef?.entryIndex)) }] : [];
      }) : [];
  const concrete = FIRST_LOOK_SURFACES.flatMap(pattern => {
    const matches = visible.filter(({ fact }) => pattern.test(fact));
    const chosen = matches.find(({ inLocalEntry }) => inLocalEntry) || matches[0];
    return chosen ? [chosen.fact] : [];
  });
  const prioritized = [...new Set([...candidates.filter(isInvariantTimeFact), ...concrete, ...footing, ...senses, ...candidates])];
  const activeItems = (card.narrativeActionAuthority?.activeItems ?? []).join(' ');
  const current = [];
  const reported = [];
  for (const fact of prioritized) {
    // Archive advice without a concrete hazard has no photographic or scene
    // predicate. It crowded out actual light/sound facts and became a sign
    // or system notification in the weak model's length-expansion response.
    if (/请做好求生准备|建议流浪者时刻注意心理状况/u.test(fact)) continue;
    if (/(?:结构|景观|现象|分布|构造|布置|形态|布局|状况)(?:通常|一般|往往)?(?:呈现[为出]|如下|包括)[。！？：:]?$/u.test(fact)) continue;
    if (!activeItems && /^(?:对于|对)(?:观测|拍摄|录像|摄影|通讯)设备/u.test(fact)) continue;
    if (/暂无已知的边界|^(?:推测|据推测|猜测).*(?:无限大|不存在.*空间)/u.test(fact)) continue; // Lack of knowledge is not visible geography.
    if (/流浪者携带|机械结构.{0,10}设备/u.test(fact) && !activeItems) continue;
    if (!activeItems && /任何生物以及切入时所携带物品|经简单检验，植物本身并无毒性/u.test(fact)) continue;
    if (buildKnowledgeFrame([fact]).reported.length) { reported.push(fact); continue; }
    current.push(fact);
  }
  // De-duplicate AFTER every sensory/invariant priority has been applied.
  // Cutting at eight strings before semantic allocation let three versions
  // of one ripple crowd out stairs, room connections and other fresh facts.
  const representatives = selectRepresentativeWritingFacts(current.flatMap((value) =>
    value.match(/[^。！？]+[。！？]?/gu) ?? [value]), {
    sourceRoleForFact: sourceUnits ? (fact) => matchSourceWritingUnits(fact, sourceUnits, {
      transform: (value) => atomizeDevelopmentFacts([value]).map(({ text }) => text),
    }).roles : null,
  });
  const consolidated = consolidateWritingFacts(representatives.filter(safeDerived), { limit: Infinity, maxChars: Infinity });
  const rotated = prioritizeUnprovidedMaterials(consolidated,
    card.materialSourceIdentity ?? card, card.sourceMaterialHistory ?? []);
  const packet = consolidateWritingFacts(rotated, { limit: 8, maxChars: 1300 });
  if (packet.length < 4) {
    const oneCase = reported.find((fact) => packet.join('').length + fact.length <= 1300);
    if (oneCase) packet.push(oneCase);
  }
  return packet;
}

/** Allocate source facts once. The first block gets the scene's physical
 * foothold; consequences and hazards are saved for the second block. */
export function splitSceneBlockFacts(sceneCard = {}) {
  const facts = distinctFacts(sceneCard);
  const firstCount = Math.ceil(facts.length / 2);
  const firstFacts = facts.filter((fact) => !RISK_FACT.test(fact)).slice(0, firstCount);
  for (const fact of facts) {
    if (firstFacts.length >= firstCount) break;
    if (!firstFacts.includes(fact)) firstFacts.push(fact);
  }
  return { firstFacts, secondFacts: facts.filter((fact) => !firstFacts.includes(fact)) };
}

/** Keep every authored character. Extra model paragraphs join the third;
 * short results remain short so the caller can reject them explicitly. */
export function normalizeSceneBlockParagraphs(value) {
  const source = Array.isArray(value) ? value
    : Array.isArray(value?.paragraphs) ? value.paragraphs
      : typeof value?.narrative === 'string' || typeof value === 'string'
        ? String(value?.narrative ?? value).split(/\n\s*\n+/u) : [];
  const paragraphs = source.map((part) => String(part ?? '').trim()).filter(Boolean);
  return paragraphs.length > 3
    ? [paragraphs[0], paragraphs[1], paragraphs.slice(2).join('')]
    : paragraphs;
}

function lastSceneClue(value) {
  const paragraphs = normalizeSceneBlockParagraphs(value);
  const last = paragraphs.at(-1) ?? '';
  const sentences = last.match(/[^。！？]+[。！？]?/gu) ?? [last];
  const clue = sentences.slice(-2).join('').trim();
  return clue.length <= 180 ? clue : clue.slice(-180);
}

function line(label, value) {
  return value ? `${label}：${String(value).trim()}\n` : '';
}

// A level's inventory of possible landscapes is not a report from the
// player's current viewpoint, even if it has an observation source role.
const LEVEL_OVERVIEW = /^(?:Level\s*[\w.-]+|(?:该|本|此|整个)?层级)(?:是(?:一个|一处|一片|一座)|主要由|[^，。！？；]{0,20}(?:景观|地貌|地理环境|地形)[^。！？；]{0,14}(?:囊括|分布|包括|构成|缺乏))/iu;

function factSourceProofKey(unit) {
  const ref = unit.sourceRef;
  return JSON.stringify([unit.unitId ?? unit.id, ref?.url, ref?.entryIndex,
    ref?.charStart, ref?.charEnd, ref?.text, String(unit.originalText || unit.text || '').trim()]);
}

function factRows(facts, card = {}, { distinguishObservations = false } = {}) {
  const subjects = sourceSurfaceSubjectNotes(facts, card);
  const known = new Set((card.levelFacts?.knowledgeFacts ?? []).flatMap((entry) =>
    createProvidedSourceMaterial(card.materialSourceIdentity ?? {}, [entry.text]).factDigests));
  const bound = distinguishObservations && card.levelFacts?.validationSourceRecords?.length
    ? collectBoundSourceClaimRecords(card) : null;
  const currentProofs = new Set(bound?.typed ? bound.records.filter(({ role }) => role === 'observation')
    .map(factSourceProofKey) : []);
  const isBoundObservation = lineage => lineage?.fullyCovered === true && lineage.observationOnly
    && lineage.units.length > 0 && lineage.units.every(unit => currentProofs.has(factSourceProofKey(unit)));
  return facts.map((fact, index) => {
    const frame = buildKnowledgeFrame([fact]);
    let lineage = card.levelFacts?.writingUnits ? matchSourceWritingUnits(fact,
      card.levelFacts.writingUnits, { transform: (value) => atomizeDevelopmentFacts([value]).map(({ text }) => text) }) : null;
    if (currentProofs.size && lineage && !lineage.fullyCovered) {
      // The development selector can omit a complete short statement. Its
      // exact original sentence can still prove a bound current observation.
      // This does not repair a failed qualifier on a mapped derivation.
      const literal = matchSourceWritingUnits(fact, card.levelFacts.writingUnits);
      if (isBoundObservation(literal)) lineage = literal;
    }
    const overview = LEVEL_OVERVIEW.test(fact.trim());
    const kind = lineage && (!lineage.fullyCovered || !lineage.observationOnly)
      ? '层级知识，不是本轮正在发生；保留条件与距离'
      : frame.reported.length ? '旧案例，不在现场'
      : isOpenSourceAvailability(fact) ? '现场可用物'
      : isSourceResourceConstraint(fact) ? '已知资源限制，不是新增危险'
      : createProvidedSourceMaterial(card.materialSourceIdentity ?? {}, [fact]).factDigests.some((id) => known.has(id))
        ? '层级知识，不是本轮正在发生；保留条件与距离'
      : frame.conditional.length || frame.knownRules.length || /任何试图|尝试.{0,20}失败|流浪者携带|机械结构设备/u.test(fact) ? '规则知识，条件未结算不发生'
        : frame.uncertain.length || /往往|通常/u.test(fact) ? '有限定的描述，保留原限定' : overview ? '层级概况' : '环境描述';
    // The source-role label is not itself permission: all derivations must
    // carry an exact bound current observation proof. This is presentation
    // only; raw facts, stored coverage and final review remain untouched.
    const directObservation = ['环境描述', '现场可用物', '有限定的描述，保留原限定'].includes(kind) && !overview
      && !isSourceAddressOrDocumentProse(fact) && isBoundObservation(lineage);
    const inactive = lineage?.fullyCovered === true && lineage.units.length > 0 && lineage.roles.every(role =>
      ['conditional-knowledge', 'behavior-knowledge', 'phase-knowledge', 'distance-knowledge', 'viewpoint-knowledge'].includes(role));
    return { row: `${index + 1}. [${kind}${subjects[index] ? `；${subjects[index]}` : ''}] ${fact}`, directObservation, inactive };
  });
}

function factLines(facts, card = {}) {
  return facts.length ? factRows(facts, card).map(({ row }) => row).join('\n') : '无新增层级事实；只沿用已发生的结果和前半场面。';
}

// A source can file a whole paragraph under “environment” while describing
// something that requires a later operation. The writer sees only an exact,
// independent observation prefix. Keep the full source and its conditions for
// the archive, action resolution and the final independent review.
const NONCURRENT_WRITER_HEAD = /^(?:(?:但|然而|不过|同时|此外)[，,]?\s*)?(?:若(?!干)|如果|一旦|当(?:你|流浪者|探索者|玩家)?(?:行走|走到|触摸|碰触|接触|操作|按下|打开|使用)|(?:通过|根据|据)(?:流浪者|探索者|前人|旅人)[^。！？]{0,24}(?:记录|记载|报告)|[^，。！？]{0,22}(?:交互|互动)(?:行为)?(?:无法|不能|不会|没有)|[^，。！？]{0,20}行为[^，。！？]{0,10}(?:尚|暂)未(?:得出|归纳).{0,12}规律)/u;
const NONCURRENT_WRITER_TAIL = /[，,；;](?=(?:但|然而|不过)(?:若(?!干)|如果|一旦|随着(?:你|流浪者|探索者|玩家)[^，。！？]{0,32}(?:走|行进|移动|深入)[^，。！？]{0,20}(?:后|时))|(?:可|可以|能够)被?(?:碰触|触碰|触摸|捧起|拿取|拾取|移动|打开|启动)[。！？]?$)/u;
// A tool-range or connectivity rule is not a passive scene beat. Keep it
// in the complete materials and review sources, but do not cue pretending
// to operate a held/unavailable tool in a plain observation turn.
const PASSIVE_MEASUREMENT = /(?:发光|照明)工具[^。！？；]{0,60}(?:可见度|能见度|照(?:射|亮)(?:的)?范围)|(?:Wi-?Fi|无线网(?:络)?)(?:的)?\s*信号[^。！？；]{0,42}(?:满格|稳定|断续|连接|取得联系|覆盖|强|弱)/iu;
const UNTRIGGERED_TREATMENT = /(?:可|能够)通过[^。！？；]{0,24}(?:注射|用药|消毒|清创|包扎)/u;

function observationWriterFact(fact, directObservation) {
  if (NONCURRENT_WRITER_HEAD.test(fact.trim())) return '';
  if (!directObservation) return fact;
  const cut = fact.search(NONCURRENT_WRITER_TAIL);
  if (cut < 0) return fact;
  const prefix = fact.slice(0, cut).trim();
  if (prefix.length < 8 || !buildKnowledgeFrame([prefix]).environment.length
    || /(?:只有|仅|若|如果|当|除非|并非|不一定|说不定)\s*$/u.test(prefix)) return fact;
  return prefix;
}

function memoryCue(sceneCard) {
  return String(sceneCard?.protagonist?.memoryCue ?? '')
    .replace(/^记忆底稿[：:]?/u, '')
    .replace(/；(?:只取(?:其中)?(?:这个|一个)?细节(?:自行成句|成句)?|只用这些细节成段)$/u, '')
    .trim();
}

function involvedItemsLine(card) {
  const inventory = card.narrativeActionAuthority?.inventoryItems;
  const active = activeNarrativeItems(card);
  // Unknown involvement is not an empty inventory. Keep unused possessions
  // on the server; neither disclose the whole bag nor give the writer a
  // repeated "did not take/use" thought to expand into fictional restraint.
  if (active === null) return Array.isArray(inventory) ? '涉及物品：未明确。\n' : '';
  const received = Array.isArray(card.narrativeActionAuthority?.receivedItems)
    ? card.narrativeActionAuthority.receivedItems : [];
  const items = [...new Set([...active, ...received].filter((item) => typeof item === 'string' && item.trim()))];
  return items.length ? `涉及物品：${items.join('、')}。\n` : '';
}

function sceneRangeOnly(scope) {
  return scope?.selectionReason === 'session-choice'
    || Boolean(scope?.region && (!scope.location || scope.location === scope.region));
}

function writerPositionLine(card) {
  const scope = card.sourceScope;
  const place = scope?.location || scope?.region;
  // The first place-name match in a source paragraph selects a scene, not
  // what the player's feet are on. An old anchor is not a new settlement.
  if (place) return line(sceneRangeOnly(scope) ? '场景范围' : '当前位置', `${place}。`);
  if (card.entryPosition) return line('入场范围', `${card.entryPosition}。`);
  return card.previousPosition ? line('上一处位置', `${card.previousPosition}。`) : '';
}

function singleSceneActionData(card) {
  const resolution = card.actionResolution;
  const target = String(resolution?.target ?? '').trim();
  const dimension = String(resolution?.observationDimension ?? '').trim();
  const genericObservation = resolution?.authorized === true && resolution.actionKind === 'observe' && target
    && String(card.result ?? '').trim().replace(/[。]+$/u, '')
      === `已看清${target}${dimension ? `的${dimension}` : '当前显露的样貌'}`;
  // This is positive occurrence data, not a second permissions prompt.
  // The central system layer owns permissions for every writer and editor.
  // Only the resolver's exact authorized no-discovery template is redundant.
  // Qualified discoveries, failed actions and unknown results stay literal;
  // the complete card is never modified by this writer-only projection.
  return `本次已发生：\n行动：${card.action || '未给定'}。\n`
    + (genericObservation ? '' : `结果：${card.result || '未确认'}。\n`)
    + writerPositionLine(card) + involvedItemsLine(card);
}

function writerContext(value, card) {
  const content = String(value ?? '').trim();
  return card.isFirstEntry === true && /^切入刚刚结束[。]?$/u.test(content) ? '' : content;
}

function writerContinuity(value) {
  const content = String(value ?? '').trim();
  return /^(?:无|没有变化|暂无)[。]?$/u.test(content) ? '' : content;
}

function salientBodyCondition(card) {
  // Missing/malformed condition is unknown, not health or a stringified
  // symptom. Keep positive existing burdens; filtered reassurance is not a
  // license for the writer to invent new ones from the level's resources.
  const condition = typeof card.protagonist?.condition === 'string' ? card.protagonist.condition : '';
  return condition.split('；').filter((part) =>
    !/^(?:没有已确认的重伤|体力仍能支撑谨慎行动|暂时没有强烈口渴)$/u.test(part.trim())).join('；');
}

// Fact allocation prevents repetition, but must never withhold a world's
// immutable constraints from either half of a chapter (e.g. a waveless sea).
export function sceneInvariantFacts(sceneCard = {}) {
  const units = sceneCard.levelFacts?.writingUnits;
  const invariantSource = units ? selectSourceWritingUnits(units).map(({ text }) => text)
    : sceneCard.levelFacts?.validationFacts ?? sceneCard.levelFacts?.allowedFacts ?? [];
  return [...new Set(selectWritingEvidence(invariantSource
    , sceneCard, { maxFacts: Infinity }).facts)]
    .filter((fact) => !isSourceAddressOrDocumentProse(fact)
      && !buildKnowledgeFrame([fact]).reported.length
      && !buildKnowledgeFrame([fact]).uncertain.length
      && /始终|永远|永不|恒定|无论|任何.{0,35}(?:无法|不会|失败)|不能被|无法被|总处于|不会随时间|除[^。；]{0,40}(?:声|噪音)|温度保持|不吸收与反射/u.test(fact))
    .sort((a, b) => Number(/永远|总处于|温度保持|不吸收与反射|除[^。；]{0,40}(?:声|噪音)/u.test(b))
      - Number(/永远|总处于|温度保持|不吸收与反射|除[^。；]{0,40}(?:声|噪音)/u.test(a)))
    .slice(0, 6);
}

const materialFactKey = value => String(value ?? '').normalize('NFKC').replace(/[\s。！？；，,]+/gu, '');

// A focus only changes presentation, never source/action authority. Require
// an actual source identity and current, source-bound scene before matching
// the server's settled target or complete source statements. Unknown or
// cross-source pointers leave the entire fact packet unranked.
function singleSceneFactFocus(card, facts) {
  const none = { relevantFactIndices: [], focusEvidence: [] };
  if (card.actionResolution?.authorized !== true) return none;
  const scope = card.sourceScope || card.levelFacts?.sourceScope;
  const identity = card.materialSourceIdentity || {};
  const source = { levelSlug: card.levelSlug || identity.levelSlug || scope?.levelSlug,
    sourceUrl: identity.sourceUrl || scope?.sourceUrl,
    sourceVersion: identity.sourceVersion || scope?.archiveVersion };
  if (!source.levelSlug || !source.sourceUrl || !source.sourceVersion
    || identity.levelSlug && identity.levelSlug !== source.levelSlug
    || scope?.levelSlug && scope.levelSlug !== source.levelSlug
    || scope?.sourceUrl && scope.sourceUrl !== source.sourceUrl
    || scope?.archiveVersion && scope.archiveVersion !== source.sourceVersion) return none;
  const authority = buildReferentAuthority(card);
  const current = authority.records.filter(record => record.kind === 'source-observation'
    || record.kind === 'source-image-observation' && record.sourceIdentity?.levelSlug === source.levelSlug
      && record.sourceIdentity?.sourcePage === source.sourceUrl
      && record.sourceIdentity?.archiveVersion === source.sourceVersion);
  if (!authority.typed || !current.length) return none;
  const records = (card.levelFacts?.validationSourceRecords || []).filter(record => record.sourceRef?.url === source.sourceUrl
    && record.text === record.sourceRef.text && record.entryIndex === record.sourceRef.entryIndex);
  const units = [...(card.levelFacts?.writingUnits || []), ...(card.levelFacts?.sourceImageWritingUnits || [])]
    .filter(unit => records.some(record => unit.sourceRef?.url === source.sourceUrl
      && unit.sourceRef.entryIndex === record.entryIndex && unit.sourceRef.text === record.text));
  const transform = text => atomizeDevelopmentFacts([text]).map(atom => atom.text);
  const lineage = text => matchSourceWritingUnits(text, units, { transform });
  const eligible = facts.map(fact => { const match = lineage(fact); return match.fullyCovered && match.eligible; });
  const indices = new Set();
  const focusEvidence = [];
  const add = (kind, selected) => {
    if (!selected.length) return;
    selected.forEach(index => indices.add(index));
    focusEvidence.push({ kind, factIndices: selected, sourceUrl: source.sourceUrl });
  };
  const target = String(card.actionResolution.target || '').trim();
  const dimension = String(card.actionResolution.observationDimension || '').trim();
  if (target.length >= 2 && current.some(record => record.text.includes(target))) {
    add('authorized-target', facts.flatMap((fact, index) => eligible[index] && lineage(fact).observationOnly
      && fact.includes(target) && (!dimension || fact.includes(dimension)) ? [index] : []));
  }
  const completeSourcePointer = value => records.some(record => {
    const sentences = record.text.match(/[^。！？]+[。！？]?/gu) || [];
    const boundaries = new Set([0]); let joined = '';
    for (const sentence of sentences) { joined += materialFactKey(sentence); boundaries.add(joined.length); }
    const key = materialFactKey(value);
    if (key.length < 4) return false;
    for (let offset = joined.indexOf(key); offset >= 0; offset = joined.indexOf(key, offset + 1)) {
      if (boundaries.has(offset) && boundaries.has(offset + key.length)) return true;
    }
    return false;
  });
  for (const [kind, value] of [['newFact', card.newFact], ['resolvedHook', card.oldHook ? card.resolvedHook : '']]) {
    if (typeof value !== 'string' || !completeSourcePointer(value)) continue;
    const digests = new Set(createProvidedSourceMaterial(source, [value]).factDigests);
    // A source paragraph can mention both the visible scene and a general
    // resource restriction. Its complete parent is evidence for both, not a
    // command to make a healthy newcomer's first glance a hunger episode.
    // Keep the restriction verbatim as a world boundary. An explicitly
    // selected resource target (already ranked above), searches and later
    // turns keep their normal focus; no need or source fact is rewritten.
    const firstLook = card.isFirstEntry === true && card.narrativeActionAuthority?.actionKind === 'observe'
      && !(card.narrativeActionAuthority.capabilityIds ?? []).length;
    add(kind, facts.flatMap((fact, index) => eligible[index]
      && (!firstLook || lineage(fact).observationOnly && !isSourceResourceConstraint(fact) || indices.has(index))
      && createProvidedSourceMaterial(source, [fact]).factDigests.some(id => digests.has(id)) ? [index] : []));
  }
  return { relevantFactIndices: [...indices].sort((a, b) => a - b), focusEvidence };
}

/** Pure shared data for the standard writer and editor; no novel outline,
 * length instruction, fabricated need or publication/occurrence certificate. */
export function buildSingleSceneMaterials(card = {}) {
  const mode = card.proseWorkshopTask ? 'prose-workshop' : card.journeyWritingTask ? 'journey-writing' : 'standard';
  if (mode !== 'standard') throw Object.assign(new Error('SINGLE_SCENE_MATERIALS_SPECIAL_TASK_UNSUPPORTED'),
    { code: 'SINGLE_SCENE_MATERIALS_SPECIAL_TASK_UNSUPPORTED', mode });
  const cue = memoryCue(card);
  const facts = card.writingFacts ?? compileSceneWritingFacts(card);
  // Compare only complete facts, allowing terminal punctuation differences.
  // A matching fragment must never remove its parent's extra qualifications.
  const factKey = value => String(value).trim().replace(/[。！？]+$/u, '');
  const factKeys = new Set(facts.map(factKey));
  const otherInvariants = sceneInvariantFacts(card).filter(fact => !factKeys.has(factKey(fact)));
  const intention = String(card.protagonist?.currentNeed ?? '').trim();
  const backgroundFacts = card.protagonist?.backgroundFacts;
  const background = Array.isArray(backgroundFacts) && backgroundFacts.length
    ? `人物事实（不是小说成稿）：${backgroundFacts.join('；')}。\n` : '';
  const memory = card.protagonist?.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY
    ? liveCharacterMemoryPrompt(card.protagonist)
    : card.protagonist?.memoryCueKind === 'background-facts-not-authored-scene'
    ? '可以借身世事实作日常比较，也可以不写回忆；不补具体旧事或别人告知层级的经历。\n'
    : cue
    ? `${card.requiresMemoryContrast === true ? '本场面需要与这段已知记忆相照一笔' : '仅当眼前细节自然牵起时，才可短暂想起这件已知往事；也可以不写回忆'}：${cue}。不增加过去经历，不固定回忆位置。\n`
    : '不补写过去经历。\n';
  const consequence = /^(?:花费了这段时间；未确认新的伤势或身体不适|这次动作带来轻微疲劳|在当前场景完成搜索并有轻微体力消耗|位置发生改变并有轻微体力消耗)$/u.test(card.authorizedConsequence || '')
    ? '' : writerContext(card.authorizedConsequence, card);
  const previousContext = consequence && String(consequence).trim() === String(card.previousContext || '').trim()
    ? '' : writerContext(card.previousContext, card);
  const focus = singleSceneFactFocus(card, facts);
  const authority = card.narrativeActionAuthority;
  const passiveAction = authority?.actionKind === 'observe' && authority.canRelocate === false
    && Array.isArray(authority.capabilityIds) && !authority.capabilityIds.length;
  const firstLook = passiveAction && card.isEntryObservation === true;
  const rows = factRows(facts, card, { distinguishObservations: firstLook || focus.relevantFactIndices.length > 0 });
  const secondaryIndices = facts.flatMap((_, index) => focus.relevantFactIndices.includes(index) ? [] : [index]);
  const otherObservationFactIndices = secondaryIndices.filter(index => rows[index].directObservation);
  const worldConstraintFactIndices = secondaryIndices.filter(index => !rows[index].directObservation);
  const factTextFor = (lines) => {
    const render = indices => indices.map(index => lines[index]).filter(Boolean).join('\n');
    const primary = focus.relevantFactIndices.filter(index => lines[index]);
    const secondary = render(secondaryIndices);
    if (!primary.length || !secondary) return lines.filter(Boolean).join('\n') || '无新增层级事实；只沿用已发生的结果。';
    const observations = render(otherObservationFactIndices);
    const boundaries = render(worldConstraintFactIndices);
    return [`本轮相关材料（本稿主写第${primary.map(index => index + 1).join('、')}条；仍按结算）：\n${render(primary)}`,
      observations ? `其他现场观察（可选）：\n${observations}` : '',
      boundaries ? `条件与边界（非现场）：\n${boundaries}` : ''].filter(Boolean).join('\n');
  };
  const observationOnly = passiveAction && card.actionResolution?.authorized === true && rows.some(row => row.directObservation);
  const omitTests = passiveAction && facts.some(fact => !PASSIVE_MEASUREMENT.test(fact));
  const projected = facts.map((fact, index) => omitTests && PASSIVE_MEASUREMENT.test(fact)
    || firstLook && observationOnly && (rows[index].inactive || UNTRIGGERED_TREATMENT.test(fact)) ? ''
    : observationOnly ? observationWriterFact(fact, rows[index].directObservation) : fact);
  const writerLines = rows.map(({ row }, index) => projected[index] === facts[index] ? row
    : projected[index] ? row.slice(0, row.length - facts[index].length) + projected[index] : '');
  const context = `${singleSceneActionData(card)}${line('仍成立的状态', writerContinuity(card.protagonist?.continuity))}
${line('前情', previousContext)}${line('已结算后果', consequence)}${card.oldHook ? `${line('上回合未解之处', card.oldHook)}${line('本轮已确认', card.resolvedHook)}` : ''}${line('已有身体状态', salientBodyCondition(card))}${background}${line('人物立足点（不必直说）', intention)}${memory}取材可选；原文比喻不作因果：\n`;
  const withFacts = (lines, invariants) => `${context}${factTextFor(lines)}\n${invariants.length ? `物理边界：${invariants.join('')}\n` : ''}`;
  const text = withFacts(rows.map(row => row.row), otherInvariants);
  const writerText = withFacts(writerLines, otherInvariants.filter(fact =>
    !(observationOnly && NONCURRENT_WRITER_HEAD.test(fact.trim())) && !(omitTests && PASSIVE_MEASUREMENT.test(fact))));
  return { version: 'single-scene-materials-v2-observation-writer', mode, text, writerText, facts: [...facts], ...focus,
    otherObservationFactIndices, worldConstraintFactIndices,
    changedWriterFactIndices: projected.flatMap((fact, index) => fact !== facts[index] ? [index] : []) };
}

/** One coherent draft leaves slots for bounded repair and final review. */
export function buildSingleScenePrompt(card = {}, { responseMode = 'prose' } = {}) {
  if (card.proseWorkshopTask) {
    if (responseMode !== 'prose') throw new Error('WORKSHOP_REQUIRES_COMPLETE_PROSE_TASK');
    return card.proseWorkshopTask.user;
  }
  if (card.journeyWritingTask) {
    if (responseMode !== 'prose') throw new Error('JOURNEY_REQUIRES_COMPLETE_PROSE_TASK');
    return card.journeyWritingTask.user;
  }
  const output = responseMode === 'json'
    ? '只返回JSON：{"paragraphs":["正文各自然段"],"situation":"三句现场摘要"}；不写标题、提纲或其他字段'
    : '仅正文，无标题';
  const materials = buildSingleSceneMaterials(card);
  const authority = card.narrativeActionAuthority;
  const observationOnly = authority?.actionKind === 'observe' && authority.canRelocate === false
    && Array.isArray(authority.capabilityIds) && !authority.capabilityIds.length;
  const sparseScene = observationOnly && materials.facts.length <= 3
    ? '现场材料少时，让已有细节改变“我”最先做的判断，写这个变化，不添设施种类、怪事或精确测量。' : '';
  const positionRule = sceneRangeOnly(card.sourceScope) || (!card.sourceScope?.location && card.entryPosition)
    ? '范围不是落脚点。' : '';
  const archivalCases = card.levelFacts?.validationSourceView?.epistemic ?? [];
  const documentaryCue = archivalCases.some(({ role }) => role === 'expedition-episode')
    ? '原文比喻不换对象，不把前人的行动写成我的。' : '';
  const deviceRule = archivalCases.some(({ role }) => role === 'unplaced-device-knowledge')
    ? '设备规则不等于在场、持有或已测' : '设备规则不等于在场';
  return `第一人称冒险小说，目标1000至1400汉字（不计标点）。长短自然分段，段间空行；${output}。
${materials.writerText}
资料不逐条扩写。已明白的结论只写一次，共同外观不逐个复述。用有据的观察和反应写足，少拖长句；不反复摆弄身体或物件，不编不适，不为结尾硬造疑问或危险。
结尾留一个此刻有分量的细节，不再巡视全景。
${positionRule}${observationOnly ? '只观察，不补触碰或位移。' : ''}${sparseScene}${documentaryCue}不编物件、触感或天气。某物的材质不能挪给另一物，有光未必有灯，${deviceRule}，候选外观不拼合。对象、方向、数量据源，不反推条件。不编知识来历。建议非禁令，稀缺非绝无，规则旧例非本轮事件。`;
}


/** Build a small, self-contained prompt for one three-paragraph JSON call.
 * `firstBlockNarrative` is needed only for block 2, after block 1 passes. */
export function buildSceneBlockPrompt(sceneCard = {}, blockNumber = 1, firstBlockNarrative = '', { prose = false } = {}) {
  if (blockNumber !== 1 && blockNumber !== 2) throw new RangeError('blockNumber must be 1 or 2');
  const { firstFacts, secondFacts } = splitSceneBlockFacts(sceneCard);
  const facts = blockNumber === 1 ? firstFacts : secondFacts;
  const renderPrompt = (prompt) => {
    const sized = prompt.replace(/各200至260汉字/gu, '各200至260汉字、8至10个完整句子');
    return prose ? sized.replace('只返回JSON：{"paragraphs":["第一段","第二段","第三段"]}。', '只输出三段正文，段落之间空一行，不用标题和JSON。') : sized;
  };
  const invariant = sceneInvariantFacts(sceneCard);
  const need = String(sceneCard.protagonist?.currentNeed ?? '').trim();
  const common = `第一人称“我”，写生存冒险小说。只返回JSON：{"paragraphs":["第一段","第二段","第三段"]}。\n三段各写不同内容。先写看见什么，再写它为何牵动我；长短句相间，判断有具体依据，不用“界面、节律、处境”代替事物，不解释写作任务。不要“我明白、我意识到”的讲解，用事物与欲望之间的冲突表达心情。\n${singleSceneActionData(sceneCard)}${line('人物立足点（不必直说）', need)}静态建筑保持静态；没有来源或结算支持，不让世界发生新变化。\n${invariant.length ? `两块均须遵守（不必复述）：${invariant.join('')}\n` : ''}`;
  if (blockNumber === 1) {
    const prompt = `${common}${line('前情', writerContext(sceneCard.previousContext, sceneCard))}${sceneCard.oldHook ? `${line('上回合疑问', sceneCard.oldHook)}${line('本回合已确认的答案', sceneCard.resolvedHook)}` : ''}${line('补充事实', sceneCard.newFact)}本块第1段立即兑现已选动作，20至40汉字，写最先进入感知的结果；第2段顺着视线展开空间；第3段把一项可见细节与我的需要连起来，写一个有依据的反应。第2、3段各200至260汉字，包含现场关系与人物念头，不靠重说同一事实凑篇幅。变化的是我的理解，不是建筑。安全场面可以安心，不强造危险或强制打断期待。\n仅可使用这些层级事实，每条只展开一次；每段围绕一个焦点，不罗列设定：\n${factLines(facts)}\n事实之外的实体、物品、位置变化与异常事件均不自行补写。`;
    return { prompt: renderPrompt(prompt), facts };
  }
  const cue = memoryCue(sceneCard);
  const anchor = lastSceneClue(firstBlockNarrative);
  const memoryBeat = sceneCard.protagonist?.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY
    ? liveCharacterMemoryPrompt(sceneCard.protagonist)
    : cue
    ? `本块写这次发现对主人公的具体影响。若现场自然牵起，可以短暂想起这件已知往事，也可不写回忆：${cue}。只展开给定细节，不编新经历；不固定段号，不重复回忆。`
    : '本块写这次发现对主人公的具体影响，沿用已有经历。';
  const prompt = `${common}${line('前半场面末尾', anchor)}前半文字只供衔接，不是事实来源；与下列来源或结算不符的变化不沿用。\n${line('已结算后果', writerContext(sceneCard.authorizedConsequence, sceneCard))}${line('尚待感知的问题', sceneCard.newQuestion)}本块第1段（全文第4段）写新细节怎样影响我的判断，不制造新事件。${memoryBeat}本块第3段（全文第6段）停在眼前画面或声音，让一个具体未确认之处留给玩家；第1、3段各200至260汉字，用不同的新素材展开，不回顾前文。静景可停在视线不能确认的边界，不暗示有东西回应，不总结生存道理。\n前半已用事实，勿再铺写：${firstFacts.join('；')}\n本块新素材，每条只展开一次，不写成档案讲解：\n${factLines(facts)}\n未知问题不能写成已发生的事。`;
  return { prompt: renderPrompt(prompt), facts };
}
