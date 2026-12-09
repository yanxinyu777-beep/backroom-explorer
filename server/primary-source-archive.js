import crypto from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { sourceIntroUrl } from '../src/source-intro-contract.js';
import { levelIdentifierKey } from './level-identity.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';

export const PRIMARY_SOURCE_ARCHIVE_VERSION = 'primary-source-archive-v1';
export const DEFAULT_PRIMARY_SOURCE_ARCHIVE_DIR = fileURLToPath(new URL('../data/primary-source-archive-v1/', import.meta.url));
const clone = (value) => JSON.parse(JSON.stringify(value));
const fail = (code) => Object.assign(new Error(code), { code });
const pagePattern = /^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu;

function keyFor(slug) {
  if (typeof slug !== 'string' || !pagePattern.test(slug) || slug.length > 160) throw fail('SOURCE_ARCHIVE_IDENTITY_INVALID');
  return levelIdentifierKey(slug);
}

export function isArchivablePrimaryLevel(level) {
  const source = level?.loreSource;
  return Boolean(sourceIntroUrl(source?.url, level?.slug)
    && source?.version === LORE_SOURCE_VERSION && typeof source.truncated === 'boolean'
    && Array.isArray(source.entries) && source.entries.length > 0 && source.entries.length <= 4096
    && source.entries.every((entry) => typeof entry.text === 'string' && entry.text.trim()
      && Array.isArray(entry.section) && entry.section.every((heading) => typeof heading === 'string')));
}

// Content identity excludes retrieval time and derived gameplay contracts.
// Recompiling an intro must not invent a new historical source revision.
export function primarySourceContentHash(level) {
  if (!isArchivablePrimaryLevel(level)) throw fail('SOURCE_ARCHIVE_INPUT_INVALID');
  const source = level.loreSource;
  return crypto.createHash('sha256').update(JSON.stringify({
    slug: keyFor(level.slug), sourceUrl: sourceIntroUrl(source.url, level.slug),
    version: source.version, entries: source.entries, truncated: source.truncated,
    links: source.links || [], images: source.images || [], license: source.license || '',
  })).digest('hex');
}

async function atomicJson(filePath, value) {
  const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, 'utf8');
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, filePath); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await delay(30 * 2 ** attempt);
      }
    }
  } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

/** Durable source revisions, deliberately not an LRU or TTL cache. Canonical
 * wiki and its verified read-only transport remain one primary universe;
 * Fandom/Miraheze same-number pages can never enter this archive. */
export function createPrimarySourceArchive({ directory = DEFAULT_PRIMARY_SOURCE_ARCHIVE_DIR, now = Date.now } = {}) {
  const root = path.resolve(directory);
  let queue = Promise.resolve();

  async function revision(slug, hash) {
    const key = keyFor(slug);
    if (!/^[a-f0-9]{64}$/u.test(String(hash))) throw fail('SOURCE_ARCHIVE_HASH_INVALID');
    let payload;
    try { payload = JSON.parse(await readFile(path.join(root, key, `${hash}.json`), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw fail('SOURCE_ARCHIVE_REVISION_MISSING'); throw fail('SOURCE_ARCHIVE_CORRUPT'); }
    if (payload.version !== PRIMARY_SOURCE_ARCHIVE_VERSION || payload.sourceId !== 'wikidot-cn'
      || payload.canon !== 'wikidot' || payload.key !== key || payload.sourceHash !== hash
      || !isArchivablePrimaryLevel(payload.level) || keyFor(payload.level.slug) !== key
      || primarySourceContentHash(payload.level) !== hash) throw fail('SOURCE_ARCHIVE_CORRUPT');
    return payload;
  }

  async function get(slug, { sourceHash } = {}) {
    const key = keyFor(slug);
    if (sourceHash) return clone((await revision(slug, sourceHash)).level);
    let pointer;
    try { pointer = JSON.parse(await readFile(path.join(root, key, 'current.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw fail('SOURCE_ARCHIVE_CORRUPT'); }
    if (pointer.version !== PRIMARY_SOURCE_ARCHIVE_VERSION || pointer.key !== key) throw fail('SOURCE_ARCHIVE_CORRUPT');
    const level = clone((await revision(slug, pointer.sourceHash)).level);
    if (pointer.transport) {
      if (!Number.isFinite(Date.parse(pointer.transport.fetchedAt || ''))) throw fail('SOURCE_ARCHIVE_CORRUPT');
      level.loreSource.transport = clone(pointer.transport);
    }
    return level;
  }

  async function history(slug) {
    const key = keyFor(slug);
    let files;
    try { files = await readdir(path.join(root, key)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const result = [];
    for (const file of files.filter((name) => /^[a-f0-9]{64}\.json$/u.test(name))) {
      const item = await revision(slug, file.slice(0, 64));
      result.push({ sourceHash: item.sourceHash, savedAt: item.savedAt, sourceUrl: item.level.loreSource.url,
        partial: item.level.loreSource.truncated, entries: item.level.loreSource.entries.length });
    }
    return result.sort((a, b) => a.savedAt - b.savedAt || a.sourceHash.localeCompare(b.sourceHash));
  }

  async function list() {
    let names;
    try { names = await readdir(root, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const keys = names.filter((entry) => entry.isDirectory() && pagePattern.test(entry.name)).map((entry) => entry.name).sort();
    // Bounded disk parallelism, no full-library model/network work.
    const result = [];
    for (let start = 0; start < keys.length; start += 8) {
      result.push(...(await Promise.all(keys.slice(start, start + 8).map((key) => get(key)))).filter(Boolean));
    }
    return result;
  }

  function put(level) {
    let snapshot; let hash;
    try { snapshot = clone(level); hash = primarySourceContentHash(snapshot); }
    catch (error) { return Promise.reject(error.code ? error : fail('SOURCE_ARCHIVE_INPUT_INVALID')); }
    const operation = queue.catch(() => {}).then(async () => {
      const key = keyFor(snapshot.slug); const dir = path.join(root, key);
      await mkdir(dir, { recursive: true });
      const filePath = path.join(dir, `${hash}.json`);
      const payload = { version: PRIMARY_SOURCE_ARCHIVE_VERSION, sourceId: 'wikidot-cn', canon: 'wikidot', key,
        sourceHash: hash, savedAt: Number(now()), level: snapshot };
      // A revision is append-only. Existing corrupt content is never repaired
      // by overwriting it or by trusting a pointer's "valid" flag.
      const temporary = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
      try {
        await writeFile(temporary, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', flag: 'wx' });
        // The name becomes visible only after all bytes exist; a concurrent
        // reader/other archive instance cannot read a half-written revision.
        try { await link(temporary, filePath); }
        catch (error) { if (error.code !== 'EEXIST') throw error; await revision(snapshot.slug, hash); }
      } finally { await unlink(temporary).catch(() => {}); }
      const current = await get(snapshot.slug);
      // Recompilation of an old cached article must not roll the archive back
      // behind a more recent complete network receipt.
      const incomingTime = Date.parse(snapshot.loreSource.transport?.fetchedAt || '');
      const currentTime = Date.parse(current?.loreSource.transport?.fetchedAt || '');
      const currentSelected = !current || ((!snapshot.loreSource.truncated || current.loreSource.truncated)
        && (!Number.isFinite(currentTime) || Number.isFinite(incomingTime) && incomingTime >= currentTime));
      if (currentSelected) {
        await atomicJson(path.join(dir, 'current.json'), { version: PRIMARY_SOURCE_ARCHIVE_VERSION, key, sourceHash: hash,
          ...(Number.isFinite(incomingTime) ? { transport: snapshot.loreSource.transport } : {}) });
      }
      return { key, sourceHash: hash, archived: true, current: currentSelected };
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  return Object.freeze({ directory: root, get, list, history, put });
}

export const primarySourceArchive = createPrimarySourceArchive();
