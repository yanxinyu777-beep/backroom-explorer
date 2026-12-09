import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { extractLoreSource } from '../server/lore-source.js';
import { fetchCnWiki } from '../server/wiki-transport.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';

const slug = process.argv[2] || 'level-189';
if (!/^level-(?:[a-z]-)?\d+(?:-\d+|\.\d+)?$/u.test(slug)) throw new Error('Invalid level slug');
const action = process.argv[3] || '观察周围环境';
const original = await levelResourceCache.get(slug);
if (!original) throw new Error('Existing cached level required');
const url = `https://backrooms-wiki-cn.wikidot.com/${slug}`;
const response = await fetchCnWiki(url, { timeoutMs: 15000 });
if (!response.ok) throw new Error(`source_http_${response.status}`);
const loreSource = extractLoreSource(await response.text(), { url });
loreSource.transport = response.sourceTransport;
if (!loreSource.entries.length) throw new Error('empty_lore_archive');
const updated = normalizeRuntimeLevel({ ...original, loreSource });
const card = buildSceneCardFromContext({ level: updated, actionText: action, context: {}, turnContract: {} });
if (process.argv.includes('--persist')) await levelResourceCache.set(updated);
const report = { slug, url, oldBlockChars: (original.blocks || []).join('').length, archiveChars: loreSource.chars,
  archiveEntries: loreSource.entries.length, archiveTruncated: loreSource.truncated, activeScope: updated.sceneScope, transport: loreSource.transport,
  sections: [...new Set(loreSource.entries.map((entry) => entry.section.join('/')))], images: loreSource.images.length, entities: updated.entities,
  selection: card.levelFacts.selectionAudit, facts: card.levelFacts.allowedFacts, persisted: process.argv.includes('--persist'), modelCalls: 0 };
const dir = path.resolve('artifacts/source-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${new Date().toISOString().replace(/[:.]/gu, '-')}-${slug}.json`);
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact, ...report }, null, 2));
