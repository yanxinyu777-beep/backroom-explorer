import crypto from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const CACHE_VERSION = 'public-original-raster-v1';
const MIME_TYPES = Object.freeze({ jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  avif: 'image/avif', gif: 'image/gif', tiff: 'image/tiff' });
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Raw publicly sourced pixels, not a quality/semantic approval. No cache path
 * or URL is supplied by HTTP callers; trusted-source checks remain the caller's
 * responsibility and are repeated on read. A corrupt entry is a miss. */
export function createRemoteImageDiskCache({ directory, maxEntries = 128,
  maxBytes = 128 * 1024 * 1024, maxAssetBytes = 10 * 1024 * 1024,
  ttlMs = 6 * 60 * 60 * 1000, now = Date.now, validateSourceUrl } = {}) {
  if (!path.isAbsolute(directory ?? '') || typeof validateSourceUrl !== 'function') {
    throw new TypeError('remote_image_cache_configuration');
  }
  const root = path.resolve(directory);
  const file = (id, extension) => path.join(root, `${id}.${extension}`);
  let pruning = null;

  async function inspect(buffer) {
    const meta = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).metadata();
    const contentType = MIME_TYPES[meta.format];
    if (!contentType || !meta.width || !meta.height) throw new Error('remote_cache_non_raster');
    return { contentType, width: meta.width, height: meta.height, format: meta.format };
  }

  async function read(url) {
    try {
      validateSourceUrl(url);
      const id = digest(String(url));
      const [metadataStat, blobStat] = await Promise.all([stat(file(id, 'json')), stat(file(id, 'img'))]);
      if (metadataStat.size > 4096 || blobStat.size <= 0 || blobStat.size > maxAssetBytes) return null;
      const meta = JSON.parse(await readFile(file(id, 'json'), 'utf8'));
      if (meta.version !== CACHE_VERSION || meta.urlDigest !== id || !Number.isFinite(meta.fetchedAt)
        || meta.fetchedAt > now() || now() - meta.fetchedAt >= ttlMs || meta.bytes !== blobStat.size) return null;
      validateSourceUrl(meta.sourceUrl);
      const buffer = await readFile(file(id, 'img'));
      if (buffer.length !== meta.bytes || digest(buffer) !== meta.sha256) return null;
      const raster = await inspect(buffer);
      if (raster.contentType !== meta.contentType || raster.width !== meta.width || raster.height !== meta.height) return null;
      return { buffer, ...raster, sourceUrl: meta.sourceUrl, sha256: meta.sha256,
        transfer: { cache: 'disk', fetchedAt: meta.fetchedAt } };
    } catch { return null; }
  }

  async function prune() {
    if (pruning) return pruning;
    pruning = (async () => {
      const names = await readdir(root);
      const entries = new Map();
      for (const name of names) {
        const match = name.match(/^([a-f0-9]{64})\.(json|img)$/u);
        if (!match) continue;
        const filePath = path.join(root, name);
        const info = await stat(filePath).catch(() => null);
        if (!info?.isFile()) continue;
        const entry = entries.get(match[1]) ?? { files: [], bytes: 0, mtimeMs: 0 };
        entry.files.push(filePath); entry.bytes += info.size;
        entry.mtimeMs = Math.max(entry.mtimeMs, info.mtimeMs);
        entries.set(match[1], entry);
      }
      let bytes = 0;
      const ordered = [...entries.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let index = 0; index < ordered.length; index++) {
        const entry = ordered[index];
        if (index < maxEntries && entry.bytes + bytes <= maxBytes && entry.files.length === 2) bytes += entry.bytes;
        else await Promise.all(entry.files.map((target) => unlink(target).catch(() => {})));
      }
    })().finally(() => { pruning = null; });
    return pruning;
  }

  async function write(url, asset) {
    validateSourceUrl(url);
    validateSourceUrl(asset?.sourceUrl);
    if (!Buffer.isBuffer(asset?.buffer) || !asset.buffer.length || asset.buffer.length > maxAssetBytes) return null;
    const raster = await inspect(asset.buffer);
    const id = digest(String(url));
    const meta = { version: CACHE_VERSION, urlDigest: id, sourceUrl: asset.sourceUrl,
      fetchedAt: now(), bytes: asset.buffer.length, sha256: digest(asset.buffer), ...raster };
    await mkdir(root, { recursive: true });
    const temporary = crypto.randomUUID();
    const blobTemp = file(`${id}.${temporary}`, 'tmp');
    const metaTemp = file(`${id}.${temporary}`, 'meta.tmp');
    try {
      await Promise.all([writeFile(blobTemp, asset.buffer), writeFile(metaTemp, JSON.stringify(meta), 'utf8')]);
      await rename(blobTemp, file(id, 'img'));
      // Metadata is the commit marker. A racing/incomplete pair cannot pass
      // hash verification, so no partial bytes can acquire an approval.
      await rename(metaTemp, file(id, 'json'));
    } finally {
      await Promise.all([unlink(blobTemp).catch(() => {}), unlink(metaTemp).catch(() => {})]);
    }
    await prune();
    return { ...asset, ...raster, sha256: meta.sha256, transfer: { cache: 'network', fetchedAt: meta.fetchedAt } };
  }
  return { read, write };
}
