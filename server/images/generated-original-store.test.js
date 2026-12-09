import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, link } from 'node:fs/promises';
import sharp from 'sharp';
import { createGeneratedOriginalStore } from './generated-original-store.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { readGeneratedImageAsset, createCogViewAssetGenerator, createCogViewCachePruner,
  preserveCachedGeneratedOriginal, GENERATED_IMAGE_SANITIZATION_VERSION } from '../cogview.js';

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const id = '1'.repeat(40), prompt = '离线原字节保存夹具，不是画质批准';
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'generated-original-unit-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('generated-original-unit-'));
    await rm(directory, { recursive: true, force: true });
  });
  const bytes = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ddd' } }).png().toBuffer();
  const assets = createSourceOriginalAssetStore({ assetDirectory: path.join(directory, 'pixels') });
  const bindings = path.join(directory, 'bindings');
  const store = createGeneratedOriginalStore({ directory: bindings, assetStore: assets });
  const meta = { id, model: 'cogview-3-flash', storage: 'blob', sanitizationVersion: GENERATED_IMAGE_SANITIZATION_VERSION,
    pixelsPreserved: true, watermarkCropped: false, qualityVerified: true, sourceUrl: 'PRIVATE_URL_MUST_NOT_BE_RETAINED',
    apiKey: 'PRIVATE_KEY_MUST_NOT_BE_RETAINED', prompt,
    providerReceipt: { requestedModel: 'cogview-3-flash', requestedSize: '1024x1024', requestedQuality: 'standard',
      promptSha256: sha(prompt), pixelSha256: sha(bytes) } };
  return { directory, bytes, assets, bindings, store, meta };
}

test('prune后实际生成图reader从id绑定读原字节，默认与localOnly均不补下载', async t => {
  const f = await fixture(t); await f.store.retain({ id, buffer: f.bytes, meta: f.meta });
  let cachedReads = 0, downloads = 0;
  const dependencies = { readRetainedOriginal: (...args) => f.store.read(...args),
    readMetadata: async () => { cachedReads++; return null; },
    readBlob: async () => assert.fail('both pruned cache files are absent'),
    materialize: async () => { downloads++; assert.fail('delivery must not download'); } };
  for (const options of [{}, { localOnly: true }]) {
    const asset = await readGeneratedImageAsset(id, options, dependencies);
    assert.deepEqual(asset?.buffer, f.bytes);
  }
  assert.equal(cachedReads, 0); assert.equal(downloads, 0);
});

test('缓存元数据已清理但id原件仍在时不得重新请求图片或覆盖原件', async t => {
  const f = await fixture(t); await f.store.retain({ id, buffer: f.bytes, meta: f.meta });
  let requests = 0;
  const generate = createCogViewAssetGenerator({ initializeCache: async () => {},
    readRetainedOriginal: (...args) => f.store.read(...args), readMetadata: async () => null,
    requestImage: async () => { requests++; throw new Error('offline provider must not run'); },
    readBlob: async () => assert.fail('pruned cache cannot be read'),
    storeAsset: async () => assert.fail('immutable retained original cannot be rewritten') });
  const asset = await generate({ assetId: id, prompt, caption: 'fixture' });
  assert.equal(asset.id, id); assert.equal(requests, 0);
  assert.deepEqual((await f.store.read(id)).buffer, f.bytes);
});

test('新生成与持久读取保持同一个本地图片身份，不因丢掉提供商URL变成另一张图', async t => {
  const f = await fixture(t); let requests = 0;
  const generate = createCogViewAssetGenerator({ initializeCache: async () => {},
    readRetainedOriginal: (...args) => f.store.read(...args), readMetadata: async () => null,
    requestImage: async () => { requests++; return { sourceUrl: 'https://provider.invalid/private-original.png',
      buffer: f.bytes, contentType: 'image/png', providerReceipt: f.meta.providerReceipt }; },
    storeAsset: async (assetId, buffer, meta) => f.store.retain({ id: assetId, buffer, meta }),
  });
  const first = await generate({ assetId: id, prompt, caption: 'fixture' });
  const retained = await generate({ assetId: id, prompt, caption: 'fixture' });
  assert.deepEqual(first, retained);
  assert.equal(first.rawUrl, `/api/images/generated/${id}`);
  assert.equal(requests, 1);
});

test('id冲突、已有坏SHA或坏映射一律拒绝且不覆盖首份原件', async t => {
  const f = await fixture(t); await f.store.retain({ id, buffer: f.bytes, meta: f.meta });
  const original = await readFile(path.join(f.bindings, `${id}.json`));
  const changed = await sharp(f.bytes).negate().png().toBuffer();
  await assert.rejects(f.store.retain({ id, buffer: changed, meta: { ...f.meta,
    providerReceipt: { ...f.meta.providerReceipt, pixelSha256: sha(changed) } } }), { reason: 'original_binding_conflict' });
  assert.deepEqual(await readFile(path.join(f.bindings, `${id}.json`)), original);
  await writeFile(path.join(f.directory, 'pixels', `${sha(f.bytes)}.img`), changed);
  await assert.rejects(f.store.read(id));
  const dependencies = { readRetainedOriginal: (...args) => f.store.read(...args),
    readMetadata: async () => assert.fail('bad bound pixels must not fall back to mutable metadata'),
    materialize: async () => assert.fail('bad bound pixels must not download a replacement') };
  await assert.rejects(readGeneratedImageAsset(id, {}, dependencies));
  await writeFile(path.join(f.bindings, `${id}.json`), '{}');
  await assert.rejects(f.store.read(id), { reason: 'original_binding_corrupt' });
  await assert.rejects(readGeneratedImageAsset(id, {}, dependencies), { reason: 'original_binding_corrupt' });
});

test('保全不是新批准，不保存私有URL/提示/密钥，不为旧资产补提供商凭据', async t => {
  const f = await fixture(t);
  const legacy = { id, storage: 'blob', prompt, qualityVerified: true, apiKey: 'PRIVATE', sourceUrl: 'PRIVATE' };
  const saved = await f.store.retain({ id, buffer: f.bytes, meta: legacy });
  assert.equal(saved.grantsQualityApproval, false);
  const raw = await readFile(path.join(f.bindings, `${id}.json`), 'utf8');
  assert.doesNotMatch(raw, /PRIVATE|qualityVerified|providerReceipt|离线原字节/u);
  const asset = await f.store.read(id);
  assert.equal(asset.meta.providerReceipt, undefined); assert.equal(asset.grantsQualityApproval, false);
  assert.deepEqual(asset.buffer, f.bytes);
});

test('原件保存失败不得发布id映射，非法id不读目录', async t => {
  const f = await fixture(t);
  const failed = createGeneratedOriginalStore({ directory: f.bindings, assetStore: {
    store: async () => { throw new Error('synthetic storage failure'); }, read: async () => assert.fail('no original') } });
  await assert.rejects(failed.retain({ id, buffer: f.bytes, meta: f.meta }), /storage failure/u);
  assert.equal(await failed.readBinding(id), null); assert.equal(await failed.read('../escape'), null);
});

test('实际pruner只在原件及id绑定成功后删除临时缓存，删除后原reader仍是相同字节', async t => {
  const f = await fixture(t), cacheDirectory = path.join(f.directory, 'cache');
  await mkdir(cacheDirectory);
  await writeFile(path.join(cacheDirectory, `${id}.img`), f.bytes);
  await writeFile(path.join(cacheDirectory, `${id}.json`), JSON.stringify(f.meta));
  const prune = createCogViewCachePruner({ cacheDirectory, maxAssets: 0, maxBytes: 0,
    preserveOriginal: assetId => preserveCachedGeneratedOriginal(assetId, { cacheDirectory, originalStore: f.store }) });
  await prune(); assert.deepEqual(await readdir(cacheDirectory), []);
  const restored = await readGeneratedImageAsset(id, { localOnly: true }, {
    readRetainedOriginal: (...args) => f.store.read(...args),
    readMetadata: async () => assert.fail('pruned metadata must not be needed'),
    materialize: async () => assert.fail('GET must not download'),
  });
  assert.deepEqual(restored.buffer, f.bytes);
});

test('实际pruner归档失败不得删除json或img，也不伪称清理成功', async t => {
  const f = await fixture(t), cacheDirectory = path.join(f.directory, 'cache');
  await mkdir(cacheDirectory);
  const metadata = JSON.stringify(f.meta);
  await writeFile(path.join(cacheDirectory, `${id}.img`), f.bytes);
  await writeFile(path.join(cacheDirectory, `${id}.json`), metadata);
  const prune = createCogViewCachePruner({ cacheDirectory, maxAssets: 0, maxBytes: 0,
    preserveOriginal: async () => { throw new Error('synthetic archive unavailable'); } });
  await assert.rejects(prune(), /archive unavailable/u);
  assert.deepEqual(await readFile(path.join(cacheDirectory, `${id}.img`)), f.bytes);
  assert.equal(await readFile(path.join(cacheDirectory, `${id}.json`), 'utf8'), metadata);
});

test('两个独立store并发提交不同原件只能有一个id绑定，不能覆盖或留下半份索引', async t => {
  const f = await fixture(t), changed = await sharp(f.bytes).negate().png().toBuffer();
  let arrivals = 0, release;
  const ready = new Promise(resolve => { release = resolve; });
  const commitFile = async (from, to) => { if (++arrivals === 2) release(); await ready; await link(from, to); };
  const left = createGeneratedOriginalStore({ directory: f.bindings, assetStore: f.assets, commitFile });
  const right = createGeneratedOriginalStore({ directory: f.bindings, assetStore: f.assets, commitFile });
  const results = await Promise.allSettled([
    left.retain({ id, buffer: f.bytes, meta: f.meta }),
    right.retain({ id, buffer: changed, meta: { ...f.meta,
      providerReceipt: { ...f.meta.providerReceipt, pixelSha256: sha(changed) } } }),
  ]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  const rejected = results.find(item => item.status === 'rejected');
  assert.equal(rejected.reason.reason, 'original_binding_conflict');
  const winner = results.find(item => item.status === 'fulfilled').value;
  const restored = await f.store.read(id);
  assert.equal(sha(restored.buffer), winner.assetHash);
  assert.deepEqual(await readdir(f.bindings), [`${id}.json`]);
  assert.equal(restored.grantsQualityApproval, false);
});

test('提供商原SHA不匹配时不得发布绑定，也不能借归档把错图改成原图', async t => {
  const f = await fixture(t);
  await assert.rejects(f.store.retain({ id, buffer: f.bytes, meta: { ...f.meta,
    providerReceipt: { ...f.meta.providerReceipt, pixelSha256: '0'.repeat(64) } } }),
  { reason: 'original_binding_hash_mismatch' });
  assert.equal(await f.store.readBinding(id), null);
});
