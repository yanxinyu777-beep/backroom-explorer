import test from 'node:test';
import assert from 'node:assert/strict';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { readSourceLevelIntro, readSourceIntroDocuments, readSourceIntroReliability } from '../src/level-intro.js';
const slug = 'level-c-9999';
const source = (entries) => ({ slug, loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, entries } });

test('介绍按连续完整语义分组，保留全层区域名称与逐段证据', () => {
  const first = '空间由一座岛与一片海域构成。岛上只有一棵植物。任何破坏岛屿的尝试都会失败。';
  const level = source([{ section: ['描述'], text: first },
    { section: ['描述', '表层区'], text: '表层区阳光充足，空气温暖。' },
    { section: ['描述', '深层区'], text: '深层区没有灯光，声音十分沉闷。' }]);
  const groups = readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) });
  assert.equal(groups[0].items[0].text, '空间由一座岛与一片海域构成。岛上只有一棵植物。');
  assert.ok(groups.find((g) => g.id === 'anomaly').items.some((item) => item.text === '任何破坏岛屿的尝试都会失败。'));
  assert.deepEqual(groups.map((g) => g.id), ['space', 'sensory', 'anomaly', 'risk']);
  const items = groups.flatMap((g) => g.items);
  assert.ok(items.some((item) => item.context === '深层区'));
  assert.ok(items.every((item) => item.evidence.includes(item.text)));
});

test('介绍直接摘录原文并分组，不从旧事实推断安全或实体', () => {
  const level = source([
    { section: ['描述'], text: '这个空间由若干宽敞的房间与弯曲的走廊组成。' },
    { section: ['描述'], text: '墙壁与地板覆盖白色瓷砖，灯光保持柔和。' },
    { section: ['描述'], text: '如果灯光熄灭，深水区域可能存在溺水危险；只有携带潜水装备时才允许进入。' },
    { section: ['出口'], text: '在房间内画出某层级即可来到对应层级。' },
    { section: ['探索记录'], text: '某流浪者在旧走廊里发现了死亡的实体。' },
  ]);
  level.facts = { entities: ['伪造实体'], playability: { category: 'safe-haven' } };
  const compiled = buildSourceLevelIntro(level);
  const groups = readSourceLevelIntro({ ...level, ...compiled });
  const items = groups.flatMap((group) => group.items);
  assert.deepEqual(groups.map((g) => g.id), ['space', 'sensory', 'anomaly', 'risk']);
  assert.deepEqual(groups.find((g) => g.id === 'anomaly').items, []);
  assert.ok(items.every((item) => item.evidence.includes(item.text)));
  assert.match(items.at(-1).text, /如果灯光熄灭.+只有携带潜水装备/u);
  assert.doesNotMatch(items.map((item) => item.text).join(''), /伪造实体|安全|对应层级|某流浪者/u);
});

test('无真实归档或不同源不能用旧介绍和编造URL伪装出处', () => {
  assert.deepEqual(buildSourceLevelIntro({ slug, levelIntro: ['一座明亮的安全商店。'], facts: { space: ['胡编'] } }).levelIntroSections, []);
  const level = source([{ section: ['描述'], text: '这是一条宽敞的白色瓷砖走廊。' }]);
  level.loreSource.url = 'https://backrooms.fandom.com/zh/wiki/Level_0';
  assert.deepEqual(buildSourceLevelIntro(level).levelIntroSections, []);
});

test('浏览器不展示缺证据或来源不匹配的条目', () => {
  const level = source([{ section: ['描述'], text: '这是一条宽敞的白色瓷砖走廊。' }]);
  const compiled = buildSourceLevelIntro(level);
  compiled.levelIntroSections[0].items[0].text = '我编造的规则。';
  assert.deepEqual(readSourceLevelIntro({ ...level, ...compiled }), []);
});

test('旧归档的幻觉清单在介绍上下文标明父条件，不伪造当下异常', () => {
  const parent = '人员普遍会产生幻觉，通常包括以下几种：';
  const child = '荧光灯发出的声音逐渐增大，随后突然归于寂静。';
  const level = source([{ section: ['描述'], text: parent }, { section: ['描述'], text: child }]);
  const item = buildSourceLevelIntro(level).levelIntroSections.flatMap((section) => section.items)[0];
  assert.equal(item.text, child);
  assert.equal(item.evidence, child);
  assert.equal(item.context, parent);
  assert.equal(item.sourceRef.conditionEntryIndex, 0);
  assert.equal(level.loreSource.entries[1].text, child);
});

test('真实C-1712介绍不显示照片或探索案例，原文条件不丢失', async () => {
  const data = await readPrimarySourceFixture();
  const level = data.entries.find((entry) => entry.level.slug === 'level-c-1712')?.level;
  assert.ok(level, 'C-1712 must exist in fixed real source fixture');
  const result = buildSourceLevelIntro(level);
  const items = result.levelIntroSections.flatMap((group) => group.items);
  assert.ok(items.length >= 3);
  assert.ok(items.every((item) => level.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim().includes(item.text)));
  assert.doesNotMatch(items.map((item) => item.text).join(''), /某处楼梯的照片|拍摄者|某流浪者|数名流浪者|即可来到/u);
  const visualRule = items.find((item) => /一切所见/u.test(item.text));
  assert.match(visualRule.text, /一旦.+移开视线.+立即消失/u);
});

test('真实叙述型来源有完整原段和资料性质，不伪造固定事实填充空白', async () => {
  const data = await readPrimarySourceFixture();
  for (const slug of ['level-61', 'level-405-1', 'level-404']) {
    const original = data.entries.find(({ level }) => level.slug === slug)?.level;
    assert.ok(original, `${slug} must exist in source audit fixture`);
    const level = { ...original, ...buildSourceLevelIntro(original) };
    assert.equal(level.levelIntroStatus, 'source-limited');
    assert.ok(readSourceLevelIntro(level).every(({ items }) => !items.length));
    const documents = readSourceIntroDocuments(level);
    assert.ok(documents.length > 0 && documents.length <= 3);
    assert.ok(documents.every((item) => item.text === original.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim()));
    assert.doesNotMatch(documents.map(({ text }) => text).join(''), /父页面用了|作者：|由 Liurnia/u);
  }
});

test('真实944保留整档未证实前提，不把没有已知实体改写成无人或安全', async () => {
  const data = await readPrimarySourceFixture();
  const original = data.entries.find(({ level }) => level.slug === 'level-944')?.level;
  assert.ok(original);
  const level = { ...original, ...buildSourceLevelIntro(original) };
  assert.match(readSourceIntroReliability(level).text, /由一个名叫Gani的人提供.+无法证实内容的真实性/u);
  const risk = readSourceLevelIntro(level).find(({ id }) => id === 'risk').items;
  assert.ok(risk.some(({ text }) => text === '该层级没有已知实体。'));
  assert.doesNotMatch(risk.map(({ text }) => text).join(''), /绝对|安全|无人|不存在任何/u);
  assert.ok(risk.every(({ sourceRef }) => sourceRef.reliabilityText.includes('无法证实内容的真实性')));
  assert.ok(readSourceIntroDocuments(level).every(({ genre }) => genre === 'testimony'));
});

test('真实广告/个人看法/并列诗句不会作为固定设定展示，完整资料仍可查阅', async () => {
  const data = await readPrimarySourceFixture();
  const bySlug = (slug) => {
    const original = data.entries.find(({ level }) => level.slug === slug)?.level;
    assert.ok(original);
    return { ...original, ...buildSourceLevelIntro(original) };
  };
  const advertised = bySlug('level-c-1113');
  assert.equal(advertised.levelIntroStatus, 'source-limited');
  assert.ok(readSourceIntroDocuments(advertised).length > 0);
  assert.ok(readSourceIntroDocuments(advertised).every(({ genre }) => genre === 'advertisement'));
  const mixed = bySlug('level-313');
  const items = readSourceLevelIntro(mixed).flatMap(({ items }) => items);
  assert.ok(items.every(({ sourceRef }) => !sourceRef.section.includes('个人看法')));
  assert.ok(items.every(({ sourceRef }) => sourceRef.entryIndex < 19 || sourceRef.entryIndex > 28));
  assert.ok(readSourceIntroDocuments(mixed).some(({ genre }) => genre === 'literary'));
  const mine = bySlug('level-181');
  assert.ok(readSourceLevelIntro(mine).flatMap(({ items }) => items).some(({ text }) => /矿洞由灰色岩石构成/u.test(text)));
  const timeRegion = readSourceLevelIntro(mine).flatMap(({ items }) => items).find(({ text }) => /该地区的时间剧烈收缩/u.test(text));
  assert.match(timeRegion.antecedent.text, /^C - 收缩/u);
});

test('全部200层原段、前文、触发条件、可靠性和资料性质均可逐项回查，无模型网络调用', async () => {
  const data = await readPrimarySourceFixture();
  assert.equal(data.entries.length, 200);
  let excerpts = 0; let documents = 0; let antecedents = 0;
  for (const { level: original } of data.entries) {
    const level = { ...original, ...buildSourceLevelIntro(original) };
    const sections = readSourceLevelIntro(level);
    assert.deepEqual(sections.map(({ id }) => id), ['space', 'sensory', 'anomaly', 'risk'], original.slug);
    const main = sections.flatMap(({ items }) => items);
    const raw = readSourceIntroDocuments(level);
    assert.ok(main.length > 0 || raw.length > 0, `${original.slug} has usable source but no reading material`);
    const expected = (item) => original.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim();
    for (const item of [...main, ...raw]) {
      assert.equal(item.evidence, expected(item), original.slug);
      assert.ok(item.evidence.includes(item.text), original.slug);
      assert.equal(item.sourceRef.url, original.loreSource.url, original.slug);
      if (item.antecedent) { assert.equal(item.antecedent.evidence, expected(item.antecedent), original.slug); antecedents++; }
      if (item.sourceRef.conditionEntryIndex !== undefined) {
        assert.equal(item.sourceRef.conditionText, original.loreSource.entries[item.sourceRef.conditionEntryIndex].text.replace(/\s+/gu, ' ').trim(), original.slug);
      }
    }
    const note = readSourceIntroReliability(level);
    if (note) assert.equal(note.evidence, expected(note), original.slug);
    assert.ok(raw.length <= 3);
    excerpts += main.length; documents += raw.length;
  }
  assert.ok(excerpts > 1500 && documents > 100 && antecedents > 0);
});
