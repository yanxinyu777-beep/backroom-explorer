import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { primarySourceArchive } from '../server/primary-source-archive.js';
import { collectSourceOriginalReferences, createSourceOriginalResolver } from '../server/images/source-original-resolver.js';
import { createSourceTransferBudget } from '../server/images/source-transfer-budget.js';
import { fetch as undiciFetch, ProxyAgent } from 'undici';

const args = process.argv.slice(2);
if (args.some((value) => !/^(?:--live|--configured-local-proxy|--levels=level-[a-z0-9.-]+(?:,level-[a-z0-9.-]+)*)$/iu.test(value))) throw new Error('SOURCE_ORIGINAL_CHECK_ARGUMENT_INVALID');
const live = args.includes('--live');
const levelSlugs = (args.find((arg) => arg.startsWith('--levels='))?.slice(9)
  || 'level-922,level-c-917,level-68').split(',');
const archive = { entries: (await primarySourceArchive.list()).map((level) => ({ slug: level.slug, level })) };
const references = collectSourceOriginalReferences({ archive }).filter((reference) => levelSlugs.includes(reference.sourceIdentity.levelSlug));
const selected = levelSlugs.flatMap((slug) => references.filter((reference) => reference.sourceIdentity.levelSlug === slug).slice(0, 1)).slice(0, 3);
// Explicit, already inspected task transport. Never install a proxy or set a
// process/global dispatcher; destination URL/DNS/canon gates are unchanged.
const proxy = args.includes('--configured-local-proxy') ? new ProxyAgent('http://127.0.0.1:7897') : null;
const transferBudget = createSourceTransferBudget({ maxRequests: 3, maxBytes: 3 * 1024 * 1024, maxResponseBytes: 1024 * 1024,
  fetchImpl: proxy ? (url, options) => undiciFetch(url, { ...options, dispatcher: proxy }) : globalThis.fetch });
const resolver = createSourceOriginalResolver({ cacheDirectory: path.resolve('.cache/source-original-resolutions-v1'),
  maxReferences: 3, fetchImpl: transferBudget.fetch });
const { report } = await resolver.resolve({ references: selected, live });
await proxy?.close();
const at = new Date().toISOString();
const result = { at, mode: live ? 'bounded-live-original-metadata' : 'offline-original-metadata', archiveLevels: archive.entries.length,
  retainedCommonsReferences: collectSourceOriginalReferences({ archive }).length, transfer: transferBudget.snapshot(), report,
  transport: proxy ? 'explicit-existing-windows-local-proxy-7897' : 'direct-task-fetch',
  approvedForDisplay: false, newModels: 0, userSaveReadOrChanged: false };
await mkdir('artifacts/source-validation', { recursive: true });
const output = `artifacts/source-validation/${at.replace(/[:.]/gu, '-')}-source-original-resolution.json`;
await writeFile(output, JSON.stringify(result, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, transfer: result.transfer, results: report.results.map((row) => ({ level: row.sourceIdentity.levelSlug,
  status: row.status, reason: row.reason, width: row.resolution?.width, height: row.resolution?.height, bytes: row.resolution?.bytes,
  sourceUrl: row.resolution?.sourceUrl, creator: row.resolution?.creator, license: row.resolution?.license })) }));
