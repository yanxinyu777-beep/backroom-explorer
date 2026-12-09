import test from 'node:test';
import assert from 'node:assert/strict';

import { parseFandomLevelSupplement, parseChineseMediaWikiLevel, fetchFandomLevelSupplement, fetchChineseMediaWikiPage, MEDIAWIKI_RESPONSE_LIMIT_BYTES } from './fandom.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';

test('parseFandomLevelSupplement extracts compact cross-reference data', () => {
  const result = parseFandomLevelSupplement(`
    <html><head><title>Level 7 - Thalassophobia</title></head><body>
      <h1>Level 7 - Thalassophobia</h1>
      <div class="mw-parser-output">
        <div class="portable-infobox"><p>discard this</p></div>
        <p>海水覆盖了视野能触及的大片区域，平台边缘和远处的回声决定了可行路线。</p>
        <h2>Description</h2>
        <p>水面下的深度无法通过一次观察确认，岸边的结构会随着声音改变。</p>
        <h2>Entities</h2>
        <p>页面没有确认实体，条目只记录水域与平台的变化。</p>
        <a href="/wiki/Almond_Water">Almond Water</a>
      </div>
    </body></html>
  `, { url: 'https://backrooms.fandom.com/wiki/Level_7' });

  assert.equal(result.source, 'fandom');
  assert.match(result.summary, /水面/);
  assert.equal(result.url, 'https://backrooms.fandom.com/wiki/Level_7');
  assert.ok(result.sections.some((section) => section.kind === 'description'));
  assert.ok(result.links.some((link) => link.includes('Almond_Water')));
});

const chinesePage = '<div class="mw-parser-output"><h2>描述</h2><p>白色瓷砖铺满大厅，走廊通向水池，入口的灯光始终保持柔和，水面有微弱的涟漪。</p></div>';
const responseFor = (html, title = 'Level 0') => ({ ok: true, json: async () => ({ parse: { title, text: { '*': html } } }) });

test('中文归档保留所有章节、完整长段、列表条件、表格关系、图片和脚注关联', () => {
  const long = '大厅的墙面由白色瓷砖覆盖，水池之间以走廊相连。'.repeat(35) + '只有门口的灯熄灭后才能进入深水，其他情况下禁止靠近。';
  const html = `<div class="mw-parser-output"><h2>描述</h2><p>${long}<sup class="reference"><a href="#cite_note-limit-1">[1]</a></sup></p>
    <h2>区域</h2><h3>大厅</h3><p>大厅只有一座红色石桥。</p>
    <p>进入下列区域时必须遵守以下规则：</p><ul><li>只能沿左侧通道前进。</li><li>黑暗时不得进入水中。</li></ul>
    <h2>规则</h2><table><caption>水位变化规则</caption><tr><th>条件</th><th>后果</th></tr><tr><td>只有灯熄灭时</td><td>水位才会下降</td></tr></table>
    <h2>实体</h2><p>此处没有已经确认的实体。</p><h2>入口</h2><p>入口位于旧城北方的一个通道之内。</p><h2>出口</h2><p>出口仅在水位下降后才可通过。</p>
    <figure><img data-src="https://images.example.test/pool.jpg" src="data:image/gif;base64,AA" alt="泳池"><figcaption>出口前的白色水池。</figcaption></figure>
    <div class="mw-references-wrap"><ol class="references"><li id="cite_note-limit-1">限制只适用于东侧水池。<a href="#cite_ref-limit-1">↑</a></li></ol></div>
    </div>`;
  const result = parseFandomLevelSupplement(html, { url: 'https://backrooms.fandom.com/zh/wiki/Level_0', title: 'Level 0' });
  assert.equal(result.loreSource.version, LORE_SOURCE_VERSION);
  assert.equal(result.loreSource.truncated, false);
  assert.equal(result.sourceId, 'fandom-zh');
  assert.ok(result.sections.length > 4);
  const entry = result.loreSource.entries.find((item) => item.text.includes(long));
  assert.ok(entry);
  assert.match(entry.text, /其他情况下禁止靠近/u);
  assert.deepEqual(entry.footnoteIds, ['cite_note-limit-1']);
  assert.match(result.footnotes[0].text, /只适用于东侧/u);
  assert.ok(result.loreSource.entries.every((item) => item.sourceURL === result.url));
  assert.ok(result.loreSource.entries.some((item) => /条件：只有灯熄灭时；后果：水位才会下降/u.test(item.text)));
  assert.equal(result.tables[0].rows.length, 2);
  assert.ok(result.loreSource.entries.some((item) => /必须遵守以下规则.*只能沿左侧/u.test(item.text)));
  assert.equal(result.images[0].url, 'https://images.example.test/pool.jpg');
  assert.equal(result.images[0].caption, '出口前的白色水池。');
  assert.deepEqual(result.images[0].section, ['出口']);
});

test('中文源不得接受英语正文或防护页，完整预算不足时明确标为truncated', () => {
  assert.throws(() => parseFandomLevelSupplement('<div class="mw-parser-output"><p>An endless yellow room with no exits and no water.</p></div>'), /chinese_content_required/);
  assert.throws(() => parseFandomLevelSupplement('<html><title>Checking your connection</title></html>'), /content_missing/);
  const result = parseFandomLevelSupplement(chinesePage, { title: 'Level 0', maxChars: 20 });
  assert.equal(result.loreSource.truncated, true);
});

test('请求默认中文API且可mock，不会自动请求英文备用', async () => {
  const calls = [];
  const result = await fetchFandomLevelSupplement('level-0', { fetchImpl: async (url, options) => {
    calls.push({ url, signal: options.signal });
    return responseFor(chinesePage);
  } });
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, '/zh/api.php');
  assert.equal(new URL(calls[0].url).searchParams.get('page'), 'Level 0');
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(result.pageTitle, 'Level 0');
  assert.equal(result.sourcePageKey, 'fandom-zh:Level 0');
  assert.equal(result.url, 'https://backrooms.fandom.com/zh/wiki/Level_0');
});

test('403、非JSON、防护页、缺页和切换到重写版均明确失败', async () => {
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: false, status: 403 }) }), { code: 'fandom_source_blocked' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('HTML'); } }) }), { code: 'fandom_api_invalid_json' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true, json: async () => ({ error: { code: 'missingtitle' } }) }) }), { code: 'fandom_api_missingtitle' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => responseFor(chinesePage, 'Level 0/重写版') }), { code: 'mediawiki_page_identity_redirect' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ...responseFor(chinesePage), url: 'https://backrooms.fandom.com/api.php' }) }), { code: 'fandom_source_language_redirect' });
});

test('外部取消在请求前和进行中传递，超时不引入第二次请求', async () => {
  const aborted = new AbortController();
  aborted.abort(new Error('user_cancelled'));
  let calls = 0;
  await assert.rejects(fetchFandomLevelSupplement('level-0', { signal: aborted.signal, fetchImpl: async () => { calls += 1; return responseFor(chinesePage); } }), /user_cancelled/);
  assert.equal(calls, 0);
  const controller = new AbortController();
  const pending = fetchFandomLevelSupplement('level-0', { signal: controller.signal, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  controller.abort(new Error('stop_request'));
  await assert.rejects(pending, /stop_request/);
});

test('通用MediaWiki解析与请求保持来源隔离，不能把中文镜像归为Wikidot', async () => {
  const options = { source: 'mediawiki', sourceId: 'backroomszh-org', canon: 'backroomszh', sourceLabel: '后室中文维基',
    url: 'https://wiki.backroomszh.org/wiki/Level_0', title: 'Level 0' };
  const parsed = parseChineseMediaWikiLevel(chinesePage, options);
  assert.equal(parsed.sourceId, 'backroomszh-org');
  assert.equal(parsed.loreSource.sourceId, 'backroomszh-org');
  assert.equal(parsed.sourcePageKey, 'backroomszh-org:Level 0');
  const fetched = await fetchChineseMediaWikiPage({ ...options, pageTitle: options.title, pageUrl: options.url,
    apiUrl: 'https://wiki.backroomszh.org/api.php?action=parse&page=Level_0&format=json', fetchImpl: async () => responseFor(chinesePage) });
  assert.equal(fetched.canon, 'backroomszh');
  assert.equal(fetched.url, options.url);
});

test('原图只来自实际图片链接，File说明页面和推测resize地址不冒充原图', () => {
  const html = '<div class="mw-parser-output"><p>白色瓷砖铺满大厅，走廊通向水池，入口的灯光始终保持柔和，水面有微弱的涟漪。</p><figure><a href="https://images.example.test/original.jpg"><img src="https://images.example.test/thumb.jpg"></a></figure><figure><a href="/zh/wiki/File:Pool.jpg"><img src="https://images.example.test/pool.jpg/revision/latest/scale-to-width-down/300"></a></figure></div>';
  const result = parseFandomLevelSupplement(html, { url: 'https://backrooms.fandom.com/zh/wiki/Level_0' });
  assert.equal(result.images[0].assetOriginal, 'https://images.example.test/original.jpg');
  assert.equal(result.images[1].assetOriginal, undefined);
  assert.match(result.images[1].url, /scale-to-width-down\/300/u);
});

test('请求超时只调用一次，不因allowPageRedirect绕过页面或来源身份', async () => {
  let calls = 0;
  await assert.rejects(fetchFandomLevelSupplement('level-0', { timeoutMs: 100, fetchImpl: (_url, { signal }) => {
    calls += 1;
    return new Promise((resolve, reject) => {
      const hold = setTimeout(() => resolve(responseFor(chinesePage)), 250);
      signal.addEventListener('abort', () => { clearTimeout(hold); reject(signal.reason); }, { once: true });
    });
  } }), { name: 'TimeoutError' });
  assert.equal(calls, 1);
  await assert.rejects(fetchFandomLevelSupplement('level-0', { allowPageRedirect: true, fetchImpl: async () => responseFor(chinesePage, 'Level 0/重写版') }), { code: 'mediawiki_page_identity_redirect' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ...responseFor(chinesePage), url: 'https://other.example.test/zh/api.php' }) }), { code: 'mediawiki_source_redirect' });
});

test('流式JSON保留页面和修订号，UTF8跨块不能损坏中文', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ parse: { title: 'Level 0', pageid: 81, revid: 908, text: { '*': chinesePage } } }));
  let offset = 0;
  const body = new ReadableStream({ pull(controller) {
    if (offset >= bytes.length) return controller.close();
    controller.enqueue(bytes.slice(offset, offset + 7));
    offset += 7;
  } });
  let requested;
  const result = await fetchFandomLevelSupplement('level-0', { fetchImpl: async (url) => { requested = url; return new Response(body); } });
  assert.ok(new URL(requested).searchParams.get('prop').split('|').includes('revid'));
  assert.equal(result.revisionId, 908);
  assert.equal(result.pageId, 81);
  assert.equal(result.loreSource.revisionId, 908);
  assert.equal(result.loreSource.pageId, 81);
  assert.match(result.loreSource.entries[0].text, /白色瓷砖/u);
  assert.equal(result.loreSource.chars, result.loreSource.entries.reduce((n, entry) => n + entry.text.length, 0));
});

test('超过4MB时流式读取立即取消，长度头预检和text/json兼容路径均拒绝', async () => {
  let cancelled = false;
  let jsonCalls = 0;
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024)); }, cancel() { cancelled = true; } });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true, body, json: async () => { jsonCalls += 1; return {}; } }) }), { code: 'mediawiki_response_too_large' });
  assert.equal(cancelled, true);
  assert.equal(jsonCalls, 0);
  const large = 'x'.repeat(MEDIAWIKI_RESPONSE_LIMIT_BYTES + 1);
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true, text: async () => large }) }), { code: 'mediawiki_response_too_large' });
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true, json: async () => ({ padding: large }) }) }), { code: 'mediawiki_response_too_large' });
  let headerCancelled = false;
  await assert.rejects(fetchFandomLevelSupplement('level-0', { fetchImpl: async () => ({ ok: true,
    headers: new Headers({ 'content-length': String(MEDIAWIKI_RESPONSE_LIMIT_BYTES + 1) }),
    body: new ReadableStream({ cancel() { headerCancelled = true; } }),
  }) }), { code: 'mediawiki_response_too_large' });
  assert.equal(headerCancelled, true);
});

test('超时贯穿响应头之后的正文流读取，取消卡住的reader', async () => {
  let cancelled = false;
  // Keep the test alive; AbortSignal.timeout itself has an unref'ed timer.
  const hold = setTimeout(() => {}, 400);
  try {
    await assert.rejects(fetchFandomLevelSupplement('level-0', { timeoutMs: 100, fetchImpl: async () => ({ ok: true,
      body: new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; } }),
    }) }), { name: 'TimeoutError' });
    assert.equal(cancelled, true);
  } finally { clearTimeout(hold); }
});
