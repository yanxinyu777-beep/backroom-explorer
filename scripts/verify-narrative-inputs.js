// Offline audit of actual persisted sources; no model/image/save writes.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { hasCompleteLore } from '../server/lore-source.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';

let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error('offline_input_audit'); };
const results = [];
for (const cached of (await levelResourceCache.list()).filter(hasCompleteLore)) {
  const level = normalizeRuntimeLevel(cached);
  const card = buildSceneCardFromContext({ level, actionText: '观察周围环境' });
  const facts = card.levelFacts.allowedFacts;
  assert.ok(facts.length <= 10 && facts.join('').length <= 1000, `budget:${level.slug}`);
  results.push({ slug: level.slug, count: facts.length, chars: facts.join('').length, facts });
}
const factsFor = (slug) => results.find((entry) => entry.slug === slug)?.facts.join('') || '';
assert.match(factsFor('level-189'), /免费/u);
assert.match(factsFor('level-189'), /扫描器/u);
assert.match(factsFor('level-189'), /售货机/u);
assert.doesNotMatch(factsFor('level-37'), /每一个角落都能够被光辉触及|所有图片均由/u);
assert.doesNotMatch(factsFor('level-c-1235'), /自创元素|查找病句/u);
assert.equal(networkCalls, 0);
const report = { at: new Date().toISOString(), networkCalls, modelCalls: 0, levels: results.length,
  empty: results.filter((entry) => entry.count === 0).map((entry) => entry.slug),
  sparse: results.filter((entry) => entry.chars < 100).map((entry) => ({ slug: entry.slug, chars: entry.chars })), results };
const dir = path.resolve('artifacts/source-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${report.at.replace(/[:.]/gu, '-')}-narrative-inputs.json`);
await writeFile(artifact, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({ ...report, results: undefined, artifact }, null, 2));
if (report.empty.length) process.exitCode = 1;
