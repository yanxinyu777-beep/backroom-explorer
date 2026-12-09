import crypto from 'node:crypto';
import { validateJourneyWritingRoute, createJourneyActionWindow } from './journey-writing.js';
import { buildSceneWritingSystem } from './writing-action-system.js';

export const ROUTE_CHAPTER_WORKSHOP_VERSION = 'route-chapter-workshop-v3-current-action-system-capacity';
export const ROUTE_CHAPTER_TASK_MAX_CHARS = 800;
export const ROUTE_CHAPTER_TARGET_HAN = Object.freeze({ min: 350, max: 450 });
export const ROUTE_CHAPTER_SYSTEM = '写原创第一人称中文冒险小说。眼前事物带动一个普通人的具体愿望，长短句自然相间。只输出正文。';

const string = (value) => typeof value === 'string' ? value.trim() : '';
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clone = (value) => structuredClone(value);
const distinct = (values) => [...new Set(values.map(string).filter((value) => value && value !== '无'))];
const fail = (code) => { throw Object.assign(new Error(code), { code, retryable: false, stage: 'route-chapter-input' }); };
function ensure(condition, code) { if (!condition) fail(code); }
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const line = (label, value) => string(value) ? `${label}：${string(value)}。\n` : '';

const CRAFT_JOBS = [
  '从起处的即时所见写起；让一项细节引出具体期待，不预告后面到达的地方。',
  '从这次真实到达写起；让新的所见改变刚才的期待，不重新清点愿望或解释起处。',
  '从这次真实到达写起；眼前差异给愿望有限的回应。用该处具体画面收住全篇，下一步留给玩家。',
];

function selectBackground(protagonist, indices) {
  const background = Array.isArray(protagonist.background) ? protagonist.background : [];
  // Deliberately select whole, supplied person facts. The usual final item is
  // a nostalgia shopping list: it stays in the full card, not every short task.
  const selected = indices ?? background.map((_, index) => index).slice(0, 2);
  ensure(Array.isArray(selected) && selected.length <= 2 && new Set(selected).size === selected.length
    && selected.every((index) => Number.isInteger(index) && index >= 0 && index < background.length),
  'ROUTE_CHAPTER_BACKGROUND_UNBOUND');
  return distinct(selected.map((index) => background[index]));
}

function selectFacts(step, supportIds) {
  ensure(Array.isArray(supportIds) && supportIds.length <= 2 && new Set(supportIds).size === supportIds.length,
    'ROUTE_CHAPTER_SUPPORT_PACKET_INVALID');
  ensure(step.coreFactIds.length <= 5, 'ROUTE_CHAPTER_CORE_PACKET_TOO_LARGE');
  const observations = step.localFacts.map((fact) => ({ ...clone(fact), role: 'observation' }));
  const knowledge = (step.knowledgeRules ?? []).map((fact) => ({ ...clone(fact), role: 'knowledge' }));
  const catalog = new Map([...observations, ...knowledge].map((fact) => [fact.id, fact]));
  ensure(catalog.size === observations.length + knowledge.length, 'ROUTE_CHAPTER_FACT_ID_AMBIGUOUS');
  ensure(supportIds.every((id) => catalog.has(id) && !step.coreFactIds.includes(id)),
    'ROUTE_CHAPTER_SUPPORT_FACT_UNBOUND');
  // No atomisation/paraphrase/truncation here: subjects, quantities, direction,
  // conditions, negation and source roles remain exactly as retained.
  return [...step.coreFactIds, ...supportIds].map((id) => clone(catalog.get(id)));
}

function promptFor(job, person, invariants, voiceTail = '', writingSystem = ROUTE_CHAPTER_SYSTEM) {
  const observations = job.selectedFacts.filter(({ role }) => role === 'observation');
  const knowledge = job.selectedFacts.filter(({ role }) => role === 'knowledge');
  const entry = job.entryAction.kind === 'origin-observation'
    ? `起处：${job.positionText}。本片写仍在起处时的即时所见，不再次进入这里。`
    : `已经发生：我由${job.entryAction.fromPositionText}来到${job.positionText}。本片写到达后的此处所见。`;
  const user = `写350—450汉字，自然分段；本片是连续小说的一部分，正文不写标题或编号。\n${line('人物底色', person.background.join('；'))}${line('眼下最想要', person.currentNeed)}${line('口吻', person.voiceBeat)}${line('沿用状态，不清点铺写', person.condition)}${line('既有随身物品，不取用', person.inventory)}${entry}\n所见（每项只展开一次）：${observations.map(({ text }) => text).join('；')}。\n${knowledge.length ? line('已知规则，不是现场新事件', knowledge.map(({ text }) => text).join('；')) : ''}${invariants.length ? line('仍成立的边界', invariants.join('；')) : ''}${voiceTail ? line('上一片收句，只接语气，不作事实资料', voiceTail) : ''}${CRAFT_JOBS[job.slot]}把心思藏进偏爱、抱怨和话语里。允许克制的自嘲；场景、身体、物品沿用给定资料，未确认属性留白。实际行动只写上述位置关系；其余用当下念头展开，不触物测试、不编往事。不替玩家再执行下一步。`;
  const promptCharacters = writingSystem.length + user.length;
  ensure(promptCharacters <= ROUTE_CHAPTER_TASK_MAX_CHARS, 'ROUTE_CHAPTER_PACKET_TOO_LARGE');
  return { system: writingSystem, user, promptCharacters };
}

/** Optional and pure. Only a trusted server's already-settled, pre-prose route
 * is accepted. It selects no route or image, calls no model, grants no prose or
 * image occurrence certificate and changes no public runtime/default/save. */
export function compileRouteChapterWorkshop({ route, card = {}, personalWant = card.protagonist?.currentNeed,
  backgroundFactIndices, supportFactIdsByNode = {} } = {}) {
  validateJourneyWritingRoute(route);
  ensure(string(card.action) && string(card.result), 'ROUTE_CHAPTER_SETTLEMENT_MISSING');
  ensure(card.narrativeActionAuthority?.canRelocate === true
    && (!card.narrativeActionAuthority.actionKind || ['approach', 'traverse', 'search'].includes(card.narrativeActionAuthority.actionKind))
    && (!card.levelSlug || card.levelSlug === route.sourceIdentity.levelSlug)
    && (!card.imageItinerary || card.imageItinerary.digest === route.digest)
    && (!card.entryPosition || card.entryPosition === route.steps[0].programSettled.positionText)
    && (!card.currentPosition || card.currentPosition === route.steps[2].programSettled.positionText),
  'ROUTE_CHAPTER_CARD_AUTHORITY_MISMATCH');
  ensure(string(personalWant), 'ROUTE_CHAPTER_PERSON_WANT_MISSING');
  ensure(supportFactIdsByNode && typeof supportFactIdsByNode === 'object' && !Array.isArray(supportFactIdsByNode)
    && Object.keys(supportFactIdsByNode).every((id) => route.steps.some((step) => step.nodeId === id)),
  'ROUTE_CHAPTER_SUPPORT_NODE_UNBOUND');
  const protagonist = card.protagonist ?? {};
  const inventoryItems = card.narrativeActionAuthority?.inventoryItems;
  const person = {
    background: selectBackground(protagonist, backgroundFactIndices), currentNeed: string(personalWant),
    voiceBeat: string(protagonist.voiceBeat), condition: string(protagonist.condition),
    inventory: Array.isArray(inventoryItems) && inventoryItems.length
      ? distinct(inventoryItems).join('、') : '',
  };
  const invariants = distinct(card.invariantFacts ?? []);
  const actionWindow = createJourneyActionWindow(route);
  // The validated, pre-prose route supplies this authority, never a later
  // fragment or its future place names. Include the same system in capacity
  // checks and the immutable plan that is rebuilt between fragments.
  const writingSystem = buildSceneWritingSystem(ROUTE_CHAPTER_SYSTEM, {
    narrativeActionAuthority: { ...card.narrativeActionAuthority,
      actionKind: card.narrativeActionAuthority.actionKind || 'traverse', journeyWindow: actionWindow },
  });
  const used = [];
  const jobs = route.steps.map((step, slot) => {
    const selectedFacts = selectFacts(step, supportFactIdsByNode[step.nodeId] ?? []);
    const previousStep = route.steps[slot - 1];
    const job = {
      slot, nodeId: step.nodeId, positionText: string(step.programSettled.positionText),
      frameId: step.frameId, assetHash: step.assetHash, sourceIdentity: clone(step.sourceIdentity),
      coreFactIds: [...step.coreFactIds], selectedFacts,
      entryAction: slot === 0
        ? { kind: 'origin-observation', nodeId: step.nodeId, positionText: string(step.programSettled.positionText) }
        : { kind: 'settled-arrival', fromNodeId: previousStep.nodeId, toNodeId: step.nodeId,
          fromPositionText: string(previousStep.programSettled.positionText),
          toPositionText: string(step.programSettled.positionText), transition: clone(route.transitions[slot - 1]) },
      actionBoundary: { terminalNodeId: step.nodeId, mayContinueBeyondNode: false,
        permitsNewContact: false, permitsNewItems: false, permitsNewInjury: false, permitsNewMemory: false },
      unconfirmedProperties: clone(step.unconfirmedProperties ?? []), targetHan: clone(ROUTE_CHAPTER_TARGET_HAN),
      // This is input allocation only. "Used" does NOT mean the model actually
      // narrated these facts, reached the node or passed any gate.
      materialRegister: { allocationOnly: true, prior: clone(used), current: selectedFacts.map(({ id, role }) => ({ id, role, nodeId: step.nodeId })) },
      narrativeOccurrence: null, publicationReady: false,
    };
    Object.assign(job, promptFor(job, person, invariants, '', writingSystem));
    used.push(...job.materialRegister.current);
    return job;
  });
  const payload = { version: ROUTE_CHAPTER_WORKSHOP_VERSION, routeId: route.routeId, routeDigest: route.digest,
    sourceIdentity: clone(route.sourceIdentity), jobs, person, invariants, writingSystem,
    settledAction: { action: string(card.action), result: string(card.result) },
    actionWindow, totalTargetHan: { min: 1050, max: 1350 },
    // Three compositions use THREE of the existing FOUR creative calls;
    // this plan never owns, increments or resets the action's real ledger.
    creativeCallPlan: { draftCalls: 3, remainingRepairCalls: 1, resetsBudget: false },
    runtimeEnabled: false, publicationReady: false, narrativeNodeBindings: null };
  return freeze({ ...payload, digest: hash(JSON.stringify(payload)) });
}

function assertPlan(plan) {
  ensure(plan?.version === ROUTE_CHAPTER_WORKSHOP_VERSION && plan.jobs?.length === 3,
    'ROUTE_CHAPTER_PLAN_INVALID');
  const { digest, ...payload } = plan;
  // Content integrity only; not authentication of client-supplied input.
  ensure(hash(JSON.stringify(payload)) === digest, 'ROUTE_CHAPTER_PLAN_CHANGED');
}

function finalWholeSentence(value) {
  const sentences = string(value).match(/[^。！？\n]+[。！？]?/gu) ?? [];
  const last = sentences.at(-1)?.trim() ?? '';
  // Omit an oversized whole sentence instead of stripping its condition,
  // prefix, negation or subject. No archive/prose stuffing behind the limit.
  return last.length <= 80 ? last : '';
}

/** Builds the next job after the caller independently validates earlier prose.
 * Previous prose supplies at most one WHOLE short sentence for rhythm, never
 * scene authority. No "approved" boolean here masquerades as validation. */
export function buildRouteChapterTask(plan, slot, { previousProse = '', previousNodeId = '',
  previousRouteDigest = '' } = {}) {
  assertPlan(plan);
  ensure(Number.isInteger(slot) && slot >= 0 && slot < 3, 'ROUTE_CHAPTER_SLOT_INVALID');
  if (string(previousProse)) ensure(slot > 0 && previousNodeId === plan.jobs[slot - 1].nodeId
    && previousRouteDigest === plan.routeDigest, 'ROUTE_CHAPTER_PREVIOUS_FRAGMENT_UNBOUND');
  const job = clone(plan.jobs[slot]);
  const voiceTail = finalWholeSentence(previousProse);
  Object.assign(job, promptFor(job, plan.person, plan.invariants, voiceTail, plan.writingSystem));
  return freeze({ ...job, version: ROUTE_CHAPTER_WORKSHOP_VERSION,
    routeDigest: plan.routeDigest, planDigest: plan.digest,
    voiceLink: voiceTail ? { role: 'rhythm-only', characters: voiceTail.length,
      fromNodeId: previousNodeId, originalProseDigest: hash(previousProse) } : null,
    runtimeEnabled: false });
}
