import crypto from 'node:crypto';
import { assertSourceImageRouteIntegrity } from '../images/source-image-route.js';
import { currentNarrativeText } from './memory-marker.js';
import { LIVE_CHARACTER_MEMORY_POLICY, liveCharacterMemoryPrompt } from './character-memory.js';

const SHA256 = /^[a-f0-9]{64}$/u;
const WINDOW_VERSION = 'settled-journey-window-v1';
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const text = (value = '') => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const sameSource = (a, b) => a && b && ['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion']
  .every((key) => (a[key] ?? '') === (b[key] ?? ''));
const clone = (value) => structuredClone(value);
function requireCondition(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code, retryable: false, stage: 'journey-writing-input' });
}

/** Input-contract checks only. The upstream compiler already checked local
 * bytes, licensing and references; this function grants NO image, prose or
 * narrative occurrence certificate. A hash is not client authentication. */
export function validateJourneyWritingRoute(route) {
  assertSourceImageRouteIntegrity(route);
  requireCondition(route.actionAuthority?.canTraverseLocalRoute === true
    && route.actionAuthority.matchedCurrentNode === true
    && route.validation.sourceBound === true && route.validation.actualPixelsDecoded === true
    && route.validation.imageLicenseTraceVerified === true
    && route.validation.passabilityProgramProvided === true, 'JOURNEY_SOURCE_PLAN_UNVALIDATED');
  const ids = new Set();
  for (const [index, step] of route.steps.entries()) {
    requireCondition(step.slot === index && text(step.nodeId) && !ids.has(step.nodeId)
      && SHA256.test(step.assetHash || '') && sameSource(route.sourceIdentity, step.sourceIdentity), 'JOURNEY_NODE_UNBOUND');
    ids.add(step.nodeId);
    requireCondition(step.programSettled?.status === 'settled' && step.programSettled.authorized === true
      && text(step.programSettled.positionText), 'JOURNEY_POSITION_UNSETTLED');
    requireCondition(Array.isArray(step.localFacts) && step.localFacts.length > 0 && step.localFacts.length <= 16
      && Array.isArray(step.coreFactIds) && step.coreFactIds.length > 0, 'JOURNEY_OBSERVATIONS_MISSING');
    const factIds = new Set();
    for (const fact of step.localFacts) {
      requireCondition(text(fact.id) && !factIds.has(fact.id) && text(fact.text)
        && fact.authority === 'source-image-observation' && fact.observationStatus === 'confirmed'
        && fact.imageHash === step.assetHash && fact.regionId === step.nodeId
        && sameSource(route.sourceIdentity, fact.sourceIdentity), 'JOURNEY_OBSERVATION_UNBOUND');
      factIds.add(fact.id);
    }
    requireCondition(step.coreFactIds.every((id) => factIds.has(id)), 'JOURNEY_CORE_FACT_MISSING');
    for (const rule of step.knowledgeRules ?? []) requireCondition(rule.authority === 'source-text-knowledge'
      && text(rule.text) && sameSource(route.sourceIdentity, rule.sourceRef?.sourceIdentity), 'JOURNEY_KNOWLEDGE_UNBOUND');
  }
  requireCondition(route.currentNodeId === route.steps[0].nodeId, 'JOURNEY_START_MISMATCH');
  route.transitions.forEach((edge, index) => {
    requireCondition(edge.fromNodeId === route.steps[index].nodeId && edge.toNodeId === route.steps[index + 1].nodeId
      && edge.passability === 'settled-safe' && edge.entersUnknownDeepWater === false
      && edge.programSettled?.traversed === true && edge.connectivityRefs?.length > 0,
    'JOURNEY_TRANSITION_UNSETTLED');
    requireCondition(['program-selected-compatible-layout', 'source-explicit-path'].includes(edge.authority)
      && (edge.authority !== 'program-selected-compatible-layout'
        || edge.localInstanceAuthority?.kind === 'program-local-instance'), 'JOURNEY_TRANSITION_UNBOUND');
  });
  return route;
}

/** One complete literary task, not three separately authored micro-actions.
 * No route/image selection, HTTP, file reads or automatic paragraph binding. */
export function buildJourneyWritingTask({ route, actionText, settledOutcome, protagonist = {},
  previousContext = '', invariantFacts = [] } = {}) {
  validateJourneyWritingRoute(route);
  requireCondition(text(actionText) && text(settledOutcome), 'JOURNEY_ACTION_RESULT_MISSING');
  const nodeRequirements = route.steps.map((step) => ({
    slot: step.slot, nodeId: step.nodeId, frameId: step.frameId, assetHash: step.assetHash,
    positionText: text(step.programSettled.positionText), sourceIdentity: clone(step.sourceIdentity),
    localFacts: clone(step.localFacts), coreFactIds: [...step.coreFactIds],
    sourceFactRefs: clone(step.sourceFactRefs), programSettled: clone(step.programSettled),
  }));
  const labels = ['起初', '路上', '到达'];
  const scenes = nodeRequirements.map((node) => {
    const core = node.localFacts.filter((fact) => node.coreFactIds.includes(fact.id));
    requireCondition(core.length <= 5, 'JOURNEY_CORE_PACKET_TOO_LARGE');
    return `${labels[node.slot]}，${node.positionText}：${core.map((fact) => `「${text(fact.text)}」`).join('；')}`;
  });
  // Audit notes belong outside a novel. Preserve real rules and their
  // conditions, but do not feed "照片本身/本回合允许" to the prose writer.
  const rules = [...new Set(route.steps.flatMap((step) => step.knowledgeRules ?? [])
    .flatMap((rule) => text(rule.text).match(/[^。！？；]+[。！？；]?/gu) ?? [])
    .filter((sentence) => !/照片本身|图片本身|本回合|图像测量|程序|节点编号/u.test(sentence))
    .map((sentence) => sentence.replace(/^来源(?:中)?(?:的资料)?/u, '').trim()))].slice(0, 3);
  const consequences = [...new Set(route.steps.map((step) => text(step.programSettled.consequenceText)).filter(Boolean))];
  const cue = text(protagonist.memoryCue).replace(/^记忆底稿[：:]?/u, '')
    .replace(/；(?:只用这些细节成段|只取其中一个细节(?:自行成句)?|只取这个细节成句)$/u, '');
  const system = '写原创第一人称中文冒险小说。一段完整行程，有具体所见和一个人的私心；长短句自然相间，允许克制的自嘲，不替读者总结道理，不播报资料。只输出正文。';
  const user = `把本轮已经完成的行程写成一篇小说，目标1000至1400汉字，长短自然分段，只输出正文。
玩家选择：${text(actionText)}。已经发生：${text(settledOutcome)}。
这段路已经走过，当前停在${nodeRequirements[2].positionText}，不要替玩家执行终点以后的行动。
${text(previousContext) ? `前情：${text(previousContext)}。\n` : ''}${text(protagonist.continuity) ? `仍成立的状态：${text(protagonist.continuity)}。\n` : ''}${text(protagonist.condition) ? `身体状态：${text(protagonist.condition)}。\n` : ''}行程顺序与局部所见：
${scenes.join('\n')}
${consequences.length ? `本轮实际代价：${consequences.join('；')}。\n` : ''}${rules.length ? `仅作已知规则，不当作眼前新事件：${rules.join('')}\n` : ''}${invariantFacts.length ? `始终成立的边界：${invariantFacts.map(text).filter(Boolean).join('；')}。\n` : ''}让一次原有期待随着途中不同的新所见或已付出的代价改变，到达时留下具体局面。不是三个景点说明或三段摸砖测试；共性的水色、砖面不必每到一处重新讲解。
人物可以迟疑、回头、喘息和说句心里话，不能借反应扩大给定视野或添加伤势。行走只限上述路线；不擅自取物、耗物、开关设施、入未知深水或换层。静态结构不自行发生新异常。
${protagonist.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY ? liveCharacterMemoryPrompt(protagonist) : cue ? `眼前自然牵起时可短暂想到这件既有往事，也可不写回忆：${cue}。不编另一段过去。\n` : '不补写过去经历。\n'}照片不能确认的精确深度、比例、扶手材料和承重不填。结尾停在终点当下的画面或心情，下一次选择留给玩家。`;
  requireCondition(user.length <= 2600, 'JOURNEY_WRITING_PACKET_TOO_LARGE');
  return { version: 'journey-writing-task-v1', system, user, routeId: route.routeId,
    routeDigest: route.digest, sourceIdentity: clone(route.sourceIdentity), nodeRequirements,
    actionWindow: createJourneyActionWindow(route), publicationReady: false,
    narrativeNodeBindings: null };
}

/** Server-owned authorization window. Never reconstruct this from client
 * claims or prose. Its digest detects accidental mutation, not forgery. */
export function createJourneyActionWindow(route) {
  validateJourneyWritingRoute(route);
  const positions = route.steps.map((step) => ({ nodeId: step.nodeId,
    aliases: [...new Set([text(step.programSettled.positionText),
      ...(step.programSettled.movementTargets ?? []).map(text)].filter(Boolean))] }));
  const payload = { version: WINDOW_VERSION, routeId: route.routeId, routeDigest: route.digest,
    sourceIdentity: clone(route.sourceIdentity), positions, terminalNodeId: route.steps[2].nodeId };
  return { ...payload, digest: hash(JSON.stringify(payload)) };
}

export function isValidJourneyActionWindow(window) {
  if (!window || window.version !== WINDOW_VERSION || !SHA256.test(window.routeDigest || '')
    || window.routeId !== `source-route-${window.routeDigest.slice(0, 24)}`
    || !Array.isArray(window.positions) || window.positions.length !== 3
    || window.terminalNodeId !== window.positions[2]?.nodeId) return false;
  if (window.positions.some((position) => !text(position.nodeId) || !Array.isArray(position.aliases)
    || !position.aliases.length || position.aliases.some((alias) => !text(alias)))) return false;
  if (new Set(window.positions.map(({ nodeId }) => nodeId)).size !== 3) return false;
  const { digest, ...payload } = window;
  return hash(JSON.stringify(payload)) === digest;
}

export function activeJourneyWindow(authority = {}) {
  return authority.canRelocate === true && ['traverse', 'search', 'approach'].includes(authority.actionKind)
    && isValidJourneyActionWindow(authority.journeyWindow) ? authority.journeyWindow : null;
}

export function journeyNodeMention(value, window) {
  if (!isValidJourneyActionWindow(window)) return null;
  const mentions = window.positions.flatMap((position) => position.aliases.filter((alias) => text(value).includes(alias))
    .map((alias) => ({ nodeId: position.nodeId, alias })));
  return mentions.length && new Set(mentions.map(({ nodeId }) => nodeId)).size === 1 ? mentions[0] : null;
}

export function journeyEndpointAlreadyNarrated(prefix = '', window) {
  if (!isValidJourneyActionWindow(window)) return false;
  const terminal = window.positions[2];
  const clauses = currentNarrativeText(prefix).split(/[。！？；，,\n]+/u);
  return clauses.some((clause) => {
    const actual = clause.match(/(?:我)?(?:已|已经|终于|又|便)?(?:抵达|到达|来到|到了|走到|进入|站在|停在)/u);
    if (!actual || /没有|并未|不曾|想|盼|希望|打算|如果|假如/u.test(clause.slice(0, actual.index))) return false;
    const destination = clause.slice(actual.index + actual[0].length);
    return terminal.aliases.some((alias) => destination.includes(alias))
      && !/(?:是|仍是|还是)(?:不可能|一个(?:愿望|打算|计划))/u.test(destination);
  });
}

/** This exemption is only a narrow action/tense check, NEVER a certificate
 * that a picture/node was actually observed. Independently verify the prose. */
export function isInternalJourneyDecision(phrase = '', prefix = '', window) {
  if (!isValidJourneyActionWindow(window) || /下一步|接下来|从这里开始|以后|稍后/u.test(phrase)
    || journeyEndpointAlreadyNarrated(prefix, window)) return false;
  if (/取出|拿|捡|摸|碰|触|打开|关闭|使用|喝|吃|消耗|验证|切入|换层|下水|攀爬/u.test(phrase)) return false;
  return /走|前进|进入|穿过|沿|抵达|到达|去(?!掉|除|想|世|处)/u.test(phrase) && Boolean(journeyNodeMention(phrase, window));
}
