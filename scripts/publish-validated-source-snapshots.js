// Place already validated source snapshots in the normal source cache. This
// is a byte-for-byte cache publication, not new HTTP, scene commit or approval.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRemoteImageDiskCache } from '../server/images/remote-image-cache.js';
import { publicArchiveImageUrl } from '../server/images/source-asset-acquirer.js';
import { createSourceOriginalAssetStore } from '../server/source-original-assets.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const report = JSON.parse(await readFile('artifacts/source-validation/2026-10-13T20-41-39-877Z-source-original-assets.json', 'utf8'));
const store = createSourceOriginalAssetStore(); let published = 0;
for (const row of report.resultSets.flatMap((set) => set.results).filter((item) => item.immutable?.originalPixelsVerified)) {
  const previous = JSON.parse(await readFile(path.resolve('.cache/source-original-validation-v2', `${digest(row.sourceUrl)}.json`), 'utf8'));
  const asset = await store.read(row.assetHash);
  if (!asset || previous.sha256 !== row.assetHash || previous.urlDigest !== digest(row.sourceUrl)
    || previous.width !== asset.width || previous.height !== asset.height || previous.bytes !== asset.buffer.length) throw new Error('SOURCE_PUBLICATION_EVIDENCE_MISMATCH');
  const cache = createRemoteImageDiskCache({ directory: path.resolve('.cache/source-images'), now: () => previous.fetchedAt,
    validateSourceUrl: (url) => { if (publicArchiveImageUrl(url) !== url) throw new Error('SOURCE_PUBLICATION_URL_INVALID'); } });
  await cache.write(row.sourceUrl, { ...asset, sourceUrl: row.sourceUrl }); published++;
}
console.log(JSON.stringify({ published, networkRequests: 0, pixelsUnchanged: true,
  originalFetchTimePreserved: true, sourceLicensesOrQualityNotApproved: true, playerSaveChanged: false }));
