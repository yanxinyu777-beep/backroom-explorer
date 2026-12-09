import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const directory = fileURLToPath(new URL('../.cache/source-original-assets/', import.meta.url));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const SHA256 = /^[a-f0-9]{64}$/u;
const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };
const failure = (code) => Object.assign(new Error(code), { code, retryable: false });

/** Original bytes, no re-encoding/crop. Content-addressed delivery prevents a
 * later upstream refresh from changing the pixels behind a quality record.
 * Only internal callers can store; the HTTP endpoint is read-only. Asset
 * storage itself is never a scene/text/semantic approval. */
export function createSourceOriginalAssetStore({ assetDirectory = directory } = {}) {
  const root = path.resolve(assetDirectory);
  async function inspect(buffer, assetHash) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 10 * 1024 * 1024
      || !SHA256.test(assetHash || '') || hash(buffer) !== assetHash) throw failure('SOURCE_ORIGINAL_ASSET_HASH_MISMATCH');
    let info;
    try {
      const image = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
      info = await image.metadata();
      await image.resize(16, 16, { fit: 'inside' }).raw().toBuffer();
    } catch { throw failure('SOURCE_ORIGINAL_ASSET_INVALID'); }
    if (!mime[info.format] || info.width < 1024 || info.height < 932) throw failure('SOURCE_ORIGINAL_ASSET_RESOLUTION');
    return { contentType: mime[info.format], width: info.width, height: info.height };
  }
  return {
    async store(buffer, { assetHash = hash(buffer) } = {}) {
      const info = await inspect(buffer, assetHash);
      const filename = path.join(root, `${assetHash}.img`);
      const descriptor = { assetHash, url: `/api/images/source/${assetHash}`, originalPixelsVerified: true,
        bytes: buffer.length, ...info };
      try {
        const existing = await readFile(filename);
        if (hash(existing) !== assetHash) throw failure('SOURCE_ORIGINAL_ASSET_CORRUPT');
        return descriptor;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await mkdir(root, { recursive: true });
      try { await writeFile(filename, buffer, { flag: 'wx' }); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // Never overwrite an existing key or silently trust corrupt bytes.
        const existing = await readFile(filename);
        if (hash(existing) !== assetHash) throw failure('SOURCE_ORIGINAL_ASSET_CORRUPT');
      }
      return descriptor;
    },
    async read(assetHash) {
      if (!SHA256.test(assetHash || '')) return null;
      let buffer;
      try { buffer = await readFile(path.join(root, `${assetHash}.img`)); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      const info = await inspect(buffer, assetHash);
      return { assetHash, buffer, ...info };
    },
  };
}

const store = createSourceOriginalAssetStore();
export const storeSourceOriginalAsset = (...args) => store.store(...args);
export const readSourceOriginalAsset = (...args) => store.read(...args);
