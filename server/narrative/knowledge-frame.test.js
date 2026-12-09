import test from 'node:test';

test('流浪者旧案例只属于间接记载，不成为当前环境事实', () => {
  const fact = '某流浪者将杏仁水悬挂后站在瓶底上，移开视线后坠落。';
  assert.deepEqual(buildKnowledgeFrame([fact]).reported, [fact]);
});
import assert from 'node:assert/strict';
import { buildKnowledgeFrame, formatKnowledgeFrame, partitionKnowledgeUnits, partitionKnowledgeSentences, hasLeadingKnowledgeCondition, isSourceBehaviorKnowledge } from './knowledge-frame.js';
import { buildNarrativePrompt } from '../domain/scene-card.js';
import { buildSceneIntention } from './scene-intention.js';
import { buildProtagonistVoice } from './protagonist-voice.js';

test('后半旧案例不吞掉前半环境，旧案例后件仍完整归于过去', () => {
  const environment = '水面荡着轻微涟漪。水波几乎没有声音。';
  const history = '许多流浪者报告称水声突然变大。此后他们停止行走。';
  assert.deepEqual(partitionKnowledgeUnits(environment + history), [environment, history]);
  assert.deepEqual(buildKnowledgeFrame(partitionKnowledgeUnits(environment + history)).environment, [environment]);
  assert.deepEqual(buildKnowledgeFrame(partitionKnowledgeUnits(environment + history)).reported, [history]);
  const conditional = '如果进入地下区域，照明会熄灭。某流浪者报告称他在那里失去方向。';
  assert.deepEqual(partitionKnowledgeUnits(conditional), [conditional]);
  assert.deepEqual(partitionKnowledgeUnits('某流浪者推开房门。此后房间布满积水。'), ['某流浪者推开房门。此后房间布满积水。']);
});

test('日期通信、具名旧探索者和据记录片段不能变成当前环境', () => {
  const environment = '街道两侧排列着白色石柱。';
  const report = '一名探索者称自己曾推开那扇房门。此后屋内传来了脚步声。';
  assert.deepEqual(partitionKnowledgeUnits(environment + report), [environment, report]);
  assert.deepEqual(buildKnowledgeFrame([report]).reported, [report]);
  const correspondence = '2012年5月19日，组织收到了一封关于商店的信件。六天后发现了店门。';
  assert.deepEqual(buildKnowledgeFrame([correspondence]).reported, [correspondence]);
  const conditional = '在某些区域，墙面会发光。一位流浪者报告称在那里找到了一盏灯。';
  assert.deepEqual(partitionKnowledgeUnits(conditional), [conditional]);
});

test('尾部准入/口述限定适用于前部陈设，不能拆出铜板作为现场', () => {
  const fact = '公共望楼建在六层建筑之上，顶楼内嵌圆形铜板。楼檐挂着铜锣。公共望楼平常不允许普通流浪者登上，仅能通过居民口述得知陈设。';
  assert.deepEqual(partitionKnowledgeUnits(fact), [fact]);
  assert.deepEqual(buildKnowledgeFrame([fact]).reported, [fact]);
});

test('首条件、后件与代词依赖保持关系，当前/当地不是当触发', () => {
  const dive = '若选择潜入洞中，不得携带呼吸装置。他们在水中能够睁眼。视野会恢复正常。';
  assert.deepEqual(partitionKnowledgeSentences(dive), [dive]);
  const descriptive = '殿宇坐落在沙洲。其四面环水。全长二十丈。街道旁有木屋。';
  assert.deepEqual(partitionKnowledgeSentences(descriptive), ['殿宇坐落在沙洲。其四面环水。全长二十丈。', '街道旁有木屋。']);
  assert.equal(hasLeadingKnowledgeCondition('当前资料仍不完整。'), false);
  assert.equal(hasLeadingKnowledgeCondition('当地气温保持恒定。'), false);
  assert.equal(hasLeadingKnowledgeCondition('“假如警报响起，水门会打开。”'), true);
});

test('尚未得到证实的能力不能升格为确定规则', () => {
  const fact = '有人猜测他能够帮助流浪者离开，但这一点尚未得到证实。';
  assert.deepEqual(buildKnowledgeFrame([fact]).uncertain, [fact]);
  assert.deepEqual(buildKnowledgeFrame([fact]).knownRules, []);
});

test('环境、确定规则、不确定消息分开；不删掉条件与否定', () => {
  const facts = ['入口有一台读取器。', '只有登记后才能离开；货物免费，但仍须结算。', '货物似乎会自行补满。'];
  const frame = buildKnowledgeFrame(facts);
  assert.deepEqual(frame.environment, [facts[0]]);
  assert.deepEqual(frame.knownRules, [facts[1]]);
  assert.deepEqual(frame.uncertain, [facts[2]]);
  for (const fact of facts) assert.ok(formatKnowledgeFrame(facts).includes(fact));
});

test('完整提示不再混淆已知规则和实际操作，也不预写隐藏代价', () => {
  const card = { action: '观察设备', levelFacts: { allowedFacts: ['收银区有机器。', '所有物品免费，但离开前必须结算。'] } };
  const prompt = buildNarrativePrompt(card, card.levelFacts);
  assert.match(prompt, /已知规则|规则知识/u);
  assert.match(prompt, /不等于已经亲手操作|条件未结算不发生/u);
  assert.doesNotMatch(buildSceneIntention(card).intention, /尚不明白的代价/u);
  const voice = buildProtagonistVoice({ level: { slug: 'any-shop', summary: ['商店'] }, action: '观察' });
  assert.equal(voice.memoryCue, '');
  assert.deepEqual(voice.personalMemories, []);
});

test('冒号之后的分布条件先分角色，动作触发仍管住整个后件', () => {
  const fact = '该几何结构难以发挥作用：在某些区域，会有柱子伸出水面；而在更开阔的区域，缺少驻足平台。墙壁覆盖白色瓷砖。';
  assert.deepEqual(partitionKnowledgeUnits(fact), ['该几何结构难以发挥作用：',
    '在某些区域，会有柱子伸出水面；而在更开阔的区域，缺少驻足平台。', '墙壁覆盖白色瓷砖。']);
  const phase = '该装置有一个作用：若按下按钮，房门会打开。红灯亮起。';
  assert.deepEqual(partitionKnowledgeUnits(phase), ['该装置有一个作用：', '若按下按钮，房门会打开。红灯亮起。']);
  assert.equal(hasLeadingKnowledgeCondition('在更宽阔的区域，缺少平台。'), true);
});

test('后半假说不吞掉前半确定物理属性，原文句子分别保持', () => {
  const fact = '水面一直有轻微涟漪。这些涟漪可能由潮汐力导致。墙壁贴白砖。';
  assert.deepEqual(partitionKnowledgeSentences(fact), ['水面一直有轻微涟漪。', '这些涟漪可能由潮汐力导致。', '墙壁贴白砖。']);
  assert.deepEqual(buildKnowledgeFrame(partitionKnowledgeSentences(fact)).uncertain, ['这些涟漪可能由潮汐力导致。']);
});

test('例示变化和频率行为不等于本轮发生，恒定属性和普通会字不误杀', () => {
  for (const fact of ['例如，环境噪音突然减小。', '灯光会突然熄灭。', '声音会受到严重的干扰。', '门偶尔自行打开。']) {
    assert.equal(isSourceBehaviorKnowledge(fact), true, fact);
    assert.deepEqual(buildKnowledgeFrame([fact]).conditional, [fact]);
  }
  for (const fact of ['窗户会映出光线。', '这里总处于黎明。', '场景不会随时间推移改变。', '水面一直有轻微涟漪。', '委员会的大门是白色的。']) {
    assert.equal(isSourceBehaviorKnowledge(fact), false, fact);
  }
  assert.equal(isSourceBehaviorKnowledge('温度会以一个周期进行有规律的变化。'), true);
});

test('操作期间的资料仍是条件知识，后续雾气与口述不拆成当前环境', () => {
  const condition = '在浴缸注水期间，灯光会从白色过渡成橘黄色，大量白雾从缝隙涌出。以上现象在既定水位后停止。';
  assert.equal(hasLeadingKnowledgeCondition(condition), true);
  assert.deepEqual(partitionKnowledgeSentences(condition), [condition]);
  assert.deepEqual(buildKnowledgeFrame([condition]).conditional, [condition]);
  assert.deepEqual(partitionKnowledgeUnits(`灯具一直发出白光。${condition}`), ['灯具一直发出白光。', condition]);
  for (const fact of ['在清洗中，轻音乐会响起。', '在通电之后，按钮才会发光。', '在按下按钮之前，门不会打开。']) {
    assert.equal(hasLeadingKnowledgeCondition(fact), true, fact);
    assert.deepEqual(buildKnowledgeFrame([fact]).conditional, [fact]);
  }
  assert.equal(hasLeadingKnowledgeCondition('万事俱备，洗浴开始。'), true);
  for (const fact of ['在房间中，灯光是白色的。', '在走廊里，墙面贴着瓷砖。']) {
    assert.equal(hasLeadingKnowledgeCondition(fact), false, fact);
    assert.deepEqual(buildKnowledgeFrame([fact]).environment, [fact]);
  }
});
