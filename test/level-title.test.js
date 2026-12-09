import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createSourceLevelLibrary } from '../server/source-level-library.js';
import { composeLevelTitle, displayLevelTitle } from '../src/level-title.js';

test('only an actual alias is appended; formatted headings keep meaningful aliases', () => {
  assert.equal(composeLevelTitle('Level C-945', ' level c – 945 '), 'Level C-945');
  assert.equal(composeLevelTitle('Level C-770', '净室'), 'Level C-770 - “净室”');
  assert.equal(displayLevelTitle({ title: 'Level C-770 - “净室”', slug: 'level-c-770' }), 'Level C-770 - “净室”');
  assert.equal(displayLevelTitle({ slug: 'level-c-945' }), 'level-c-945');
});

test('real C-945 archive heading is repaired without renaming or rewriting a source record', async () => {
  const bytes = await readFile(new URL('../data/primary-source-archive-v1/level-c-945/1f9b9d23a02a8f8c275d35c9033fc5579513d618e2b6e46e7aaa39e1e4e6ff25.json', import.meta.url));
  const { level } = JSON.parse(bytes);
  const raw = JSON.stringify(level);
  assert.equal(level.title, 'Level C-945 - “Level C-945”');
  assert.equal(displayLevelTitle(level), 'Level C-945');
  const library = createSourceLevelLibrary({ loadLevels: async () => [level] });
  const listing = await library.list({ q: 'C-945' });
  assert.equal(listing.entries[0].pageTitle, 'Level C-945');
  const view = await library.get(level.slug);
  assert.equal(view.title, 'Level C-945');
  assert.deepEqual(view.loreSource.entries, level.loreSource.entries);
  assert.equal(JSON.stringify(level), raw);
});
