import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import sharp from 'sharp';
import { cachedOriginalInventory, parsePreservationArguments, preserveOriginalInventory,
  PRESERVATION_CASE } from '../scripts/preserve-generated-originals.js';
import { createGeneratedOriginalStore } from '../server/images/generated-original-store.js';
import { createSourceOriginalAssetStore } from '../server/source-original-assets.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const missingOk = async filename => readFile(filename).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'generated-preservation-unit-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('generated-preservation-unit-'));
    await rm(directory, { recursive: true, force: true });
  });
  const cache = path.join(directory, 'cache'); await mkdir(cache);
  const store = createGeneratedOriginalStore({ directory: path.join(directory, 'bindings'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(directory, 'pixels') }) });
  const bytes = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ddd' } }).png().toBuffer();
  return { directory, cache, store, bytes };
}

test('保全CLI默认仅盘点，0HTTP、不创建或改写真实一次性标记', async () => {
  const filename = path.join(root, 'artifacts/cache-preservation', PRESERVATION_CASE, 'once.json');
  const before = await missingOk(filename);
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(?:PATH|SystemRoot|WINDIR|TEMP|TMP)$/iu.test(name)));
  const report = JSON.parse(execFileSync(process.execPath, ['scripts/preserve-generated-originals.js'], {
    cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 10000,
  }));
  assert.equal(report.defaultOffline, true); assert.equal(report.preservationExecuted, false);
  assert.equal(report.networkCalls, 0); assert.equal(report.qualityApprovalsWritten, 0);
  assert.deepEqual(await missingOk(filename), before);
});

test('真实保全需精确显式参数，旧case、重复参数、任意路径或伪live都拒绝', () => {
  assert.deepEqual(parsePreservationArguments([]), { preserve: false });
  assert.deepEqual(parsePreservationArguments([`--case=${PRESERVATION_CASE}`]), { preserve: false });
  assert.deepEqual(parsePreservationArguments(['--preserve', `--case=${PRESERVATION_CASE}`]), { preserve: true });
  for (const args of [['--preserve'], ['--preserve', '--case=focused-illustrated-v42-20261030'],
    ['--preserve', '--preserve'], ['--live'], ['--directory=C:/'], ['--case=anything']]) {
    assert.throws(() => parsePreservationArguments(args));
  }
});

test('临时夹具实际保全原字节且不删缓存、不补旧提供商凭据或质量批准', async t => {
  const f = await fixture(t), id = 'a'.repeat(40);
  const metadata = JSON.stringify({ id, storage: 'blob', qualityVerified: true, prompt: 'must-not-copy', apiKey: 'must-not-copy' });
  await writeFile(path.join(f.cache, `${id}.img`), f.bytes);
  await writeFile(path.join(f.cache, `${id}.json`), metadata);
  await writeFile(path.join(f.cache, 'not-an-asset.txt'), 'not part of this inventory');
  const seen = [];
  const report = await preserveOriginalInventory({ directory: f.cache, store: f.store, onItem: item => seen.push(item) });
  assert.equal(report.passed, true); assert.equal(report.preserved, 1); assert.equal(seen.length, 1);
  assert.equal(report.imageGenerationCalls, 0); assert.equal(report.visionCalls, 0); assert.equal(report.sourceHttp, 0);
  assert.equal(report.cacheFilesDeleted, 0); assert.equal(report.qualityApprovalsWritten, 0);
  assert.deepEqual(await readFile(path.join(f.cache, `${id}.img`)), f.bytes);
  assert.equal(await readFile(path.join(f.cache, `${id}.json`), 'utf8'), metadata);
  const saved = await f.store.read(id);
  assert.equal(sha(saved.buffer), sha(f.bytes)); assert.equal(saved.meta.providerReceipt, undefined);
  assert.equal(saved.grantsQualityApproval, false);
  assert.equal((await cachedOriginalInventory(f.cache)).length, 1);
});

test('缺pair或存储故障留下完整原缓存，保全结果明确失败不假报通过', async t => {
  const f = await fixture(t), id = 'b'.repeat(40), incomplete = 'c'.repeat(40);
  const metadata = JSON.stringify({ id, storage: 'blob' });
  await writeFile(path.join(f.cache, `${id}.img`), f.bytes);
  await writeFile(path.join(f.cache, `${id}.json`), metadata);
  await writeFile(path.join(f.cache, `${incomplete}.img`), f.bytes);
  let stores = 0;
  const report = await preserveOriginalInventory({ directory: f.cache, store: {
    retain: async () => { stores++; throw new Error('synthetic archive failure'); },
  } });
  assert.equal(stores, 1); assert.equal(report.passed, false); assert.equal(report.preserved, 0);
  assert.equal(report.items.find(item => item.id === incomplete).code, 'PRESERVATION_PAIR_MISSING');
  assert.equal((await readdir(f.cache)).length, 3);
  assert.deepEqual(await readFile(path.join(f.cache, `${id}.img`)), f.bytes);
  assert.equal(await readFile(path.join(f.cache, `${id}.json`), 'utf8'), metadata);
});
