/**
 * LevelFacts - 结构化的层级事实数据系统
 *
 * 目标：
 * 1. 将 Wiki 正文转换成可验证的结构化事实
 * 2. 每条事实都保留原文证据和来源
 * 3. 支持稳定的层级介绍生成
 * 4. 支持可游戏性判断
 */

import crypto from 'crypto';
import {
  semanticDedupeRuntimeFacts,
  areRuntimeFactsSemanticallyDuplicate,
} from './runtime-fact-contract.js';

/**
 * LevelFacts 数据结构
 *
 * @typedef {Object} LevelFacts
 * @property {Object} identity - 层级身份信息
 * @property {string} identity.slug - 层级标识符
 * @property {string} identity.title - 层级标题
 * @property {string} identity.canon - 来源分支（wikidot-cn, wikidot-en, miraheze等）
 * @property {string[]} space - 空间描述（多条独立事实）
 * @property {string[]} materials - 材质列表
 * @property {string[]} sensoryRules - 感官规则（温度、声音、气味等）
 * @property {string[]} anomalies - 异常现象
 * @property {string[]} hazards - 危险因素
 * @property {string[]} entities - 实体
 * @property {string[]} resources - 可获取资源
 * @property {string[]} exits - 出口方式
 * @property {Object} playability - 可游戏性判断
 * @property {boolean} playability.playable - 是否可作为普通游戏场景
 * @property {string} playability.category - 分类（explorable/safe-haven/observatory/narrative/insufficient/lethal）
 * @property {string} playability.reason - 判断理由
 * @property {Object} metadata - 元数据
 * @property {string} metadata.extractedAt - 提取时间（ISO 8601）
 * @property {string} metadata.sourceUrl - 来源URL
 * @property {string} metadata.contentHash - 原文内容的hash
 */

/**
 * 单条事实的证据结构
 *
 * @typedef {Object} FactEvidence
 * @property {string} text - 事实陈述
 * @property {string} evidence - 原文证据
 * @property {string} section - 所属章节
 * @property {string} sourceUrl - 来源URL
 * @property {string} hash - 内容hash
 */

/**
 * 创建带证据的事实
 */
export function createFact(text, evidence, section, sourceUrl) {
  const hash = crypto
    .createHash('sha256')
    .update(`${text}:${evidence}:${section}`)
    .digest('hex')
    .substring(0, 16);

  return {
    text,
    evidence,
    section,
    sourceUrl,
    hash,
  };
}

/**
 * 创建空的 LevelFacts 结构
 */
export function createEmptyLevelFacts(slug, title, canon = 'wikidot-cn') {
  return {
    identity: {
      slug,
      title,
      canon,
    },
    space: [],
    materials: [],
    sensoryRules: [],
    anomalies: [],
    hazards: [],
    entities: [],
    resources: [],
    exits: [],
    playability: {
      playable: true,
      category: 'explorable',
      reason: '',
    },
    metadata: {
      extractedAt: new Date().toISOString(),
      sourceUrl: '',
      contentHash: '',
    },
  };
}

/**
 * 验证 LevelFacts 数据结构
 */
export function validateLevelFacts(facts) {
  const errors = [];

  if (!facts || typeof facts !== 'object') {
    return { valid: false, errors: ['LevelFacts must be an object'] };
  }

  // 验证 identity
  if (!facts.identity?.slug) {
    errors.push('identity.slug is required');
  }
  if (!facts.identity?.title) {
    errors.push('identity.title is required');
  }

  // 验证数组字段
  const arrayFields = ['space', 'materials', 'sensoryRules', 'anomalies', 'hazards', 'entities', 'resources', 'exits'];
  for (const field of arrayFields) {
    if (!Array.isArray(facts[field])) {
      errors.push(`${field} must be an array`);
    }
  }

  // 验证 playability
  if (!facts.playability || typeof facts.playability !== 'object') {
    errors.push('playability must be an object');
  } else {
    if (typeof facts.playability.playable !== 'boolean') {
      errors.push('playability.playable must be a boolean');
    }
    const validCategories = ['explorable', 'safe-haven', 'observatory', 'narrative', 'insufficient', 'lethal'];
    if (!validCategories.includes(facts.playability.category)) {
      errors.push(`playability.category must be one of: ${validCategories.join(', ')}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * 计算内容 hash
 */
export function computeContentHash(content) {
  return crypto
    .createHash('sha256')
    .update(typeof content === 'string' ? content : JSON.stringify(content))
    .digest('hex')
    .substring(0, 16);
}

/**
 * 判断层级可游戏性
 *
 * 基于提取的事实判断层级是否适合作为普通游戏场景
 */
export function assessPlayability(facts) {
  const { space, sensoryRules, anomalies, hazards, entities } = facts;

  // 至少需要基本的空间描述
  if (space.length === 0) {
    return {
      playable: false,
      category: 'insufficient',
      reason: '缺少空间描述，无法定位玩家',
    };
  }

  // 数据不足（至少需要2个不同类型的事实）
  const totalFacts = space.length + sensoryRules.length + anomalies.length + hazards.length + entities.length;
  if (totalFacts < 2) {
    return {
      playable: false,
      category: 'insufficient',
      reason: '层级描述数据不足，无法构建可玩场景',
    };
  }

  // 检查是否有明确危险因素
  const hasDanger = hazards.length > 0 || entities.length > 0 ||
    anomalies.some(a => a.includes('危险') || a.includes('致命') || a.includes('攻击'));

  // 安全层级（无危险、无实体）
  if (!hasDanger) {
    return {
      playable: true,
      category: 'safe-haven',
      reason: '安全层级，适合休息和探索',
    };
  }

  // 正常可探索层级
  return {
    playable: true,
    category: 'explorable',
    reason: '具备完整的空间、规则和互动要素',
  };
}

/**
 * 从 LevelFacts 编译层级介绍
 *
 * 生成稳定、准确的四段式介绍：
 * 1. 空间定位
 * 2. 材质与感官
 * 3. 核心异常
 * 4. 生存风险
 */
export function compileLevelIntro(facts) {
  const intro = [];
  const currentSlug = facts?.identity?.slug || '';
  const clean = (values = [], kind = 'space') => semanticDedupeRuntimeFacts(values, {
    kind,
    currentSlug,
  });
  const spaceFacts = clean(facts.space, 'space');
  const materialFacts = clean(facts.materials, 'material');
  const sensoryFacts = clean(facts.sensoryRules, 'sensory');
  const anomalyFacts = clean(facts.anomalies, 'anomaly');
  const hazardFacts = clean(facts.hazards, 'hazard');
  const entityFacts = clean(facts.entities, 'entity');
  const usedFacts = [];
  const takeFresh = (values, limit) => {
    const fresh = [];
    for (const value of values) {
      if (usedFacts.some((used) => areRuntimeFactsSemanticallyDuplicate(used, value))) continue;
      fresh.push(value);
      usedFacts.push(value);
      if (fresh.length >= limit) break;
    }
    return fresh;
  };
  const asSentence = (value) => `${String(value ?? '').replace(/[。！？；，]+$/u, '').trim()}。`;

  // 第一段：空间定位
  if (spaceFacts.length > 0) {
    const spaceDesc = takeFresh(spaceFacts, 2).map(asSentence).join('');
    if (spaceDesc) intro.push(spaceDesc);
  }

  // 第二段：材质与感官
  const materialSentences = [];
  if (materialFacts.length > 0) {
    const materials = takeFresh(materialFacts, 3).join('、');
    materialSentences.push(`主要材质包括${materials}`);
  }
  if (sensoryFacts.length > 0) {
    materialSentences.push(...takeFresh(sensoryFacts, 2));
  }
  if (materialSentences.length > 0) {
    intro.push(materialSentences.map(asSentence).join(''));
  }

  // 第三段：核心异常（排除已在空间段出现的句子，避免整句重复）
  if (anomalyFacts.length > 0) {
    const freshAnomalies = takeFresh(anomalyFacts, 2);
    if (freshAnomalies.length > 0) {
      const anomalyDesc = freshAnomalies.join('，');
      intro.push(freshAnomalies.map(asSentence).join(''));
    }
  }

  // 第四段：生存风险（仅当存在危险时）
  if (hazardFacts.length > 0 || entityFacts.length > 0) {
    const riskSentences = [];
    if (hazardFacts.length > 0) {
      riskSentences.push(...takeFresh(hazardFacts, 2));
    }
    if (entityFacts.length > 0) {
      const entities = takeFresh(entityFacts, 2).join('和');
      riskSentences.push(`已知存在${entities}`);
    }
    if (riskSentences.length > 0) intro.push(riskSentences.map(asSentence).join(''));
  }

  return intro.filter(Boolean).join('\n\n');
}

/**
 * 示例：Level 828 枕头堡
 */
export function createLevel828Example() {
  const facts = createEmptyLevelFacts('level-828', '枕头堡');

  facts.space = [
    '广袤封闭的建筑综合体',
    '墙壁、地面和天花板由寝具构成',
  ];

  facts.materials = ['枕头', '毛毯', '羽毛', '棉花', '羊毛'];

  facts.sensoryRules = [
    '温度为8至12摄氏度',
    '环境近乎没有背景噪音',
    '空气干燥',
  ];

  facts.anomalies = [
    '寝具之间存在神秘吸引力',
    '偶尔能听到无法定位的钢琴声',
  ];

  facts.hazards = [];

  facts.entities = [];

  facts.resources = ['杏仁水', '糖果', '笔记本'];

  facts.exits = ['从入口衣柜返回Level 11'];

  facts.playability = assessPlayability(facts);

  facts.metadata.sourceUrl = 'https://backrooms-wiki-cn.wikidot.com/level-828';
  facts.metadata.contentHash = computeContentHash(facts);

  return facts;
}
