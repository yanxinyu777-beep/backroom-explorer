/**
 * 冷铁叙事结算系统
 *
 * 三类长期记忆：
 * 1. hooks（伏笔）- 已有，延续现有机制
 * 2. debts（债务）- 玩家做出的承诺、约定、交换条件
 * 3. wounds（伤害）- 玩家受到的持续性伤害和状态异常
 *
 * 冷铁原则：
 * - 程序性：结果由系统决定，不是 LLM 自由发挥
 * - 克制：小代价比大灾难更紧张
 * - 累积：微小变化叠加成长期后果
 * - 兑现：埋下的线索必须在合理时机兑现
 */

import crypto from 'node:crypto';

// ==================== 债务系统 ====================

/**
 * 债务类型
 */
export const DEBT_TYPES = {
  PROMISE: { severity: 'medium', maxTtl: 8 },      // 承诺（"我会回来找你"）
  BARGAIN: { severity: 'high', maxTtl: 6 },        // 交换条件（"给我这个，我就告诉你"）
  WITNESS: { severity: 'low', maxTtl: 10 },        // 见证者（"有东西看到了你"）
  STOLEN: { severity: 'medium', maxTtl: 12 },      // 盗取物品（"这不属于你"）
  TRESPASS: { severity: 'low', maxTtl: 5 },        // 闯入禁地（"你不该来这里"）
};

/**
 * 创建一个债务
 */
export function createDebt(type, description, options = {}) {
  const debtType = DEBT_TYPES[type] || DEBT_TYPES.PROMISE;

  return {
    type,
    description: String(description).trim(),
    severity: options.severity || debtType.severity,
    ttl: Number(options.ttl ?? debtType.maxTtl),
    createdAt: options.createdAt || Date.now(),
    sourceRef: options.sourceRef || null,
    meta: options.meta || {},
  };
}

/**
 * 推进债务（每回合 ttl - 1，到期触发）
 */
export function advanceDebts(debts, newDebt = null) {
  const list = Array.isArray(debts) ? debts.filter(d => d && typeof d === 'object') : [];

  // 推进现有债务
  const advanced = list
    .map(debt => ({
      ...debt,
      ttl: Number(debt.ttl ?? 0) - 1,
    }))
    .filter(debt => Number(debt.ttl ?? 0) > 0);

  // 添加新债务
  if (newDebt && typeof newDebt === 'object' && newDebt.description) {
    advanced.push(newDebt);
  }

  // 最多保留 5 个债务
  return advanced.slice(-5);
}

/**
 * 检查是否有债务到期（ttl <= 2）
 */
export function checkDueDebts(debts) {
  const list = Array.isArray(debts) ? debts : [];
  return list.filter(debt => Number(debt.ttl ?? 0) <= 2 && Number(debt.ttl ?? 0) > 0);
}

/**
 * 移除已兑现的债务
 */
export function resolveDebt(debts, debtToResolve) {
  const list = Array.isArray(debts) ? debts : [];
  return list.filter(debt => debt !== debtToResolve);
}

// ==================== 伤害系统 ====================

/**
 * 伤害类型
 */
export const WOUND_TYPES = {
  PHYSICAL: { severity: 'high', decay: 1 },        // 物理伤害（摔伤、擦伤）
  EXHAUSTION: { severity: 'medium', decay: 2 },    // 疲劳（缺乏休息）
  HUNGER: { severity: 'medium', decay: 1 },        // 饥饿
  THIRST: { severity: 'high', decay: 1 },          // 口渴
  INFECTION: { severity: 'high', decay: 0 },       // 感染（不会自然衰减）
  DISORIENTED: { severity: 'low', decay: 3 },      // 迷失方向
  PARANOIA: { severity: 'low', decay: 2 },         // 偏执
  POISONED: { severity: 'high', decay: 1 },        // 中毒
};

// Old prose-derived records used strings such as "moderate" as intensity.
// They are unknown evidence, not zero injury and not a usable NaN penalty.
const woundNumber = value => (typeof value === 'number'
  || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value))
  && Number(value) >= 0 ? Number(value) : null;
export const isWoundIntensityKnown = wound => {
  const value = woundNumber(wound?.intensity);
  return value !== null && value <= 100;
};

/**
 * 创建一个伤害
 */
export function createWound(type, description, options = {}) {
  const woundType = WOUND_TYPES[type] || WOUND_TYPES.PHYSICAL;
  const intensity = woundNumber(options.intensity === undefined ? 100 : options.intensity);
  const decay = woundNumber(options.decay === undefined ? woundType.decay : options.decay);
  if (intensity === null || intensity > 100 || decay === null) throw new TypeError('Invalid wound intensity or decay');

  return {
    type,
    description: String(description).trim(),
    severity: options.severity || woundType.severity,
    intensity, // 0-100，影响行动能力
    decay, // 每回合自然衰减
    createdAt: options.createdAt || Date.now(),
    sourceRef: options.sourceRef || null,
    meta: options.meta || {},
  };
}

/**
 * 推进伤害（每回合根据 decay 降低 intensity）
 */
export function advanceWounds(wounds, newWound = null) {
  const list = Array.isArray(wounds) ? wounds.filter(w => w && typeof w === 'object') : [];

  // 推进现有伤害
  const advanced = list
    .map(wound => {
      const decay = woundNumber(wound.decay === undefined ? 1 : wound.decay);
      if (!isWoundIntensityKnown(wound) || decay === null) return { ...wound };
      const newIntensity = Math.max(0, Number(wound.intensity) - decay);

      return {
        ...wound,
        intensity: newIntensity,
      };
    })
    .filter(wound => !isWoundIntensityKnown(wound) || Number(wound.intensity) > 0);

  // 添加新伤害
  if (newWound && typeof newWound === 'object' && newWound.description) {
    advanced.push(newWound);
  }

  // 最多保留 5 个伤害
  return advanced.slice(-5);
}

/**
 * 检查严重伤害（intensity >= 60）
 */
export function checkSevereWounds(wounds) {
  const list = Array.isArray(wounds) ? wounds : [];
  return list.filter(wound => isWoundIntensityKnown(wound) && Number(wound.intensity) >= 60);
}

/**
 * 计算伤害对行动能力的影响（0-100，100 = 完全健康）
 */
export function calculateMobility(wounds) {
  const list = Array.isArray(wounds) ? wounds : [];

  if (list.length === 0) return 100;
  if (list.some(wound => !isWoundIntensityKnown(wound))) return null;

  // 高严重度伤害影响更大，但使用更合理的系数
  const totalPenalty = list.reduce((sum, wound) => {
    const intensity = Number(wound.intensity ?? 0);
    const multiplier = wound.severity === 'high' ? 0.8 : wound.severity === 'medium' ? 0.5 : 0.2;
    return sum + (intensity * multiplier);
  }, 0);

  return Math.max(0, Math.round(100 - totalPenalty));
}

/**
 * 治疗伤害（降低 intensity）
 */
export function healWound(wounds, woundToHeal, healAmount = 30) {
  const list = Array.isArray(wounds) ? wounds : [];
  const amount = woundNumber(healAmount);
  if (amount === null) throw new TypeError('Invalid wound healing amount');

  return list.map(wound => {
    if (wound === woundToHeal && isWoundIntensityKnown(wound)) {
      return {
        ...wound,
        intensity: Math.max(0, Number(wound.intensity) - amount),
      };
    }
    return wound;
  });
}

// ==================== 统一的游戏状态 ====================

/**
 * 扩展的 INITIAL_METERS（向后兼容）
 */
export const INITIAL_NARRATIVE_STATE = {
  // 原有 meters
  noiseLevel: 0,
  exposure: 0,
  entityAwareness: 0,
  consecutiveQuiet: 0,
  consecutiveExposed: 0,
  unresolvedHooks: [],

  // 新增：长期状态
  debts: [],      // 债务列表
  wounds: [],     // 伤害列表
  mobility: 100,  // 行动能力（0-100）
};

/**
 * 推进叙事状态（每回合调用）
 */
export function advanceNarrativeState(state, newElements = {}) {
  const prevState = state || INITIAL_NARRATIVE_STATE;

  // 推进伏笔（保持兼容）
  const unresolvedHooks = Array.isArray(prevState.unresolvedHooks)
    ? prevState.unresolvedHooks.map(hook => ({ ...hook, ttl: (hook.ttl ?? 0) - 1 })).filter(h => h.ttl > 0)
    : [];

  if (newElements.newHook) {
    unresolvedHooks.push({ text: newElements.newHook, ttl: 3 });
  }

  // 推进债务
  const debts = advanceDebts(prevState.debts, newElements.newDebt);

  // 推进伤害
  const wounds = advanceWounds(prevState.wounds, newElements.newWound);

  // 计算行动能力
  const mobility = calculateMobility(wounds);

  return {
    ...prevState,
    unresolvedHooks: unresolvedHooks.slice(-3),
    debts,
    wounds,
    mobility,
  };
}

/**
 * 生成约束文本（给 LLM 的指令）
 */
export function narrativeStateToConstraints(state) {
  const lines = [];

  // 债务约束
  const dueDebts = checkDueDebts(state.debts);
  if (dueDebts.length > 0) {
    for (const debt of dueDebts) {
      lines.push(`⚠️ 债务到期：${debt.description}（剩余 ${debt.ttl} 回合）`);
    }
  }

  // 伤害约束
  const severeWounds = checkSevereWounds(state.wounds);
  if (severeWounds.length > 0) {
    for (const wound of severeWounds) {
      lines.push(`🩹 严重伤害：${wound.description}（强度 ${wound.intensity}%）`);
    }
  }

  // 行动能力约束
  if (Number.isFinite(state.mobility) && state.mobility < 70) {
    lines.push(`🚶 行动受限：当前行动能力 ${state.mobility}%，角色移动困难、动作迟缓`);
  }
  if ((state.wounds ?? []).some(wound => !isWoundIntensityKnown(wound))) {
    lines.push('旧状态缺少可核验的数值，不据此补写具体伤病或额外行动限制。');
  }

  return lines.join('\n');
}

/**
 * 从场景中提取新的叙事元素
 */
export function extractNarrativeElements(scene) {
  const elements = {};

  // 提取伏笔（保持兼容）
  if (scene.unresolvedHook) {
    elements.newHook = String(scene.unresolvedHook).trim();
  }

  // 提取债务（新增字段）
  if (scene.newDebt && typeof scene.newDebt === 'object') {
    elements.newDebt = createDebt(
      scene.newDebt.type || 'PROMISE',
      scene.newDebt.description,
      scene.newDebt
    );
  }

  // 提取伤害（新增字段）
  if (scene.newWound && typeof scene.newWound === 'object') {
    elements.newWound = createWound(
      scene.newWound.type || 'PHYSICAL',
      scene.newWound.description,
      scene.newWound
    );
  }

  return elements;
}

/**
 * 序列化叙事状态（用于存储）
 */
export function serializeNarrativeState(state) {
  return {
    noiseLevel: state.noiseLevel ?? 0,
    exposure: state.exposure ?? 0,
    entityAwareness: state.entityAwareness ?? 0,
    consecutiveQuiet: state.consecutiveQuiet ?? 0,
    consecutiveExposed: state.consecutiveExposed ?? 0,
    unresolvedHooks: (state.unresolvedHooks ?? []).map(h => ({
      text: h.text,
      ttl: h.ttl,
    })),
    debts: (state.debts ?? []).map(d => ({
      type: d.type,
      description: d.description,
      severity: d.severity,
      ttl: d.ttl,
      createdAt: d.createdAt,
      sourceRef: d.sourceRef,
      meta: d.meta,
    })),
    wounds: (state.wounds ?? []).map(w => ({
      type: w.type,
      description: w.description,
      severity: w.severity,
      intensity: w.intensity,
      decay: w.decay,
      createdAt: w.createdAt,
      sourceRef: w.sourceRef,
      meta: w.meta,
    })),
    mobility: state.mobility ?? 100,
  };
}
