import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileWikitextMaterial } from './wikitext-material.js';
import { buildSourceDossier, buildDossierFactCard } from './source-dossier.js';

function record(text) {
  const { material, completeness } = compileWikitextMaterial({ title: 'Level 37', namespace: 0, revisionId: 42,
    timestamp: '2026-08-29T00:00:00Z', text });
  return { material, completeness, sha256: createHash('sha256').update(text).digest('hex') };
}
test('reading archive separates current environment, conditional routes, documentary voices and media', () => {
  const dossier = buildSourceDossier(record('== 描述 ==\n白色瓷砖覆盖大厅，水面倒映着高窗。\n\n[[File:pool.jpg|thumb|一张图片]]\n\n== 出口 ==\n* 只有水位下降时：\n** 沿阶梯可能抵达[[Level 7]]。\n\n== 日志 ==\n我记得这里曾有一把椅子，如今我又想起那个夜晚。\n\n== 描述 ==\nMS-DOS Prompt COMMAND.COM C:\\WINDOWS>\n\n作者：某作者。'));
  assert.equal(dossier.groups.find((g) => g.id === 'environment').blocks.length, 1);
  assert.match(dossier.groups.find((g) => g.id === 'routes').blocks[0].text, /只有水位下降.*可能抵达/u);
  assert.equal(dossier.groups.find((g) => g.id === 'documentary').blocks[0].editorialEligible, false);
  assert.equal(dossier.groups.some((g) => g.blocks.some((b) => /图片|MS-DOS|某作者/.test(b.text))), false);
  assert.equal(dossier.validatedForGame, false);
  assert.equal(dossier.imagesVerified, false);
});
test('a complete footnote qualifier follows the source paragraph into a compact editorial card', () => {
  const dossier = buildSourceDossier(record('== 描述 ==\n白色瓷砖覆盖大厅，现有设备不能破坏它。<ref>只针对当前技术，不代表任何条件下永不损坏。</ref>\n\n== 风险 ==\n水位下降时不要进入深井，否则有溺亡危险。'));
  const card = buildDossierFactCard(dossier, { sourceId: 'fandom-zh', canon: 'fandom', action: '检查瓷砖' });
  assert.match(card.facts[0].text, /当前技术.*不代表任何条件/u);
  assert.equal(card.facts[0].sourceRef.revisionId, 42);
  assert.ok(card.facts.length <= 8);
  assert.equal(card.validatedForGame, false);
  assert.deepEqual(card.images, []);
  assert.throws(() => buildDossierFactCard(dossier, { sourceId: 'wikidot-cn', canon: 'wikidot' }), /canon_mismatch/u);
  assert.throws(() => buildDossierFactCard(dossier, { sourceId: 'fandom-zh', canon: 'fandom', region: '不存在的区域' }), /region_not_found/u);
});
test('unknown template or unresolved note remains readable but cannot become a fact-card authority', () => {
  const dossier = buildSourceDossier(record('== 描述 ==\n白色瓷砖铺满房间，向四周延伸。{{未知规则}}\n\n这里有一口深井，边缘没有护栏。<ref name="missing"/>'));
  assert.equal(dossier.coverage.partial, true);
  assert.ok(dossier.groups[0].blocks.every((block) => block.partial));
  assert.equal(buildDossierFactCard(dossier, { sourceId: 'fandom-zh', canon: 'fandom' }).facts.length, 0);
  assert.equal(dossier.groups[0].blocks.some((block) => block.text.includes('footnote-')), false);
});
test('corrupted raw data, unknown source identity and wrong canon cannot be projected', () => {
  const raw = record('== 描述 ==\n白色瓷砖覆盖大厅，水面倒映着高窗。');
  assert.throws(() => buildSourceDossier({ ...raw, sha256: 'bad' }), /unverified/u);
  assert.throws(() => buildSourceDossier({ ...raw, material: { ...raw.material, canon: 'wikidot' } }), /unverified/u);
});

test('cross-level comparisons and inline theories cannot enter the editorial scene card', () => {
  const dossier = buildSourceDossier(record('== 描述 ==\n这个房间的布局与Level 88相似，那里有餐桌。\n\n一种阴谋理论声称这里是某种模拟世界的一部分，永生永世如此。\n\n白色瓷砖铺满房间，水中映出高窗的柔光。'));
  const card = buildDossierFactCard(dossier, { sourceId: 'fandom-zh', canon: 'fandom' });
  assert.equal(card.facts.length, 1);
  assert.match(card.facts[0].text, /白色瓷砖/u);
});

test('a nested rule retains its parent condition and parent footnote qualifier', () => {
  const dossier = buildSourceDossier(record('== 规则 ==\n* 只有水位下降时才能检查深井边缘：<ref>水面下降不等于井内安全，不得据此进入。</ref>\n** 不要越过护栏，否则可能有溺亡危险。'));
  const child = dossier.groups.find((group) => group.id === 'risk').blocks.at(-1);
  assert.match(child.text, /只有水位下降.*不要越过护栏/u);
  assert.match(child.notes[0].text, /不等于井内安全/u);
  const card = buildDossierFactCard(dossier, { sourceId: 'fandom-zh', canon: 'fandom' });
  assert.ok(card.facts.some((fact) => /不要越过护栏.*不等于井内安全/u.test(fact.text)));
});
