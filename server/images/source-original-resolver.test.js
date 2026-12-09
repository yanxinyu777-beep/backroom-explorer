import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm, mkdir } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { collectSourceOriginalReferences, commonsFilePage, parseCommonsOriginalResponse,
  assertOriginalResolution, createSourceOriginalResolver } from './source-original-resolver.js';
import { collectSourceAssetCandidates, createSourceAssetAcquirer, publicArchiveImageUrl } from './source-asset-acquirer.js';
import { createSourceTransferBudget } from './source-transfer-budget.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { createRemoteImageDiskCache } from './remote-image-cache.js';
import { isOfficialCommonsOriginalUrl, isPublicCommonsOriginalTrackingQuery } from './source-host-policy.js';
import { primarySourceContentHash, createPrimarySourceArchive } from '../primary-source-archive.js';
import { runSourceAssetAcquisition } from '../../scripts/acquire-source-assets.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fixtureDirectory = new URL('../../test/fixtures/source-original-resolution-v1/', import.meta.url);
const bytes = await readFile(new URL('fixture.json', fixtureDirectory));
const manifest = JSON.parse(await readFile(new URL('manifest.json', fixtureDirectory), 'utf8'));
assert.equal(digest(bytes), manifest.sha256);
const real = JSON.parse(bytes);
const reference = real.references[0];
const response = real.officialResponses[0];
const publicDns = async () => [{ address: '8.8.8.8', family: 4 }];
async function temp(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-original-resolution-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.match(path.basename(directory), /^backroom-original-resolution-test-/u);
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}
const archive = () => ({ entries: real.levels.map(({ level }) => ({ slug: level.slug, level: structuredClone(level) })) });
const jsonResponse = (data = response) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
function recalculate(value, idField) {
  const { [idField]: ignored, ...payload } = value;
  return { ...payload, [idField]: digest(JSON.stringify(payload)) };
}

test('固定真实来源页、官方JSON与两份原始图都维持捕获的原生尺寸及SHA', async () => {
  for (const { level, sourceHash } of real.levels) assert.equal(primarySourceContentHash(level), sourceHash);
  for (const item of real.images) {
    const buffer = await readFile(new URL(item.filename, fixtureDirectory));
    const metadata = await sharp(buffer).metadata();
    assert.equal(digest(buffer), item.assetHash); assert.equal(buffer.length, item.bytes);
    assert.equal(metadata.width, item.width); assert.equal(metadata.height, item.height);
    assert.ok(item.width >= 1024 && item.height >= 932);
  }
  assert.equal(real.syntheticImages, false); assert.equal(real.approvedForDisplay, false);
});

test('真实Commons File页面解析原文件与图像专属署名，保留官方公共query而非任意剥参', () => {
  const resolution = parseCommonsOriginalResponse(reference, response);
  assert.equal(resolution.resolutionId, real.resolutions[0].resolutionId);
  assert.equal(resolution.width, 3000); assert.equal(resolution.height, 2415);
  assert.equal(resolution.creator, 'Russell Lee'); assert.equal(resolution.license, 'Public domain');
  assert.match(resolution.sourceUrl, /utm_source=commons\.wikimedia\.org/u);
  assert.equal(resolution.permissionApprovalGranted, false); assert.equal(resolution.sceneApprovalGranted, false);
  assert.equal(publicArchiveImageUrl(resolution.sourceUrl), resolution.sourceUrl);
});

test('移动/桌面 Commons File 保留同一文件身份，异站同名/签名/重定向页不可猜成原图', () => {
  const mobile = commonsFilePage('https://commons.m.wikimedia.org/wiki/File:An_example.jpg');
  const desktop = commonsFilePage('https://commons.wikimedia.org/wiki/File:An_example.jpg');
  assert.equal(mobile.fileTitle, desktop.fileTitle); assert.equal(mobile.canonicalFilePage, desktop.canonicalFilePage);
  for (const url of ['https://backrooms.fandom.com/wiki/File:An_example.jpg', 'https://commons.wikimedia.org/wiki/User:Someone',
    'https://commons.wikimedia.org/wiki/File:An_example.jpg?token=secret', 'https://user:secret@commons.wikimedia.org/wiki/File:A.jpg',
    'http://commons.wikimedia.org/wiki/File:A.jpg', 'https://commons.wikimedia.org/wiki/File:A.jpg#fragment']) assert.equal(commonsFilePage(url), null);
});

test('归档原图链接补入候选，但 File/头像/许可证页面不当作图片且跨canon拒绝补充', () => {
  const original = archive(); const plan = collectSourceAssetCandidates({ archive: original, originalResolutions: real.resolutions });
  const acquired = plan.candidates.find((candidate) => candidate.originalSourceAttribution);
  assert.equal(acquired.sourceIdentity.canon, 'wikidot'); assert.equal(acquired.sourceIdentity.levelSlug, 'level-68');
  assert.equal(acquired.appearances[0].origin, 'retained-credit-page-original');
  assert.equal(acquired.originalSourceAttribution.referencePage, reference.sourcePage);
  const changed = archive(); changed.entries[0].level.sourceIdentity = { sourceId: 'fandom-zh', canon: 'fandom' };
  assert.equal(collectSourceOriginalReferences({ archive: changed }).length, 0);
  assert.throws(() => collectSourceAssetCandidates({ archive: changed, originalResolutions: real.resolutions }), /RESOLUTION_NOT_IN_ARCHIVE/u);
  const added = archive(); added.entries[0].level.loreSource.links.push({ text: '原文件', url: 'https://backrooms-wiki.wdfiles.com/local--files/level-68/new-original.png' });
  assert.ok(collectSourceAssetCandidates({ archive: added }).candidates.some((candidate) => candidate.appearances.some((appearance) => appearance.origin === 'lore-original-links')));
});

test('同编号同源页同图URL不能给另一canon或另一loreHash的候选捐赠Commons归因', () => {
  const multiple = archive();
  const foreign = structuredClone(multiple.entries[0]); foreign.level.sourceIdentity = { sourceId: 'fandom-zh', canon: 'fandom' };
  foreign.level.gallery = [{ url: real.resolutions[0].sourceUrl, caption: '另一宇宙的明确链接，仅测试隔离' }];
  multiple.entries.push(foreign);
  const revised = structuredClone(multiple.entries[0]);
  revised.level.loreSource.entries.push({ text: '另一归档版本边界测试', section: [] });
  revised.level.gallery = [{ url: real.resolutions[0].sourceUrl, caption: '另一源指纹的明确链接，仅测试隔离' }];
  multiple.entries.push(revised);
  const plan = collectSourceAssetCandidates({ archive: multiple, originalResolutions: real.resolutions });
  const sameUrl = plan.candidates.filter((item) => item.sourceUrl === real.resolutions[0].sourceUrl);
  assert.equal(sameUrl.length, 3);
  assert.equal(sameUrl.filter((item) => item.originalSourceAttribution).length, 1);
  assert.equal(sameUrl.find((item) => item.sourceIdentity.canon === 'fandom').originalSourceAttribution, undefined);
  assert.equal(sameUrl.find((item) => item.sourceIdentity.archiveHash !== reference.sourceIdentity.archiveHash
    && item.sourceIdentity.canon === 'wikidot').originalSourceAttribution, undefined);
  assert.equal(new Set(sameUrl.map((item) => item.candidateId)).size, 3);
  assert.ok(sameUrl.every((item) => item.credit.legalOrSceneApproval === false));
});

test('官方响应不能借正确文件标题批准另一文件、缩略图、签名查询或伪造旧receipt', () => {
  for (const change of [(info) => { info.url = info.url.replace('540498.jpg', 'different.jpg'); },
    (info) => { info.url = info.url.replace('/commons/5/5c/', '/commons/thumb/5/5c/'); },
    (info) => { info.url += '&token=secret'; }, (info) => { info.mime = 'text/html'; }]) {
    const invalid = structuredClone(response); change(Object.values(invalid.query.pages)[0].imageinfo[0]);
    assert.throws(() => parseCommonsOriginalResponse(reference, invalid), /METADATA_UNUSABLE/u);
  }
  const tampered = structuredClone(real.resolutions[0]); tampered.creator = 'Someone else';
  assert.throws(() => assertOriginalResolution(tampered, reference), /RESOLUTION_INVALID/u);
});

test('公共utm例外只限明确官方原图三个固定键，重复键/签名/别的站和缩略路径拒绝', () => {
  const url = real.resolutions[0].sourceUrl;
  for (const value of [url + '&utm_content=original', url.replace('imageinfo', 'signed'), url + '&signature=secret',
    url.replace('upload.wikimedia.org', 'images.unsplash.com'), url.replace('/commons/5/5c/', '/commons/thumb/5/5c/')]) {
    assert.equal(publicArchiveImageUrl(value), null, value);
  }
});

test('官方query例外要求exact原文件hash路径、HTTPS和三个键值，不容API/任意子路径或编码分隔符', () => {
  const original = real.resolutions[0].sourceUrl;
  assert.equal(isOfficialCommonsOriginalUrl(new URL(original)), true);
  assert.equal(isPublicCommonsOriginalTrackingQuery(new URL(original)), true);
  for (const value of [original.replace('/commons/5/5c/', '/commons/anything/'),
    original.replace('/commons/5/5c/', '/commons/5/6c/'), original.replace('/commons/5/5c/', '/commons/5/5c/extra/'),
    original.replace('/commons/5/5c/', '/commons/archive/5/5c/'),
    original.replace('540498.jpg', '540498%2Fextra.jpg'), original.replace('540498.jpg', '540498%5Cextra.jpg'),
    original.replace('540498.jpg', '540498%00.jpg'), original.replace('https:', 'http:'),
    original.replace('upload.wikimedia.org', 'upload.wikimedia.org:8443'),
    original.replace('https://', 'https://user:password@'), original + '#fragment']) {
    assert.equal(isOfficialCommonsOriginalUrl(new URL(value)), false, value);
    assert.equal(isPublicCommonsOriginalTrackingQuery(new URL(value)), false, value);
    assert.equal(publicArchiveImageUrl(value), null, value);
    const invalid = structuredClone(response); Object.values(invalid.query.pages)[0].imageinfo[0].url = value;
    assert.throws(() => parseCommonsOriginalResponse(reference, invalid), /METADATA_UNUSABLE/u);
  }
  for (const value of [original.replace('utm_source=commons.wikimedia.org', 'utm_source=another.example'),
    original.replace('utm_content=original', 'utm_content=thumbnail'), original + '&utm_campaign=imageinfo',
    original + '&token=secret']) assert.equal(isPublicCommonsOriginalTrackingQuery(new URL(value)), false, value);
});

test('归因的完整identity/file/metadata约束不能靠重算普通checksum跨canon、源SHA、层级或版本', () => {
  for (const edit of [(item) => { item.sourceIdentity.canon = 'fandom'; },
    (item) => { item.sourceIdentity.sourceId = 'fandom-zh'; },
    (item) => { item.sourceIdentity.levelSlug = 'level-37'; },
    (item) => { item.sourceIdentity.archiveVersion = 'other-version'; },
    (item) => { item.sourceIdentity.archiveHash = 'a'.repeat(64); },
    (item) => { item.sourceIdentity.sourcePage = 'https://backrooms-wiki-cn.wikidot.com/level-37'; },
    (item) => { item.sourceIdentity.extraAuthority = 'approved'; },
    (item) => { item.canonicalFilePage = item.canonicalFilePage.replace('540498', 'other'); },
    (item) => { item.referencePage = item.referencePage.replace('540498', 'other'); },
    (item) => { item.fileTitle = 'File:Other.jpg'; }, (item) => { item.apiTitle = 'File:Other.jpg'; },
    (item) => { item.apiPageId = 0; }, (item) => { item.width = -1; },
    (item) => { item.contentType = ''; }, (item) => { item.originalFileReturnedBySite = false; }]) {
    const changed = structuredClone(real.resolutions[0]); edit(changed);
    assert.throws(() => assertOriginalResolution(recalculate(changed, 'resolutionId'), reference), /RESOLUTION_INVALID/u);
  }
  for (const edit of [(item) => { item.sourceIdentity.canon = 'fandom'; },
    (item) => { item.sourceIdentity.levelSlug = 'level-37'; },
    (item) => { item.sourceIdentity.archiveHash = ''; },
    (item) => { item.canonicalFilePage = 'https://commons.wikimedia.org/wiki/File:Other.jpg'; },
    (item) => { item.linkIndex = -1; }, (item) => { item.linkDigest = 'not-a-sha'; }]) {
    const changed = structuredClone(reference); edit(changed);
    assert.throws(() => parseCommonsOriginalResponse(recalculate(changed, 'referenceId'), response), /REFERENCE_INVALID/u);
  }
  const missingMime = structuredClone(response); delete Object.values(missingMime.query.pages)[0].imageinfo[0].mime;
  assert.throws(() => parseCommonsOriginalResponse(reference, missingMime), /METADATA_UNUSABLE/u);
  assert.equal(commonsFilePage('https://commons.wikimedia.org/wiki/File:'), null);
});

test('复制旧metadata到另一源指纹的缓存键必须拒绝，损坏不自动请求替代或借用审批', async (t) => {
  const directory = await temp(t);
  const changed = archive(); changed.entries[0].level.loreSource.entries.push({ text: '离线身份边界变更测试', section: [] });
  const currentReference = collectSourceOriginalReferences({ archive: changed }).find((item) => item.fileTitle === reference.fileTitle);
  assert.notEqual(currentReference.sourceIdentity.archiveHash, reference.sourceIdentity.archiveHash);
  assert.notEqual(currentReference.referenceId, reference.referenceId);
  const receipt = { version: real.resolutions[0].version, resolution: real.resolutions[0], response };
  await writeFile(path.join(directory, `${currentReference.referenceId}.json`), JSON.stringify(receipt));
  const resolver = createSourceOriginalResolver({ cacheDirectory: directory,
    fetchImpl: async () => assert.fail('copied source metadata must not cause a fetch') });
  const rejected = await resolver.resolve({ references: [currentReference], live: true });
  assert.equal(rejected.report.networkCalls, 0); assert.equal(rejected.resolutions.length, 0);
  assert.equal(rejected.report.results[0].reason, 'SOURCE_ORIGINAL_RESOLUTION_INVALID');
  assert.equal(rejected.report.approvalGranted, false);
  assert.throws(() => collectSourceAssetCandidates({ archive: changed, originalResolutions: real.resolutions }), /RESOLUTION_NOT_IN_ARCHIVE/u);
  // A raw byte snapshot is shareable; its old canon/permission/scene approval
  // is not. Reference/file/complete source hash are revalidated separately.
  const wrongCanon = structuredClone(real.resolutions[0]); wrongCanon.sourceIdentity.canon = 'fandom';
  await writeFile(path.join(directory, `${reference.referenceId}.json`), JSON.stringify({ ...receipt,
    resolution: recalculate(wrongCanon, 'resolutionId') }));
  const crossCanon = await resolver.resolve({ references: [reference], live: true });
  assert.equal(crossCanon.resolutions.length, 0); assert.equal(crossCanon.report.networkCalls, 0);
  assert.equal(crossCanon.report.results[0].reason, 'SOURCE_ORIGINAL_RESOLUTION_INVALID');
});

test('真实官方metadata首次只读解析与重启离线复用；响应hash或JSON损坏不请求替补', async (t) => {
  const directory = await temp(t); let calls = 0;
  const one = createSourceOriginalResolver({ cacheDirectory: directory, lookupImpl: publicDns,
    fetchImpl: async (url, options) => { calls++; assert.equal(options.redirect, 'manual'); assert.equal(options.method, 'GET');
      assert.equal(url.hostname, 'commons.wikimedia.org'); assert.equal(url.searchParams.get('iiprop'), 'url|size|mime|extmetadata'); return jsonResponse(); } });
  assert.equal((await one.resolve({ references: [reference], live: true })).resolutions.length, 1);
  const noNetwork = createSourceOriginalResolver({ cacheDirectory: directory, fetchImpl: async () => assert.fail('offline cache hit must not fetch') });
  assert.equal((await noNetwork.resolve({ references: [reference] })).resolutions[0].resolutionId, real.resolutions[0].resolutionId);
  const file = path.join(directory, `${reference.referenceId}.json`);
  await writeFile(file, '{invalid-json');
  const broken = await one.resolve({ references: [reference], live: true });
  assert.equal(broken.resolutions.length, 0); assert.equal(broken.report.results[0].reason, 'SOURCE_ORIGINAL_CACHE_CORRUPT');
  assert.equal(calls, 1); assert.equal(broken.report.approvalGranted, false);
});

test('metadata private DNS、非JSON、302、错文件均不会产生原图或质量批准', async (t) => {
  let calls = 0;
  const privateResolver = createSourceOriginalResolver({ cacheDirectory: await temp(t), lookupImpl: async () => [{ address: '::ffff:127.0.0.1', family: 6 }],
    fetchImpl: async () => { calls++; assert.fail('private DNS must not fetch'); } });
  assert.equal((await privateResolver.resolve({ references: [reference], live: true })).report.results[0].reason, 'SOURCE_ORIGINAL_PRIVATE_HOST');
  for (const fetchImpl of [async () => new Response('<html>wrong</html>', { headers: { 'content-type': 'text/html' } }),
    async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }),
    async () => jsonResponse({ query: { pages: { 1: { title: 'File:Wrong.jpg' } } } })]) {
    const resolver = createSourceOriginalResolver({ cacheDirectory: await temp(t), lookupImpl: publicDns, fetchImpl });
    const result = await resolver.resolve({ references: [reference], live: true });
    assert.equal(result.resolutions.length, 0); assert.equal(result.report.approvalGranted, false);
  }
  assert.equal(calls, 0);
});

test('metadata过期/取消包括DNS和已给200但停住的响应体，0额度不打开新请求', async (t) => {
  const stalled = createSourceOriginalResolver({ cacheDirectory: await temp(t), timeoutMs: 20, lookupImpl: publicDns,
    fetchImpl: async () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } }) });
  const start = performance.now(); const result = await stalled.resolve({ references: [reference], live: true });
  assert.ok(performance.now() - start < 500); assert.equal(result.report.results[0].reason, 'SOURCE_ORIGINAL_TIMEOUT');
  const zero = createSourceOriginalResolver({ cacheDirectory: await temp(t), maxReferences: 0,
    fetchImpl: async () => assert.fail('zero reference allowance must not fetch') });
  assert.equal((await zero.resolve({ references: [reference], live: true })).report.networkCalls, 0);
});

test('metadata原图像素尺寸/bytes不符不能经共享缓存改写MIME而批准；真实图离线保存不变', async (t) => {
  const directory = await temp(t); const plan = collectSourceAssetCandidates({ archive: archive(), originalResolutions: real.resolutions });
  const candidate = plan.candidates.find((item) => item.originalSourceAttribution);
  const buffer = await readFile(new URL('commons-theater-original.img', fixtureDirectory));
  const sourceDirectory = path.join(directory, 'remote');
  const cache = createRemoteImageDiskCache({ directory: sourceDirectory, validateSourceUrl: (url) => assert.equal(publicArchiveImageUrl(url), url) });
  await cache.write(candidate.sourceUrl, { buffer, contentType: 'image/jpeg', sourceUrl: candidate.sourceUrl });
  const store = createSourceOriginalAssetStore({ assetDirectory: path.join(directory, 'originals') });
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: sourceDirectory, originalAssetStore: store,
    networkFetch: async () => assert.fail('actual cached fixture must not fetch') });
  const retained = await acquirer.acquire({ candidates: [candidate] });
  assert.deepEqual(retained.assets[0].buffer, buffer); assert.equal(retained.report.networkCalls, 0);
  assert.equal(retained.report.results[0].width, 3000); assert.equal(retained.report.approvalGranted, false);
  const info = structuredClone(response); Object.values(info.query.pages)[0].imageinfo[0].size++;
  const mismatch = collectSourceAssetCandidates({ archive: archive(), originalResolutions: [parseCommonsOriginalResponse(reference, info)] }).candidates.find((item) => item.originalSourceAttribution);
  const rejected = await acquirer.acquire({ candidates: [mismatch] });
  assert.equal(rejected.report.results[0].reason, 'official-original-metadata-pixel-mismatch'); assert.equal(rejected.assets.length, 0);
});

test('共享GET/字节总账同时覆盖metadata/图片，响应超限或剩余零不补默认额度', async () => {
  let requests = 0;
  const budget = createSourceTransferBudget({ maxRequests: 2, maxBytes: 10, maxResponseBytes: 6,
    fetchImpl: async () => { requests++; return new Response('12345'); } });
  const options = { method: 'GET', redirect: 'manual' };
  assert.equal(await (await budget.fetch('https://commons.wikimedia.org/w/api.php', options)).text(), '12345');
  assert.equal(await (await budget.fetch('https://upload.wikimedia.org/picture', options)).text(), '12345');
  await assert.rejects(budget.fetch('https://upload.wikimedia.org/picture', options), /BUDGET_EXHAUSTED/u);
  assert.equal(requests, 2); assert.equal(budget.snapshot().receivedBytes, 10);
  const zero = createSourceTransferBudget({ maxRequests: 0, fetchImpl: async () => assert.fail('zero must not fetch') });
  await assert.rejects(zero.fetch('https://commons.wikimedia.org/w/api.php', options), /BUDGET_EXHAUSTED/u);
  const tooLarge = createSourceTransferBudget({ maxRequests: 1, maxBytes: 10, maxResponseBytes: 5,
    fetchImpl: async () => new Response('123456', { headers: { 'content-length': '6' } }) });
  await assert.rejects(tooLarge.fetch('https://upload.wikimedia.org/picture', options), /RESPONSE_TOO_LARGE/u);
  assert.equal(tooLarge.snapshot().requests, 1); assert.equal(tooLarge.snapshot().receivedBytes, 0);
});

test('无Content-Length的超限chunk仍记真实接收字节，不能变成隐藏流量或回赠下一请求预算', async () => {
  let calls = 0;
  const budget = createSourceTransferBudget({ maxRequests: 2, maxBytes: 5, maxResponseBytes: 5,
    fetchImpl: async () => { calls++; return new Response('123456'); } });
  const options = { method: 'GET', redirect: 'manual' };
  await assert.rejects((await budget.fetch('https://commons.wikimedia.org/w/api.php', options)).text(), /RESPONSE_TOO_LARGE/u);
  assert.equal(budget.snapshot().receivedBytes, 6);
  assert.equal(budget.snapshot().receipts[0].receivedBytes, 6);
  assert.equal(budget.snapshot().receipts[0].stopped, 'stream-byte-budget');
  await assert.rejects(budget.fetch('https://commons.wikimedia.org/w/api.php', options), /BUDGET_EXHAUSTED/u);
  assert.equal(calls, 1);
});

test('acquirer按调用方5MB更低上限检查实际bytes，不回填10MB，不改原三图底线', async (t) => {
  const directory = await temp(t); const image = real.images[0];
  const plan = collectSourceAssetCandidates({ archive: archive(), originalResolutions: real.resolutions });
  const candidate = plan.candidates.find((item) => item.originalSourceAttribution);
  const buffer = await readFile(new URL(image.filename, fixtureDirectory));
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: path.join(directory, 'images'), maxBytes: buffer.length - 1,
    imageLoader: async (url, timeout, attempts, options) => { assert.equal(options.maxBytes, buffer.length - 1);
      return { buffer, contentType: 'image/jpeg', sourceUrl: url }; } });
  const rejected = await acquirer.acquire({ candidates: [candidate], live: true });
  assert.equal(rejected.report.results[0].reason, 'response-exceeds-byte-limit'); assert.equal(rejected.assets.length, 0);
  assert.equal(rejected.report.limits.maxBytesPerAsset, buffer.length - 1);
  assert.equal(rejected.report.sameSceneThreeViewSetsProved, 0);
});

test('正常采集CLI从永久主源而非已淘汰/伪同号热缓存读取，metadata默认离线', async (t) => {
  const directory = await temp(t);
  const primary = createPrimarySourceArchive({ directory: path.join(directory, 'data/primary-source-archive-v1') });
  await primary.put(real.levels[0].level);
  await mkdir(path.join(directory, '.cache'), { recursive: true });
  await writeFile(path.join(directory, '.cache/verified-levels-v1.json'), '{invalid-and-not-a-source}');
  const { report } = await runSourceAssetAcquisition({ projectRoot: directory, live: false, levelSlug: 'level-68' });
  assert.equal(report.archiveLevelCount, 1); assert.equal(report.originalReferenceCount, 1);
  assert.equal(report.networkCalls, 0); assert.equal(report.originalMetadataNetworkCalls, 0);
  assert.equal(report.results[0].sourceIdentity.canon, 'wikidot');
  assert.equal(report.approvalGranted, false); assert.equal(report.playerSaveReadOrChanged, false);
});
