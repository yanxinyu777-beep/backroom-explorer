import * as cheerio from 'cheerio';

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_XML_BYTES = 768 * 1024 * 1024;

export function validateDumpSiteInfo(site, sourceId = 'fandom-zh') {
  if (sourceId !== 'fandom-zh' || site.database !== 'zhbackrooms') throw new Error('dump_database_identity_mismatch');
  const base = new URL(site.base);
  // The official export stores an HTTP base even when downloaded over HTTPS.
  // This is provenance, not a fetch target: retain the exact recorded value.
  if (!['http:', 'https:'].includes(base.protocol) || base.hostname !== 'backrooms.fandom.com'
    || base.port || base.username || base.password || !base.pathname.startsWith('/zh/wiki/')) throw new Error('dump_chinese_origin_mismatch');
  return site;
}

function parseSiteInfo(fragment) {
  const $ = cheerio.load(fragment, { xml: true });
  const site = $('siteinfo').first();
  return { name: site.children('sitename').text(), database: site.children('dbname').text(),
    base: site.children('base').text(), generator: site.children('generator').text(),
    namespaces: site.find('namespace').toArray().map((node) => ({ id: Number($(node).attr('key')), name: $(node).text() })) };
}

export function parseDumpPage(fragment) {
  const $ = cheerio.load(fragment, { xml: true });
  const page = $('page').first();
  const revisions = page.children('revision');
  if (!page.length || revisions.length !== 1) throw new Error('dump_requires_single_current_revision');
  const revision = revisions.first();
  const textNode = revision.children('text');
  if (textNode.attr('deleted') != null) return null;
  const output = { title: page.children('title').text(), namespace: Number(page.children('ns').text()),
    pageId: Number(page.children('id').text()), revisionId: Number(revision.children('id').text()),
    timestamp: revision.children('timestamp').text(), model: revision.children('model').text(),
    format: revision.children('format').text(), text: textNode.text(),
    contributor: revision.find('contributor > username').text(), sha1: revision.children('sha1').text(),
    redirect: page.children('redirect').attr('title') || '' };
  if (!output.title || !Number.isSafeInteger(output.pageId) || output.pageId <= 0
    || !Number.isSafeInteger(output.revisionId) || output.revisionId <= 0 || !Number.isInteger(output.namespace)
    || !Number.isFinite(Date.parse(output.timestamp))) throw new Error('dump_invalid_page_metadata');
  return output;
}

/** Bounded exported-XML framing. Wikitext is XML-escaped, so literal page end
 * tags cannot occur inside it. No DTD/external entity expansion is supported. */
export async function* streamMediaWikiDump(chunks, { sourceId = 'fandom-zh', maxBytes = MAX_XML_BYTES, maxPageBytes = MAX_PAGE_BYTES } = {}) {
  let buffer = ''; let bytes = 0; let siteSeen = false; let pageOpen = false; let ended = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of chunks) {
    bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (bytes > maxBytes) throw new Error('dump_xml_size_limit');
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (/<!DOCTYPE|<!ENTITY/iu.test(buffer)) throw new Error('dump_external_entities_forbidden');
    if (!siteSeen) {
      const end = buffer.indexOf('</siteinfo>');
      if (end < 0) { if (buffer.length > 65536) throw new Error('dump_siteinfo_missing'); continue; }
      const siteInfo = validateDumpSiteInfo(parseSiteInfo(buffer.slice(0, end + 11)), sourceId);
      siteSeen = true; buffer = buffer.slice(end + 11);
      yield { type: 'siteinfo', siteInfo };
    }
    for (;;) {
      if (!pageOpen) {
        const match = buffer.match(/<page(?:\s[^>]*)?>/u);
        if (!match) {
          if (buffer.includes('</mediawiki>')) ended = true;
          if (buffer.length > 65536) throw new Error('dump_invalid_outside_page');
          break;
        }
        if (ended) throw new Error('dump_pages_after_end');
        buffer = buffer.slice(match.index); pageOpen = true;
      }
      const end = buffer.indexOf('</page>');
      if (end < 0) {
        if (Buffer.byteLength(buffer) > maxPageBytes) throw new Error('dump_page_size_limit');
        break;
      }
      const fragment = buffer.slice(0, end + 7);
      if (Buffer.byteLength(fragment) > maxPageBytes) throw new Error('dump_page_size_limit');
      const page = parseDumpPage(fragment);
      buffer = buffer.slice(end + 7); pageOpen = false;
      if (page) yield { type: 'page', page };
    }
  }
  buffer += decoder.decode();
  if (!siteSeen || pageOpen || (!ended && !buffer.includes('</mediawiki>'))) throw new Error('dump_xml_truncated');
}
