// Explicit source-only migration and reproducible real-fixture publication.
// No story, image, visual-model calls or writes to player/action ledgers.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createLevelResourceCache } from '../server/level-resource-cache.js';
import { primarySourceArchive, primarySourceContentHash, isArchivablePrimaryLevel } from '../server/primary-source-archive.js';
import { fetchCnWiki, CN_WIKI_ORIGIN } from '../server/wiki-transport.js';
import { extractLoreSource } from '../server/lore-source.js';

const flags = process.argv.slice(2);
if (flags.some((flag) => !['--migrate', '--fetch-missing', '--freeze-fixture'].includes(flag))) throw new Error('INVALID_ARGUMENT');
const targets = JSON.parse(await readFile(new URL('../test/fixtures/primary-source-targets.json', import.meta.url), 'utf8'));
const report = { scope: 'durable-primary-source-archive', at: new Date().toISOString(), migrated: 0, fetched: [],
  modelHttp: 0, playerSaveChanged: false, hotCacheLimit: 200 };
if (flags.includes('--migrate')) {
  const hot = await createLevelResourceCache().list();
  for (const level of hot) if (isArchivablePrimaryLevel(level)) { await primarySourceArchive.put(level); report.migrated++; }
}
if (flags.includes('--fetch-missing')) {
  // The fixed audit manifest names semantic edge cases, not a hardcoded
  // exception in runtime retrieval. Missing pages use the shared transport.
  for (const slug of targets.required) {
    if (await primarySourceArchive.get(slug)) continue;
    const response = await fetchCnWiki(`${CN_WIKI_ORIGIN}/${slug}`, { timeoutMs: 15000 });
    const html = await response.text();
    const documentSha = crypto.createHash('sha256').update(html).digest('hex');
    const loreSource = extractLoreSource(html, { url: `${CN_WIKI_ORIGIN}/${slug}` });
    loreSource.transport = { ...response.sourceTransport, documentSha };
    if (loreSource.truncated || !loreSource.entries.length) throw new Error('INCOMPLETE_REAL_SOURCE');
    const level = { slug, title: response.sourceTransport.title, label: response.sourceTransport.title,
      url: loreSource.url, summarySource: 'wiki', summary: loreSource.entries.slice(0, 3).map((entry) => entry.text), loreSource };
    await primarySourceArchive.put(level);
    await mkdir('data/source-fetch-receipts-v1', { recursive: true });
    await writeFile(`data/source-fetch-receipts-v1/${slug}-${documentSha}.html`, html, { encoding: 'utf8', flag: 'wx' });
    report.fetched.push({ slug, sourceUrl: loreSource.url, transport: response.sourceTransport.via,
      documentSha, sourceHash: primarySourceContentHash(level), entries: loreSource.entries.length, chars: loreSource.chars });
  }
}
const levels = await primarySourceArchive.list(); report.archivedLevels = levels.length;
report.missingRequired = targets.required.filter((slug) => !levels.some((level) => level.slug === slug));
if (flags.includes('--freeze-fixture')) {
  if (report.missingRequired.length || levels.length < targets.count) throw new Error('REAL_SOURCE_CORPUS_INCOMPLETE');
  const bySlug = new Map(levels.map((level) => [level.slug, level]));
  const selected = [...targets.required.map((slug) => bySlug.get(slug)),
    ...levels.filter((level) => !targets.required.includes(level.slug))].slice(0, targets.count);
  const corpus = { version: 'fixed-real-primary-source-audit-v1', generatedAt: new Date().toISOString(),
    origin: 'permanent primary source revisions; migrated authentic archives plus shared transport for missing pages',
    entries: selected.map((original) => {
      const level = { slug: original.slug, title: original.title || original.label || original.slug,
        label: original.label || original.title || original.slug, url: original.loreSource.url,
        summarySource: 'wiki', summary: original.summary, loreSource: original.loreSource };
      return { sourceHash: primarySourceContentHash(level), level };
    }) };
  const bytes = `${JSON.stringify(corpus)}\n`;
  const fixture = 'test/fixtures/primary-source-audit-v1.json';
  await writeFile(fixture, bytes, { encoding: 'utf8', flag: 'wx' });
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  await writeFile('test/fixtures/primary-source-audit-v1.manifest.json', JSON.stringify({ version: corpus.version,
    sha256, count: selected.length, sources: selected.map((level) => ({ slug: level.slug,
      sourceUrl: level.loreSource.url, sourceHash: primarySourceContentHash(level) })) }), { encoding: 'utf8', flag: 'wx' });
  report.fixture = { path: fixture, sha256, count: selected.length };
}
await mkdir('artifacts/source-validation', { recursive: true });
const output = `artifacts/source-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-durable-source-archive.json`;
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, ...report }));
