import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { primarySourceArchive } from './primary-source-archive.js';
import { readSourceLevelIntro } from '../src/level-intro.js';

const slug = 'level-11';
const compile = text => {
  const level = { slug, loreSource: { version: LORE_SOURCE_VERSION,
    url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, truncated: false,
    entries: [{ section: ['描述'], text }] } };
  return readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) }).flatMap(group => group.items);
};

test('异层后句反向限定或解释前句时，不能只回捞无条件的本层结论', () => {
  for (const suffix of [
    '这种状态仅在 Level 9 的钟声响起时持续。',
    '但这种状态仅在来自 Level 9 的访客出现时存在。',
    '这只适用于从 Level 9 进入的前十分钟。',
    '原因是 Level 9 的装置仍在运转。',
    'Level 9 的装置运转是上述状态持续的必要条件。',
    'Level 9 的装置一旦关闭，这些实体就会恢复攻击。',
    'Level 9 的装置会改变这些实体的行为。',
  ]) {
    const text = `Level 11 中的实体不会攻击流浪者。${suffix}`;
    assert.deepEqual(compile(text), [], text);
  }
});

test('分号不是可救回前缀的完整句边界', () => {
  const text = 'Level 11 的房间中没有危险；Level 9 中的房间有危险。';
  assert.deepEqual(compile(text), []);
});

test('转入异层后跨分类的那里、本层或无面灵不能被洗成本层资料', () => {
  for (const detail of [
    '那里的实体会主动攻击流浪者。',
    '本层的实体会主动攻击流浪者。',
    '这里存在大量会攻击流浪者的猎犬实体。',
    '无面灵通常不会攻击流浪者。',
  ]) {
    const text = `Level 9 是一间干燥的瓷砖房。${detail}`;
    assert.deepEqual(compile(text), [], text);
  }
});

test('异层范围只能由显式本层主语重开，当前层名字仅作宾语不够', () => {
  for (const local of [
    'Level 11 是一座无限延伸的城市。',
    '无面灵是 Level 11 中的实体。',
  ]) {
    const text = `Level 9 是一间干燥的瓷砖房。那里的实体会主动攻击流浪者。${local}`;
    const items = compile(text);
    assert.deepEqual(items.map(item => item.text), [local]);
    assert.ok(items.every(item => item.evidence === text && text.includes(item.text)));
  }
  assert.deepEqual(compile('Level 9 是一间干燥的瓷砖房。那里的墙上绘有 Level 11 的白色建筑。'), []);
});

test('同类长单位内也能在完整本层主语处恢复原文而非全段封禁', () => {
  const local = '无面灵是 Level 11 中的实体。';
  const text = `Level 9 中存在猎犬实体。那里还有其他实体。${local}它们表现为普通行人。`;
  const items = compile(text);
  assert.ok(items.some(item => item.text.startsWith(local)));
  assert.ok(items.every(item => !item.text.includes('Level 9') && !item.text.includes('那里')));
  assert.ok(items.every(item => item.evidence === text && text.includes(item.text)));
});

test('引号内的句号不提供原文前缀截取边界', () => {
  for (const text of [
    'Level 11 的告示写着“这里没有危险。Level 9 才有危险。”。',
    'Level 11 的告示写着"这里没有危险。Level 9 才有危险。"。',
  ]) assert.deepEqual(compile(text), [], text);
});

test('真实Level11实体仍保留第一至第三个完整原句和同一快照出处', async () => {
  const original = await primarySourceArchive.get(slug, {
    sourceHash: 'a0cbcebaf2bd9603d61a7fcc94fd81421784fb7aabd020fb53707a5b4fccbc09',
  });
  const paragraph = original.loreSource.entries[11].text;
  const expected = paragraph.slice(0, paragraph.indexOf('Level 9 的实体'));
  const items = readSourceLevelIntro({ ...original, ...buildSourceLevelIntro(original) })
    .flatMap(group => group.items).filter(item => item.sourceRef.entryIndex === 11);
  assert.ok(items.some(item => item.text === expected));
  assert.ok(items.every(item => item.evidence === paragraph && paragraph.includes(item.text)));
  assert.ok(items.every(item => item.sourceRef.url === original.loreSource.url));
});
