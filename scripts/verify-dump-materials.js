import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { dumpMaterialCache } from '../server/dump-material-cache.js';
import { fetchArchivedFandomSupplement } from '../server/lore-collector.js';

const directory = 'artifacts/source-validation/fandom-dump-samples';
const report = JSON.parse(await readFile(`${directory}/import-report.json`, 'utf8'));
const started = performance.now(); let reads = 0; const failures = [];
for (const row of report.rows) {
  const saved = await dumpMaterialCache.get('fandom-zh', row.title);
  if (!saved || saved.material.rawWikitext.length !== row.rawChars || saved.material.revisionId !== row.revisionId
    || saved.material.loreSource || saved.completeness.validatedForGame !== false || saved.completeness.imagesVerified !== false) failures.push(row.title);
  else reads++;
}
const durationMs = Math.round(performance.now() - started);
let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { networkCalls++; throw new Error('injected_network_failure'); };
const runtime = []; const lookupStarted = performance.now();
try {
  for (const slug of ['level-0', 'level-37', 'level-88', 'level-189']) {
    const value = await fetchArchivedFandomSupplement(slug);
    runtime.push({ slug, status: value?.retrievalStatus ?? 'not-archived', validatedForGame: value?.validatedForGame ?? false });
  }
} finally { globalThis.fetch = originalFetch; }
const result = { at: new Date().toISOString(), successfulReads: reads, requested: report.rows.length, failures,
  durationMs, runtimeLookupMs: Math.round(performance.now() - lookupStarted), networkCalls, runtime,
  validatedForGame: 0, imagesVerified: 0 };
await writeFile(`${directory}/offline-validation.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
if (failures.length || networkCalls) process.exitCode = 1;
