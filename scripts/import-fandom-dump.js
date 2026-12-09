import { createReadStream } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { streamMediaWikiDump } from '../server/mediawiki-dump.js';
import { compileWikitextMaterial } from '../server/wikitext-material.js';
import { dumpMaterialCache } from '../server/dump-material-cache.js';
import { normalizePageTitle } from '../server/lore-library.js';

const root = path.resolve('artifacts/source-validation/fandom-dump-samples');
const provenance = JSON.parse(await readFile('.cache/source-dumps/zhbackrooms-provenance.json', 'utf8'));
if (!provenance.archiveVerified || provenance.siteInfo.database !== 'zhbackrooms' || !provenance.xmlSha256) throw new Error('dump_provenance_unverified');
const hash = createHash('sha256');
for await (const chunk of createReadStream(provenance.xmlPath)) hash.update(chunk);
if (hash.digest('hex') !== provenance.xmlSha256) throw new Error('dump_xml_hash_mismatch');
const templates = JSON.parse(await readFile(path.join(root, 'templates.json'), 'utf8'));
const samples = JSON.parse(await readFile(path.join(root, 'selected-pages.json'), 'utf8'));
const titles = JSON.parse(await readFile(path.join(root, 'level-titles.json'), 'utf8'));
const limit = Math.min(2500, Math.max(20, Number(process.argv.find((arg) => arg.startsWith('--limit='))?.split('=')[1]) || 100));
const wanted = new Set([...samples.pages.map((page) => page.title), ...titles.slice(0, limit)]);
// Exact links in the representative articles include named items/entities
// such as 吸巾 and Hydrolitis Plague, not only Entity n / Object n titles.
const related = new Set();
for (const page of samples.pages) {
  const { material } = compileWikitextMaterial(page, { siteInfo: provenance.siteInfo, templates });
  for (const link of material.links) {
    if (!link.target || !link.url || link.external) continue;
    const target = link.target.split('#')[0];
    if (!target || /^(?:Level\s|:)/iu.test(target) || target.includes(':') || target.includes('/')) continue;
    try { if (related.size < 150) related.add(normalizePageTitle(target)); } catch { /* Diagnosed by compiler, never a fetch target. */ }
  }
}
for (const title of related) wanted.add(title);
const rows = []; const failures = []; const imageReferences = []; const visited = new Set(); let siteInfo;
// Named links commonly point at a Chinese same-source redirect. Follow at
// most three local XML passes; never use a different Wiki to fill the target.
for (let pass = 0; pass < 3; pass++) {
const before = rows.length;
for await (const row of streamMediaWikiDump(createReadStream(provenance.xmlPath))) {
  if (row.type === 'siteinfo') { siteInfo = row.siteInfo; continue; }
  const page = row.page;
  if (page.namespace !== 0 || visited.has(page.title) || (!related.has(page.title) && page.redirect) || !wanted.has(page.title)) continue;
  try {
    const { material, completeness } = compileWikitextMaterial(page, { siteInfo, templates,
      dumpProvenance: { ...provenance.download, xmlSha256: provenance.xmlSha256, url: provenance.url } });
    await dumpMaterialCache.save(material, completeness);
    visited.add(page.title);
    rows.push({ title: page.title, kind: related.has(page.title) ? 'related-main-article' : 'level-article', redirect: page.redirect,
      revisionId: page.revisionId, rawChars: page.text.length,
      compiledChars: material.chars, sections: material.sections.length, entries: material.entries.length,
      footnotes: material.footnotes.length, images: material.imageReferences.length,
      unresolved: completeness.unresolvedCount, compiledComplete: completeness.compiledComplete,
      validatedForGame: false, imagesVerified: false });
    imageReferences.push(...material.imageReferences.map((image) => ({ pageTitle: page.title, ...image })));
    if (page.redirect && related.size < 200) {
      try {
        const target = normalizePageTitle(page.redirect.split('#')[0]);
        if (!target.includes(':') && !wanted.has(target)) { related.add(target); wanted.add(target); }
      } catch { /* The alias is preserved, but a malformed target is not followed. */ }
    }
    if (rows.length % 100 === 0) console.log(JSON.stringify({ stage: 'raw-archive-import', pages: rows.length }));
  } catch (error) { failures.push({ title: page.title, error: error.message }); }
}
if (rows.length === before || [...wanted].every((title) => visited.has(title))) break;
}
await mkdir(root, { recursive: true });
const report = { at: new Date().toISOString(), sourceId: 'fandom-zh', dumpLastModified: provenance.download.lastModified,
  requested: wanted.size, archived: rows.length, failures, rawChars: rows.reduce((n, row) => n + row.rawChars, 0),
  levelsArchived: rows.filter((row) => row.kind === 'level-article').length,
  relatedArchived: rows.filter((row) => row.kind === 'related-main-article').length,
  missingRelated: [...related].filter((title) => !rows.some((row) => row.title === title)),
  compiledChars: rows.reduce((n, row) => n + row.compiledChars, 0), compiledComplete: rows.filter((row) => row.compiledComplete).length,
  manualSamples: samples.pages.map((page) => rows.find((row) => row.title === page.title)), missingSamples: samples.missing,
  verifiedImages: 0, validatedForGame: 0, modelCalls: 0, rows };
await writeFile(path.join(root, 'import-report.json'), JSON.stringify(report, null, 2));
await writeFile(path.join(root, 'image-references.json'), JSON.stringify(imageReferences, null, 2));
console.log(JSON.stringify({ ...report, rows: undefined }));
