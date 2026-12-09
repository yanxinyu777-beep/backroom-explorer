import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dumpMaterialCache } from '../server/dump-material-cache.js';
import { buildSourceDossier, DOSSIER_VERSION } from '../server/source-dossier.js';
import { DEFAULT_DOSSIER_DIR } from '../server/dossier-library.js';

const report = JSON.parse(await readFile('artifacts/source-validation/fandom-dump-samples/import-report.json', 'utf8'));
await mkdir(DEFAULT_DOSSIER_DIR, { recursive: true });
const entries = []; const failures = []; let blocks = 0; let eligible = 0;
const atomic = async (target, value) => {
  const temporary = `${target}.tmp-${randomUUID()}`;
  await writeFile(temporary, JSON.stringify(value)); await rename(temporary, target);
};
for (const row of report.rows) {
  try {
    const raw = await dumpMaterialCache.get('fandom-zh', row.title);
    if (!raw) throw new Error('raw_record_invalid');
    const dossier = buildSourceDossier(raw);
    await atomic(path.join(DEFAULT_DOSSIER_DIR, `${dossier.id}.json`), dossier);
    const readable = dossier.groups.flatMap((group) => group.blocks);
    blocks += readable.length; eligible += readable.filter((block) => block.editorialEligible).length;
    entries.push({ id: dossier.id, sourceId: dossier.sourceId, canon: dossier.canon, pageTitle: dossier.pageTitle,
      kind: dossier.kind, preview: dossier.preview, partial: dossier.coverage.partial, redirect: Boolean(dossier.redirect),
      searchText: [dossier.pageTitle, ...readable.slice(0, 8).map((block) => block.text)].join(' ').slice(0, 850) });
  } catch (error) { failures.push({ title: row.title, error: error.message }); }
}
// Common standard levels first, then Chinese groups, related articles and
// explicit versions. Search still includes every archived exact identity.
const score = (entry) => /^Level \d+$/u.test(entry.pageTitle) ? Number(entry.pageTitle.slice(6))
  : /^Level ZH \d+$/u.test(entry.pageTitle) ? 10000 + Number(entry.pageTitle.slice(9)) : entry.kind === 'related' ? 100000 : 200000;
entries.sort((a, b) => score(a) - score(b) || a.pageTitle.localeCompare(b.pageTitle, 'zh-CN'));
if (failures.length) throw new Error(`dossier_build_failed:${JSON.stringify(failures)}`); // Do not replace a complete index on partial build.
await atomic(path.join(DEFAULT_DOSSIER_DIR, 'index.json'), { version: DOSSIER_VERSION, editionDate: report.dumpLastModified, entries });
const evidence = { at: new Date().toISOString(), dossiers: entries.length, blocks, editorialEligibleBlocks: eligible,
  failures, validatedForGame: 0, verifiedImages: 0, modelCalls: 0 };
await writeFile('artifacts/source-validation/fandom-dump-samples/dossier-build.json', JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
