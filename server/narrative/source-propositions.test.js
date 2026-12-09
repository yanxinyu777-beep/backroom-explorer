import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atomizeDevelopmentFacts } from './development-plan.js';
import { findSourcePropositionRestatements, matchSourceProposition } from './source-propositions.js';

test('来源命题不是名词计数，肯定谓词、否定、计划与名词目录分开', () => {
  const fact = '右侧是一片曲面墙';
  assert.ok(matchSourceProposition(fact, '右侧是一片曲面墙，墙脚没入水中。'));
  assert.equal(matchSourceProposition(fact, '我想去右侧，那儿也许是一片曲面墙。'), null);
  assert.equal(matchSourceProposition(fact, '右侧不是一片曲面墙。'), null);
  assert.equal(matchSourceProposition(fact, '右侧、曲面墙、墙脚。'), null);
});

test('图像核心绑定保留数量与唯一性，编辑诊断的弱归一不能捐赠事实证书', () => {
  const options = { factualBinding: true };
  assert.ok(matchSourceProposition('两侧各有2根深色扶手', '两侧各有2根深色扶手。', options));
  assert.equal(matchSourceProposition('两侧各有2根深色扶手', '两侧各有3根深色扶手。', options), null);
  assert.equal(matchSourceProposition('右侧只有一扇圆形门', '右侧有一扇圆形门。', options), null);
  assert.ok(matchSourceProposition('光斑呈长方形', '光斑呈长方形。', options));
  assert.ok(matchSourceProposition('左右都有细长深色扶手', '左右两条深色细长扶手发亮。', options));
  assert.ok(matchSourceProposition('右侧墙体有大曲面', '右侧的墙是一道大曲面。', options));
  assert.equal(matchSourceProposition('左右都有细长深色扶手', '左右、细长、深色、扶手。', options), null);
});

test('两条完整来源事实在两段重说，不因各段带另一条材料而获得豁免', () => {
  const facts = ['无数广阔房间与走廊相连而成。', '墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。'];
  const repeated = ['我看着眼前的墙、顶、地面都嵌着白瓷砖，无数广阔房间与走廊彼此相连。',
    '心里那点盼头一直没有落稳。',
    '四周的墙、顶与地面铺着白色瓷砖，无数广阔房间与走廊彼此相连。',
    '我听着远处细碎的水声。'].join('\n\n');
  assert.ok(findSourcePropositionRestatements(repeated, facts).some(({ code, detector }) => code === 'semantic_fact_restatement'
    && detector === 'source-proposition-recurrence'));
  const motif = ['我看着眼前的墙、顶、地面都嵌着白瓷砖。', '心里那点盼头一直没有落稳。',
    '四周的墙、顶与地面铺着白色瓷砖，我忽然恨起这种整洁。', '我听着远处细碎的水声。'].join('\n\n');
  assert.deepEqual(findSourcePropositionRestatements(motif, facts), []);
});

test('三个不同节点的对象与光位不是同一命题复述，危险条件后件不变为现场性质', () => {
  const facts = ['若踏入深水，就会迷路。', '圆柱形结构立在水中。', '两侧有深色扶手。', '前方是圆形拱洞。'];
  const narrative = ['我看见圆柱形结构立在水中。', '穿过转角后，两侧有深色扶手。',
    '我抵达终点，前方是圆形拱洞。', '我在那个阴影边缘停住。'].join('\n\n');
  assert.deepEqual(findSourcePropositionRestatements(narrative, facts), []);
});

test('真实736字机器放行稿回放：来源包重复仍会被检测，不更改原正文', () => {
  const record = JSON.parse(readFileSync(new URL('../../artifacts/gameplay-validation/2026-10-08T13-50-02-738Z-level-37.json', import.meta.url)));
  const narrative = record.state.currentScene.narrative;
  const facts = atomizeDevelopmentFacts(record.state.currentLevel.blocks).map(({ text }) => text);
  const result = findSourcePropositionRestatements(narrative, facts);
  assert.ok(result.some(({ code, detector }) => code === 'semantic_fact_restatement'
    && detector === 'source-proposition-recurrence'));
  assert.equal(record.han, 736);
});

test('原始本层级措辞仍可检测复述，但编辑归一不能给图像/事实授权', () => {
  const source = '本层级内的墙壁、天花板与地面均铺有相同的白色瓷砖。';
  const narrative = ['墙、顶与地面都铺着白瓷砖。', '我只盼有一处可以坐下。',
    '墙、顶与地面都铺着白色瓷砖。', '墙、顶与地面都铺着白瓷砖。'].join('\n\n');
  assert.ok(findSourcePropositionRestatements(narrative, [source]).some(({ code }) => code === 'semantic_fact_restatement'));
  assert.equal(matchSourceProposition(source, '墙、顶与地面都铺着白瓷砖。', { factualBinding: true }), null);
});

test('完整主语和属性支持通用文学改写，不要求照抄档案句子', () => {
  const options = { factualBinding: true };
  for (const [source, authored] of [
    ['圆柱形立柱下部位于水中', '圆柱的下半截浸在蓝绿色的水中。'],
    ['木质柱子下部位于水中', '木柱的下半截浸在水里。'],
    ['左右都有细长深色扶手', '两侧细长的深色扶手一直伸在墙边。'],
    ['墙面与柱面有狭长矩形亮斑', '墙面和柱面各有狭长的矩形亮斑。'],
    ['一连串圆形拱洞沿水道延伸', '圆形拱洞一个接一个沿水道延伸。'],
    ['一连串白色门框沿走廊延伸', '白色门框一个挨一个顺着走廊伸展。'],
    ['右侧墙体有大曲面', '右侧墙体弯成一大片曲面。'],
  ]) assert.ok(matchSourceProposition(source, authored, options), `${source} <= ${authored}`);
});

test('绑定不靠散布关键词：颜色材质形状侧位必须修饰同一对象', () => {
  const options = { factualBinding: true };
  for (const [source, wrong] of [
    ['左右都有细长深色扶手', '左侧细长的深色扶手伸在墙边。'],
    ['左右都有细长深色扶手', '两侧细长的白色扶手伸在墙边。'],
    ['左右都有细长深色扶手', '两侧细长的白色扶手立在深色墙边。'],
    ['左右都有细长深色扶手', '扶手两侧有细长深色墙面。'],
    ['木质柱子下部位于水中', '石柱的下部浸在水里。'],
    ['木质柱子下部位于水中', '木墙前石柱的下部浸在水里。'],
    ['一连串圆形拱洞沿水道延伸', '方形拱洞一个接一个沿水道延伸。'],
    ['一连串圆形拱洞沿水道延伸', '圆形墙面前，方形拱洞一个接一个沿水道延伸。'],
    ['右侧墙体有大曲面', '左侧墙体有大曲面。'],
    ['两侧各有2根深色扶手', '两侧各有3根深色扶手。'],
    ['两侧各有2根深色扶手', '两侧有2根深色扶手。'],
    ['圆柱形立柱下部位于水中', '圆柱的下半截不在水中。'],
    ['圆柱形立柱下部位于水中', '圆柱下部的倒影浸在水中。'],
    ['圆柱形立柱下部位于水中', '圆柱下部仿佛浸在水中。'],
    ['圆柱形立柱下部位于水中', '圆柱下半截、水中、蓝绿色。'],
    ['右侧有深色杆子', '右侧白色杆子立在深色墙边。'],
    ['两侧没有深色扶手', '两侧不是没有深色扶手。'],
  ]) assert.equal(matchSourceProposition(source, wrong, options), null, `${source} !<= ${wrong}`);
  assert.ok(matchSourceProposition('右侧有深色杆子', '右侧有深色杆子。', options));
  assert.ok(matchSourceProposition('水面没有波纹', '水面并没有波纹。', options));
});

test('1130字真实人工控制稿允许三节点自然改写，非模型成绩', () => {
  const doc = readFileSync(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const narrative = doc.match(/```text\r?\n([\s\S]*?)\r?\n```/u)?.[1]?.trim();
  const han = (narrative.match(/\p{Script=Han}/gu) ?? []).length;
  assert.ok(han >= 1000 && han <= 1400);
  const facts = ['圆柱形立柱下部位于水中', '墙面与柱面有狭长矩形亮斑',
    '左右都有细长深色扶手', '右侧墙体有大曲面',
    '一连串圆形拱洞沿水道延伸', '左侧有露出水面的短台阶'];
  for (const fact of facts) assert.ok(matchSourceProposition(fact, narrative, { factualBinding: true }), fact);
  assert.deepEqual(findSourcePropositionRestatements(narrative, facts), []);
});

test('左侧修饰露水台阶而不是定语里的水，换序不改变主语、侧别、否定与数量', () => {
  const options = { factualBinding: true };
  const source = '左侧有露出水面的短台阶';
  for (const text of ['左侧的短台阶露出水面。',
    '左侧露出几级短台阶，刚好高出水面半截。',
    '左侧有露出水面的一段短台阶。']) {
    assert.ok(matchSourceProposition(source, text, options), text);
  }
  for (const text of ['左侧水面上有波纹，右侧的短台阶露出水面。',
    '左侧的水面露出来，右侧有短台阶。',
    '左侧没有露出水面的短台阶。',
    '左侧的短台阶没有露出水面。',
    '我准备看看左侧露出水面的短台阶。',
    '左侧、露出水面、短台阶。']) {
    assert.equal(matchSourceProposition(source, text, options), null, text);
  }
  assert.equal(matchSourceProposition('左侧只有3级露出水面的短台阶',
    '左侧有3级露出水面的短台阶。', options), null);
  assert.equal(matchSourceProposition('左侧有3级露出水面的短台阶',
    '左侧有2级露出水面的短台阶。', options), null);
  assert.ok(matchSourceProposition('左侧只有3级露出水面的短台阶',
    '左侧只有3级露出水面的短台阶。', options));
});

test('同句唯一柱体可承接下半截，多个主体、别句、否定和倒影不可借主体补证', () => {
  const options = { factualBinding: true };
  const source = '圆柱形立柱下部位于水中';
  for (const text of ['圆柱形立柱立在水中，下半截泡在水里。',
    '几根圆柱形立柱立在水中，其下半截泡在水里。']) {
    assert.ok(matchSourceProposition(source, text, options), text);
  }
  for (const text of ['圆柱形立柱与桌子立在水中，下半截泡在水里。',
    '圆柱形立柱立在水中。下半截泡在水里。',
    '圆柱形立柱立在水中，下半截不在水里。',
    '圆柱形立柱立在水中，下半截的倒影泡在水里。',
    '圆柱形立柱的倒影在水中，下半截泡在水里。',
    '圆柱形立柱和下半截、水中、蓝绿色。',
    '圆柱形立柱立在水中，我打算看它的下半截。']) {
    assert.equal(matchSourceProposition(source, text, options), null, text);
  }
});
