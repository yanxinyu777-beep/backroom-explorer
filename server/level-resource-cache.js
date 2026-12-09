import crypto from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { isArchivablePrimaryLevel, primarySourceArchive } from './primary-source-archive.js';

const CACHE_VERSION = 1;
const HARD_MAX_ENTRIES = 200;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_LEVEL_RESOURCE_CACHE_PATH = path.resolve(
  __dirname,
  '../.cache/verified-levels-v1.json',
);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isMeaningfulText(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    return text.length > 0 && text !== '[object Object]';
  }
  if (Array.isArray(value)) {
    return value.some((item) => isMeaningfulText(item));
  }
  return false;
}

function isValidSlug(value) {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= 160 &&
    !/[\u0000-\u001f\\/]/u.test(value);
}

/**
 * Only verified, usable level-shaped values belong in the persistent cache.
 * A level may use either summary or levelIntro as its stable textual payload.
 */
export function isValidLevelResource(level) {
  return isRecord(level) &&
    isValidSlug(level.slug) &&
    level.summarySource !== 'unavailable' &&
    (isMeaningfulText(level.summary) || isMeaningfulText(level.levelIntro));
}

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeMaxEntries(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return HARD_MAX_ENTRIES;
  return Math.min(HARD_MAX_ENTRIES, parsed);
}

function normalizeStoredEntry(rawEntry) {
  if (!isRecord(rawEntry) || !isValidLevelResource(rawEntry.level)) return null;
  const savedAt = Number(rawEntry.savedAt);
  return {
    slug: rawEntry.level.slug.trim(),
    savedAt: Number.isFinite(savedAt) && savedAt >= 0 ? savedAt : 0,
    level: rawEntry.level,
  };
}

/**
 * Creates an isolated JSON-backed cache. Loading is lazy and all mutations are
 * serialized, so concurrent set() calls cannot overwrite one another.
 */
export function createLevelResourceCache({
  filePath = DEFAULT_LEVEL_RESOURCE_CACHE_PATH,
  maxEntries = HARD_MAX_ENTRIES,
  now = Date.now,
  archive = null,
} = {}) {
  const resolvedPath = path.resolve(filePath);
  const capacity = normalizeMaxEntries(maxEntries);
  const entries = new Map();
  let loadPromise = null;
  let writeQueue = Promise.resolve();

  function trimToCapacity() {
    while (entries.size > capacity) {
      const oldestSlug = entries.keys().next().value;
      if (oldestSlug === undefined) break;
      entries.delete(oldestSlug);
    }
  }

  async function loadOnce() {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      let payload;
      try {
        payload = JSON.parse(await readFile(resolvedPath, 'utf8'));
      } catch {
        return;
      }

      if (!isRecord(payload) || payload.version !== CACHE_VERSION || !Array.isArray(payload.entries)) {
        return;
      }

      for (const rawEntry of payload.entries) {
        const entry = normalizeStoredEntry(rawEntry);
        if (!entry) continue;
        entries.delete(entry.slug);
        entries.set(entry.slug, entry);
      }
      trimToCapacity();
    })();
    return loadPromise;
  }

  async function writeSnapshot() {
    await mkdir(path.dirname(resolvedPath), { recursive: true });
    const temporaryPath = `${resolvedPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    const payload = {
      version: CACHE_VERSION,
      updatedAt: new Date(Number(now())).toISOString(),
      entries: [...entries.values()],
    };

    try {
      await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      // Windows readers/antivirus can briefly hold the destination. Retry the
      // atomic rename, not the whole network retrieval; never delete the old
      // verified cache to make room for an incomplete replacement.
      for (let attempt = 0; ; attempt += 1) {
        try { await rename(temporaryPath, resolvedPath); break; }
        catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
          await delay(50 * (2 ** attempt));
        }
      }
    } catch (error) {
      await unlink(temporaryPath).catch(() => {});
      throw error;
    }
  }

  async function get(slug) {
    await loadOnce();
    const key = typeof slug === 'string' ? slug.trim() : '';
    const entry = entries.get(key);
    if (entry && (!archive || entry.level.loreSource?.truncated !== true)) return jsonClone(entry.level);
    if (!archive) return null;
    try { return await archive.get(key) || (entry ? jsonClone(entry.level) : null); }
    catch (error) { if (error.code === 'SOURCE_ARCHIVE_IDENTITY_INVALID') return null; throw error; }
  }

  async function list() {
    await loadOnce();
    return [...entries.values()]
      .reverse()
      .map((entry) => jsonClone(entry.level));
  }

  function set(level) {
    let cloned;
    try {
      cloned = jsonClone(level);
    } catch {
      return Promise.reject(new TypeError('invalid_level_resource'));
    }
    if (!isValidLevelResource(cloned)) {
      return Promise.reject(new TypeError('invalid_level_resource'));
    }

    const operation = writeQueue
      .catch(() => {})
      .then(async () => {
        await loadOnce();
        let storedLevel = cloned;
        if (archive && isArchivablePrimaryLevel(cloned)) {
          const saved = await archive.put(cloned);
          if (!saved.current) storedLevel = await archive.get(cloned.slug);
        }
        const slug = cloned.slug.trim();
        const entry = {
          slug,
          savedAt: Number(now()),
          level: { ...storedLevel, slug },
        };
        entries.delete(slug);
        entries.set(slug, entry);
        trimToCapacity();
        await writeSnapshot();
        return jsonClone(entry.level);
      });

    writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return Object.freeze({
    filePath: resolvedPath,
    maxEntries: capacity,
    get,
    list,
    set,
  });
}

export const levelResourceCache = createLevelResourceCache({ archive: primarySourceArchive });
