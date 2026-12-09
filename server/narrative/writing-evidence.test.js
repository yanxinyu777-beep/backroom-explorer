import test from 'node:test';
import assert from 'node:assert/strict';
import { selectWritingEvidence, formatWritingEvidence } from './writing-evidence.js';
import { buildNarrativePrompt } from '../domain/scene-card.js';
import { findNarrativeActionViolations } from './action-authority.js';

test('旧案例不可拆掉归因，把此后的结果误判成当前可见事实', () => {
  const report = '部分流浪者称自己把小物件摆在眼前。此后他们取到了放大后的物品，质量并未改变。';
  const selected = selectWritingEvidence([report]);
  assert.deepEqual(selected.facts, [report]);
  assert.match(formatWritingEvidence({ levelFacts: { allowedFacts: selected.facts } }), /间接材料/);
});

test('一般层级的日夜景物不能同时灌入当前观察，档案原文不变', () => {
  const facts = ['窗外是一片平坦的云海。', '白天木头温热，夜间变得冰凉。', '夜间木头散出暗淡蓝光。', '夜间不得离开照明区域，否则会迷失。', '资源：0/5'];
  const before = JSON.stringify(facts);
  const card = { previousContext: '切入刚刚结束', levelFacts: { allowedFacts: facts } };
  assert.deepEqual(selectWritingEvidence(facts, card).facts, [facts[0], facts[3]]);
  assert.equal(JSON.stringify(facts), before);
  assert.ok(formatWritingEvidence(card).includes('夜间不得离开照明区域'));
  const night = selectWritingEvidence(facts, { ...card, previousContext: '当前是夜间。' });
  assert.ok(night.facts.includes(facts[2]));
  assert.ok(!night.facts.includes(facts[1]));
});

test('非移动回合不把进入另一位置后才能接触的资料写成当前事件', () => {
  const facts = ['墙上有一个金属环。', '若是沿小路前行即可进入棚屋，屋内有三把椅子。棚屋后窗能看见水塔。'];
  const card = { levelFacts: { allowedFacts: facts }, action: '观察金属环', narrativeActionAuthority: { canRelocate: false, activeItems: [], actionKind: 'observe' } };
  const prompt = buildNarrativePrompt(card, card.levelFacts);
  assert.ok(prompt.includes('金属环'));
  assert.ok(!prompt.includes('屋内有三把椅子'));
  assert.ok(!prompt.includes('棚屋后窗能看见水塔'));
  assert.ok(!prompt.includes('身体描写只保留'));
  assert.ok(prompt.length < 1700);
});

test('同一事实只输入一次，不再作为材料和新事实重复喂给模型', () => {
  const fact = '木柱上各钉有一个灰色铁环，松弛的绳子从环中穿过。';
  const card = { action: '观察木柱', newFact: fact, levelFacts: { allowedFacts: [fact] } };
  const prompt = buildNarrativePrompt(card, card.levelFacts);
  assert.equal(prompt.split(fact).length - 1, 1);
});

test('真实错稿的约三十步不能绕过原地观察的移动边界', () => {
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [] };
  assert.ok(findNarrativeActionViolations('我沿栈桥走了约三十步。', authority).some((issue) => issue.code === 'unauthorized_relocation'));
  assert.deepEqual(findNarrativeActionViolations('视线沿栈桥走了约三十步。', authority), []);
  assert.deepEqual(findNarrativeActionViolations('云絮被风推了一下，又退回去。', authority), []);
  assert.ok(findNarrativeActionViolations('云絮飘过来，我退回去。', authority).length > 0);
  assert.ok(findNarrativeActionViolations('抬步走向那道连接的水道。', authority).length > 0);
  assert.ok(findNarrativeActionViolations('我顺着木板往后退。', authority).some((issue) => issue.code === 'unauthorized_relocation'));
  assert.ok(findNarrativeActionViolations('我退开半步，只看铁环。', authority).some((issue) => issue.code === 'unauthorized_relocation'));
});

test('来源长段拆成原子事实，给段落规划不同内容而不是一段资料反复改写', () => {
  const source = '木柱上钉着铁环。绳子从环中穿过。栈桥由宽木板拼接。';
  assert.deepEqual(selectWritingEvidence([source]).facts, [
    '木柱上钉着铁环。', '绳子从环中穿过。', '栈桥由宽木板拼接。',
  ]);
});

test('心里记下事实不是拿纸笔做标记', () => {
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [] };
  assert.deepEqual(findNarrativeActionViolations('我把它记下：门仍关着。', authority), []);
  assert.ok(findNarrativeActionViolations('我在纸上写下门仍关着。', authority).some((issue) => issue.code === 'unchosen_tool_action'));
});

test('资料里的天色昏下去之后也是条件，不是本轮时间流逝', () => {
  const fact = '天色昏下去之后，木板传来震动，只有脚底贴着它才能感受到。';
  assert.deepEqual(selectWritingEvidence([fact]).facts, []);
  assert.deepEqual(selectWritingEvidence([fact], { previousContext: '当前是夜间。' }).facts, [fact]);
});

test('没有被本轮触发的假设入口不作为当前经历，安全规则仍保留', () => {
  const entry = '若流浪者从高处落入云朵，则会来到木码头。落下时能看到云海。';
  const safety = '若警报响起则必须离开桥面，否则会受伤。';
  assert.deepEqual(selectWritingEvidence([entry, safety]).facts, [safety]);
});

test('恒定黎明不是未到达时段，但黎明时才触发的变化仍不投放', () => {
  const invariant = '尽管没有统一的外观，场景总处于黎明时分，并且不会随时间推移改变，光照昏暗。';
  const conditional = '黎明时分，水池会突然变红。';
  assert.deepEqual(selectWritingEvidence([invariant, conditional]).facts, [invariant]);
});

test('无论何时的独立恒常前件不丢失，高湿后件和开关操作仍须条件', () => {
  const invariant = '无论何时，瓷砖上都覆满一层稀薄的水雾';
  const condition = '倘若房间的湿度过大，雾汽则以小水珠的形式凝结。';
  const original = `${invariant}，${condition}`;
  const action = '无论何时按下开关，灯光都会变成橘黄色。';
  const selected = selectWritingEvidence([original, action]);
  assert.deepEqual(selected.facts, [invariant]);
  assert.deepEqual(selected.withheld, [condition, action]);
  assert.equal(original, `${invariant}，${condition}`);
});

test('首次进入已满足落入条件，只隐藏路线句而保留到达后的现场', () => {
  const entry = '若流浪者从高处落入云朵，则会来到木码头。落入后能看到白色云海和木桩。光从云后渗进来，微风带着湿意。';
  const selected = selectWritingEvidence([entry], { isFirstEntry: true }).facts;
  assert.ok(!selected.some((item) => item.startsWith('若流浪者')));
  assert.ok(selected.some((item) => item.includes('白色云海')));
  assert.ok(selected.some((item) => item.includes('微风')));
});

test('触发条件没有发生时，不把风大时的变化写成当前正在发生', () => {
  const fact = '屋檐压得很低。风大的时候，草叶会竖起来。屋檐还挂着云絮。';
  const selected = selectWritingEvidence([fact]).facts;
  assert.ok(selected.includes('屋檐压得很低。'));
  assert.ok(!selected.some((item) => item.includes('草叶会竖起来')));
  assert.ok(selected.includes('屋檐还挂着云絮。'));
});

test('第一次入场不会满足警报、任选移动和不确定触发，只保留完整安全规则', () => {
  const optional = '若警报响起，可以来到地下室。地下室里摆着三把椅子。';
  const uncertain = '如果风变大，草叶可能竖起来。屋顶会升高。';
  const safety = '如果风变大，必须离开屋檐，否则会受伤。';
  const card = { isFirstEntry: true, action: '观察周围环境' };
  const selected = selectWritingEvidence([optional, uncertain, safety], card);
  assert.deepEqual(selected.facts, [safety]);
  assert.ok(selected.withheld.some((fact) => /三把椅子/u.test(fact)));
  assert.ok(selected.withheld.some((fact) => /可能竖起来/u.test(fact)));
});

test('额外条件词管住整个段落，不能在限定首句后留下无条件变化', () => {
  const facts = ['仅当警报响起，门会自行打开。房间中央会出现水池。',
    '除非水位降低，可以进入走廊。走廊里堆着碎石。',
    '若干房间与走廊相连。墙面覆盖白色瓷砖。'];
  assert.deepEqual(selectWritingEvidence(facts).facts, ['若干房间与走廊相连。', '墙面覆盖白色瓷砖。']);
});

test('尾部口述条件保留到写作证据，前部家具不可独立变成直接环境', () => {
  const source = '公共望楼建在六层建筑之上，顶楼内嵌圆形铜板。楼檐挂着铜锣。公共望楼平常不允许普通流浪者登上，仅能通过居民口述得知陈设。';
  assert.deepEqual(selectWritingEvidence([source]).facts, [source]);
  const rendered = formatWritingEvidence({ levelFacts: { allowedFacts: [source] } });
  assert.match(rendered, /间接材料/u);
  assert.doesNotMatch(rendered, /环境材料/u);
});

test('普遍可能的幻觉例子保持父限制，但不作为本回合已发生事实', () => {
  const source = '人员可能产生幻觉，通常包括以下几种：荧光灯噪音逐渐增大，随后突然归于寂静。';
  const result = selectWritingEvidence([source, '荧光灯发出恒定嗡鸣。'], { isFirstEntry: true });
  assert.deepEqual(result.facts, ['荧光灯发出恒定嗡鸣。']);
  assert.deepEqual(result.withheld, [source]);
});

test('未执行潜水仍保留完整溺死/迷失条件知识，不把风险移除或演成已发生', () => {
  const risk = '倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。';
  const current = '水面荡漾着轻微涟漪。';
  const selected = selectWritingEvidence([risk, current], { isFirstEntry: true, action: '观察水面' });
  assert.deepEqual(selected.facts, [risk, current]);
  assert.deepEqual(selected.withheld, []);
  assert.match(formatWritingEvidence({ levelFacts: { allowedFacts: [risk] } }), /条件资料/u);
  assert.match(formatWritingEvidence({ levelFacts: { allowedFacts: [risk] } }), /倘若未佩戴相应装备/u);
});

test('寻找食物不触发注水和洗浴，来源中的连带变化不成为本轮景物', () => {
  const facts = ['室内温度保持十七摄氏度。',
    '在浴缸注水期间，灯光会变成橘黄色。白雾从地面缝隙涌出。',
    '在清洗中，轻音乐在墙面回响。此时水面出现小黄鸭。',
    '在沐浴前，流浪者可以打开洗手台下的柜子。里面有毛巾。'];
  const before = JSON.stringify(facts);
  const selected = selectWritingEvidence(facts, { action: '找食物', narrativeActionAuthority: { actionKind: 'search', canRelocate: true } });
  assert.deepEqual(selected.facts, [facts[0]]);
  assert.deepEqual(selected.withheld, facts.slice(1));
  assert.equal(JSON.stringify(facts), before);
});
