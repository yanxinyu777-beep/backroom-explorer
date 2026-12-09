import { validateJourneyWritingRoute } from './journey-writing.js';
import { buildSceneIntention } from './scene-intention.js';
import { matchSourceWritingUnits } from '../source-turn-scope.js';
import { atomizeDevelopmentFacts } from './development-plan.js';
import { buildKnowledgeFrame } from './knowledge-frame.js';
import { activeNarrativeItems } from './action-authority.js';
import { LIVE_CHARACTER_MEMORY_POLICY, liveCharacterMemoryPrompt } from './character-memory.js';
import { buildSceneWritingSystem } from './writing-action-system.js';
import { hasNoActivationPrerequisites } from '../source-unit-conditions.js';

export const PROSE_WORKSHOP_VERSION = 'prose-workshop-v3-explicit-observation-capacity';
export const PROSE_WORKSHOP_MAX_CHARS = 1100;
export const PROSE_WORKSHOP_SYSTEM = '写原创第一人称中文冒险小说。话语来自一个普通人的具体欲望，不替读者总结道理。只输出正文。';

const text = (value) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const distinct = (values) => [...new Set(values.map(text).filter((value) => value && value !== '无'))];
const fail = (code) => { throw Object.assign(new Error(code), { code, retryable: false, stage: 'prose-workshop-input' }); };
const line = (label, value) => text(value) ? `${label}：${text(value)}。\n` : '';

/** Optional, pure experiment. It neither builds authority from prose nor
 * calls providers, rewrites source facts, binds images or approves a draft.
 * Oversized complete inputs fail: cutting a condition to fit is forbidden. */
export function buildProseWorkshopTask({ card = {}, route = card.imageItinerary,
  sceneIntention = buildSceneIntention(card).intention,
  supportFactIdsByNode = {} } = {}) {
  const protagonist = card.protagonist ?? {};
  const action = text(card.action);
  const result = text(card.result);
  if (!action || !result) fail('PROSE_WORKSHOP_SETTLEMENT_MISSING');
  const background = distinct(Array.isArray(protagonist.background) ? protagonist.background : []);
  const cue = text(protagonist.memoryCue).replace(/^记忆底稿[：:]?/u, '')
    .replace(/；(?:只用这些细节成段|只取(?:其中)?(?:这个|一个)?细节(?:自行成句|成句)?)$/u, '');
  const inventory = card.narrativeActionAuthority?.inventoryItems;
  const active = activeNarrativeItems(card);
  const inventoryText = Array.isArray(inventory) ? distinct(active ?? inventory).join('、')
    || (inventory.length ? '本轮未取用随身物品；不盘点其他库存' : '无随身物品') : '';
  let observations;
  let movement;
  let knowledge;
  let nodeRequirements = null;
  if (route) {
    validateJourneyWritingRoute(route);
    nodeRequirements = route.steps.map((step) => {
      const supportIds = supportFactIdsByNode[step.nodeId] ?? [];
      if (!Array.isArray(supportIds) || supportIds.length > 2
        || supportIds.some((id) => !step.localFacts.some((fact) => fact.id === id))) fail('PROSE_WORKSHOP_SUPPORT_FACT_UNBOUND');
      const selectedIds = new Set([...step.coreFactIds, ...supportIds]);
      const facts = step.localFacts.filter((fact) => selectedIds.has(fact.id));
      return { nodeId: step.nodeId, positionText: step.programSettled.positionText,
        facts, coreFactIds: [...step.coreFactIds], sourceIdentity: step.sourceIdentity,
        imageHash: step.assetHash };
    });
    const labels = ['起处', '途中', '终点'];
    observations = nodeRequirements.map((node, index) => `${labels[index]}${node.positionText}：${node.facts.map((fact) => fact.text).join('；')}。`).join('\n');
    movement = `这三处已依次走过；当前停在${nodeRequirements[2].positionText}，不继续行动`;
    knowledge = distinct(route.steps.flatMap((step) => (step.knowledgeRules ?? []).map(({ text }) => text)));
  } else {
    const facts = card.writingFacts;
    if (!Array.isArray(facts) || !facts.length) fail('PROSE_WORKSHOP_OBSERVATIONS_MISSING');
    const knowledgeSet = new Set(distinct((card.levelFacts?.knowledgeFacts ?? [])
      .map((fact) => typeof fact === 'string' ? fact : fact?.text)));
    const isKnowledge = (fact) => {
      if (knowledgeSet.has(fact)) return true;
      const units = card.levelFacts?.writingUnits;
      if (units?.length) {
        const mapped = matchSourceWritingUnits(fact, units, {
          transform: (value) => atomizeDevelopmentFacts([value]).map(({ text }) => text),
        });
        return !mapped.fullyCovered || !mapped.observationOnly;
      }
      const frame = buildKnowledgeFrame([fact]);
      return frame.reported.length || frame.conditional.length || frame.knownRules.length || frame.uncertain.length;
    };
    // The archive/validation record is not the prompt. Reuse only whole
    // facts already selected for THIS scene. Long conditions are never cut.
    const selected = distinct(facts);
    const units = card.levelFacts?.writingUnits;
    const rawObservations = units?.filter((unit) => unit.role === 'observation' && !unit.conditions
      && hasNoActivationPrerequisites(unit) && /墙|地毯|灯|光|瓷砖|立柱|水|海|岛|沙|草|树|雪|街|建筑/u.test(unit.text))
      .map((unit) => unit.text).filter((value) => value.length <= 220);
    // Never guess the role of a shortened string. Keep original source-bound
    // observation units in the short writer packet; the untouched archive
    // still supplies complete rules to validation, not the model prompt.
    const current = rawObservations?.length ? distinct(rawObservations).slice(0, 3)
      : selected.filter((fact) => !isKnowledge(fact));
    observations = current.join('；');
    knowledge = selected.filter((fact) => isKnowledge(fact)
      && !current.some((visible) => visible.includes(fact))
      && !/极少情况|稀少情况|^在(?:某些|部分|少数)|通常包括|幻觉内容/u.test(fact)).slice(0, 2);
    const position = text(card.currentPosition || card.sourceScope?.location || card.entryPosition || card.previousPosition);
    movement = card.narrativeActionAuthority?.canRelocate === true
      ? `只写已结算的位移${position ? `，当前在${position}` : ''}，不继续行动`
      : `始终在${position || '当前位置'}观察，不行走`;
  }
  const boundaries = distinct(card.invariantFacts ?? []);
  const system = buildSceneWritingSystem(PROSE_WORKSHOP_SYSTEM, card);
  const tellingOrder = route
    ? '从起处开始，依次写经过途中、到达终点；每处另起自然段，不从终点倒叙。'
    : '开头写本次行动的即时所见，后文展开不同细节如何改变我的期待。';
  const editContext = `${line('人物底色', background.join('；'))}${line('眼下最想要', protagonist.currentNeed)}${line('本场关系', sceneIntention)}${line('口吻', protagonist.voiceBeat)}${line('前情', card.previousContext)}${line('仍成立', protagonist.continuity)}${line('身体', protagonist.condition)}${line('随身物品', inventoryText)}已完成：${action}；结果：${result}。${movement}。
所见（每项只展开一次）：
${observations}
${knowledge.length ? line('知识，不是新事件', knowledge.join('；')) : ''}${boundaries.length ? line('恒常边界', boundaries.join('；')) : ''}${protagonist.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY ? liveCharacterMemoryPrompt(protagonist) : cue ? line('可用也可不用的既有往事', cue) : '没有回忆素材，不编过去经历。\n'}`;
  const user = `写1000—1400汉字的完整小说，自然分段，不写标题、提纲、选项或摘要。
${editContext}${tellingOrder}把私心藏在偏爱、抱怨和不肯承认的话里，不直接说“我有私心”。长短句相间，少量克制幽默；每段带来新的东西，不靠比喻或守规汇报凑字。日常比较不是现场实物。${protagonist.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY ? '现实往事按上面授权，现场只用给定事实' : '只使用给定事实和既有往事'}，不补新实体、物资、伤势或异常；精确深度、材质、承重未知就不写，不再摸物、取物或测试。结尾停在当前真实细节，下一次行动留给玩家，不写回合、结算等任务词。`;
  const promptCharacters = system.length + user.length;
  if (promptCharacters > PROSE_WORKSHOP_MAX_CHARS) fail('PROSE_WORKSHOP_PACKET_TOO_LARGE');
  return { version: PROSE_WORKSHOP_VERSION, system, user, promptCharacters,
    editContext, nodeRequirements, publicationReady: false, runtimeEnabled: false };
}
