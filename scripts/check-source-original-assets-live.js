// Explicit bounded source validation, not game generation or scene approval.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { primarySourceArchive } from '../server/primary-source-archive.js';
import { collectSourceOriginalReferences, createSourceOriginalResolver } from '../server/images/source-original-resolver.js';
import { collectSourceAssetCandidates, createSourceAssetAcquirer } from '../server/images/source-asset-acquirer.js';
import { createSourceTransferBudget } from '../server/images/source-transfer-budget.js';

const args = process.argv.slice(2);
if (args.some((value) => !['--live', '--configured-local-proxy'].includes(value))) throw new Error('SOURCE_ORIGINAL_CHECK_ARGUMENT_INVALID');
const live = args.includes('--live');
const archive = { entries: (await primarySourceArchive.list()).map((level) => ({ slug: level.slug, level })) };
const resolver = createSourceOriginalResolver({ cacheDirectory: path.resolve('.cache/source-original-resolutions-v1'),
  fetchImpl: async () => { throw new Error('METADATA_MUST_USE_RETAINED_RECEIPT'); } });
const references = collectSourceOriginalReferences({ archive }).filter((item) => item.sourceIdentity.levelSlug === 'level-68');
const retained = await resolver.resolve({ references });
const candidates = collectSourceAssetCandidates({ archive, originalResolutions: retained.resolutions }).candidates;
// The selected sample is declared before requests. No fallback level or scene
// route is selected when a file fails; production candidate walk is general.
const requested = [candidates.find((item) => item.sourceIdentity.levelSlug === 'level-68' && item.originalSourceAttribution),
  candidates.find((item) => item.sourceIdentity.levelSlug === 'level-37')].filter(Boolean);
const proxy = args.includes('--configured-local-proxy') ? new ProxyAgent('http://127.0.0.1:7897') : null;
const budget = createSourceTransferBudget({ maxRequests: 4, maxBytes: 10 * 1024 * 1024, maxResponseBytes: 5 * 1024 * 1024,
  fetchImpl: proxy ? (url, options) => undiciFetch(url, { ...options, dispatcher: proxy }) : globalThis.fetch });
const resultSets = [];
try {
  for (const candidate of requested) {
    const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory: path.resolve('.cache/source-original-validation-v2'),
      maxAssets: 1, maxNetworkCalls: 2, maxBytes: 5 * 1024 * 1024, networkFetch: budget.fetch });
    const { report } = await acquirer.acquire({ candidates: [candidate], live });
    resultSets.push(report);
  }
} finally { await proxy?.close(); }
const at = new Date().toISOString();
const result = { at, archiveLevels: archive.entries.length, mode: live ? 'bounded-public-original-validation' : 'offline',
  transport: proxy ? 'explicit-existing-windows-local-proxy-7897' : 'direct-task-fetch',
  transfer: budget.snapshot(), resultSets, metadataNetworkCalls: retained.report.networkCalls,
  approvedForDisplay: false, gameSceneChanged: false, userSaveReadOrChanged: false, modelRequests: 0,
  limitations: 'Native originals and public attribution only; no person/OCR/geometry/final-prose approval or same-scene three-view claim.' };
await mkdir('artifacts/source-validation', { recursive: true });
const output = `artifacts/source-validation/${at.replace(/[:.]/gu, '-')}-source-original-assets.json`;
await writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, transfer: result.transfer, metadataNetworkCalls: result.metadataNetworkCalls,
  results: resultSets.flatMap((set) => set.results).map((row) => ({ slug: row.sourceIdentity.levelSlug, sourceUrl: row.sourceUrl,
    status: row.status, reason: row.reason, width: row.width, height: row.height, bytes: row.bytes,
    assetHash: row.assetHash, immutable: row.immutable, approvedForDisplay: row.approvedForDisplay })) }));
