import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { LORE_SOURCE_VERSION } from '../lore-source.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { collectSourceAssetCandidates, publicArchiveImageUrl } from './source-asset-acquirer.js';
import { createRemoteImageDiskCache } from './remote-image-cache.js';
import { collectSourceOriginalReferences } from './source-original-resolver.js';
import { createSourceSceneCandidateAdapter, readRetainedImageCredits,
  SOURCE_SCENE_CANDIDATE_VERSION } from './source-scene-candidates.js';
import { buildSceneImages, loadSceneImageOriginal, reviewCompletedSceneImages } from '../backrooms.js';
import { verifyImageCandidates } from './verified-candidates.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fixtureDirectory = new URL('../../test/fixtures/source-original-resolution-v1/', import.meta.url);
const real = JSON.parse(await readFile(new URL('fixture.json', fixtureDirectory), 'utf8'));
const poolCredit = JSON.parse(await readFile(new URL('../../data/source-image-credits-v1/wikidot-level-37-image-credit.json', import.meta.url), 'utf8'));
const realLevel = (slug) => structuredClone(real.levels.find((entry) => entry.level.slug === slug).level);

async function setup(t, credits = []) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-scene-source-test-'));
  t.after(async () => {
    const target = path.resolve(directory);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.match(path.basename(target), /^backroom-scene-source-test-/u);
    await rm(target, { recursive: true, force: true });
  });
  const metadataCacheDirectory = path.join(directory, 'metadata');
  const sourceCacheDirectory = path.join(directory, 'sources');
  const originalAssetStore = createSourceOriginalAssetStore({ assetDirectory: path.join(directory, 'originals') });
  await mkdir(metadataCacheDirectory);
  const cache = createRemoteImageDiskCache({ directory: sourceCacheDirectory,
    validateSourceUrl: (url) => assert.equal(publicArchiveImageUrl(url), url) });
  const adapter = createSourceSceneCandidateAdapter({ metadataCacheDirectory, sourceCacheDirectory,
    originalAssetStore, readCredits: async () => credits });
  return { directory, metadataCacheDirectory, originalAssetStore, cache, adapter };
}
async function storeRealOriginal({ cache }, index) {
  const image = real.images[index];
  const buffer = await readFile(new URL(image.filename, fixtureDirectory));
  await cache.write(image.originalUrl, { buffer, sourceUrl: image.originalUrl, contentType: 'image/jpeg' });
  return buffer;
}

test('真实池室原图从当前来源缓存进入可审候选，SHA/专属署名保留而展示批准不继承', async (t) => {
  const state = await setup(t, [poolCredit]);
  const buffer = await storeRealOriginal(state, 1);
  const level = realLevel('level-37'); const before = JSON.stringify(level);
  const prepared = await state.adapter.prepare(level);
  assert.equal(prepared.candidates.length, 1);
  const image = prepared.candidates[0];
  assert.equal(image.sourceCandidateVersion, SOURCE_SCENE_CANDIDATE_VERSION);
  assert.equal(image.assetHash, real.images[1].assetHash);
  assert.equal(image.url, `/api/images/source/${real.images[1].assetHash}`);
  assert.equal(image.width, 1748); assert.equal(image.height, 2185);
  assert.equal(image.credit.imageLicenseEvidenceRetained, true);
  assert.equal(image.credit.creator, 'u/AnarkyMusic');
  assert.equal(image.credit.legalOrSceneApproval, false);
  assert.equal(image.qualityVerified, false); assert.equal(image.semanticReviewRequired, true);
  assert.equal(image.sourceAcquisition.approvalGranted, false);
  assert.equal(image.sourceAcquisition.finalTextReviewed, false);
  assert.deepEqual((await prepared.loadAsset(image)).buffer, buffer);
  assert.equal(prepared.report.sourceHttpCalls, 0); assert.equal(prepared.report.modelHttpCalls, 0);
  assert.equal(prepared.report.randomPoolChanged, false); assert.equal(prepared.report.playerSaveReadOrChanged, false);
  assert.equal(JSON.stringify(level), before);
});

test('真实三张桥景原件只靠当前逐文件授权表进入候选，不需要人工manifest或新HTTP', async t => {
  const fixtureRoot = new URL('../../test/fixtures/source-credit-table-v1/', import.meta.url);
  const fixture = JSON.parse(await readFile(new URL('fixture.json', fixtureRoot), 'utf8'));
  const sourceRoot = new URL(`../../data/primary-source-archive-v1/${fixture.sourceIdentity.levelSlug}/`, import.meta.url);
  const document = JSON.parse(await readFile(new URL(`${fixture.primarySourceHash}.json`, sourceRoot), 'utf8'));
  const level = document.level; const before = JSON.stringify(level);
  const state = await setup(t); // Deliberately NO caller credit manifest.
  for (const image of fixture.images) {
    const buffer = await readFile(new URL(image.filename, fixtureRoot));
    assert.equal(digest(buffer), image.sha256); assert.equal(buffer.length, image.bytes);
    await state.cache.write(image.url, { buffer, sourceUrl: image.url, contentType: 'image/jpeg' });
  }
  const prepared = await state.adapter.prepare(level);
  assert.equal(prepared.candidates.length, 3);
  for (const image of prepared.candidates) {
    const expected = fixture.images.find(item => item.sha256 === image.assetHash); assert.ok(expected);
    assert.deepEqual(image.sourceIdentity, fixture.sourceIdentity);
    assert.equal(image.width, expected.width); assert.equal(image.height, expected.height);
    assert.equal(image.credit.creator, fixture.creator); assert.equal(image.credit.license, fixture.license);
    assert.equal(image.credit.sourceStatementRef.field, 'loreSource.license');
    assert.equal(image.qualityVerified, false); assert.equal(image.semanticReviewRequired, true);
    assert.equal(digest((await prepared.loadAsset(image)).buffer), expected.sha256);
  }
  assert.equal(prepared.report.sourceHttpCalls, 0); assert.equal(prepared.report.modelHttpCalls, 0);
  assert.equal(prepared.report.sameSceneThreeViewsProved, false);
  assert.equal(JSON.stringify(level), before);
});

test('真实Commons原文件声明许可与全归因可离线解析，但无专属许可材料保持诊断隔离', async (t) => {
  const state = await setup(t);
  await storeRealOriginal(state, 0);
  const resolution = real.resolutions[0];
  await writeFile(path.join(state.metadataCacheDirectory, `${resolution.referenceId}.json`), JSON.stringify({
    version: resolution.version, resolution, response: real.officialResponses[0] }));
  const prepared = await state.adapter.prepare(realLevel('level-68'));
  assert.deepEqual(prepared.candidates, []);
  const listed = collectSourceAssetCandidates({ archive: { entries: [{ slug: 'level-68', level: realLevel('level-68') }] },
    originalResolutions: [resolution] }).candidates.map(candidate => candidate.sourceUrl);
  assert.deepEqual(new Set(prepared.heldIdentities), new Set(listed));
  assert.ok(prepared.heldIdentities.includes(resolution.sourceUrl));
  assert.equal(prepared.report.resolvedOriginalReferenceCount, 1);
  assert.equal(prepared.report.attemptedCandidateCount, 0);
  const row = prepared.report.heldPermissionCandidates.find((entry) => entry.originalSourceAttribution);
  assert.equal(digest((await state.cache.read(resolution.sourceUrl)).buffer), real.images[0].assetHash);
  assert.equal(row.originalSourceAttribution.creator, 'Russell Lee');
  assert.equal(row.originalSourceAttribution.license, 'Public domain');
  assert.equal(row.originalSourceAttribution.permissionApprovalGranted, false);
  assert.equal(row.approvedForDisplay, false);
  assert.equal(row.pixelsInspected, false);
  assert.equal(prepared.report.sourceHttpCalls, 0); assert.equal(prepared.report.approvalGranted, false);
});

test('没有原字节的当前主源不下载原图、猜地址、替换层级或将三URL当三图', async (t) => {
  const state = await setup(t, [poolCredit]);
  const prepared = await state.adapter.prepare(realLevel('level-37'));
  assert.deepEqual(prepared.candidates, []);
  assert.equal(prepared.report.listedCandidateCount, 4);
  assert.equal(prepared.report.sourceHttpCalls, 0);
  assert.ok(prepared.report.results.every((entry) => entry.status === 'missing'));
  assert.equal(prepared.report.sameSceneThreeViewsProved, false);
});

test('同号异宇宙、主源半份档案与不匹配原页都不能借用已有像素归因', async (t) => {
  const state = await setup(t, [poolCredit]); await storeRealOriginal(state, 1);
  for (const edit of [
    (level) => { level.sourceIdentity = { canon: 'fandom', sourceId: 'fandom-zh' }; },
    (level) => { level.loreSource.sourceIdentity = { canon: 'fandom', sourceId: 'fandom-zh' }; },
    (level) => { level.loreSource.truncated = true; },
    (level) => { level.url = 'https://backrooms-wiki-cn.wikidot.com/level-68'; },
  ]) {
    const level = realLevel('level-37'); edit(level);
    const prepared = await state.adapter.prepare(level);
    assert.deepEqual(prepared.candidates, []);
    assert.equal(prepared.report.status, 'complete-current-primary-source-required');
    assert.equal(prepared.report.sourceHttpCalls, 0);
  }
});

test('专属署名来自当前完整原段而非旧manifest的true或同一个URL', async (t) => {
  const state = await setup(t, [poolCredit]); await storeRealOriginal(state, 1);
  const level = realLevel('level-37');
  level.loreSource.entries = level.loreSource.entries.filter((entry) => !entry.text.includes(poolCredit.sourceStatement));
  const prepared = await state.adapter.prepare(level);
  assert.deepEqual(prepared.candidates, []);
  assert.deepEqual(new Set(prepared.heldIdentities), new Set(poolCredit.images.map(image => publicArchiveImageUrl(image.url))));
  assert.equal(prepared.report.heldMissingImagePermissionCount, 4);
  assert.equal(prepared.report.attemptedCandidateCount, 0);
  assert.equal(prepared.report.heldPermissionCandidates.length, 4);
  assert.ok(prepared.report.heldPermissionCandidates.every(entry => entry.credit.imageLicenseVerified === false && entry.pixelsInspected === false));
});

test('当前loreHash改变时旧Commons归因缓存不借用、复制旧缓存receipt也不能重新认领', async (t) => {
  const state = await setup(t); await storeRealOriginal(state, 0);
  const level = realLevel('level-68');
  level.loreSource.entries.push({ text: '新的当前来源版本，只检验归因隔离，不表示场景事实。', section: [] });
  const reference = collectSourceOriginalReferences({ archive: { entries: [{ slug: level.slug, level }] } })[0];
  await writeFile(path.join(state.metadataCacheDirectory, `${reference.referenceId}.json`), JSON.stringify({
    version: real.resolutions[0].version, resolution: real.resolutions[0], response: real.officialResponses[0] }));
  const prepared = await state.adapter.prepare(level);
  assert.deepEqual(prepared.candidates, []);
  assert.equal(prepared.report.resolvedOriginalReferenceCount, 0);
  assert.equal(prepared.report.originalMetadataResults[0].reason, 'SOURCE_ORIGINAL_RESOLUTION_INVALID');
  assert.equal(prepared.report.sourceHttpCalls, 0);
});

test('候选装载校对完整六字段身份及原SHA/尺寸/署名，拒绝重绑和远程替补', async (t) => {
  const state = await setup(t, [poolCredit]); await storeRealOriginal(state, 1);
  const prepared = await state.adapter.prepare(realLevel('level-37'));
  const image = prepared.candidates[0];
  for (const edit of [
    ...['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion', 'archiveHash']
      .map((key) => (entry) => { entry.sourceIdentity[key] += '-other'; }),
    (entry) => { entry.sourceIdentity.extra = true; },
    (entry) => { entry.rawUrl += '-other'; }, (entry) => { entry.assetHash = '0'.repeat(64); },
    (entry) => { entry.url += '?fresh=1'; }, (entry) => { entry.width++; },
    (entry) => { entry.credit.creator = 'Someone else'; },
    (entry) => { entry.originalSourceAttribution = { permissionApprovalGranted: true }; },
  ]) {
    const changed = structuredClone(image); edit(changed);
    await assert.rejects(prepared.loadAsset(changed), { code: 'SOURCE_SCENE_CANDIDATE_UNBOUND' });
  }
});

test('候选缺失、损坏或取消时不请求远程原图', async (t) => {
  const state = await setup(t, [poolCredit]); await storeRealOriginal(state, 1);
  const controller = new AbortController();
  const prepared = await state.adapter.prepare(realLevel('level-37'), { signal: controller.signal });
  const image = prepared.candidates[0];
  await writeFile(path.join(state.directory, 'originals', `${image.assetHash}.img`), Buffer.from('corrupt immutable fixture'));
  await assert.rejects(prepared.loadAsset(image), { code: 'SOURCE_ORIGINAL_ASSET_HASH_MISMATCH' });
  controller.abort(Object.assign(new Error('cancelled fixture'), { code: 'FIXTURE_CANCELLED' }));
  await assert.rejects(prepared.loadAsset(image), { code: 'FIXTURE_CANCELLED' });
  await assert.rejects(state.adapter.prepare(realLevel('level-37'), { signal: controller.signal }), { code: 'FIXTURE_CANCELLED' });
});

test('已有重复像素和近期身份不凑三张候选', async (t) => {
  const state = await setup(t, [poolCredit]); const buffer = await storeRealOriginal(state, 1);
  const level = realLevel('level-37');
  const plan = collectSourceAssetCandidates({ archive: { entries: [{ slug: level.slug, level }] }, creditManifests: [poolCredit] });
  const secondUrl = plan.candidates[1].sourceUrl;
  await state.cache.write(secondUrl, { buffer, contentType: 'image/jpeg', sourceUrl: secondUrl });
  assert.equal((await state.adapter.prepare(level)).candidates.length, 1);
  const excluded = await state.adapter.prepare(level, { excludeIdentities: [real.images[1].originalUrl, secondUrl] });
  assert.deepEqual(excluded.candidates, []);
  assert.equal(excluded.report.sameSceneThreeViewsProved, false);
});

test('既有图像专属声明加载为只读材料，坏JSON/过大文件不变成批准', async (t) => {
  const state = await setup(t); const directory = path.join(state.directory, 'credits');
  await mkdir(directory);
  await writeFile(path.join(directory, 'real-image-credit.json'), JSON.stringify(poolCredit));
  await writeFile(path.join(directory, 'corrupt-image-credit.json'), '{bad-json');
  await writeFile(path.join(directory, 'oversize-image-credit.json'), ' '.repeat(256 * 1024 + 1));
  await writeFile(path.join(directory, 'not-a-credit.json'), JSON.stringify(poolCredit));
  assert.deepEqual(await readRetainedImageCredits({ directory }), [poolCredit]);
});

test('联合检查默认装载固定SHA原字节，缺失/错误本地URL不回退远程', async (t) => {
  const state = await setup(t, [poolCredit]); const buffer = await storeRealOriginal(state, 1);
  const prepared = await state.adapter.prepare(realLevel('level-37')); const image = prepared.candidates[0];
  let reads = 0;
  const options = { loadSourceOriginal: async (sha) => { reads++; return state.originalAssetStore.read(sha); },
    loadRemoteOriginal: async () => assert.fail('immutable source must never fall back to remote') };
  assert.deepEqual((await loadSceneImageOriginal(image, options)).buffer, buffer);
  for (const changed of [{ ...image, url: `${image.url}?refresh=1` }, { ...image, assetHash: '0'.repeat(64) },
    { ...image, url: image.rawUrl }, { ...image, url: `/api/images/source/${'0'.repeat(64)}`, assetHash: '0'.repeat(64) }]) {
    assert.equal(await loadSceneImageOriginal(changed, options), null);
  }
  assert.equal(reads, 2);
});

function structuralFixture() {
  const slug = 'level-901'; const sourcePage = `https://backrooms-wiki-cn.wikidot.com/${slug}`;
  const urls = [1, 2, 3].map((index) => `https://backrooms-wiki.wdfiles.com/local--files/${slug}/fixture-${index}.png`);
  const statement = '所有图片均由Fixture Photographer制作，符合CC-BY-SA 4.0协议。';
  const level = { slug, label: 'Level 901', alias: '流程单测，非游戏素材', url: sourcePage,
    summary: ['白色瓷砖和白光照亮没有人的房间。'], blocks: ['白色瓷砖房间使用均匀白光照明。'],
    gallery: urls.map((url) => ({ url, rawUrl: url, source: 'wiki', caption: 'Synthetic unit pixels, not photography approval' })),
    loreSource: { url: sourcePage, version: LORE_SOURCE_VERSION, truncated: false,
      entries: [{ text: '白色瓷砖房间使用均匀白光照明。', section: ['描述'] }, { text: statement, section: ['图像来源'] }],
      images: urls.map((url) => ({ url, caption: 'Synthetic unit pixels, not photography approval' })), links: [] } };
  const credit = { sourceId: 'wikidot-cn', canon: 'wikidot', level: slug, sourcePage, creator: 'Fixture Photographer',
    license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', sourceStatement: statement,
    images: urls.map((url) => ({ url, imageLicenseVerified: true })) };
  return { level, urls, credit };
}

test('正常buildSceneImages候选与三图联合入口读取同三份原SHA，零HTTP且仍调用所有质量门', async (t) => {
  // Deliberately synthetic unit pixels exercise the real production control
  // flow; this passing harness is NOT a real photographic/game acceptance.
  const fixture = structuralFixture(); const state = await setup(t, [fixture.credit]);
  const buffers = await Promise.all(['#31425c', '#668b75', '#85553c'].map((background) => sharp({
    create: { width: 1024, height: 1024, channels: 3, background },
  }).png().toBuffer()));
  for (const [index, buffer] of buffers.entries()) await state.cache.write(fixture.urls[index], {
    buffer, contentType: 'image/png', sourceUrl: fixture.urls[index] });
  const pixelReads = []; const jointReads = []; let detectors = 0; let checks = 0; let jointChecks = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('normal cached source pipeline must not issue HTTP');
  t.after(() => { globalThis.fetch = originalFetch; });
  const scene = await buildSceneImages(fixture.level, { sceneKey: 'test:offline-official-three-view',
    sceneTitle: '空房间', narrative: '白色瓷砖沿房间延伸，头顶的白光没有改变，四周没有人。', situation: '空房间里持续亮着白光。',
  }, {
    sourceCandidates: (...args) => state.adapter.prepare(...args),
    ensureDetector: async () => { detectors++; },
    verifyCandidates: (candidates, options) => verifyImageCandidates(candidates, { ...options,
      qualityCheck: async (buffer, qualityOptions) => {
        checks++; pixelReads.push(digest(buffer));
        assert.equal(qualityOptions.minWidth, 1024); assert.equal(qualityOptions.minHeight, 932);
        assert.equal(qualityOptions.checkText, true); assert.equal(qualityOptions.semanticReview, 'joint');
        assert.equal(qualityOptions.visualSpec.semanticContract.evidencePresent, true);
        return { valid: true, score: 100, metrics: {} };
      } }),
    completedReview: (images, binding, evidence, signal, options) => reviewCompletedSceneImages(images, binding, evidence, signal, {
      ...options, jointReview: async (reviewed, { loadAsset, finalText }) => {
        jointChecks++;
        assert.equal(finalText, '白色瓷砖沿房间延伸，头顶的白光没有改变，四周没有人。；空房间里持续亮着白光。');
        for (const image of reviewed) {
          assert.equal(image.semanticReviewRequired, true);
          const asset = await loadAsset(image); jointReads.push(digest(asset.buffer));
          assert.equal(image.assetHash, digest(asset.buffer));
        }
        return { valid: true, rejected: [], issues: [] };
      } }),
  });
  assert.equal(detectors, 1); assert.equal(checks, 3); assert.equal(jointChecks, 1);
  // Local checks run concurrently; completion order is not the shot order.
  assert.deepEqual([...pixelReads].sort(), buffers.map(digest).sort());
  assert.deepEqual(jointReads, scene.map((image) => image.assetHash));
  assert.deepEqual([...jointReads].sort(), [...pixelReads].sort());
  assert.equal(scene.length, 3);
  assert.ok(scene.every((image) => image.url === `/api/images/source/${image.assetHash}`
    && image.credit.imageLicenseVerified && image.visualReviewStatus === 'joint-reviewed'));
});

test('正常buildSceneImages不能把已知缺图像许可的新缓存原图从旧gallery再次放入审核', async (t) => {
  const fixture = structuralFixture(); const state = await setup(t);
  const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#4a4b4c' } }).png().toBuffer();
  for (const url of fixture.urls) await state.cache.write(url, { buffer, contentType: 'image/png', sourceUrl: url });
  let candidatesSeen;
  const images = await buildSceneImages(fixture.level, { sceneKey: 'test:source-permission-hold', narrative: '白色瓷砖房间使用均匀白光照明。' }, {
    sourceCandidates: (...args) => state.adapter.prepare(...args), ensureDetector: async () => assert.fail('held originals need no detector initialization'),
    verifyCandidates: async (candidates) => { candidatesSeen = candidates; return []; },
    completedReview: async () => assert.fail('zero admitted originals must not be jointly approved'),
  });
  assert.deepEqual(candidatesSeen, []); assert.deepEqual(images, []);
});

test('缺许可即按当前源保留，不因原件缺失或解码未完成回退旧远程gallery', async t => {
  const fixture = structuralFixture(); const state = await setup(t);
  const prepared = await state.adapter.prepare(fixture.level);
  assert.deepEqual(new Set(prepared.heldIdentities), new Set(fixture.urls));
  assert.equal(prepared.report.attemptedCandidateCount, 0);
  assert.equal(prepared.candidates.length, 0);
  assert.equal(prepared.report.sourceHttpCalls, 0);
  const images = await buildSceneImages(fixture.level, { sceneKey: 'test:unlicensed-source-missing-pixels', narrative: '白色瓷砖房间。' }, {
    sourceCandidates: async () => prepared, ensureDetector: async () => assert.fail('permission hold must precede detectors'),
    verifyCandidates: async candidates => { assert.deepEqual(candidates, []); return []; },
    completedReview: async () => assert.fail('no admitted originals cannot become complete'),
  });
  assert.deepEqual(images, []);
});

test('已备齐三原图时正常buildSceneImages保留联合否决，不把候选当作完成', async () => {
  // Acquisition/native binding has its own real-cache tests above. This test
  // targets the joint veto, not whether a busy disk meets the acquirer's 20s
  // per-asset deadline; that legitimate timeout may yield only two candidates.
  const fixture = structuralFixture(); const assets = new Map(); const candidates = [];
  for (const [index, url] of fixture.urls.entries()) {
    const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3,
      background: ['#213b54', '#687958', '#524131'][index] } }).png().toBuffer();
    const assetHash = digest(buffer); assets.set(assetHash, { buffer });
    candidates.push({ rawUrl: url, url: `/api/images/source/${assetHash}`, assetHash, source: 'wiki',
      sourceCandidateVersion: SOURCE_SCENE_CANDIDATE_VERSION, width: 1024, height: 1024 });
  }
  let jointChecks = 0;
  const loadAsset = async image => {
    const asset = assets.get(image.assetHash); assert.equal(digest(asset.buffer), image.assetHash); return asset;
  };
  await assert.rejects(buildSceneImages(fixture.level, { sceneKey: 'test:source-joint-veto', narrative: '白色瓷砖房间使用均匀白光照明。' }, {
    sourceCandidates: async () => ({ candidates, heldIdentities: [], loadAsset }), ensureDetector: async () => {},
    verifyCandidates: (candidates, options) => verifyImageCandidates(candidates, { ...options,
      qualityCheck: async () => ({ valid: true, score: 100, metrics: {} }) }),
    completedReview: (images, binding, evidence, signal, options) => reviewCompletedSceneImages(images, binding, evidence, signal, {
      ...options, jointReview: async (reviewed) => { jointChecks++; return { valid: false, rejected: reviewed,
        rejections: reviewed.map((image) => ({ image, issues: ['fixture final-text conflict'] })), issues: ['fixture final-text conflict'] }; } }),
  }), { code: 'SCENE_IMAGES_INCOMPLETE' });
  assert.equal(jointChecks, 1);
  const partial = await buildSceneImages(fixture.level, { sceneKey: 'test:source-not-yet-three', narrative: '白色瓷砖房间使用均匀白光照明。' }, {
    sourceCandidates: async () => ({ candidates: candidates.slice(0, 2), heldIdentities: [], loadAsset }),
    ensureDetector: async () => {},
    verifyCandidates: (images, options) => verifyImageCandidates(images, { ...options,
      qualityCheck: async () => ({ valid: true, score: 100, metrics: {} }) }),
    completedReview: async () => assert.fail('two available originals cannot reach three-image approval'),
  });
  assert.deepEqual(partial, []);
});
