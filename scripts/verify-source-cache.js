import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Simulate a new server process with ALL external requests disabled. Never
// substitute canned source content. Only the real persisted archive may work.
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('offline_acceptance_test'); };
const { getLevelData, ensureLevelCacheReady } = await import('../server/backrooms.js');
const { hasCompleteLore } = await import('../server/lore-source.js');
const { getLocalReadyPool, shuffleReadyLevelSlugs } = await import('../server/story.js');
const { levelResourceCache } = await import('../server/level-resource-cache.js');
const started = Date.now();
await ensureLevelCacheReady();
const hydratedMs = Date.now() - started;
const results = [];
for (const slug of ['level-189', 'level-c-1235', 'level-c-11', 'level-37']) {
  const t = Date.now();
  const level = await getLevelData(slug, { fetchBranches: false, fetchSupplementary: false });
  if (!hasCompleteLore(level)) throw new Error(`missing_archive:${slug}`);
  results.push({ slug, elapsedMs: Date.now() - t, chars: level.loreSource.chars, entities: level.entities });
}
const poolStart = Date.now();
const pool = getLocalReadyPool();
const poolMs = Date.now() - poolStart;
if (pool.length < 8 || pool.some((level) => !hasCompleteLore(level))) throw new Error('incomplete_random_opening_pool');
const bag = shuffleReadyLevelSlugs(pool);
if (new Set(bag).size !== pool.length) throw new Error('random_bag_lost_levels');
if (networkCalls) throw new Error(`offline_cache_attempted_network:${networkCalls}`);
if (poolMs > 1000 || hydratedMs > 2000) throw new Error(`cache_performance_regression:${hydratedMs}/${poolMs}`);
const cached = await levelResourceCache.list();
const complete = cached.filter(hasCompleteLore);
const coverage = { total: cached.length, archived: complete.length, missing: cached.filter((level) => !hasCompleteLore(level)).map((level) => level.slug),
  chars: complete.reduce((sum, level) => sum + level.loreSource.chars, 0), imageLinks: complete.reduce((sum, level) => sum + level.loreSource.images.length, 0) };
const report = { at: new Date().toISOString(), networkCalls, modelCalls: 0, hydratedMs, poolMs, results, coverage, readyOpeningLevels: pool.length, shuffleBagUnique: new Set(bag).size };
const dir = path.resolve('artifacts/source-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${report.at.replace(/[:.]/gu, '-')}-offline-cache.json`);
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact, ...report }, null, 2));
