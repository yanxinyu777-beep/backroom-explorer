import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createLoreLibrary, sourcePageUrl } from './lore-library.js';
import { createLoreCollector, createFandomSupplementReader, levelSlugToLibraryTitle, relatedMaterialTitles, loreFetchErrorCode } from './lore-collector.js';

const html = `<div class="mw-parser-output"><h2>描述</h2><p>白色瓷砖铺满相互连接的房间，水中映出窗外柔和的日光。室内没有声音之外的任何相遇记录；尚未证实的推测不能当成确定事实。</p><h2>入口与出口</h2><ul><li>只有进入特定窗口时才能抵达另一处，不可把任何窗口当作出口。</li></ul><a href="/zh/wiki/Entity_2">实体二</a><a href="/zh/wiki/Level_11">另一层</a></div>`;
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('runtime independent-source lookup is offline and never promotes raw partial material', async () => {
  let calls = 0;
  const collector = { collectPage: async () => { calls++; throw new Error('offline'); } };
  const library = { get: async () => null };
  const dumpCache = { get: async (_source, title) => title === 'Level 37' ? {
    material: { url: sourcePageUrl('fandom-zh', title), rawWikitext: '{{unknown}}', chars: 0, revisionId: 1 },
    completeness: { unresolvedCount: 1, rawPreserved: true },
  } : null };
  const read = createFandomSupplementReader({ library, dumpCache, collector });
  const result = await read('level-37');
  assert.equal(result.validatedForGame, false);
  assert.equal(result.retrievalStatus, 'raw-dump-archive');
  assert.equal(result.loreSource, undefined);
  assert.equal(result.rawWikitext, undefined);
  assert.equal(await read('level-189'), null);
  assert.equal(calls, 0);
  await assert.rejects(read('level-189', { allowNetwork: true }), /offline/);
  assert.equal(calls, 1);
});

test('slug mapping names CN/ZH distinctly and does not flatten sublevels', () => {
  assert.equal(levelSlugToLibraryTitle('level-c-1235'), 'Level C-1235');
  assert.equal(levelSlugToLibraryTitle('level-zh-0'), 'Level ZH 0');
  assert.equal(levelSlugToLibraryTitle('level-cn-88'), 'Level CN 88');
  assert.equal(levelSlugToLibraryTitle('Level_0/重写版'), 'Level 0/重写版');
});

test('public acquisition error does not expose numeric DOM timeout code as unexplained 23', () => {
  assert.equal(loreFetchErrorCode(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 'lore_source_timeout');
  assert.equal(loreFetchErrorCode(new DOMException('Aborted', 'AbortError')), 'lore_source_aborted');
  assert.equal(loreFetchErrorCode(Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })), 'lore_source_timeout');
});

test('collector validates Chinese site, paginates discovery and saves full sections', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-collector-'));
  const calls = [];
  try {
    const fetchImpl = async (url) => {
      const parsed = new URL(url); const params = parsed.searchParams; calls.push(parsed);
      assert.equal(parsed.pathname, '/zh/api.php');
      if (params.get('meta') === 'siteinfo') return response({ query: { general: { lang: 'zh', sitename: '中文后室' } } });
      if (params.get('list') === 'allpages') return params.has('apcontinue')
        ? response({ query: { allpages: [{ title: 'Level 37' }] } })
        : response({ query: { allpages: [{ title: 'Level 0' }] }, continue: { apcontinue: 'Level 37', continue: '-||' } });
      return response({ parse: { title: params.get('page'), text: { '*': html }, revid: 77 } });
    };
    const library = createLoreLibrary({ directory }); const collector = createLoreCollector({ library, fetchImpl });
    assert.equal((await collector.probe('fandom-zh')).language, 'zh');
    assert.deepEqual(await collector.discover('fandom-zh', { limit: 2 }), ['Level 0', 'Level 37']);
    const rows = await collector.collect('fandom-zh', ['Level 37'], { maxPages: 2 });
    assert.equal(rows.length, 2); assert.ok(rows.every((row) => row.ok));
    assert.equal(rows[1].pageTitle, 'Entity 2');
    const saved = await library.get('fandom-zh', 'Level 37');
    assert.match(saved.loreSource.entries.map((entry) => entry.text).join('\n'), /只有进入特定窗口/u);
    assert.ok(saved.sections.some((section) => section.title.includes('出口')));
    const count = calls.length;
    assert.equal((await collector.collectPage('fandom-zh', 'Level 37')).retrievalStatus, 'archive');
    assert.equal(calls.length, count);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('403 stops further requests for this source; archived pages still load', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-collector-'));
  try {
    let calls = 0; let currentTime = 1000;
    const library = createLoreLibrary({ directory });
    const collector = createLoreCollector({ library, now: () => currentTime, fetchImpl: async () => { calls += 1; return response({}, 403); } });
    const rows = await collector.collect('fandom-zh', ['Level 0', 'Level 37', 'Level 11']);
    assert.equal(calls, 1); assert.equal(rows[0].error, 'fandom_source_blocked');
    assert.equal(rows[1].status, 'skipped'); assert.equal(rows[2].status, 'skipped');
    await assert.rejects(collector.collectPage('fandom-zh', 'Level 0'), /cooldown/u);
    assert.equal(calls, 1);
    currentTime += 300001;
    await assert.rejects(collector.collectPage('fandom-zh', 'Level 0'), /blocked/u);
    assert.equal(calls, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a rejected refresh leaves the previous complete archive unchanged', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-collector-'));
  try {
    let failed = false;
    const library = createLoreLibrary({ directory });
    const collector = createLoreCollector({ library, fetchImpl: async () => failed ? response({}, 403) : response({ parse: { title: 'Level 0', text: { '*': html } } }) });
    const first = await collector.collectPage('fandom-zh', 'Level 0');
    failed = true;
    await assert.rejects(collector.collectPage('fandom-zh', 'Level 0', { forceRefresh: true }), /blocked/u);
    const cached = await collector.collectPage('fandom-zh', 'Level 0');
    assert.deepEqual(cached.loreSource, first.loreSource);
    assert.equal(cached.retrievalStatus, 'archive');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('probe refuses English and 200 HTML challenge pages', async () => {
  await assert.rejects(createLoreCollector({ fetchImpl: async () => response({ query: { general: { lang: 'en' } } }) }).probe('fandom-zh'), /not_chinese/u);
  await assert.rejects(createLoreCollector({ fetchImpl: async () => new Response('<html>Checking your connection</html>') }).probe('backroomszh-org'), /invalid_json/u);
});

test('metadata endpoints cannot silently redirect canon or use an unverified page template', async () => {
  const redirected = createLoreCollector({ fetchImpl: async () => ({ ok: true, url: 'https://other.example.test/zh/api.php', json: async () => ({}) }) });
  await assert.rejects(redirected.probe('fandom-zh'), /endpoint_redirect/u);
  const wrongTemplate = createLoreCollector({ fetchImpl: async () => response({ query: { general: { lang: 'zh', articlepath: '/en/wiki/$1' } } }) });
  await assert.rejects(wrongTemplate.probe('fandom-zh'), /page_template_mismatch/u);
});

test('linked materials cannot silently cross canon or include unrelated level facts', () => {
  const links = [{ url: 'https://backrooms.fandom.com/zh/wiki/Entity_ZH_29' },
    { url: 'https://backrooms.fandom.com/wiki/Entity_1' }, { url: 'https://wiki.backroomszh.org/Entity_1' },
    { url: 'https://backrooms.fandom.com/zh/wiki/User:X/Entity_3' }, { url: 'https://backrooms.fandom.com/zh/wiki/Level_0' }];
  assert.deepEqual(relatedMaterialTitles({ sourceId: 'fandom-zh', sourceLinks: links }), ['Entity ZH 29']);
});
