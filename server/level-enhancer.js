/**
 * 层级数据增强器
 *
 * 将 LevelFacts 系统集成到现有的层级数据获取流程
 */

import { extractStructuredSections, buildLevelFactsFromSections } from './wiki-section-extractor.js';
import { compileLevelIntro, createEmptyLevelFacts } from './level-facts.js';
import { getFinalPlayability } from './playability-filter.js';
import { buildSourceContract, truncateToCompleteSourceText, SOURCE_CONTRACT_VERSION } from './source-contract.js';
import { selectSceneSource } from './scene-source.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { buildSourceKnowledge } from './source-knowledge.js';
import {
  semanticDedupeRuntimeFacts,
  splitRuntimeFactSentences,
} from './runtime-fact-contract.js';

export const LEVEL_FACTS_VERSION = 'facts-v12-source-knowledge-separated';

const RUNTIME_FACT_FIELDS = Object.freeze({
  space: 'space',
  materials: 'material',
  sensoryRules: 'sensory',
  anomalies: 'anomaly',
  hazards: 'hazard',
  entities: 'entity',
});

function sourceSentences(level = {}) {
  return [...(level.summary ?? []), ...(level.blocks ?? [])]
    .flatMap((line) => splitRuntimeFactSentences(line));
}

function sourceSpaceFallback(level = {}) {
  const source = [...(level.summary ?? []), ...(level.blocks ?? [])];
  return semanticDedupeRuntimeFacts(
    source.flatMap((line) => splitRuntimeFactSentences(line)),
    { kind: 'space', currentSlug: level.slug },
  )
    .filter((line) => line.length >= 12)
    .map((line) => truncateToCompleteSourceText(line, 240))
    .filter(Boolean)
    .slice(0, 6);
}

function sourceFactsFallback(level = {}, kind = 'space') {
  const source = [...(level.summary ?? []), ...(level.blocks ?? [])];
  return semanticDedupeRuntimeFacts(sourceSentences(level), {
    kind,
    currentSlug: level.slug,
  });
}

function sourceMaterialFallback(level = {}) {
  // Archive routes and historical objects must not re-enter as bare materials.
  const corpus = sourceFactsFallback(level, 'narrative').join(' ');
  const materialTerms = [
    '混凝土', '瓷砖', '方砖', '砖石', '金属', '铁', '钢', '玻璃', '木材', '木板',
    '地毯', '墙纸', '石材', '泥土', '沙地', '积雪',
  ];
  return materialTerms.filter((term) => corpus.includes(term));
}

function hasRuntimeFactContent(facts = {}) {
  return Object.keys(RUNTIME_FACT_FIELDS).some(
    (field) => Array.isArray(facts?.[field]) && facts[field].length > 0,
  );
}

/**
 * Normalize every field consumed by introductions, narrative and image prompts.
 * Legacy caches are treated as untrusted input just like freshly scraped HTML.
 */
export function buildRuntimeLevelFacts(facts = {}, level = {}) {
  const sourceKnowledge = buildSourceKnowledge(level);
  const selected = selectSceneSource(level);
  if (selected.scope || level.loreSource?.version === LORE_SOURCE_VERSION) {
    level = { ...level, summary: selected.summary, blocks: selected.blocks };
    // Old extracted fields no longer carry their section provenance.
    facts = { identity: facts.identity, metadata: facts.metadata };
  }
  const source = [...(level.summary ?? []), ...(level.blocks ?? [])];
  const runtimeSourceContract = !level.loreSource && level.sourceContract?.version === SOURCE_CONTRACT_VERSION
    ? level.sourceContract : buildSourceContract(level);
  const normalized = {
    ...createEmptyLevelFacts(level.slug || facts?.identity?.slug || '', level.label || facts?.identity?.title || ''),
    ...facts,
    identity: { ...facts.identity, slug: level.slug || facts?.identity?.slug || '' },
  };

  for (const [field, kind] of Object.entries(RUNTIME_FACT_FIELDS)) {
    const original = Array.isArray(facts?.[field]) ? facts[field] : [];
    let candidates = original.flatMap((line) => splitRuntimeFactSentences(line));
    if (field === 'space') {
      candidates = [...sourceFactsFallback(level, kind), ...candidates];
    } else if (field === 'materials') {
      const currentCorpus = sourceFactsFallback(level, 'narrative').join(' ');
      // Old extracted names lack provenance. When source text exists, each
      // legacy name must still occur in the cleaned current-scene evidence.
      if (source.length > 0) candidates = candidates.filter((name) => currentCorpus.includes(name));
      candidates = [...sourceMaterialFallback(level), ...candidates]
        .filter((material) => !/^(?:水面|水底)$/u.test(material));
    } else if (['sensoryRules', 'anomalies', 'hazards'].includes(field)) {
      candidates = [...candidates, ...sourceFactsFallback(level, kind)];
    } else if (field === 'entities') {
      // 实体字段用于向玩家声明当前威胁，只接受统一来源契约归一后的名称。
      // Wiki 的“实体”章节经常混入评价、历史和行为长句；把旧抽取结果排在
      // 名称前面会生成“已知存在……的差事”一类损坏介绍。
      candidates = [
        ...(level.entities ?? []),
        ...(runtimeSourceContract?.entities ?? []),
      ];
    }
    normalized[field] = semanticDedupeRuntimeFacts(candidates, {
      kind,
      currentSlug: level.slug || facts?.identity?.slug,
    }).slice(0, field === 'space' ? 10 : 8);
  }
  if (level.loreSource?.version === LORE_SOURCE_VERSION) {
    // Rebuilding current physical facts must not erase the separate catalog.
    // Full evidence stays attached, while the familiar string fields remain
    // bounded for legacy consumers. These are source claims, not inventory.
    normalized.sourceKnowledge = sourceKnowledge;
    normalized.resources = sourceKnowledge.resources.slice(0, 8).map((item) => item.text);
    normalized.exits = sourceKnowledge.exits.slice(0, 8).map((item) => item.text);
  }
  return normalized;
}

function needsSourceSpaceRepair(space = []) {
  return !Array.isArray(space)
    || space.length < 2
    || space.some((line) => /\p{Script=Han}\d+[、，。；：]/u.test(String(line ?? '')));
}

/**
 * 从 HTML 和层级元数据生成 LevelFacts 并编译介绍
 */
export async function enhanceLevelWithFacts(level, html = '') {
  // 即使缓存版本相同，也重新通过当前运行时契约编译。缓存只保存来源事实，
  // 不能成为绕过污染过滤和语义去重的第二条展示路径。
  if (
    level.facts
    && level.levelIntro
    && level.levelIntroVersion === LEVEL_FACTS_VERSION
    && hasRuntimeFactContent(level.facts)
  ) {
    const facts = buildRuntimeLevelFacts(level.facts, level);
    const playability = getFinalPlayability(facts, {
      title: level.label || level.name,
    });
    facts.playability = playability;
    const levelIntro = compileLevelIntro(facts);
    return {
      ...level,
      facts,
      levelIntro: levelIntro ? levelIntro.split('\n\n') : [],
      playability,
    };
  }
  if (
    level.facts
    && level.levelIntro
    && level.levelIntroVersion === LEVEL_FACTS_VERSION
    && !hasRuntimeFactContent(level.facts)
  ) {
    return normalizeRuntimeLevel(level);
  }

  try {
    // 从 HTML 提取结构化章节
    const sections = html ? extractStructuredSections(html, level.slug) : {};

    // 生成 LevelFacts
    let facts = buildLevelFactsFromSections(
      level.slug,
      level.label || level.name || level.slug,
      sections,
      level.url || `https://backrooms-wiki-cn.wikidot.com/${level.slug}`
    );

    facts = buildRuntimeLevelFacts(facts, level);

    // 获取最终可游戏性判断
    const playability = getFinalPlayability(facts, {
      title: level.label || level.name,
    });

    // 更新 facts 的 playability
    facts.playability = playability;

    // 编译稳定的层级介绍
    const levelIntro = compileLevelIntro(facts);

    // 返回增强后的层级数据
    return {
      ...level,
      facts,
      levelIntro: levelIntro ? levelIntro.split('\n\n') : [],
      levelIntroVersion: LEVEL_FACTS_VERSION,
      playability,
    };
  } catch (error) {
    console.warn(`[level-facts] Failed to enhance ${level.slug}: ${error.message}`);
    // 失败时返回原始层级数据
    return level;
  }
}

/**
 * 批量增强层级列表
 */
export async function enhanceLevelsWithFacts(levels, htmlMap = {}) {
  const enhanced = [];

  for (const level of levels) {
    const html = htmlMap[level.slug] || '';
    const enhancedLevel = await enhanceLevelWithFacts(level, html);
    enhanced.push(enhancedLevel);
  }

  return enhanced;
}

/**
 * 过滤出可玩的层级
 */
export function filterPlayableLevelsFromEnhanced(levels) {
  return levels.filter(level => {
    if (!level.playability) {
      // 没有 playability 信息，保留
      return true;
    }

    // 只保留可玩的层级
    return level.playability.playable &&
      (level.playability.category === 'explorable' ||
       level.playability.category === 'safe-haven');
  });
}

/**
 * 检查层级介绍是否需要更新
 */
export function needsLevelIntroUpdate(level) {
  // 没有 levelIntro 或版本不匹配
  if (!level.levelIntro || level.levelIntroVersion !== LEVEL_FACTS_VERSION) {
    return true;
  }

  // levelIntro 为空
  if (!Array.isArray(level.levelIntro) || level.levelIntro.length === 0) {
    return true;
  }

  return false;
}

/**
 * 从缓存的层级数据中获取稳定的介绍
 */
export function getStableLevelIntro(level) {
  // facts 是唯一权威输入；介绍即使来自当前版本缓存，也必须现场经过同一
  // 运行时契约，避免旧缓存或写盘中断把未清洗文本重新送到页面。
  if (level.facts && hasRuntimeFactContent(level.facts)) {
    const facts = buildRuntimeLevelFacts(level.facts, level);
    const intro = compileLevelIntro(facts);
    return intro ? intro.split('\n\n') : [];
  }

  // 无 facts 的旧缓存、内置目录也必须编译；版本标记和旧介绍不是事实凭证。
  return normalizeRuntimeLevel(level).levelIntro;
}

/** Synchronous and network-free: every cache/catalog exit uses this boundary. */
export function normalizeRuntimeLevel(level = {}) {
  const hasSource = [...(level.summary ?? []), ...(level.blocks ?? [])].some(Boolean);
  const source = hasSource ? level : { ...level, blocks: level.levelIntro ?? [] };
  const selected = selectSceneSource(source);
  const scopedContract = selected.scope || source.loreSource?.version === LORE_SOURCE_VERSION || source.sourceContract?.version !== SOURCE_CONTRACT_VERSION ? buildSourceContract({
    ...source, summary: selected.summary, blocks: selected.blocks,
  }, { worldReferences: (level.sourceContract?.entities ?? []).map((name) => ({ type: 'entity', name })) }) : null;
  const runtimeSource = scopedContract ? { ...source, sourceContract: scopedContract, entities: scopedContract.entities } : source;
  const facts = buildRuntimeLevelFacts(level.facts ?? {}, runtimeSource);
  const playability = getFinalPlayability(facts, { title: level.label || level.name });
  facts.playability = playability;
  const intro = compileLevelIntro(facts);
  return {
    ...level,
    facts,
    playability,
    levelIntro: intro ? intro.split('\n\n') : [],
    levelIntroVersion: LEVEL_FACTS_VERSION,
    ...(source.loreSource?.version === LORE_SOURCE_VERSION && source.loreSource.truncated === false ? {
      // Never preserve a guessed cached Class 1 as an official source fact.
      survivalDifficulty: facts.sourceKnowledge?.survivalDifficulty?.value || '',
      survivalDifficultyEvidence: facts.sourceKnowledge?.survivalDifficulty || null,
      ...(level.semanticContract ? { semanticContract: { ...level.semanticContract,
        survivalDifficulty: facts.sourceKnowledge?.survivalDifficulty?.value || '' } } : {}),
    } : {}),
    ...buildSourceLevelIntro(level),
    ...(scopedContract ? {
      sceneScope: selected.scope,
      sourceContract: scopedContract,
      entities: scopedContract.entities,
      hazards: scopedContract.hazards,
      openingActions: scopedContract.openingActions,
    } : {}),
  };
}

/**
 * 生成层级介绍的缓存键
 */
export function getLevelIntroCacheKey(level) {
  return `level-intro:${level.slug}:${level.levelIntroVersion || 'legacy'}`;
}

/**
 * 验证层级介绍的质量
 */
export function validateLevelIntro(levelIntro) {
  if (!Array.isArray(levelIntro) || levelIntro.length === 0) {
    return {
      valid: false,
      reason: '介绍为空',
    };
  }

  // 检查是否包含明显的噪声
  const noisePatterns = [
    /\[\[include/i,
    /component:/i,
    /@import/i,
    /module css/i,
    /wikidot/i,
    /请译者/i,
    /作者注/i,
    /\[[\d/]+\]/,  // [12/05/23]
  ];

  for (const line of levelIntro) {
    for (const pattern of noisePatterns) {
      if (pattern.test(line)) {
        return {
          valid: false,
          reason: `包含噪声内容: ${line.substring(0, 50)}`,
        };
      }
    }
  }

  // 检查是否所有行都太短
  const allTooShort = levelIntro.every(line => line.length < 20);
  if (allTooShort) {
    return {
      valid: false,
      reason: '所有段落都太短',
    };
  }

  return {
    valid: true,
  };
}

/**
 * 生成层级介绍的统计信息
 */
export function getLevelIntroStats(levels) {
  let withFactsIntro = 0;
  let withLegacyIntro = 0;
  let withoutIntro = 0;
  let validIntro = 0;
  let invalidIntro = 0;

  for (const level of levels) {
    const intro = getStableLevelIntro(level);

    if (intro.length === 0) {
      withoutIntro++;
      continue;
    }

    if (level.levelIntroVersion === LEVEL_FACTS_VERSION) {
      withFactsIntro++;
    } else {
      withLegacyIntro++;
    }

    const validation = validateLevelIntro(intro);
    if (validation.valid) {
      validIntro++;
    } else {
      invalidIntro++;
    }
  }

  return {
    total: levels.length,
    withFactsIntro,
    withLegacyIntro,
    withoutIntro,
    validIntro,
    invalidIntro,
    factsIntroRate: levels.length > 0 ? (withFactsIntro / levels.length * 100).toFixed(1) : '0.0',
    validRate: levels.length > 0 ? (validIntro / levels.length * 100).toFixed(1) : '0.0',
  };
}
