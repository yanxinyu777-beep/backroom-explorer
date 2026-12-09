import test from 'node:test';
import assert from 'node:assert/strict';
import { streamMediaWikiDump, validateDumpSiteInfo } from './mediawiki-dump.js';

const header = '<mediawiki><siteinfo><sitename>Backrooms Wiki</sitename><dbname>zhbackrooms</dbname><base>https://backrooms.fandom.com/zh/wiki/Backrooms_Wiki</base></siteinfo>';
const page = '<page><title>Level 37</title><ns>0</ns><id>12</id><revision><id>99</id><timestamp>2026-08-28T00:00:00Z</timestamp><contributor><username>作者</username></contributor><model>wikitext</model><text>== 描述 ==\n白色瓷砖。&lt;ref&gt;只有此处才适用&lt;/ref&gt;</text></revision></page>';
async function* split(text, size = 7) { const bytes = Buffer.from(text); for (let index = 0; index < bytes.length; index += size) yield bytes.subarray(index, index + size); }
async function collect(text, options) { const rows = []; for await (const row of streamMediaWikiDump(split(text), options)) rows.push(row); return rows; }

test('dump parsing streams split UTF8 and retains exact revision, namespace and XML-escaped wikitext', async () => {
  const rows = await collect(`${header}${page}</mediawiki>`);
  assert.equal(rows[0].siteInfo.database, 'zhbackrooms');
  assert.equal(rows[1].page.title, 'Level 37');
  assert.equal(rows[1].page.revisionId, 99);
  assert.equal(rows[1].page.pageId, 12);
  assert.match(rows[1].page.text, /<ref>只有此处才适用<\/ref>/u);
  assert.equal(rows[1].page.contributor, '作者');
});
test('dump identity refuses English and other same-numbered canons', () => {
  assert.throws(() => validateDumpSiteInfo({ database: 'backrooms', base: 'https://backrooms.fandom.com/wiki/Backrooms_Wiki' }), /identity/u);
  assert.throws(() => validateDumpSiteInfo({ database: 'zhbackrooms', base: 'https://backrooms.fandom.com/wiki/Backrooms_Wiki' }), /chinese_origin/u);
  assert.equal(validateDumpSiteInfo({ database: 'zhbackrooms', base: 'http://backrooms.fandom.com/zh/wiki/Backrooms_Wiki' }).database, 'zhbackrooms');
});
test('truncation, multiple revisions, DTD and oversized pages are never called complete', async () => {
  await assert.rejects(collect(`${header}${page}`), /truncated/u);
  await assert.rejects(collect(`${header}${page.replace('</revision>', '</revision><revision/>')}</mediawiki>`), /single_current_revision/u);
  await assert.rejects(collect(`<!DOCTYPE mediawiki [<!ENTITY x SYSTEM "file:///etc/passwd">]>${header}${page}</mediawiki>`), /entities_forbidden/u);
  await assert.rejects(collect(`${header}${page}</mediawiki>`, { maxPageBytes: 50 }), /page_size_limit/u);
  await assert.rejects(collect(`${header}${page}</mediawiki>`, { maxBytes: 50 }), /xml_size_limit/u);
});
