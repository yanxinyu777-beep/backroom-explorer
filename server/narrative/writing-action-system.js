import { activeJourneyWindow } from './journey-writing.js';
import { NEUTRAL_APPEARANCE_RULE } from './creative-detail-policy.js';

// Writing/editing share one responsibility at system priority. Only the
// server's operation enums select these static phrases. Raw choices, source
// facts, item names and route positions always remain in the user data.
export const WRITING_ACTION_RESPONSIBILITY = '你负责叙述，行动由玩家选择。只写已结算行动与结果，范围外的操作（包括尝试）留给玩家。心里话与普通冷热感可写；身体负担只按已知状态或本轮结算，缺粮不等于饥饿。往事按给定权限。未发生的动作不用声明；叙述范围不是角色的身体能力或世界规则。' + NEUTRAL_APPEARANCE_RULE;

const ACTION_SCOPES = Object.freeze({
  observe: '感知眼前环境',
  search: '在已结算搜索范围查看或轻触已有物件',
  retrieve: '取出本次指定的随身物品',
  approach: '沿本次已结算路径行走与感知',
  traverse: '沿本次已结算路径行走与感知',
  wait: '经历本次已结算的等待与感知',
  pickup: '拾取本次指定的现场物品',
  discard: '丢弃本次指定的随身物品',
  equip: '穿戴本次指定的随身物品',
  drink: '饮用本次指定的随身饮品',
  eat: '食用本次指定的随身食物',
  heal: '使用本次指定的医疗物品',
  battery: '为指定设备更换本次指定的电池',
  unlock: '用本次指定的钥匙或通行卡解锁',
  mark: '用指定工具完成本次指定的标记',
  operate: '完成本次指定的设备或物件操作',
  touch: '触碰本次指定的对象',
  interact: '完成本次指定的互动',
});
const CAPABILITY_SCOPES = Object.freeze({
  'retrieve-item': ACTION_SCOPES.retrieve,
  'write-or-mark': ACTION_SCOPES.mark,
  'pickup-item': ACTION_SCOPES.pickup,
  'touch-object': ACTION_SCOPES.touch,
  'change-posture': '作本次指定的姿态变化',
  'cut-or-pry': '用指定工具完成本次指定的切割或撬动',
  'bind-or-fix': '用指定材料完成本次指定的捆绑或固定',
  ignite: '用指定物品完成本次指定的点燃',
  'portable-light': '使用本次指定的照明物品',
  'precision-measure': '用指定工具完成本次指定的测量',
  'drink-item': ACTION_SCOPES.drink,
  'eat-item': ACTION_SCOPES.eat,
  'medical-item': ACTION_SCOPES.heal,
  'key-or-access-card': ACTION_SCOPES.unlock,
  'replace-battery': ACTION_SCOPES.battery,
  'equip-item': ACTION_SCOPES.equip,
  'discard-item': ACTION_SCOPES.discard,
});
const SEARCH_MOVEMENT_SCOPE = '搜索中的位移限于本次已结算范围';
const JOURNEY_SCOPE = '按已结算行程的先后顺序经过各处并感知';
const UNKNOWN_SCOPE = '仅采用资料明确给出的已发生结果，缺失的权限或结果保留未知';
const PURE_OBSERVATION_SCOPE = '感知眼前环境。呈现所见、所闻与心里反应，限于原地';
const SCOPE_PREFIX = '本次动作范围：';
const SCOPE_PARTS = new Set([...Object.values(ACTION_SCOPES), ...Object.values(CAPABILITY_SCOPES),
  SEARCH_MOVEMENT_SCOPE, JOURNEY_SCOPE, UNKNOWN_SCOPE, PURE_OBSERVATION_SCOPE]);

function writingScope(card) {
  const authority = card?.narrativeActionAuthority;
  const primary = typeof authority?.actionKind === 'string' && Object.hasOwn(ACTION_SCOPES, authority.actionKind)
    ? ACTION_SCOPES[authority.actionKind] : '';
  if (!primary) return UNKNOWN_SCOPE;
  if (['approach', 'traverse'].includes(authority.actionKind) && authority.canRelocate !== true) return UNKNOWN_SCOPE;
  const journey = Boolean(activeJourneyWindow(authority));
  const capabilities = (Array.isArray(authority.capabilityIds) ? authority.capabilityIds : [])
    .filter(capability => typeof capability === 'string' && Object.hasOwn(CAPABILITY_SCOPES, capability));
  const parts = [authority.actionKind === 'observe' && !capabilities.length ? PURE_OBSERVATION_SCOPE
    : journey && ['approach', 'traverse'].includes(authority.actionKind) ? JOURNEY_SCOPE : primary];
  if (journey && authority.actionKind === 'search') parts.push(JOURNEY_SCOPE);
  else if (authority.actionKind === 'search' && authority.canRelocate === true) parts.push(SEARCH_MOVEMENT_SCOPE);
  for (const capability of capabilities) parts.push(CAPABILITY_SCOPES[capability]);
  return [...new Set(parts)].join('；');
}

// A compiler can bind the complete system into its plan before measuring.
// Re-entering the central model boundary must not add a second permission
// block; changing cards must rebuild it rather than keep a stale scope.
function unwrappedWritingSystem(baseSystem) {
  let value = String(baseSystem ?? '');
  const prefix = `${WRITING_ACTION_RESPONSIBILITY}\n${SCOPE_PREFIX}`;
  while (value.startsWith(prefix)) {
    const end = value.indexOf('\n', prefix.length);
    const scope = value.slice(prefix.length, end < 0 ? undefined : end);
    if (!scope.endsWith('。') || !scope.slice(0, -1).split('；').every((part) => SCOPE_PARTS.has(part))) break;
    value = end < 0 ? '' : value.slice(end + 1);
  }
  return value;
}

export function buildSceneWritingSystem(baseSystem = '', card = {}) {
  return [WRITING_ACTION_RESPONSIBILITY, `${SCOPE_PREFIX}${writingScope(card)}。`,
    unwrappedWritingSystem(baseSystem)].filter(Boolean).join('\n');
}

/** Actual prompt characters after the same wrapping used at model dispatch.
 * Review protocols bypass writing responsibility, just as dispatch does. */
export function sceneWritingPromptCharacters(task = {}, card = {}) {
  const system = task.reviewStage ? String(task.system ?? '') : buildSceneWritingSystem(task.system, card);
  return system.length + String(task.user ?? '').length;
}
