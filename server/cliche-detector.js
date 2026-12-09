/**
 * AI套话检测与监控系统
 *
 * 检测并标记叙事中的AI常用套话和陈词滥调
 */

/**
 * AI套话词典
 */
export const AI_CLICHES = {
  // 系统语言
  systemLanguage: [
    /理智值/g,
    /san\s*值/gi,
    /精神污染/g,
    /精神伤害/g,
    /疯狂值/g,
    /心智值/g,
  ],

  // 模糊感受
  vagueFeeling: [
    /空气中弥漫着/g,
    /仿佛.*?的气息/g,
    /似乎.*?在.*?/g,
    /好像.*?要.*?/g,
    /不祥的预感/g,
    /莫名的恐惧/g,
    /说不出.*?感觉/g,
    /一种.*?的感觉/g,
  ],

  // 时间陈词
  timeCliche: [
    /时间仿佛静止/g,
    /时间似乎.*?了/g,
    /仿佛过了.*?世纪/g,
    /每一秒都.*?漫长/g,
  ],

  // 生理反应强加
  forcedPhysiology: [
    /心跳加速/g,
    /心跳.*?停/g,
    /呼吸.*?急促/g,
    /冷汗.*?流/g,
    /背脊发凉/g,
    /汗毛.*?竖/g,
    /头皮发麻/g,
  ],

  // 意识强加
  forcedAwareness: [
    /你意识到/g,
    /你感觉到/g,
    /你突然意识到/g,
    /你隐约感觉/g,
    /你本能地.*?感到/g,
  ],

  // 形容词堆砌
  adjectivePile: [
    /诡异.*?恐怖.*?阴森/g,
    /黑暗.*?潮湿.*?腐朽/g,
    /诡异.*?的.*?感觉/g,
    /诡异.*?的.*?气氛/g,
  ],

  // 比喻滥用
  metaphorAbuse: [
    /像是.*?又像是/g,
    /仿佛.*?一般/g,
    /宛如.*?般/g,
    /如同.*?一样/g,
  ],

  // 威胁空话
  emptyThreat: [
    /危险.*?迫近/g,
    /时间不多了/g,
    /.*?正在.*?逼近/g,
    /形势.*?危急/g,
  ],

  // 安全层情绪强加（特定层级检测）
  safeLayerHostility: [
    /枕头.*?似乎.*?有.*?恶意/g,
    /安全.*?层.*?隐藏.*?危险/g,
    /看似.*?安全.*?实则/g,
  ],
};

/**
 * 检测文本中的AI套话
 */
export function detectAICliches(text, levelSlug = '') {
  if (!text || typeof text !== 'string') {
    return { found: [], count: 0, severity: 'none' };
  }

  const found = [];
  let totalCount = 0;
  const editorialHints = [];

  // 检测所有类别
  for (const [category, patterns] of Object.entries(AI_CLICHES)) {
    for (const pattern of patterns) {
      const matches = text.match(pattern);
      if (matches) {
        found.push({
          category,
          pattern: pattern.source,
          matches: matches.map(m => m.toString()),
          count: matches.length,
        });
        totalCount += matches.length;
      }
    }
  }

  // A word count cannot distinguish negation, personal unease and a real
  // world threat. Keep the signal separate on EVERY layer; source/action
  // gates, not a five-slug blacklist, judge unsupported entities or danger.
  const emotionalWords = text.match(/威胁|危险|恐怖|诡异|不安/gu) || [];
  if (emotionalWords.length >= 3) editorialHints.push({
    kind: 'emotion-word-density', count: emotionalWords.length,
    samples: [...new Set(emotionalWords)], factualVerdict: false, literaryVerdict: false,
  });

  // 判断严重程度
  let severity = 'none';
  if (totalCount >= 10) {
    severity = 'severe';
  } else if (totalCount >= 5) {
    severity = 'high';
  } else if (totalCount >= 2) {
    severity = 'medium';
  } else if (totalCount >= 1) {
    severity = 'low';
  }

  return {
    found,
    count: totalCount,
    severity,
    editorialHints,
  };
}

/**
 * 生成套话检测报告
 */
export function generateClicheReport(detection) {
  const hints = detection.editorialHints ?? [];
  if (detection.count === 0) {
    if (hints.length) return '编辑线索（仅供编辑参考，不代表事实或文学结论）：情绪词较集中，应结合实际语境阅读。';
    return '✅ 无AI套话';
  }

  const lines = [`⚠️  检测到 ${detection.count} 个AI套话（${detection.severity}）：`];

  // 按类别分组
  const byCategory = {};
  for (const item of detection.found) {
    if (!byCategory[item.category]) {
      byCategory[item.category] = [];
    }
    byCategory[item.category].push(item);
  }

  for (const [category, items] of Object.entries(byCategory)) {
    const categoryName = getCategoryName(category);
    lines.push(`\n${categoryName}:`);

    for (const item of items) {
      lines.push(`  - ${item.matches.join(', ')} (${item.count}次)`);
    }
  }

  if (hints.length) lines.push('\n情绪词密度仅供编辑参考，不代表新增威胁或不合格。');
  return lines.join('\n');
}

/**
 * 获取类别中文名
 */
function getCategoryName(category) {
  const names = {
    systemLanguage: '系统语言',
    vagueFeeling: '模糊感受',
    timeCliche: '时间陈词',
    forcedPhysiology: '生理反应强加',
    forcedAwareness: '意识强加',
    adjectivePile: '形容词堆砌',
    metaphorAbuse: '比喻滥用',
    emptyThreat: '威胁空话',
    safeLayerHostility: '安全层敌意强加',
    safeLayerMisuse: '安全层误用',
  };

  return names[category] || category;
}

/**
 * 高频短语统计
 */
export function trackHighFrequencyPhrases(text, existingStats = {}) {
  if (!text || typeof text !== 'string') {
    return existingStats;
  }

  const stats = { ...existingStats };

  // 常见的重复短语模式
  const phrasePatterns = [
    /你.*?地.*?/g,
    /.*?的.*?感/g,
    /一.*?的.*?/g,
    /.*?似乎.*?/g,
    /.*?仿佛.*?/g,
  ];

  for (const pattern of phrasePatterns) {
    const matches = text.match(pattern);
    if (matches) {
      for (const match of matches) {
        const key = match.slice(0, 20); // 取前20字符作为key
        stats[key] = (stats[key] || 0) + 1;
      }
    }
  }

  return stats;
}

/**
 * 生成高频短语报告
 */
export function generateFrequencyReport(stats, threshold = 5) {
  const entries = Object.entries(stats)
    .filter(([phrase, count]) => count >= threshold)
    .sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    return '✅ 无高频重复短语';
  }

  const lines = [`⚠️  高频短语（出现 >=${threshold} 次）：`];

  for (const [phrase, count] of entries.slice(0, 10)) {
    lines.push(`  - "${phrase}" (${count}次)`);
  }

  return lines.join('\n');
}

/**
 * 机检叙事问题（LLM 无法自我约束的计数型规则，交给代码把关）
 *
 * 覆盖分析报告中的：测量仪器化、系统语言入正文、超长句、绝对化词堆砌。
 * 每类给出实际计数与阈值，超阈值才计入 severity，避免误伤。
 */
export function detectMechanicalIssues(text) {
  if (!text || typeof text !== 'string') {
    return { issues: [], count: 0, severity: 'none', editorialHints: [] };
  }

  const issues = [];
  const editorialHints = [];

  // 1. 测量仪器化：只统计真正精确的物理量、序数和三以上的连续计数。
  // “一步”“一道”“一层”是正常中文叙事，不应因为量词本身被误判为仪器报告。
  const NUMBER = '[\\d０-９一二三四五六七八九十百千零两]+';
  const PRECISE_UNIT = '(?:毫米|厘米|公分|米|公里|分钟|秒钟|秒|小时|摄氏度|℃|度|点|%|％|升|毫升|米每分)';
  const COUNT_UNIT = '(?:盏|道|个|块|排|根|条|扇|级|层|处|步|格|间|滴|团|缕|只|次|遍|阶|座|圈)';
  const THREE_OR_MORE = '(?:[3-9３-９]|[1-9１-９]\\d+|[一二两]?十[一二三四五六七八九]?|[三四五六七八九百千][一二三四五六七八九十百千零]*)';
  const precisePattern = new RegExp(`${NUMBER}\\s*${PRECISE_UNIT}`, 'g');
  const ordinalPattern = new RegExp(`第\\s*${NUMBER}\\s*${COUNT_UNIT}`, 'g');
  // 负向后视避免把“第三道”同时算作序数和“三道”。
  const repeatedCountPattern = new RegExp(`(?<!第)${THREE_OR_MORE}\\s*${COUNT_UNIT}`, 'g');
  const fractionPattern = /[\d０-９一二三四五六七八九十百千零两]+\s*分之\s*[\d０-９一二三四五六七八九十百千零两]+/g;

  const rawMeasures = [
    ...(text.match(precisePattern) || []),
    ...(text.match(ordinalPattern) || []),
    ...(text.match(repeatedCountPattern) || []),
  ];
  const fractions = new Set(text.match(fractionPattern) || []);
  // 剔除被分数表达"包住"的假匹配（如"三分之一"中的"一"不应单独算一个量词）
  const measures = rawMeasures.filter((m) => ![...fractions].some((f) => f.includes(m)));

  if (measures.length > 4) {
    issues.push({
      type: 'overMeasurement',
      count: measures.length,
      threshold: 4,
      samples: measures.slice(0, 6),
    });
  }

  // 2. 系统语言入正文：游戏术语不该出现在小说正文里。
  const systemPattern = /(?:体力条|血条|生命值|耐力值|饱食度|水分值)|(?:体力|理智|生命|血量|精神|水分|饥饿)\s*[+\-－]\s*\d+|(?:掉|减|扣|降)了?\s*[\d一二三四五六七八九十]+\s*点/g;
  const systemHits = text.match(systemPattern) || [];
  if (systemHits.length > 0) {
    issues.push({
      type: 'systemLanguageInProse',
      count: systemHits.length,
      threshold: 0,
      samples: [...new Set(systemHits)].slice(0, 6),
    });
  }

  // 3. 超长句：文学叙事允许有节奏较长的句子；只拦截大面积失控的超长句。
  const sentences = text.split(/[。！？；\n]+/).map((s) => s.trim()).filter(Boolean);
  const longSentences = sentences.filter((s) => s.length > 140);
  if (longSentences.length > 4) {
    issues.push({
      type: 'longSentences',
      count: longSentences.length,
      threshold: 4,
      samples: longSentences.slice(0, 3).map((s) => s.slice(0, 30) + '…'),
    });
  }

  // 4. Word density cannot decide whether an assertion is sourced or whether
  // a novel is good. "每一寸" may restate a real lighting rule; "完全" may
  // describe a thought, a denial or a comparison. Preserve the editing hint,
  // but leave factual absence/scope and genuine repetition to their own gates.
  const absolutePattern = /完全|没有任何|没有半点|分毫不差|一模一样|完全一致|毫无二致|每一(?:块|个|处|道|寸)/g;
  const absolutes = text.match(absolutePattern) || [];
  if (absolutes.length > 3) {
    editorialHints.push({
      type: 'absoluteWords',
      count: absolutes.length,
      threshold: 3,
      samples: [...new Set(absolutes)].slice(0, 6),
      factualVerdict: false, literaryVerdict: false,
    });
  }

  // severity 判定：
  // - 系统语言入正文：直接 high（最破坏小说感）
  // - 任一类严重超标（实际数量 ≥ 阈值的 2 倍）：high
  // - 3 类以上问题：high
  // - 2 类：medium；1 类：low
  const total = issues.reduce((sum, i) => sum + i.count, 0);
  const hasSevereSingle = issues.some((i) => i.count >= i.threshold * 2 && i.threshold > 0);
  let severity = 'none';
  if (issues.some((i) => i.type === 'systemLanguageInProse') || issues.length >= 3 || hasSevereSingle) {
    severity = 'high';
  } else if (issues.length >= 2) {
    severity = 'medium';
  } else if (issues.length >= 1) {
    severity = 'low';
  }

  return { issues, count: total, severity, editorialHints };
}

/**
 * 生成机检问题报告
 */
export function generateMechanicalReport(detection) {
  const hints = detection?.editorialHints || [];
  const hintReport = hints.length ? `⚠️ 编辑参考（词频不是事实或文学质量判定）：${hints.map(hint => `${hint.type === 'absoluteWords' ? '绝对措辞' : hint.type} ${hint.count}处`).join('；')}` : '';
  if (!detection || detection.issues.length === 0) {
    return hintReport || '✅ 无机检叙事问题';
  }

  const names = {
    overMeasurement: '测量仪器化（精确数字过量）',
    systemLanguageInProse: '系统语言入正文',
    longSentences: '超长句',
    absoluteWords: '绝对化词堆砌',
  };

  const lines = [`⚠️  机检发现 ${detection.issues.length} 类问题（${detection.severity}）：`];
  for (const issue of detection.issues) {
    lines.push(`  - ${names[issue.type] || issue.type}：${issue.count} 处（阈值 ${issue.threshold}）例：${issue.samples.join('、')}`);
  }
  if (hintReport) lines.push(hintReport);
  return lines.join('\n');
}

/**
 * 综合检测（套话 + 机检问题 + 高频短语）
 */
export function comprehensiveCheck(text, levelSlug = '', phraseStats = {}) {
  const clicheDetection = detectAICliches(text, levelSlug);
  const mechanicalDetection = detectMechanicalIssues(text);
  const updatedStats = trackHighFrequencyPhrases(text, phraseStats);

  return {
    cliches: clicheDetection,
    mechanical: mechanicalDetection,
    phraseStats: updatedStats,
    passed: clicheDetection.count === 0 && mechanicalDetection.issues.length === 0,
    report: [
      generateClicheReport(clicheDetection),
      generateMechanicalReport(mechanicalDetection),
    ].join('\n'),
  };
}
