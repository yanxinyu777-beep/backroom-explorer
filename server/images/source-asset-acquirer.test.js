import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { fetchRemoteImage } from '../images.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { createRemoteImageDiskCache } from './remote-image-cache.js';
import { collectSourceAssetCandidates, createSourceAssetAcquirer, publicArchiveImageUrl,
  sourceAssetPreflight } from './source-asset-acquirer.js';
import { parseSourceAcquisitionArgs, runSourceAssetAcquisition } from '../../scripts/acquire-source-assets.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const sourcePage = 'https://backrooms-wiki-cn.wikidot.com/level-77';
const statement = '所有图片均由Fixture Photographer制作，符合CC-BY-SA 4.0协议。';
const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];
function url() { return `https://backrooms-wiki.wdfiles.com/local--files/level-77/${crypto.randomUUID()}.png`; }
function fixture(urls = [url()], { text = statement, gallery = true, canon = 'wikidot', slug = 'level-77' } = {}) {
  const page = `https://backrooms-wiki-cn.wikidot.com/${slug}`;
  const images = urls.map((sourceUrl) => ({ url: sourceUrl, caption: 'Offline synthetic fixture, not game acceptance' }));
  const entry = { slug, level: { url: page, sourceIdentity: { sourceId: 'wikidot-cn', canon },
    gallery: gallery ? images.map((image) => ({ ...image, rawUrl: image.url })) : [],
    loreSource: { version: 'fixture-archive-v1', images, entries: [{ section: ['图像来源'], text }] } } };
  const manifest = { sourceId: 'wikidot-cn', canon, level: slug, sourcePage: page,
    creator: 'Fixture Photographer', license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    sourceStatement: text, images: urls.map((imageUrl) => ({ url: imageUrl, imageLicenseVerified: true })) };
  return { archive: { entries: [entry] }, creditManifests: [manifest], urls, entry, manifest };
}
const png = (width = 1024, height = 932, background = '#315744') => sharp({
  create: { width, height, channels: 3, background },
}).png().toBuffer();

async function setup(t, configuration = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-source-asset-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.match(path.basename(directory), /^backroom-source-asset-test-/u);
    await rm(directory, { recursive: true, force: true });
  });
  const sourceDirectory = path.join(directory, 'source-images');
  const originalDirectory = path.join(directory, 'original-images');
  const originalAssetStore = createSourceOriginalAssetStore({ assetDirectory: originalDirectory });
  const cache = createRemoteImageDiskCache({ directory: sourceDirectory,
    validateSourceUrl: (value) => { if (publicArchiveImageUrl(value) !== value) throw new Error('fixture-invalid-url'); } });
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: sourceDirectory, originalAssetStore,
    lookupImpl: publicLookup, ...configuration });
  return { directory, sourceDirectory, originalDirectory, cache, acquirer, originalAssetStore };
}

test('public original URL rules preserve only established aliases, never strip signed queries or guess corrections', () => {
  assert.equal(publicArchiveImageUrl('http://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-1.jpg'),
    'https://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-1.jpg');
  for (const value of ['https://backrooms-wiki.wdfiles.com/x.png?token=secret',
    'https://user:secret@backrooms-wiki.wdfiles.com/x.png', 'https://127.0.0.1/x.png',
    'https://localhost/x.png', 'https://untrusted.example/x.png', 'hhttps://img.imagebed.pro/img/x.jpg',
    'https://backrooms-wiki-cn.wdfiles.com/local--resized-images/level-c-1/photo/medium.jpg',
    'https://backrooms-wiki.wdfiles.com/x%7B$img4%7D.jpg', 'file:///private.png',
    'http://brsandbox-mini.wikidot.com/local--files/x/y.jpg', 'https://img.imagebed.pro:999/a.png']) {
    assert.equal(publicArchiveImageUrl(value), null, value);
  }
});

test('unions gallery and lore images, preserves captions and distinct level/canon identities without a level whitelist', () => {
  const one = fixture(); const two = fixture([one.urls[0], url()], { gallery: false, canon: 'other-canon', slug: 'level-77-1' });
  const plan = collectSourceAssetCandidates({ archive: { entries: [...one.archive.entries, ...two.archive.entries] },
    creditManifests: [one.manifest] });
  assert.equal(plan.archiveLevelCount, 2); assert.equal(plan.candidates.length, 3);
  assert.equal(plan.candidates[0].appearances.length, 2);
  assert.equal(plan.candidates[0].credit.imageLicenseEvidenceRetained, true);
  assert.equal(plan.candidates[1].credit.imageLicenseEvidenceRetained, false);
  assert.equal(plan.candidates[1].sourceIdentity.canon, 'other-canon');
  assert.ok(Object.isFrozen(plan.candidates[0])); assert.equal(plan.approvalGranted, false);
});

test('a page footer, missing retained paragraph, another canon and a true manifest flag do not grant image licence', () => {
  const proper = fixture();
  const footer = fixture([url()], { text: '本站所有内容和所有图片均由Fixture Photographer制作，符合CC-BY-SA 4.0协议。' });
  const notImages = fixture([url()], { text: '所有文本均由Fixture Photographer制作，符合CC-BY-SA 4.0协议。' });
  const absent = fixture(); absent.entry.level.loreSource.entries = [];
  const wrongCanon = fixture(); wrongCanon.manifest.canon = 'different-canon';
  const wrongFile = fixture(); wrongFile.manifest.images[0].url = url();
  for (const input of [footer, notImages, absent, wrongCanon, wrongFile]) {
    assert.equal(collectSourceAssetCandidates(input).candidates[0].credit.imageLicenseEvidenceRetained, false);
  }
  const credit = collectSourceAssetCandidates(proper).candidates[0].credit;
  assert.equal(credit.creator, 'Fixture Photographer'); assert.equal(credit.sourceStatement, statement);
  assert.equal(credit.sourceStatementRef.textDigest, digest(statement)); assert.equal(credit.permissionScope, 'this-image');
  assert.equal(credit.legalOrSceneApproval, false);
});

test('excludes unsafe source links without copying secrets into exclusions', () => {
  const input = fixture(['https://backrooms-wiki.wdfiles.com/x.png?token=must-not-leak']);
  const plan = collectSourceAssetCandidates(input);
  assert.equal(plan.candidates.length, 0); assert.equal(plan.excluded.length, 2);
  assert.equal(plan.excluded[0].reason, 'credential-or-query-url-excluded');
  assert.doesNotMatch(JSON.stringify(plan), /must-not-leak/u);
});

test('unsafe caption links are redacted while exact archive entry digests remain available', () => {
  const input = fixture();
  input.entry.level.gallery[0].caption = '源图 https://provider.example/signed.png?token=must-not-show';
  const plan = collectSourceAssetCandidates(input);
  assert.doesNotMatch(JSON.stringify(plan), /must-not-show/u);
  assert.match(plan.candidates[0].appearances[0].caption, /私密链接已省略/u);
  assert.equal(plan.candidates[0].appearances[0].sourceEntryDigest, digest(JSON.stringify(input.entry.level.gallery[0])));
});

test('offline is the default and never invokes image transport for a missing original', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { imageLoader: async () => { calls++; throw new Error('must-not-fetch'); } });
  const plan = collectSourceAssetCandidates(fixture());
  const { report } = await acquirer.acquire({ candidates: plan.candidates });
  assert.equal(calls, 0); assert.equal(report.networkCalls, 0); assert.equal(report.results[0].status, 'missing');
  assert.equal(report.approvalGranted, false);
});

test('offline decode preserves the exact cached bytes in immutable SHA delivery without network or scene approval', async (t) => {
  const { cache, acquirer, originalAssetStore } = await setup(t);
  const input = fixture(); const buffer = await png();
  await cache.write(input.urls[0], { buffer, contentType: 'image/png', sourceUrl: input.urls[0] });
  const { report, assets } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates });
  const row = report.results[0];
  assert.equal(report.networkCalls, 0); assert.equal(row.status, 'acquired-licensed-candidate');
  assert.equal(row.assetHash, digest(buffer)); assert.equal(row.actualRasterDecoded, true);
  assert.equal(row.approvedForDisplay, false); assert.equal(report.sameSceneThreeViewSetsProved, 0);
  assert.deepEqual((await originalAssetStore.read(row.assetHash)).buffer, buffer);
  assert.deepEqual(assets[0].buffer, buffer);
});

test('live reads reuse the existing guarded image transport, cap concurrency and preserve three distinct originals', async (t) => {
  let active = 0; let maxActive = 0; let calls = 0;
  const buffers = await Promise.all(['#331122', '#112233', '#223311'].map((color) => png(1024, 932, color)));
  const { acquirer } = await setup(t, { networkFetch: async () => {
    const index = calls++; active++; maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10)); active--;
    return new Response(buffers[index], { headers: { 'content-type': 'image/png' } });
  } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url(), url()])).candidates,
    live: true });
  assert.equal(calls, 3); assert.equal(report.networkCalls, 3); assert.equal(maxActive, 2);
  assert.equal(report.deferredCandidateCount, 1); assert.equal(report.distinctResolutionMetOriginals, 3);
  assert.equal(report.distinctLicensedOriginals, 3); assert.equal(report.approvalGranted, false);
  assert.deepEqual(report.modelHttpCalls, { text: 0, generation: 0, vision: 0 });
  assert.ok(report.results.every((row) => row.approvedForDisplay === false && row.immutable.originalPixelsVerified));
});

test('HTTP 200 HTML, corrupt bytes and undersized source originals receive different failures', async (t) => {
  const buffer = await png(1023, 932);
  let index = 0;
  const responses = [() => new Response('<html>blocked</html>', { headers: { 'content-type': 'text/html' } }),
    () => new Response('<html>blocked</html>', { headers: { 'content-type': 'image/png' } }),
    () => new Response(buffer, { headers: { 'content-type': 'image/png' } })];
  const { acquirer } = await setup(t, { networkFetch: async () => responses[index++]() });
  const { report, assets } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url()])).candidates, live: true });
  assert.deepEqual(report.results.map((row) => row.reason), ['http-response-not-image', 'invalid-raster-bytes', 'original-resolution-too-low']);
  assert.equal(report.results[2].actualRasterDecoded, true); assert.equal(report.results[2].resolutionRequirementMet, false);
  assert.equal(report.networkCalls, 3); assert.equal(assets.length, 0);
});

test('a dishonest image MIME and a body exceeding 10 MB do not become assets', async (t) => {
  let index = 0;
  const jpg = await sharp(await png()).jpeg().toBuffer();
  const { acquirer } = await setup(t, { networkFetch: async () => ++index === 1
    ? new Response(jpg, { headers: { 'content-type': 'image/png' } })
    : new Response(Uint8Array.from([1]), { headers: { 'content-type': 'image/png', 'content-length': String(10 * 1024 * 1024 + 1) } }) });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url()])).candidates, live: true });
  // Rejections finish concurrently (header-only vs actual raster decode).
  // Both exact reasons, including their multiplicity, matter; order does not.
  assert.deepEqual(report.results.map((row) => row.reason).sort(), ['response-mime-pixel-mismatch', 'response-exceeds-byte-limit'].sort());
  assert.equal(report.distinctResolutionMetOriginals, 0);
});

test('unknown image licence keeps a decoded original as an unapproved candidate, never a permission fallback', async (t) => {
  const buffer = await png(); const input = fixture(); input.creditManifests = [];
  const { acquirer } = await setup(t, { networkFetch: async () => new Response(buffer, { headers: { 'content-type': 'image/png' } }) });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates, live: true });
  assert.equal(report.results[0].status, 'acquired-unlicensed-candidate');
  assert.equal(report.distinctResolutionMetOriginals, 1); assert.equal(report.distinctLicensedOriginals, 0);
  assert.equal(report.results[0].credit.imageLicenseVerified, false); assert.equal(report.approvalGranted, false);
});

test('duplicate pixels under different original URLs count only once and do not prove three views', async (t) => {
  const buffer = await png();
  const { acquirer } = await setup(t, { networkFetch: async () => new Response(buffer, { headers: { 'content-type': 'image/png' } }) });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url()])).candidates, live: true });
  assert.equal(report.distinctResolutionMetOriginals, 1); assert.equal(report.distinctLicensedOriginals, 1);
  assert.ok(report.results[1].duplicateOfCandidateId);
  const preflight = sourceAssetPreflight(report);
  assert.equal(preflight.canGuaranteeFinalThreeImages, false); assert.equal(preflight.noFallbackLevelSelected, true);
  assert.ok(preflight.missingEvidence.includes('same-physical-scene-three-camera-evidence'));
});

test('permanent HTTP 404 makes one request per candidate, no blind retries or replacements', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { networkFetch: async () => { calls++; return new Response(null, { status: 404 }); } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url(), url()])).candidates, live: true });
  assert.equal(calls, 3); assert.equal(report.deferredCandidateCount, 1);
  assert.ok(report.results.every((row) => row.reason === 'source-http-404' && row.httpStatus === 404));
});

test('redirects cannot secretly consume requests or fetch private/signed targets', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { networkFetch: async () => {
    calls++; return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/private?secret=do-not-show' } });
  } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture()).candidates, live: true });
  assert.equal(calls, 1); assert.equal(report.results[0].reason, 'private-host-rejected');
  assert.doesNotMatch(JSON.stringify(report), /do-not-show|127\.0\.0\.1/u);
});

test('a legitimate public redirect can acquire bytes, and every hop shares the same source HTTP ledger', async (t) => {
  const input = fixture(); const buffer = await png(); let calls = 0;
  const destination = url();
  const { acquirer } = await setup(t, { networkFetch: async (target) => {
    calls++;
    if (target.toString() !== destination) return new Response(null, { status: 302, headers: { location: destination } });
    return new Response(buffer, { headers: { 'content-type': 'image/png' } });
  } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates, live: true });
  assert.equal(calls, 2); assert.equal(report.networkCalls, 2); assert.equal(report.distinctResolutionMetOriginals, 1);
  assert.equal(report.approvalGranted, false); assert.equal(report.limits.maxRedirects, 2);
});

test('legitimate redirects cannot increase the three-request batch budget or create hidden retry calls', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { concurrency: 1, networkFetch: async () => {
    calls++; return new Response(null, { status: 302, headers: { location: url() } });
  } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url()])).candidates, live: true });
  assert.equal(calls, 3); assert.equal(report.networkCalls, 3);
  assert.equal(report.results[0].reason, 'redirect-budget-exhausted');
  assert.equal(report.results[1].reason, 'source-http-budget-exhausted');
  assert.equal(report.results[2].reason, 'source-http-budget-exhausted');
});

test('abort stops active requests and all queued candidates without creating image approval', async (t) => {
  let calls = 0;
  const controller = new AbortController();
  const { acquirer } = await setup(t, { networkFetch: async (target, options) => {
    calls++; return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  } });
  const pending = acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url()])).candidates,
    live: true, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  const { report } = await pending;
  assert.ok(calls <= 2); assert.ok(report.results.every((row) => row.reason === 'cancelled'));
  assert.equal(report.approvalGranted, false);
});

test('batch deadline includes stalled DNS and prevents fetch afterwards', async (t) => {
  let calls = 0;
  const started = Promise.withResolvers(); const lookup = Promise.withResolvers();
  const { acquirer } = await setup(t, { lookupImpl: async () => { started.resolve(); return lookup.promise; },
    networkFetch: async () => { calls++; throw new Error('must-not-fetch'); } });
  // Test the deadline itself, not whether Windows schedules this process
  // within 500 wall ms while other model/IO jobs occupy the machine. Also
  // resolve DNS AFTER cancellation to prove that no late fetch can escape.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture([url(), url(), url()])).candidates,
    live: true, deadlineMs: 20 });
  await started.promise;
  t.mock.timers.tick(20);
  const { report } = await pending;
  assert.equal(calls, 0);
  assert.ok(report.results.every((row) => row.reason === 'batch-deadline'));
  lookup.resolve([{ address: '8.8.8.8', family: 4 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  t.mock.timers.reset();
});

test('bounded acquisition cannot inherit another operation pending retries or cancellation owner', async (t) => {
  const input = fixture(); let legacyCalls = 0; let ownCalls = 0; let ownStarted;
  const started = new Promise((resolve) => { ownStarted = resolve; });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const legacy = fetchRemoteImage(input.urls[0], 1000, 3, { diskCache: false, lookupImpl: publicLookup,
    fetchImpl: async () => {
      legacyCalls++; await new Promise((resolve) => setTimeout(resolve, 15)); return new Response(null, { status: 500 });
    } });
  const legacyResult = legacy.then(() => assert.fail('The independent legacy fixture should exhaust its own 500 retry policy.'),
    (error) => error);
  const { acquirer } = await setup(t, { networkFetch: async (target, options) => {
    ownCalls++; ownStarted();
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  } });
  const pending = acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates, live: true, signal: controller.signal });
  await started;
  controller.abort();
  const { report } = await pending;
  assert.equal(report.networkCalls, 1); assert.equal(ownCalls, 1);
  assert.equal(report.results[0].reason, 'cancelled'); assert.equal(report.approvalGranted, false);
  assert.equal((await legacyResult).message, 'upstream_500'); assert.equal(legacyCalls, 3);
});

test('each bounded live transport call explicitly requests context isolation', async (t) => {
  let optionsReceived;
  const input = fixture();
  const { acquirer } = await setup(t, { imageLoader: async (sourceUrl, timeout, attempts, options) => {
    optionsReceived = options; assert.equal(attempts, 1);
    throw new Error('upstream_404');
  } });
  await acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates, live: true });
  assert.equal(optionsReceived.isolateContext, true);
});

test('zero remaining live HTTP budget stops immediately instead of reopening a three-request allowance', async (t) => {
  let calls = 0; let lookupCalls = 0;
  const { acquirer } = await setup(t, { maxNetworkCalls: 0,
    lookupImpl: async () => { lookupCalls++; return publicLookup(); },
    imageLoader: async () => { calls++; assert.fail('Zero remaining live budget must not invoke transport.'); } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture()).candidates, live: true });
  assert.equal(calls, 0); assert.equal(lookupCalls, 0); assert.equal(report.networkCalls, 0);
  assert.equal(report.limits.maxNetworkCalls, 0); assert.equal(report.results[0].status, 'stopped');
  assert.equal(report.results[0].reason, 'source-http-budget-exhausted');
});

test('zero selected-asset allowance is an explicit empty task, not the default three candidates', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { maxAssets: 0,
    imageLoader: async () => { calls++; assert.fail('Explicit empty task must not request source images.'); } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture()).candidates, live: true });
  assert.equal(calls, 0); assert.equal(report.attemptedCandidateCount, 0); assert.equal(report.deferredCandidateCount, 1);
  assert.deepEqual(report.results, []); assert.equal(report.limits.maxAssets, 0);
});

test('zero redirect allowance prevents following a jump rather than resetting to two permitted hops', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { maxRedirects: 0, networkFetch: async () => {
    calls++; return new Response(null, { status: 302, headers: { location: url() } });
  } });
  const { report } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(fixture()).candidates, live: true });
  assert.equal(report.limits.maxRedirects, 0); assert.equal(calls, 1);
  assert.equal(report.results[0].reason, 'redirect-budget-exhausted');
});

test('zero or negative remaining deadline stops before cache/DNS/transport instead of granting a new sixty seconds', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { imageLoader: async () => { calls++; assert.fail('Expired operation must not request source images.'); } });
  const candidates = collectSourceAssetCandidates(fixture()).candidates;
  for (const deadlineMs of [0, -1, -60_000]) {
    const { report } = await acquirer.acquire({ candidates, live: true, deadlineMs });
    assert.equal(report.limits.batchTimeoutMs, 0); assert.equal(report.networkCalls, 0);
    assert.equal(report.results[0].reason, 'batch-deadline');
  }
  assert.equal(calls, 0);
});

test('invalid/negative configured bounds are rejected, never silently replaced by a fresh default allowance', () => {
  let calls = 0;
  for (const configuration of [{ maxNetworkCalls: -1 }, { maxNetworkCalls: NaN }, { maxNetworkCalls: Infinity },
    { maxNetworkCalls: 0.5 }, { maxNetworkCalls: '0' }, { maxAssets: -1 }, { maxRedirects: -1 },
    { concurrency: 0 }, { assetTimeoutMs: 0 }, { batchTimeoutMs: 0 }]) {
    assert.throws(() => createSourceAssetAcquirer({ sourceCacheDirectory: path.resolve(os.tmpdir()), ...configuration,
      networkFetch: async () => { calls++; assert.fail('Invalid budgets must fail before I/O.'); } }),
    /SOURCE_ASSET_CONFIGURATION_INVALID/u);
  }
  assert.equal(calls, 0);
});

test('invalid remaining deadlines fail before work; only nullish omission takes the default', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { maxAssets: null, maxNetworkCalls: null, assetTimeoutMs: undefined,
    imageLoader: async () => { calls++; assert.fail('Offline and invalid deadline fixtures must not request images.'); } });
  const candidates = collectSourceAssetCandidates(fixture()).candidates;
  for (const deadlineMs of [NaN, Infinity, -Infinity, '0', false, {}]) {
    await assert.rejects(acquirer.acquire({ candidates, live: true, deadlineMs }), /SOURCE_ASSET_DEADLINE_INVALID/u);
  }
  for (const deadlineMs of [null, undefined]) {
    const { report } = await acquirer.acquire({ candidates, deadlineMs });
    assert.equal(report.limits.batchTimeoutMs, 60_000); assert.equal(report.limits.maxNetworkCalls, 3);
    assert.equal(report.limits.maxAssets, 3);
  }
  assert.equal(calls, 0);
});

test('tampering with candidate identities or URLs is rejected before any source HTTP', async (t) => {
  let calls = 0;
  const { acquirer } = await setup(t, { networkFetch: async () => { calls++; throw new Error('must-not-fetch'); } });
  const candidate = collectSourceAssetCandidates(fixture()).candidates[0];
  await assert.rejects(acquirer.acquire({ candidates: [{ ...candidate, sourceUrl: url() }], live: true }),
    /SOURCE_ASSET_CANDIDATE_UNBOUND/u);
  assert.equal(calls, 0);
});

test('corrupt immutable existing SHA is never overwritten or turned into successful acquisition', async (t) => {
  const { cache, acquirer, originalDirectory } = await setup(t);
  const input = fixture(); const buffer = await png();
  await cache.write(input.urls[0], { buffer, contentType: 'image/png', sourceUrl: input.urls[0] });
  await mkdir(originalDirectory, { recursive: true });
  const corrupt = Buffer.from('corrupt immutable original');
  await writeFile(path.join(originalDirectory, `${digest(buffer)}.img`), corrupt);
  const { report, assets } = await acquirer.acquire({ candidates: collectSourceAssetCandidates(input).candidates });
  assert.equal(report.results[0].reason, 'immutable-cache-corrupt'); assert.equal(assets.length, 0);
  assert.deepEqual(await readFile(path.join(originalDirectory, `${digest(buffer)}.img`)), corrupt);
});

test('CLI defaults to offline, rejects costly/unbounded flags and validates output scope before reads or network', async () => {
  assert.deepEqual(parseSourceAcquisitionArgs([]), { live: false, levelSlug: undefined, limit: 3, output: undefined });
  assert.equal(parseSourceAcquisitionArgs(['--live', '--level=level-c-1581', '--limit=3']).live, true);
  for (const args of [['--limit=99'], ['--model=paid'], ['--url=https://private.example'], ['--token=secret']]) {
    assert.throws(() => parseSourceAcquisitionArgs(args), /SOURCE_ASSET_CLI_ARGUMENT_INVALID/u);
  }
  await assert.rejects(runSourceAssetAcquisition({ projectRoot: 'Z:/nonexistent/fixture', live: true, output: '../../escape.json' }),
    /SOURCE_ASSET_OUTPUT_OUT_OF_SCOPE/u);
});
