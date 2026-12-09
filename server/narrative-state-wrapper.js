/**
 * narrative-state 集成包装器
 *
 * 此文件提供一个轻量级的包装层，在不修改核心代码的情况下添加程序结算功能
 */

import { advanceNarrativeState, narrativeStateToConstraints, checkSevereWounds,
  isWoundIntensityKnown } from './narrative-state.js';

/**
 * 初始化 narrativeState（如果不存在）
 */
export function ensureNarrativeState(state = {}) {
  const previous = state?.narrativeState;
  return { ...state, narrativeState: previous && typeof previous === 'object' && !Array.isArray(previous)
    ? { ...previous } : { debts: [], wounds: [], hooks: [], unresolvedHooks: [] } };
}

/**
 * 包装场景生成，添加 narrative state 支持
 */
export function wrapSceneWithNarrativeState(scene, state, actionText) {
  // Prose, a requested action and a numerical cost are not settlement of a
  // persistent injury, debt or new event. The resolver already owns effects
  // and gameMeters' hooks. This compatibility wrapper advances only the
  // existing records; it must not infer extra penalties from literary words
  // or mutate the input before the complete illustrated turn commits.
  const current = ensureNarrativeState(state);
  const updatedNarrativeState = advanceNarrativeState(current.narrativeState);

  // 生成约束提示（供下次生成使用）
  const constraints = narrativeStateToConstraints(updatedNarrativeState);

  // 返回更新后的状态和场景
  return {
    scene,
    narrativeState: updatedNarrativeState,
    constraints,
  };
}

/**
 * 获取叙事状态约束（用于传递给 LLM）
 */
export function getNarrativeConstraints(state) {
  if (!state?.narrativeState) {
    return '';
  }

  return narrativeStateToConstraints(state.narrativeState);
}

/**
 * 检查是否有到期的债务需要兑现
 */
export function checkExpiredDebts(narrativeState) {
  if (!narrativeState || !narrativeState.debts) {
    return [];
  }

  return narrativeState.debts.filter(debt => debt.ttl <= 0);
}

/**
 * 获取叙事状态摘要（用于显示）
 */
export function getNarrativeStateSummary(narrativeState) {
  if (!narrativeState) {
    return null;
  }

  const debts = Array.isArray(narrativeState.debts) ? narrativeState.debts : [];
  const wounds = Array.isArray(narrativeState.wounds) ? narrativeState.wounds : [];
  const hooks = Array.isArray(narrativeState.unresolvedHooks) ? narrativeState.unresolvedHooks
    : Array.isArray(narrativeState.hooks) ? narrativeState.hooks : [];
  const summary = {
    activeDebts: debts.length,
    activeWounds: wounds.length,
    activeHooks: hooks.length,
    urgentDebts: debts.filter(d => d?.ttl <= 2).length,
    severeWounds: checkSevereWounds(narrativeState.wounds).length,
    unverifiedWounds: wounds.filter(wound => !isWoundIntensityKnown(wound)).length,
  };

  return summary;
}

/**
 * 环境变量开关
 */
export const USE_NARRATIVE_STATE = process.env.USE_NARRATIVE_STATE !== 'false';

/**
 * 辅助函数：在场景生成时自动应用 narrative state（如果启用）
 */
export function applyNarrativeStateIfEnabled(scene, state, actionText) {
  if (!USE_NARRATIVE_STATE) {
    return { scene, narrativeState: state.narrativeState };
  }

  return wrapSceneWithNarrativeState(scene, state, actionText);
}
