import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAICliches,
  generateClicheReport,
  trackHighFrequencyPhrases,
  generateFrequencyReport,
  comprehensiveCheck,
  detectMechanicalIssues,
} from '../server/cliche-detector.js';

// ==================== AI套话检测测试 ====================

test('detectAICliches 检测系统语言', () => {
  const text = '你的理智值下降了10点，san值接近崩溃边缘。';
  const result = detectAICliches(text);

  assert.ok(result.count >= 2);
  assert.ok(result.found.some(f => f.category === 'systemLanguage'));
});

test('detectAICliches 检测模糊感受', () => {
  const text = '空气中弥漫着不祥的预感，仿佛有什么东西在黑暗中窥视。';
  const result = detectAICliches(text);

  assert.ok(result.count >= 2);
  assert.ok(result.found.some(f => f.category === 'vagueFeeling'));
});

test('detectAICliches 检测生理反应强加', () => {
  const text = '你的心跳加速，冷汗顺着背脊流下，呼吸变得急促。';
  const result = detectAICliches(text);

  assert.ok(result.count >= 2);
  assert.ok(result.found.some(f => f.category === 'forcedPhysiology'));
});

test('detectAICliches 检测意识强加', () => {
  const text = '你意识到情况不妙，你感觉到危险正在逼近。';
  const result = detectAICliches(text);

  assert.ok(result.count >= 2);
  assert.ok(result.found.some(f => f.category === 'forcedAwareness'));
});

test('detectAICliches 检测威胁空话', () => {
  const text = '危险正在迫近，时间不多了，形势十分危急。';
  const result = detectAICliches(text);

  assert.ok(result.count >= 2);
  assert.ok(result.found.some(f => f.category === 'emptyThreat'));
});

test('detectAICliches 情绪词密度作为编辑线索，事实敌意仍须由来源门判断', () => {
  const text = '枕头堡中危险重重，诡异的气氛笼罩，威胁无处不在，恐怖的实体潜伏。';
  const result = detectAICliches(text, 'level-828');

  assert.ok(result.count >= 1);
  assert.ok(result.editorialHints.some(hint => hint.kind === 'emotion-word-density'
    && hint.factualVerdict === false));
});

test('detectAICliches 对干净文本返回空', () => {
  const text = '你走到墙边，用手触摸混凝土表面。粗糙的触感告诉你这是标准的工业建筑材料。';
  const result = detectAICliches(text);

  assert.equal(result.count, 0);
  assert.equal(result.severity, 'none');
});

test('detectAICliches 严重程度分级', () => {
  const lowText = '你意识到需要离开。';
  const mediumText = '你意识到需要离开，心跳加速，时间不多了。';
  const highText = '理智值下降，san值崩溃，空气中弥漫着不祥，危险迫近，心跳加速。';

  const low = detectAICliches(lowText);
  const medium = detectAICliches(mediumText);
  const high = detectAICliches(highText);

  assert.equal(low.severity, 'low');
  assert.ok(['medium', 'high'].includes(medium.severity));
  assert.ok(['high', 'severe'].includes(high.severity));
});

test('generateClicheReport 生成报告', () => {
  const text = '你的理智值下降，心跳加速，空气中弥漫着恐惧。';
  const detection = detectAICliches(text);
  const report = generateClicheReport(detection);

  assert.ok(report.includes('⚠️'));
  assert.ok(report.includes('检测到'));
});

test('generateClicheReport 对干净文本返回通过', () => {
  const text = '你走到墙边。';
  const detection = detectAICliches(text);
  const report = generateClicheReport(detection);

  assert.ok(report.includes('✅'));
  assert.ok(report.includes('无AI套话'));
});

// ==================== 高频短语检测测试 ====================

test('trackHighFrequencyPhrases 统计重复短语', () => {
  const text1 = '你小心地走过去。你慢慢地观察。你轻轻地触摸。';
  const stats = trackHighFrequencyPhrases(text1);

  assert.ok(Object.keys(stats).length > 0);
});

test('trackHighFrequencyPhrases 累积统计', () => {
  const text1 = '你小心地走过去。';
  const text2 = '你小心地观察四周。';

  let stats = {};
  stats = trackHighFrequencyPhrases(text1, stats);
  stats = trackHighFrequencyPhrases(text2, stats);

  // 应该有累积的统计
  assert.ok(Object.keys(stats).length > 0);
});

test('generateFrequencyReport 生成高频报告', () => {
  const stats = {
    '你小心地': 6,
    '似乎有': 3,
    '的感觉': 2,
  };

  const report = generateFrequencyReport(stats, 5);
  assert.ok(report.includes('你小心地'));
  assert.ok(!report.includes('似乎有')); // 低于阈值
});

test('generateFrequencyReport 无高频短语时返回通过', () => {
  const stats = {
    '你走': 2,
    '看到': 1,
  };

  const report = generateFrequencyReport(stats, 5);
  assert.ok(report.includes('✅'));
  assert.ok(report.includes('无高频重复短语'));
});

// ==================== 综合检测测试 ====================

test('comprehensiveCheck 综合检测', () => {
  const text = '理智值下降，你意识到危险，心跳加速。';
  const result = comprehensiveCheck(text);

  assert.ok(result.cliches.count > 0);
  assert.equal(result.passed, false);
  assert.ok(result.report.includes('⚠️'));
});

test('comprehensiveCheck 对干净文本通过', () => {
  const text = '你走到门边，推开门。房间里很安静。';
  const result = comprehensiveCheck(text);

  assert.equal(result.cliches.count, 0);
  assert.equal(result.passed, true);
});

test('comprehensiveCheck 检测安全层误用', () => {
  const text = '枕头堡里充满危险，威胁无处不在，诡异的气氛让人恐惧。';
  const result = comprehensiveCheck(text, 'level-828');

  assert.ok(result.cliches.count > 0);
  assert.equal(result.passed, false);
});

// ==================== 机检叙事问题测试 ====================

test('detectMechanicalIssues 检测测量仪器化（精确数字过量）', () => {
  const text = '接缝有两毫米宽，偏移一毫米，距离两米，每十二米一个路口，剩余27分钟，水温40摄氏度。';
  const result = detectMechanicalIssues(text);

  const issue = result.issues.find((i) => i.type === 'overMeasurement');
  assert.ok(issue, '应检测到测量仪器化');
  assert.ok(issue.count > 4, `精确数字应超过阈值，实际 ${issue?.count}`);
});

test('detectMechanicalIssues 放行适量精确数字', () => {
  const text = '你走了大约两米，停在门前。走廊尽头还有微光。';
  const result = detectMechanicalIssues(text);

  assert.equal(result.issues.find((i) => i.type === 'overMeasurement'), undefined);
});

test('detectMechanicalIssues 检测序数词过量（第三盏/第六道）', () => {
  const text = '第三盏灯灭了，第六道划痕在墙上，第二个路口向左，第五级台阶松动，第一扇门锁着。';
  const result = detectMechanicalIssues(text);

  const issue = result.issues.find((i) => i.type === 'overMeasurement');
  assert.ok(issue, '应把过量序数词计入测量仪器化');
  assert.ok(issue.count > 4, `序数词应超过阈值，实际 ${issue?.count}`);
});

test('detectMechanicalIssues 检测裸量词计数堆砌（走三步/反弹三次/十七阶）', () => {
  // 无度量单位的裸量词只有形成高密度计数报告时才应触发，普通“一步、一道”不触发。
  const text = '你每走三步就敲墙四次，向下跨到第十七阶时停住。回声在石墙间反弹五次，石罐排成六排，门后有七级台阶，墙上并列八道划痕，第九扇门旁放着十只空瓶，地砖分成十一格。';
  const result = detectMechanicalIssues(text);

  const issue = result.issues.find((i) => i.type === 'overMeasurement');
  assert.ok(issue, '应检测到裸量词堆砌');
  assert.ok(issue.count >= 8, `应抓到大量数字，实际 ${issue?.count}`);
  assert.equal(result.severity, 'high', '严重超标应判 high 以触发重试');
});

test('detectMechanicalIssues 不把普通叙事量词误判为测量仪器化', () => {
  const text = '你向前走了一步，推开一道门，沿一层平台绕过一条裂缝，在一处阴影旁停下。';
  const result = detectMechanicalIssues(text);

  assert.equal(result.issues.find((i) => i.type === 'overMeasurement'), undefined);
});

test('detectMechanicalIssues 分数体感表达不算测量仪器化', () => {
  const text = '手电亮度暗了近三分之一，水袋只剩下小半瓶。';
  const result = detectMechanicalIssues(text);

  assert.equal(result.issues.find((i) => i.type === 'overMeasurement'), undefined);
});

test('detectMechanicalIssues 单类严重超标即判 high', () => {
  const text = '走三步，敲四次，退五步，转六圈，跨七级，查八扇门，数九遍，绕十处水洼，再走十一阶。';
  const result = detectMechanicalIssues(text);

  assert.equal(result.severity, 'high', '单一类别数字远超阈值应升级为 high');
});

test('detectMechanicalIssues 检测系统语言入正文', () => {
  const text = '你继续前进，体力条掉了十二点，感到疲惫。';
  const result = detectMechanicalIssues(text);

  const issue = result.issues.find((i) => i.type === 'systemLanguageInProse');
  assert.ok(issue, '应检测到系统语言');
  assert.equal(result.severity, 'high', '系统语言入正文应判定为 high');
});

test('detectMechanicalIssues 检测系统数值格式（体力-10）', () => {
  const text = '你搬开箱子，体力-10，继续搜索。';
  const result = detectMechanicalIssues(text);

  assert.ok(result.issues.some((i) => i.type === 'systemLanguageInProse'));
});

test('detectMechanicalIssues 检测超长句', () => {
  const long = '你沿着走廊缓慢前进的时候脚底传来溅水的声音同时肌肉开始发酸鞋底浸湿裤脚也湿透了远处的水痕逐渐消失刀刃在墙面上留下磨损而杏仁水的温度还在缓慢上升让你感到越来越不安和疲惫难以继续头顶的灯管还在接连闪烁墙后也传来拖拽重物的响动';
  const text = `${long}${long}。${long}${long}。${long}${long}。${long}${long}。${long}${long}。`;
  const result = detectMechanicalIssues(text);

  const issue = result.issues.find((i) => i.type === 'longSentences');
  assert.ok(issue, '应检测到超长句');
});

test('detectMechanicalIssues 保留绝对措辞编辑线索，不将词数当作硬缺陷', () => {
  const text = '这里完全没有声音，墙面完全一致，每一块瓷砖分毫不差，没有任何差异，没有半点变化。';
  const result = detectMechanicalIssues(text);

  const issue = result.editorialHints.find((i) => i.type === 'absoluteWords');
  assert.ok(issue, '应保留措辞密度线索');
  assert.ok(issue.count > 3);
  assert.equal(result.severity, 'none');
  assert.ok(!result.issues.some((item) => item.type === 'absoluteWords'));
});

test('detectMechanicalIssues 干净文本无问题', () => {
  const text = '你推开门，铰链发出低响。走廊向前延伸，墙纸翘起一角，露出底下发黄的石膏板。手电的光比刚才暗了一些。';
  const result = detectMechanicalIssues(text);

  assert.equal(result.issues.length, 0);
  assert.equal(result.severity, 'none');
});

test('comprehensiveCheck 合并机检结果', () => {
  const text = '你前进，体力条掉了十二点。';
  const result = comprehensiveCheck(text);

  assert.ok(result.mechanical, '应包含 mechanical 字段');
  assert.equal(result.passed, false, '系统语言应导致不通过');
});
