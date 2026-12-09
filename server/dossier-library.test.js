import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createDossierLibrary } from './dossier-library.js';
import { DOSSIER_VERSION, buildSourceDossier } from './source-dossier.js';
import { compileWikitextMaterial } from './wikitext-material.js';

test('offline catalog searches, paginates and follows exact same-source aliases', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-dossier-'));
  try {
    const entries = [];
    for (const [title, text] of [['Level 37', '== 描述 ==\n白色瓷砖铺满泳池的大厅，水面平静，没有通常的回声。'], ['吸巾', '#REDIRECT [[Object ZH 67]]'], ['Object ZH 67', '== 描述 ==\n这种物品具有明确的外观与使用条件，不应与其他来源的对象混用。']]) {
      const compiled = compileWikitextMaterial({ title, namespace: 0, text });
      const dossier = buildSourceDossier({ ...compiled, sha256: createHash('sha256').update(text).digest('hex') });
      await writeFile(path.join(directory, `${dossier.id}.json`), JSON.stringify(dossier));
      entries.push({ id: dossier.id, sourceId: 'fandom-zh', canon: 'fandom', pageTitle: title, kind: dossier.kind,
        preview: dossier.preview, searchText: dossier.groups.flatMap((g) => g.blocks.map((b) => b.text)).join(' ') });
    }
    await writeFile(path.join(directory, 'index.json'), JSON.stringify({ version: DOSSIER_VERSION, entries }));
    const library = createDossierLibrary({ directory });
    const list = await library.list({ q: '泳池 回声', limit: 1 });
    assert.equal(list.total, 1);
    assert.equal(list.entries[0].searchText, undefined);
    assert.equal((await library.list({ kind: 'related', offset: 1, limit: 1 })).entries.length, 1);
    const alias = await library.get(entries[1].id);
    assert.equal(alias.redirect.id, entries[2].id);
    assert.equal(alias.editorialCard.validatedForGame, false);
    assert.equal(await library.get('../../.env'), null);
    assert.equal(await library.get('a'.repeat(64)), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('a missing prepared catalog is an honest empty result, not fabricated content', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-dossier-empty-'));
  try { assert.equal((await createDossierLibrary({ directory }).list()).catalogTotal, 0); }
  finally { await rm(directory, { recursive: true, force: true }); }
});

test('exact layer title ranks before other pages merely mentioning it in a route', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-dossier-rank-'));
  try {
    const entries = [
      { id: 'a'.repeat(64), sourceId: 'fandom-zh', canon: 'fandom', pageTitle: 'Level 36', kind: 'level', searchText: '出口通向Level 37。' },
      { id: 'b'.repeat(64), sourceId: 'fandom-zh', canon: 'fandom', pageTitle: 'Level 37', kind: 'level', searchText: '泳池房。' },
    ];
    await writeFile(path.join(directory, 'index.json'), JSON.stringify({ version: DOSSIER_VERSION, entries }));
    assert.equal((await createDossierLibrary({ directory }).list({ q: 'Level 37' })).entries[0].pageTitle, 'Level 37');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
