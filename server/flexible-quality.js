/**
 * 改进的叙事质量判断系统
 *
 * 修复问题：
 * 1. 500字硬门槛之上，以900-1400字作为章节化叙事的弹性目标
 * 2. 质量优先 → 不再为了凑字数而降低质量
 * 3. 场景类型差异 → 不同类型场景有不同的合理长度
 */

/**
 * 场景类型定义
 */
export const SCENE_TYPES = {
  OPENING: 'opening',           // 开场（描述空间，较长）
  EXPLORATION: 'exploration',   // 探索（详细观察，较长）
  ACTION: 'action',             // 行动（紧凑快速，中等）
  OBSERVATION: 'observation',   // 观察（细节丰富，较长）
  TRANSITION: 'transition',     // 转场（简洁过渡，较短）
  DIALOGUE: 'dialogue',         // 对话（交互为主，中等）
  CRISIS: 'crisis',             // 危机（紧张简洁，中等）
};

/**
 * 不同场景类型的长度标准
 */
export const LENGTH_STANDARDS = {
  opening: {
    min: 900,
    target: 1150,
    max: 1400,
    name: '开场',
  },
  exploration: {
    min: 850,
    target: 1100,
    max: 1400,
    name: '探索',
  },
  observation: {
    min: 850,
    target: 1100,
    max: 1400,
    name: '观察',
  },
  action: {
    min: 800,
    target: 1000,
    max: 1350,
    name: '行动',
  },
  transition: {
    min: 750,
    target: 950,
    max: 1250,
    name: '转场',
  },
  dialogue: {
    min: 800,
    target: 1000,
    max: 1350,
    name: '对话',
  },
  crisis: {
    min: 800,
    target: 1000,
    max: 1350,
    name: '危机',
  },
  default: {
    min: 800,
    target: 1000,
    max: 1400,
    name: '通用',
  },
};

/**
 * 根据上下文推断场景类型
 */
export function inferSceneType(context = {}) {
  const { turnNumber, actionText, levelSlug, prevSceneType } = context;

  // 开场
  if (turnNumber === 0 || turnNumber === 1) {
    return SCENE_TYPES.OPENING;
  }

  // 根据行动文本推断
  if (actionText) {
    const action = String(actionText).toLowerCase();

    if (/观察|检查|查看|审视|打量/.test(action)) {
      return SCENE_TYPES.OBSERVATION;
    }

    if (/对话|交谈|询问|回答|说/.test(action)) {
      return SCENE_TYPES.DIALOGUE;
    }

    if (/穿过|进入|离开|前往|移动/.test(action)) {
      return SCENE_TYPES.TRANSITION;
    }

    if (/逃跑|躲避|攻击|抵抗|防御/.test(action)) {
      return SCENE_TYPES.CRISIS;
    }

    if (/搜索|探索|寻找/.test(action)) {
      return SCENE_TYPES.EXPLORATION;
    }

    // 其他行动
    return SCENE_TYPES.ACTION;
  }

  // 默认
  return SCENE_TYPES.EXPLORATION;
}

/**
 * 获取场景的长度标准
 */
export function getLengthStandard(sceneType) {
  return LENGTH_STANDARDS[sceneType] || LENGTH_STANDARDS.default;
}

/**
 * 弹性长度判断
 */
export function validateNarrativeLength(narrative, sceneType, context = {}) {
  const text = String(narrative || '');
  const chineseChars = (text.match(/\p{Script=Han}/gu) || []).length;

  const standard = getLengthStandard(sceneType);

  const result = {
    length: chineseChars,
    sceneType,
    standard,
    passed: true,
    severity: 'none',
    message: '',
  };

  // 用户硬下限：500字
  if (chineseChars < 500) {
    result.passed = false;
    result.severity = 'critical';
    result.message = `内容严重不足（${chineseChars}字），必须至少500字`;
    return result;
  }

  // 场景类型的最低标准
  if (chineseChars < standard.min) {
    result.passed = false;
    result.severity = 'high';
    result.message = `${standard.name}场景长度不足（${chineseChars}字），建议至少${standard.min}字`;
    return result;
  }

  // 目标范围
  if (chineseChars >= standard.target && chineseChars <= standard.max) {
    result.severity = 'none';
    result.message = `长度理想（${chineseChars}字）`;
    return result;
  }

  // 接近目标（min 到 target 之间）
  if (chineseChars >= standard.min && chineseChars < standard.target) {
    result.severity = 'low';
    result.message = `长度可接受（${chineseChars}字），建议扩展到${standard.target}字左右`;
    return result;
  }

  // 超出上限
  if (chineseChars > standard.max) {
    result.passed = false;
    result.severity = 'medium';
    result.message = `${standard.name}场景过长（${chineseChars}字），建议不超过${standard.max}字`;
    return result;
  }

  return result;
}

/**
 * 质量优先的综合判断
 *
 * 原则：
 * 1. 内容质量 > 字数
 * 2. 500字是硬底线，900-1400字是主要目标
 * 3. 场景类型决定合理长度范围
 */
export function comprehensiveQualityCheck(scene, sceneType, context = {}) {
  const narrative = String(scene?.narrative || '');
  const chineseChars = (narrative.match(/\p{Script=Han}/gu) || []).length;

  // 长度判断
  const lengthCheck = validateNarrativeLength(narrative, sceneType, context);

  // 内容质量判断
  const qualityIssues = [];

  // 检查空洞重复
  const sentences = narrative.split(/[。！？]/);
  const uniqueSentences = new Set(sentences.map(s => s.trim()).filter(Boolean));
  if (uniqueSentences.size < sentences.length * 0.8) {
    qualityIssues.push('存在较多重复内容');
  }

  // 检查段落结构
  const paragraphs = narrative.split(/\n\s*\n/).filter(Boolean);
  if (paragraphs.length < 3) {
    qualityIssues.push('段落过少，建议分为7-12段');
  }

  // 检查每段长度
  const shortParagraphs = paragraphs.filter(p => {
    const pChars = (p.match(/\p{Script=Han}/gu) || []).length;
    return pChars < 50;
  });

  if (shortParagraphs.length > paragraphs.length * 0.3) {
    qualityIssues.push('部分段落过短');
  }

  // 综合判断
  const result = {
    lengthCheck,
    qualityIssues,
    passed: lengthCheck.passed && qualityIssues.length === 0,
    overallSeverity: lengthCheck.severity,
  };

  // 如果有质量问题，提升严重程度
  if (qualityIssues.length > 0) {
    if (result.overallSeverity === 'none') {
      result.overallSeverity = 'low';
    } else if (result.overallSeverity === 'low') {
      result.overallSeverity = 'medium';
    }
  }

  return result;
}

/**
 * 生成反馈消息
 */
export function generateLengthFeedback(check) {
  const { lengthCheck, qualityIssues } = check;

  const messages = [];

  // 长度反馈
  if (lengthCheck.severity === 'critical') {
    messages.push(`❌ ${lengthCheck.message}`);
  } else if (lengthCheck.severity === 'high') {
    messages.push(`⚠️  ${lengthCheck.message}`);
  } else if (lengthCheck.severity === 'medium') {
    messages.push(`⚠️  ${lengthCheck.message}`);
  } else if (lengthCheck.severity === 'low') {
    messages.push(`💡 ${lengthCheck.message}`);
  } else {
    messages.push(`✅ ${lengthCheck.message}`);
  }

  // 质量反馈
  if (qualityIssues.length > 0) {
    messages.push('\n内容质量提示：');
    qualityIssues.forEach(issue => {
      messages.push(`  - ${issue}`);
    });
  }

  return messages.join('\n');
}

/**
 * 向后兼容的接口：返回是否通过最低标准
 */
export function meetsMinimumLength(narrative, sceneType = 'default') {
  const check = validateNarrativeLength(narrative, sceneType);
  return check.length >= 500;
}
