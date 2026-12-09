import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const projectDirectory = fileURLToPath(new URL('../../', import.meta.url));
const identityKeys = ['sourceId', 'canon', 'sourcePage'];
function fail(code) { throw Object.assign(new Error(code), { code, retryable: false }); }
function equivalentMediaUrl(value) {
  const url = new URL(value);
  // Source pages still contain http references to these same stable files;
  // the verified gallery and acquired originals use the public HTTPS path.
  if (url.protocol === 'http:' && /^(?:backrooms-wiki|backrooms-wiki-cn)\.wdfiles\.com$/u.test(url.hostname)) url.protocol = 'https:';
  return url.toString();
}

/** Convert reviewed source data into a candidate catalog. This does not choose
 * a route, instantiate safe passage, set visited=true or approve scene images.
 * The caller separately supplies actual local pixels to the route compiler. */
export function buildSourceRouteCatalog({ observations, creditManifest, sourceIdentity,
  sourceImageUrls, sourceFactRefs = [], connectivityRefs = [], knowledgeRules = [],
  assetBuffers, corePropertiesByNode = {} } = {}) {
  if (!observations || !creditManifest || !sourceIdentity
    || !identityKeys.every((key) => observations[key] === sourceIdentity[key] && creditManifest[key] === sourceIdentity[key])
    || observations.level !== sourceIdentity.levelSlug || creditManifest.level !== sourceIdentity.levelSlug) fail('SOURCE_CATALOG_IDENTITY_MISMATCH');
  if (!Array.isArray(observations.nodes) || !Array.isArray(creditManifest.images)
    || !Array.isArray(sourceImageUrls) || !assetBuffers) fail('SOURCE_CATALOG_INPUT_INCOMPLETE');
  const sourceMedia = new Set(sourceImageUrls.map(equivalentMediaUrl));
  const credits = new Map(creditManifest.images.map((image) => [equivalentMediaUrl(image.url), image]));
  const frames = observations.nodes.map((node) => {
    const sourceUrl = equivalentMediaUrl(node.imageUrl);
    const credit = credits.get(sourceUrl);
    if (!sourceMedia.has(sourceUrl) || !credit || credit.imageLicenseVerified !== true
      || !creditManifest.sourceStatement || !creditManifest.creator || !creditManifest.licenseUrl) fail('SOURCE_CATALOG_MEDIA_UNLICENSED');
    const buffer = assetBuffers[node.nodeId];
    if (!Buffer.isBuffer(buffer) || hash(buffer) !== node.sha256) fail('SOURCE_CATALOG_PIXEL_MISMATCH');
    if (!Array.isArray(node.visibleProperties) || !node.visibleProperties.length
      || !Array.isArray(node.unconfirmedProperties)) fail('SOURCE_CATALOG_OBSERVATIONS_MISSING');
    const propertyIndexes = corePropertiesByNode[node.nodeId];
    if (!Array.isArray(propertyIndexes) || !propertyIndexes.length
      || !propertyIndexes.every((index) => Number.isInteger(index) && index >= 0 && index < node.visibleProperties.length)) fail('SOURCE_CATALOG_CORE_NOT_REVIEWED');
    const localFacts = node.visibleProperties.map((text, index) => ({ id: `${node.nodeId}:observed-${index}`,
      text, authority: 'source-image-observation', observationStatus: 'confirmed',
      sourceIdentity: { ...sourceIdentity }, imageHash: node.sha256, regionId: node.nodeId }));
    return { frameId: `${sourceIdentity.levelSlug}:${path.posix.basename(new URL(sourceUrl).pathname)}`,
      nodeId: node.nodeId, descriptorIsNotSourceRegionName: node.descriptorIsNotSourceRegionName === true,
      sourceIdentity: { ...sourceIdentity }, sourceUrl, assetHash: node.sha256,
      assetBuffer: buffer, width: node.width, height: node.height,
      localFacts, coreFactIds: propertyIndexes.map((index) => localFacts[index].id),
      sourceFactRefs: structuredClone(sourceFactRefs), knowledgeRules: structuredClone(knowledgeRules),
      unconfirmedProperties: [...node.unconfirmedProperties],
      credit: { imageLicenseVerified: true, permissionScope: 'this-image',
        imageUrl: sourceUrl, sourcePage: sourceIdentity.sourcePage,
        sourceStatement: creditManifest.sourceStatement, creator: creditManifest.creator,
        creatorLink: creditManifest.creatorLinkFromSource || '', license: creditManifest.license,
        licenseUrl: creditManifest.licenseUrl, modifications: '未修改原始像素',
        reuseRequirements: [...(creditManifest.reuseRequirements ?? [])] } };
  });
  return { version: 'source-route-catalog-v1', sourceIdentity: { ...sourceIdentity },
    frames, connectivityRefs: structuredClone(connectivityRefs),
    status: 'candidate-catalog-only', adjacencyVerified: false, sceneQualified: false };
}

/** Isolated development sample, never an all-game/random-level whitelist.
 * Reads only already acquired original blobs and archived lore. No network,
 * route selection, safe-water defaults, model calls or server startup. */
export async function loadLevel37DevelopmentRouteCatalog({ projectRoot = projectDirectory } = {}) {
  const root = path.resolve(projectRoot);
  const readJson = async (relative) => JSON.parse(await readFile(path.join(root, relative), 'utf8'));
  const [observations, creditManifest, archive] = await Promise.all([
    readJson('artifacts/source-validation/level-37-route-media-observations-2026-10-07.json'),
    readJson('artifacts/source-validation/level-37-image-credit-2026-10-07.json'),
    readJson('.cache/verified-levels-v1.json'),
  ]);
  const level = archive.entries?.find((entry) => entry.slug === 'level-37')?.level;
  if (!level?.loreSource?.entries || level.url !== observations.sourcePage) fail('SOURCE_CATALOG_ARCHIVE_UNBOUND');
  const sourceIdentity = { sourceId: observations.sourceId, canon: observations.canon,
    levelSlug: observations.level, sourcePage: observations.sourcePage, archiveVersion: level.loreSource.version };
  const reference = (id, pattern, additions = {}) => {
    const entry = level.loreSource.entries.find((candidate) => candidate.section?.includes('描述') && pattern.test(candidate.text));
    if (!entry) fail('SOURCE_CATALOG_REFERENCE_MISSING');
    return { id, text: entry.text, textDigest: hash(entry.text), sourceIdentity: { ...sourceIdentity },
      section: [...entry.section], authority: 'source-text', ...additions };
  };
  // Reviewed permissions: they describe general layout, not fixed adjacency.
  const connectivityRefs = [
    reference('level37:rooms-corridors-connected', /广阔的房间与走廊相连/u,
      { scope: 'general-layout', permitsLocalInstantiation: true }),
    reference('level37:regions-smoothly-connected', /不同区域之间以平滑的过渡相连/u,
      { scope: 'general-layout', permitsLocalInstantiation: true }),
  ];
  const sourceFactRefs = [reference('level37:surface-and-water', /墙壁、天花板与地面皆铺有相同的白色瓷砖/u)];
  const temperature = reference('level37:water-temperature', /水体的温度恒定在不冷不热/u);
  const deepWater = reference('level37:deep-water-risk', /强烈不建议任何流浪者尝试探索深水/u);
  const knowledgeRules = [
    { id: 'level37:known-temperate-water', text: '水温恒定在不冷不热程度。',
      authority: 'source-text-knowledge', sourceRef: temperature },
    { id: 'level37:known-deep-water-risk', text: '未经相应装备，在深水中容易迷失或溺死。',
      authority: 'source-text-knowledge', sourceRef: deepWater },
  ];
  const assetBuffers = {};
  for (const node of observations.nodes) {
    // Do not trust an arbitrary localFile field from imported source data.
    const sourceUrl = equivalentMediaUrl(node.imageUrl);
    assetBuffers[node.nodeId] = await readFile(path.join(root, '.cache/source-images', `${hash(sourceUrl)}.img`));
  }
  const catalog = buildSourceRouteCatalog({ observations, creditManifest, sourceIdentity,
    sourceImageUrls: (level.gallery ?? level.loreSource.images).map((image) => image.rawUrl || image.url),
    sourceFactRefs, connectivityRefs, knowledgeRules, assetBuffers,
    corePropertiesByNode: {
      'pictured-column-water-room': [0, 3],
      'pictured-railed-water-corridor': [1, 2],
      'pictured-round-arch-water-passage': [0, 2],
      'pictured-vaulted-pool-room': [0, 1, 2, 4],
    } });
  return { ...catalog, sampleScope: 'isolated-development-only',
    suggestedFrameOrder: ['level-37:Poolrooms-1.jpg', 'level-37:Poolrooms-2.jpg', 'level-37:Poolrooms-3.jpg'] };
}
