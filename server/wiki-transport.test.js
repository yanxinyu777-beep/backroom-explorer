import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCnWiki, validateWikiPage, CN_WIKI_ORIGIN } from './wiki-transport.js';

const url = `${CN_WIKI_ORIGIN}/level-c-42`;
const html = '<title>Level C-42</title><div id="page-content"><p>' + '这是有完整中文内容的层级资料，其中保存了环境规则与入口出口。'.repeat(3) + '</p></div>';
test('reject HTTP-200 error pages, wrong levels and English masquerading as CN', () => {
  assert.throws(() => validateWikiPage('<title>此页面不存在</title><div id="page-content">noise</div>', url));
  assert.throws(() => validateWikiPage(html.replaceAll('C-42', 'C-43'), url));
  assert.throws(() => validateWikiPage('<title>Level C-42</title><div id="page-content">English</div>', url));
  assert.doesNotThrow(() => validateWikiPage(html, url));
  assert.doesNotThrow(() => validateWikiPage(html.replaceAll('C-42', '5.1'), `${CN_WIKI_ORIGIN}/level-5-1`));
  assert.doesNotThrow(() => validateWikiPage(html.replaceAll('C-42', 'C-30.k'), `${CN_WIKI_ORIGIN}/level-c-30-k`));
  assert.doesNotThrow(() => validateWikiPage(html.replaceAll('Level C-42', '没有编号的文学标题') + '<script>WIKIREQUEST.info.pageUnixName = "level-c-42";</script>', url));
});
test('replica hedges a hung origin and aborts the losing request', async () => {
  let aborted = false;
  const fetchImpl = async (target, { signal }) => {
    if (target.startsWith(CN_WIKI_ORIGIN)) return new Promise((_, reject) => signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true }));
    return new Response(html);
  };
  const response = await fetchCnWiki(url, { fetchImpl, hedgeMs: 5, timeoutMs: 500 });
  assert.equal(response.sourceTransport.via, 'cn-readonly-proxy');
  assert.equal(response.sourceTransport.canonicalUrl, url);
  assert.equal(await response.text(), html);
  assert.equal(aborted, true);
});
test('total deadline includes stalled body; abort cannot deliver a partial page', async () => {
  const fetchImpl = async (_, { signal }) => ({ ok: true, status: 200, text: () => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const keepAlive = setTimeout(() => {}, 500);
  try { await assert.rejects(fetchCnWiki(url, { fetchImpl, hedgeMs: 5, timeoutMs: 100 })); }
  finally { clearTimeout(keepAlive); }
});
test('caller cancellation is propagated to both routes', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  const fetchImpl = async (_, { signal }) => { signal.throwIfAborted(); return new Response(html); };
  await assert.rejects(fetchCnWiki(url, { signal: controller.signal, fetchImpl, hedgeMs: 1 }));
});
