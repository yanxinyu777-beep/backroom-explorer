// One bounded root-owned source transfer check. No generation/vision API.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { collectSourceAssetCandidates, createSourceAssetAcquirer } from '../server/images/source-asset-acquirer.js';

const archive = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
const { candidates } = collectSourceAssetCandidates({ archive, levelSlug: 'level-c-1581' });
const selected = candidates.filter(({ sourceUrl }) => sourceUrl.endsWith('/IMG_4047.jpeg')).slice(0, 1);
if (!selected.length) throw new Error('No archive-bound source candidate');
const hops = [];
const acquirer = createSourceAssetAcquirer({ maxAssets: 1, maxNetworkCalls: 2, concurrency: 1, maxRedirects: 2,
  networkFetch: async (url, options) => {
    const response = await fetch(url, options);
    const next = response.headers.get('location');
    let redirectHost; let redirectProtocol;
    if (next) { const resolved = new URL(next, url); redirectHost = resolved.hostname; redirectProtocol = resolved.protocol; }
    hops.push({ host: new URL(url).hostname, status: response.status, redirectHost, redirectProtocol });
    return response;
  } });
const live = process.argv.includes('--live');
const { report } = await acquirer.acquire({ candidates: selected, live });
const result = { ...report, rootSourceHttpLimit: 2, sourceHops: hops, modelCalls: 0,
  note: 'Separate root source-transfer test, not an extra child budget or a scene/permission approval.' };
// An offline rerun must not overwrite the preserved real network evidence.
const output = `artifacts/source-validation/source-acquisition-root-redirect-2026-10-09-${live ? 'live' : 'offline'}.json`;
await mkdir('artifacts/source-validation', { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ output, sourceHops: hops, networkCalls: report.networkCalls,
  rows: report.results.map(({ status, reason, width, height, assetHash }) => ({ status, reason, width, height, assetHash })), modelCalls: 0 }));
