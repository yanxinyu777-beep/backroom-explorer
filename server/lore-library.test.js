import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createLoreLibrary, sourcePageUrl, validateLoreMaterial, selectMaterialSections } from './lore-library.js';

function material(sourceId = 'fandom-zh', pageTitle = 'Level 0') {
  const text = '这里是无尽延伸的房间。墙纸泛黄，地毯潮湿，灯管始终发出持续的嗡鸣。没有任何已确认的实体记录，不应把没有报告改成确定无实体。';
  const url = sourcePageUrl(sourceId, pageTitle);
  return { sourceId, canon: sourceId === 'fandom-zh' ? 'fandom' : 'backroomszh', language: 'zh', pageTitle, url,
    loreSource: { version: 'fixture-complete', url, entries: [{ section: ['描述'], text }], chars: text.length,
      truncated: false, images: [{ url: 'https://example.org/photo.jpg', caption: '原图候选不是质量通过' }] } };
}

test('legitimate title punctuation is encoded, not interpreted as query parameters', () => {
  const url = new URL(sourcePageUrl('fandom-zh', 'Level ZH 1967/Love Summer?'));
  assert.equal(url.search, '');
  assert.match(url.pathname, /Love_Summer%3F$/);
  assert.throws(() => sourcePageUrl('fandom-zh', 'Level 0#描述'), /invalid_title/);
});

test('library isolates source, rewrites, archives, underscores and page title', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-lore-'));
  try {
    const library = createLoreLibrary({ directory });
    await Promise.all([library.save(material()), library.save(material('backroomszh-org')), library.save(material('fandom-zh', 'Level 0/重写版'))]);
    assert.equal((await library.list()).length, 3);
    assert.equal((await library.get('fandom-zh', 'Level_0')).canon, 'fandom');
    assert.equal((await library.get('backroomszh-org', 'Level 0')).canon, 'backroomszh');
    assert.equal((await library.get('fandom-zh', 'Level 0/重写版')).pageTitle, 'Level 0/重写版');
    assert.equal(await library.get('fandom-zh', 'Level 123456'), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('invalid refresh cannot replace verified material and atomic writes are serialized', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-lore-'));
  try {
    const library = createLoreLibrary({ directory });
    await library.save(material());
    const incomplete = material(); incomplete.loreSource.truncated = true;
    assert.throws(() => library.save(incomplete), /incomplete/u);
    await Promise.all(Array.from({ length: 6 }, (_, revisionId) => library.save({ ...material(), revisionId })));
    assert.equal((await library.get('fandom-zh', 'Level 0')).revisionId, 5);
    assert.equal((await library.list()).length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('challenge, non-Chinese and spoofed source identities do not enter library', () => {
  const wrongSource = { ...material(), canon: 'wikidot-cn' };
  assert.throws(() => validateLoreMaterial(wrongSource), /source_mismatch/u);
  const wrongPage = { ...material(), url: 'https://backrooms.fandom.com/wiki/Level_0' };
  assert.throws(() => validateLoreMaterial(wrongPage), /page_mismatch/u);
  const challenge = material(); challenge.loreSource.entries[0].text += ' Checking your connection';
  assert.throws(() => validateLoreMaterial(challenge), /challenge/u);
  const broken = material(); broken.loreSource.chars = 1;
  assert.throws(() => validateLoreMaterial(broken), /char_count/u);
  const mixed = material(); mixed.loreSource.canon = 'wikidot-cn';
  assert.throws(() => validateLoreMaterial(mixed), /archive_source_mismatch/u);
});

test('turn retrieval is opt-in source/canon matched and retains complete conditions', () => {
  const page = material();
  page.loreSource.entries[0].footnoteIds = ['cite_note-wall'];
  page.loreSource.footnotes = [{ id: 'cite_note-wall', text: '仅在当前技术条件下未能破坏，不等于永远不能破坏。', sourceURL: page.url }];
  assert.throws(() => selectMaterialSections(page, { sourceId: 'fandom-zh', canon: 'wikidot-cn' }), /canon_mismatch/u);
  const selected = selectMaterialSections(page, { sourceId: 'fandom-zh', canon: 'fandom', sections: ['描述'] });
  assert.equal(selected[0].text, page.loreSource.entries[0].text);
  assert.equal(selected[0].url, page.url);
  assert.match(selected[0].annotations[0].text, /当前技术条件/u);
  assert.deepEqual(selectMaterialSections(page, { sourceId: 'fandom-zh', canon: 'fandom', sections: ['不存在的区域'] }), []);
});
