// Source knowledge is not a report of what this player has seen, acquired or
// triggered. Preserve original wording, conditions and entry pointers. This
// adapter never fetches, edits the archive or merges another site's canon.
import { LORE_SOURCE_VERSION, projectLoreEntries, isCurrentLoreEntry } from './lore-source.js';
import { sourceIntroUrl, sourceIntroReliabilityEntry } from '../src/source-intro-contract.js';
import { partitionKnowledgeUnits, partitionKnowledgeSentences } from './narrative/knowledge-frame.js';
import { introEntryNature, projectIntroDocumentNature } from './intro-excerpts.js';
import { phaseRequirements } from './source-turn-scope.js';

export const SOURCE_KNOWLEDGE_VERSION = 'source-knowledge-v1-original-claims';
const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const widgetHeading = /^(?:生存(?:难度|難度|等级|等級)|Survival\s*(?:Difficulty|Class))(?:[：:]|生存(?:难度|難度|等级|等級)|\s)*$/iu;
const excludedKnowledgeSection = /日志|记录|访谈|历史|作者|创作说明|后记|鸣谢|版权|结语|^\d{4}年/u;
const sourceDecoration = /\{\$|syntax error|\[\[include|^https?:\/\/|图片来源|图像来源|图源[：:]|^作者|CC[- ]BY/iu;
const numberAliases = { O: '0', '〇': '0', '零': '0', '一': '1', '二': '2', '三': '3', '四': '4', '五': '5', I: '1', II: '2', III: '3', IV: '4', V: '5' };

function classificationValue(text) {
  const label = clean(text).match(/^(?:等[级級](?:等[级級])?|Class)\s*[:：]?\s*(.{1,30})$/iu)?.[1]
    || clean(text).match(/^(.{1,20})\s+[级級](?:級)?$/u)?.[1]
    || (/^(?:死区|宜居|未知|变化|unknown|habitable|deadzone)$/iu.test(clean(text)) ? clean(text) : '');
  if (!label || sourceDecoration.test(label) || /[。！？，\/]|(?:环境|实体)[：:]/u.test(label)) return null;
  const normalized = numberAliases[label.toUpperCase()] || (/^\d$/u.test(label) ? label : '');
  return { value: normalized ? `Class ${normalized}` : label, label, numericClass: normalized || null };
}

function sourceReceipt(entry, entryIndex, url, text = clean(entry.text), reliability = null, phase = null) {
  return { text, evidence: clean(entry.text), role: 'source-knowledge-not-current',
    sourceRef: { url, entryIndex, section: entry.section || [],
      ...(entry.knowledgeCondition ? { conditionEntryIndex: entry.knowledgeCondition.entryIndex,
        conditionText: clean(entry.knowledgeCondition.text) } : {}),
      ...(reliability ? { reliabilityEntryIndex: reliability.entryIndex, reliabilityText: clean(reliability.text) } : {}),
      ...(phase ? { phaseEntryIndex: phase.entryIndex, phaseText: clean(phase.text) } : {}) } };
}

/** Read the actual rating widget, not a prose keyword or a safe-looking scene.
 * "宜居诱饵", unknown and special classes remain their source labels; they
 * are never rounded down to Class 0 or guessed as Class 1. */
export function extractSourceSurvivalDifficulty(level = {}) {
  const url = sourceIntroUrl(level.loreSource?.url, level.slug);
  if (!url || level.loreSource?.version !== LORE_SOURCE_VERSION
    || level.loreSource.truncated !== false) return null;
  const entries = projectIntroDocumentNature(projectLoreEntries(level.loreSource.entries || []));
  for (let index = 0; index < entries.length; index++) {
    const header = entries[index];
    if (introEntryNature(header) !== 'description' || excludedKnowledgeSection.test((header.section || []).join('/'))
      || !widgetHeading.test(clean(header.text))) continue;
    for (let offset = 1; offset <= 3 && index + offset < entries.length; offset++) {
      const entry = entries[index + offset];
      if ((entry.section || []).join('/') !== (header.section || []).join('/')) break;
      const classification = classificationValue(entry.text);
      if (classification) return { ...classification, ...sourceReceipt(entry, index + offset, url),
        sourceRef: { ...sourceReceipt(entry, index + offset, url).sourceRef, widgetEntryIndex: index, widgetText: clean(header.text) } };
      // The compact widget may have decoration between the title and class,
      // but a substantive paragraph is not another part of that widget.
      if (clean(entry.text).length > 45 || /[。！？]/u.test(entry.text)) break;
    }
  }
  return null;
}

const resourceTopic = /资源|物资|补给|食物|食品|饮用水|杏仁水|沐浴露|洗发水|毛巾|牙刷|牙膏|清洁球|工具|药品|药物|绷带|电池|货物|商品|冷兵器/u;
const resourceRelation = /找到|发现|获取|获得|取得|取用|领取|购买|提供|供应|储存|存放|摆放|放着|储备|贩售|售卖|出售|生长|采摘|资源|物资|补给|匮乏|缺少|没有|无(?:法|食物|资源)|免费|结算/u;

/** The level-wide resource/route catalog has different authority from the
 * current scene. Original claims are kept separately, so an exit destination
 * never creates its platform or furniture in today's room. */
export function buildSourceKnowledge(level = {}) {
  const url = sourceIntroUrl(level.loreSource?.url, level.slug);
  const empty = { version: SOURCE_KNOWLEDGE_VERSION, sourceUrl: url, resources: [], exits: [], survivalDifficulty: null };
  if (!url || level.loreSource?.version !== LORE_SOURCE_VERSION
    || level.loreSource.truncated !== false || !Array.isArray(level.loreSource.entries)) return empty;
  const result = { ...empty, survivalDifficulty: extractSourceSurvivalDifficulty(level) };
  const seen = { resources: new Set(), exits: new Set() };
  const projected = projectIntroDocumentNature(projectLoreEntries(level.loreSource.entries));
  const reliability = sourceIntroReliabilityEntry(projected);
  const phases = phaseRequirements(projected.map((entry, entryIndex) => ({ ...entry, entryIndex })));
  projected.forEach((entry, entryIndex) => {
    const section = (entry.section || []).join('/');
    if (!isCurrentLoreEntry(entry) || introEntryNature(entry) !== 'description'
      || excludedKnowledgeSection.test(section) || sourceDecoration.test(entry.text)) return;
    const leaf = clean(entry.section?.at(-1)).replace(/[：:]$/u, '');
    const exitSection = leaf === '出口' || /入口.*出口|出口.*入口/u.test(leaf);
    const inboundSection = leaf === '入口';
    const resourceSection = /^(?:物品|物资|资源|补给|食物|货物|商品)$/u.test(leaf);
    for (const part of partitionKnowledgeUnits(entry.text).flatMap((unit) => partitionKnowledgeSentences(unit))) {
      const text = clean(part);
      if (!text || sourceDecoration.test(text)) continue;
      const exit = exitSection && (leaf === '出口' || /出口|离开|切出|返回/u.test(text));
      const resource = !exitSection && !inboundSection
        && (resourceSection || resourceTopic.test(text) && resourceRelation.test(text));
      const field = exit ? 'exits' : resource ? 'resources' : '';
      if (!field || seen[field].has(text)) continue;
      seen[field].add(text);
      result[field].push(sourceReceipt(entry, entryIndex, url, text, reliability, phases.get(entryIndex)));
    }
  });
  return result;
}
