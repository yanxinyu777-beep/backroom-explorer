// Purely offline inventory. URL counts, decoded pixels and retained image
// credits are separate facts; none of them grants game display approval.
import crypto from 'node:crypto';
import { readFile, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { levelIdentifierKey } from '../server/level-identity.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const present = (value) => typeof value === 'string' && value.trim().length > 0;
const SHA256 = /^[a-f0-9]{64}$/u;
const RASTER_TYPES = new Set(['jpeg', 'png', 'webp', 'avif']);
const MAX_BYTES = 10 * 1024 * 1024;

/** Do not print or acquire signed/provider/account URLs. HTTP -> HTTPS is
 * only the already-established alias for public Wikidot image files. */
export function publicSourceAssetUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search) return null;
    if (url.protocol === 'http:' && /^(?:backrooms-wiki|backrooms-wiki-cn)\.wdfiles\.com$/u.test(url.hostname)) url.protocol = 'https:';
    url.hash = '';
    return url.toString();
  } catch { return null; }
}

function urlsFrom(images) {
  const urls = new Set(); let excluded = 0;
  for (const image of Array.isArray(images) ? images : []) {
    const url = publicSourceAssetUrl(typeof image === 'string' ? image : image?.rawUrl || image?.url);
    if (url) urls.add(url); else excluded += 1;
  }
  return { urls, excluded };
}

function sourceIdentity(entry) {
  const level = entry.level ?? {};
  const sourcePage = publicSourceAssetUrl(level.url);
  const explicit = level.sourceIdentity ?? level.loreSource?.sourceIdentity;
  const known = sourcePage?.startsWith('https://backrooms-wiki-cn.wikidot.com/')
    ? { sourceId: 'wikidot-cn', canon: 'wikidot' } : null;
  return { sourceId: explicit?.sourceId ?? known?.sourceId ?? null,
    canon: explicit?.canon ?? known?.canon ?? null, levelSlug: entry.slug ?? level.slug ?? '', sourcePage };
}

function identityMatches(document, identity) {
  return present(identity.sourceId) && present(identity.canon) && present(identity.sourcePage)
    && document?.sourceId === identity.sourceId && document?.canon === identity.canon
    && levelIdentifierKey(document.level ?? document.levelSlug) === levelIdentifierKey(identity.levelSlug)
    && publicSourceAssetUrl(document.sourcePage) === identity.sourcePage;
}

function imageCreditEvidence(url, level, identity, creditManifests) {
  const unknown = { status: 'unknown', imageSpecificSourceProofRetained: false };
  const entries = level.loreSource?.entries ?? [];
  for (const manifest of creditManifests) {
    if (!identityMatches(manifest, identity) || !present(manifest.creator) || !present(manifest.license)
      || !publicSourceAssetUrl(manifest.licenseUrl) || !present(manifest.sourceStatement)) continue;
    const image = manifest.images?.find((candidate) => publicSourceAssetUrl(candidate.url) === url);
    if (image?.imageLicenseVerified !== true) continue;
    const statement = manifest.sourceStatement.trim();
    // A site footer, a generic true flag, another canon or an unretained claim
    // is not image-specific proof. This still is not legal/semantic approval.
    if (!entries.some((entry) => typeof entry.text === 'string' && entry.text.includes(statement))
      || !statement.includes(manifest.creator)
      || /不得|禁止|不适用|未授权|不允许|not licensed|not permitted/iu.test(statement)) continue;
    const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/gu, '');
    if (!normalize(statement).includes(normalize(manifest.license))) continue;
    return { status: 'image-specific-retained-source-statement', imageSpecificSourceProofRetained: true,
      sourceStatementDigest: hash(statement), creator: manifest.creator, license: manifest.license,
      licenseUrl: publicSourceAssetUrl(manifest.licenseUrl), displayApproval: false };
  }
  return unknown;
}

async function pixelEvidence(url, readAsset) {
  let buffer;
  try { buffer = await readAsset(url); } catch (error) {
    return { status: 'unavailable', originalPixelBytesAvailable: false,
      reason: error?.code === 'SOURCE_ASSET_TOO_LARGE' ? 'file-exceeds-byte-limit' : 'local-read-failed' };
  }
  if (buffer == null) return { status: 'missing', originalPixelBytesAvailable: false };
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_BYTES)
    return { status: 'invalid', originalPixelBytesAvailable: false, reason: 'invalid-local-bytes' };
  const result = { originalPixelBytesAvailable: true, assetHash: hash(buffer), bytes: buffer.length,
    originalBytesUnchanged: true };
  try {
    const image = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
    const meta = await image.metadata();
    // Force actual raster decoding, not just a promising header.
    await image.resize(16, 16, { fit: 'inside' }).raw().toBuffer();
    return { ...result, status: 'decoded', actualRasterDecoded: true, width: meta.width, height: meta.height,
      format: meta.format, resolutionRequirementMet: RASTER_TYPES.has(meta.format)
        && meta.width >= 1024 && meta.height >= 932, qualityApproval: false };
  } catch { return { ...result, status: 'invalid-raster', actualRasterDecoded: false, qualityApproval: false }; }
}

function nodeEvidence(url, pixels, identity, observations) {
  for (const document of observations) {
    if (!identityMatches(document, identity) || document.notRuntimeSceneApproval !== true) continue;
    const node = document.nodes?.find((candidate) => publicSourceAssetUrl(candidate.imageUrl) === url);
    if (!node || !present(node.nodeId) || !Array.isArray(node.visibleProperties) || !node.visibleProperties.length
      || !SHA256.test(node.sha256 ?? '') || node.sha256 !== pixels.assetHash
      || node.width !== pixels.width || node.height !== pixels.height || pixels.actualRasterDecoded !== true) continue;
    return { status: 'matched-reviewed-local-observation', nodeId: node.nodeId,
      imageHash: node.sha256, visiblePropertyCount: node.visibleProperties.length,
      unconfirmedPropertyCount: Array.isArray(node.unconfirmedProperties) ? node.unconfirmedProperties.length : 0,
      adjacencyProved: false, displayApproval: false };
  }
  return { status: 'unknown', displayApproval: false };
}

/** Injected reader is local-only. No provider, player save, route selection,
 * random-pool mutation, source download or certificate creation exists here. */
export async function auditSourceAssetCoverage({ archive, readAsset, creditManifests = [], observations = [] } = {}) {
  if (!Array.isArray(archive?.entries) || typeof readAsset !== 'function') throw new Error('SOURCE_COVERAGE_INPUT_INVALID');
  const globalUrls = new Set(); const globallyDecoded = new Set(); const licensed = new Set(); const nodeBound = new Set();
  const pixelMemo = new Map(); const levels = [];
  for (const entry of archive.entries) {
    const level = entry.level ?? {}; const identity = sourceIdentity(entry);
    const gallery = urlsFrom(level.gallery); const lore = urlsFrom(level.loreSource?.images);
    const union = [...new Set([...gallery.urls, ...lore.urls])];
    const assets = [];
    for (const sourceUrl of union) {
      globalUrls.add(sourceUrl);
      if (!pixelMemo.has(sourceUrl)) pixelMemo.set(sourceUrl, await pixelEvidence(sourceUrl, readAsset));
      const pixels = pixelMemo.get(sourceUrl);
      const credit = imageCreditEvidence(sourceUrl, level, identity, creditManifests);
      const node = nodeEvidence(sourceUrl, pixels, identity, observations);
      if (pixels.actualRasterDecoded) globallyDecoded.add(pixels.assetHash);
      if (credit.imageSpecificSourceProofRetained) licensed.add(`${identity.sourcePage}\n${sourceUrl}`);
      if (node.status === 'matched-reviewed-local-observation') nodeBound.add(`${identity.sourcePage}\n${pixels.assetHash}`);
      assets.push({ sourceUrl, urlReferenceHash: hash(sourceUrl), pixels, credit, localNode: node });
    }
    const decoded = assets.filter((asset) => asset.pixels.actualRasterDecoded);
    const acquiredLicensedNodeAssets = assets.filter((asset) => asset.pixels.resolutionRequirementMet
      && asset.credit.imageSpecificSourceProofRetained && asset.localNode.status === 'matched-reviewed-local-observation');
    // Alias URLs or copied pixels do not create additional original files or
    // nodes. This conservative greedy sample is only a candidate count; the
    // actual route compiler must still select its ordered, distinct nodes.
    const candidateHashes = new Set(); const candidateNodes = new Set();
    for (const asset of acquiredLicensedNodeAssets) {
      if (candidateHashes.has(asset.pixels.assetHash) || candidateNodes.has(asset.localNode.nodeId)) continue;
      candidateHashes.add(asset.pixels.assetHash); candidateNodes.add(asset.localNode.nodeId);
    }
    levels.push({ identity, galleryUrlCount: gallery.urls.size, loreImageUrlCount: lore.urls.size,
      uniqueSourceUrlCount: union.length, excludedNonPublicUrlCount: gallery.excluded + lore.excluded,
      decodedOriginalCount: new Set(decoded.map((asset) => asset.pixels.assetHash)).size,
      resolutionMetOriginalCount: new Set(decoded.filter((asset) => asset.pixels.resolutionRequirementMet).map((asset) => asset.pixels.assetHash)).size,
      imageSpecificLicenceEvidenceCount: assets.filter((asset) => asset.credit.imageSpecificSourceProofRetained).length,
      locallyObservedNodeCount: new Set(assets.filter((asset) => asset.localNode.status === 'matched-reviewed-local-observation').map((asset) => asset.localNode.nodeId)).size,
      candidateAcquiredLicensedNodeCount: candidateHashes.size,
      stationary: { sameSceneThreeViewEvidence: 'unknown', verifiedThreeViewSetCount: 0,
        distinctObservedNodeIds: [...new Set(assets.map((asset) => asset.localNode.nodeId).filter(Boolean))],
        reason: 'No retained same-physical-scene three-camera certificate; three URLs, one level, or source gallery order are not proof.' },
      itinerary: { candidateOriginalsEnoughForThreeNodes: candidateHashes.size >= 3,
        programSettledRoute: 'not-assessed', finalProseBindings: 'not-assessed', finalPixelSemanticReview: 'not-assessed' },
      playableStatus: 'not-determined-by-this-audit', approvedImageSetCount: 0, assets });
  }
  return { version: 'source-asset-coverage-offline-v1', clientDate: '2026-10-09', checkedAt: new Date().toISOString(),
    scope: 'main-archive-source-assets-only-not-game-acceptance', networkCalls: 0, modelHttpCalls: 0,
    sourceImagesAcquired: 0, playerSaveReadOrChanged: false, randomPoolChanged: false, approvalGranted: false,
    summary: { archiveLevelCount: levels.length,
      galleryUniqueUrlTotalByLevel: levels.reduce((sum, row) => sum + row.galleryUrlCount, 0),
      galleryLevelsWithAtLeastThreeUrls: levels.filter((row) => row.galleryUrlCount >= 3).length,
      combinedUniqueUrlTotalByLevel: levels.reduce((sum, row) => sum + row.uniqueSourceUrlCount, 0),
      globallyUniqueCombinedUrlCount: globalUrls.size,
      combinedLevelsWithAtLeastThreeUrls: levels.filter((row) => row.uniqueSourceUrlCount >= 3).length,
      distinctDecodedOriginalCount: globallyDecoded.size,
      levelsWithAtLeastThreeDecodedOriginals: levels.filter((row) => row.decodedOriginalCount >= 3).length,
      imageSpecificLicenceEvidenceReferenceCount: licensed.size, locallyObservedNodeReferenceCount: nodeBound.size,
      levelsWithThreeCandidateAcquiredLicensedNodes: levels.filter((row) => row.candidateAcquiredLicensedNodeCount >= 3).length,
      stationarySameSceneThreeViewSetsProved: 0, finalTextImageSetsApproved: 0 }, levels };
}

async function readEvidenceDocuments(root) {
  const directory = path.join(root, 'artifacts/source-validation');
  let files;
  try { files = await readdir(directory); } catch (error) { if (error.code === 'ENOENT') return { creditManifests: [], observations: [] }; throw error; }
  const creditManifests = []; const observations = [];
  for (const filename of files) {
    if (!/^[a-z0-9._-]+\.json$/iu.test(filename)) continue;
    const target = /image-credit/iu.test(filename) ? creditManifests : /media-observations/iu.test(filename) ? observations : null;
    if (target) target.push(JSON.parse(await readFile(path.join(directory, filename), 'utf8')));
  }
  return { creditManifests, observations };
}

export async function runSourceAssetCoverage({ projectRoot, output } = {}) {
  const root = path.resolve(projectRoot ?? fileURLToPath(new URL('../', import.meta.url)));
  const cache = path.join(root, '.cache/source-images');
  let filenames;
  try { filenames = new Set(await readdir(cache)); } catch (error) { if (error.code === 'ENOENT') filenames = new Set(); else throw error; }
  const archive = JSON.parse(await readFile(path.join(root, '.cache/verified-levels-v1.json'), 'utf8'));
  const evidence = await readEvidenceDocuments(root);
  const report = await auditSourceAssetCoverage({ archive, ...evidence, readAsset: async (url) => {
    const name = `${hash(url)}.img`;
    if (!filenames.has(name)) return null;
    const assetPath = path.join(cache, name);
    if ((await stat(assetPath)).size > MAX_BYTES) throw Object.assign(new Error('SOURCE_ASSET_TOO_LARGE'), { code: 'SOURCE_ASSET_TOO_LARGE' });
    return readFile(assetPath);
  } });
  report.summary.localSourceImageFiles = [...filenames].filter((name) => /^[a-f0-9]{64}\.img$/u.test(name)).length;
  if (output) {
    const outputPath = path.resolve(root, output);
    const allowedRoot = path.join(root, 'artifacts/source-validation');
    const relative = path.relative(allowedRoot, outputPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !outputPath.endsWith('.json')) throw new Error('SOURCE_COVERAGE_OUTPUT_OUT_OF_SCOPE');
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(report, null, 2));
    return { report, outputPath };
  }
  return { report, outputPath: null };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.includes('--live')) throw new Error('Source coverage is offline-only.');
  const output = process.argv.find((argument) => argument.startsWith('--output='))?.slice('--output='.length);
  const { report, outputPath } = await runSourceAssetCoverage({ output });
  console.log(JSON.stringify(outputPath ? { artifact: outputPath, ...report.summary, approvalGranted: false,
    networkCalls: report.networkCalls, modelHttpCalls: report.modelHttpCalls } : report, null, 2));
}
