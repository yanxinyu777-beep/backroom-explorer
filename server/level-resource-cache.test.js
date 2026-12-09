import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createLevelResourceCache,
  isValidLevelResource,
} from './level-resource-cache.js';

async function makeFixture(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'level-resource-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'verified-levels.json');
  return {
    directory,
    filePath,
    cache: createLevelResourceCache({ filePath, ...options }),
  };
}

function level(slug, extra = {}) {
  return {
    slug,
    label: slug.toUpperCase(),
    summary: [`${slug} 的稳定层级摘要。`],
    ...extra,
  };
}

test('validates level shape and requires summary or levelIntro text', () => {
  assert.equal(isValidLevelResource(level('level-0')), true);
  assert.equal(isValidLevelResource({ slug: 'level-1', levelIntro: ['稳定介绍'] }), true);
  assert.equal(isValidLevelResource({ slug: 'level-2', summary: '字符串摘要' }), true);
  assert.equal(isValidLevelResource({ slug: 'level-3', summary: [] }), false);
  assert.equal(isValidLevelResource({ slug: 'level-4', summary: [''] }), false);
  assert.equal(isValidLevelResource({ slug: 'level-5', summary: ['[object Object]'] }), false);
  assert.equal(isValidLevelResource({ slug: 'level-6', summary: ['有效'], summarySource: 'unavailable' }), false);
  assert.equal(isValidLevelResource({ summary: ['缺少 slug'] }), false);
});

test('set/get/list persist valid levels across cache instances', async (t) => {
  const { cache, filePath } = await makeFixture(t);
  await cache.set(level('level-0'));
  await cache.set({ slug: 'level-1', levelIntro: ['只含稳定介绍'] });

  assert.equal((await cache.get('level-0')).label, 'LEVEL-0');
  assert.deepEqual((await cache.list()).map((item) => item.slug), ['level-1', 'level-0']);

  const reopened = createLevelResourceCache({ filePath });
  assert.deepEqual((await reopened.list()).map((item) => item.slug), ['level-1', 'level-0']);
});

test('rejects invalid and non-serializable resources without changing disk state', async (t) => {
  const { cache } = await makeFixture(t);
  await cache.set(level('level-good'));

  await assert.rejects(cache.set({ slug: 'level-empty', summary: [] }), /invalid_level_resource/);
  const cyclic = level('level-cycle');
  cyclic.self = cyclic;
  await assert.rejects(cache.set(cyclic), /invalid_level_resource/);

  assert.deepEqual((await cache.list()).map((item) => item.slug), ['level-good']);
});

test('serializes concurrent writes without losing entries', async (t) => {
  const { cache, filePath } = await makeFixture(t, { maxEntries: 50 });
  await Promise.all(
    Array.from({ length: 40 }, (_, index) => cache.set(level(`level-${index}`))),
  );

  const reopened = createLevelResourceCache({ filePath, maxEntries: 50 });
  const slugs = new Set((await reopened.list()).map((item) => item.slug));
  assert.equal(slugs.size, 40);
  for (let index = 0; index < 40; index += 1) {
    assert.equal(slugs.has(`level-${index}`), true);
  }
});

test('evicts oldest entries and never permits capacity above 200', async (t) => {
  const fixture = await makeFixture(t, { maxEntries: 3 });
  await fixture.cache.set(level('level-a'));
  await fixture.cache.set(level('level-b'));
  await fixture.cache.set(level('level-c'));
  await fixture.cache.set(level('level-d'));

  assert.deepEqual((await fixture.cache.list()).map((item) => item.slug), [
    'level-d',
    'level-c',
    'level-b',
  ]);
  assert.equal(await fixture.cache.get('level-a'), null);

  const oversized = createLevelResourceCache({
    filePath: path.join(fixture.directory, 'oversized.json'),
    maxEntries: 999,
  });
  assert.equal(oversized.maxEntries, 200);
});

test('ignores damaged cache files and replaces them on the next valid set', async (t) => {
  const { cache, filePath, directory } = await makeFixture(t);
  await writeFile(filePath, '{not valid json', 'utf8');

  assert.deepEqual(await cache.list(), []);
  await cache.set(level('level-recovered'));

  const payload = JSON.parse(await readFile(filePath, 'utf8'));
  assert.equal(payload.version, 1);
  assert.equal(payload.entries[0].level.slug, 'level-recovered');
  const temporaryFiles = (await readdir(directory)).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(temporaryFiles, []);
});

test('returns defensive copies so callers cannot mutate cached data', async (t) => {
  const { cache } = await makeFixture(t);
  await cache.set(level('level-copy'));

  const first = await cache.get('level-copy');
  first.summary[0] = '被调用方修改';
  const second = await cache.get('level-copy');
  assert.equal(second.summary[0], 'level-copy 的稳定层级摘要。');
});
