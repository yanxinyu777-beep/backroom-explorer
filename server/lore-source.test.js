import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLoreSource, selectLoreForTurn, projectLoreEntries } from './lore-source.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { normalizeRuntimeLevel } from './level-enhancer.js';
import { sanitizeRuntimeFact } from './runtime-fact-contract.js';
import { selectSceneSource } from './scene-source.js';
import { chooseNarrativeFacts } from './narrative/fact-selection.js';
import { sourceFactUnits } from './narrative/source-fact-units.js';

test('旧缓存中第一人称信件/开场经历不因谓词未列举而投到当前玩家', () => {
  const entries = [
    { section: [], text: '只是提醒，我给你写这封信是想让你别再把人往门里送。' },
    { section: ['描述'], text: '肌肉记忆促使我冲向船舷，扯住船帆，拼命地想要抢回控制权。' },
    { section: [], text: '理了理牛仔裤，抬头望去，我正发觉自身正站在一间酒所之中。' },
    { section: ['描述'], text: '酒吧由木板铺成，窗外永远是夕阳。' },
    { section: ['规则'], text: '墙上告示写着“我只接受登记过的货物”。' },
    { section: ['描述'], text: '空间的自我修复机制始终有效。' },
  ];
  const level = { loreSource: { version: 'lore-v3-complete-dom-archive', entries, truncated: false } };
  const result = selectLoreForTurn(level).entries.map(({ text }) => text).join('');
  assert.doesNotMatch(result, /写这封信|冲向船舷|牛仔裤/u);
  assert.match(result, /木板|告示写着|自我修复/u);
  assert.equal(entries.length, 6);
});

test('旧缓存幻觉列表保留父限定，不能把门/噪音例子当无条件现场事件', () => {
  const entries = [
    { section: ['描述'], text: '在本层中，人员普遍会产生幻觉，通常包括以下几种：' },
    { section: ['描述'], text: '荧光灯噪音逐渐增大，随后突然归于寂静。' },
    { section: ['描述'], text: '观察到门的出现。' },
    { section: ['描述'], text: '听见类似昆虫发出的吱吱声。' },
    { section: ['描述'], text: '根据化验分析，空气的成分正在改变。' },
    { section: ['规则'], text: '离开前必须结算。' },
  ];
  const before = JSON.stringify(entries);
  const projected = projectLoreEntries(entries);
  assert.equal(projected[2].knowledgeCondition.text, entries[0].text);
  assert.equal(projected[4].knowledgeCondition, undefined);
  const level = { slug: 'level-fixture', loreSource: { version: 'lore-v3-complete-dom-archive', entries, truncated: false } };
  const selected = selectLoreForTurn(level).entries;
  assert.ok(selected.find((entry) => /观察到门/u.test(entry.text)).text.startsWith(entries[0].text));
  const card = buildSceneCardFromContext({ level, actionText: '观察周围环境' });
  assert.ok(card.levelFacts.validationFacts.some((fact) => /幻觉.+门的出现/u.test(fact)));
  assert.equal(JSON.stringify(entries), before);
});

test('新抓取的幻觉列表直接保留原父语句，不靠编号或幻觉物件白名单', () => {
  const lore = extractLoreSource('<div id="page-content"><h2>描述</h2><p>人员可能产生幻觉，通常包括以下几种：</p><ul><li>房门忽然出现。</li><li>天空变成紫色。</li></ul><p>根据检测，温度保持恒定。</p></div>');
  assert.ok(lore.entries.some((entry) => /^人员可能产生幻觉.+天空变成紫色/u.test(entry.text)));
});

test('无日志标题的复原见证跨段保留角色，不把神话画面当当前世界', () => {
  const entries = [
    { section: ['描述'], text: '这里是一片沙漠，天空昏黄。' },
    { section: ['异常特征'], text: '重要信息在旧物内被发现，并且拼接复原完成。' },
    { section: ['异常特征'], text: '太阳出来了。' },
    { section: ['异常特征'], text: '九只鸟围绕着我，站成一圈。' },
    { section: ['异常特征'], text: '白鸟化作太阳，门框冒出浓厚血雾。' },
    { section: ['异常特征'], text: '我丢下笔。' },
    { section: ['规则'], text: '离开前必须扫描物品。' },
  ];
  const level = { loreSource: { version: 'lore-v3-complete-dom-archive', entries, truncated: false } };
  const before = JSON.stringify(entries);
  const projected = projectLoreEntries(entries);
  assert.equal(projected[4].role, 'documentary');
  assert.doesNotMatch(selectLoreForTurn(level).entries.map(({ text }) => text).join(''), /白鸟化作|太阳出来了|血雾/);
  assert.match(selectLoreForTurn(level).entries.map(({ text }) => text).join(''), /必须扫描/);
  assert.equal(JSON.stringify(entries), before);
});

test('blockquote中整份个人见证不逐句恢复为现场，纯规则引文仍保留', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h2>描述</h2><blockquote><p>我看见一只红鸟。</p><p>太阳变成了海，城镇正在融化。</p></blockquote><p>现在地面仍是一片沙地。</p><h2>规则</h2><blockquote><p>离开前必须扫描物品。</p></blockquote></div>');
  assert.match(JSON.stringify(loreSource), /太阳变成/);
  assert.doesNotMatch(JSON.stringify(selectLoreForTurn({ loreSource }).entries), /红鸟|城镇正在融化/);
  assert.match(JSON.stringify(selectLoreForTurn({ loreSource }).entries), /必须扫描/);
});

test('资源和异常性质是文章主题，不当成可进入的物理区域', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h2>资源</h2><p>资源匮乏，建筑中仅有电源。</p><h2>温度</h2><p>这里的温度保持恒定。</p></div>');
  const result = selectLoreForTurn({ loreSource });
  assert.equal(result.active, '');
  assert.deepEqual(result.availableSections, []);
});

test('作者建模工具和鸣谢不进入正文取材，照片拍摄角度不成为现场', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><p>房间由白色砖墙与水泥地构成。</p><p>某处楼梯的照片。拍摄者正向下看。</p><h2>附加信息</h2><p>没错就是电脑自带的那个画图3D，这个彩笔除了这个就不会用其他东西建模了</p><h2>特此鸣谢</h2><p>某用户在提问区给予我的帮助；</p></div>');
  const level = { slug: 'level-meaning-fixture', loreSource };
  assert.doesNotMatch(selectSceneSource(level).blocks.join(''), /拍摄者|建模|提问区/u);
});

test('作者说明和旅行者局部感想只留归档，旧摘要不能绕回现场材料', () => {
  const personal = '在这场探索中，我走过无数房间。然而在这里，每个角落都被光辉触及。';
  const author = '参考了部分传统建筑与民俗文化，加入了部分自创元素。';
  const loreSource = extractLoreSource(`<div id="page-content"><h1>描述</h1><p>一些房间没有光源，完全处于黑暗之中。</p><h2>附加信息</h2><p>${personal}</p><h2>出口</h2><p>${author}</p></div>`);
  const level = { slug: 'level-fixture', loreSource, summary: [personal], blocks: [author] };
  assert.match(JSON.stringify(loreSource), /每个角落|自创元素/u);
  assert.doesNotMatch(JSON.stringify(selectSceneSource(level)), /每个角落|自创元素/u);
  assert.doesNotMatch(buildSceneCardFromContext({ level, actionText: '观察光线' }).levelFacts.allowedFacts.join(''), /每个角落|自创元素/u);
  const onlyNotes = { ...level, loreSource: extractLoreSource(`<div id="page-content"><p>${author}</p></div>`) };
  assert.deepEqual(selectSceneSource(onlyNotes).blocks, []);
});

test('望楼陈设与口述/准入条件不可被拆开抢占选材预算，不按层级编号处理', () => {
  const paragraph = '公共望楼建在六层建筑之上，顶楼内嵌圆形铜板。楼檐挂着铜锣。公共望楼平常不允许普通流浪者登上，仅能通过居民口述得知陈设。';
  assert.deepEqual(sourceFactUnits(paragraph), [paragraph]);
  assert.deepEqual(chooseNarrativeFacts(sourceFactUnits(paragraph), '观察铜板', { count: 10, chars: 25 }).facts, []);
  const loreSource = extractLoreSource(`<div id="page-content"><h1>描述</h1><p>${paragraph}</p></div>`);
  const card = buildSceneCardFromContext({ level: { slug: 'level-fixture', loreSource }, actionText: '观察铜板' });
  assert.equal(card.levelFacts.allowedFacts.length, 1);
  assert.match(card.levelFacts.allowedFacts[0], /六层.*铜板.*不允许.*口述/u);
});

test('写作材料不能复用介绍页的可见性过滤：免费规则、补货条件和入口设备保留', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><p>所有物件带有条形码，扫描器可以读取。离开前必须扫描物品，但所有物品均为免费。物品似乎会在被消耗前自动补满。</p><h2>前厅</h2><p>前厅位于入口处，其内有售货机。这里是流浪者进入层级后最先到达的地方。</p><p>所有图片均由作者制作，符合CC-BY-SA 4.0协议。</p><p>生存等级生存等級</p><p>过道的图片。</p></div>');
  const card = buildSceneCardFromContext({ level: { slug: 'level-fixture', loreSource }, actionText: '观察设备' });
  const facts = card.levelFacts.allowedFacts.join('');
  assert.match(facts, /扫描.*免费.*似乎.*补满/u);
  assert.match(facts, /售货机/u);
  assert.doesNotMatch(facts, /CC-BY|图片|生存等级/u);
});

test('裸正文与 div/BR 被完整归档；隐藏说明剔除而隐藏实体标签页保留', () => {
  const lore = extractLoreSource('<div id="page-content"><div style="display:none">使用 CSS 进行自定义 [[include]]<h1>如何使用</h1><p>不应进入档案。</p></div><h1>描述</h1>城市位于两条河流交汇处。<br>街巷铺着红砖。<div>房屋均为三层。<p>门前有庭院。</p>屋顶低矮。</div><h1>实体</h1><div style="display:none"><p>守灯者是一个人形实体，始终留在入口处。</p></div></div>');
  assert.equal(lore.entries.length, 6);
  assert.doesNotMatch(JSON.stringify(lore), /不应进入档案|如何使用/u);
  const level = normalizeRuntimeLevel({ slug: 'level-42', summary: ['旧简介。'], loreSource: lore });
  assert.ok(level.entities.includes('守灯者'));
  assert.match(level.facts.space.join(''), /河流|红砖/u);
});

test('折叠正文包含技术组件时，只移除最内层说明，不删除整个正文', () => {
  const lore = extractLoreSource('<div id="page-content"><div style="display:none"><h1>真正的描述</h1><div style="display:none">使用 CSS 进行自定义 [[include]]<p>组件参数。</p></div><p>城市中的红色建筑是离开这里的标志物。</p></div></div>');
  assert.match(JSON.stringify(lore.entries), /红色建筑/u);
  assert.doesNotMatch(JSON.stringify(lore.entries), /组件参数/u);
});

test('禁止条款的列表不能被提取成允许做的动作；否定证据不可清洗成肯定', () => {
  const lore = extractLoreSource('<div id="page-content"><h1>规则</h1><blockquote><p>请勿做出以下行为：</p><ul><li>破坏设备</li><li>擅自闯入</li></ul></blockquote></div>');
  assert.match(lore.entries.at(-1).text, /请勿.*擅自闯入/u);
  assert.match(sanitizeRuntimeFact('虽然有人如此猜测，但这一点尚未得到证实。', { kind: 'narrative' }), /尚未得到证实/u);
});

test('区域标题和区域别称不同时仍隔离远处房间', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><h2>前厅</h2><p>前厅为入口处的门厅区域。</p><h2>安保处</h2><p>安保室是一间房间，内设多台显示器。</p></div>');
  const selection = selectLoreForTurn({ loreSource });
  assert.equal(selection.active, '前厅');
  assert.doesNotMatch(JSON.stringify(selection.entries), /显示器/u);
});

test('嵌套清单保留父项条件，子条目不重复', () => {
  const lore = extractLoreSource('<div id="page-content"><h2>规则</h2><ul><li>只有灯亮时才允许：<ul><li>打开白门。</li><li>进入走廊。</li></ul></li></ul><blockquote>值班留言：<p>不要关灯。</p></blockquote></div>');
  assert.deepEqual(lore.entries.map(({ text }) => text), ['只有灯亮时才允许：', '只有灯亮时才允许：打开白门。', '只有灯亮时才允许：进入走廊。', '值班留言：', '不要关灯。']);
});

test('资料归档保留第十段之后的规则与章节，嵌套引用不重复占预算', () => {
  const html = `<div id="page-content"><h1>描述</h1><blockquote><p>入口有一座石台。</p></blockquote>${Array.from({ length: 20 }, (_, i) => `<p>第${i}项说明包含完整的场景关系。</p>`).join('')}<h2>规则</h2><p>商品虽然免费，离开前仍必须结算。</p><div class="licensebox"><p>许可证噪声。</p></div></div>`;
  const archive = extractLoreSource(html);
  assert.equal(archive.entries.filter((entry) => entry.text.includes('石台')).length, 1);
  assert.match(archive.entries.at(-1).text, /免费.*必须结算/u);
  assert.deepEqual(archive.entries.at(-1).section, ['描述', '规则']);
  assert.equal(archive.truncated, false);
  assert.doesNotMatch(JSON.stringify(archive.entries), /许可证噪声/u);
  assert.match(archive.license, /许可证噪声/u);
});

test('完整来源按当前区域取材，不把其他房间搬过来，也不由观察指令瞬移', () => {
  const loreSource = extractLoreSource('<div id="page-content"><h1>描述</h1><p>这里的货物免费，但所有物品均须结算。</p><h3>前厅</h3><p>前厅位于入口处，门厅内放着扫描器。</p><h3>机房</h3><p>机房由多个房间组成，地面覆盖金属板。</p></div>');
  const level = { slug: 'level-fixture', summary: ['大型商店的入口有一扇门。'], blocks: [], loreSource };
  const selection = selectLoreForTurn(level, '观察机房');
  assert.equal(selection.active, '前厅');
  assert.doesNotMatch(selection.entries.map((entry) => entry.text).join(''), /金属板/u);
  const card = buildSceneCardFromContext({ level, actionText: '观察扫描器', context: {}, turnContract: {} });
  assert.match(card.levelFacts.allowedFacts.join(''), /免费.*结算/u);
  assert.doesNotMatch(card.levelFacts.allowedFacts.join(''), /覆盖金属板/u);
  assert.ok(card.levelFacts.selectionAudit.chars <= 1000);
});
