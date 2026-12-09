/**
 * LevelFacts Type Definitions
 *
 * 为后室层级设计的结构化事实数据模型
 * 每条事实保留原文证据、来源URL、章节信息、内容hash、抓取时间
 */

/**
 * 事实证据元数据
 * 记录每条事实的溯源信息
 */
export interface FactEvidence {
  /** 原文证据片段（包含完整语句上下文） */
  evidence: string;
  /** 来源页面URL */
  sourceUrl: string;
  /** 所属章节（如 "描述"、"危害"、"实体"） */
  section: string;
  /** 证据内容的SHA-256哈希值 */
  contentHash: string;
  /** 抓取时间戳（ISO 8601格式） */
  extractedAt: string;
  /** 证据可信度评分 (0-100) */
  confidence?: number;
  /** 证据极性（positive: 肯定存在, negated: 明确不存在, uncertain: 不确定） */
  polarity?: 'positive' | 'negated' | 'uncertain';
}

/**
 * 层级身份信息
 */
export interface LevelIdentity {
  /** 层级唯一标识（如 "level-1", "level-c-1272"） */
  slug: string;
  /** 层级标签（如 "Level 1", "Level C-1272"） */
  title: string;
  /** 层级别名（如 "宜居地带"、"枕头堡"） */
  alias: string;
  /** 是否为官方正典层级 */
  isCanonical: boolean;
  /** 层级分类（normal: 常规, enigmatic: 谜级, sub: 子层级, negative: 负层级） */
  category: 'normal' | 'enigmatic' | 'sub' | 'negative';
}

/**
 * 空间描述事实
 */
export interface SpaceFact {
  /** 空间描述内容 */
  description: string;
  /** 空间特征标签（如 "无限延伸"、"封闭空间"、"水域"） */
  tags: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 材质事实
 */
export interface MaterialFact {
  /** 材质名称（如 "混凝土"、"瓷砖"、"地毯"） */
  name: string;
  /** 材质描述 */
  description: string;
  /** 材质位置（如 "地面"、"墙壁"、"天花板"） */
  location: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 感官规则事实
 */
export interface SensoryRuleFact {
  /** 感官类型（visual: 视觉, auditory: 听觉, tactile: 触觉, olfactory: 嗅觉, thermal: 温度） */
  sense: 'visual' | 'auditory' | 'tactile' | 'olfactory' | 'thermal';
  /** 规则描述 */
  rule: string;
  /** 规则影响（如 "方向误导"、"距离失真"） */
  impact: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 异常现象事实
 */
export interface AnomalyFact {
  /** 异常现象名称 */
  name: string;
  /** 异常描述 */
  description: string;
  /** 触发条件 */
  triggers: string[];
  /** 异常影响 */
  effects: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 危险事实
 */
export interface HazardFact {
  /** 危险名称（如 "深水溺亡"、"低温失温"） */
  name: string;
  /** 危险描述 */
  description: string;
  /** 危险等级（low: 低, medium: 中, high: 高, extreme: 极高） */
  severity: 'low' | 'medium' | 'high' | 'extreme';
  /** 应对措施 */
  countermeasures: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 实体事实
 */
export interface EntityFact {
  /** 实体名称（如 "笑魇"、"猎犬"） */
  name: string;
  /** 实体描述 */
  description: string;
  /** 遭遇频率（rare: 罕见, uncommon: 不常见, common: 常见, abundant: 大量） */
  frequency: 'rare' | 'uncommon' | 'common' | 'abundant' | 'unknown';
  /** 威胁等级（0-5） */
  threatLevel: number;
  /** 行为特征 */
  behaviors: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 资源事实
 */
export interface ResourceFact {
  /** 资源名称（如 "杏仁水"、"备用电池"） */
  name: string;
  /** 资源描述 */
  description: string;
  /** 获取难度（easy: 容易, moderate: 中等, hard: 困难, extreme: 极难） */
  availability: 'easy' | 'moderate' | 'hard' | 'extreme';
  /** 资源位置提示 */
  locations: string[];
  /** 是否可携带 */
  portable: boolean;
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 出口事实
 */
export interface ExitFact {
  /** 目标层级slug */
  targetLevel: string;
  /** 目标层级名称 */
  targetName: string;
  /** 出口方法描述 */
  method: string;
  /** 出口可靠性（reliable: 可靠, unreliable: 不可靠, random: 随机, conditional: 有条件） */
  reliability: 'reliable' | 'unreliable' | 'random' | 'conditional';
  /** 触发条件 */
  conditions: string[];
  /** 事实证据 */
  evidence: FactEvidence;
}

/**
 * 可游戏性评估
 */
export interface Playability {
  /** 是否适合游戏化 */
  playable: boolean;
  /** 原因说明 */
  reason: string;
  /** 游戏化建议 */
  suggestions: string[];
}

/**
 * 完整的层级事实数据结构
 */
export interface LevelFacts {
  /** 数据结构版本 */
  version: string;
  /** 层级身份信息 */
  identity: LevelIdentity;
  /** 空间描述事实数组 */
  space: SpaceFact[];
  /** 材质事实数组 */
  materials: MaterialFact[];
  /** 感官规则事实数组 */
  sensoryRules: SensoryRuleFact[];
  /** 异常现象事实数组 */
  anomalies: AnomalyFact[];
  /** 危险事实数组 */
  hazards: HazardFact[];
  /** 实体事实数组 */
  entities: EntityFact[];
  /** 资源事实数组 */
  resources: ResourceFact[];
  /** 出口事实数组 */
  exits: ExitFact[];
  /** 可游戏性评估 */
  playability: Playability;
  /** 数据最后更新时间 */
  lastUpdated: string;
  /** 数据完整性哈希 */
  integrityHash: string;
}

/**
 * 验证结果
 */
export interface ValidationResult {
  /** 是否有效 */
  valid: boolean;
  /** 错误信息数组 */
  errors: string[];
  /** 警告信息数组 */
  warnings: string[];
}
