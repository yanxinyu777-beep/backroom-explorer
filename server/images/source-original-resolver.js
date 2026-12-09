import crypto from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { mkdir, readFile, writeFile, rename, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { levelIdentifierKey, LEVEL_SLUG_PATTERN } from '../level-identity.js';
import { isOfficialCommonsOriginalUrl, isPublicCommonsOriginalTrackingQuery } from './source-host-policy.js';

export const SOURCE_IMAGE_REFERENCE_VERSION = 'retained-source-image-reference-v1';
export const SOURCE_ORIGINAL_RESOLUTION_VERSION = 'commons-original-resolution-v1';
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const fail = (code) => Object.assign(new Error(code), { code, retryable: false });
const pageHosts = new Set(['commons.wikimedia.org', 'commons.m.wikimedia.org']);
const sourcePageHosts = new Set(['backrooms-wiki-cn.wikidot.com', 'brcn.backroomswiki.cn']);
const identityKeys = ['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion', 'archiveHash'];
const rasterTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const sha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const normalizeTitle = (value) => String(value || '').normalize('NFC').replace(/_/gu, ' ');
const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked.addSubnet(ip, bits, 'ipv6');

function publicUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.port && url.port !== '443') return null;
    return url;
  } catch { return null; }
}
export function commonsFilePage(value) {
  const url = publicUrl(value);
  if (!url || !pageHosts.has(url.hostname) || !url.pathname.startsWith('/wiki/File:')) return null;
  let title;
  try { title = decodeURIComponent(url.pathname.slice('/wiki/'.length)).normalize('NFC').replace(/_/gu, ' '); } catch { return null; }
  if (!title.startsWith('File:') || !title.slice('File:'.length).trim() || title.length > 260
    || /[|\n\r\u0000-\u001f]/u.test(title)) return null;
  return { sourcePage: url.href, fileTitle: title,
    canonicalFilePage: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replace(/ /gu, '_')).replace(/^File%3A/u, 'File:')}` };
}

function identity(level, slug) {
  const page = publicUrl(level.loreSource?.url || level.url);
  if (!page || !sourcePageHosts.has(page.hostname)
    || levelIdentifierKey(page.pathname.slice(1)) !== levelIdentifierKey(slug)
    || [level.sourceIdentity, level.loreSource?.sourceIdentity].some((entry) => entry
      && (entry.canon !== 'wikidot' || entry.sourceId !== 'wikidot-cn'))) return null;
  return { sourceId: 'wikidot-cn', canon: 'wikidot', levelSlug: slug, sourcePage: page.href,
    archiveVersion: level.loreSource?.version || '', archiveHash: digest(JSON.stringify(level.loreSource || {})) };
}
export function collectSourceOriginalReferences({ archive, levelSlug } = {}) {
  if (!Array.isArray(archive?.entries)) throw fail('SOURCE_ORIGINAL_ARCHIVE_INVALID');
  const references = []; const seen = new Set();
  for (const item of archive.entries) {
    const level = item.level || {}; const slug = item.slug || level.slug;
    if (levelSlug && levelIdentifierKey(levelSlug) !== levelIdentifierKey(slug)) continue;
    const sourceIdentity = identity(level, slug); if (!sourceIdentity) continue;
    for (const [index, link] of (level.loreSource?.links || []).entries()) {
      const page = commonsFilePage(link?.url); if (!page) continue;
      const key = `${slug}|${page.canonicalFilePage}`; if (seen.has(key)) continue; seen.add(key);
      const payload = { version: SOURCE_IMAGE_REFERENCE_VERSION, sourceIdentity, ...page,
        origin: 'retained-lore-link', linkIndex: index, linkDigest: digest(JSON.stringify(link)), caption: clean(link.text) };
      references.push({ ...payload, referenceId: digest(JSON.stringify(payload)) });
    }
  }
  return references;
}
function validSourceIdentity(sourceIdentity) {
  const page = publicUrl(sourceIdentity?.sourcePage);
  return sourceIdentity && Object.keys(sourceIdentity).length === identityKeys.length
    && identityKeys.every((key) => Object.hasOwn(sourceIdentity, key))
    && sourceIdentity.canon === 'wikidot' && sourceIdentity.sourceId === 'wikidot-cn'
    && typeof sourceIdentity.levelSlug === 'string' && LEVEL_SLUG_PATTERN.test(sourceIdentity.levelSlug)
    && page && sourcePageHosts.has(page.hostname) && page.href === sourceIdentity.sourcePage
    && levelIdentifierKey(page.pathname.slice(1)) === levelIdentifierKey(sourceIdentity.levelSlug)
    && typeof sourceIdentity.archiveVersion === 'string' && sha256(sourceIdentity.archiveHash);
}
function assertReference(reference) {
  const { referenceId, ...payload } = reference || {};
  const page = commonsFilePage(reference?.sourcePage);
  if (reference?.version !== SOURCE_IMAGE_REFERENCE_VERSION || digest(JSON.stringify(payload)) !== referenceId
    || !page || page.fileTitle !== reference.fileTitle || page.canonicalFilePage !== reference.canonicalFilePage
    || !validSourceIdentity(reference.sourceIdentity) || reference.origin !== 'retained-lore-link'
    || !Number.isSafeInteger(reference.linkIndex) || reference.linkIndex < 0 || !sha256(reference.linkDigest)) {
    throw fail('SOURCE_ORIGINAL_REFERENCE_INVALID');
  }
}

const htmlText = (value) => cheerio.load(String(value || '')).text().replace(/\s+/gu, ' ').trim();
function metadataPublicLink(value) {
  const attributionUrl = (raw) => {
    try {
      const url = new URL(raw, 'https://commons.wikimedia.org');
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
        || isIP(url.hostname) || /(?:^|\.)(?:localhost|local)$/iu.test(url.hostname)) return null;
      return url.href;
    } catch { return null; }
  };
  if (/^(?:https?:)?\/\//iu.test(String(value || ''))) { const direct = attributionUrl(value); if (direct) return direct; }
  const $ = cheerio.load(String(value || '')); const links = $('a[href]').toArray().map((node) => attributionUrl($(node).attr('href'))).filter(Boolean);
  return links[0] || '';
}
function actualOriginalUrl(value) {
  let url; try { url = new URL(value); } catch { return null; }
  return isOfficialCommonsOriginalUrl(url)
    && (!url.search || isPublicCommonsOriginalTrackingQuery(url)) ? url.href : null;
}
function originalFilename(value) {
  try { return normalizeTitle(decodeURIComponent(new URL(value).pathname.split('/').at(-1))); }
  catch { return ''; }
}
function validDimensions({ width, height, size }) {
  return [width, height, size].every((value) => Number.isSafeInteger(value) && value > 0)
    && width * height <= 40_000_000;
}
export function parseCommonsOriginalResponse(reference, response) {
  assertReference(reference);
  const pages = Object.values(response?.query?.pages || {});
  const page = pages.find((entry) => normalizeTitle(entry.title) === normalizeTitle(reference.fileTitle));
  const info = page?.imageinfo?.[0]; const sourceUrl = actualOriginalUrl(info?.url);
  if (!sourceUrl || page.ns !== 6 || !Number.isSafeInteger(page.pageid) || page.pageid < 1
    || originalFilename(sourceUrl) !== reference.fileTitle.slice('File:'.length)
    || page?.missing !== undefined || !rasterTypes.has(info?.mime) || !validDimensions(info || {})) throw fail('SOURCE_ORIGINAL_METADATA_UNUSABLE');
  const metadata = info.extmetadata || {};
  const payload = { version: SOURCE_ORIGINAL_RESOLUTION_VERSION, referenceId: reference.referenceId,
    sourceIdentity: reference.sourceIdentity, referencePage: reference.sourcePage,
    canonicalFilePage: reference.canonicalFilePage, fileTitle: reference.fileTitle,
    sourceUrl, width: info.width, height: info.height, bytes: info.size, contentType: info.mime || '',
    apiTitle: page.title, apiPageId: page.pageid,
    apiResponseHash: digest(JSON.stringify(response)), originalFileReturnedBySite: true,
    creator: htmlText(metadata.Artist?.value), creatorLink: metadataPublicLink(metadata.Artist?.value),
    credit: htmlText(metadata.Credit?.value), license: htmlText(metadata.LicenseShortName?.value),
    licenseUrl: metadataPublicLink(metadata.LicenseUrl?.value),
    attributionRequired: metadata.AttributionRequired?.value === 'true',
    copyrighted: metadata.Copyrighted?.value === 'True',
    usageTerms: htmlText(metadata.UsageTerms?.value),
    qualityApproved: false, permissionApprovalGranted: false, sceneApprovalGranted: false };
  return { ...payload, resolutionId: digest(JSON.stringify(payload)) };
}
export function assertOriginalResolution(resolution, reference) {
  assertReference(reference);
  const { resolutionId, ...payload } = resolution || {};
  if (resolution?.version !== SOURCE_ORIGINAL_RESOLUTION_VERSION || digest(JSON.stringify(payload)) !== resolutionId
    || resolution.referenceId !== reference.referenceId || !validSourceIdentity(resolution.sourceIdentity)
    || !identityKeys.every((key) => resolution.sourceIdentity[key] === reference.sourceIdentity[key])
    || resolution.referencePage !== reference.sourcePage || resolution.canonicalFilePage !== reference.canonicalFilePage
    || resolution.fileTitle !== reference.fileTitle || normalizeTitle(resolution.apiTitle) !== reference.fileTitle
    || !Number.isSafeInteger(resolution.apiPageId) || resolution.apiPageId < 1 || !sha256(resolution.apiResponseHash)
    || !actualOriginalUrl(resolution.sourceUrl) || originalFilename(resolution.sourceUrl) !== reference.fileTitle.slice('File:'.length)
    || !validDimensions({ width: resolution.width, height: resolution.height, size: resolution.bytes })
    || !rasterTypes.has(resolution.contentType) || resolution.originalFileReturnedBySite !== true || resolution.qualityApproved !== false
    || resolution.permissionApprovalGranted !== false || resolution.sceneApprovalGranted !== false) throw fail('SOURCE_ORIGINAL_RESOLUTION_INVALID');
  return true;
}

/** The persisted receipt is source-bound, not merely URL-bound. A metadata
 * cache cannot donate another level's image attribution or imply approval. */
export function createSourceOriginalResolver({ cacheDirectory, fetchImpl = globalThis.fetch,
  lookupImpl = lookup, timeoutMs = 12_000, maxMetadataBytes = 1024 * 1024, maxReferences = 3 } = {}) {
  if (!path.isAbsolute(cacheDirectory || '') || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1
    || timeoutMs > 20_000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 || maxMetadataBytes > 5 * 1024 * 1024
    || !Number.isSafeInteger(maxReferences) || maxReferences < 0 || maxReferences > 15
    || typeof fetchImpl !== 'function' || typeof lookupImpl !== 'function') throw fail('SOURCE_ORIGINAL_RESOLVER_CONFIGURATION');
  const file = (id) => path.join(cacheDirectory, `${id}.json`);
  return {
    async resolve({ references, live = false, signal } = {}) {
      if (!Array.isArray(references)) throw fail('SOURCE_ORIGINAL_REFERENCES_REQUIRED'); references.forEach(assertReference);
      const resolutions = []; const results = []; let networkCalls = 0;
      for (const reference of references.slice(0, maxReferences)) {
        const row = { referenceId: reference.referenceId, sourceIdentity: reference.sourceIdentity, referencePage: reference.sourcePage, approvalGranted: false };
        try {
          signal?.throwIfAborted();
          let cached = null;
          const info = await stat(file(reference.referenceId)).catch((error) => {
            if (error.code === 'ENOENT') return null; throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT'); });
          if (info) {
            if (!info.isFile() || info.size > maxMetadataBytes + 64 * 1024) throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT');
            try { cached = JSON.parse(await readFile(file(reference.referenceId), 'utf8')); }
            catch { throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT'); }
            if (cached.version !== SOURCE_ORIGINAL_RESOLUTION_VERSION) throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT');
          }
          if (cached) {
            assertOriginalResolution(cached.resolution, reference);
            if (digest(JSON.stringify(cached.response)) !== cached.resolution.apiResponseHash) throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT');
            const reparsed = parseCommonsOriginalResponse(reference, cached.response);
            if (reparsed.resolutionId !== cached.resolution.resolutionId) throw fail('SOURCE_ORIGINAL_CACHE_CORRUPT');
            resolutions.push(cached.resolution); results.push({ ...row, status: 'resolved', storage: 'source-bound-metadata-cache', resolution: cached.resolution }); continue;
          }
          if (!live) { results.push({ ...row, status: 'missing', reason: 'original-metadata-not-cached' }); continue; }
          const controller = new AbortController(); const timer = setTimeout(() => controller.abort(fail('SOURCE_ORIGINAL_TIMEOUT')), timeoutMs);
          try {
            const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
            const abort = async (operation) => {
              requestSignal.throwIfAborted(); let listener;
              try { return await Promise.race([operation, new Promise((_, reject) => {
                listener = () => reject(requestSignal.reason); requestSignal.addEventListener('abort', listener, { once: true });
              })]); } finally { requestSignal.removeEventListener('abort', listener); }
            };
            const addresses = await abort(lookupImpl('commons.wikimedia.org', { all: true, verbatim: true }));
            if (!addresses.length || addresses.some(({ address }) => !isIP(address)
              || blocked.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6'))) throw fail('SOURCE_ORIGINAL_PRIVATE_HOST');
            requestSignal.throwIfAborted();
            const url = new URL('https://commons.wikimedia.org/w/api.php');
            url.search = new URLSearchParams({ action: 'query', format: 'json', prop: 'imageinfo', titles: reference.fileTitle,
              iiprop: 'url|size|mime|extmetadata' }).toString();
            networkCalls++;
            const response = await abort(fetchImpl(url, { method: 'GET', redirect: 'manual', signal: requestSignal,
              headers: { accept: 'application/json', 'user-agent': 'BackroomSourceArchive/1.0 (read-only original metadata)' } }));
            if (!response.ok || response.status >= 300) { await response.body?.cancel().catch(() => {}); throw fail(`SOURCE_ORIGINAL_HTTP_${response.status}`); }
            if (!/application\/json/iu.test(response.headers.get('content-type') || '')) { await response.body?.cancel().catch(() => {}); throw fail('SOURCE_ORIGINAL_NOT_JSON'); }
            if (Number(response.headers.get('content-length')) > maxMetadataBytes) { await response.body?.cancel().catch(() => {}); throw fail('SOURCE_ORIGINAL_METADATA_TOO_LARGE'); }
            const chunks = []; let bytes = 0;
            const reader = response.body?.getReader();
            try {
              while (reader) {
                const { done, value } = await abort(reader.read());
                if (done) break;
                requestSignal.throwIfAborted(); bytes += value.byteLength;
                if (bytes > maxMetadataBytes) { controller.abort(fail('SOURCE_ORIGINAL_METADATA_TOO_LARGE')); throw fail('SOURCE_ORIGINAL_METADATA_TOO_LARGE'); }
                chunks.push(Buffer.from(value));
              }
            } finally {
              if (requestSignal.aborted) reader?.cancel().catch(() => {});
              reader?.releaseLock();
            }
            requestSignal.throwIfAborted();
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            // Keep complete public official metadata even when parsing rejects
            // it. A failure must not discard the evidence needed to repair a
            // protocol mismatch, nor be rewritten as an image approval.
            await mkdir(cacheDirectory, { recursive: true });
            const responseHash = digest(JSON.stringify(parsed));
            try { await writeFile(path.join(cacheDirectory, `response-${responseHash}.json`), JSON.stringify({
              reference, apiUrl: url.href, response: parsed, fetchedAt: new Date().toISOString() }), { flag: 'wx' }); }
            catch (error) { if (error.code !== 'EEXIST') throw error; }
            const resolution = parseCommonsOriginalResponse(reference, parsed);
            const temporary = `${file(reference.referenceId)}.${crypto.randomUUID()}.tmp`;
            try { await writeFile(temporary, JSON.stringify({ version: SOURCE_ORIGINAL_RESOLUTION_VERSION, resolution, response: parsed }), { flag: 'wx' });
              requestSignal.throwIfAborted(); await rename(temporary, file(reference.referenceId)); }
            finally { await unlink(temporary).catch(() => {}); }
            resolutions.push(resolution); results.push({ ...row, status: 'resolved', storage: 'official-original-imageinfo', bytes, resolution });
          } finally { clearTimeout(timer); }
        } catch (error) { results.push({ ...row, status: 'failed', reason: String(error.code || 'SOURCE_ORIGINAL_RESOLUTION_FAILED'),
          ...(error.cause?.code ? { transportCauseCode: String(error.cause.code).replace(/[^A-Z0-9_]/gu, '').slice(0, 60) } : {}), approvalGranted: false }); }
      }
      return { resolutions, report: { version: SOURCE_ORIGINAL_RESOLUTION_VERSION, networkCalls,
        referenceCount: references.length, selectedReferences: Math.min(references.length, maxReferences), results,
        modelCalls: 0, playerSaveChanged: false, approvalGranted: false } };
    },
  };
}
