import crypto from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { fetchRemoteImage } from '../images.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { levelIdentifierKey } from '../level-identity.js';
import { createRemoteImageDiskCache } from './remote-image-cache.js';
import { TRUSTED_IMAGE_HOSTS, SOURCE_HTTPS_ALIAS_HOSTS, isPublicCommonsOriginalTrackingQuery } from './source-host-policy.js';
import { collectSourceOriginalReferences, assertOriginalResolution, commonsFilePage } from './source-original-resolver.js';
import { inspectRetainedFileTableCredit } from './source-credit-table.js';

const VERSION = 'archive-source-asset-acquirer-v1';
const CANDIDATE_VERSION = 'archive-listed-image-candidate-v1';
const MAX_BYTES = 10 * 1024 * 1024;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const present = (value) => typeof value === 'string' && value.trim().length > 0;
const mime = Object.freeze({ jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' });
const defaults = Object.freeze({ maxAssets: 3, maxNetworkCalls: 3, concurrency: 2, maxBytes: MAX_BYTES,
  assetTimeoutMs: 20_000, batchTimeoutMs: 60_000, maxRedirects: 2 });
const failure = (code) => Object.assign(new Error(code), { code, retryable: false });
function boundedSetting(value, fallback, { zeroAllowed = false } = {}) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < (zeroAllowed ? 0 : 1)) throw failure('SOURCE_ASSET_CONFIGURATION_INVALID');
  return Math.min(value, fallback);
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}

function inspectPublicArchiveImageUrl(value) {
  let url;
  try { url = new URL(value); } catch { return { reason: 'invalid-source-url' }; }
  const host = url.hostname;
  if (url.username || url.password || url.search && !isPublicCommonsOriginalTrackingQuery(url)) return { reason: 'credential-or-query-url-excluded', host };
  if (isIP(host) || /(?:^|\.)(?:localhost|local)$/iu.test(host)) return { reason: 'private-or-literal-host-excluded' };
  if (/\{|\}|\$|%7b|%7d/iu.test(url.pathname)) return { reason: 'unexpanded-template-url', host };
  if (/\/local--resized-images\//iu.test(url.pathname)) return { reason: 'thumbnail-not-original', host };
  if (!TRUSTED_IMAGE_HOSTS.has(host.toLowerCase())) return { reason: 'source-host-not-in-existing-image-transport', host };
  if (url.protocol === 'http:' && SOURCE_HTTPS_ALIAS_HOSTS.has(host.toLowerCase())) url.protocol = 'https:';
  if (url.protocol !== 'https:' || (url.port && url.port !== '443')) return { reason: 'insecure-protocol-or-nonstandard-port', host };
  url.hash = '';
  return { sourceUrl: url.toString(), host };
}

/** Public original links only. Do not guess a corrected URL, strip a signed
 * query to pretend it is public, or turn arbitrary thumbnail paths into originals. */
export function publicArchiveImageUrl(value) {
  return inspectPublicArchiveImageUrl(value).sourceUrl ?? null;
}

function safeCaption(value) {
  return String(value ?? '').replace(/https?:\/\/[^\s]+/giu, (link) => {
    try { const url = new URL(link); return url.username || url.password || url.search ? '[私密链接已省略]' : link; }
    catch { return '[无效链接已省略]'; }
  });
}

function publicEvidenceUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || isIP(url.hostname)
      || (url.port && url.port !== '443') || /(?:^|\.)(?:localhost|local)$/iu.test(url.hostname)) return null;
    url.hash = ''; return url.toString();
  } catch { return null; }
}

function sourceIdentity(entry) {
  const level = entry.level ?? {};
  const sourcePage = publicEvidenceUrl(level.url);
  const explicit = level.sourceIdentity ?? level.loreSource?.sourceIdentity;
  const fallback = sourcePage?.startsWith('https://backrooms-wiki-cn.wikidot.com/')
    ? { sourceId: 'wikidot-cn', canon: 'wikidot' } : null;
  const identity = { sourceId: explicit?.sourceId ?? fallback?.sourceId,
    canon: explicit?.canon ?? fallback?.canon, levelSlug: entry.slug ?? level.slug, sourcePage,
    archiveVersion: level.loreSource?.version ?? null, archiveHash: hash(JSON.stringify(level.loreSource || {})) };
  return [identity.sourceId, identity.canon, identity.levelSlug, identity.sourcePage].every(present) ? identity : null;
}

const sameSourceIdentity = (left, right) => ['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion', 'archiveHash']
  .every((key) => left?.[key] === right?.[key]);

function identityMatches(document, identity) {
  return document?.sourceId === identity.sourceId && document?.canon === identity.canon
    && levelIdentifierKey(document.level ?? document.levelSlug) === levelIdentifierKey(identity.levelSlug)
    && publicEvidenceUrl(document.sourcePage) === identity.sourcePage;
}

const normalizeLicense = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/gu, '');
function sourceCreditRefs(level) {
  return (level.loreSource?.entries ?? []).flatMap((entry, entryIndex) => {
    if (!present(entry.text) || !/(?:图片|图像|图源|image|photograph).*(?:作者|制作|来源|版权|授权|协议|license|credit|created|taken|by)|(?:CC[ -]?BY|版权).*?(?:图片|图像|image)/iu.test(entry.text)) return [];
    // The complete paragraph already lives in the retained archive. References
    // preserve it without printing signed links or source-page tracking queries.
    return [{ entryIndex, section: Array.isArray(entry.section) ? [...entry.section] : [],
      textDigest: hash(entry.text), authority: 'retained-source-credit-paragraph' }];
  });
}

/** A retained per-page image statement plus an exact enumerated file is proof
 * for that candidate, not a generic site-footer flag and not game approval. */
function imageCreditEvidence(url, level, identity, manifests) {
  const retainedParagraphRefs = sourceCreditRefs(level);
  const table = inspectRetainedFileTableCredit({ imageUrl: url, level, sourceIdentity: identity, normalizeUrl: publicArchiveImageUrl });
  // An explicit but incomplete/restricted file declaration must not fall back
  // to a more convenient all-page statement from a caller's old manifest.
  if (table && table.imageLicenseEvidenceRetained !== true) return { ...table, retainedParagraphRefs };
  for (const manifest of manifests) {
    if (!identityMatches(manifest, identity)) continue;
    const item = manifest.images?.find((image) => publicArchiveImageUrl(image.url) === url);
    const creator = item?.creator ?? manifest.creator;
    const license = item?.license ?? manifest.license;
    const licenseUrl = publicEvidenceUrl(item?.licenseUrl ?? manifest.licenseUrl);
    const statement = item?.sourceStatement ?? manifest.sourceStatement;
    if (item?.imageLicenseVerified !== true || !present(creator) || !present(license) || !licenseUrl
      || !present(statement) || /https?:\/\/[^\s]+\?/iu.test(statement)
      || /(?:不得|禁止|不适用|未授权|不允许|not licensed|not permitted)/iu.test(statement)
      || /(?:本站|全站|网站内容|site-wide|all text|all content)/iu.test(statement)
      || !statement.includes(creator) || !normalizeLicense(statement).includes(normalizeLicense(license))) continue;
    const entries = level.loreSource?.entries ?? [];
    const entryIndex = entries.findIndex((entry) => typeof entry.text === 'string' && entry.text.includes(statement));
    if (entryIndex < 0) continue;
    const allPageImages = /(?:所有|全部|本页|本文)(?:的)?(?:图片|图像)|all (?:of the )?(?:images|photographs) (?:on|in) (?:this|the) (?:page|article)/iu.test(statement);
    let file = new URL(url).pathname.split('/').at(-1);
    try { file = decodeURIComponent(file); } catch { /* Retain the exact encoded filename; never guess a repair. */ }
    if (!allPageImages && !statement.includes(file) && !statement.includes(url)) continue;
    const entry = entries[entryIndex];
    if (table) {
      if (creator !== table.creator || normalizeLicense(license) !== normalizeLicense(table.license)) {
        return { status: 'unverified', imageLicenseEvidenceRetained: false, imageLicenseVerified: false,
          retainedParagraphRefs, reason: 'conflicting-retained-image-declarations', legalOrSceneApproval: false };
      }
      return { ...table, retainedParagraphRefs };
    }
    return { status: 'image-specific-retained-source-statement', imageLicenseEvidenceRetained: true,
      imageLicenseVerified: true, permissionScope: 'this-image', imageUrl: url, sourcePage: identity.sourcePage,
      creator, creatorLink: publicEvidenceUrl(item?.creatorLink ?? manifest.creatorLinkFromSource) ?? '',
      license, licenseUrl, sourceStatement: statement,
      sourceStatementRef: { entryIndex, textDigest: hash(entry.text),
        section: Array.isArray(entry.section) ? [...entry.section] : [] },
      modifications: '未修改原始像素', reuseRequirements: [...(item?.reuseRequirements ?? manifest.reuseRequirements ?? [])],
      retainedParagraphRefs, legalOrSceneApproval: false };
  }
  if (table) return { ...table, retainedParagraphRefs };
  return { status: 'unverified', imageLicenseEvidenceRetained: false, imageLicenseVerified: false,
    retainedParagraphRefs, reason: retainedParagraphRefs.length ? 'retained-credits-not-yet-image-bound' : 'image-specific-credit-not-retained',
    legalOrSceneApproval: false };
}

/** A general archive walk: no hardcoded level, route, random-pool mutation,
 * safe passage or image approval. Gallery and lore links are unioned per source. */
export function collectSourceAssetCandidates({ archive, creditManifests = [], levelSlug, originalResolutions = [] } = {}) {
  if (!Array.isArray(archive?.entries) || !Array.isArray(creditManifests) || !Array.isArray(originalResolutions)) throw failure('SOURCE_ASSET_ARCHIVE_INVALID');
  const references = collectSourceOriginalReferences({ archive, levelSlug });
  for (const resolution of originalResolutions) {
    const reference = references.find((item) => item.referenceId === resolution.referenceId);
    if (!reference) throw failure('SOURCE_ASSET_RESOLUTION_NOT_IN_ARCHIVE');
    assertOriginalResolution(resolution, reference);
  }
  const candidates = []; const excluded = [];
  const selectedEntries = archive.entries.filter((entry) => !levelSlug
    || levelIdentifierKey(entry.slug ?? entry.level?.slug) === levelIdentifierKey(levelSlug));
  for (const entry of selectedEntries) {
    const identity = sourceIdentity(entry);
    if (!identity) { excluded.push({ levelSlug: entry.slug ?? '', reason: 'source-identity-missing' }); continue; }
    const level = entry.level ?? {}; const perLevel = new Map();
    // File links retained by the article can contain originals that do not
    // appear in its IMG list. Only explicit raster/file-service links qualify;
    // a credit/profile/license page is not guessed into an image URL.
    const originalLinks = (level.loreSource?.links || []).map((link, index) => ({ ...link, linkIndex: index }))
      .filter((link) => !commonsFilePage(link.url) && /\.(?:jpg|jpeg|png|webp|avif)(?:$|[?#])|\/local--files\/[^/]+\/[^/]+$/iu.test(link.url || ''))
      .map((link) => ({ url: link.url, caption: link.text, linkIndex: link.linkIndex }));
    for (const [origin, images] of [['gallery', level.gallery], ['lore-images', level.loreSource?.images], ['lore-original-links', originalLinks]]) {
      for (const [index, image] of (Array.isArray(images) ? images : []).entries()) {
        const raw = typeof image === 'string' ? image : image?.rawUrl || image?.url;
        const inspected = inspectPublicArchiveImageUrl(raw); const url = inspected.sourceUrl;
        if (!url) { excluded.push({ sourceIdentity: identity, origin, index, urlReferenceHash: hash(String(raw)),
          reason: inspected.reason, ...(inspected.host ? { host: inspected.host } : {}) }); continue; }
        const appearance = { origin, index: image?.linkIndex ?? index, caption: typeof image === 'string' ? '' : safeCaption(image.caption),
          sourceEntryDigest: hash(JSON.stringify(image)) };
        if (!perLevel.has(url)) perLevel.set(url, []);
        perLevel.get(url).push(appearance);
      }
    }
    for (const resolution of originalResolutions.filter((item) => sameSourceIdentity(item.sourceIdentity, identity))) {
      const sourceUrl = publicArchiveImageUrl(resolution.sourceUrl);
      if (!sourceUrl) throw failure('SOURCE_ASSET_RESOLVED_URL_INVALID');
      const reference = references.find((item) => item.referenceId === resolution.referenceId);
      const appearance = { origin: 'retained-credit-page-original', index: reference.linkIndex,
        caption: safeCaption(reference.caption), sourceEntryDigest: reference.linkDigest,
        referencePage: reference.sourcePage, referenceId: reference.referenceId,
        resolutionId: resolution.resolutionId };
      if (!perLevel.has(sourceUrl)) perLevel.set(sourceUrl, []);
      perLevel.get(sourceUrl).push(appearance);
    }
    for (const [sourceUrl, appearances] of perLevel) {
      const resolution = originalResolutions.find((item) => item.sourceUrl === sourceUrl
        && sameSourceIdentity(item.sourceIdentity, identity));
      const payload = { version: CANDIDATE_VERSION, sourceIdentity: identity, sourceUrl,
        sourceUrlDigest: hash(sourceUrl), listedOnRetainedSource: true, appearances,
        ...(resolution ? { originalSourceAttribution: resolution } : {}),
        credit: imageCreditEvidence(sourceUrl, level, identity, creditManifests) };
      candidates.push(freeze({ ...payload, candidateId: hash(JSON.stringify(payload)) }));
    }
  }
  return freeze({ version: VERSION, archiveLevelCount: archive.entries.length,
    selectedLevelCount: selectedEntries.length, candidates, excluded,
    originalReferenceCount: references.length,
    unresolvedOriginalReferences: references.filter((reference) => !originalResolutions.some((resolution) => resolution.referenceId === reference.referenceId)),
    approvalGranted: false });
}

function assertCandidate(candidate) {
  const { candidateId, ...payload } = candidate ?? {};
  if (candidate?.version !== CANDIDATE_VERSION || !/^[a-f0-9]{64}$/u.test(candidateId ?? '')
    || hash(JSON.stringify(payload)) !== candidateId || candidate.listedOnRetainedSource !== true
    || publicArchiveImageUrl(candidate.sourceUrl) !== candidate.sourceUrl
    || candidate.sourceUrlDigest !== hash(candidate.sourceUrl)
    || !/^[a-f0-9]{64}$/u.test(candidate.sourceIdentity?.archiveHash ?? '')
    || candidate.originalSourceAttribution && !sameSourceIdentity(candidate.originalSourceAttribution.sourceIdentity, candidate.sourceIdentity)
    || !Array.isArray(candidate.appearances) || !candidate.appearances.length
    || ![candidate.sourceIdentity?.sourceId, candidate.sourceIdentity?.canon,
      candidate.sourceIdentity?.levelSlug, publicEvidenceUrl(candidate.sourceIdentity?.sourcePage)].every(present)) {
    throw failure('SOURCE_ASSET_CANDIDATE_UNBOUND');
  }
}

function checkSignal(signal) { if (signal.aborted) throw signal.reason ?? failure('SOURCE_ASSET_CANCELLED'); }
async function abortable(operation, signal) {
  checkSignal(signal);
  let onAbort;
  try { return await Promise.race([operation, new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? failure('SOURCE_ASSET_CANCELLED'));
    signal.addEventListener('abort', onAbort, { once: true });
  })]); } finally { signal.removeEventListener('abort', onAbort); }
}

function safeTransferFailure(error, signal) {
  const code = signal?.aborted ? signal.reason?.code ?? 'SOURCE_ASSET_CANCELLED' : error?.code || error?.message;
  const known = { SOURCE_ASSET_CANCELLED: 'cancelled', SOURCE_ASSET_DEADLINE: 'batch-deadline',
    SOURCE_ASSET_TIMEOUT: 'asset-timeout', SOURCE_ASSET_HTTP_BUDGET: 'source-http-budget-exhausted',
    invalid_image_type: 'http-response-not-image', image_too_large: 'response-exceeds-byte-limit',
    empty_image_buffer: 'empty-response', image_host_not_allowed: 'host-not-trusted',
    image_private_host: 'private-host-rejected', too_many_image_redirects: 'redirect-budget-exhausted',
    image_redirect_location_missing: 'redirect-location-missing', SOURCE_ORIGINAL_ASSET_CORRUPT: 'immutable-cache-corrupt' };
  const status = /^upstream_(\d{3})$/u.exec(String(code ?? ''))?.[1];
  return { reason: known[code] ?? (status ? `source-http-${status}`
    : error?.transfer?.phase === 'timeout' ? 'asset-timeout' : 'source-transfer-failed'),
  ...(status ? { httpStatus: Number(status) } : {}),
  ...(error?.transfer?.phase ? { transferPhase: String(error.transfer.phase).replace(/[^a-z-]/gu, '').slice(0, 24) } : {}) };
}

async function inspectOriginal(asset, maxBytes = MAX_BYTES) {
  const buffer = asset?.buffer;
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > maxBytes) return { valid: false,
    reason: buffer?.length > maxBytes ? 'response-exceeds-byte-limit' : 'empty-or-invalid-bytes' };
  const evidence = { assetHash: hash(buffer), bytes: buffer.length, originalBytesUnchanged: true };
  const declared = String(asset.contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!Object.values(mime).includes(declared)) return { ...evidence, valid: false, reason: 'http-response-not-supported-raster' };
  let metadata;
  try {
    const image = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
    metadata = await image.metadata();
    await image.resize(16, 16, { fit: 'inside' }).raw().toBuffer();
  } catch { return { ...evidence, valid: false, actualRasterDecoded: false, reason: 'invalid-raster-bytes' }; }
  const pixels = { ...evidence, actualRasterDecoded: true, width: metadata.width,
    height: metadata.height, format: metadata.format };
  if (!mime[metadata.format]) return { ...pixels, valid: false, reason: 'unsupported-raster-format' };
  if (mime[metadata.format] !== declared) return { ...pixels, valid: false, reason: 'response-mime-pixel-mismatch' };
  if (metadata.width < 1024 || metadata.height < 932) return { ...pixels, valid: false,
    resolutionRequirementMet: false, reason: 'original-resolution-too-low' };
  return { ...pixels, valid: true, contentType: declared, resolutionRequirementMet: true };
}

/** Bounded pre-prose retrieval over the existing trusted image transport and
 * cache. Default is offline. No generation, vision, player save, crop, upscale,
 * route choice, semantic certificate or quality-gate exemption occurs here. */
export function createSourceAssetAcquirer({
  sourceCacheDirectory = fileURLToPath(new URL('../../.cache/source-images/', import.meta.url)),
  originalAssetStore = createSourceOriginalAssetStore(), imageLoader = fetchRemoteImage,
  networkFetch = globalThis.fetch, lookupImpl = lookup, ...configuration
} = {}) {
  if (!path.isAbsolute(sourceCacheDirectory) || typeof imageLoader !== 'function'
    || typeof networkFetch !== 'function' || typeof lookupImpl !== 'function') throw failure('SOURCE_ASSET_CONFIGURATION_INVALID');
  const settings = Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key,
    boundedSetting(configuration[key], value, { zeroAllowed: ['maxAssets', 'maxNetworkCalls', 'maxRedirects'].includes(key) })]));
  const validateSourceUrl = (value) => {
    if (publicArchiveImageUrl(value) !== value) throw failure('SOURCE_ASSET_PUBLIC_URL_REQUIRED');
  };
  const makeCache = (ttlMs) => createRemoteImageDiskCache({ directory: sourceCacheDirectory,
    validateSourceUrl, maxAssetBytes: settings.maxBytes, ttlMs });
  // Offline inspection may use an old, hash-verified snapshot. Its age remains
  // recorded; it is not a freshness promise or authorization to change pixels.
  const offlineCache = makeCache(100 * 365 * 24 * 60 * 60 * 1000);
  const liveCache = makeCache(6 * 60 * 60 * 1000);

  return {
    async acquire({ candidates, live = false, signal, deadlineMs } = {}) {
      if (!Array.isArray(candidates)) throw failure('SOURCE_ASSET_CANDIDATES_REQUIRED');
      if (deadlineMs !== undefined && deadlineMs !== null
        && (typeof deadlineMs !== 'number' || !Number.isFinite(deadlineMs))) throw failure('SOURCE_ASSET_DEADLINE_INVALID');
      candidates.forEach(assertCandidate);
      const chosen = candidates.slice(0, settings.maxAssets);
      const batchController = new AbortController();
      const cancel = () => batchController.abort(failure('SOURCE_ASSET_CANCELLED'));
      if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
      const batchMs = deadlineMs === undefined || deadlineMs === null ? settings.batchTimeoutMs
        : Math.min(settings.batchTimeoutMs, Math.max(0, deadlineMs));
      if (batchMs === 0) batchController.abort(failure('SOURCE_ASSET_DEADLINE'));
      if (live && settings.maxNetworkCalls === 0) batchController.abort(failure('SOURCE_ASSET_HTTP_BUDGET'));
      const batchTimer = batchMs > 0
        ? setTimeout(() => batchController.abort(failure('SOURCE_ASSET_DEADLINE')), batchMs) : null;
      let cursor = 0; let networkCalls = 0;
      const rows = Array(chosen.length); const assets = Array(chosen.length);
      const acquiredAt = new Date().toISOString();

      async function acquireOne(candidate, index) {
        const row = { candidateId: candidate.candidateId, sourceIdentity: candidate.sourceIdentity,
          sourceUrl: candidate.sourceUrl, sourceUrlDigest: candidate.sourceUrlDigest,
          appearances: candidate.appearances, credit: candidate.credit,
          ...(candidate.originalSourceAttribution ? { originalSourceAttribution: candidate.originalSourceAttribution } : {}),
          approvedForDisplay: false, semanticReviewComplete: false };
        const assetController = new AbortController();
        const assetTimer = setTimeout(() => assetController.abort(failure('SOURCE_ASSET_TIMEOUT')), settings.assetTimeoutMs);
        const operationSignal = AbortSignal.any([batchController.signal, assetController.signal]);
        try {
          checkSignal(operationSignal);
          let asset = await abortable(offlineCache.read(candidate.sourceUrl), operationSignal);
          let storage = asset ? 'verified-local-source-snapshot' : null;
          if (!asset && !live) return { ...row, status: 'missing', reason: 'offline-original-not-cached' };
          if (!asset) {
            const boundedCache = {
              read: async (url) => { checkSignal(operationSignal); return liveCache.read(url); },
              write: async (url, value) => {
                checkSignal(operationSignal);
                // The shared cache normalizes MIME to the decoded format. Do
                // not let that hide a dishonest upstream MIME or cache broken
                // pixels as a successful public original before our inspection.
                const inspection = await abortable(inspectOriginal(value, settings.maxBytes), operationSignal);
                if (!inspection.valid) throw failure('SOURCE_ASSET_CACHE_REJECTED');
                checkSignal(operationSignal); return liveCache.write(url, value);
              },
            };
            asset = await abortable(imageLoader(candidate.sourceUrl, settings.assetTimeoutMs, 1, {
              isolateContext: true, maxBytes: settings.maxBytes, maxRedirects: settings.maxRedirects, diskCache: boundedCache,
              lookupImpl: (host, options) => {
                checkSignal(operationSignal);
                return abortable(lookupImpl(host, options), operationSignal);
              },
              fetchImpl: async (url, options) => {
                checkSignal(operationSignal);
                validateSourceUrl(url.toString());
                if (networkCalls >= settings.maxNetworkCalls) throw failure('SOURCE_ASSET_HTTP_BUDGET');
                networkCalls++;
                return networkFetch(url, { ...options,
                  signal: AbortSignal.any([options.signal, operationSignal]) });
              },
            }), operationSignal);
            storage = asset.transfer?.cache === 'disk' ? 'verified-local-source-snapshot' : 'source-http-original';
          }
          checkSignal(operationSignal);
          if (publicArchiveImageUrl(asset.sourceUrl) !== asset.sourceUrl) return { ...row,
            status: 'rejected', reason: 'returned-source-url-not-public' };
          const pixels = await abortable(inspectOriginal(asset, settings.maxBytes), operationSignal);
          if (!pixels.valid) return { ...row, ...pixels, storage, status: 'rejected' };
          const attribution = candidate.originalSourceAttribution;
          if (attribution && (pixels.width !== attribution.width || pixels.height !== attribution.height
            || pixels.bytes !== attribution.bytes || pixels.contentType !== attribution.contentType)) return { ...row, ...pixels,
            status: 'rejected', reason: 'official-original-metadata-pixel-mismatch', storage };
          checkSignal(operationSignal);
          const immutable = await abortable(originalAssetStore.store(asset.buffer, { assetHash: pixels.assetHash }), operationSignal);
          checkSignal(operationSignal);
          assets[index] = { candidate, buffer: asset.buffer, ...pixels, immutable,
            credit: candidate.credit, sceneQualified: false };
          return { ...row, ...pixels, immutable, storage,
            snapshotFetchedAt: asset.transfer?.fetchedAt ?? null,
            status: candidate.credit.imageLicenseEvidenceRetained ? 'acquired-licensed-candidate' : 'acquired-unlicensed-candidate',
            approvalGranted: false };
        } catch (error) {
          return { ...row, status: operationSignal.aborted ? 'stopped' : 'failed',
            ...safeTransferFailure(error, operationSignal) };
        } finally { clearTimeout(assetTimer); }
      }

      try {
        const workers = Array.from({ length: Math.min(settings.concurrency, chosen.length) }, async () => {
          while (cursor < chosen.length) {
            const index = cursor++; rows[index] = await acquireOne(chosen[index], index);
          }
        });
        await Promise.all(workers);
      } finally {
        clearTimeout(batchTimer); signal?.removeEventListener('abort', cancel);
      }
      const firstByHash = new Map();
      for (const row of rows) {
        if (!row.resolutionRequirementMet) continue;
        if (firstByHash.has(row.assetHash)) row.duplicateOfCandidateId = firstByHash.get(row.assetHash);
        else firstByHash.set(row.assetHash, row.candidateId);
      }
      const available = rows.filter((row) => row.resolutionRequirementMet && !row.duplicateOfCandidateId);
      return { assets: assets.filter(Boolean), report: {
        version: VERSION, clientDate: '2026-10-09', acquiredAt, mode: live ? 'bounded-public-source-acquisition' : 'offline-original-inspection',
        limits: { ...settings, batchTimeoutMs: batchMs, maxBytesPerAsset: settings.maxBytes,
          maxPermittedImageResponseBytes: settings.maxNetworkCalls * settings.maxBytes, transportRetries: 0 },
        networkCalls, modelHttpCalls: { text: 0, generation: 0, vision: 0 },
        candidateCount: candidates.length, attemptedCandidateCount: chosen.length, deferredCandidateCount: candidates.length - chosen.length,
        distinctResolutionMetOriginals: available.length,
        distinctLicensedOriginals: available.filter((row) => row.credit.imageLicenseEvidenceRetained).length,
        acquiredOriginalBytes: assets.filter(Boolean).reduce((sum, asset) => sum + asset.buffer.length, 0),
        playerSaveReadOrChanged: false, randomPoolChanged: false, approvalGranted: false,
        sameSceneThreeViewSetsProved: 0, routeOrPassabilitySettled: false, results: rows,
      } };
    },
  };
}

/** A pre-writing availability check, not an excuse to change the selected
 * level/route after failure. Distinct originals alone cannot prove three views. */
export function sourceAssetPreflight(report, { mode = 'stationary' } = {}) {
  if (!report || report.version !== VERSION || !['stationary', 'authorized-itinerary'].includes(mode)) {
    throw failure('SOURCE_ASSET_PREFLIGHT_INVALID');
  }
  return { version: 'source-asset-preflight-v1', mode,
    threeDistinctOriginalsAvailable: report.distinctResolutionMetOriginals >= 3,
    threeImageSpecificCreditsRetained: report.distinctLicensedOriginals >= 3,
    canGuaranteeFinalThreeImages: false, approvedForWritingAndDisplay: false,
    missingEvidence: [
      ...(report.distinctResolutionMetOriginals < 3 ? ['three-decoded-high-resolution-originals'] : []),
      ...(report.distinctLicensedOriginals < 3 ? ['image-specific-retained-licence-evidence'] : []),
      ...(mode === 'stationary' ? ['same-physical-scene-three-camera-evidence']
        : ['source-bound-local-observations', 'authorized-before-prose-route']),
      'final-prose-to-pixel-semantic-review',
    ], noFallbackLevelSelected: true, approvalGranted: false };
}
