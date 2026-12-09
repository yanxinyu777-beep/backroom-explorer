import { primarySourceArchive } from './primary-source-archive.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { sourceIntroUrl } from '../src/source-intro-contract.js';
import { displayLevelTitle } from '../src/level-title.js';
import { levelIdentifierKey } from './level-identity.js';

const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const integer = (value, fallback, maximum) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(0, parsed)) : fallback;
};

/** Read-only access to the game's PRIMARY wiki archive. No network/model,
 * opening selection, player state or alternate-canon merge is performed. */
export function createSourceLevelLibrary({ loadLevels = () => primarySourceArchive.list(), loadLevel } = {}) {
  const isAvailable = (level) => level && sourceIntroUrl(level.loreSource?.url, level.slug)
    && level.loreSource.version === LORE_SOURCE_VERSION
    && Array.isArray(level.loreSource.entries) && level.loreSource.entries.length > 0;
  const available = async () => (await loadLevels()).filter(isAvailable);
  return {
    async list({ q = '', offset = 0, limit = 12 } = {}) {
      const levels = await available();
      const query = clean(q).normalize('NFKC').toLowerCase().slice(0, 80);
      const exact = levels.filter((level) => levelIdentifierKey(level.slug) === levelIdentifierKey(query));
      const matches = query && exact.length ? exact : levels.filter((level) => !query
        || `${level.slug} ${level.title || ''} ${level.label || ''}`.toLowerCase().includes(query));
      matches.sort((a, b) => displayLevelTitle(a).localeCompare(displayLevelTitle(b), 'zh-CN', { numeric: true }));
      const start = integer(offset, 0, levels.length); const count = Math.max(1, integer(limit, 12, 24));
      return { sourceId: 'wikidot-cn', canon: 'wikidot', sourceLabel: '当前游戏 · 中文后室 Wikidot',
        catalogTotal: levels.length, total: matches.length, offset: start, limit: count,
        readOnly: true, generationRequests: 0,
        entries: matches.slice(start, start + count).map((level) => ({
          id: level.slug, kind: 'level', pageTitle: displayLevelTitle(level),
          preview: `已保留 ${level.loreSource.entries.length} 条原始记录，点击查阅介绍与原文。`,
          partial: level.loreSource.truncated === true,
        })) };
    },
    async get(slug) {
      const key = levelIdentifierKey(slug);
      if (!/^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu.test(key)) return null;
      // A detail request reads one immutable archive record. Do not read
      // every article before showing one panel or revalidate over HTTP.
      const level = loadLevel ? await loadLevel(key) : (await available()).find((entry) => levelIdentifierKey(entry.slug) === key);
      if (!isAvailable(level) || levelIdentifierKey(level.slug) !== key) return null;
      const intro = buildSourceLevelIntro(level);
      // No galleries, generated-provider URLs, gameplay fields or secrets.
      return { slug: level.slug, title: displayLevelTitle(level),
        label: clean(level.label || level.title || level.slug), url: intro.levelIntroSource.url,
        loreSource: { version: level.loreSource.version, url: level.loreSource.url,
          truncated: level.loreSource.truncated === true,
          entries: level.loreSource.entries.map((entry) => ({ text: entry.text,
            section: [...(entry.section || [])], ...(entry.role ? { role: entry.role } : {}) })) },
        ...intro, readOnly: true, generationRequests: 0 };
    },
  };
}

export const sourceLevelLibrary = createSourceLevelLibrary({ loadLevel: slug => primarySourceArchive.get(slug) });
