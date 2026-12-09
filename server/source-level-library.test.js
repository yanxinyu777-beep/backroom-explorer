import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createSourceLevelLibrary } from './source-level-library.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { readSourceLevelIntro, readSourceIntroDocuments } from '../src/level-intro.js';
import { createApp } from './index.js';

const level = (slug, text) => ({ slug, title: `Level ${slug.replace('level-', '')}`,
  loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`,
    entries: [{ section: ['描述'], text }], truncated: false },
  currentScene: { narrative: 'private-player-state' }, apiPassword: 'do-not-export',
  gallery: [{ url: 'https://example.test/private?signature=do-not-export' }] });

test('主资料只读目录与具体介绍不调用生成或导出进度/图库/凭据，亚层保持完整身份', async () => {
  const levels = [level('level-30', '这是一片宽阔的草地与森林。'), level('level-c-30-k', '这是一条宽敞的白色瓷砖走廊。'),
    { ...level('level-0', '不同来源的记录。'), loreSource: { version: LORE_SOURCE_VERSION, url: 'https://backrooms.fandom.com/wiki/Level_0', entries: [{ text: '错误版本。' }] } }];
  const library = createSourceLevelLibrary({ loadLevels: async () => levels });
  const catalog = await library.list({ q: 'level-c-30.k' });
  assert.equal(catalog.total, 1); assert.equal(catalog.entries[0].id, 'level-c-30-k');
  assert.equal(catalog.catalogTotal, 2);
  const detail = await library.get('level-c-30.k');
  assert.equal(detail.slug, 'level-c-30-k');
  assert.ok(readSourceLevelIntro(detail).flatMap(({ items }) => items).length > 0);
  assert.doesNotMatch(JSON.stringify(detail), /private-player|do-not-export|gallery|apiPassword/u);
  assert.equal(detail.readOnly, true); assert.equal(detail.generationRequests, 0);
  assert.equal(await library.get('level-c-30'), null);
});

test('主资料HTTP可以在没有玩家存档和文本服务的情况下直接读取，缺档不改用他源', async () => {
  const library = createSourceLevelLibrary({ loadLevels: async () => [level('level-0', '这是一条宽敞的黄色墙纸走廊。')] });
  const server = createApp({ services: { listPrimarySourceLevels: library.list, getPrimarySourceLevel: library.get,
    startRun: async () => { throw new Error('must-not-start-game'); }, startRunStreaming: async () => { throw new Error('must-not-generate'); } } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const list = await (await fetch(`${base}/api/library/levels`)).json();
    assert.equal(list.total, 1); assert.equal(list.generationRequests, 0);
    const response = await fetch(`${base}/api/library/levels/level-0`);
    assert.equal(response.status, 200);
    const value = await response.json(); assert.equal(value.level.slug, 'level-0');
    assert.ok(readSourceLevelIntro(value.level).length === 4);
    assert.equal((await fetch(`${base}/api/library/levels/level-999999`)).status, 404);
  } finally { server.closeIdleConnections?.(); await new Promise((resolve) => server.close(resolve)); }
});

test('单层介绍只读该层档案，不加载全部目录或借用同号另一层', async () => {
  const seen = [];
  const library = createSourceLevelLibrary({ loadLevels: async () => assert.fail('full archive listing is not required'),
    loadLevel: async slug => {
      seen.push(slug);
      return level('level-c-30-k', '这是一条宽敞的白色瓷砖走廊。');
    } });
  assert.equal((await library.get('level-c-30.k')).slug, 'level-c-30-k');
  assert.equal(await library.get('level-c-30'), null);
  assert.deepEqual(seen, ['level-c-30-k', 'level-c-30']);
});
