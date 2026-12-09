import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { createRemoteImageDiskCache } from './remote-image-cache.js';

const sourceUrl = 'https://backrooms-wiki.wdfiles.com/local--files/test/original.png';
const validateSourceUrl = (value) => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== 'backrooms-wiki.wdfiles.com' || url.username || url.password) {
    throw new Error('untrusted_source');
  }
};
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const pixels = () => sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 20, g: 100, b: 180 } } }).png().toBuffer();

async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-public-images-'));
  t.after(() => {
    const target = path.resolve(directory);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('backroom-public-images-'));
    return rm(target, { recursive: true, force: true });
  });
  return { directory, cache: createRemoteImageDiskCache({ directory, validateSourceUrl, ...options }) };
}

test('restart cache uses exact original bytes, dimensions and actual MIME, not response labeling', async (t) => {
  const { cache, directory } = await fixture(t);
  const buffer = await pixels();
  await cache.write(sourceUrl, { buffer, contentType: 'image/jpeg', sourceUrl });
  const freshProcessCache = createRemoteImageDiskCache({ directory, validateSourceUrl });
  const stored = await freshProcessCache.read(sourceUrl);
  assert.deepEqual(stored.buffer, buffer);
  assert.equal(stored.contentType, 'image/png');
  assert.equal(stored.width, 32); assert.equal(stored.height, 32);
  assert.equal(stored.sha256, hash(buffer));
  assert.equal(stored.transfer.cache, 'disk');
  assert.equal(stored.qualityVerified, undefined);
});

test('cached hashes, source authority and malformed metadata are verified again before use', async (t) => {
  const { cache, directory } = await fixture(t);
  const buffer = await pixels();
  const metaPath = path.join(directory, `${hash(sourceUrl)}.json`);
  const blobPath = path.join(directory, `${hash(sourceUrl)}.img`);
  await cache.write(sourceUrl, { buffer, sourceUrl });
  const meta = JSON.parse(await readFile(metaPath, 'utf8'));
  await writeFile(metaPath, JSON.stringify({ ...meta, contentType: 'image/jpeg' }));
  assert.equal(await cache.read(sourceUrl), null);
  await writeFile(metaPath, JSON.stringify({ ...meta, sourceUrl: 'http://127.0.0.1/private.png' }));
  assert.equal(await cache.read(sourceUrl), null);
  await writeFile(metaPath, JSON.stringify(meta));
  const changed = Buffer.from(buffer); changed[changed.length - 1] ^= 1;
  await writeFile(blobPath, changed);
  assert.equal(await cache.read(sourceUrl), null);
  await writeFile(blobPath, buffer);
  await writeFile(metaPath, '{broken');
  assert.equal(await cache.read(sourceUrl), null);
});

test('non-raster data never becomes a persistent image or quality approval', async (t) => {
  const { cache } = await fixture(t);
  await assert.rejects(cache.write(sourceUrl, { buffer: Buffer.from('<svg><script>bad</script></svg>'), sourceUrl }));
  assert.equal(await cache.read(sourceUrl), null);
  await assert.rejects(cache.write('http://127.0.0.1/private.png', { buffer: await pixels(), sourceUrl }));
});

test('expiry and per-file byte ceiling cannot be bypassed by a restart', async (t) => {
  let time = 1000;
  const { cache, directory } = await fixture(t, { ttlMs: 20, now: () => time });
  const buffer = await pixels();
  await cache.write(sourceUrl, { buffer, sourceUrl });
  time = 1020;
  assert.equal(await cache.read(sourceUrl), null);
  const restricted = createRemoteImageDiskCache({ directory, validateSourceUrl, maxAssetBytes: buffer.length - 1 });
  assert.equal(await restricted.read(sourceUrl), null);
  assert.equal(await restricted.write(sourceUrl, { buffer, sourceUrl }), null);
});

test('persistent cache is bounded and does not remove unrelated files', async (t) => {
  const { cache, directory } = await fixture(t, { maxEntries: 1 });
  await writeFile(path.join(directory, 'keep-user-note.txt'), 'keep');
  const buffer = await pixels();
  await cache.write(sourceUrl, { buffer, sourceUrl });
  await cache.write(`${sourceUrl}?second`, { buffer, sourceUrl });
  const names = await readdir(directory);
  assert.equal(names.filter((name) => /^[a-f0-9]{64}\.(json|img)$/u.test(name)).length, 2);
  assert.equal(await readFile(path.join(directory, 'keep-user-note.txt'), 'utf8'), 'keep');
  const tinyCache = createRemoteImageDiskCache({ directory, validateSourceUrl, maxBytes: 1 });
  await tinyCache.write(sourceUrl, { buffer, sourceUrl });
  assert.equal(await tinyCache.read(sourceUrl), null);
  assert.deepEqual(await readdir(directory), ['keep-user-note.txt']);
});
