import * as cheerio from 'cheerio';
import { parseChineseMediaWikiLevel } from './fandom.js';
import { LORE_LIBRARY_SOURCES, loreLibrary, normalizePageTitle, sourcePageUrl } from './lore-library.js';

/** Read only an explicitly provided saved page. Never scan a user's browser/profile. */
export async function importSavedLoreHtml(html, { sourceId, library = loreLibrary } = {}) {
  const profile = LORE_LIBRARY_SOURCES[sourceId];
  if (!profile) throw new Error('lore_library_unknown_source');
  if (typeof html !== 'string' || html.length > 4000000) throw new Error('lore_import_html_too_large');
  const $ = cheerio.load(html);
  const canonical = $('link[rel="canonical"]').attr('href') || $('meta[property="og:url"]').attr('content');
  if (!canonical) throw new Error('lore_import_canonical_url_required');
  const url = new URL(canonical);
  if (url.origin !== profile.origin || !url.pathname.startsWith(profile.pagePrefix)) throw new Error('lore_import_source_mismatch');
  const pageTitle = normalizePageTitle(decodeURIComponent(url.pathname.slice(profile.pagePrefix.length)));
  const material = parseChineseMediaWikiLevel(html, { sourceId, canon: profile.canon, source: sourceId,
    title: pageTitle, url: sourcePageUrl(sourceId, pageTitle), sourceLabel: sourceId === 'fandom-zh' ? 'Backrooms Fandom 中文 Wiki' : '后室中文数据库' });
  material.retrieval = { method: 'user-saved-html', originalCanonicalUrl: canonical,
    note: 'Complete saved-page import; not a fresh API verification and not a search snippet.' };
  return library.save(material);
}
