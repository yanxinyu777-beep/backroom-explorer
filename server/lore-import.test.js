import test from 'node:test';
import assert from 'node:assert/strict';
import { importSavedLoreHtml } from './lore-import.js';

const body = '<div class="mw-parser-output"><h2>描述</h2><p>此处墙面洁白，池水温暖。各个房间相互连接，声音越过水面，却无人回应。没有证实的调查记录不能变成确定存在的实体或必然有效的出口。</p><h2>出口</h2><p>只有找到对应的窗口才可能离开，其他窗口未经证实。</p></div>';
test('saved HTML import retains canonical page and separates archive from fresh API acquisition', async () => {
  const material = await importSavedLoreHtml(`<html><head><link rel="canonical" href="https://backrooms.fandom.com/zh/wiki/Level_37"></head><body>${body}</body></html>`,
    { sourceId: 'fandom-zh', library: { save: async (page) => page } });
  assert.equal(material.pageTitle, 'Level 37');
  assert.equal(material.retrieval.method, 'user-saved-html');
  assert.match(material.sections.at(-1).text, /其他窗口未经证实/u);
});
test('saved pages cannot masquerade as another canon, English page or page without provenance', async () => {
  const options = { sourceId: 'fandom-zh', library: { save: async () => assert.fail('invalid document must not persist') } };
  await assert.rejects(importSavedLoreHtml(body, options), /canonical_url_required/u);
  await assert.rejects(importSavedLoreHtml(`<link rel="canonical" href="https://backrooms.fandom.com/wiki/Level_37">${body}`, options), /source_mismatch/u);
  await assert.rejects(importSavedLoreHtml(`<link rel="canonical" href="https://wiki.backroomszh.org/Level_37">${body}`, options), /source_mismatch/u);
});
