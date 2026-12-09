import test from 'node:test';
import assert from 'node:assert/strict';
import { introTopicalUnits, introCategory, selectIntroHighlights, introEntryNature, projectIntroDocumentNature } from './intro-excerpts.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';
import { readSourceLevelIntro, readSourceIntroDocuments, readSourceIntroReliability } from '../src/level-intro.js';
import { groupIntroItemsByContext, sourceIntroPreviewCount, sourceIntroUrl } from '../src/source-intro-contract.js';
import { LEVEL_INTRO_VERSION } from '../src/content-contract.js';

const source = (entries, slug = 'level-9898') => ({ slug, loreSource: { version: LORE_SOURCE_VERSION,
  url: `https://backrooms-wiki-cn.wikidot.com/${slug}`, entries, truncated: false } });
const compile = (level) => ({ ...level, ...buildSourceLevelIntro(level) });

test('空间首句不被后面的异常词重分类，材质和危险分别成条且逐字连续', () => {
  const paragraph = '空间由多个房间与走廊构成。然而，在异常这一点上房间相同。墙面覆盖白色瓷砖。倘若未携带装备，深水可能导致溺死。';
  const units = introTopicalUnits(paragraph, ['描述']);
  assert.equal(units[0].id, 'space');
  assert.equal(units[0].text, '空间由多个房间与走廊构成。');
  assert.ok(units.some(({ id, text }) => id === 'sensory' && text === '墙面覆盖白色瓷砖。'));
  assert.ok(units.some(({ id, text }) => id === 'risk' && /倘若未携带装备/u.test(text)));
  assert.ok(units.every(({ text }) => paragraph.includes(text)));
  assert.equal(introCategory('在本层折返会回到起点，导航设备失效。'), 'anomaly');
});

test('段首条件、代词后果及引语中的句号保持完整，不留下它/第二至第六的孤句', () => {
  const conditional = '如果光线熄灭，房间可能变化。它会暂时封闭，直到灯亮。';
  assert.equal(introTopicalUnits(conditional).length, 1);
  const subject = '塔群位于城市西侧。第二至第六塔为实心，每六十年发生一次变化。';
  const units = introTopicalUnits(subject);
  assert.equal(units.length, 1);
  assert.equal(units[0].text, subject);
  const quote = '墙上告示写着“第一句。第二句。”。墙面是白色的。';
  assert.equal(introTopicalUnits(quote)[0].text, '墙上告示写着“第一句。第二句。”。');
  const sound = '本层声音受到干扰。例如，水波不再发出声音，人声变得沉闷。';
  assert.equal(introTopicalUnits(sound)[0].text, sound);
});

test('来源导航规则中的你的足迹不被误删，禁止进入不能藏进空间描述', () => {
  const rule = '在Level 9898中，沿着你的足迹折返会回到起点，导航设备无法定位。';
  const result = compile(source([{ section: ['描述'], text: rule },
    { section: ['描述'], text: '普通流浪者不被允许登上望楼，仅能通过居民口述得知内部陈设。' }]));
  assert.ok(result.levelIntroSections.find(({ id }) => id === 'anomaly').items.some(({ text }) => text === rule));
  assert.ok(result.levelIntroSections.find(({ id }) => id === 'risk').items.some(({ text }) => /不被允许登上望楼/u.test(text)));
});

test('开篇引语不抢占真实描述，混合段的我们式推测不抹掉独立城市信息', () => {
  const level = source([
    { section: [], text: '“这里是一片无尽草原，六亿平方英里的传说。' },
    { section: [], text: '愿诸神保佑你……”' },
    { section: ['描述：'], text: '这是一座位于两河交汇处的城市。我们不排除它有灵性的可能性。' },
    { section: ['描述'], text: '街道两侧铺有白色瓷砖。' },
  ]);
  const result = compile(level);
  const items = readSourceLevelIntro(result).flatMap(({ items }) => items);
  assert.ok(items.some(({ text }) => text === '这是一座位于两河交汇处的城市。'));
  assert.doesNotMatch(items.map(({ text }) => text).join(''), /六亿|诸神|我们不排除/u);
  assert.ok(items.every(({ context }) => !context.includes('描述：')));
});

test('不从第一人称段落抽出脱离证言的半句；资料有限保留出处但不合成介绍', () => {
  const level = source([{ section: ['描述'], text: '我醒了。一座白色房间笼罩着我。我曾在这里失去同伴。' }]);
  const result = compile(level);
  assert.equal(result.levelIntroStatus, 'source-limited');
  assert.equal(result.levelIntroStats.selectedItems, 0);
  assert.equal(readSourceLevelIntro(result).length, 4);
  assert.ok(result.levelIntroSource.url);
  assert.ok(readSourceLevelIntro(result).every(({ items }) => items.length === 0));
});

test('每条阶段材料携带真实触发前提；概览优先常态，分片不伪称规则已触发', () => {
  const trigger = '当流浪者按下按钮后，一切都变了。';
  const level = source([
    { section: ['描述'], text: '主体为一座山谷城市，两侧有宽阔街道。' },
    { section: ['描述'], text: '城市中央有一片广场与数座高塔。' },
    { section: ['描述'], text: '城市北侧有一处公园与一座桥。' },
    { section: ['描述'], text: trigger },
    { section: ['描述'], text: 'Level 9898的城市变成无数旋转的房间。' },
  ]);
  const result = compile(level);
  const phase = result.levelIntroSections.flatMap(({ items }) => items).find(({ sourceRef }) => sourceRef.entryIndex === 4);
  assert.ok(phase);
  assert.equal(phase.sourceRef.conditionEntryIndex, 3);
  assert.equal(phase.sourceRef.conditionText, trigger);
  assert.ok(phase.context.includes(trigger));
  assert.ok(readSourceLevelIntro(result).flatMap(({ items }) => items).includes(phase));
  const candidates = Array.from({ length: 4 }, (_, index) => ({ text: `真实地点${index}。`, context: index === 3 ? trigger : '',
    priority: index === 3 ? 100 : 0, sourceOffset: 0, sourceRef: { entryIndex: index, ...(index === 3 ? { phaseEntryIndex: 3 } : {}) } }));
  assert.ok(selectIntroHighlights(candidates, 'space').slice(0, 3).every(({ sourceRef }) => sourceRef.phaseEntryIndex === undefined));
});

test('长空间档案不能用尽全局配额，风险仍获得完整的首条来源', () => {
  const entries = Array.from({ length: 15 }, (_, index) => ({ section: ['描述'], text: `这里是一座森林建筑${index}，` + '树木与走廊相连'.repeat(90) + '。' }));
  const risk = '这里的深水可能导致溺死，不建议无装备的流浪者探索。';
  const result = compile(source([...entries, { section: ['危险'], text: risk }]));
  assert.ok(result.levelIntroStats.selectedChars <= 6000);
  assert.ok(result.levelIntroSections.find(({ id }) => id === 'risk').items.some(({ text }) => text === risk));
  assert.ok(result.levelIntroSections.every(({ items }) => items.length <= 8));
});

test('命名层级与完整数字/字母亚层可匹配真实页面，不能混到父层或别源', () => {
  assert.equal(sourceIntroUrl('https://backrooms-wiki-cn.wikidot.com/level-c-30-k', 'level-c-30.k'), 'https://backrooms-wiki-cn.wikidot.com/level-c-30-k');
  assert.equal(sourceIntroUrl('https://backrooms-wiki-cn.wikidot.com/level-c-picture', 'level-c-picture'), 'https://backrooms-wiki-cn.wikidot.com/level-c-picture');
  assert.equal(sourceIntroUrl('https://backrooms-wiki-cn.wikidot.com/level-c-30', 'level-c-30.k'), '');
  assert.equal(sourceIntroUrl('https://backrooms.fandom.com/wiki/level-0', 'level-0'), '');
  assert.equal(sourceIntroUrl('https://user:secret@backrooms-wiki-cn.wikidot.com/level-0', 'level-0'), '');
});

test('浏览器检查实际原段/条件依据，缺版本和伪造出处不放行', () => {
  const result = compile(source([{ section: ['描述'], text: '这是一条宽敞的白色瓷砖走廊。' }]));
  assert.equal(result.levelIntroContractVersion, LEVEL_INTRO_VERSION);
  const forged = structuredClone(result);
  forged.levelIntroSections[0].items[0].text = '伪造的黄色走廊。';
  forged.levelIntroSections[0].items[0].evidence = '伪造的黄色走廊。';
  assert.deepEqual(readSourceLevelIntro(forged), []);
  const missingVersion = { ...result, levelIntroContractVersion: undefined };
  assert.deepEqual(readSourceLevelIntro(missingVersion), []);
});

test('概览只按完整条目控制篇幅，更多摘录与同一区域分组不截掉限定', () => {
  const items = Array.from({ length: 5 }, (_, index) => ({ text: `条目${index}。` + '完整事实'.repeat(30), context: index < 3 ? '深层区' : '表层区' }));
  assert.equal(sourceIntroPreviewCount(items), 3);
  assert.deepEqual(groupIntroItemsByContext(items).map(({ context, items }) => [context, items.length]), [['深层区', 3], ['表层区', 2]]);
  assert.equal(sourceIntroPreviewCount([{ text: '原始完整条件'.repeat(150) }, ...items]), 1);
});

test('恒定气温/普通气候是环境；消毒水不能因为包含毒字误判危险', () => {
  assert.equal(introCategory('气候恒定为舒适的晚春，空气中弥漫着清新的香气。'), 'sensory');
  assert.equal(introCategory('层级中的温度基本保持在26℃左右，空气潮湿且始终存在着一股发霉的味道。'), 'sensory');
  assert.equal(introCategory('这些干燥的仓库中弥漫着来源未知的消毒水气味。'), 'sensory');
  assert.equal(introCategory('刃草的叶片边缘有金属化，在此处行走极易被划伤。'), 'risk');
  assert.equal(introCategory('大雨过后，山体塌方和落石使道路十分危险。'), 'risk');
});

test('混合目录名不能替句子定性；非危险光照、物理异常与明确风险各归其栏', () => {
  const mixed = ['描述', '现象与实体'];
  for (const [text, expected] of [
    ['附近的大门与回廊相连。', 'space'],
    ['夜间灯光渐暗，雾气逐渐变浓。', 'sensory'],
    ['附近有数个由光构成的生物。', 'anomaly'],
    ['每隔一段时间会响起铃声。', 'sensory'],
    ['水位升高时，积水将流浪者吞没。', 'risk'],
    ['此处的气体可能造成缺氧。', 'risk'],
  ]) assert.equal(introCategory(text, mixed), expected, text);
  assert.equal(introCategory('本区域没有已知实体。', ['描述', '实体']), 'risk');
  assert.equal(introCategory('光照降低后才会出现异常。', ['描述', '天气与规则']), 'anomaly');
  const condition = '在警报响起期间，走廊里聚集大量白雾。';
  const risk = '过浓的雾团将使人员的视野严重受限。';
  const paragraph = condition + risk;
  const grouped = readSourceLevelIntro(compile(source([{ section: mixed, text: paragraph }])));
  assert.ok(grouped.find(({ id }) => id === 'sensory').items.some(({ text }) => text === condition));
  const detail = grouped.find(({ id }) => id === 'risk').items.find(({ text }) => text === risk);
  assert.equal(detail.antecedent.text, condition);
  assert.equal(detail.antecedent.evidence, paragraph);
});

test('连排对偶诗句与宣传公告不把修辞和承诺注册为固定空间规则', () => {
  const verses = ['微风轻柔吹过了风景如画的走廊，家具单调重复在无穷无尽的深渊',
    '旅人凝重眺望着透明至清的墙壁，大雾平静掩盖着无边无际的真面',
    '信念早已成为了破败不堪的废墟，外景早已变成了心智混乱的开端'];
  assert.ok(projectIntroDocumentNature(verses.map((text) => ({ text, section: ['描述', '幻境'] })))
    .every((entry) => introEntryNature(entry) === 'literary'));
  const advertised = compile(source([
    { section: [], text: '我们以无比激动的心情宣布——由旅游集团建造并运营的度假胜地，现已进入开幕倒计时！' },
    { section: ['景点速览'], text: '这是一个舒适的海湾，免费饮品与食物供应充足，所有房间永远不会出现危险。' },
  ]));
  assert.equal(advertised.levelIntroStatus, 'source-limited');
  assert.equal(readSourceLevelIntro(advertised).flatMap(({ items }) => items).length, 0);
  assert.ok(readSourceIntroDocuments(advertised).length > 0);
  assert.ok(readSourceIntroDocuments(advertised).every(({ genre }) => genre === 'advertisement'));
});

test('完整事实后接清单导语，导语单独剔除而非把前面事实一并删掉', () => {
  const first = '该层级的全空间内回荡着持续不断的声音。这些声音存在着严重的失真和卡顿。';
  const level = compile(source([{ section: ['描述'], text: `${first}据大量流浪者反馈，声音的具体内容包括：` }]));
  const items = readSourceLevelIntro(level).flatMap(({ items }) => items);
  assert.ok(items.some(({ text }) => text === first));
  assert.ok(items.every(({ text }) => !text.endsWith('内容包括：')));
});

test('跨段主语保留可核验原文前提；没有前提的代词句不独立展示', () => {
  const antecedent = '发泡的黑色盘状物低悬于天空，外观如同圆盘。';
  const detail = '该物体为非光源，沿着地平线缓慢地移动。';
  const level = compile(source([{ section: ['描述'], text: antecedent }, { section: ['描述'], text: detail }]));
  const item = readSourceLevelIntro(level).flatMap(({ items }) => items).find(({ text }) => text === detail);
  assert.equal(item.antecedent.text, antecedent);
  assert.equal(item.antecedent.sourceRef.entryIndex, 0);
  const unknown = compile(source([{ section: ['描述'], text: detail }]));
  assert.ok(readSourceLevelIntro(unknown).every(({ items }) => items.length === 0));
  const forged = structuredClone(level);
  const mutated = forged.levelIntroSections.flatMap(({ items }) => items).find(({ text }) => text === detail);
  mutated.antecedent.text = '另外一个完全不同的物体。';
  assert.ok(readSourceLevelIntro(forged).flatMap(({ items }) => items).every(({ text }) => text !== detail));
});

test('未知来源可靠性与短实体说明同时保留，缺失限定不能放行', () => {
  const caveat = '几乎我们所掌握的全部内容都是由一位访客提供的，无法证实内容的真实性。';
  const statement = '该层级没有已知实体。';
  const level = compile(source([{ section: [], text: caveat }, { section: ['实体'], text: statement }]));
  const item = readSourceLevelIntro(level).flatMap(({ items }) => items).find(({ text }) => text === statement);
  assert.equal(item.sourceRef.reliabilityEntryIndex, 0);
  assert.equal(readSourceIntroReliability(level).text, caveat);
  const forged = structuredClone(level);
  delete forged.levelIntroSource.reliability;
  assert.deepEqual(readSourceLevelIntro(forged), []);
  const incomplete = structuredClone(level);
  delete incomplete.levelIntroSections.find(({ id }) => id === 'risk').items[0].sourceRef.reliabilityText;
  assert.deepEqual(readSourceLevelIntro(incomplete), []);
});

test('叙事材料必须是完整原段，不能截出描述冒充事实或自由篡改资料性质', () => {
  const paragraph = '我醒在船上，身边是冰冷的暴风雨。我并不知道任何其他人是否也看到这样的海洋。';
  const level = compile(source([{ section: ['描述'], text: paragraph }]));
  assert.equal(level.levelIntroStatus, 'source-limited');
  assert.equal(readSourceIntroDocuments(level)[0].text, paragraph);
  const forged = structuredClone(level);
  forged.levelIntroDocuments[0].text = '身边是冰冷的暴风雨。';
  assert.deepEqual(readSourceIntroDocuments(forged), []);
  const invalid = structuredClone(level);
  invalid.levelIntroDocuments[0].genre = 'confirmed-rule';
  assert.deepEqual(readSourceIntroDocuments(invalid), []);
});

test('资料设施主语与研究或建议中的这些指代通用绑定，不依赖层级名称', () => {
  const subject = '本层级存在两座火力发电厂，彼此相距约五十公里。';
  const finding = '对这些发电厂的研究表明，附近存在致命辐射。';
  const advice = '我们建议流浪者远离这些建筑，直到调查结束。';
  const text = subject + finding + advice;
  const groups = readSourceLevelIntro(compile(source([{ section: ['描述'], text }])));
  assert.equal(introCategory(subject), 'space');
  const item = groups.find(group => group.id === 'risk').items.find(item => item.text.includes(finding));
  assert.ok(item); assert.ok(item.text.includes(subject)); assert.ok(item.text.includes(advice));
  assert.equal(item.evidence, text);
  // The existing personal_archive_voice gate does not support this wording.
  // Keep it as a conservative rejection, not a reason to broaden authority.
  const unsupported = text.replace('我们建议流浪者', '我们建议访客');
  const withheld = readSourceLevelIntro(compile(source([{ section: ['描述'], text: unsupported }])));
  assert.ok(withheld.flatMap(group => group.items).every(item => !item.text.includes('我们建议访客')));
});

test('原物表面标签不是页面标签；物品指代、来源条件和其他元信息不能趁复核丢失', () => {
  const subject = '在清洗前，流浪者可以打开储物柜，里面会摆放瓶装用品。';
  const detail = '除去其表面没有标签信息，它们的成分被证实没有危害，可以放心使用。';
  const compileItems = entries => readSourceLevelIntro(compile(source(entries.map(text => ({ section: ['描述'], text })))))
    .flatMap(group => group.items);
  const item = compileItems([subject + detail]).find(item => item.text.includes(detail));
  assert.ok(item); assert.equal(item.text, subject + detail);
  for (const entries of [[detail], ['这里是一条宽阔的走廊。', detail],
    [subject + detail.replace('。', '，页面信息和评分需要登录查看。')],
    [subject + detail.replace('。', '，[[include component:rating]]。')]]) {
    assert.ok(!compileItems(entries).some(item => item.text.includes(detail)), JSON.stringify(entries));
  }
});

test('食饮安全报告只恢复完整资料限定，历史/异层/阶段与页面元信息仍受原门约束', () => {
  const statement = '水池中的水被认为可以安全饮用，尽管报告称其有泥土味道。';
  const itemsFor = (text, section = ['描述']) => readSourceLevelIntro(compile(source([{ section, text }])))
    .flatMap(group => group.items);
  assert.ok(itemsFor(statement).some(item => item.text === statement));
  const conditional = '如果净化按钮亮起，' + statement;
  assert.ok(itemsFor(conditional).some(item => item.text === conditional));
  for (const text of [statement.replace('。', '，页面信息：标签和评分。'),
    '水池中的水曾经被认为可以安全饮用，尽管报告称其有泥土味道。',
    'Level 9 的水被认为可以安全饮用，尽管报告称其有泥土味道。']) {
    assert.deepEqual(itemsFor(text), [], text);
  }
  assert.deepEqual(itemsFor(statement, ['探索报告']), []);
});
