import * as cheerio from 'cheerio';

export const CN_WIKI_ORIGIN = 'https://backrooms-wiki-cn.wikidot.com';
export const CN_READONLY_ORIGIN = 'https://brcn.backroomswiki.cn';
let primaryFailedUntil = 0;

// This is a transport replica of the CN site, NOT another Backrooms canon.
// Validate identity before accepting it; never mistake a 200 error page for lore.
export function validateWikiPage(html, canonicalUrl) {
  const $ = cheerio.load(html);
  const slug = new URL(canonicalUrl).pathname.slice(1);
  const title = $('#page-title').text().trim() || $('title').text().trim();
  if (!$('#page-content').length || /此页面不存在|页面不存在|page does not exist|access denied|just a moment/i.test(title)) {
    throw new Error('wiki_invalid_document');
  }
  if (/^level-(?:[a-z]-)?\d/i.test(slug)) {
    const expected = slug.replace(/^level-/i, '').toLowerCase().replace(/\./g, '-');
    const actual = title.match(/Level\s+((?:[A-Z]-)?\d+(?:[.-][a-z0-9]+)*)/i)?.[1]?.toLowerCase();
    const declaredSlug = html.match(/WIKIREQUEST\.info\.pageUnixName\s*=\s*["']([^"']+)["']/i)?.[1];
    // Literary pages may intentionally hide the level number in their title.
    // The Wikidot page identity is still required, not merely the request URL.
    if (actual ? actual.replace(/\./g, '-') !== expected : declaredSlug !== slug) throw new Error('wiki_level_identity_mismatch');
    if (($('#page-content').text().match(/\p{Script=Han}/gu) || []).length < 40) throw new Error('wiki_wrong_language_or_empty');
  }
  return { title };
}

export async function fetchCnWiki(url, { signal, timeoutMs = 12000, fetchImpl = fetch, hedgeMs = 700 } = {}) {
  const canonical = new URL(url);
  if (canonical.origin !== CN_WIKI_ORIGIN) throw new Error('wiki_origin_not_allowed');
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(Math.max(100, timeoutMs));
  const combined = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])]);
  const started = Date.now();
  let timer;
  const failures = [];
  const request = async (origin) => {
    const requestedUrl = `${origin}${canonical.pathname}${canonical.search}`;
    const response = await fetchImpl(requestedUrl, { signal: combined, headers: { 'user-agent': 'BackroomsGame/1.0 (read-only lore retrieval)' } });
    if (!response.ok) throw new Error(`wiki_http_${response.status}`);
    if (response.url && new URL(response.url).origin !== origin) throw new Error('wiki_unexpected_redirect_origin');
    // Deadline covers the BODY too, not only receipt of HTTP headers.
    const html = await response.text();
    if (html.length > 4_000_000) throw new Error('wiki_document_too_large');
    const identity = validateWikiPage(html, url);
    const buffered = new Response(html, { status: response.status, headers: response.headers });
    Object.defineProperty(buffered, 'url', { value: response.url || requestedUrl });
    buffered.sourceTransport = { canonicalUrl: url, fetchedUrl: response.url || requestedUrl,
      via: origin === CN_WIKI_ORIGIN ? 'primary' : 'cn-readonly-proxy', fetchedAt: new Date().toISOString(),
      elapsedMs: Date.now() - started, ...identity };
    return buffered;
  };
  try {
    if (Date.now() < primaryFailedUntil && fetchImpl === fetch) return await request(CN_READONLY_ORIGIN).catch((error) => { failures.push(error); return request(CN_WIKI_ORIGIN); });
    let startReplica;
    const replica = new Promise((resolve, reject) => {
      let launched = false;
      startReplica = () => { if (!launched) { launched = true; request(CN_READONLY_ORIGIN).then(resolve, reject); } };
      timer = setTimeout(startReplica, hedgeMs);
    });
    const primary = request(CN_WIKI_ORIGIN).catch((error) => { startReplica(); throw error; });
    const winner = await Promise.any([primary, replica]);
    if (fetchImpl === fetch) primaryFailedUntil = winner.sourceTransport.via === 'primary' ? 0 : Date.now() + 60_000;
    return winner;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw new AggregateError([...failures, ...(error.errors || [error])], 'wiki_all_routes_failed');
  } finally { clearTimeout(timer); controller.abort(); }
}
