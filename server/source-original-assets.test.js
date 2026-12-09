import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { createSourceOriginalAssetStore } from './source-original-assets.js';
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

test('来源原像素固定SHA读回，不裁切重编码，不因上游刷新换图', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'backroom-source-original-test-'));
  try {
    const store = createSourceOriginalAssetStore({ assetDirectory: dir });
    const buffer = await sharp({ create: { width: 1200, height: 1000, channels: 3,
      background: { r: 22, g: 44, b: 66 } } }).jpeg().toBuffer();
    const first = await store.store(buffer, { assetHash: hash(buffer) });
    assert.equal(first.url, `/api/images/source/${hash(buffer)}`);
    assert.equal(first.width, 1200); assert.equal(first.height, 1000);
    assert.equal(first.qualityVerified, undefined);
    const restarted = createSourceOriginalAssetStore({ assetDirectory: dir });
    assert.deepEqual((await restarted.read(hash(buffer))).buffer, buffer);
    assert.equal((await store.store(buffer)).assetHash, first.assetHash);
    assert.equal(await store.read('../outside'), null);
    assert.equal(await store.read('a'.repeat(64)), null);
    await assert.rejects(store.store(Buffer.from('different'), { assetHash: hash(buffer) }), /HASH_MISMATCH/u);
    await writeFile(path.join(dir, `${hash(buffer)}.img`), Buffer.from('corruption'));
    await assert.rejects(store.read(hash(buffer)), /HASH_MISMATCH/u);
    await assert.rejects(store.store(buffer), /CORRUPT/u);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('伪栅格/低分辨率不得以SHA和元数据冒充原图', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'backroom-source-original-test-'));
  try {
    const store = createSourceOriginalAssetStore({ assetDirectory: dir });
    await assert.rejects(store.store(Buffer.from('not a raster')), /INVALID/u);
    const low = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
    await assert.rejects(store.store(low), /RESOLUTION/u);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
