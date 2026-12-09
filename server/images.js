import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { LEVEL_SCENE_IMAGE_POOL } from './sceneImagePool.js';
import { fileURLToPath } from 'node:url';
import { createRemoteImageDiskCache } from './images/remote-image-cache.js';
import { TRUSTED_IMAGE_HOSTS } from './images/source-host-policy.js';

// Optional server integration. Stationary image selection/review below stays
// unchanged and can never enter itinerary mode merely to fill missing shots.
export async function verifySourceItineraryImageSet(...args) {
  const module = await import('./images/source-itinerary-images.js');
  return module.verifySourceItineraryImageSet(...args);
}

const MEBIBYTE = 1024 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = readPositiveInteger('IMAGE_PROXY_MAX_BYTES', 10 * MEBIBYTE);
const DEFAULT_MAX_REDIRECTS = readNonNegativeInteger('IMAGE_PROXY_MAX_REDIRECTS', 4);
const REMOTE_IMAGE_CACHE_TTL_MS = readPositiveInteger('IMAGE_REMOTE_CACHE_TTL_MS', 6 * 60 * 60 * 1000);
const REMOTE_IMAGE_CACHE_MAX_ENTRIES = readPositiveInteger('IMAGE_REMOTE_CACHE_MAX_ENTRIES', 32);
const SCENE_SELECTION_CACHE_TTL_MS = readPositiveInteger('IMAGE_SCENE_CACHE_TTL_MS', 30 * 60 * 1000);
const SCENE_SELECTION_CACHE_MAX_ENTRIES = readPositiveInteger('IMAGE_SCENE_CACHE_MAX_ENTRIES', 512);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NON_RETRYABLE_IMAGE_ERRORS = new Set([
  'empty_image_buffer',
  'image_dns_empty',
  'image_host_not_allowed',
  'image_private_host',
  'image_redirect_location_missing',
  'image_too_large',
  'invalid_image_port',
  'invalid_image_protocol',
  'invalid_image_type',
  'invalid_image_url',
  'too_many_image_redirects',
  ...[400, 401, 403, 404, 405, 410, 415, 422].map((status) => `upstream_${status}`),
]);

const BLOCKED_ADDRESSES = new BlockList();
[
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].forEach(([address, prefix]) => BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv4'));
[
  ['::', 128],
  ['::1', 128],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
].forEach(([address, prefix]) => BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv6'));

function readInteger(name, fallback, minimum) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback;
}

function readPositiveInteger(name, fallback) {
  return readInteger(name, fallback, 1);
}

function readNonNegativeInteger(name, fallback) {
  return readInteger(name, fallback, 0);
}

function readPositiveOption(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readNonNegativeOption(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

class TtlLruCache {
  constructor({ maxEntries, ttlMs, now = Date.now }) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }

    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    this.entries.delete(key);
    this.entries.set(key, {
      value,
      expiresAt: this.now() + this.ttlMs,
    });

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
    }

    return value;
  }

  delete(key, expectedValue) {
    const entry = this.entries.get(key);
    if (!entry || (arguments.length > 1 && entry.value !== expectedValue)) {
      return false;
    }
    return this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }

  get size() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
    return this.entries.size;
  }
}

const sceneSelectionCache = new TtlLruCache({
  maxEntries: SCENE_SELECTION_CACHE_MAX_ENTRIES,
  ttlMs: SCENE_SELECTION_CACHE_TTL_MS,
});
const remoteImageCache = new TtlLruCache({
  maxEntries: REMOTE_IMAGE_CACHE_MAX_ENTRIES,
  ttlMs: REMOTE_IMAGE_CACHE_TTL_MS,
});

// Stable public originals only. Temporary/signed URLs and arbitrary image
// providers remain in memory; this is retrieval storage, never a certificate.
const PERSISTENT_IMAGE_HOSTS = new Set([
  'backrooms-wiki.wdfiles.com', 'backrooms-wiki.wikidot.com',
  'backrooms-wiki-cn.wdfiles.com', 'backrooms-wiki-cn.wikidot.com', 'upload.wikimedia.org',
]);
const remoteImageDiskCache = createRemoteImageDiskCache({
  directory: fileURLToPath(new URL('../.cache/source-images/', import.meta.url)),
  ttlMs: REMOTE_IMAGE_CACHE_TTL_MS,
  maxEntries: readPositiveInteger('IMAGE_REMOTE_DISK_MAX_ENTRIES', 128),
  maxBytes: readPositiveInteger('IMAGE_REMOTE_DISK_MAX_BYTES', 128 * MEBIBYTE),
  maxAssetBytes: DEFAULT_MAX_IMAGE_BYTES,
  validateSourceUrl: (url) => {
    const { parsed, hostname } = parseAndValidateImageUrl(url);
    if (parsed.protocol !== 'https:' || parsed.search || !PERSISTENT_IMAGE_HOSTS.has(hostname)) {
      throw new Error('unstable_persistent_image_source');
    }
    return parsed;
  },
});

const STOP_WORDS = new Set([
  'backrooms',
  'level',
  'scene',
  'shot',
  'view',
  'angle',
  'photo',
  'image',
  'wide',
  'close',
  'detail',
  'forward',
  'path',
  'current',
  'camera',
  'realistic',
  'cinematic',
  'atmospheric',
  'survival',
  'with',
  'without',
  'into',
  'from',
  'over',
  'under',
  'through',
  'very',
  'more',
  'less',
  'the',
  'and',
  'for',
  'that',
  'this',
  'there',
  'near',
  'far',
  'ahead',
  'suspicious',
  'landmark',
  'architecture',
  'atmosphere',
  'environmental',
  'texture',
  'light',
  'lights',
  'trace',
  'perspective',
  'liminal',
  'eerie',
  'moody',
  'documentary',
]);

const CHINESE_KEYWORD_MAP = [
  [/走廊|廊道|过道/g, 'hallway'],
  [/门|房门|检修门/g, 'door'],
  [/楼梯|台阶/g, 'staircase'],
  [/水面|积水|深水|泳池|水池|温水/g, 'water'],
  [/瓷砖/g, 'tiles'],
  [/路灯/g, 'streetlight'],
  [/街道|马路/g, 'street'],
  [/房子|住宅/g, 'house'],
  [/平台/g, 'platform'],
  [/阴影|黑影|影子/g, 'shadow'],
  [/雾|水雾/g, 'fog'],
  [/回声|脚步声|嗡鸣|敲击声/g, 'echo'],
  [/锈|锈蚀/g, 'rust'],
  [/管道|管线|阀门/g, 'pipes'],
  [/灯|吊灯|荧光灯/g, 'lamp'],
  [/墙纸|墙面|墙壁/g, 'wall'],
  [/地毯/g, 'carpet'],
  [/混凝土/g, 'concrete'],
  [/窗|窗户/g, 'window'],
  [/拐角/g, 'corner'],
  [/反光|倒影/g, 'reflection'],
  [/城市|高楼|幕墙/g, 'city'],
  [/酒店|旅馆/g, 'hotel'],
  [/车库|停车场/g, 'garage'],
];

function hashString(value = '') {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 33 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function unique(items) {
  return [...new Set(items.filter(Boolean))];
}

function normalizePromptText(text = '') {
  return String(text)
    .replace(/[，。！？；：“”"'`()[\]{}<>|/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEnglishTerms(prompt = '') {
  const words = normalizePromptText(prompt)
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z-]/g, ''))
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));

  return unique(words).slice(0, 10);
}

function extractChineseMappedTerms(prompt = '') {
  return unique(
    CHINESE_KEYWORD_MAP.flatMap(([pattern, replacement]) => (pattern.test(prompt) ? [replacement] : [])),
  ).slice(0, 8);
}

function buildSemanticTerms(prompt = '') {
  return unique([...extractEnglishTerms(prompt), ...extractChineseMappedTerms(prompt)]).slice(0, 10);
}

function buildAngleTags(prompt = '', slot = 0) {
  const normalized = String(prompt).toLowerCase();

  if (slot === 1 || normalized.includes('close environmental detail')) {
    return ['detail', 'texture', 'wall', 'floor', 'light', 'reflection'];
  }

  if (slot === 2 || normalized.includes('forward path perspective')) {
    return ['path', 'door', 'corner', 'street', 'hallway', 'platform'];
  }

  return ['wide', 'space', 'architecture', 'street', 'hallway', 'water'];
}

function getScenePool(levelSlug) {
  if (!Object.prototype.hasOwnProperty.call(LEVEL_SCENE_IMAGE_POOL, levelSlug) || levelSlug === 'default') {
    return [];
  }
  return LEVEL_SCENE_IMAGE_POOL[levelSlug] ?? [];
}

function parsePromptPack(pack = '', prompt = '') {
  if (Array.isArray(pack)) {
    return pack.map((item) => String(item ?? '')).filter(Boolean).slice(0, 3);
  }

  const raw = String(pack ?? '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item ?? '')).filter(Boolean).slice(0, 3);
      }
    } catch {
      return raw
        .split('|||')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 3);
    }
  }

  if (prompt) {
    return [String(prompt)];
  }

  return [];
}

function scoreCandidate(candidate, semanticTerms, angleTags, keySeed, slot) {
  const tags = candidate.tags ?? [];
  let score = 0;

  for (const tag of semanticTerms) {
    if (tags.includes(tag)) {
      score += 10;
    }
  }

  for (const tag of angleTags) {
    if (tags.includes(tag)) {
      score += 12;
    }
  }

  if (slot === 0 && tags.includes('wide')) {
    score += 14;
  }

  if (slot === 1 && tags.includes('detail')) {
    score += 14;
  }

  if (slot === 2 && tags.includes('path')) {
    score += 14;
  }

  if (candidate.preferred) {
    score += 2;
  }

  score += hashString(`${candidate.url}|${keySeed}`) % 7;
  return score;
}

function sortCandidates(pool, prompt = '', key = '', slot = 0) {
  const semanticTerms = buildSemanticTerms(prompt);
  const angleTags = buildAngleTags(prompt, slot);
  const seed = `${prompt}|${key}|${slot}`;

  return [...pool].sort((left, right) => {
    const rightScore = scoreCandidate(right, semanticTerms, angleTags, seed, slot);
    const leftScore = scoreCandidate(left, semanticTerms, angleTags, seed, slot);
    if (rightScore !== leftScore) {
      return rightScore - leftScore;
    }
    return hashString(`${right.url}|${seed}`) - hashString(`${left.url}|${seed}`);
  });
}

function rotateFallback(pool = [], key = '', slot = 0, used = new Set()) {
  if (pool.length === 0) {
    return null;
  }

  const offset = hashString(`${key}|${slot}`) % pool.length;
  for (let index = 0; index < pool.length; index += 1) {
    const candidate = pool[(offset + index) % pool.length];
    if (!used.has(candidate.url)) {
      return candidate;
    }
  }

  return pool[offset];
}

function selectSceneImageTriple(levelSlug, promptPack = [], key = '') {
  const normalizedPack = parsePromptPack(promptPack);
  const cacheKey = `${levelSlug}|${key}|${JSON.stringify(normalizedPack)}`;
  const cached = sceneSelectionCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const pool = getScenePool(levelSlug);
  if (pool.length === 0) {
    throw new Error('scene_image_not_found');
  }

  const used = new Set();
  const selected = [];

  for (let slot = 0; slot < 3; slot += 1) {
    const prompt = normalizedPack[slot] ?? normalizedPack[0] ?? '';
    const ranked = sortCandidates(pool, prompt, key, slot);
    const candidate = ranked.find((item) => !used.has(item.url)) ?? rotateFallback(pool, key, slot, used);
    if (!candidate) {
      continue;
    }
    used.add(candidate.url);
    selected.push(candidate);
  }

  while (selected.length < 3 && pool.length > 0) {
    const fallback = rotateFallback(pool, key, selected.length, used);
    if (!fallback) {
      break;
    }
    used.add(fallback.url);
    selected.push(fallback);
  }

  sceneSelectionCache.set(cacheKey, selected);
  return selected;
}

function normalizeHostname(hostname = '') {
  return String(hostname).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
}

function isBlockedAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    return BLOCKED_ADDRESSES.check(address, 'ipv4');
  }
  if (family === 6) {
    return BLOCKED_ADDRESSES.check(address, 'ipv6');
  }
  return true;
}

function parseAndValidateImageUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new Error('invalid_image_url');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('invalid_image_protocol');
  }
  if (parsed.username || parsed.password) {
    throw new Error('invalid_image_url');
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'localhost.localdomain'
  ) {
    throw new Error('image_private_host');
  }

  const literalFamily = isIP(hostname);
  if (literalFamily && isBlockedAddress(hostname)) {
    throw new Error('image_private_host');
  }
  if (!TRUSTED_IMAGE_HOSTS.has(hostname)) {
    throw new Error('image_host_not_allowed');
  }

  const allowedPort = parsed.protocol === 'https:' ? '443' : '80';
  if (parsed.port && parsed.port !== allowedPort) {
    throw new Error('invalid_image_port');
  }

  return { parsed, hostname };
}

async function validateRemoteImageUrl(value, lookupImpl) {
  const { parsed, hostname } = parseAndValidateImageUrl(value);
  let addresses;
  try {
    addresses = await lookupImpl(hostname, { all: true, verbatim: true });
  } catch (error) {
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('image_dns_failed');
  }

  const resolved = Array.isArray(addresses) ? addresses : [addresses];
  if (resolved.length === 0) {
    throw new Error('image_dns_empty');
  }
  for (const result of resolved) {
    if (!result?.address || isBlockedAddress(result.address)) {
      throw new Error('image_private_host');
    }
  }

  return parsed;
}

async function cancelResponseBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // The connection may already be closed or aborted.
  }
}

async function readImageBuffer(response, maxBytes, controller) {
  const contentLength = Number.parseInt(response.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    controller.abort();
    await cancelResponseBody(response);
    throw new Error('image_too_large');
  }

  if (!response.body) {
    throw new Error('empty_image_buffer');
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > maxBytes) {
      controller.abort();
      throw new Error('image_too_large');
    }
    chunks.push(buffer);
  }

  if (totalBytes === 0) {
    throw new Error('empty_image_buffer');
  }
  return Buffer.concat(chunks, totalBytes);
}

async function fetchImageAttempt(initialUrl, timeoutMs, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let currentUrl = String(initialUrl);
  let redirectCount = 0;
  let phase = 'url';

  try {
    while (true) {
      phase = 'dns';
      const validatedUrl = await abortableImageOperation(validateRemoteImageUrl(currentUrl, options.lookupImpl), controller.signal);
      phase = 'fetch';
      const response = await options.fetchImpl(validatedUrl, {
        headers: {
          'user-agent': 'Mozilla/5.0 Codex Backrooms Game',
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: controller.signal,
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        phase = 'redirect';
        if (redirectCount >= options.maxRedirects) {
          await cancelResponseBody(response);
          throw new Error('too_many_image_redirects');
        }

        const location = response.headers.get('location');
        await cancelResponseBody(response);
        if (!location) {
          throw new Error('image_redirect_location_missing');
        }

        currentUrl = new URL(location, validatedUrl).toString();
        redirectCount += 1;
        continue;
      }

      if (!response.ok) {
        phase = 'http';
        await cancelResponseBody(response);
        throw new Error(`upstream_${response.status}`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      phase = 'mime';
      if (!contentType.toLowerCase().startsWith('image/')) {
        await cancelResponseBody(response);
        throw new Error('invalid_image_type');
      }

      phase = 'body';
      const buffer = await readImageBuffer(response, options.maxBytes, controller);
      return { buffer, contentType, sourceUrl: validatedUrl.toString() };
    }
  } catch (error) {
    if (error instanceof Error) {
      error.transfer = {
        phase: controller.signal.aborted && error.message !== 'image_too_large' ? 'timeout' : phase,
        causeCode: String(error.cause?.code || error.code || '').replace(/[^a-z0-9_-]/giu, '').slice(0, 64),
        // Host only; signed query strings, URL credentials and full redirect
        // locations must not leak through diagnostic error serialization.
        host: (() => { try { return new URL(currentUrl).hostname; } catch { return ''; } })(),
      };
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function abortableImageOperation(operation, signal) {
  if (signal.aborted) throw signal.reason;
  let onAbort;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', onAbort); }
}

export async function fetchRemoteImage(url, timeoutMs = 20000, attempts = 2, testOptions = {}) {
  const { parsed: initialUrl, hostname } = parseAndValidateImageUrl(url);
  const cacheKey = `${url}`;
  // A bounded caller's injected fetch/abort/ledger must own every live hop.
  // Joining another operation's URL-only pending promise would silently use
  // its retry count and cancellation policy. Immutable, verified disk reads
  // below remain available without cancelling that other owner's request.
  const isolated = testOptions.isolateContext === true;
  if (!isolated) {
    const cached = remoteImageCache.get(cacheKey);
    if (cached) return cached;
  }

  const options = {
    fetchImpl: testOptions.fetchImpl ?? globalThis.fetch,
    lookupImpl: testOptions.lookupImpl ?? dnsLookup,
    maxBytes: Math.min(
      readPositiveOption(testOptions.maxBytes, DEFAULT_MAX_IMAGE_BYTES),
      DEFAULT_MAX_IMAGE_BYTES,
    ),
    maxRedirects: Math.min(
      readNonNegativeOption(testOptions.maxRedirects, DEFAULT_MAX_REDIRECTS),
      DEFAULT_MAX_REDIRECTS,
    ),
  };
  const safeAttempts = Math.max(1, Math.min(5, Number.parseInt(attempts, 10) || 1));
  const safeTimeoutMs = Math.max(1, Number.parseInt(timeoutMs, 10) || 20000);
  const diskCache = testOptions.diskCache ?? (!testOptions.fetchImpl && !testOptions.lookupImpl
    && initialUrl.protocol === 'https:' && !initialUrl.search && PERSISTENT_IMAGE_HOSTS.has(hostname)
    ? remoteImageDiskCache : null);

  let pending;
  pending = (async () => {
    if (diskCache) {
      const stored = await diskCache.read(initialUrl.toString());
      if (stored && stored.buffer.length <= options.maxBytes) return stored;
    }
    let lastError;

    for (let attempt = 0; attempt < safeAttempts; attempt += 1) {
      try {
        const asset = await fetchImageAttempt(url, safeTimeoutMs, options);
        if (diskCache) {
          // Read-only cache failure must not turn a successful public download
          // into a game failure or skip subsequent pixel/semantic verification.
          const saved = await diskCache.write(initialUrl.toString(), asset).catch(() => null);
          if (saved) return saved;
        }
        return asset;
      } catch (error) {
        lastError = error;
        if (error?.transfer) error.transfer.attempts = attempt + 1;
        if (error instanceof Error && NON_RETRYABLE_IMAGE_ERRORS.has(error.message)) {
          break;
        }
      }
    }

    throw lastError ?? new Error('image_fetch_failed');
  })().catch((error) => {
    if (!isolated) remoteImageCache.delete(cacheKey, pending);
    throw error;
  });

  if (!isolated) remoteImageCache.set(cacheKey, pending);
  return pending;
}

export function buildProxyImageUrl(target) {
  return `/api/images/proxy?target=${encodeURIComponent(target)}`;
}

export function buildSceneImageUrl(levelSlug, promptPack, key, slot = 0) {
  const pack = JSON.stringify(parsePromptPack(promptPack));
  return `/api/images/scene?level=${encodeURIComponent(levelSlug)}&pack=${encodeURIComponent(pack)}&key=${encodeURIComponent(key)}&slot=${slot}`;
}

export function decorateExternalImage(url, caption, source = 'wiki') {
  const normalized = String(url ?? '').trim();
  return {
    rawUrl: normalized,
    url: normalized,
    caption,
    source,
  };
}

export function createSceneImage(levelSlug, promptPack, key, slot = 0, caption = '场景图像') {
  return {
    url: buildSceneImageUrl(levelSlug, promptPack, key, slot),
    caption,
    source: 'scene',
  };
}

export function resolveSceneImage({ levelSlug, pack = '', prompt = '', key = '', slot = 0 }) {
  const promptPack = parsePromptPack(pack, prompt);
  const selected = selectSceneImageTriple(levelSlug, promptPack, key);
  return selected[slot] ?? selected[slot % Math.max(1, selected.length)] ?? null;
}

export async function fetchSceneImage({ levelSlug, pack = '', prompt = '', key = '', slot = 0 }) {
  const image = resolveSceneImage({ levelSlug, pack, prompt, key, slot });
  if (!image?.url) {
    throw new Error('scene_image_not_found');
  }

  return fetchRemoteImage(image.url);
}
