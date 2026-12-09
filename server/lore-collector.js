import { fetchChineseMediaWikiPage, readBoundedJSON } from './fandom.js';
import { LORE_LIBRARY_SOURCES, loreLibrary, normalizePageTitle, sourcePageUrl } from './lore-library.js';
import { dumpMaterialCache } from './dump-material-cache.js';

const fail = (code) => Object.assign(new Error(code), { code });
export function loreFetchErrorCode(error) {
  if (error?.name === 'TimeoutError' || error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') return 'lore_source_timeout';
  if (error?.name === 'AbortError') return 'lore_source_aborted';
  if (typeof error?.code === 'string') return error.code;
  return error?.cause?.code || error?.message || 'lore_source_error';
}
export function levelSlugToLibraryTitle(slug) {
  const value = String(slug || '').trim();
  if (!/^level-/iu.test(value)) return normalizePageTitle(value);
  const suffix = value.slice(6).replace(/^c-/iu, 'C-').replace(/^(zh|cn)-/iu, (_, group) => `${group.toUpperCase()} `);
  return normalizePageTitle(`Level ${suffix}`);
}

export function relatedMaterialTitles(material) {
  const profile = LORE_LIBRARY_SOURCES[material.sourceId];
  if (!profile) return [];
  const links = material.sourceLinks || material.loreSource?.links || [];
  const titles = [];
  for (const link of links) {
    try {
      const target = new URL(link.url);
      if (target.origin !== profile.origin || !target.pathname.startsWith(profile.pagePrefix)) continue;
      const title = normalizePageTitle(decodeURIComponent(target.pathname.slice(profile.pagePrefix.length)));
      // Linked entities/items only: no user sandboxes, theories, archives or
      // other levels whose furniture must not leak into this scene.
      if (!/^(?:Entity|Object|实体|物品|杏仁水|Almond Water)(?:\b|\s|$)/iu.test(title) || title.includes(':') || title.includes('/')) continue;
      if (!titles.includes(title)) titles.push(title);
    } catch { /* Invalid link is not a request target. */ }
  }
  return titles;
}

/** Background ingestion; never calls a model and never bypasses site access controls. */
export function createLoreCollector({ library = loreLibrary, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const failures = new Map();
  const pending = new Map();
  function profileFor(sourceId) {
    const profile = LORE_LIBRARY_SOURCES[sourceId];
    if (!profile) throw fail('lore_library_unknown_source');
    return profile;
  }
  function assertAvailable(sourceId) {
    if ((failures.get(sourceId)?.until || 0) > now()) throw fail('lore_source_cooldown');
  }
  function rememberFailure(sourceId, error) {
    if (/blocked|http_403|http_429|challenge|invalid_json|language_redirect|source_redirect/iu.test(error.code || error.message)) {
      failures.set(sourceId, { until: now() + 300000, reason: error.code || error.message });
    } else if (/timeout|fetch failed|connect|ECONN|UND_ERR/iu.test(`${error.name} ${error.message} ${error.cause?.code || ''}`)) {
      failures.set(sourceId, { until: now() + 30000, reason: 'lore_source_timeout' });
    }
  }
  async function jsonRequest(sourceId, params, { timeoutMs = 8000, signal } = {}) {
    const profile = profileFor(sourceId);
    assertAvailable(sourceId);
    const deadline = AbortSignal.timeout(Math.max(100, Math.min(30000, Number(timeoutMs) || 8000)));
    try {
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const response = await fetchImpl(`${profile.apiUrl}?${new URLSearchParams({ ...params, format: 'json', formatversion: '2' })}`, {
        signal: requestSignal,
        headers: { accept: 'application/json', 'user-agent': 'BackroomsStoryBot/1.0 (local read-only lore acquisition)' },
      });
      if (!response.ok) throw fail([403, 429].includes(response.status) ? 'lore_source_blocked' : `lore_source_http_${response.status}`);
      if (response.url && (new URL(response.url).origin !== profile.origin || new URL(response.url).pathname !== new URL(profile.apiUrl).pathname)) throw fail('lore_source_endpoint_redirect');
      let data;
      try { data = await readBoundedJSON(response, requestSignal); }
      catch (error) { if (error instanceof SyntaxError) throw fail('lore_source_invalid_json'); throw error; }
      if (data.error) throw fail(`lore_source_api_${data.error.code || 'error'}`);
      return data;
    } catch (error) { if (!signal?.aborted) rememberFailure(sourceId, error); throw error; }
  }
  async function probe(sourceId, options = {}) {
    const data = await jsonRequest(sourceId, { action: 'query', meta: 'siteinfo', siprop: 'general|rightsinfo' }, options);
    const info = data.query?.general;
    if (!info || !/^zh(?:-|$)/iu.test(String(info.lang || ''))) throw fail('lore_source_not_chinese');
    // Do not assert an unverified mirror/template. Public siteinfo can confirm
    // the exact article path before discover/collect uses the fixed profile.
    if (info.articlepath && info.articlepath !== `${profileFor(sourceId).pagePrefix}$1`) throw fail('lore_source_page_template_mismatch');
    return { sourceId, canon: profileFor(sourceId).canon, siteName: info.sitename,
      language: info.lang, rights: data.query?.rightsinfo || null };
  }
  async function discover(sourceId, { limit = 20, prefix = 'Level ', ...options } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 20));
    const titles = [];
    let continuation = {};
    // Bounded API pagination, not an unbounded recursive site crawler.
    for (let request = 0; request < 4 && titles.length < cap; request += 1) {
      const data = await jsonRequest(sourceId, { action: 'query', list: 'allpages', apnamespace: '0',
        apprefix: prefix, aplimit: String(Math.min(50, cap - titles.length)), ...continuation }, options);
      for (const page of data.query?.allpages || []) {
        const title = normalizePageTitle(page.title);
        if (!titles.includes(title) && !title.includes('/') && !title.includes(':')) titles.push(title);
      }
      if (!data.continue?.apcontinue) break;
      continuation = data.continue;
    }
    return titles;
  }
  async function collectPage(sourceId, pageTitle, options = {}) {
    const profile = profileFor(sourceId);
    const title = normalizePageTitle(pageTitle);
    const existing = await library.get(sourceId, title);
    if (existing && !options.forceRefresh) return { ...existing, retrievalStatus: 'archive' };
    assertAvailable(sourceId);
    const key = `${sourceId}:${title}`;
    // Abortable operations never join a request governed by another caller.
    if (!options.signal && pending.has(key)) return pending.get(key);
    const operation = (async () => {
      try {
        const params = new URLSearchParams({ action: 'parse', page: title, prop: 'text|sections|images|displaytitle|revid', format: 'json' });
        const material = await fetchChineseMediaWikiPage({ apiUrl: `${profile.apiUrl}?${params}`, pageUrl: sourcePageUrl(sourceId, title),
          pageTitle: title, sourceId, canon: profile.canon, source: sourceId, sourceLabel: sourceId === 'fandom-zh' ? 'Backrooms Fandom 中文 Wiki' : '后室中文数据库',
          fetchImpl, signal: options.signal, timeoutMs: options.timeoutMs || 8000 });
        const saved = await library.save(material);
        failures.delete(sourceId);
        return { ...saved, retrievalStatus: 'fetched' };
      } catch (error) { if (!options.signal?.aborted) rememberFailure(sourceId, error); throw error; }
    })();
    if (!options.signal) {
      pending.set(key, operation);
      operation.finally(() => { if (pending.get(key) === operation) pending.delete(key); }).catch(() => {});
    }
    return operation;
  }
  async function collect(sourceId, titles, { maxPages = 20, relatedPerPage = 3, ...options } = {}) {
    const cap = Math.max(1, Math.min(200, Number(maxPages) || 20));
    const queue = [...new Set(titles.map(normalizePageTitle))].slice(0, cap);
    const results = [];
    for (let index = 0; index < queue.length && index < cap; index += 1) {
      options.signal?.throwIfAborted();
      const title = queue[index];
      const started = now();
      try {
        const material = await collectPage(sourceId, title, options);
        results.push({ pageTitle: title, ok: true, status: material.retrievalStatus, url: material.url,
          chars: material.loreSource.chars, paragraphs: material.loreSource.entries.length, sections: material.sections.length,
          images: material.loreSource.images.length, footnotes: material.footnotes?.length || 0, ms: now() - started });
        if (relatedPerPage) for (const related of relatedMaterialTitles(material).slice(0, Math.min(6, relatedPerPage))) {
          if (queue.length >= cap) break;
          if (!queue.includes(related)) queue.push(related);
        }
      } catch (error) {
        if (options.signal?.aborted) throw error;
        results.push({ pageTitle: title, ok: false, error: loreFetchErrorCode(error), ms: now() - started });
        if ((failures.get(sourceId)?.until || 0) > now()) {
          for (const skipped of queue.slice(index + 1, cap)) results.push({ pageTitle: skipped, ok: false, status: 'skipped', error: 'lore_source_cooldown' });
          break;
        }
      }
    }
    return results;
  }
  return Object.freeze({ probe, discover, collectPage, collect });
}

export const loreCollector = createLoreCollector();
export function createFandomSupplementReader({ library = loreLibrary, dumpCache = dumpMaterialCache, collector = loreCollector } = {}) {
  return async (slug, options = {}) => {
    options.signal?.throwIfAborted();
    const title = levelSlugToLibraryTitle(slug);
    const complete = await library.get('fandom-zh', title);
    if (complete && !options.forceRefresh) return { ...complete, retrievalStatus: 'archive' };
    const raw = await dumpCache.get('fandom-zh', title);
    if (raw && !options.forceRefresh) {
      // Only a research index goes into the runtime level object. The complete
      // source and pending syntax stay in the separate offline material cache.
      return { source: 'fandom-dump', sourceId: 'fandom-zh', canon: 'fandom', language: 'zh',
        pageTitle: title, url: raw.material.url, revisionId: raw.material.revisionId,
        retrievalStatus: 'raw-dump-archive', rawChars: raw.material.rawWikitext.length,
        compiledChars: raw.material.chars, unresolvedCount: raw.completeness.unresolvedCount,
        validatedForGame: false, imagesVerified: false,
        dumpLastModified: raw.material.provenance?.dump?.lastModified };
    }
    // An optional independent source must never stall a player's turn. Network
    // acquisition is explicit background work, not an implicit fallback.
    if (!options.allowNetwork) return complete ? { ...complete, retrievalStatus: 'archive' } : null;
    return collector.collectPage('fandom-zh', title, options);
  };
}
export const fetchArchivedFandomSupplement = createFandomSupplementReader();
