import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectSourceAssetCandidates, createSourceAssetAcquirer, sourceAssetPreflight } from '../server/images/source-asset-acquirer.js';
import { createSourceOriginalAssetStore } from '../server/source-original-assets.js';
import { createPrimarySourceArchive } from '../server/primary-source-archive.js';
import { collectSourceOriginalReferences, createSourceOriginalResolver } from '../server/images/source-original-resolver.js';

export function parseSourceAcquisitionArgs(args) {
  const known = /^(?:--live|--level=level-(?:c-)?\d+(?:[.-][a-z0-9]+)*|--limit=[1-3]|--output=[a-z0-9._/-]+\.json)$/iu;
  if (args.some((arg) => !known.test(arg))) throw new Error('SOURCE_ASSET_CLI_ARGUMENT_INVALID');
  const value = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  return { live: args.includes('--live'), levelSlug: value('level'), limit: Number(value('limit') || 3), output: value('output') };
}

/** Explicit --live, no account/config import, no model calls and no user save.
 * Reports only public archive links plus byte SHA and retained source refs. */
export async function runSourceAssetAcquisition({ projectRoot, live = false, levelSlug, limit = 3, output } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 3) throw new Error('SOURCE_ASSET_CLI_LIMIT_INVALID');
  const root = path.resolve(projectRoot ?? fileURLToPath(new URL('../', import.meta.url)));
  const evidenceDirectory = path.join(root, 'artifacts/source-validation');
  let outputPath = null;
  if (output) {
    outputPath = path.resolve(root, output);
    const relative = path.relative(evidenceDirectory, outputPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !outputPath.endsWith('.json')) {
      throw new Error('SOURCE_ASSET_OUTPUT_OUT_OF_SCOPE');
    }
  }
  let names;
  try { names = await readdir(evidenceDirectory); } catch (error) { if (error.code === 'ENOENT') names = []; else throw error; }
  const manifests = await Promise.all(names.filter((name) => /^[a-z0-9._-]*image-credit[a-z0-9._-]*\.json$/iu.test(name))
    .map(async (name) => JSON.parse(await readFile(path.join(evidenceDirectory, name), 'utf8'))));
  const levels = await createPrimarySourceArchive({ directory: path.join(root, 'data/primary-source-archive-v1') }).list();
  const archive = { entries: levels.map((level) => ({ slug: level.slug, level })) };
  // Reuse already-retained original metadata with zero extra source HTTP.
  // --live keeps its existing three image-hop limit; it does not silently
  // grant an additional metadata/request budget during a player operation.
  const originalReferences = collectSourceOriginalReferences({ archive, levelSlug });
  const metadata = await createSourceOriginalResolver({ cacheDirectory: path.join(root, '.cache/source-original-resolutions-v1'),
    maxReferences: 15 }).resolve({ references: originalReferences, live: false });
  const plan = collectSourceAssetCandidates({ archive, creditManifests: manifests, levelSlug,
    originalResolutions: metadata.resolutions });
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: path.join(root, '.cache/source-images'), maxAssets: limit,
    originalAssetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(root, '.cache/source-original-assets') }) });
  const { report } = await acquirer.acquire({ candidates: plan.candidates, live });
  report.archiveLevelCount = plan.archiveLevelCount;
  report.selectedLevelCount = plan.selectedLevelCount;
  report.originalReferenceCount = plan.originalReferenceCount;
  report.originalMetadataNetworkCalls = metadata.report.networkCalls;
  report.unresolvedOriginalReferenceCount = plan.unresolvedOriginalReferences.length;
  report.excludedCandidateCount = plan.excluded.length;
  report.exclusionsByReason = plan.excluded.reduce((counts, item) => {
    counts[item.reason] = (counts[item.reason] ?? 0) + 1; return counts;
  }, {});
  report.unsupportedSourceHosts = [...new Set(plan.excluded.filter((item) => item.reason === 'source-host-not-in-existing-image-transport')
    .map((item) => item.host))].sort();
  report.preflight = sourceAssetPreflight(report);
  if (outputPath) {
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(report, null, 2), 'utf8');
  }
  return { report, outputPath };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { report, outputPath } = await runSourceAssetAcquisition(parseSourceAcquisitionArgs(process.argv.slice(2)));
  console.log(JSON.stringify({ artifact: outputPath, ...report }, null, 2));
  if (report.results.some((row) => ['failed', 'stopped'].includes(row.status))) process.exitCode = 1;
}
