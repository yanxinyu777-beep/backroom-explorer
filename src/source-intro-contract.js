import { levelIdentifierKey } from '../server/level-identity.js';

export const INTRO_GROUPS = Object.freeze([
  ['space', '空间概貌'], ['sensory', '环境与感官'], ['anomaly', '规则与特性'], ['risk', '风险与生存'],
].map(Object.freeze));
export const INTRO_ITEM_LIMIT = 8;
export const INTRO_PREVIEW_ITEM_LIMIT = 3;
export const INTRO_PREVIEW_CHAR_LIMIT = 460;
export const INTRO_DOCUMENT_LIMIT = 3;
export const INTRO_DOCUMENT_GENRES = Object.freeze({
  testimony: '档案证言', literary: '文学叙述', advertisement: '宣传文案',
});

export const cleanIntroText = (value) => String(value || '').replace(/\s+/gu, ' ').trim();

/** Only an explicit archive-wide provenance caveat qualifies; a speculative
 * explanation of one light or material must not mark the entire level. */
export function sourceIntroReliabilityEntry(entries = []) {
  return entries.map((entry, entryIndex) => ({ ...entry, entryIndex, text: cleanIntroText(entry.text) }))
    .find((entry) => entry.text.length <= 800
      && /(?:全部|几乎|掌握|有关(?:这|本|该)[一]?层级|所有(?:材料|信息|内容)).{0,90}(?:提供|来自|获自|获得)/u.test(entry.text)
      && /(?:无法|不能|尚未|未能).{0,12}(?:证实|核实|确认).{0,12}(?:真实性|真实|内容)|真实性.{0,12}(?:未知|不明|未经证实)/u.test(entry.text));
}

export function sourceIntroUrl(value, slug) {
  // Source articles may have named levels; this grants no playability.
  const pagePattern = /^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu;
  if (!pagePattern.test(String(slug || ''))) return '';
  try {
    const url = new URL(value);
    const page = decodeURIComponent(url.pathname).replace(/^\//u, '').replace(/\/$/u, '');
    return url.protocol === 'https:' && !url.username && !url.password && !url.search
      && ['backrooms-wiki-cn.wikidot.com', 'brcn.backroomswiki.cn'].includes(url.hostname)
      && pagePattern.test(page) && levelIdentifierKey(page) === levelIdentifierKey(slug) ? url.href : '';
  } catch { return ''; }
}

export function sourceIntroPreviewCount(items = []) {
  let count = 0; let characters = 0;
  for (const item of items.slice(0, INTRO_PREVIEW_ITEM_LIMIT)) {
    if (count > 0 && characters + item.text.length > INTRO_PREVIEW_CHAR_LIMIT) break;
    characters += item.text.length; count++;
  }
  return count;
}

export function groupIntroItemsByContext(items = []) {
  const groups = new Map();
  for (const item of items) {
    const context = cleanIntroText(item.context);
    if (!groups.has(context)) groups.set(context, { context, items: [] });
    groups.get(context).items.push(item);
  }
  return [...groups.values()];
}
