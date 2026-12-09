import test from 'node:test';
import assert from 'node:assert/strict';
import { atomizeDevelopmentFacts, buildDevelopmentPlan, selectDevelopmentFacts, consolidateWritingFacts, writingFactSignature, selectRepresentativeWritingFacts } from './development-plan.js';
import { narrativeFailureRecord } from './failure-record.js';
import { findNarrativeActionViolations } from './action-authority.js';

test('有编号层级的非强制离开建议不被当作未来已做动作，资源原因照原文保留', () => {
  for (const label of ['Level C-770', 'Level C-123', 'Level 7', 'Level -1', 'Level 1.5']) {
    const raw = `因其食物资源匮乏，我们建议切入${label}的流浪者在沐浴后离开此地，不要做长久的逗留。`;
    const result = selectDevelopmentFacts([raw], '观察周围', 8);
    assert.ok(result.some(fact => fact.includes('食物资源匮乏')), label);
    assert.ok(!result.some(fact => /沐浴后|离开此地/u.test(fact)), `${label}:${result.join('；')}`);
  }
});

test('有编号的危险、条件、传闻和未知建议不能被静默删成资源前提', () => {
  for (const raw of ['因其食物资源匮乏，我们建议必须在沐浴后离开Level C-123，否则会死亡。',
    '如果灯熄灭，因其食物资源匮乏，我们建议切入Level 7的流浪者尽快离开此地。',
    '据报告，因其食物资源匮乏，我们建议切入Level 7的流浪者离开此地。',
    '因其食物资源匮乏，我们建议切入Level 7的流浪者先向守卫报到。']) {
    const atoms = atomizeDevelopmentFacts([raw]);
    assert.ok(!atoms.some(({ text }) => text === '食物资源匮乏。'), raw);
  }
});

test('最终写作包同一水面运动只占一个槽，独特温度/恒定/来历和声音完整保留', () => {
  const facts = [
    '各处的水不冷不热，表面有轻微起伏。',
    '水面一直荡着来历不明的轻微涟漪。',
    '水面涟漪几乎无声。',
    '远处柱子从水下伸出。',
    '各处的水不冷不热，表面有轻微起伏。',
    '墙壁覆盖白色瓷砖。',
  ];
  const before = JSON.stringify(facts);
  const result = consolidateWritingFacts(facts, { limit: 4 });
  assert.equal(result.length, 4);
  assert.equal(result[0], facts[0] + facts[1]);
  assert.ok(result.includes(facts[2]));
  assert.ok(result.includes(facts[5]));
  assert.equal(JSON.stringify(facts), before);
  assert.deepEqual(writingFactSignature(facts[2]).dimensions, ['water:sound']);
});

test('最终事实族去重不跨时段区域、确定性和安全规则，也不删除数量/否定', () => {
  const facts = ['夜间水面荡漾着涟漪。', '白天水面荡漾着涟漪。',
    '在某些区域，水面荡漾着涟漪。', '水面没有涟漪。', '水面或许荡漾着涟漪。',
    '水面每分钟出现三次涟漪。', '水面一直有涟漪。', '若水面有涟漪，必须立即离开。'];
  const result = consolidateWritingFacts(facts, { limit: 12 });
  assert.ok(result.includes(facts[0]));
  assert.ok(result.includes(facts[1]));
  assert.ok(result.includes(facts[2]));
  assert.ok(result.includes(facts[4]));
  assert.ok(result.includes(facts[7]));
  for (const fact of facts) assert.ok(result.join('').includes(fact), fact);
});

test('最终素材先聚合再限槽，新主体和约束保持完整，不硬截断为短句', () => {
  const facts = ['墙壁铺白色瓷砖。', '墙面铺白瓷砖，地面覆盖黑色金属。',
    '水面荡漾着轻微涟漪。', '水面一直有来历不明的涟漪。', '门只有登记后才能打开。'];
  const result = consolidateWritingFacts(facts, { limit: 4 });
  assert.equal(result.length, 4);
  assert.ok(result.includes(facts[1]));
  assert.ok(result.includes(facts[4]));
  assert.ok(result.some((fact) => fact.includes(facts[2]) && fact.includes(facts[3])));
  assert.deepEqual(consolidateWritingFacts(['墙壁铺白色瓷砖，只有登记后才能打开房门。'], { maxChars: 10 }), []);
});

test('来源推广开场/结束和编号身份不占文学素材槽，真实景物和禁令不丢失', () => {
  const atoms = atomizeDevelopmentFacts(['在此，小编为广大流浪者推荐温泉湾。',
    '好了，以上就是今天的景点介绍，感兴趣的朋友可以自行游玩。',
    '这里是C层群的第1712层。', '湾内水温高达45摄氏度。',
    '在此，我们提醒您离开之前必须扫码结算。']).map(({ text }) => text);
  assert.deepEqual(atoms, ['湾内水温高达45摄氏度。', '在此，我们提醒您离开之前必须扫码结算。']);
});

test('文章自述、无断言感受图注和对读者的结束语不充当环境，物理引语仍保留', () => {
  const archive = ['受层级异常性质影响，本文档内容被无法擦除的水雾吸附。',
    '永远期待阁下的光临。', '我们在此恭候多时。',
    '和水接触的感觉真好，不是吗？', '然后重新开始你的后室之旅吧！', '——你的小黄鸭们',
    '墙上写着“欢迎阁下光临”。', '墙面均铺上光滑、洁白的瓷砖，无法打破。',
    '离开之前必须扫描所有物品。'];
  const before = JSON.stringify(archive);
  const atoms = atomizeDevelopmentFacts(archive).map(({ text }) => text);
  assert.deepEqual(atoms, archive.slice(6));
  assert.equal(JSON.stringify(archive), before);
});

test('同一房间白光分布与恒常照明合并写作槽，不丢电力、限定或物理事实', () => {
  const first = '温和的白光从灯中发散，将房间每一个角落充塞其间，依托源源不断的电力供应。';
  const second = '这里永远灿若白昼。';
  const third = '卫生间的墙面均铺上光滑、洁白的瓷砖，无法打破。';
  const packet = consolidateWritingFacts([first, second, third], { limit: 2 });
  assert.deepEqual(packet, [first + second, third]);
  const conjunction = first.replace(/。$/u, '，') + second;
  assert.deepEqual(consolidateWritingFacts([first, second, conjunction, third], { limit: 2 }), [conjunction, third]);
  assert.deepEqual(consolidateWritingFacts([conjunction, first, second, third], { limit: 2 }), [conjunction, third]);
  assert.deepEqual(consolidateWritingFacts(['夜间，房间的灯光呈蓝色。', '白天，房间的灯光呈红色。']),
    ['夜间，房间的灯光呈蓝色。', '白天，房间的灯光呈红色。']);
});

test('写作挑完整原句代表同运动，混合温度和不同条件/安全/数量/不确定仍保留', () => {
  const facts = ['水面荡漾着轻微涟漪。', '水面一直荡着来历不明的轻微涟漪。', '水面有轻微涟漪。',
    '各处的水不冷不热，表面有轻微起伏。', '夜间水面荡漾着轻微涟漪。', '白天水面荡漾着轻微涟漪。',
    '水面每分钟出现三次涟漪。', '水面没有涟漪。', '水面或许荡漾着涟漪。', '若水面有涟漪，必须立即离开。'];
  const before = JSON.stringify(facts);
  const result = selectRepresentativeWritingFacts(facts);
  assert.ok(!result.includes(facts[0]));
  assert.ok(!result.includes(facts[2]));
  assert.ok(result.includes(facts[1]));
  for (const fact of facts.slice(3)) assert.ok(result.includes(fact), fact);
  assert.ok(result.every((text) => facts.includes(text))); // No merged/synthesized sentence.
  assert.equal(JSON.stringify(facts), before);
});

test('写作代表保不同材料/颜色/运动强度，不用长句覆盖真实差异', () => {
  const facts = ['墙壁铺白色瓷砖。', '墙壁铺蓝色瓷砖。', '墙壁铺白色木板。',
    '水面荡着剧烈涟漪。', '水面荡着轻微涟漪。'];
  assert.deepEqual(selectRepresentativeWritingFacts(facts), facts);
});

test('派生短句保留外部来源角色，同对象不同phase/条件知识不可被环境代表覆盖', () => {
  const facts = ['水面荡漾着轻微涟漪。', '水面一直荡着来历不明的轻微涟漪。'];
  const roles = new Map([[facts[0], ['phase-knowledge']], [facts[1], ['observation']]]);
  assert.deepEqual(selectRepresentativeWritingFacts(facts, { sourceRoleForFact: (text) => roles.get(text) }), facts);
});

test('幻觉父项不能在冒号/逗号原子化后捐赠独立昆虫或门事实', () => {
  const source = '在这里中，人员普遍会产生幻觉，通常包括以下几种：在视线运动时用余光发现类似昆虫的物体在墙纸下爬行，一旦直接观察墙壁就会消失。';
  assert.deepEqual(atomizeDevelopmentFacts([source]), []);
});

test('素材已提供只减权不删除，默认行为不变，行动相关性仍可优先', () => {
  const facts = ['绳子另一头垂向码头。', '房间的墙面铺满白色瓷砖。', '离开之前必须扫码结算。'];
  const baseline = selectDevelopmentFacts(facts, '观察周围环境', 3);
  assert.deepEqual(selectDevelopmentFacts(facts, '观察周围环境', 3, { isPreviouslyProvided: null }), baseline);
  const reordered = selectDevelopmentFacts(facts, '观察周围环境', 3, { isPreviouslyProvided: (text) => text === facts[0] });
  assert.ok(reordered.indexOf(facts[1]) < reordered.indexOf(facts[0]));
  assert.ok(reordered.includes(facts[2]));
  const focused = selectDevelopmentFacts(facts.slice(0, 2), '仔细观察绳子另一头与码头的连接', 1, { isPreviouslyProvided: (text) => text === facts[0] });
  assert.deepEqual(focused, [facts[0]]);
});

test('材料来源回调精确区分时段和区域，不因同一对象就把新条件全部扣权', () => {
  const facts = ['夜间水面会发出蓝色光线。', '白天水面会发出红色光线。',
    '在北部区域，墙面覆盖白色瓷砖。', '在南部区域，墙面覆盖白色瓷砖。'];
  const previouslyProvided = new Set([facts[0], facts[2]]);
  const selected = selectDevelopmentFacts(facts, '观察周围环境', 2, { isPreviouslyProvided: (text) => previouslyProvided.has(text) });
  assert.ok(selected.includes(facts[1]));
  assert.ok(selected.includes(facts[3]));
});

test('图注不生成现场物品，完整让步句不拆成残句', () => {
  const source = '尽管在视觉上不透明，该层级中的物体似乎有着诡异的透光性，使得层级内无明显的阴影。';
  const atoms = atomizeDevelopmentFacts([source, '该特性下的一本书。']).map(({ text }) => text);
  assert.equal(atoms.length, 1);
  assert.match(atoms[0], /^尽管在视觉上不透明，.+无明显的阴影/u);
  assert.doesNotMatch(atoms.join(''), /一本书/u);
});

test('深度分类留在档案，不作为眼前海面三个横向场景来展开', () => {
  const facts = ['目前可将海洋根据其深度划分为三个区域。', '表层区阳光充足，能见度高。'];
  const selected = selectDevelopmentFacts(facts, '观察海面');
  assert.ok(!selected.some((fact) => /划分/u.test(fact)));
  assert.ok(selected.some((fact) => /阳光/u.test(fact)));
});

test('分段素材编译保留完整案例归因，不能把后续效果拆成直接场景事实', () => {
  const source = '许多流浪者报告称，两张桌子的上表面从某角度看相连。此后他们闭眼跨过了桌子间的空隙。';
  assert.deepEqual(atomizeDevelopmentFacts([source]).map(({ text }) => text), [source]);
});

test('分段编排只引用已有材料、优先当前对象，控制篇幅并保留时空条件', () => {
  const facts = ['资源：0/5', '大厅由白色瓷砖覆盖，窗外是看不见底的大片云层。', '步道旁木柱上各钉有一枚铁环，绳子从环中穿过，另一头连接码头。', '夜间木柱释放白天吸收的光，必须适应暗处后才能察觉。'];
  const result = buildDevelopmentPlan(facts, '观察木柱');
  assert.doesNotMatch(result, /资源：/);
  assert.doesNotMatch(result, /步道旁木柱|大厅由白色瓷砖/u);
  assert.match(result, /条件与区域照原文/);
  assert.ok(result.length < 400);
  assert.match(buildDevelopmentPlan([], ''), /同一场面/);
  assert.match(result, /可影响判断/u);
  assert.match(result, /可留下具体余波/u);
  assert.match(result, /每项素材只用一次/u);
  assert.match(buildDevelopmentPlan(facts, '观察木柱', { hasMemory: true }), /现实记忆.+可选对照，不必回忆/u);
  assert.doesNotMatch(result, /六段|第[1-9一二三四五六]段|[1-9]写/u);
});

test('正文选材跨路线、物件、表面与感官取材，不把四段都分给绳索连接', () => {
  const facts = [
    '步道旁木柱上各钉有一枚铁环，里面穿有绳子。',
    '绳子的另一头垂向码头方向系在木桩上。',
    '绳子松松垂着，最低处离桥面一掌高。',
    '栈桥从亭子往回走，长度约三十步。',
    '桥面由宽木板纵向拼接，缝隙下面是淡云。',
    '光从未知方向渗进来，微风带着湿意。',
  ];
  const selected = selectDevelopmentFacts(facts, '搜索栈桥周边路线与物件', 4);
  assert.equal(selected.length, 4);
  assert.ok(selected.some((fact) => /长度|三十步/u.test(fact)));
  assert.ok(selected.some((fact) => /铁环/u.test(fact)));
  assert.ok(selected.some((fact) => /桥面|木板|缝隙/u.test(fact)));
  assert.ok(selected.some((fact) => /光|微风|湿意/u.test(fact)));
});

test('已选材料按稳定编号分配到六段，避免模型逐段重述同一事实', () => {
  const facts = [
    '水温保持温和。',
    '房间与走廊彼此相连。',
    '墙面覆盖白色瓷砖。',
    '远处偶尔传来水滴声。',
    '一根柱子从水下伸出。',
  ];
  const result = buildDevelopmentPlan(facts, '观察水池', { preselected: true });
  assert.match(result, /素材1/u);
  assert.match(result, /每项素材只用一次/u);
});

test('观察走道中的走是名词的一部分，不能把观察误判成位移', () => {
  const result = buildDevelopmentPlan(['房间与走道相连。', '水面有轻微波纹。'], '观察白色水池与相连走道', { preselected: true });
  assert.match(result, /兑现已选行动/u);
  assert.doesNotMatch(result, /人物位置不变/u);
  assert.doesNotMatch(result, /行动进入具体空间/u);
});

test('瓷砖的光洁不抢占光线槽，深水风险进入转折段', () => {
  const facts = [
    '房间与走廊彼此相连。',
    '墙壁、天花板与地面铺满白色瓷砖。',
    '水温恒定。',
    '瓷砖光洁如新，没有裂纹。',
    '不建议探索深水，微弱照明会带来迷失与溺死风险。',
    '环境噪音突然减小。',
  ];
  const result = buildDevelopmentPlan(facts, '观察水池', { preselected: true });
  assert.match(result, /可影响判断/u);
  assert.match(result, /每项素材只用一次/u);
});

test('百科长段先拆成原子事实，研究档案口吻不进入小说材料', () => {
  const facts = [
    '房间与走廊彼此相连。墙、顶、地都铺着白色瓷砖。所有破坏瓷砖的尝试最终都证明它们坚不可摧。建筑结构自有章法，呈现某种秩序。',
    '研究表明水里存在某种化合物。本档案现将日记逐字转录。',
    '水波在走廊中荡漾。',
  ];
  const atoms = atomizeDevelopmentFacts(facts).map(({ text }) => text);
  assert.deepEqual(atoms, ['房间与走廊彼此相连。', '墙、顶、地都铺着白色瓷砖。', '水波在走廊中荡漾。']);
  const selected = selectDevelopmentFacts(facts, '观察走廊与水面', 4);
  assert.ok(selected.every((fact) => !/研究|档案|所有破坏/u.test(fact)));
  assert.ok(selected.every((fact) => fact.length < 60));
});

test('长句里的水体、房间和柱子拆开供不同段落取用', () => {
  const atoms = atomizeDevelopmentFacts([
    '这里由无数房间与走廊相连而成，整个层级中均流淌着微波起伏的温水。',
    '每个区域尺寸不同：一些较小的房间构造简单；其他房间宽阔无比。',
    '某些区域有柱子从水下伸出，其数量之多难以统计。',
  ]).map(({ text }) => text);
  assert.ok(atoms.some((fact) => /房间与走廊相连/u.test(fact)));
  assert.ok(atoms.some((fact) => /不冷不热|水/u.test(fact)));
  assert.ok(atoms.some((fact) => /较小的房间/u.test(fact)));
  assert.ok(atoms.some((fact) => /其他房间宽阔/u.test(fact)));
  assert.ok(atoms.some((fact) => /柱子从水下伸出/u.test(fact)));
});

test('风险告诫的禁止强度、条件与后果原样交给写作者，不替模型改弱', () => {
  const sources = ['强烈不建议任何流浪者尝试探索深水，微弱的照明条件与尚不清晰的环境性质都将带来难以避免的风险。', '倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。'];
  const atoms = atomizeDevelopmentFacts(sources)
    .map(({ text }) => text);
  assert.deepEqual(atoms, sources);
});

test('报告口吻不能挤掉深水风险，迷路与溺亡按规则素材分配', () => {
  const facts = [
    '无数广阔房间与走廊彼此相连。',
    '各处温水都有轻微起伏。',
    '小房间构造简单，表面平滑整洁。',
    '墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。',
    '光线角度不一，部分区域完全黑暗。',
    '环境噪音会突然变小。',
    '在大部分探索中，流浪者都报告称这里的水波安静祥和，几乎能使人感到镇静。',
    '缺少装备进入深水，容易迷路或溺亡。',
  ];
  const selected = selectDevelopmentFacts(facts, '观察白色水池与相连走道', 7);
  assert.ok(selected.some((fact) => /迷路或溺亡/u.test(fact)));
  assert.ok(selected.every((fact) => !/报告称|流浪者/u.test(fact)));
  const plan = buildDevelopmentPlan(selected, '观察白色水池与相连走道', { preselected: true });
  assert.match(plan, /可影响判断/u);
});

test('水池场景保留蓝绿色与柱子，危险和光暗各有位置且不重复分配静音', () => {
  const selected = selectDevelopmentFacts([
    '无数广阔房间与走廊彼此相连。',
    '水面涟漪几乎无声。',
    '小房间构造简单，表面平滑整洁。',
    '墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。',
    '在某些区域，会有柱子从水下伸出。',
    '一些阶梯径直通向水底。',
    '光线角度不一，部分区域完全黑暗。',
    '缺少装备进入深水，容易迷路或溺亡。',
    '环境噪音会突然变小。',
  ], '观察白色水池与相连走道', 6);
  assert.equal(selected.length, 6);
  assert.ok(selected.some((fact) => /蓝绿色/u.test(fact)));
  assert.ok(selected.some((fact) => /柱子|阶梯/u.test(fact)));
  assert.ok(selected.some((fact) => /溺亡/u.test(fact)));
  assert.ok(selected.some((fact) => /黑暗/u.test(fact)));
  assert.ok(selected.filter((fact) => /无声|噪音/u.test(fact)).length <= 1);
});

test('颜色例外与主句保持同一事实，不能只把全白绝对句交给模型', () => {
  const atoms = atomizeDevelopmentFacts([
    '墙壁、天花板与地面皆铺有相同的白色瓷砖，除此之外再没有任何其他颜色；唯一的例外就是水体呈现出的蓝绿色调。',
  ]).map(({ text }) => text);
  assert.equal(atoms.length, 1);
  assert.equal(atoms[0], '墙壁、天花板与地面皆铺有相同的白色瓷砖，除此之外再没有任何其他颜色；唯一的例外就是水体呈现出的蓝绿色调。');
});

test('八条选材同时保留立柱与下水结构，每条编号都进入段落分配', () => {
  const facts = [
    '无数广阔房间与走廊彼此相连。',
    '小房间构造简单，表面平滑整洁。',
    '墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。',
    '在某些区域，会有柱子从水下伸出，其数量之多难以统计。',
    '通往水底深处的入口通常表现为螺旋阶梯、或是水下深井。',
    '光线角度不一，部分区域完全黑暗。',
    '缺少装备进入深水，容易迷路或溺亡。',
    '水面涟漪几乎无声。',
    '环境噪音会突然变小。',
  ];
  const selected = selectDevelopmentFacts(facts, '观察白色水池与相连走道');
  assert.equal(selected.length, 8);
  assert.ok(selected.includes(facts[3]));
  assert.ok(selected.includes(facts[4]));
  assert.equal(selected.filter((fact) => /无声|噪音/u.test(fact)).length, 1);
  const plan = buildDevelopmentPlan(selected, '', { preselected: true });
  const numbered = [...plan.matchAll(/素材([\d、]+)/gu)].flatMap((match) => match[1].split('、').map(Number));
  assert.deepEqual(numbered.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('原子事实不丢弃开头的触发条件和区域限制', () => {
  const atoms = atomizeDevelopmentFacts([
    '只有夜间，水面才会发出蓝光，墙面则会吸收光线变得完全黑暗。',
    '在某些区域，阶梯上覆盖着白色瓷砖，水面下的台阶会逐渐消失在黑暗中。',
  ]).map(({ text }) => text);
  assert.equal(atoms.length, 2);
  assert.match(atoms[0], /^只有夜间/u);
  assert.match(atoms[1], /^在某些区域/u);
});

test('档案导语不充当材料，冒号后的真实禁令仍保留', () => {
  const atoms = atomizeDevelopmentFacts([
    '显然，我们必须提醒你遵守规则，才能在此度过愉快的时光。违规毫无必要，在这里也绝不被容忍。请勿做出以下行为：不尊重其他顾客或职员',
    '请勿做出以下行为：破坏或损毁',
    '请勿做出以下行为：擅自闯入',
    '请勿做出以下行为：入店行窃或偷盗',
    '请勿做出以下行为：',
    '如前所述，我们这处场所确实有一些你应当了解的怪异特殊之处，因为我们并非只是你常见的购物场所。',
    '为弥补这一点，我们决定店内所有商品一律免费，离开之前，请务必把所有东西都结算完毕。',
  ]).map(({ text }) => text);
  assert.deepEqual(atoms, [
    '禁止不尊重其他顾客或职员。', '禁止破坏或损毁。', '禁止擅自闯入。', '禁止入店行窃或偷盗。',
    '店内所有商品一律免费，离开之前，请务必把所有东西都结算完毕。',
  ]);
});

test('有具体事实的档案导语只删导语，不丢弃现场与限制', () => {
  const atoms = atomizeDevelopmentFacts([
    '与它此前被确认的形式相似，这里中的所有房间都有泛黄的墙纸、潮湿的地毯和荧光灯具。',
    '出于某种原因，观察到部分区域的墙壁上有真菌滋生、电线蔓延，但遗憾的是，这些存在危险特征的区域不受我们管控。',
    '与它此前被确认的形式相似。',
    '据推测，主要死因可能包括：脱水，饥饿，感官剥夺和孤独造成的心理创伤。',
  ]).map(({ text }) => text);
  assert.equal(atoms.length, 2);
  assert.match(atoms[0], /泛黄的墙纸.*潮湿的地毯/u);
  assert.match(atoms[1], /^部分区域.*真菌.*电线.*不受我们管控/u);
  assert.doesNotMatch(atoms.join(''), /与它|此前|出于|脱水|饥饿/u);
});

test('悬空指代不进入材料，来源相邻的显式主体可为人称句补足主体', () => {
  const atoms = atomizeDevelopmentFacts([
    '这些区域数量并不多，请尽可能避开，因为它们会使您陷入麻烦。',
    '他是一个乐于助人的实体。',
    '收银员是一个人形实体，身着黑黄相间的服装。',
    '他会提醒流浪者哪些商品忘记扫码。',
  ]).map(({ text }) => text);
  assert.deepEqual(atoms, ['收银员是一个人形实体，身着黑黄相间的服装。', '收银员会提醒流浪者哪些商品忘记扫码。']);
});

test('图片署名URL与摄影图注在拆分前拒绝，实体的实际行为仍保留', () => {
  const atoms = atomizeDevelopmentFacts([
    '图片出处： https：//commons.wikimedia.org/wiki/File：Interior_of_recreation_hall.jpg。',
    '本照片由一名已注销账号的未知用户拍摄。',
    '作者： Hexick。译者：DigIntoGrave。',
    '图一：https：//pixabay.com/zh/users/stux-12364/。',
    '这里其中一间房间的照片。',
    '收银员是我们友善的家伙，会帮你结算商品，并欢迎你光临本店。',
    '请友善对待他，因为他努力而热情。',
    '请友善对待职员，否则会被禁止再次进入商店。',
  ]).map(({ text }) => text);
  assert.deepEqual(atoms, ['收银员会帮你结算商品。', '请友善对待职员，否则会被禁止再次进入商店。']);
});

test('科学与历史推测不进入当前现场，独立如今条款可以保留', () => {
  const atoms = atomizeDevelopmentFacts([
    '一枚徽章曾经降临并改变居民的信仰，根据目前的史料来看当年居民举行了仪式，如今道路的地面涂着金漆，两侧摆着供奉物品。',
    '这个建筑有明确的文字记录，目前学者们认为它象征某种信仰。',
    '该结构以自相似结构不断延伸，最粗壮的枝条延伸出一系列较细的枝条。',
  ]).map(({ text }) => text);
  assert.equal(atoms.length, 2);
  assert.match(atoms[0], /^如今道路的地面涂着金漆/u);
  assert.match(atoms[1], /^该结构以自相似/u);
});

test('宣传赞美和同义复述不给新素材槽，真实离开条件和结算优先', () => {
  const selected = selectDevelopmentFacts([
    '收银员是我们友善的家伙。', '请友善对待他，因为他努力而热情。',
    '房间的墙面铺满白色瓷砖。', '墙面铺满相同的白色瓷砖。',
    '禁止不尊重其他顾客或职员。',
    '店内所有商品一律免费，离开之前，请务必把所有东西都结算完毕。',
    '收银区内包含一台收银机和一台手持扫描器。',
  ], '观察货架与收银区', 4);
  assert.ok(selected.some((fact) => /免费.*离开之前.*结算完毕/u.test(fact)));
  assert.equal(selected.filter((fact) => /墙面.*瓷砖/u.test(fact)).length, 1);
  assert.ok(selected.every((fact) => !/友善的家伙|努力而热情/u.test(fact)));
});

test('转折与限制条件留在原事实中，不生成悬空的但/却子句', () => {
  const atoms = atomizeDevelopmentFacts([
    '走廊尽头能看见一扇门，但门只有在灯熄灭后才能打开。',
    '水面平静，而池底有一道持续移动的阴影。',
    '墙上留着出口标识，却没有指向出口的箭头。',
  ]).map(({ text }) => text);
  assert.equal(atoms.length, 3);
  assert.ok(atoms[0].includes('门只有在灯熄灭后才能打开'));
  assert.ok(atoms[1].includes('池底有一道持续移动的阴影'));
  assert.ok(atoms[2].includes('没有指向出口的箭头'));
  assert.ok(atoms.every((text) => !/^[但而却]/u.test(text)));
});

test('日记档案导语拆句后也不会混入场景素材', () => {
  const atoms = atomizeDevelopmentFacts([
    '据信，以下文本应为某个未知流浪者的日记，现已逐字转录。这段文本在流浪者之间广为流传，尤其是在那些以自由奔放著称的探索团体中：他们用这段文本抒发探索后室异常的欲望。因其知名度较高，现将之收录入档案中。',
    '水面一直有轻微涟漪。',
  ]).map(({ text }) => text);
  assert.deepEqual(atoms, ['水面一直有轻微涟漪。']);
});

test('无名图注和面向读者的结束指令不构成当前角色或取物依据', () => {
  const atoms = atomizeDevelopmentFacts(['这个可爱的小家伙会陪你共度一段清凉的时光。',
    '用毛巾好好擦干你的身子，还有，别忘记了柜子里的衣服哦！',
    '卫生间的墙面铺着白色瓷砖。', '这个小家伙名叫小黄鸭，通常浮在浴缸水面上。']).map(({ text }) => text);
  assert.ok(atoms.includes('卫生间的墙面铺着白色瓷砖。'));
  assert.ok(atoms.some((text) => text.includes('名叫小黄鸭')));
  assert.ok(atoms.every((text) => !/陪你共度|擦干你的身子/u.test(text)));
});

test('限定短语不能成为残句，内部地点也不能被替换成这里部', () => {
  const source = '除人员自行发出的声音外，这里并不存在任何可被人耳感知到的噪音。';
  assert.deepEqual(atomizeDevelopmentFacts([source]).map(({ text }) => text), [source]);
  const inside = atomizeDevelopmentFacts(['这里内部并无特定结构，据报告，这里的外观会因观察者而不同。']);
  assert.equal(inside.some(({ text }) => /这里部|据报告。/.test(text)), false);
  assert.ok(inside.some(({ text }) => text.includes('外观会因观察者而不同')));
});

test('研究日记和化学解释不入素材；物理句附带推测时不得删掉限定变成确定史实', () => {
  const atoms = atomizeDevelopmentFacts([
    '研究表明水体中存在泻盐。当人体长期暴露于这种化合物时，会感到自然的放松感。',
    '据推测，这一异常很可能是水声导致的。出现这一效应的原因目前仍在调查中。',
    '简而言之，这片景真正地折服了我。每个个体之间的差异，对我而言很迷人。',
    '一些阶梯径直通向水底，似乎暗示着这里曾一度未被淹没。',
  ]).map(({ text }) => text);
  assert.deepEqual(atoms, ['一些阶梯径直通向水底，似乎暗示着这里曾一度未被淹没。']);
});

test('纯视觉观察优先涟漪与走廊，明确观察水温时才投放温度', () => {
  const facts = [
    '无数房间与走廊彼此相连。',
    '水体的温度恒定在不冷不热的程度，即使在光线无法触及的黑暗角落也是如此。',
    '液体表面均荡漾着轻微而永不停歇的涟漪，但却无法找到它们出现的原因。',
    '远处放着一张长凳。',
  ];
  const selected = selectDevelopmentFacts(facts, '观察白色水池与相连走道', 3);
  assert.ok(selected.some((fact) => /走廊/u.test(fact)));
  assert.ok(selected.some((fact) => /涟漪/u.test(fact)));
  assert.ok(selected.every((fact) => !/水温|不冷不热/u.test(fact)));
  const temperature = selectDevelopmentFacts(facts, '观察水温', 3);
  assert.ok(temperature.includes(facts[1]));
});

test('本地失败记录只保存游戏正文与诊断字段，不保存模型选项或额外敏感字段', () => {
  const record = narrativeFailureRecord({ levelSlug: 'test', actionText: '观察', scene: { narrative: '失败稿' },
    drafts: Array.from({ length: 6 }, () => ({ paragraphs: ['段落'], situation: '摘要', password: 'not-to-store', headers: { Authorization: 'not-to-store' } })),
  });
  assert.equal(record.drafts.length, 4);
  assert.doesNotMatch(JSON.stringify(record), /not-to-store|Authorization|password/);
  assert.equal(record.rejectedNarrative, '失败稿');
});

test('真实错稿的一步步向前踏去不能绕过观察行动边界', () => {
  const authority = { canRelocate: false, capabilityIds: [], activeItems: [], actionKind: 'observe' };
  assert.ok(findNarrativeActionViolations('我一步步向前踏去。', authority).some((issue) => issue.code === 'unauthorized_relocation'));
  assert.deepEqual(findNarrativeActionViolations('我打算一步步向前踏去。', authority), []);
});
