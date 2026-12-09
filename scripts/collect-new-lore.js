import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LORE_LIBRARY_SOURCES, loreLibrary } from '../server/lore-library.js';
import { loreCollector, loreFetchErrorCode } from '../server/lore-collector.js';

const args = process.argv.slice(2);
function argument(name, fallback) { const value = args.find((arg) => arg.startsWith(`--${name}=`)); return value ? value.slice(name.length + 3) : fallback; }
const selected = argument('source', 'all');
const sourceIds = selected === 'all' ? Object.keys(LORE_LIBRARY_SOURCES) : [selected];
if (sourceIds.some((id) => !LORE_LIBRARY_SOURCES[id])) throw new Error('Unknown source: use fandom-zh or backroomszh-org');
const suppliedTitles = args.filter((arg) => !arg.startsWith('--'));
const limit = Math.max(1, Math.min(200, Number(argument('limit', 20)) || 20));
const timeoutMs = Math.max(1000, Math.min(30000, Number(argument('timeout', 8000)) || 8000));
const report = { startedAt: new Date().toISOString(), modelCalls: 0, imageGenerationCalls: 0, sources: [],
  meaning: 'Only complete source-identified API pages count; indexed snippets and challenge HTML are excluded.' };
const directory = path.resolve('artifacts/source-validation');
await mkdir(directory, { recursive: true });
const artifact = path.join(directory, `${report.startedAt.replace(/[:.]/gu, '-')}-new-source-ingestion.json`);
for (const sourceId of sourceIds) {
  const row = { sourceId, results: [], before: await loreLibrary.list({ sourceId }) };
  report.sources.push(row);
  try {
    row.site = await loreCollector.probe(sourceId, { timeoutMs });
    const titles = suppliedTitles.length ? suppliedTitles : await loreCollector.discover(sourceId, { limit, timeoutMs, prefix: argument('prefix', 'Level ') });
    row.results = await loreCollector.collect(sourceId, titles, { maxPages: limit, timeoutMs, forceRefresh: args.includes('--refresh') });
  } catch (error) { row.error = loreFetchErrorCode(error); }
  row.after = await loreLibrary.list({ sourceId });
  row.passed = row.results.filter((result) => result.ok).length;
  row.failed = row.results.filter((result) => !result.ok && result.status !== 'skipped').length;
  console.log(JSON.stringify({ sourceId, error: row.error, passed: row.passed, failed: row.failed,
    archivedPages: row.after.length, archivedChars: row.after.reduce((sum, page) => sum + page.chars, 0) }));
  await writeFile(artifact, JSON.stringify(report, null, 2));
}
report.finishedAt = new Date().toISOString();
report.passed = report.sources.reduce((sum, row) => sum + row.passed, 0);
report.unavailableSources = report.sources.filter((row) => row.error).length;
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact, passed: report.passed, unavailableSources: report.unavailableSources }));
process.exitCode = report.unavailableSources || report.sources.some((row) => row.failed) ? 1 : 0;
