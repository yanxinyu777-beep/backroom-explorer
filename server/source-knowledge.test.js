import test from 'node:test';
import assert from 'node:assert/strict';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { buildSourceContract } from './source-contract.js';
import { compileLevelFacts } from './domain/level-facts.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { buildSourceKnowledge, extractSourceSurvivalDifficulty } from './source-knowledge.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { readSourceLevelIntro } from '../src/level-intro.js';

const source = (entries, slug = 'level-c-9999') => ({ slug, label: slug,
  loreSource: { version: LORE_SOURCE_VERSION, url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, entries, truncated: false } });

test('真实 C-770 当前运行编译去掉精神长廊而保留实体、供应及带条件出口', async () => {
  const fixture = await readPrimarySourceFixture();
  const original = fixture.entries.find(({ level }) => level.slug === 'level-c-770').level;
  const untouched = JSON.stringify(original);
  const level = normalizeRuntimeLevel({ ...original, survivalDifficulty: 'Class 1',
    semanticContract: { survivalDifficulty: 'Class 1' } });
  assert.equal(level.survivalDifficulty, 'Class 0');
  assert.equal(level.semanticContract.survivalDifficulty, 'Class 0');
  assert.equal(level.survivalDifficultyEvidence.evidence, '等级 0');
  assert.deepEqual(level.entities, ['小黄鸭']);
  assert.ok(level.facts.resources.some((text) => /沐浴露和洗发水/u.test(text)));
  assert.equal(level.facts.exits.length, 5);
  assert.ok(level.facts.exits.some((text) => /^洗净身体，当你神清气爽时/u.test(text)));
  assert.ok(!level.sourceContract.operableObjects.includes('走廊'));
  assert.ok(!level.sourceContract.pathObjects.includes('走廊'));
  assert.ok(!level.sourceContract.operableObjects.includes('平台'));
  assert.ok(!level.sourceContract.operableObjects.includes('门'));
  assert.ok(!level.sourceContract.evidence.some((item) => item.canonical === '地面' && /占地面积/u.test(item.excerpt)));
  assert.ok(!compileLevelFacts(level).paths.some((path) => path.name === '走廊'));
  assert.equal(JSON.stringify(original), untouched);
});

test('比喻/记忆里的词命中不构造家具，后句真实空间仍具有准确证据', () => {
  const level = source([{ section: ['描述'], text: '流浪者的思绪跨越时间长廊，在记忆中的房间里看见河流。大厅后面有一条真实走廊，走廊连接两间客房。房间里放着一台设备。' }]);
  const contract = buildSourceContract(level);
  assert.ok(contract.operableObjects.includes('走廊'));
  assert.ok(contract.operableObjects.includes('房间'));
  assert.ok(contract.operableObjects.includes('机器'));
  assert.ok(!contract.operableObjects.includes('河流'));
  assert.equal(contract.evidence.find((item) => item.canonical === '走廊').excerpt, '大厅后面有一条真实走廊，走廊连接两间客房。');
  assert.doesNotMatch(contract.evidence.find((item) => item.canonical === '房间').excerpt, /记忆/u);
  assert.ok(!compileLevelFacts(level).paths.some((path) => path.evidence.some((item) => /时间长廊/u.test(item.excerpt))));
});

test('描述中的实体命名有明确肯定语法，否定命名不能成为已确认实体', () => {
  const absent = buildSourceContract(source([{ section: ['描述'], text: '本区域没有实体——星灯灵。房间始终明亮。' }]));
  assert.deepEqual(absent.entities, []);
  const present = buildSourceContract(source([{ section: ['描述'], text: '房间中的唯一实体——星灯灵（别名灯童）不会攻击人类。' }]));
  assert.deepEqual(present.entities, ['星灯灵']);
});

test('真实 C-770 介绍按规则/白光/供应归类，保留注水与回忆的完整条件', async () => {
  const fixture = await readPrimarySourceFixture();
  const original = fixture.entries.find(({ level }) => level.slug === 'level-c-770').level;
  const intro = { ...original, ...buildSourceLevelIntro(original) };
  const groups = readSourceLevelIntro(intro);
  const section = (id) => groups.find((group) => group.id === id).items;
  assert.ok(!section('space').some((item) => /白光|时间长廊/u.test(item.text)));
  assert.ok(section('sensory').some((item) => /温和的白光/u.test(item.text)));
  assert.ok(section('anomaly').some((item) => /无法打破/u.test(item.text)));
  const memory = section('anomaly').find((item) => /时间长廊/u.test(item.text));
  assert.match(memory.text, /^倘若感性/u);
  assert.match(memory.text, /以回忆的方式/u);
  const fog = section('sensory').find((item) => /最终填满/u.test(item.text));
  assert.match(fog.text, /^在浴缸注水期间/u);
  assert.match(fog.text, /到达既定水位后停止/u);
  assert.ok(section('risk').some((item) => /食物资源的匮乏/u.test(item.text)));
  assert.ok(section('risk').some((item) => /沐浴露和洗发水/u.test(item.text)));
});

test('真实 C-1235 和其他名词表外结构不把量词/动作/部件残片当作对象名', async () => {
  const fixture = await readPrimarySourceFixture();
  const original = fixture.entries.find(({ level }) => level.slug === 'level-c-1235').level;
  const contract = buildSourceContract(original);
  for (const term of ['石桥', '木制廊桥', '铜板', '黑色玄武岩八角塔楼']) {
    assert.ok(contract.operableObjects.includes(term), term);
    assert.ok(contract.evidence.find((item) => item.canonical === term)?.excerpt.includes(term), term);
  }
  assert.ok(!contract.operableObjects.some((name) => /^(?:座|间架设|壁覆|色玄武岩)|七塔塔$/u.test(name)));
  const generic = buildSourceContract({ slug: 'level-generic', summary: ['河上有一座竹桥。流浪者架设木制廊桥。七塔塔尖朝北，外壁覆铜板。'] });
  assert.ok(generic.operableObjects.includes('竹桥'));
  assert.ok(generic.operableObjects.includes('木制廊桥'));
  assert.ok(generic.operableObjects.includes('铜板'));
  assert.ok(!generic.operableObjects.includes('七塔塔'));
});

test('等级只来自紧邻官方组件，特殊等级不映射为安全或默认 Class 1', () => {
  for (const [label, value] of [['等级等級 0', 'Class 0'], ['3 级級', 'Class 3'],
    ['等级等級 宜居诱饵', '宜居诱饵'], ['等级等級 unknown', 'unknown'], ['等级Ψ', 'Ψ'], ['等级等級 2e - 环境', '2e - 环境']]) {
    const level = source([{ section: [], text: '生存难度：生存難度：' }, { section: [], text: label }]);
    const rating = extractSourceSurvivalDifficulty(level);
    assert.equal(rating.value, value);
    assert.equal(rating.evidence, label);
    assert.equal(rating.sourceRef.entryIndex, 1);
  }
  const imagined = source([{ section: ['探索日志'], text: '生存难度：' }, { section: ['探索日志'], text: '等级 0' },
    { section: ['描述'], text: '这座建筑看起来非常安全，墙上标着等级 1。' }]);
  assert.equal(extractSourceSurvivalDifficulty(imagined), null);
  assert.equal(normalizeRuntimeLevel({ ...imagined, survivalDifficulty: 'Class 1' }).survivalDifficulty, '');
});

test('资料知识保持条件/缺供/不可饮用，且出口目的地不成为当下家具', () => {
  const level = source([{ section: ['描述'], text: '房间里有一个储物柜。' },
    { section: ['资源'], text: '只有按下蓝色按钮时才会提供杏仁水。柜中没有食物；瓶装水不可饮用。' },
    { section: ['入口和出口', '入口'], text: '从 Level 4 的走廊可以进入这里。' },
    { section: ['入口和出口', '出口'], text: '如果结算所有物品，通过出口会到达 Level 37 的平台。' }]);
  const knowledge = buildSourceKnowledge(level);
  assert.equal(knowledge.resources.length, 1);
  assert.match(knowledge.resources[0].text, /^只有按下蓝色按钮/u);
  assert.match(knowledge.resources[0].text, /没有食物；瓶装水不可饮用/u);
  assert.equal(knowledge.exits.length, 1);
  assert.match(knowledge.exits[0].text, /^如果结算所有物品/u);
  assert.equal(knowledge.exits[0].role, 'source-knowledge-not-current');
  const runtime = normalizeRuntimeLevel(level);
  assert.ok(!runtime.sourceContract.operableObjects.includes('平台'));
  assert.ok(!runtime.sourceContract.pathObjects.includes('出口'));
});

test('不同宇宙/部分归档/宣传和证言不能成为确定供应或官方等级', () => {
  const level = source([{ section: ['描述'], text: '我们诚邀您加入度假运营，本俱乐部提供免费美食。' },
    { section: ['景点'], text: '这里免费提供所有物资。' }, { section: ['日记'], text: '我昨天找到很多杏仁水。' }]);
  assert.deepEqual(buildSourceKnowledge(level).resources, []);
  const foreign = { ...level, loreSource: { ...level.loreSource, url: 'https://backrooms.fandom.com/zh/wiki/Level_C-9999' } };
  assert.deepEqual(buildSourceKnowledge(foreign).resources, []);
  assert.equal(extractSourceSurvivalDifficulty(foreign), null);
  const partial = { ...level, loreSource: { ...level.loreSource, truncated: true } };
  assert.deepEqual(buildSourceKnowledge(partial).exits, []);
  assert.equal(extractSourceSurvivalDifficulty(partial), null);
});

test('跨段的新阶段供应带原始触发证据，不能被裸字串重新解释为当前库存', () => {
  const trigger = '当流浪者按下按钮后，一切场景改变。';
  const level = source([{ section: ['描述'], text: trigger },
    { section: ['描述'], text: '新房间内可以找到杏仁水和食物。' }]);
  const resource = buildSourceKnowledge(level).resources[0];
  assert.equal(resource.text, level.loreSource.entries[1].text);
  assert.equal(resource.sourceRef.phaseEntryIndex, 0);
  assert.equal(resource.sourceRef.phaseText, trigger);
  assert.equal(resource.role, 'source-knowledge-not-current');
});

test('200 固定真实资料的资源/出口/等级逐项对照原段，无改源和外部调用', async () => {
  const fixture = await readPrimarySourceFixture();
  const original = JSON.stringify(fixture);
  let ratings = 0; let resources = 0; let exits = 0;
  for (const { level } of fixture.entries) {
    const knowledge = buildSourceKnowledge(level);
    const items = [...knowledge.resources, ...knowledge.exits,
      ...(knowledge.survivalDifficulty ? [knowledge.survivalDifficulty] : [])];
    for (const item of items) {
      const raw = level.loreSource.entries[item.sourceRef.entryIndex];
      assert.equal(item.sourceRef.url, level.loreSource.url, level.slug);
      assert.equal(item.evidence, raw.text.replace(/\s+/gu, ' ').trim(), level.slug);
      assert.ok(item.evidence.includes(item.text), level.slug);
      assert.equal(item.role, 'source-knowledge-not-current');
      assert.ok(!/日记|日志|历史|访谈|创作说明|作者/u.test(item.sourceRef.section.join('/')), level.slug);
    }
    ratings += Boolean(knowledge.survivalDifficulty); resources += knowledge.resources.length; exits += knowledge.exits.length;
  }
  assert.ok(ratings > 150 && resources > 200 && exits > 500);
  assert.equal(JSON.stringify(fixture), original);
});
