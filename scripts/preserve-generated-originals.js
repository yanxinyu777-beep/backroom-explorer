// Explicit, local-only preservation. Default invocation is inventory only.
// Does not regenerate, download, approve, delete or modify the old backup.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { generatedOriginalStore } from '../server/images/generated-original-store.js';
import { preserveCachedGeneratedOriginal } from '../server/cogview.js';

export const PRESERVATION_CASE = 'generated-originals-v1-20261106';
const root = fileURLToPath(new URL('../', import.meta.url));
const cacheDirectory = path.join(root, '.cache/cogview');
const fail = code => Object.assign(new Error(code), { code });
export function parsePreservationArguments(args) {
  const allowed = ['--preserve', `--case=${PRESERVATION_CASE}`];
  if (!Array.isArray(args) || args.some(arg => !allowed.includes(arg)) || new Set(args).size !== args.length)
    throw fail('PRESERVATION_ARGUMENT_INVALID');
  if (args.includes('--preserve') && args.length !== 2) throw fail('PRESERVATION_EXPLICIT_CASE_REQUIRED');
  return { preserve: args.includes('--preserve') };
}
export async function cachedOriginalInventory(directory = cacheDirectory) {
  const names = await readdir(directory);
  const assets = new Map();
  for (const name of names) {
    const match = name.match(/^([a-f0-9]{40})\.(json|img)$/u);
    if (!match) continue;
    const row = assets.get(match[1]) ?? { id: match[1], metadata: false, pixels: false };
    row[match[2] === 'json' ? 'metadata' : 'pixels'] = true; assets.set(row.id, row);
  }
  return [...assets.values()].sort((a, b) => a.id.localeCompare(b.id));
}
export async function preserveOriginalInventory({ directory = cacheDirectory, store = generatedOriginalStore,
  onItem = async () => {} } = {}) {
  const inventory = await cachedOriginalInventory(directory), items = [];
  for (const row of inventory) {
    let item;
    try {
      if (!row.metadata || !row.pixels) throw fail('PRESERVATION_PAIR_MISSING');
      const saved = await preserveCachedGeneratedOriginal(row.id, { cacheDirectory: directory, originalStore: store });
      item = { id: row.id, assetHash: saved.assetHash, preserved: true, grantsQualityApproval: false };
    } catch (error) {
      item = { id: row.id, preserved: false, code: error.code || 'PRESERVATION_LOCAL_STORE_FAILED',
        reason: /^[a-z_]{1,100}$/u.test(error.reason || '') ? error.reason : null, grantsQualityApproval: false };
    }
    items.push(item); await onItem(item);
  }
  return { caseId: PRESERVATION_CASE, assetCount: inventory.length,
    preserved: items.filter(item => item.preserved).length, passed: items.every(item => item.preserved),
    imageGenerationCalls: 0, visionCalls: 0, sourceHttp: 0, qualityApprovalsWritten: 0,
    cacheFilesDeleted: 0, items };
}
async function main() {
  const { preserve } = parsePreservationArguments(process.argv.slice(2));
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw fail('PRESERVATION_HTTP_FORBIDDEN'); };
  if (!preserve) {
    const inventory = await cachedOriginalInventory();
    console.log(JSON.stringify({ caseId: PRESERVATION_CASE, defaultOffline: true, preservationExecuted: false,
      assetCount: inventory.length, completePairs: inventory.filter(row => row.metadata && row.pixels).length,
      required: `--preserve --case=${PRESERVATION_CASE}`, networkCalls, qualityApprovalsWritten: 0 }));
    return;
  }
  const inventory = await cachedOriginalInventory();
  // This authorization covers the inventoried 300 originals, not a future
  // arbitrary cache. Never expand the target silently through a CLI option.
  if (inventory.length !== 300) throw fail('PRESERVATION_EXPECTED_300_ASSETS');
  const output = path.join(root, 'artifacts/cache-preservation', PRESERVATION_CASE);
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'once.json'), JSON.stringify({ caseId: PRESERVATION_CASE,
    startedAt: new Date().toISOString(), inventory }, null, 2), { flag: 'wx' });
  const report = await preserveOriginalInventory({ onItem: item => writeFile(path.join(output, `${item.id}.json`),
    JSON.stringify(item, null, 2), { flag: 'wx' }) });
  report.networkCalls = networkCalls; report.passed &&= networkCalls === 0;
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output: path.relative(root, output), passed: report.passed,
    assetCount: report.assetCount, preserved: report.preserved, networkCalls, qualityApprovalsWritten: 0 }));
  if (!report.passed) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
