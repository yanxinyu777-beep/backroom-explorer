import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { auditSourceAssetCoverage, publicSourceAssetUrl } from '../scripts/check-source-asset-coverage.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const page = 'https://backrooms-wiki-cn.wikidot.com/level-901';
const imageUrls = [1, 2, 3].map((slot) => `https://backrooms-wiki-cn.wdfiles.com/local--files/level-901/image-${slot}.png`);
const bytes = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#112233' } }).png().toBuffer();
const statement = '所有图片均由fixture artist制作，符合CC-BY-SA 4.0协议。';
function input() {
  return { archive: { entries: [{ slug: 'level-901', level: { url: page,
    gallery: imageUrls.map((url) => ({ url })), loreSource: { entries: [{ text: statement }],
      images: [{ url: imageUrls[0] }, { url: 'https://backrooms-wiki-cn.wdfiles.com/local--files/level-901/extra.png' }] } } }] },
    readAsset: async () => null, creditManifests: [{ sourceId: 'wikidot-cn', canon: 'wikidot', level: 'level-901', sourcePage: page,
      creator: 'fixture artist', license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      sourceStatement: statement, images: imageUrls.map((url) => ({ url, imageLicenseVerified: true })) }], observations: [] };
}

test('URLs are counted without granting pixel, stationary, itinerary or playable approval', async () => {
  const report = await auditSourceAssetCoverage(input()); const row = report.levels[0];
  assert.equal(row.galleryUrlCount, 3); assert.equal(row.loreImageUrlCount, 2); assert.equal(row.uniqueSourceUrlCount, 4);
  assert.equal(report.summary.galleryLevelsWithAtLeastThreeUrls, 1);
  assert.equal(row.decodedOriginalCount, 0); assert.equal(row.stationary.sameSceneThreeViewEvidence, 'unknown');
  assert.equal(row.itinerary.candidateOriginalsEnoughForThreeNodes, false);
  assert.equal(row.playableStatus, 'not-determined-by-this-audit'); assert.equal(report.approvalGranted, false);
  assert.equal(report.networkCalls, 0); assert.equal(report.modelHttpCalls, 0);
});

test('generic license flags and unretained source claims are not image-specific evidence', async () => {
  const value = input(); value.archive.entries[0].level.loreSource.entries = [{ text: '本站采用 CC-BY-SA 4.0。' }];
  const report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].imageSpecificLicenceEvidenceCount, 0);
  assert.equal(report.levels[0].assets[0].credit.status, 'unknown');
});

test('retained image credits require matching canon, exact page and exact image URL', async () => {
  for (const edit of [
    (value) => { value.creditManifests[0].canon = 'fandom'; },
    (value) => { value.creditManifests[0].sourcePage = 'https://backrooms-wiki-cn.wikidot.com/level-902'; },
    (value) => { value.creditManifests[0].images.forEach((image) => { image.url += '-other'; }); },
  ]) { const value = input(); edit(value); assert.equal((await auditSourceAssetCoverage(value)).levels[0].imageSpecificLicenceEvidenceCount, 0); }
  const report = await auditSourceAssetCoverage(input());
  assert.equal(report.levels[0].imageSpecificLicenceEvidenceCount, 3);
  assert.equal(report.levels[0].assets[0].credit.displayApproval, false);
});

test('original pixels are decoded and SHA bound; low dimensions never pass resolution', async () => {
  const value = input(); value.readAsset = async (url) => url === imageUrls[0] ? bytes : null;
  const report = await auditSourceAssetCoverage(value); const pixels = report.levels[0].assets[0].pixels;
  assert.equal(pixels.assetHash, hash(bytes)); assert.equal(pixels.actualRasterDecoded, true);
  assert.equal(pixels.width, 1024); assert.equal(pixels.height, 1024); assert.equal(pixels.resolutionRequirementMet, true);
  assert.equal(pixels.originalBytesUnchanged, true); assert.equal(pixels.qualityApproval, false);
  const small = await sharp({ create: { width: 1023, height: 932, channels: 3, background: '#112233' } }).png().toBuffer();
  value.readAsset = async (url) => url === imageUrls[0] ? small : null;
  assert.equal((await auditSourceAssetCoverage(value)).levels[0].assets[0].pixels.resolutionRequirementMet, false);
});

test('invalid image bytes do not become decoded originals', async () => {
  const value = input(); value.readAsset = async () => Buffer.from('not a raster');
  const report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].decodedOriginalCount, 0);
  assert.equal(report.levels[0].assets[0].pixels.status, 'invalid-raster');
});

test('local node claims must match acquired SHA and actual dimensions', async () => {
  const value = input(); value.readAsset = async (url) => url === imageUrls[0] ? bytes : null;
  value.observations = [{ sourceId: 'wikidot-cn', canon: 'wikidot', level: 'level-901', sourcePage: page,
    notRuntimeSceneApproval: true, nodes: [{ nodeId: 'fixture-node', imageUrl: imageUrls[0], sha256: hash(bytes),
      width: 1024, height: 1024, visibleProperties: ['Only a synthetic unit fixture, not semantic approval.'], unconfirmedProperties: ['same-scene identity'] }] }];
  let report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].locallyObservedNodeCount, 1); assert.equal(report.levels[0].candidateAcquiredLicensedNodeCount, 1);
  assert.equal(report.levels[0].assets[0].localNode.displayApproval, false);
  value.observations[0].nodes[0].sha256 = '0'.repeat(64);
  report = await auditSourceAssetCoverage(value); assert.equal(report.levels[0].locallyObservedNodeCount, 0);
  value.observations[0].nodes[0].sha256 = hash(bytes); value.observations[0].nodes[0].width = 1025;
  report = await auditSourceAssetCoverage(value); assert.equal(report.levels[0].locallyObservedNodeCount, 0);
});

test('signed URLs and embedded credentials are excluded, not printed in reports', async () => {
  assert.equal(publicSourceAssetUrl('https://provider.example/a.png?token=PRIVATE_TOKEN'), null);
  assert.equal(publicSourceAssetUrl('https://user:PRIVATE_PASSWORD@provider.example/a.png'), null);
  assert.equal(publicSourceAssetUrl('http://backrooms-wiki.wdfiles.com/a.png'), 'https://backrooms-wiki.wdfiles.com/a.png');
  const value = input(); value.archive.entries[0].level.gallery.push({ url: 'https://provider.example/a.png?token=PRIVATE_TOKEN' });
  const report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].excludedNonPublicUrlCount, 1); assert.equal(JSON.stringify(report).includes('PRIVATE_TOKEN'), false);
});

test('gallery and lore originals remain visible together instead of hiding lore behind empty gallery', async () => {
  const value = input(); value.archive.entries[0].level.gallery = [];
  const report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].galleryUrlCount, 0); assert.equal(report.levels[0].loreImageUrlCount, 2);
  assert.equal(report.levels[0].uniqueSourceUrlCount, 2);
});

test('three URLs or three node labels for the same pixels do not create three candidate originals', async () => {
  const value = input(); value.readAsset = async (url) => imageUrls.includes(url) ? bytes : null;
  value.observations = [{ sourceId: 'wikidot-cn', canon: 'wikidot', level: 'level-901', sourcePage: page,
    notRuntimeSceneApproval: true, nodes: imageUrls.map((imageUrl, index) => ({ nodeId: `fixture-node-${index}`,
      imageUrl, sha256: hash(bytes), width: 1024, height: 1024,
      visibleProperties: ['Synthetic repeated pixels, not independent scene evidence.'], unconfirmedProperties: [] })) }];
  const report = await auditSourceAssetCoverage(value);
  assert.equal(report.levels[0].decodedOriginalCount, 1);
  assert.equal(report.levels[0].candidateAcquiredLicensedNodeCount, 1);
  assert.equal(report.levels[0].itinerary.candidateOriginalsEnoughForThreeNodes, false);
  assert.equal(report.summary.finalTextImageSetsApproved, 0);
});
