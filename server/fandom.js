import * as cheerio from 'cheerio';
import { extractLoreSource } from './lore-source.js';

const BASE_URL = 'https://backrooms.fandom.com';
const LANGUAGE_PATH = '/zh';
const DEFAULT_TIMEOUT_MS = 8000;
export const FANDOM_SOURCE_ID = 'fandom-zh';
export const MEDIAWIKI_RESPONSE_LIMIT_BYTES = 4 * 1024 * 1024;
const clean = (value = '') => String(value ?? '').replace(/\s+/gu, ' ').trim();
const failure = (code, message = code) => Object.assign(new Error(message), { code });

function withAbort(operation, signal, cancel = () => {}) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', aborted);
      if (error) reject(error); else resolve(value);
    };
    const aborted = () => { cancel(signal.reason); finish(undefined, signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve().then(operation).then((value) => finish(value), (error) => finish(undefined, error));
  });
}

export async function readBoundedJSON(response, signal) {
  const limit = MEDIAWIKI_RESPONSE_LIMIT_BYTES;
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    const cancellation = response.body?.cancel?.();
    void cancellation?.catch?.(() => {});
    throw failure('mediawiki_response_too_large');
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const pieces = [];
    let bytes = 0;
    const cancel = (reason) => { void reader.cancel(reason).catch(() => {}); };
    try {
      for (;;) {
        const { done, value } = await withAbort(() => reader.read(), signal, cancel);
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) throw failure('mediawiki_response_too_large');
        pieces.push(decoder.decode(value, { stream: true }));
      }
      signal.throwIfAborted();
      pieces.push(decoder.decode());
      return JSON.parse(pieces.join(''));
    } catch (error) {
      cancel(error);
      throw error;
    } finally {
      try { reader.releaseLock(); } catch { /* aborted pending read is cancelled above */ }
    }
  }
  // Legacy test doubles may expose only text()/json(). Real Fetch responses
  // use the streaming branch, which checks the byte budget before parsing.
  if (typeof response.text === 'function') {
    const body = await withAbort(() => response.text(), signal);
    if (Buffer.byteLength(body, 'utf8') > limit) throw failure('mediawiki_response_too_large');
    return JSON.parse(body);
  }
  const payload = await withAbort(() => response.json(), signal);
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > limit) throw failure('mediawiki_response_too_large');
  return payload;
}

function toPageTitle(slug = '') {
  const value = String(slug).trim();
  if (!/^level-/iu.test(value)) return value.replace(/_/gu, ' ');
  return `Level ${value.replace(/^level-/iu, '').replace(/^c-/iu, 'C-')}`;
}

function sectionKind(title = '') {
  if (/实体|entities?/iu.test(title)) return 'entities';
  if (/物品|道具|objects?/iu.test(title)) return 'objects';
  if (/描述|概述|外观|description|appearance/iu.test(title)) return 'description';
  if (/生存|危害|环境|survival|environment/iu.test(title)) return 'survival';
  if (/入口|进入|entrances?/iu.test(title)) return 'entrances';
  if (/出口|离开|exits?/iu.test(title)) return 'exits';
  if (/规则|禁令|rules?/iu.test(title)) return 'rules';
  return 'other';
}

function pageURL(title) {
  return `${BASE_URL}${LANGUAGE_PATH}/wiki/${encodeURIComponent(title.replace(/ /gu, '_')).replace(/%2F/giu, '/')}`;
}

// UI-only excerpt; the archive, not this short display text, supplies lore.
function summaryExcerpt(entries, limit = 900) {
  const selected = [];
  let chars = 0;
  for (const entry of entries) {
    if (entry.section.some((s) => /入口|出口|记录|日志|历史|作者|版权|脚注/u.test(s))) continue;
    if (entry.text.length < 20 || chars + entry.text.length > limit) continue;
    selected.push(entry.text);
    chars += entry.text.length;
    if (selected.length >= 5) break;
  }
  return selected.join('\n');
}

export function parseFandomLevelSupplement(html = '', options = {}) {
  const sourceId = options.sourceId || FANDOM_SOURCE_ID;
  const canon = options.canon || 'fandom';
  const $ = cheerio.load(String(html ?? ''));
  const root = $('.mw-parser-output').first();
  if (!root.length) throw failure('fandom_content_missing');
  const license = clean(root.find('.licensebox,.license').text());
  const footnotes = root.find('ol.references > li,.references > li,.footnotes-footer li').toArray().map((node) => ({
    id: $(node).attr('id') || '', text: clean($(node).text()),
    referencedBy: $(node).find('a[href*="cite_ref"],a[href*="footnoteref"]').map((_, link) => $(link).attr('href')).get(),
  })).filter((note) => note.text);
  const inlineNotes = root.find('sup.reference a[href^="#cite_note"],a.footnoteref[href]').toArray().map((node) => ({
    marker: /^\d+$/u.test(clean($(node).text())) ? `[${clean($(node).text())}]` : clean($(node).text()),
    id: ($(node).attr('href') || '').replace(/^#/u, ''),
  })).filter((note) => note.marker && note.id);
  root.find('a.footnoteref[href]').each((_, node) => {
    const raw = clean($(node).text());
    $(node).replaceWith($('<span></span>').text(/^\d+$/u.test(raw) ? `[${raw}]` : raw));
  });
  root.find('style,script,iframe,nav,.mw-editsection,.toc,.comments,.wikia-ad,.licensebox,.creditRate,.references,.reflist,.mw-references-wrap,.footnotes-footer').remove();
  // English titles/headings in Chinese articles are fine; English prose is
  // never an automatic fallback for the user's explicitly Chinese source.
  const readable = clean(root.text());
  const han = (readable.match(/\p{Script=Han}/gu) ?? []).length;
  const letters = (readable.match(/\p{Letter}/gu) ?? []).length;
  if (han < 20 || han / Math.max(1, letters) < 0.15) throw failure('fandom_chinese_content_required');
  const title = clean(options.title || $('h1').first().text() || $('title').first().text());
  const url = options.url || (title ? pageURL(title) : `${BASE_URL}${LANGUAGE_PATH}/wiki/Backrooms_Wiki`);
  const tables = [];
  // Preserve every cell and its column relation. A conditional left column
  // cannot become an independent consequence from the right column.
  for (const node of root.find('table').toArray()) {
    const table = $(node);
    const headers = table.find('tr').first().children('th').map((_, cell) => clean($(cell).text())).get();
    const rows = table.find('tr').toArray().map((row) => $(row).children('td,th').toArray().map((cell) => clean($(cell).text()))).filter((row) => row.length);
    const caption = clean(table.children('caption').text());
    tables.push({ caption, headers, rows, sourceURL: url });
    const retained = $('<div></div>');
    if (caption) retained.append($('<p></p>').text(caption));
    for (const row of rows) {
      if (headers.length && row.every((cell, index) => cell === headers[index])) continue;
      const bound = row.map((cell, index) => headers[index] ? `${headers[index]}：${cell}` : cell).join('；');
      retained.append($('<p></p>').text(`${caption ? `${caption}：` : ''}${bound}`));
    }
    table.replaceWith(retained);
  }
  const imageSections = new Map();
  const headings = [];
  root.find('h1,h2,h3,h4,h5,h6,img').each((_, node) => {
    if (node.tagName === 'img') imageSections.set(node, headings.map((heading) => heading.title));
    else {
      const depth = Number(node.tagName.slice(1));
      while (headings.length && headings.at(-1).depth >= depth) headings.pop();
      headings.push({ depth, title: clean($(node).text()) });
    }
  });
  const archive = extractLoreSource(`<div id="page-content">${root.html()}</div>`, { url, maxChars: options.maxChars ?? 100000 });
  Object.assign(archive, { sourceId, canon, language: 'zh', pageTitle: title, license, tables,
    footnotes: footnotes.map((note) => ({ ...note, sourceURL: url })) });
  archive.entries = archive.entries.map((entry, index) => ({ ...entry, id: `${sourceId}:${title}:paragraph:${index}`, sourceURL: url,
    footnoteIds: [...new Set(inlineNotes.filter((note) => entry.text.includes(note.marker)).map((note) => note.id))],
  }));
  if (!archive.entries.length && !archive.truncated) throw failure('fandom_level_empty');

  const grouped = new Map();
  for (const entry of archive.entries) {
    const key = entry.section.join(' / ');
    if (!grouped.has(key)) grouped.set(key, { title: key || '正文', section: entry.section, kind: sectionKind(key), sourceURL: url, paragraphs: [] });
    grouped.get(key).paragraphs.push(entry.text);
  }
  const sections = [...grouped.values()].map((section) => ({ ...section, text: section.paragraphs.join('\n') }));
  const images = [];
  for (const node of root.find('img').toArray()) {
    const img = $(node);
    const raw = img.attr('data-src') || img.attr('data-original') || img.attr('src') || '';
    if (!raw || /^data:/iu.test(raw) || /avatar|logo|icon|badge/iu.test(raw)) continue;
    let imageURL;
    try { imageURL = new URL(raw, url).href; } catch { continue; }
    if (!/^https?:/u.test(imageURL) || images.some((image) => image.url === imageURL)) continue;
    const caption = clean(img.closest('figure,.thumb,.gallerybox,.scp-image-block').find('figcaption,.thumbcaption,.gallerytext,.scp-image-caption').first().text() || img.attr('alt'));
    let assetOriginal = '';
    try {
      const target = new URL(img.closest('a[href]').attr('href'), url);
      if (/^https?:/u.test(target.href) && !/\/wiki\/|\/File:/iu.test(target.pathname)
        && /\.(?:png|jpe?g|webp|gif|avif)(?:\/|$)/iu.test(target.pathname)) assetOriginal = target.href;
    } catch { /* no direct original-image evidence */ }
    images.push({ url: imageURL, caption, section: imageSections.get(node) || [], sourceURL: url, sourceId,
      ...(assetOriginal ? { assetOriginal } : {}),
    });
  }
  archive.images = images;
  const sourceLinks = [];
  for (const node of root.find('a[href]').toArray()) {
    const label = clean($(node).text());
    let target;
    try { target = new URL($(node).attr('href'), url).href; } catch { continue; }
    if (!label || !/^https?:/u.test(target) || sourceLinks.some((link) => link.url === target)) continue;
    sourceLinks.push({ text: label, url: target, sourceURL: url });
  }
  return {
    source: options.source || 'fandom', sourceId, sourceLabel: options.sourceLabel || 'Backrooms Fandom 中文 Wiki',
    canon, language: 'zh', sourcePageKey: `${sourceId}:${title}`,
    url, title, pageTitle: title, summary: summaryExcerpt(archive.entries), sections,
    links: sourceLinks.map((link) => `${link.text}|${link.url}`), sourceLinks, images,
    loreSource: archive, footnotes: archive.footnotes, tables,
    completeness: { complete: !archive.truncated, chars: archive.chars, paragraphs: archive.entries.length, sections: sections.length },
  };
}

export async function fetchFandomLevelSupplement(slug, options = {}) {
  const timeoutMs = Math.min(30000, Math.max(100, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS));
  const externalSignal = options.signal;
  externalSignal?.throwIfAborted?.();
  const title = clean(options.pageTitle || toPageTitle(slug));
  if (!title || title.length > 180) throw failure('fandom_page_title_invalid');
  const apiURL = `${BASE_URL}${LANGUAGE_PATH}/api.php?${new URLSearchParams({ action: 'parse', page: title,
    prop: 'text|sections|images|displaytitle|revid', redirects: '1', format: 'json', origin: '*' })}`;
  return fetchChineseMediaWikiPage({ ...options, apiUrl: apiURL, pageUrl: pageURL(title), pageTitle: title, timeoutMs,
    sourceId: FANDOM_SOURCE_ID, canon: 'fandom' });
}

export async function fetchChineseMediaWikiPage(options = {}) {
  const { apiUrl, pageUrl: url, pageTitle: title, signal: externalSignal } = options;
  if (!apiUrl || !url || !title) throw failure('mediawiki_page_identity_required');
  if (!options.sourceId || !options.canon) throw failure('mediawiki_source_identity_required');
  externalSignal?.throwIfAborted?.();
  const timeoutMs = Math.min(30000, Math.max(100, Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS));
  const signal = externalSignal ? AbortSignal.any([externalSignal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const response = await (options.fetchImpl || globalThis.fetch)(apiUrl, { signal, headers: { accept: 'application/json',
    'user-agent': 'BackroomsStoryBot/1.0 (local game resource adapter)' } });
  if (!response.ok) throw failure(response.status === 403 || response.status === 429 ? 'fandom_source_blocked' : `fandom_api_http_${response.status}`);
  if (response.url) {
    const actual = new URL(response.url);
    const requested = new URL(apiUrl);
    if (actual.origin !== requested.origin) throw failure('mediawiki_source_redirect');
    if (actual.pathname !== requested.pathname) throw failure('fandom_source_language_redirect');
  }
  let payload;
  try { payload = await readBoundedJSON(response, signal); }
  catch (error) {
    if (error instanceof SyntaxError) throw failure('fandom_api_invalid_json');
    throw error;
  }
  if (payload?.error) throw failure(`fandom_api_${payload.error.code || 'error'}`, payload.error.info || 'Fandom API rejected the page');
  const content = payload?.parse?.text;
  const html = typeof content === 'string' ? content : content?.['*'];
  if (!html) throw failure('fandom_api_content_missing');
  externalSignal?.throwIfAborted?.();
  const actualTitle = clean(payload.parse.title || title);
  const comparable = (value) => clean(value).replace(/_/gu, ' ').toLowerCase();
  if (comparable(actualTitle) !== comparable(title)) throw failure('mediawiki_page_identity_redirect');
  const result = parseFandomLevelSupplement(html, { ...options, url, title: actualTitle });
  for (const [key, sourceKey] of [['revisionId', 'revid'], ['pageId', 'pageid']]) {
    const value = Number(payload.parse[sourceKey]);
    if (Number.isSafeInteger(value) && value > 0) {
      result[key] = value;
      result.loreSource[key] = value;
    }
  }
  return result;
}

export const fetchFandomLevelArchive = fetchFandomLevelSupplement;
export const parseChineseMediaWikiLevel = parseFandomLevelSupplement;
export const FANDOM_BASE_URL = BASE_URL;
