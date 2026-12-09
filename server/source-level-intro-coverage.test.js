import test from 'node:test';
import assert from 'node:assert/strict';
import { primarySourceArchive } from './primary-source-archive.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { readSourceLevelIntro } from '../src/level-intro.js';
import { sourceIntroPreviewCount } from '../src/source-intro-contract.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { explainRuntimeFactRejection, sanitizeRuntimeFact } from './runtime-fact-contract.js';
import { introCategory } from './intro-excerpts.js';

// Immutable LOCAL revisions: no network, refreshed snapshot, generated
// lore or old player operation is needed to reproduce these lost excerpts.
const revisions = Object.freeze({
  'level-c-770': 'd34472a246f7d76fd916a87d0bd0bb1ee422f04b3ebbc729ed36a4952c1b09ad',
  'level-c-868': '985e8b4e0015a7af376238e885c296c0691e9b49cec13f8f2a4360340b703167',
  'level-10': '246dc414372ddaba50eb8a3bc1f1360b1c09c2d80acee95ca98d30f5eef7bb96',
  'level-11': 'a0cbcebaf2bd9603d61a7fcc94fd81421784fb7aabd020fb53707a5b4fccbc09',
});
const load = async slug => {
  const original = await primarySourceArchive.get(slug, { sourceHash: revisions[slug] });
  const level = { ...original, ...buildSourceLevelIntro(original) };
  return { original, level, groups: readSourceLevelIntro(level) };
};

test('真实麦田主结构来自完整原文，不会因环境名词不在固定词表中变成只介绍湖与谷仓', async () => {
  const { original, groups } = await load('level-10');
  const main = original.loreSource.entries[13].text;
  assert.match(main, /无限延伸的麦田/u);
  assert.ok(groups.find(group => group.id === 'space').items.some(item => item.text === main));
});

test('真实城市的杏仁水获取方式归生存补给，路灯状态归环境而不是无分类丢失', async () => {
  const { groups } = await load('level-11');
  assert.ok(groups.find(group => group.id === 'risk').items.some(item =>
    item.sourceRef.entryIndex === 8 && /杏仁水/u.test(item.text) && /饮水机.+获取/u.test(item.text)));
  assert.ok(groups.find(group => group.id === 'sensory').items.some(item =>
    item.sourceRef.entryIndex === 8 && /路灯.+关闭状态/u.test(item.text)));
});

test('真实木材钉子补给不被木材这个感官关键词放进表面感受', async () => {
  const { groups } = await load('level-10');
  assert.ok(groups.find(group => group.id === 'risk').items.some(item => /木材和钉子/u.test(item.text)));
  assert.ok(!groups.find(group => group.id === 'sensory').items.some(item => /木材和钉子/u.test(item.text)));
});

test('真实本层实体完整原句不被后面其他层级的报告连坐删除', async () => {
  const { original, groups } = await load('level-11');
  const entities = groups.find(group => group.id === 'risk').items.filter(item => item.sourceRef.entryIndex === 11);
  assert.ok(entities.some(item => /无面灵和猎犬.+第 11 效应/u.test(item.text)));
  assert.ok(entities.every(item => original.loreSource.entries[11].text.includes(item.text)));
  assert.ok(entities.every(item => !/Level 9/u.test(item.text)));
});

test('跨层之后的本层指代与带触发条件的整段不能回捞成当前层独立资料', () => {
  const slug = 'level-11';
  for (const text of ['Level 9 中存在猎犬实体。本层的实体会主动攻击流浪者。',
    '如果 Level 11 灯光熄灭，实体会出现。Level 9 中也存在相同实体。']) {
    const level = { slug, loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`,
      truncated: false, entries: [{ section: ['描述'], text }] } };
    const items = readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) }).flatMap(group => group.items);
    assert.deepEqual(items, [], text);
  }
  const first = '无面灵是 Level 11 中的实体。';
  const text = `${first} 它们表现为普通行人。 Level 9 中也存在实体。`;
  const level = { slug, loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`,
    truncated: false, entries: [{ section: ['描述'], text }] } };
  const items = readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) }).flatMap(group => group.items);
  assert.ok(items.length > 0);
  assert.ok(items.every(item => text.includes(item.text) && item.evidence === text));
  assert.ok(items.some(item => item.text.startsWith(first)));
});

test('四种真实环境的显示摘录仍逐字回指单一原快照，空栏不推断安全或不存在', async () => {
  for (const slug of Object.keys(revisions)) {
    const { original, level, groups } = await load(slug);
    assert.equal(level.levelIntroSource.partial, false);
    for (const group of groups) for (const item of group.items) {
      const entry = original.loreSource.entries[item.sourceRef.entryIndex];
      assert.equal(item.evidence, entry.text.replace(/\s+/gu, ' ').trim(), slug);
      assert.ok(item.evidence.includes(item.text), slug);
      assert.equal(item.sourceRef.url, original.loreSource.url, slug);
    }
    assert.equal(level.loreSource, original.loreSource);
  }
});

test('真实本层气候比较和恒昼让步保留完整原句，不把另一层的名字当整句无效', async () => {
  const { original, groups } = await load('level-11');
  const full = original.loreSource.entries[8].text;
  for (const expected of [
    '这一层级没有日夜循环，永远停滞在白天，尽管有些层级在晚上会显现 Level 11 的样子，例如 Level 92。',
    'Level 11 的环境是温暖又干燥的，与 Level 9相反。',
  ]) {
    const item = groups.flatMap(group => group.items).find(item => item.text === expected);
    assert.ok(item, expected);
    assert.equal(item.evidence, full);
    assert.equal(item.sourceRef.entryIndex, 8);
    // Introduction quotation does not enlarge the visible-NOW contract.
    assert.equal(explainRuntimeFactRejection(expected, { currentSlug: 'level-11' }), 'cross_level');
  }
});

test('介绍比较不从异层前文、条件或独立异层命题捞成本层环境', () => {
  const slug = 'level-11';
  const comparison = '这一层级没有日夜循环，永远停滞在白天，尽管有些层级在晚上会显现 Level 11 的样子，例如 Level 92。';
  for (const entries of [
    [{ text: 'Level 9 是一座无限大的城市。' }, { text: comparison }],
    [{ text: 'Level 9 的环境是温暖又干燥的，与 Level 11 相反。' }],
    [{ text: '如果大门打开，Level 11 的环境是温暖又干燥的，与 Level 9 相反。' }],
    [{ text: 'Level 11 的环境是温暖又干燥的，Level 9 处于永久黑夜。' }],
    [{ text: '据记录，Level 11 的环境是温暖又干燥的，与 Level 9 相反。' }],
  ]) {
    const level = { slug, loreSource: { version: LORE_SOURCE_VERSION,
      url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, truncated: false,
      entries: entries.map(entry => ({ section: ['描述'], ...entry })) } };
    const items = readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) }).flatMap(group => group.items);
    assert.deepEqual(items, [], JSON.stringify(entries));
  }
});

test('真实核电站的主语、研究结论和远离建议同源保留，不能只显示无指代的这些建筑', async () => {
  const { original, groups } = await load('level-11');
  const paragraph = original.loreSource.entries[9].text;
  const subject = 'Level 11 存在有大型核电站，通常彼此相距约 800 公里。';
  const finding = '对这些发电厂的研究表明它们是处于关闭状态的，但仍然释放出危险水平的辐射，以至于飞过该地区进行监视的无人机因辐射而失灵。';
  const advice = '我们建议流浪者远离这些建筑，直至进一步的研究调查。';
  assert.equal(introCategory(subject), 'space');
  for (const text of [finding, advice]) {
    const item = groups.find(group => group.id === 'risk').items.find(item => item.text.includes(text));
    assert.ok(item, text);
    assert.ok(`${item.antecedent?.text || ''}${item.text}`.includes(subject));
    assert.equal(item.evidence, paragraph); assert.equal(item.sourceRef.entryIndex, 9);
    assert.equal(item.sourceRef.url, original.loreSource.url);
  }
});

test('真实水体饮用资料保留被认为和报告称的完整限定，仅恢复介绍而不授权当下饮用', async () => {
  const { original, groups } = await load('level-10');
  const text = '水体中的水被认为是可以安全饮用的，尽管报告称其带有泥土的味道。';
  const item = groups.find(group => group.id === 'risk').items.find(item => item.text === text);
  assert.ok(item);
  assert.equal(item.evidence, original.loreSource.entries[16].text); assert.equal(item.sourceRef.entryIndex, 16);
  assert.equal(item.sourceRef.url, original.loreSource.url);
  assert.equal(explainRuntimeFactRejection(text, { currentSlug: original.slug }), 'archive_history');
  assert.equal(sanitizeRuntimeFact(text, { currentSlug: original.slug }), '');
});

test('真实柜中用品的安全原句不被包装标签误杀，同时绑定柜中清单及沐浴前条件', async () => {
  const { original, groups } = await load('level-c-770');
  const leading = '在沐浴前，流浪者可以打开洗手台下的柜子，里面会摆放毛巾，清洁球，牙刷和牙膏。';
  const text = '除去其表面没有标签信息和异常亮眼的白色包装等特征，它们的成分均和前厅的产品别无二致，被证实没有任何的危害性，可以放心使用。';
  const item = groups.find(group => group.id === 'risk').items.find(item => item.text.includes(text));
  assert.ok(item);
  assert.ok(`${item.antecedent?.text || ''}${item.text}`.includes(leading));
  assert.equal(item.evidence, original.loreSource.entries[11].text); assert.equal(item.sourceRef.entryIndex, 11);
  assert.equal(item.sourceRef.url, original.loreSource.url);
  assert.equal(explainRuntimeFactRejection(text, { currentSlug: original.slug }), 'wiki_chrome');
  assert.equal(sanitizeRuntimeFact(text, { currentSlug: original.slug }), '');
});

test('真实海域：天气、异常与危险分栏，混合标题和动作过滤不会吞掉完整原文', async () => {
  const { original, groups } = await load('level-c-868');
  const items = id => groups.find(group => group.id === id).items;
  const weather = items('sensory').find(item => item.sourceRef.entryIndex === 8);
  assert.match(weather.text, /^进入Level C-868时，海上的气候通常是晴朗的。.+有时会在豪无征兆的情况下下起暴雨/u);
  assert.equal(explainRuntimeFactRejection(weather.text, { currentSlug: original.slug }), 'route_instruction');
  assert.equal(sanitizeRuntimeFact(weather.text, { currentSlug: original.slug }), '');
  const weatherReport = items('sensory').find(item => item.sourceRef.entryIndex === 10);
  assert.equal(weatherReport.text, original.loreSource.entries[10].text);
  assert.match(weatherReport.text, /^部分流浪者表示，在暴雨来临时，有时能看到.+若此时暴雨已开始/u);
  for (const index of [12, 13]) {
    const detail = items('anomaly').find(item => item.sourceRef.entryIndex === index);
    assert.equal(detail.text, original.loreSource.entries[index].text);
    assert.ok(!items('risk').some(item => item.sourceRef.entryIndex === index));
  }
  assert.equal(items('risk')[0].text, original.loreSource.entries[9].text);
  assert.match(items('risk')[0].text, /^当行走至石砖路的尽头.+将流浪者吞没/u);
  assert.ok(items('risk').some(item => item.sourceRef.entryIndex === 11));
});

test('真实浴室：首屏风险不被同类补给占满，浴缸注水前提与视距损失一起保留', async () => {
  const { original, groups } = await load('level-c-770');
  const items = id => groups.find(group => group.id === id).items;
  const risks = items('risk');
  const previews = risks.slice(0, sourceIntroPreviewCount(risks));
  assert.ok(previews.some(item => /食物资源的匮乏/u.test(item.text)));
  const visibility = previews.find(item => item.sourceRef.entryIndex === 13);
  assert.ok(visibility, 'the fog hazard appears before additional supplies');
  assert.match(visibility.antecedent.text, /^在浴缸注水期间.+最终填满/u);
  assert.equal(visibility.text, '过浓的雾团将使流浪者的视距严重受限。');
  assert.equal(visibility.evidence, original.loreSource.entries[13].text);
  const music = items('sensory').find(item => /在清洗中，轻柔且安宁的轻音乐/u.test(item.text));
  assert.ok(music);
  assert.ok(!risks.some(item => item.text === music.text));
  assert.ok(items('anomaly').some(item => /小黄鸭无法以任何手段摧毁和杀灭/u.test(item.text)));
  const bite = risks.find(item => /猛咬流浪者的手指/u.test(item.text));
  assert.match(bite.antecedent.text, /^倘若感性.+以回忆的方式/u);
});

test('介绍里的入场气候例外只保留本层实录，不把去向、假想或异层路线当气候', () => {
  const slug = 'level-11';
  const text = '切入 Level 11 后，气温通常保持在零度左右。';
  const items = (value, section = ['描述']) => {
    const level = { slug, loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`,
      truncated: false, entries: [{ section, text: value }] } };
    return readSourceLevelIntro({ ...level, ...buildSourceLevelIntro(level) }).flatMap(group => group.items);
  };
  assert.ok(items(text).some(item => item.text === text && item.evidence === text));
  for (const other of ['切入 Level 9 后，气温通常保持在零度左右。',
    '切入 Level 11 后，气温很低时沿走廊即可抵达本层级的出口。',
    '据传，切入 Level 11 后，气温通常保持在零度左右。']) {
    assert.deepEqual(items(other), [], other);
  }
  assert.deepEqual(items(text, ['入口']), []);
});
