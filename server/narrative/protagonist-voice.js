/**
 * 固定主人公底色与每次游戏的已确认往事；新的普通生活片段由模型实时创作。
 */
import { normalizeCharacterMemories } from '../../src/character-memory.js';
import { LIVE_CHARACTER_MEMORY_POLICY } from './character-memory.js';

export const PROTAGONIST_BACKGROUND = Object.freeze([
  '切入前过着普通的城市上班生活；这只是身世，不要每段都写公司、加班或职业梗',
  '层级知识来自当前资料与本局已经记录的经历',
  '允许克制的黑色幽默、抱怨和迟疑，情绪由眼前所见引出；不用网络热梗说话',
]);

// Canonical CHARACTER DATA, not a prewritten recollection or scene sequence.
// The production writer must create all prose itself. No stock micro-memory
// stories remain here; only already committed episodes may be recalled.
export const PROTAGONIST_FACTS = Object.freeze([
  '切入前是普通城市上班者',
]);

function confirmedMeter(player, key) {
  const raw = player?.[key];
  const numeric = typeof raw === 'number' || typeof raw === 'string' && raw.trim()
    ? Number(raw) : NaN;
  // Missing/malformed save fields are not evidence of thirst or injury.
  // Zero and nonempty numeric strings remain legitimate confirmed values.
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 100 ? numeric : 100;
}

function currentNeed(player) {
  const needs = [
    { value: confirmedMeter(player, 'hp'), threshold: 75, need: '想让已有的身体损耗得到缓解，不再继续受苦' },
    { value: confirmedMeter(player, 'hydration'), threshold: 70, need: '眼下想喝一口能放心咽下的水' },
    { value: confirmedMeter(player, 'energy'), threshold: 70, need: '想有个能稍歇一会儿、不再耗费力气的地方' },
  ].filter(({ value, threshold }) => value < threshold)
    .sort((left, right) => left.value / left.threshold - right.value / right.threshold);
  if (needs.length) return needs[0].need;

  // A selected action is not a personal need, and a layer's scarce resources
  // do not establish hunger/thirst. Leave unknown needs empty rather than
  // giving the writer a repeated "first observe/understand" task to narrate.
  return '';
}


function text(value = '') {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function hashString(value = '') {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function describeCondition(player = {}) {
  const hp = confirmedMeter(player, 'hp');
  const energy = confirmedMeter(player, 'energy');
  const hydration = confirmedMeter(player, 'hydration');
  const parts = [];

  parts.push(hp < 40 ? '已有身体损耗明显影响行动，不补伤因或部位' : hp < 75 ? '身体带着已有损耗，动作不能写得轻松' : '没有已确认的重伤');
  parts.push(energy < 35 ? '体力接近透支' : energy < 70 ? '疲劳已经影响动作节奏' : '体力仍能支撑谨慎行动');
  parts.push(hydration < 35 ? '口渴明显，但只能使用库存中确有的饮品' : hydration < 70 ? '已经有轻微缺水感' : '暂时没有强烈口渴');
  return parts.join('；');
}

function inventoryLine(inventory = []) {
  const entries = (Array.isArray(inventory) ? inventory : [])
    .map((item) => {
      const name = text(item?.name ?? item);
      const qty = Math.max(0, Number(item?.qty ?? 1));
      return name && qty > 0 ? `${name}×${qty}` : '';
    })
    .filter(Boolean);
  return entries.join('、') || '无可用随身物品';
}


function continuityLine(context = {}) {
  const delta = context.previousStateDelta && typeof context.previousStateDelta === 'object'
    ? Object.values(context.previousStateDelta).map(text).filter(Boolean)
    : [];
  const outcome = text(context.previousOutcome);
  const entries = [...new Set([outcome, ...delta])]
    .filter((entry) => entry && !/^(?:无|没有变化|暂无)$/u.test(entry));
  return entries.join('；').slice(0, 220) || '无';
}

function voiceBeat(levelSlug = '', levelTurn = 0) {
  const beats = [
    '可有一句很轻的自嘲，不要固定使用诸神、英雄、公司或KPI',
    '由眼前证据得出一句个人求生规则，不冒充档案真理',
    '不写格言和笑话，只用一个克制动作表现不肯放弃',
    '允许一句短促的恼怒或粗口，但不抖机灵',
  ];
  return beats[hashString(`${levelSlug}|${levelTurn}|voice`) % beats.length];
}

function embodiedAnchor({ player = {}, authorizedEffects = {}, levelTurn = 0 } = {}) {
  const hp = confirmedMeter(player, 'hp');
  const energy = confirmedMeter(player, 'energy');
  const hydration = confirmedMeter(player, 'hydration');
  const hpDelta = Number(authorizedEffects.hp ?? 0);
  const energyDelta = Number(authorizedEffects.energy ?? 0);
  const hydrationDelta = Number(authorizedEffects.hydration ?? 0);
  const sanityDelta = Number(authorizedEffects.sanity ?? 0);

  if (hpDelta < 0 || hp < 60) return '已有身体损耗与动作限制，不补伤因或部位';
  if (hydration < 60 || hydrationDelta <= -10) return '缺水：口腔、喉咙或吞咽';
  // A one-point observation cost is not physical collapse. Name one channel,
  // not a list that the weak model will repeatedly expand across paragraphs.
  if (energyDelta <= -10 || energy < 65) return energy < 35
    ? '腿脚疲劳，影响站稳；其他部位不展开'
    : '腿脚略有疲劳，仍能站稳；其他部位不展开';
  if (sanityDelta < 0) return '精神压力：注意力与判断';
  return '无显著身体负担，不必描写身体；轻微数值消耗不等于疲劳或受伤';
}

export function buildProtagonistVoice({
  level = {},
  action = '',
  context = {},
  allowedFacts = [],
  inventory = [],
  authorizedEffects = {},
} = {}) {
  return {
    perspective: '第一人称“我”',
    background: [...PROTAGONIST_BACKGROUND],
    backgroundFacts: [...PROTAGONIST_FACTS],
    currentNeed: currentNeed(context.player),
    memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY,
    personalMemories: normalizeCharacterMemories(context.characterMemories ?? []),
    memoryCueKind: 'realtime-personal-memories',
    memoryCue: '',
    condition: describeCondition(context.player ?? {}),
    continuity: continuityLine(context),
    inventory: inventoryLine(inventory),
    voiceBeat: voiceBeat(level.slug, context.levelTurn),
    embodiedAnchor: embodiedAnchor({
      player: context.player,
      authorizedEffects,
      levelTurn: context.levelTurn,
    }),
  };
}
