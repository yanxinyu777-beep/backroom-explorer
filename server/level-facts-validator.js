/**
 * LevelFacts Validator
 *
 * 验证层级事实数据的完整性和有效性
 */

import crypto from 'node:crypto';

/**
 * 生成内容哈希
 */
function generateContentHash(content) {
  return crypto.createHash('sha256').update(String(content)).digest('hex');
}

/**
 * 验证ISO 8601时间戳
 */
function isValidISOTimestamp(timestamp) {
  if (typeof timestamp !== 'string') return false;
  const date = new Date(timestamp);
  return date instanceof Date && !Number.isNaN(date.getTime());
}

/**
 * 验证URL格式
 */
function isValidUrl(url) {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * 验证事实证据
 */
function validateEvidence(evidence, context = '') {
  const errors = [];
  const warnings = [];

  if (!evidence || typeof evidence !== 'object') {
    errors.push(`${context}: 缺少证据对象`);
    return { errors, warnings };
  }

  // 必需字段
  if (!evidence.evidence || typeof evidence.evidence !== 'string') {
    errors.push(`${context}: 缺少或无效的 evidence 字段`);
  } else if (evidence.evidence.length < 10) {
    warnings.push(`${context}: evidence 字段过短 (${evidence.evidence.length} 字符)`);
  }

  if (!evidence.sourceUrl || typeof evidence.sourceUrl !== 'string') {
    errors.push(`${context}: 缺少或无效的 sourceUrl 字段`);
  } else if (!isValidUrl(evidence.sourceUrl)) {
    errors.push(`${context}: sourceUrl 格式无效: ${evidence.sourceUrl}`);
  }

  if (!evidence.section || typeof evidence.section !== 'string') {
    errors.push(`${context}: 缺少或无效的 section 字段`);
  }

  if (!evidence.contentHash || typeof evidence.contentHash !== 'string') {
    errors.push(`${context}: 缺少或无效的 contentHash 字段`);
  } else if (!/^[a-f0-9]{64}$/i.test(evidence.contentHash)) {
    errors.push(`${context}: contentHash 格式无效（应为64位SHA-256）`);
  } else {
    // 验证哈希一致性
    const computedHash = generateContentHash(evidence.evidence);
    if (computedHash !== evidence.contentHash) {
      warnings.push(`${context}: contentHash 与 evidence 内容不匹配`);
    }
  }

  if (!evidence.extractedAt || typeof evidence.extractedAt !== 'string') {
    errors.push(`${context}: 缺少或无效的 extractedAt 字段`);
  } else if (!isValidISOTimestamp(evidence.extractedAt)) {
    errors.push(`${context}: extractedAt 不是有效的ISO 8601时间戳`);
  }

  // 可选字段验证
  if (evidence.confidence !== undefined) {
    if (typeof evidence.confidence !== 'number' || evidence.confidence < 0 || evidence.confidence > 100) {
      errors.push(`${context}: confidence 必须是 0-100 之间的数字`);
    }
  }

  if (evidence.polarity !== undefined) {
    if (!['positive', 'negated', 'uncertain'].includes(evidence.polarity)) {
      errors.push(`${context}: polarity 必须是 'positive', 'negated', 或 'uncertain'`);
    }
  }

  return { errors, warnings };
}

/**
 * 验证层级身份
 */
function validateIdentity(identity) {
  const errors = [];
  const warnings = [];

  if (!identity || typeof identity !== 'object') {
    errors.push('缺少 identity 对象');
    return { errors, warnings };
  }

  // slug 验证
  if (!identity.slug || typeof identity.slug !== 'string') {
    errors.push('identity.slug 缺失或无效');
  } else if (!/^(?:alternative:)?level[-a-z0-9:]+$/i.test(identity.slug)) {
    warnings.push(`identity.slug 格式不标准: ${identity.slug}`);
  }

  // title 验证
  if (!identity.title || typeof identity.title !== 'string') {
    errors.push('identity.title 缺失或无效');
  }

  // alias 验证
  if (!identity.alias || typeof identity.alias !== 'string') {
    warnings.push('identity.alias 缺失或无效');
  }

  // isCanonical 验证
  if (typeof identity.isCanonical !== 'boolean') {
    errors.push('identity.isCanonical 必须是布尔值');
  }

  // category 验证
  if (!['normal', 'enigmatic', 'sub', 'negative'].includes(identity.category)) {
    errors.push(`identity.category 无效: ${identity.category}`);
  }

  return { errors, warnings };
}

/**
 * 验证空间描述事实
 */
function validateSpaceFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `space[${index}]`;

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!Array.isArray(fact.tags)) {
    errors.push(`${context}: tags 必须是数组`);
  } else if (fact.tags.length === 0) {
    warnings.push(`${context}: tags 数组为空`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证材质事实
 */
function validateMaterialFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `materials[${index}]`;

  if (!fact.name || typeof fact.name !== 'string') {
    errors.push(`${context}: name 缺失或无效`);
  }

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!Array.isArray(fact.location)) {
    errors.push(`${context}: location 必须是数组`);
  } else if (fact.location.length === 0) {
    warnings.push(`${context}: location 数组为空`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证感官规则事实
 */
function validateSensoryRuleFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `sensoryRules[${index}]`;

  if (!['visual', 'auditory', 'tactile', 'olfactory', 'thermal'].includes(fact.sense)) {
    errors.push(`${context}: sense 类型无效: ${fact.sense}`);
  }

  if (!fact.rule || typeof fact.rule !== 'string') {
    errors.push(`${context}: rule 缺失或无效`);
  }

  if (!Array.isArray(fact.impact)) {
    errors.push(`${context}: impact 必须是数组`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证异常现象事实
 */
function validateAnomalyFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `anomalies[${index}]`;

  if (!fact.name || typeof fact.name !== 'string') {
    errors.push(`${context}: name 缺失或无效`);
  }

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!Array.isArray(fact.triggers)) {
    errors.push(`${context}: triggers 必须是数组`);
  }

  if (!Array.isArray(fact.effects)) {
    errors.push(`${context}: effects 必须是数组`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证危险事实
 */
function validateHazardFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `hazards[${index}]`;

  if (!fact.name || typeof fact.name !== 'string') {
    errors.push(`${context}: name 缺失或无效`);
  }

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!['low', 'medium', 'high', 'extreme'].includes(fact.severity)) {
    errors.push(`${context}: severity 无效: ${fact.severity}`);
  }

  if (!Array.isArray(fact.countermeasures)) {
    errors.push(`${context}: countermeasures 必须是数组`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证实体事实
 */
function validateEntityFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `entities[${index}]`;

  if (!fact.name || typeof fact.name !== 'string') {
    errors.push(`${context}: name 缺失或无效`);
  }

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!['rare', 'uncommon', 'common', 'abundant', 'unknown'].includes(fact.frequency)) {
    errors.push(`${context}: frequency 无效: ${fact.frequency}`);
  }

  if (typeof fact.threatLevel !== 'number' || fact.threatLevel < 0 || fact.threatLevel > 5) {
    errors.push(`${context}: threatLevel 必须是 0-5 之间的数字`);
  }

  if (!Array.isArray(fact.behaviors)) {
    errors.push(`${context}: behaviors 必须是数组`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证资源事实
 */
function validateResourceFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `resources[${index}]`;

  if (!fact.name || typeof fact.name !== 'string') {
    errors.push(`${context}: name 缺失或无效`);
  }

  if (!fact.description || typeof fact.description !== 'string') {
    errors.push(`${context}: description 缺失或无效`);
  }

  if (!['easy', 'moderate', 'hard', 'extreme'].includes(fact.availability)) {
    errors.push(`${context}: availability 无效: ${fact.availability}`);
  }

  if (!Array.isArray(fact.locations)) {
    errors.push(`${context}: locations 必须是数组`);
  }

  if (typeof fact.portable !== 'boolean') {
    errors.push(`${context}: portable 必须是布尔值`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证出口事实
 */
function validateExitFact(fact, index) {
  const errors = [];
  const warnings = [];
  const context = `exits[${index}]`;

  if (!fact.targetLevel || typeof fact.targetLevel !== 'string') {
    errors.push(`${context}: targetLevel 缺失或无效`);
  }

  if (!fact.targetName || typeof fact.targetName !== 'string') {
    errors.push(`${context}: targetName 缺失或无效`);
  }

  if (!fact.method || typeof fact.method !== 'string') {
    errors.push(`${context}: method 缺失或无效`);
  }

  if (!['reliable', 'unreliable', 'random', 'conditional'].includes(fact.reliability)) {
    errors.push(`${context}: reliability 无效: ${fact.reliability}`);
  }

  if (!Array.isArray(fact.conditions)) {
    errors.push(`${context}: conditions 必须是数组`);
  }

  const evidenceResult = validateEvidence(fact.evidence, context);
  errors.push(...evidenceResult.errors);
  warnings.push(...evidenceResult.warnings);

  return { errors, warnings };
}

/**
 * 验证可游戏性
 */
function validatePlayability(playability) {
  const errors = [];
  const warnings = [];

  if (!playability || typeof playability !== 'object') {
    errors.push('缺少 playability 对象');
    return { errors, warnings };
  }

  if (typeof playability.playable !== 'boolean') {
    errors.push('playability.playable 必须是布尔值');
  }

  if (!playability.reason || typeof playability.reason !== 'string') {
    errors.push('playability.reason 缺失或无效');
  }

  if (!Array.isArray(playability.suggestions)) {
    errors.push('playability.suggestions 必须是数组');
  }

  return { errors, warnings };
}

/**
 * 计算数据完整性哈希
 */
function calculateIntegrityHash(levelFacts) {
  const data = JSON.stringify({
    identity: levelFacts.identity,
    space: levelFacts.space,
    materials: levelFacts.materials,
    sensoryRules: levelFacts.sensoryRules,
    anomalies: levelFacts.anomalies,
    hazards: levelFacts.hazards,
    entities: levelFacts.entities,
    resources: levelFacts.resources,
    exits: levelFacts.exits,
    playability: levelFacts.playability,
  });
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * 验证完整的 LevelFacts 数据
 */
export function validateLevelFacts(levelFacts) {
  const errors = [];
  const warnings = [];

  // 验证顶层字段
  if (!levelFacts || typeof levelFacts !== 'object') {
    return {
      valid: false,
      errors: ['levelFacts 必须是对象'],
      warnings: [],
    };
  }

  // 版本验证
  if (!levelFacts.version || typeof levelFacts.version !== 'string') {
    errors.push('version 缺失或无效');
  }

  // 验证 identity
  const identityResult = validateIdentity(levelFacts.identity);
  errors.push(...identityResult.errors);
  warnings.push(...identityResult.warnings);

  // 验证数组字段
  const arrayFields = [
    { name: 'space', validator: validateSpaceFact },
    { name: 'materials', validator: validateMaterialFact },
    { name: 'sensoryRules', validator: validateSensoryRuleFact },
    { name: 'anomalies', validator: validateAnomalyFact },
    { name: 'hazards', validator: validateHazardFact },
    { name: 'entities', validator: validateEntityFact },
    { name: 'resources', validator: validateResourceFact },
    { name: 'exits', validator: validateExitFact },
  ];

  for (const { name, validator } of arrayFields) {
    if (!Array.isArray(levelFacts[name])) {
      errors.push(`${name} 必须是数组`);
    } else {
      levelFacts[name].forEach((fact, index) => {
        const result = validator(fact, index);
        errors.push(...result.errors);
        warnings.push(...result.warnings);
      });
    }
  }

  // 验证 playability
  const playabilityResult = validatePlayability(levelFacts.playability);
  errors.push(...playabilityResult.errors);
  warnings.push(...playabilityResult.warnings);

  // 验证 lastUpdated
  if (!levelFacts.lastUpdated || typeof levelFacts.lastUpdated !== 'string') {
    errors.push('lastUpdated 缺失或无效');
  } else if (!isValidISOTimestamp(levelFacts.lastUpdated)) {
    errors.push('lastUpdated 不是有效的ISO 8601时间戳');
  }

  // 验证 integrityHash
  if (!levelFacts.integrityHash || typeof levelFacts.integrityHash !== 'string') {
    errors.push('integrityHash 缺失或无效');
  } else if (!/^[a-f0-9]{64}$/i.test(levelFacts.integrityHash)) {
    errors.push('integrityHash 格式无效（应为64位SHA-256）');
  } else {
    const computedHash = calculateIntegrityHash(levelFacts);
    if (computedHash !== levelFacts.integrityHash) {
      warnings.push('integrityHash 与数据内容不匹配');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 创建事实证据对象
 */
export function createEvidence(evidence, sourceUrl, section) {
  const contentHash = generateContentHash(evidence);
  return {
    evidence,
    sourceUrl,
    section,
    contentHash,
    extractedAt: new Date().toISOString(),
  };
}

/**
 * 创建完整的 LevelFacts 对象（包含完整性哈希）
 */
export function createLevelFacts(data) {
  const levelFacts = {
    version: '1.0.0',
    identity: data.identity,
    space: data.space || [],
    materials: data.materials || [],
    sensoryRules: data.sensoryRules || [],
    anomalies: data.anomalies || [],
    hazards: data.hazards || [],
    entities: data.entities || [],
    resources: data.resources || [],
    exits: data.exits || [],
    playability: data.playability,
    lastUpdated: new Date().toISOString(),
    integrityHash: '',
  };

  levelFacts.integrityHash = calculateIntegrityHash(levelFacts);
  return levelFacts;
}
