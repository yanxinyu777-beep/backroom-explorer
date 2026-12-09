/**
 * Wiki 章节提取器
 *
 * 按标准章节提取层级信息，过滤噪声内容，生成 LevelFacts
 */

import * as cheerio from 'cheerio';
import { createEmptyLevelFacts, createFact, assessPlayability, computeContentHash } from './level-facts.js';

/**
 * 标准章节类型
 */
export const STANDARD_SECTIONS = {
  SURVIVAL_DIFFICULTY: 'survival_difficulty',
  DESCRIPTION: 'description',
  ENTITIES: 'entities',
  BASES_OUTPOSTS: 'bases',
  ENTRANCES_EXITS: 'exits',
  OBJECTS: 'objects',
  PHENOMENA: 'phenomena',
};

/**
 * 应排除的章节类型
 */
export const EXCLUDED_SECTIONS = [
  'discovery',      // 发现记录
  'exploration',    // 探索日志
  'interview',      // 采访记录
  'tale',          // 故事/叙事
  'author',        // 作者说明
  'discussion',    // 讨论
  'comment',       // 评论
  'rating',        // 评分
  'license',       // 授权说明
  'component',     // 组件说明
  'navigation',    // 导航
  'metadata',      // 元数据
];

/**
 * 检测章节类型
 */
export function detectSectionType(headingText) {
  const normalized = headingText.toLowerCase().trim();

  // 生存难度
  if (/生存难度|survival\s*class|difficulty|class\s*\d/i.test(normalized)) {
    return STANDARD_SECTIONS.SURVIVAL_DIFFICULTY;
  }

  // 描述
  if (/描述|description|概述|overview/i.test(normalized)) {
    return STANDARD_SECTIONS.DESCRIPTION;
  }

  // 实体
  if (/实体|entities|生物|creatures/i.test(normalized)) {
    return STANDARD_SECTIONS.ENTITIES;
  }

  // 基地/前哨站
  if (/基地|前哨|outpost|base|settlement|community/i.test(normalized)) {
    return STANDARD_SECTIONS.BASES_OUTPOSTS;
  }

  // 入口与出口
  if (/入口|出口|进入|离开|entrance|exit|access/i.test(normalized)) {
    return STANDARD_SECTIONS.ENTRANCES_EXITS;
  }

  // 物品/物资
  if (/物品|物资|补给|object|item|supply|resource/i.test(normalized)) {
    return STANDARD_SECTIONS.OBJECTS;
  }

  // 现象/异常
  if (/现象|异常|特性|phenomenon|anomaly|feature/i.test(normalized)) {
    return STANDARD_SECTIONS.PHENOMENA;
  }

  // 排除的章节
  if (/发现|探索|日志|记录|采访|故事|叙事|作者|讨论|评论|评分|授权|组件|导航|标签/i.test(normalized)) {
    return 'excluded';
  }

  return 'unknown';
}

/**
 * 判断是否为噪声内容
 */
export function isNoiseContent(text) {
  const value = text.trim();

  if (!value || value.length < 6) {
    return true;
  }

  // CSS/组件/代码
  if (/(\[\[include|@import|module css|local--code|--theme-|wikidot|component|javascript|<style)/i.test(value)) {
    return true;
  }

  // Wiki 编辑语言
  if (/(请译者|请参阅|消歧义|其他用法|component:|%%)/i.test(value)) {
    return true;
  }

  // 作者讨论
  if (/(作者注|译者注|编者注|注释|脚注)/i.test(value)) {
    return true;
  }

  // 发现记录/日志格式
  if (/(\[[0-9]{2}\/[0-9]{2}\/[0-9]{2}|记录开始|记录结束|摄像机|通讯)/i.test(value)) {
    return true;
  }

  // 导航/元数据
  if (/(上一篇|下一篇|上一层|下一层|«|»|<<|>>|评分|标签|页面信息)/i.test(value)) {
    return true;
  }

  // 人物对话标记
  if (/^[A-Z][a-z]+\s*[:：]|^研究员|^博士|^特工|^Dr\.\s*[A-Z]/i.test(value)) {
    return true;
  }

  // 纯数字或纯标点
  if (/^[\d\s\-—.。，,；;：:！!？?]+$/.test(value)) {
    return true;
  }

  return false;
}

/**
 * 判断是否为跨层级内容
 */
export function isCrossLevelContent(text, currentSlug) {
  // 明确提到其他层级（但不是当前层级）
  const levelMentionPattern = /Level\s*[A-Z0-9.\-]+/gi;
  const matches = text.match(levelMentionPattern) || [];

  for (const mention of matches) {
    const mentionedSlug = mention.toLowerCase().replace(/\s+/g, '-');
    if (mentionedSlug !== currentSlug && !text.includes('进入') && !text.includes('通往')) {
      // 如果提到其他层级，且不是在描述入口/出口，可能是跨层级污染
      return true;
    }
  }

  return false;
}

/**
 * 从 HTML 提取结构化章节内容
 */
export function extractStructuredSections(html, slug) {
  const $ = cheerio.load(html);
  const sections = {};
  let currentSection = null;
  let currentContent = [];

  // 选择主要内容区域
  const root = $('#page-content, .page-content, #main-content, .main-content').first();
  if (root.length === 0) {
    return sections;
  }

  root.find('h1, h2, h3, p, li').each((_, element) => {
    const node = $(element);

    // 跳过图片说明、折叠块等
    if (node.closest('.scp-image-caption, .image-container, figure, .collapsible-block, .list-pages-box').length > 0) {
      return;
    }

    if (node.is('h1, h2, h3')) {
      // 保存之前的章节
      if (currentSection && currentContent.length > 0) {
        if (!sections[currentSection]) {
          sections[currentSection] = [];
        }
        sections[currentSection].push(...currentContent);
      }

      // 开始新章节
      const headingText = node.text().trim();
      currentSection = detectSectionType(headingText);
      currentContent = [];

      // 如果是排除的章节，设为 null 停止收集
      if (currentSection === 'excluded') {
        currentSection = null;
      }

      return;
    }

    // 收集内容
    if (currentSection && currentSection !== 'unknown') {
      // Wikidot 的脚注引用常以 <sup>1</sup> 嵌在正文中；直接 node.text()
      // 会把“时间¹、特征”污染成“时间1、特征”。
      const cleanNode = node.clone();
      cleanNode.find('sup, .footnoteref, .footnote-reference').remove();
      const text = cleanNode.text().trim();

      if (!isNoiseContent(text) && !isCrossLevelContent(text, slug)) {
        currentContent.push({
          text,
          tag: node.prop('tagName').toLowerCase(),
        });
      }
    }
  });

  // 保存最后一个章节
  if (currentSection && currentContent.length > 0) {
    if (!sections[currentSection]) {
      sections[currentSection] = [];
    }
    sections[currentSection].push(...currentContent);
  }

  return sections;
}

/**
 * 从结构化章节生成 LevelFacts
 */
export function buildLevelFactsFromSections(slug, title, sections, sourceUrl) {
  const facts = createEmptyLevelFacts(slug, title);

  // 处理描述章节 → space, materials, sensoryRules
  if (sections[STANDARD_SECTIONS.DESCRIPTION]) {
    const descLines = sections[STANDARD_SECTIONS.DESCRIPTION]
      .map(item => item.text)
      .filter(Boolean);

    for (const line of descLines.slice(0, 10)) {
      // 识别空间描述（更宽松的条件）
      if (line.length >= 4) {
        facts.space.push(line);
      }

      // 识别材质
      const materials = extractMaterials(line);
      if (materials.length > 0) {
        facts.materials.push(...materials);
      }

      // 识别感官规则
      if (/温度|声音|气味|光线|湿度|昏暗|明亮/.test(line)) {
        facts.sensoryRules.push(line);
      }
    }
  }

  // 处理现象章节 → anomalies
  if (sections[STANDARD_SECTIONS.PHENOMENA]) {
    facts.anomalies = sections[STANDARD_SECTIONS.PHENOMENA]
      .map(item => item.text)
      .filter(Boolean)
      .slice(0, 5);
  }

  // 处理实体章节 → entities, hazards
  if (sections[STANDARD_SECTIONS.ENTITIES]) {
    const entityLines = sections[STANDARD_SECTIONS.ENTITIES]
      .map(item => item.text)
      .filter(Boolean);

    for (const line of entityLines) {
      // 跳过"没有实体"的描述
      if (/没有.*实体|无.*实体|不存在.*实体/i.test(line)) {
        continue;
      }

      if (/危险|攻击|致命|有害/.test(line)) {
        facts.hazards.push(line);
      } else {
        facts.entities.push(line);
      }
    }
  }

  // 处理物品章节 → resources
  if (sections[STANDARD_SECTIONS.OBJECTS]) {
    facts.resources = sections[STANDARD_SECTIONS.OBJECTS]
      .map(item => item.text)
      .filter(Boolean)
      .slice(0, 5);
  }

  // 处理出口章节 → exits
  if (sections[STANDARD_SECTIONS.ENTRANCES_EXITS]) {
    facts.exits = sections[STANDARD_SECTIONS.ENTRANCES_EXITS]
      .map(item => item.text)
      .filter(text => /出口|离开|通往|前往|返回|进入/.test(text))
      .slice(0, 5);
  }

  // 对事实数组去重，避免介绍出现"混凝土、混凝土"或首句重复
  facts.space = dedupeStrings(facts.space);
  facts.materials = dedupeStrings(facts.materials);
  facts.sensoryRules = dedupeStrings(facts.sensoryRules);
  facts.anomalies = dedupeStrings(facts.anomalies);
  facts.hazards = dedupeStrings(facts.hazards);
  facts.entities = dedupeStrings(facts.entities);
  facts.resources = dedupeStrings(facts.resources);
  facts.exits = dedupeStrings(facts.exits);

  // 评估可游戏性
  facts.playability = assessPlayability(facts);

  // 设置元数据
  facts.metadata.sourceUrl = sourceUrl;
  facts.metadata.contentHash = computeContentHash(sections);

  return facts;
}

/**
 * 数组去重，保持顺序，去除首尾空白后按内容判重
 */
function dedupeStrings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const value = typeof item === 'string' ? item.trim() : item;
    if (!value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * 从文本中提取材质关键词
 */
function extractMaterials(text) {
  const materials = [];
  const materialKeywords = [
    '枕头', '毛毯', '羽毛', '棉花', '羊毛',
    '混凝土', '水泥', '金属', '钢铁', '铁',
    '木材', '木头', '木板',
    '玻璃', '镜子',
    '塑料', '橡胶',
    '地毯', '瓷砖', '石头', '砖',
  ];

  for (const keyword of materialKeywords) {
    if (text.includes(keyword) && !materials.includes(keyword)) {
      materials.push(keyword);
    }
  }

  return materials;
}
