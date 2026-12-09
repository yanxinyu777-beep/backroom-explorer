/**
 * 层级可游戏性过滤系统
 *
 * 将层级分类为不同类型，决定是否可以作为普通游戏场景
 */

import { assessPlayability } from './level-facts.js';

/**
 * 层级分类
 */
export const LEVEL_CATEGORIES = {
  EXPLORABLE: 'explorable',           // 正常可探索层级
  SAFE_HAVEN: 'safe-haven',          // 安全休息层级
  OBSERVATORY: 'observatory',         // 不可观测层级（作为档案事件）
  NARRATIVE: 'narrative',             // 纯叙事页面（作为特殊章节素材）
  INSUFFICIENT: 'insufficient',       // 数据不足
  LETHAL: 'lethal',                  // 明确致死且无法行动
};

/**
 * 高级可游戏性判断
 *
 * 在基础 assessPlayability 之上增加更多规则
 */
export function assessAdvancedPlayability(facts, wikiMeta = {}) {
  // 先进行基础判断
  const basic = assessPlayability(facts);

  // 检查特殊情况
  const checks = {
    isTimeAnomalous: checkTimeAnomalous(facts),
    isObservationLimited: checkObservationLimited(facts),
    isPureNarrative: checkPureNarrative(facts, wikiMeta),
    isInstantDeath: checkInstantDeath(facts),
    hasActionSpace: checkActionSpace(facts),
  };

  // 时间异常层级（时间无法流动）
  if (checks.isTimeAnomalous) {
    return {
      playable: false,
      category: LEVEL_CATEGORIES.OBSERVATORY,
      reason: '时间流动异常，无法进行常规探索',
      checks,
    };
  }

  // 观测手段受限
  if (checks.isObservationLimited) {
    return {
      playable: false,
      category: LEVEL_CATEGORIES.OBSERVATORY,
      reason: '缺少有效观测手段，只能作为远景或档案事件',
      checks,
    };
  }

  // 纯叙事页面
  if (checks.isPureNarrative) {
    return {
      playable: false,
      category: LEVEL_CATEGORIES.NARRATIVE,
      reason: '主要为人物故事或叙事内容，不适合作为探索场景',
      checks,
    };
  }

  // 瞬间致死且无行动空间
  if (checks.isInstantDeath && !checks.hasActionSpace) {
    return {
      playable: false,
      category: LEVEL_CATEGORIES.LETHAL,
      reason: '进入后瞬间致死且无法行动，只能用于特殊死亡事件',
      checks,
    };
  }

  // 缺少行动空间
  if (!checks.hasActionSpace) {
    return {
      playable: false,
      category: LEVEL_CATEGORIES.INSUFFICIENT,
      reason: '缺少可操作的行动空间',
      checks,
    };
  }

  // 返回基础判断结果，附加检查详情
  return {
    ...basic,
    checks,
  };
}

/**
 * 检查时间异常
 */
function checkTimeAnomalous(facts) {
  const allText = [
    ...facts.space,
    ...facts.sensoryRules,
    ...facts.anomalies,
  ].join(' ');

  return /时间.*(?:停止|静止|不流动|冻结|无意义)|无法.*感知.*时间|时间.*不存在/i.test(allText);
}

/**
 * 检查观测手段受限
 */
function checkObservationLimited(facts) {
  const descriptions = [
    ...facts.space,
    ...facts.sensoryRules,
    ...facts.anomalies,
  ].map((value) => String(value || ''));

  // 完全黑暗且无其他感官
  const isCompleteDarkness = descriptions.some((text) => /完全.*黑暗|绝对.*黑暗|无法.*视物|视觉.*完全.*失效/i.test(text));
  const hasOtherSenses = descriptions.some((text) => /声音|气味|触感|温度/i.test(text));

  if (isCompleteDarkness && !hasOtherSenses) {
    return true;
  }

  // A window, wall or individual phenomenon may be impossible to observe
  // while the rest of the level remains fully explorable. Never let "无法"
  // in one source fact reach "观测" in another source fact.
  if (descriptions.some((text) => /(?:本层|整个(?:层级|空间)|此处|这里).{0,24}(?:无法观测|不可观察|无法感知)(?:周围|环境|任何事物|一切)|(?:无法观测|不可观察|无法感知)(?:周围|环境|任何事物|一切)/i.test(text))) {
    return true;
  }

  return false;
}

/**
 * 检查是否为纯叙事页面
 */
function checkPureNarrative(facts, wikiMeta = {}) {
  // 检查标题模式
  if (wikiMeta.title) {
    // 人物名字格式
    if (/^[A-Z][a-z]+\s+[A-Z][a-z]+$/.test(wikiMeta.title)) {
      return true;
    }
    // "XXX的故事"
    if (/的故事|的日记|的回忆|访谈|采访/.test(wikiMeta.title)) {
      return true;
    }
  }

  // 空间描述非常少，且没有异常、资源、危险
  const hasMinimalSpace = facts.space.length < 2;
  const hasNoAnomalies = facts.anomalies.length === 0;
  const hasNoResources = facts.resources.length === 0;
  const hasNoHazards = facts.hazards.length === 0;
  const hasNoEntities = facts.entities.length === 0;

  // 只有所有内容都缺失时才判定为纯叙事
  if (hasMinimalSpace && hasNoAnomalies && hasNoResources && hasNoHazards && hasNoEntities) {
    return true;
  }

  return false;
}

/**
 * 检查是否瞬间致死
 */
function checkInstantDeath(facts) {
  const allText = [
    ...facts.hazards,
    ...facts.entities,
    ...facts.anomalies,
  ].join(' ');

  return /瞬间.*(?:死亡|致命|消失)|立即.*(?:死亡|致命)|进入.*必.*死|无法.*生存|必然.*死亡/i.test(allText);
}

/**
 * 检查是否有行动空间
 */
function checkActionSpace(facts) {
  // 至少需要基本的空间描述
  if (facts.space.length === 0) {
    return false;
  }

  // 检查是否明确说明"无法移动"或"无法行动"
  const allText = [
    ...facts.space,
    ...facts.sensoryRules,
    ...facts.anomalies,
  ].join(' ');

  if (/无法.*(?:移动|行动|前进)|不能.*(?:移动|行动)|被.*固定|无法.*逃脱/i.test(allText)) {
    return false;
  }

  return true;
}

/**
 * 过滤层级列表，只保留可玩的
 */
export function filterPlayableLevels(levelsWithFacts) {
  return levelsWithFacts.filter(item => {
    const assessment = assessAdvancedPlayability(item.facts, {
      title: item.facts.identity.title,
    });

    return assessment.playable &&
      (assessment.category === LEVEL_CATEGORIES.EXPLORABLE ||
       assessment.category === LEVEL_CATEGORIES.SAFE_HAVEN);
  });
}

/**
 * 按分类分组层级
 */
export function groupLevelsByCategory(levelsWithFacts) {
  const groups = {
    [LEVEL_CATEGORIES.EXPLORABLE]: [],
    [LEVEL_CATEGORIES.SAFE_HAVEN]: [],
    [LEVEL_CATEGORIES.OBSERVATORY]: [],
    [LEVEL_CATEGORIES.NARRATIVE]: [],
    [LEVEL_CATEGORIES.INSUFFICIENT]: [],
    [LEVEL_CATEGORIES.LETHAL]: [],
  };

  for (const item of levelsWithFacts) {
    const assessment = assessAdvancedPlayability(item.facts, {
      title: item.facts.identity.title,
    });

    const category = assessment.category || LEVEL_CATEGORIES.INSUFFICIENT;
    groups[category].push({
      ...item,
      assessment,
    });
  }

  return groups;
}

/**
 * 生成可游戏性报告
 */
export function generatePlayabilityReport(levelsWithFacts) {
  const groups = groupLevelsByCategory(levelsWithFacts);

  const report = {
    total: levelsWithFacts.length,
    playable: groups[LEVEL_CATEGORIES.EXPLORABLE].length + groups[LEVEL_CATEGORIES.SAFE_HAVEN].length,
    categories: {
      explorable: groups[LEVEL_CATEGORIES.EXPLORABLE].length,
      safeHaven: groups[LEVEL_CATEGORIES.SAFE_HAVEN].length,
      observatory: groups[LEVEL_CATEGORIES.OBSERVATORY].length,
      narrative: groups[LEVEL_CATEGORIES.NARRATIVE].length,
      insufficient: groups[LEVEL_CATEGORIES.INSUFFICIENT].length,
      lethal: groups[LEVEL_CATEGORIES.LETHAL].length,
    },
    playableRate: levelsWithFacts.length > 0
      ? ((groups[LEVEL_CATEGORIES.EXPLORABLE].length + groups[LEVEL_CATEGORIES.SAFE_HAVEN].length) / levelsWithFacts.length * 100).toFixed(1)
      : 0,
  };

  return report;
}

/**
 * 特殊层级的人工标注（用于边缘情况）
 *
 * 对于自动判断不准确的层级，可以手动标注
 */
export const MANUAL_ANNOTATIONS = {
  'level-c-1296': {
    playable: false,
    category: LEVEL_CATEGORIES.NARRATIVE,
    reason: '纯人物故事页面，不应生成战区废墟行动场景',
  },
  // 可以添加更多手动标注
};

/**
 * 获取层级的最终可游戏性判断（优先使用手动标注）
 */
export function getFinalPlayability(facts, wikiMeta = {}) {
  const slug = facts.identity.slug;

  // 优先使用手动标注
  if (MANUAL_ANNOTATIONS[slug]) {
    return {
      ...MANUAL_ANNOTATIONS[slug],
      source: 'manual',
    };
  }

  // 使用自动判断
  const assessment = assessAdvancedPlayability(facts, wikiMeta);
  return {
    ...assessment,
    source: 'auto',
  };
}
