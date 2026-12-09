import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPrimarySourceArchive, primarySourceContentHash } from './primary-source-archive.js';
import { createLevelResourceCache } from './level-resource-cache.js';
import { createSourceLevelLibrary } from './source-level-library.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';

// Deliberately synthetic storage fixtures, never evidence of a real level.
const sample = (slug, text = '用于持久化测试的白色房间。') => ({ slug, label: slug,
  summarySource: 'wiki', summary: [text], loreSource: { version: LORE_SOURCE_VERSION,
    url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, entries: [{ section: ['描述'], text }],
    truncated: false, chars: text.length, license: 'test-fixture-only' } });
const fixture = async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backrooms-source-archive-'));
  return { directory, archive: createPrimarySourceArchive({ directory }) };
};

test('permanent primary source survives hot-cache eviction and restart, including read-only library', async () => {
  const { directory, archive } = await fixture();
  const filePath = path.join(directory, 'hot-cache.json');
  const cache = createLevelResourceCache({ filePath, maxEntries: 2, archive });
  for (let index = 0; index < 5; index++) await cache.set(sample(`level-${index}`));
  assert.equal((await cache.list()).length, 2);
  const reopenedArchive = createPrimarySourceArchive({ directory });
  const reopenedCache = createLevelResourceCache({ filePath, maxEntries: 2, archive: reopenedArchive });
  assert.equal((await reopenedCache.get('level-0')).loreSource.entries[0].text, '用于持久化测试的白色房间。');
  assert.equal((await reopenedArchive.list()).length, 5);
  const library = createSourceLevelLibrary({ loadLevels: () => reopenedArchive.list() });
  assert.equal((await library.list()).catalogTotal, 5);
  assert.equal((await library.get('level-0')).loreSource.entries[0].text, '用于持久化测试的白色房间。');
});

test('source revisions are immutable, timestamp/recompiled contracts do not create fake history', async () => {
  const { archive } = await fixture(); const level = sample('level-41');
  const first = await archive.put(level);
  await archive.put({ ...level, levelIntro: ['一个新编译介绍。'], loreSource: { ...level.loreSource,
    transport: { fetchedAt: '2026-10-11T00:00:00Z' } } });
  assert.equal((await archive.history(level.slug)).length, 1);
  const changed = sample(level.slug, '用于持久化测试的黑色房间。');
  changed.loreSource.transport = { fetchedAt: '2026-10-12T00:00:00Z' };
  await archive.put(changed);
  assert.equal((await archive.history(level.slug)).length, 2);
  assert.equal((await archive.get(level.slug)).loreSource.entries[0].text, changed.loreSource.entries[0].text);
  assert.equal((await archive.get(level.slug, { sourceHash: first.sourceHash })).loreSource.entries[0].text, level.loreSource.entries[0].text);
});

test('partial retrieval remains inspectable but cannot replace a complete source', async () => {
  const { archive } = await fixture(); const complete = sample('level-42');
  await archive.put(complete);
  const partial = sample('level-42', '用于测试的不完整原段。'); partial.loreSource.truncated = true;
  const result = await archive.put(partial);
  assert.equal(result.current, false);
  assert.equal((await archive.get('level-42')).loreSource.truncated, false);
  assert.equal((await archive.get('level-42', { sourceHash: result.sourceHash })).loreSource.truncated, true);
  const cache = createLevelResourceCache({ filePath: path.join(archive.directory, 'partial-hot.json'), archive });
  await cache.set(partial);
  assert.equal((await cache.get('level-42')).loreSource.truncated, false, 'partial hot entry must prefer complete durable source');
});

test('other canon, wrong identity, empty source and path traversal cannot be archived', async () => {
  const { archive } = await fixture();
  for (const bad of [sample('../level-0'), { ...sample('level-43'), loreSource: { ...sample('level-43').loreSource,
    url: 'https://backrooms.fandom.com/zh/wiki/Level_43' } },
  { ...sample('level-43'), loreSource: { ...sample('level-44').loreSource } },
  { ...sample('level-43'), loreSource: { ...sample('level-43').loreSource, entries: [] } }])
    await assert.rejects(archive.put(bad), /SOURCE_ARCHIVE_/u);
  await assert.rejects(archive.get('../level-0'), /IDENTITY_INVALID/u);
  assert.deepEqual(await archive.list(), []);
});

test('corrupt source bytes are never overwritten or treated as a valid archive', async () => {
  const { directory, archive } = await fixture(); const level = sample('level-45');
  const { sourceHash } = await archive.put(level);
  const revisionPath = path.join(directory, level.slug, `${sourceHash}.json`);
  const payload = JSON.parse(await readFile(revisionPath, 'utf8'));
  payload.level.loreSource.entries[0].text = '篡改的内容。';
  await writeFile(revisionPath, JSON.stringify(payload));
  await assert.rejects(archive.get(level.slug), /CORRUPT/u);
  await assert.rejects(archive.put(level), /CORRUPT/u);
  assert.equal(JSON.parse(await readFile(revisionPath, 'utf8')).level.loreSource.entries[0].text, '篡改的内容。');
});

test('different archive instances publish only complete immutable revisions during concurrent writes', async () => {
  const { directory, archive } = await fixture(); const other = createPrimarySourceArchive({ directory });
  const level = sample('level-46');
  await Promise.all([archive.put(level), other.put(level), archive.put(sample('level-47'))]);
  assert.equal((await other.list()).length, 2);
  assert.equal((await archive.history(level.slug)).length, 1);
  const copy = await archive.get(level.slug); copy.loreSource.entries[0].text = '本地副本变化。';
  assert.equal(primarySourceContentHash(await archive.get(level.slug)), primarySourceContentHash(level));
});

test('archive size is not restricted to the 200-slot hot-cache limit', async () => {
  const { archive } = await fixture();
  await Promise.all(Array.from({ length: 205 }, (_, index) => archive.put(sample(`level-${index}`))));
  assert.equal((await archive.list()).length, 205);
  assert.ok(await archive.get('level-0'));
});

test('recompiling stale source cannot roll archive or hot cache behind a newer retrieval', async () => {
  const { archive } = await fixture();
  const old = sample('level-48', '用于存储测试的旧版本。'); old.loreSource.transport = { fetchedAt: '2026-10-01T00:00:00Z' };
  const fresh = sample('level-48', '用于存储测试的新版本。'); fresh.loreSource.transport = { fetchedAt: '2026-10-12T00:00:00Z' };
  await archive.put(old); await archive.put(fresh);
  assert.equal((await archive.put({ ...old, levelIntro: ['重新编译的介绍。'] })).current, false);
  assert.equal((await archive.get(old.slug)).loreSource.entries[0].text, fresh.loreSource.entries[0].text);
  assert.equal((await archive.history(old.slug)).length, 2);
  const cache = createLevelResourceCache({ filePath: path.join(archive.directory, 'old-hot.json'), archive });
  await cache.set(old);
  assert.equal((await cache.get(old.slug)).loreSource.entries[0].text, fresh.loreSource.entries[0].text);
});

test('same source updates retrieval freshness without overwriting its historical revision', async () => {
  const { archive } = await fixture(); const old = sample('level-49');
  old.loreSource.transport = { fetchedAt: '2026-10-01T00:00:00Z' }; const first = await archive.put(old);
  await archive.put({ ...old, loreSource: { ...old.loreSource, transport: { fetchedAt: '2026-10-12T00:00:00Z' } } });
  assert.equal((await archive.history(old.slug)).length, 1);
  assert.equal((await archive.get(old.slug)).loreSource.transport.fetchedAt, '2026-10-12T00:00:00Z');
  assert.equal((await archive.get(old.slug, { sourceHash: first.sourceHash })).loreSource.transport.fetchedAt, '2026-10-01T00:00:00Z');
});
