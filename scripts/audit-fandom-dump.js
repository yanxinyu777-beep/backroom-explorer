import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { streamMediaWikiDump } from '../server/mediawiki-dump.js';

const xmlPath = path.resolve('.cache/source-dumps/zhbackrooms-pages-current.xml');
const provenance = JSON.parse(await readFile(path.resolve('.cache/source-dumps/zhbackrooms-provenance.json'), 'utf8'));
if (!provenance.archiveVerified || provenance.siteInfo.database !== 'zhbackrooms') throw new Error('dump_provenance_not_verified');
const requested = process.argv.slice(2);
const wanted = new Set(requested.length ? requested : ['Level 0', 'Level 1', 'Level 2', 'Level 4', 'Level 5', 'Level 6', 'Level 7', 'Level 8', 'Level 9', 'Level 10', 'Level 11', 'Level 12', 'Level 13', 'Level 14', 'Level 15', 'Level 16', 'Level 37', 'Level 88', 'Level 189', 'Level ZH 0', 'Level ZH 17']);
const selected = []; const titles = []; const templates = {}; const filePages = {};
for await (const row of streamMediaWikiDump(createReadStream(xmlPath))) {
  if (row.type !== 'page') continue;
  const page = row.page;
  if (page.namespace === 10 && page.text.length <= 100000) templates[page.title.replace(/^[^:]+:/u, '')] = page.text;
  if (page.namespace === 6 && page.text.length <= 100000) filePages[page.title] = { text: page.text, revisionId: page.revisionId, timestamp: page.timestamp };
  if (page.namespace !== 0) continue;
  if (/^Level\s/u.test(page.title) && !page.redirect) titles.push(page.title);
  if (wanted.has(page.title)) selected.push(page);
}
const dir = path.resolve('artifacts/source-validation/fandom-dump-samples');
await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, 'selected-pages.json'), JSON.stringify({ sourceId: 'fandom-zh', siteInfo: provenance.siteInfo, dumpProvenance: provenance.download,
  pages: selected, missing: [...wanted].filter((title) => !selected.some((page) => page.title === title)) }, null, 2));
await writeFile(path.join(dir, 'templates.json'), JSON.stringify(templates));
await writeFile(path.join(dir, 'file-pages.json'), JSON.stringify(filePages));
await writeFile(path.join(dir, 'level-titles.json'), JSON.stringify(titles, null, 2));
console.log(JSON.stringify({ directory: dir, selected: selected.length, missing: [...wanted].filter((title) => !selected.some((page) => page.title === title)),
  currentLevelTitles: titles.length, templateCount: Object.keys(templates).length, filePageCount: Object.keys(filePages).length,
  pages: selected.map((page) => ({ title: page.title, chars: page.text.length, revisionId: page.revisionId, redirect: page.redirect })) }));
