import crypto from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Independent canons are libraries, not extra facts for an equal-numbered level.
export const LORE_LIBRARY_SOURCES = Object.freeze({
  'fandom-zh': Object.freeze({
    sourceId: 'fandom-zh', canon: 'fandom', language: 'zh',
    origin: 'https://backrooms.fandom.com', pagePrefix: '/zh/wiki/',
    apiUrl: 'https://backrooms.fandom.com/zh/api.php',
  }),
  'backroomszh-org': Object.freeze({
    sourceId: 'backroomszh-org', canon: 'backroomszh', language: 'zh',
    origin: 'https://wiki.backroomszh.org', pagePrefix: '/',
    apiUrl: 'https://wiki.backroomszh.org/api.php',
  }),
});
export const DEFAULT_LORE_LIBRARY_DIR = fileURLToPath(new URL('../.cache/lore-library-v1/', import.meta.url));
export const LORE_LIBRARY_VERSION = 1;

export function normalizePageTitle(value) {
  const title = String(value || '').replace(/_/gu, ' ').replace(/\s+/gu, ' ').trim();
  // A question mark is legal inside a MediaWiki title and is URI-encoded by
  // sourcePageUrl. A fragment marker or control character is not a page title.
  if (!title || title.length > 240 || /[\u0000-\u001f#]/u.test(title)) throw new Error('lore_library_invalid_title');
  return title;
}

export function sourcePageUrl(sourceId, pageTitle) {
  const profile = LORE_LIBRARY_SOURCES[sourceId];
  if (!profile) throw new Error('lore_library_unknown_source');
  return `${profile.origin}${profile.pagePrefix}${encodeURIComponent(normalizePageTitle(pageTitle).replace(/ /gu, '_')).replace(/%2F/giu, '/')}`;
}

export function materialIdentity(material = {}) {
  const profile = LORE_LIBRARY_SOURCES[material.sourceId];
  if (!profile || material.canon !== profile.canon || material.language !== 'zh') throw new Error('lore_library_source_mismatch');
  const pageTitle = normalizePageTitle(material.pageTitle || material.pageKey);
  // /重写版 and /已归档页面 remain distinct titles; never reduce to Level n.
  if (material.url !== sourcePageUrl(profile.sourceId, pageTitle)) throw new Error('lore_library_page_mismatch');
  return { sourceId: profile.sourceId, canon: profile.canon, pageTitle, key: `${profile.sourceId}:${pageTitle}` };
}

export function validateLoreMaterial(material) {
  const identity = materialIdentity(material);
  const lore = material.loreSource;
  if (!lore?.version || lore.truncated !== false || !Array.isArray(lore.entries) || !lore.entries.length) throw new Error('lore_library_incomplete');
  if (lore.url !== material.url || lore.entries.some((entry) => !Array.isArray(entry.section) || typeof entry.text !== 'string' || !entry.text.trim())) throw new Error('lore_library_invalid_archive');
  if (['sourceId', 'canon', 'language'].some((key) => lore[key] != null && lore[key] !== material[key])
    || lore.entries.some((entry) => entry.sourceURL && entry.sourceURL !== material.url)) throw new Error('lore_library_archive_source_mismatch');
  const full = lore.entries.map((entry) => entry.text).join('\n');
  if ((full.match(/\p{Script=Han}/gu) || []).length < 30) throw new Error('lore_library_not_chinese');
  if (/Checking your connection|Our systems have detected unusual|verify you are human|Access denied|Just a moment|captcha/iu.test(full)) throw new Error('lore_library_challenge');
  if (Number(lore.chars) !== lore.entries.reduce((sum, entry) => sum + entry.text.length, 0)) throw new Error('lore_library_char_count');
  return identity;
}

/** One atomic document per identity: no 200-page eviction or cross-source key collisions. */
export function createLoreLibrary({ directory = DEFAULT_LORE_LIBRARY_DIR, now = Date.now } = {}) {
  const resolvedDirectory = path.resolve(directory);
  const queues = new Map();
  function recordPath(sourceId, pageTitle) {
    if (!LORE_LIBRARY_SOURCES[sourceId]) throw new Error('lore_library_unknown_source');
    const key = `${sourceId}:${normalizePageTitle(pageTitle)}`;
    return path.join(resolvedDirectory, `${crypto.createHash('sha256').update(key).digest('hex')}.json`);
  }
  async function get(sourceId, pageTitle) {
    try {
      const record = JSON.parse(await readFile(recordPath(sourceId, pageTitle), 'utf8'));
      if (record.version !== LORE_LIBRARY_VERSION) return null;
      const identity = validateLoreMaterial(record.material);
      if (identity.sourceId !== sourceId || identity.pageTitle !== normalizePageTitle(pageTitle)) return null;
      return { ...record.material, archivedAt: record.savedAt };
    } catch { return null; }
  }
  function save(material) {
    const cloned = JSON.parse(JSON.stringify(material));
    const identity = validateLoreMaterial(cloned);
    const filePath = recordPath(identity.sourceId, identity.pageTitle);
    const operation = (queues.get(filePath) || Promise.resolve()).catch(() => {}).then(async () => {
      await mkdir(resolvedDirectory, { recursive: true });
      const temporaryPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
      const savedAt = new Date(Number(now())).toISOString();
      try {
        await writeFile(temporaryPath, JSON.stringify({ version: LORE_LIBRARY_VERSION, savedAt, identity, material: cloned }, null, 2), 'utf8');
        for (let attempt = 0; ; attempt += 1) {
          try { await rename(temporaryPath, filePath); break; }
          catch (error) {
            if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
            await delay(50 * 2 ** attempt);
          }
        }
      } catch (error) { await unlink(temporaryPath).catch(() => {}); throw error; }
      return { ...cloned, archivedAt: savedAt };
    });
    queues.set(filePath, operation);
    operation.finally(() => { if (queues.get(filePath) === operation) queues.delete(filePath); }).catch(() => {});
    return operation;
  }
  async function list({ sourceId } = {}) {
    const files = await readdir(resolvedDirectory).catch(() => []);
    const records = [];
    for (const file of files.filter((name) => /^[a-f0-9]{64}\.json$/u.test(name))) {
      try {
        const record = JSON.parse(await readFile(path.join(resolvedDirectory, file), 'utf8'));
        if (record.version !== LORE_LIBRARY_VERSION) continue;
        const identity = validateLoreMaterial(record.material);
        if (sourceId && identity.sourceId !== sourceId) continue;
        records.push({ ...identity, url: record.material.url, chars: record.material.loreSource.chars,
          entries: record.material.loreSource.entries.length, images: record.material.loreSource.images?.length || 0, savedAt: record.savedAt });
      } catch { /* A corrupt or unfinished file is not verified material. */ }
    }
    return records;
  }
  return Object.freeze({ directory: resolvedDirectory, get, save, list });
}

/** Explicit canon + exact source are required before a library may feed a turn. */
export function selectMaterialSections(material, { sourceId, canon, sections = [] } = {}) {
  const identity = validateLoreMaterial(material);
  if (identity.sourceId !== sourceId || identity.canon !== canon) throw new Error('lore_library_canon_mismatch');
  const requested = new Set(sections);
  const annotations = new Map((material.loreSource.footnotes || []).map((note) => [note.id, note]));
  return material.loreSource.entries.filter((entry) => !requested.size || entry.section.some((heading) => requested.has(heading)))
    .map((entry) => ({ ...entry, section: [...entry.section], sourceId: identity.sourceId, url: material.url, pageTitle: identity.pageTitle,
      annotations: (entry.footnoteIds || []).map((id) => annotations.get(id)).filter(Boolean).map((note) => ({ ...note })) }));
}

export const loreLibrary = createLoreLibrary();
