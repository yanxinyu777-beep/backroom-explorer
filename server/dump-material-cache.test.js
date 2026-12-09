import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDumpMaterialCache } from './dump-material-cache.js';

const material = { sourceId: 'fandom-zh', canon: 'fandom', language: 'zh', pageTitle: 'Level 37',
  url: 'https://backrooms.fandom.com/zh/wiki/Level_37', rawWikitext: '==描述==\n白色瓷砖。{{待解析模板}}', revisionId: 12 };
test('raw dump survives offline restart without masquerading as validated lore', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-raw-dump-'));
  try {
    const cache = createDumpMaterialCache({ directory });
    await cache.save(material, { rawPreserved: true, compiledComplete: false, unresolved: ['待解析模板'] });
    const restarted = createDumpMaterialCache({ directory });
    const read = await restarted.get('fandom-zh', 'Level_37');
    assert.equal(read.material.rawWikitext, material.rawWikitext);
    assert.equal(read.completeness.compiledComplete, false);
    assert.equal(await restarted.get('backroomszh-org', 'Level 37'), null);
    await assert.rejects(cache.save({ ...material, loreSource: { entries: [] } }, { rawPreserved: true }), /invalid_raw_dump/u);
    await assert.rejects(cache.save(material, { rawPreserved: true, validatedForGame: true }), /cannot_promote/u);
    await assert.rejects(cache.save(material, { rawPreserved: true, imagesVerified: true }), /cannot_promote/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
