// Freeze ONLY the real public source records and native bytes obtained by the
// bounded validation. No network, no screenshots, no image transforms.
import { mkdir, readFile, writeFile, copyFile, constants } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { collectSourceOriginalReferences, parseCommonsOriginalResponse } from '../server/images/source-original-resolver.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const levels = await Promise.all(['level-68', 'level-37'].map((slug) => primarySourceArchive.get(slug)));
const reference = collectSourceOriginalReferences({ archive: { entries: levels.map((level) => ({ slug: level.slug, level })) } })[0];
const cached = JSON.parse(await readFile(path.resolve('.cache/source-original-resolutions-v1', `${reference.referenceId}.json`), 'utf8'));
const resolution = parseCommonsOriginalResponse(reference, cached.response);
if (resolution.resolutionId !== cached.resolution.resolutionId) throw new Error('REAL_SOURCE_RESOLUTION_CHANGED');
const images = [
  { kind: 'commons-source-file-page', levelSlug: 'level-68', assetHash: 'd37d638a667aaa0f245de9fbc03cc740752c40b7d4896cd3aea397ee26c6db77',
    filename: 'commons-theater-original.img', originalUrl: resolution.sourceUrl, width: 3000, height: 2415, bytes: 1702346 },
  { kind: 'explicit-wikidot-original', levelSlug: 'level-37', assetHash: '1dae05d6281b865336b76e68ef097b25a06c19ff0b2e68e3257379eddef97f36',
    filename: 'wikidot-poolrooms-original.img', originalUrl: 'https://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-1.jpg',
    width: 1748, height: 2185, bytes: 493369 },
];
const directory = path.resolve('test/fixtures/source-original-resolution-v1');
await mkdir(directory, { recursive: true });
for (const image of images) {
  const source = path.resolve('.cache/source-original-assets', `${image.assetHash}.img`);
  const bytes = await readFile(source);
  if (digest(bytes) !== image.assetHash || bytes.length !== image.bytes) throw new Error('REAL_ORIGINAL_BYTES_CHANGED');
  await copyFile(source, path.join(directory, image.filename), constants.COPYFILE_EXCL);
}
const fixture = { version: 'fixed-real-source-original-resolution-v1', capturedAt: '2026-10-13T20:41:39.877Z',
  references: [reference], officialResponses: [cached.response], resolutions: [resolution], images,
  levels: levels.map((level) => ({ level, sourceHash: primarySourceContentHash(level) })),
  acquisitionReport: 'artifacts/source-validation/2026-10-13T20-41-39-877Z-source-original-assets.json',
  bytesUnchanged: true, syntheticImages: false, approvedForDisplay: false, gameScenesApproved: 0 };
const json = Buffer.from(JSON.stringify(fixture, null, 2));
await writeFile(path.join(directory, 'fixture.json'), json, { flag: 'wx' });
await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ version: fixture.version,
  sha256: digest(json), images: images.map(({ filename, assetHash, bytes }) => ({ filename, sha256: assetHash, bytes })) }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ directory, images: images.length, bytes: images.reduce((sum, image) => sum + image.bytes, 0),
  fixtureSha256: digest(json), networkRequests: 0, imageTransforms: 0 }));
