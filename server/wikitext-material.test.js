import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { compileWikitextMaterial, WIKITEXT_MATERIAL_VERSION } from './wikitext-material.js';

const compile = (text, options = {}) => compileWikitextMaterial({ title: 'Level 37', ns: 0, id: 37, revisionId: 3701, timestamp: '2026-08-30T00:00:00Z', contributor: { username: '示例作者', id: 7 }, text }, options);

test('preserves complete raw source, identity, revision and contributor outside validated lore', () => {
  const raw = '== 描述 ==\n白色瓷砖覆盖大厅。\n\n水底有通向下一处水池的阶梯。';
  const { material, completeness } = compile(raw, { dumpProvenance: { sha256: 'abc', lastModified: '2026-08-30' } });
  assert.equal(material.version, WIKITEXT_MATERIAL_VERSION);
  assert.equal(material.rawWikitext, raw);
  assert.equal(material.rawArchive.text, raw);
  assert.equal(material.rawArchive.dumpProvenance.sha256, 'abc');
  assert.equal(material.revisionId, 3701);
  assert.equal(material.contributor.username, '示例作者');
  assert.equal(material.canon, 'fandom');
  assert.equal(material.loreSource, undefined);
  assert.equal(completeness.compiledComplete, true);
  assert.equal(completeness.validatedForGame, false);
  assert.equal(material.chars, material.entries.reduce((sum, entry) => sum + entry.text.length, 0));
});

test('full section paths and nested conditional lists retain parent relationships', () => {
  const { material } = compile('== 出入口 ==\n=== 出口 ===\n* 仅在蓝色区域，且水位下降时：\n** 沿着阶梯进入[[Level 7|第七层]]。\n** 如果灯光熄灭：\n*** 不要进入深井。\n\n==== 例外 ====\n北侧入口并不适用上述规则。');
  assert.deepEqual(material.entries[0].section, ['出入口', '出口']);
  assert.deepEqual(material.entries[3].parentEntryIds, ['entry-1', 'entry-3']);
  assert.match(material.entries[3].contextText, /仅在蓝色区域.*水位下降.*如果灯光熄灭.*不要进入深井/u);
  assert.deepEqual(material.entries.at(-1).section, ['出入口', '出口', '例外']);
  assert.equal(material.links[0].target, 'Level 7');
  assert.equal(material.entries[1].text, '沿着阶梯进入第七层。');
});

test('named forward footnotes preserve definitions and reference association without becoming scene facts', () => {
  const { material, completeness } = compile('== 描述 ==\n阶梯可能通向深井。<ref name="well"/>\n\n这里只观察到一次。<ref name="well">作者访谈，尚未经其他探索者确认：[https://example.org/report 原报告]。</ref>\n<references/>');
  assert.equal(material.footnotes.length, 1);
  assert.equal(material.footnotes[0].name, 'well');
  assert.deepEqual(material.footnotes[0].referencedBy, ['entry-1', 'entry-2']);
  assert.equal(material.footnotes[0].defined, true);
  assert.match(material.footnotes[0].text, /尚未经其他探索者确认/u);
  assert.equal(material.entries.some((entry) => entry.text.includes('作者访谈')), false);
  assert.equal(completeness.compiledComplete, true);
});

test('unknown and nested templates are preserved and unresolved, not guessed into facts', () => {
  const text = '{{生存难度|等级=2|实体={{罕见}}}}\n== 描述 ==\n这里{{危险规则|条件=夜晚}}存在蓝色水池。';
  const { material, completeness } = compile(text);
  assert.equal(material.rawWikitext, text);
  assert.equal(completeness.compiledComplete, false);
  assert.equal(completeness.unresolved.filter((item) => item.type === 'unexpanded_template').length, 2);
  assert.equal(material.entries[1].resolved, false);
  assert.match(material.templateReferences[0].raw, /实体=\{\{罕见\}\}/u);
});

test('only explicit argument-free plain text template snapshots may expand', () => {
  const { material, completeness } = compile('{{入口说明}}\n\n{{规则|时间=白天}}\n\n{{复杂}}', { templates: { 入口说明: { text: '入口只在水位下降时可用。', revisionId: 88 }, 规则: '不能忽略参数', 复杂: '{{#if:条件|禁止进入}}' } });
  assert.equal(material.entries[0].text, '入口只在水位下降时可用。');
  assert.equal(material.templateReferences[0].revisionId, 88);
  assert.equal(material.templateReferences[0].expanded, true);
  assert.equal(material.templateReferences[1].expanded, false);
  assert.equal(material.templateReferences[2].expanded, false);
  assert.equal(completeness.compiledComplete, false);
});

test('image references retain filename/caption/options without inventing original image URLs', () => {
  const { material, completeness } = compile('== 水下区域 ==\n[[File:Pool stairs.jpg|thumb|300px|alt=水下阶梯|水底阶梯通向[[Level 7|暗处]]。]]\n<gallery>\n文件:Well.png|水下深井\n</gallery>\n[[Category:中文原创]]');
  assert.equal(material.imageReferences.length, 2);
  assert.equal(material.imageReferences[0].fileName, 'Pool stairs.jpg');
  assert.equal(material.imageReferences[0].caption, '水底阶梯通向暗处。');
  assert.deepEqual(material.imageReferences[0].section, ['水下区域']);
  assert.equal(material.imageReferences[0].originalURL, null);
  assert.equal(material.imageReferences[0].status, 'file-reference-only');
  assert.equal(completeness.imagesVerified, false);
  assert.equal(material.categories[0].target, 'Category:中文原创');
});

test('audio file references are not counted as pictures and gallery shorthand is retained', () => {
  const { material } = compile('[[File:Level0.mp3|thumb]]\n<gallery>\nPool.jpg|泳池\n</gallery>');
  assert.equal(material.fileReferences.length, 2);
  assert.equal(material.fileReferences[0].mediaKind, 'audio');
  assert.equal(material.imageReferences.length, 1);
  assert.equal(material.imageReferences[0].fileName, 'Pool.jpg');
});

test('real file style options never become captions or fake filenames', () => {
  const { material, completeness } = compile('[[File:出口.png|class=meda]]\n[[File:Pool.png|link=|class=backgroundplate]]\n[[File:class=meda|thumb]]\n[[File:没有扩展名|照片]]');
  assert.equal(material.imageReferences.length, 2);
  assert.equal(material.imageReferences[0].caption, '');
  assert.equal(material.imageReferences[1].caption, '');
  assert.equal(material.entries.some((entry) => /图片：class=/u.test(entry.text)), false);
  assert.equal(material.fileReferences.length, 4);
  assert.equal(material.fileReferences[2].status, 'unsupported-file-reference');
  assert.ok(completeness.unresolved.some((item) => item.type === 'unsupported_file_reference'));
});

test('a bad nested link never prevents preservation of a complete page', () => {
  const overlong = '失效标题'.repeat(100);
  const raw = `== 描述 ==\n墙面为白色。\n\n[[${overlong}|前往出口]]\n\n[[File:坏#文件.png|缩略图]]\n\n[[{{{目标页面}}}|未展开目标]]\n\n{{Blurimage|file=${overlong}.png|caption=原图说明}}\n\n北侧楼梯不能在夜间使用。`;
  const { material, completeness } = compile(raw, { templates: { Blurimage: '[[File:{{{file|default.jpg}}}]] {{{caption|}}}' } });
  assert.equal(material.rawWikitext, raw);
  assert.equal(material.rawArchive.text, raw);
  assert.equal(material.links[0].url, null);
  assert.equal(material.links[1].url, null);
  assert.equal(material.links[1].target, '{{{目标页面}}}');
  assert.equal(material.fileReferences[0].filePageURL, null);
  assert.equal(material.fileReferences[1].filePageURL, null);
  assert.ok(completeness.unresolved.filter((item) => item.type === 'invalid_link_target').length >= 4);
  assert.ok(material.entries.some((entry) => entry.text === '北侧楼梯不能在夜间使用。'));
});

test('actual dump question-mark filenames survive without treating them as query parameters', () => {
  // Observed in Level Tau, Level 11/Mirror, Level 224 and Level 694.
  const raw = '[[File:Class?Tau.png|thumb|170px]]\n[[File:11...?.png|550px|link=已归档页面/Anomaly 11]]\n[[File:Huh lantern????.png|500px|link=|center]]\n[[File:almost there?.webp|thumb|469px|center]]';
  const { material } = compile(raw);
  assert.equal(material.rawWikitext, raw);
  assert.equal(material.fileReferences.length, 4);
  for (const file of material.fileReferences) {
    // Older identity validators may reject '?'; then the local diagnostic
    // path is valid. New validators encode it as part of a legal title.
    if (file.filePageURL) {
      assert.ok(file.filePageURL.includes('%3F'));
      assert.equal(new URL(file.filePageURL).search, '');
    }
  }
});

test('explicit section anchors are preserved in valid local links', () => {
  const { material } = compile('[[Level 37#水解细菌|病原规则]]');
  assert.equal(material.links[0].url, 'https://backrooms.fandom.com/zh/wiki/Level_37#%E6%B0%B4%E8%A7%A3%E7%BB%86%E8%8F%8C');
});

test('tables preserve complete raw syntax and explicitly block compiled completeness', () => {
  const raw = '{| class="wikitable"\n! 区域 !! 条件\n|-\n| rowspan="2" | 蓝区 || 不要潜水\n|}';
  const { material, completeness } = compile(`== 规则 ==\n${raw}\n\n走廊地面是白色的。`);
  assert.equal(material.tables[0].raw, raw);
  assert.equal(material.entries.length, 1);
  assert.equal(completeness.compiledComplete, false);
  assert.equal(completeness.unresolved[0].type, 'unparsed_table');
});

test('unknown HTML and broken footnotes/links/list parents are diagnosed', () => {
  const { completeness } = compile('== 描述 ==\n** 不要进入。\n\n<math>未知公式</math>仅在雨天适用。<ref name="missing"/>\n\n[[Level 2');
  const types = completeness.unresolved.map((item) => item.type);
  assert.ok(types.includes('list_missing_parent'));
  assert.ok(types.includes('unsupported_html_tag'));
  assert.ok(types.includes('undefined_named_footnote'));
  assert.ok(types.includes('unclosed_link'));
  assert.equal(completeness.compiledComplete, false);
});

test('redirect and alternate source identity never silently merge with a numbered article', () => {
  const { material, completeness } = compileWikitextMaterial({ title: 'Level 0/重写版', ns: 0, text: '#REDIRECT [[Level 0]]' }, { sourceId: 'backroomszh-org', siteInfo: { base: 'https://wiki.backroomszh.org/主页', lang: 'zh' } });
  assert.equal(material.pageTitle, 'Level 0/重写版');
  assert.equal(material.canon, 'backroomszh');
  assert.match(material.url, /Level_0\//u);
  assert.equal(completeness.compiledComplete, false);
  assert.equal(completeness.unresolved[0].target, 'Level 0');
});

test('explicit attribution is separate and uncertainty/negation remain unmodified', () => {
  const { material } = compile('== 说明 ==\n作者：[[User:Writer|作者甲]]；译者：作者乙。\n\n据推测，红色区域可能不存在出口；但蓝色区域并非如此。');
  assert.equal(material.attribution.length, 1);
  assert.match(material.entries[1].text, /据推测.*可能不存在.*并非如此/u);
});

test('multiline templates cannot leak CSS, parameters, or fake headings into scene paragraphs', () => {
  const raw = '{{CSS|content=<nowiki>\n.fake { color:red; }\n\n== 伪造标题 ==\n</nowiki>}}\n== 描述 ==\n白色瓷砖铺满大厅。\n\n{{未知模板\n|body=不可直接当现场规则\n\n== 模板内部 ==\n}}\n真正的出口可能位于北侧。';
  const { material, completeness } = compile(raw);
  assert.deepEqual(material.sections.map((section) => section.title), ['描述']);
  assert.equal(material.entries.some((entry) => entry.text.includes('color:red') || entry.text.includes('不可直接当现场规则')), false);
  assert.equal(material.rawWikitext, raw);
  assert.equal(material.templateReferences[0].raw, raw.slice(0, raw.indexOf('\n== 描述')));
  assert.equal(completeness.unresolved.some((item) => item.type === 'unclosed_template'), false);
});

test('layout wrappers preserve body text while credits and documentary excerpts are distinguished', () => {
  const { material } = compile('== 描述 ==\n<div class="mw-collapsible">仅在雨天，门会打开。</div>\n\n== 附记 ==\n<div class="titleblock">我曾认为这里没有出口。</div>\n\n----\n<div>打开作者&协议信息</div>\n<div>作者：作者甲。</div>');
  assert.equal(material.entries[0].text, '仅在雨天，门会打开。');
  assert.equal(material.entries[0].resolved, true);
  assert.equal(material.entries[1].role, 'documentary');
  assert.equal(material.entries.at(-1).role, 'attribution');
  assert.equal(material.metadata.some((entry) => entry.type === 'html-layout'), true);
});

const sampleFile = new URL('../artifacts/source-validation/fandom-dump-samples/selected-pages.json', import.meta.url);
const templateFile = new URL('../artifacts/source-validation/fandom-dump-samples/templates.json', import.meta.url);
test('real verified Chinese dump samples retain independent canon and rich source segments', { skip: !existsSync(sampleFile) || !existsSync(templateFile) }, () => {
  const sample = JSON.parse(readFileSync(sampleFile, 'utf8'));
  const templates = JSON.parse(readFileSync(templateFile, 'utf8'));
  assert.ok(sample.pages.length >= 19);
  const compiled = new Map();
  for (const page of sample.pages) {
    const result = compileWikitextMaterial(page, { ...sample, templates });
    compiled.set(page.title, result);
    assert.equal(result.material.rawWikitext, page.text);
    assert.equal(result.material.pageId, page.pageId);
    assert.equal(result.material.revisionId, page.revisionId);
    assert.equal(result.material.provenance.siteInfo.base, sample.siteInfo.base);
    assert.match(result.material.url, /^https:\/\/backrooms\.fandom\.com\/zh\/wiki\//u);
    assert.equal(result.material.loreSource, undefined);
    assert.ok(result.material.entries.some((entry) => entry.role === 'source-text' && entry.resolved));
    assert.ok(result.material.imageReferences.length > 0, page.title);
    assert.ok(result.material.entries.every((entry) => entry.sourceURL === result.material.url && Array.isArray(entry.section)));
    assert.equal(result.completeness.validatedForGame, false);
    assert.equal(result.completeness.imagesVerified, false);
    assert.equal(result.completeness.unresolved.some((item) => item.type === 'unclosed_template'), false, page.title);
  }
  const text = (title) => compiled.get(title).material.entries.filter((entry) => entry.role === 'source-text').map((entry) => entry.contextText).join('\n');
  assert.match(text('Level 0'), /天花板承重能力极弱.*崩塌/u);
  assert.match(text('Level 37'), /楼梯直接深入水中.*缺乏光照.*恰当的装备/u);
  assert.match(text('Level 37'), /浸入此楼层的水中.*可能.*Level 330.*概率较小/u);
  assert.match(text('Level 11'), /卸下本层的井盖并跳入.*Level 2/u);
  assert.match(text('Level 88'), /Wi-Fi.*每四小时.*手动复连/u);
  assert.match(text('Level 88'), /亚特兰蒂斯水瓶座餐馆/u);
  assert.match(text('Level 13'), /需要注意不应食用.*两天后导致心脏骤停/u);
  for (const title of ['Level 0', 'Level 37', 'Level 11', 'Level 88', 'Level 13']) assert.ok(compiled.get(title).material.attribution.length > 0, title);
});
