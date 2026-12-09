import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { matchSourceWritingUnits } from '../source-turn-scope.js';
import { atomizeDevelopmentFacts, selectDevelopmentFacts, selectRepresentativeWritingFacts } from './development-plan.js';
import { areRuntimeFactsSemanticallyDuplicate } from '../runtime-fact-contract.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { extractLoreSource } from '../lore-source.js';
import { compileSceneWritingFacts, buildSingleScenePrompt, sceneInvariantFacts, SCENE_PROSE_SYSTEM } from './scene-blocks.js';
import { buildSceneWritingSystem } from './writing-action-system.js';

const unit = (text, extra = {}) => ({ id: 'source-unit:1', role: 'observation', text, originalText: text,
  sourceRef: { text, entryIndex: 0, url: 'https://example.test/source', charStart: 0, charEnd: text.length }, ...extra });
const transform = text => atomizeDevelopmentFacts([text]).map(row => row.text);

test('已确定观察单元拆成完整写作句后仍保留原角色，不降成无依据的间接知识', () => {
  const text = '台面摆着两瓶清洁用品。然而，这个房间缺少食物。';
  const source = [unit(text)]; const before = JSON.stringify(source);
  for (const target of ['台面摆着两瓶清洁用品。', '然而，这个房间缺少食物。']) {
    const result = matchSourceWritingUnits(target, source, { transform });
    assert.equal(result.fullyCovered, true, target);
    assert.equal(result.observationOnly, true, target);
    assert.equal(result.eligible, true, target);
    assert.ok(result.units.every(row => row.sourceRef.text === text));
  }
  assert.equal(JSON.stringify(source), before);
});

test('不以任意子串删掉否定、数量或句内条件，完整原单元的匹配身份不变', () => {
  const text = '台面没有食物。墙上只有两盏灯。'; const source = [unit(text)];
  for (const target of ['台面有食物。', '墙上有灯。', '两盏灯。']) {
    assert.equal(matchSourceWritingUnits(target, source).fullyCovered, false, target);
  }
  const whole = matchSourceWritingUnits(text, source);
  assert.equal(whole.units.length, 1);
  assert.equal(whole.units[0].id, source[0].id);
  assert.equal(whole.fullyCovered, true);
});

test('条件、旧案例、远处或待触发单元不能仅凭其中完整一句得到当前授权', () => {
  const text = '如果打开柜子，就能看到里面。柜里摆着两条毛巾。';
  for (const extra of [{ role: 'conditional-knowledge' }, { role: 'reported' },
    { role: 'distance-knowledge' }, { conditions: '尚未打开柜子' },
    { activationRefs: [{ text: '必须先启动设备' }] }]) {
    const result = matchSourceWritingUnits('柜里摆着两条毛巾。', [unit(text, extra)]);
    assert.equal(result.fullyCovered, false, JSON.stringify(extra));
    assert.equal(result.observationOnly, false);
  }
});

test('作者资源建议只提取明确事实前提，不把劝离变成当前行动或额外危险', () => {
  const source = '洗手台边摆着沐浴露。然而，因其食物资源的匮乏，我们建议流浪者应在沐浴后尽快离开，不要做长久的逗留。';
  const facts = atomizeDevelopmentFacts([source]).map(row => row.text);
  assert.ok(facts.some(text => /洗手台边摆着沐浴露/u.test(text)));
  assert.ok(facts.some(text => /^食物资源匮乏。$/u.test(text)), facts.join('\n'));
  assert.ok(!facts.some(text => /我们建议|沐浴后尽快离开|不要做长久/u.test(text)));
  assert.deepEqual(source, '洗手台边摆着沐浴露。然而，因其食物资源的匮乏，我们建议流浪者应在沐浴后尽快离开，不要做长久的逗留。');
});

test('明确资源状态保留强度；不剥掉条件、否定、不确定或真实安全后果', () => {
  const clear = atomizeDevelopmentFacts(['由于饮水资源的严重不足，我们建议尽早返回。']).map(row => row.text);
  assert.deepEqual(clear, ['饮水资源严重不足。']);
  for (const source of ['如果进入地下室，因其食物资源的匮乏，我们建议尽早返回。',
    '因其食物资源可能匮乏，我们建议尽早返回。',
    '由于并非饮水资源不足，我们建议留下。',
    '由于饮水资源不足，我们建议尽早返回，否则会因脱水死亡。',
    '因食物资源的匮乏，我们建议携带补给，严禁食用有毒果实。']) {
    const facts = atomizeDevelopmentFacts([source]).map(row => row.text).join('');
    assert.doesNotMatch(facts, /^(?:食物|饮水)资源(?:严重)?(?:匮乏|不足)。$/u, source);
    if (/否则|严禁/u.test(source)) assert.match(facts, /否则|严禁/u);
  }
});

test('资源因果建议不吞掉安全建议、区域归属、据称、否定或数字配给', () => {
  const sources = ['因食物资源匮乏，我们建议千万别饮用沐浴露，它会使人中毒。',
    '由于该区域的食物资源极度匮乏，我们建议尽快离开。',
    '由于据称饮水资源不足，我们建议尽早返回。',
    '并非因饮水资源不足，我们建议尽早返回。',
    '因食物只够两个人吃一天，我们建议尽早返回。'];
  for (const source of sources) {
    const facts = transform(source).join('');
    if (/中毒/u.test(source)) assert.match(facts, /千万别饮用沐浴露.*中毒/u);
    if (/该区域/u.test(source)) assert.match(facts, /该区域/u);
    assert.doesNotMatch(facts, /^(?:食物|饮水)(?:资源)?(?:极度)?(?:匮乏|不足)。$/u, source);
    if (/两个人/u.test(source)) assert.match(facts, /两个人吃一天/u);
  }
  assert.deepEqual(transform('因为这里的食物资源缺乏，我们建议尽快离开。'), ['这里的食物资源缺乏。']);
});

test('短而完整的资源限制不被八字符门槛或“资源”标题前缀误删', () => {
  assert.deepEqual(atomizeDevelopmentFacts(['食物资源匮乏。', '资源有限。']).map(row => row.text), ['食物资源匮乏。', '资源有限。']);
  assert.deepEqual(atomizeDevelopmentFacts(['资源：总量相对稀少。', '生存难度：补给有限。']), []);
});

test('写作事实不把全层数量与部分房间改成眼前数量或普遍分布', () => {
  const sources = ['整个层级只有两瓶杏仁水。', '本层级内部有三处食物补给点。',
    '一些较小的房间构造简单，设计平滑整洁。'];
  assert.deepEqual(transform(sources[0]), [sources[0]]);
  assert.deepEqual(transform(sources[1]), [sources[1]]);
  assert.deepEqual(transform(sources[2]), [sources[2]]);
});

test('来源禁令、条件、后果与强度保持完整，不改出更强的物理结论', () => {
  const source = '强烈不建议任何流浪者尝试探索深水，微弱的照明条件与尚不清晰的环境性质都将带来难以避免的风险。';
  assert.deepEqual(transform(source), [source]);
  assert.deepEqual(transform('倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。'),
    ['倘若未佩戴相应装备，流浪者在这里的深水中很容易迷失、甚至溺死。']);
});

test('来源中的未知原因、不再有声与人声效应不可被简写改成较弱属性', () => {
  const sources = ['整个层级的液体表面均荡漾着轻微而永不停歇的涟漪，但却无法找到它们出现的原因。',
    '水波不再发出应有的荡漾声，且人声也受到了“消音”，变得“十分沉闷”。'];
  for (const source of sources) assert.deepEqual(transform(source), [source]);
});

test('同句也存在于据称或阶段父项时，不由无条件来源吞掉另一来源范围', () => {
  const target = '台面摆着两瓶清洁用品。';
  for (const extra of [{ role: 'reported' }, { role: 'phase-knowledge', conditions: '按下开关后' }]) {
    const sources = [unit(target, { id: 'current' }), unit(`外间的光线很暗。${target}`, { id: 'qualified', ...extra })];
    const result = matchSourceWritingUnits(target, sources);
    assert.equal(result.fullyCovered, true);
    assert.equal(result.observationOnly, false, JSON.stringify(extra));
    assert.ok(result.units.some(row => row.id === 'qualified' && row.role === extra.role));
  }
});

test('远处第二句不靠独立句边界升级为当前可用物，完整源仍保留位置距离', () => {
  const text = '距离房间500米的仓库仍然锁着。那里的货架总能在边缘找到补给。';
  const source = unit(text, { location: '仓库', region: '北部区', distanceMeters: 500 });
  const partial = matchSourceWritingUnits('那里的货架总能在边缘找到补给。', [source]);
  assert.equal(partial.fullyCovered, false);
  assert.equal(partial.observationOnly, false);
  const whole = matchSourceWritingUnits(text, [source]);
  assert.equal(whole.fullyCovered, true);
  assert.equal(whole.units[0].location, '仓库');
  assert.equal(whole.units[0].region, '北部区');
  assert.equal(whole.units[0].distanceMeters, 500);
});

test('近处和已有源凭据的结算到达不因距离字段被永久降成知识', () => {
  const text = '货架就在眼前。货架上摆着两瓶清洁用品。';
  for (const extra of [{ distanceMeters: 0.5 }, { distanceMeters: 500, distanceScopeReached: true }]) {
    const source = unit(text, extra);
    const result = matchSourceWritingUnits('货架上摆着两瓶清洁用品。', [source]);
    assert.equal(result.fullyCovered, true);
    assert.equal(result.observationOnly, true);
    assert.equal(result.units[0].distanceMeters, extra.distanceMeters);
  }
});

test('冒号内的牌示内容不被拆成没有载体的环境事实', () => {
  const source = '房间的入口告示牌上写着：储物柜里面存放着食物。';
  assert.deepEqual(transform(source), [source]);
});

test('恒常照明与无论从句中的真实禁令/触电后果不能在物理边界里被删掉', () => {
  const source = '墙上的白灯始终亮着，无论如何都不要触碰门把，否则会触电。';
  const card = { action: '观察', levelFacts: { allowedFacts: [source], validationFacts: [source] } };
  assert.deepEqual(sceneInvariantFacts(card), [source]);
  assert.ok(compileSceneWritingFacts(card).some(fact => fact.includes(source)));
});

test('时钟是柜内资源出现的前提时，不因角色没有时钟就删去触发前提', () => {
  const source = '任何时钟停止后，柜内才会出现两瓶杏仁水。';
  const facts = compileSceneWritingFacts({ action: '观察', narrativeActionAuthority: { inventoryItems: [], activeItems: [] },
    levelFacts: { allowedFacts: [source], validationFacts: [source] } });
  for (const fact of facts.filter(fact => /杏仁水/u.test(fact))) assert.ok(fact.includes('任何时钟停止后'), fact);
});

test('两盏/三盏等中文数量在选材与代表去重中均不被词面相似吞掉', () => {
  const facts = ['房间的灯光来自天花板上的两盏白灯，照明均匀而温和。',
    '房间的灯光来自天花板上的三盏白灯，照明均匀而温和。'];
  assert.equal(areRuntimeFactsSemanticallyDuplicate(...facts), false);
  assert.deepEqual(selectDevelopmentFacts(facts, '观察房间灯光', 8), facts);
  assert.deepEqual(selectRepresentativeWritingFacts(facts), facts);
});

test('去重不把通常/部分范围的断言当作无条件断言', () => {
  for (const [a, b] of [['这里的房间通常通过宽阔走廊相连。', '这里的房间通过宽阔走廊相连。'],
    ['部分区域的墙面覆盖白色瓷砖。', '区域的墙面覆盖白色瓷砖。']]) {
    assert.equal(areRuntimeFactsSemanticallyDuplicate(a, b), false);
  }
});

test('来源导语中的如果条件与我们管控的归属均不得被美化删除', () => {
  const conditional = '如果你从现实中切出，接着进入后室，所有白灯都会熄灭。';
  const ownership = '庭院的危险区域不受我们管控。';
  assert.deepEqual(transform(conditional), [conditional]);
  assert.deepEqual(transform(ownership), [ownership]);
});

test('完整源经过上游场景卡仍保留全层数量/主体，不把本层级及编号偷换成这里', () => {
  const facts = ['房间地面覆盖白色瓷砖。', '整个本层级只有两瓶杏仁水。',
    'Level 90123 的墙面由混凝土构成。'];
  const level = { slug: 'level-90123', label: '离线来源范围夹具',
    loreSource: extractLoreSource(`<div id="page-content"><h1>描述</h1>${facts.map(fact => `<p>${fact}</p>`).join('')}</div>`,
      { url: 'https://backrooms-wiki-cn.wikidot.com/level-90123' }) };
  const card = buildSceneCardFromContext({ level, actionText: '观察周围环境', context: { inventory: [], isContinuation: false }, turnContract: {} });
  for (const fact of facts) assert.ok(card.levelFacts.writingUnits.some(unit => unit.text === fact), fact);
  assert.ok(!card.levelFacts.writingUnits.some(unit => /整个这里/u.test(unit.text)));
  assert.ok(card.levelFacts.validationSourceRecords.some(record => record.text === facts[1]));
});

test('真实692字案例的资源观察不再误标为间接知识，原源/库存不改、提示不增长', async () => {
  const root = new URL('../../artifacts/text-validation/realtime-v23-20261016/', import.meta.url);
  const original = JSON.parse(await readFile(new URL('result.json', root), 'utf8'));
  const oldTask = JSON.parse(await readFile(new URL('02-model_request.json', root), 'utf8'));
  const card = structuredClone(original.scene._sceneCard); const before = JSON.stringify(card);
  const writingFacts = compileSceneWritingFacts(card);
  assert.ok(writingFacts.some(text => text.includes('总能在洗手台和浴缸边缘找到沐浴露和洗发水')));
  assert.ok(writingFacts.some(text => /^食物资源匮乏。$/u.test(text)));
  assert.doesNotMatch(writingFacts.join('\n'), /我们建议|沐浴后尽快离开|不要做长久/u);
  const prompt = buildSingleScenePrompt({ ...card, writingFacts });
  assert.match(prompt, /\[现场可用物\] 除了人类赖以生存的食物资源以外/u);
  assert.doesNotMatch(prompt, /现场可用物，尚未取用/u);
  const writingSystem = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
  assert.match(writingSystem, /只写已结算行动与结果/u);
  assert.match(writingSystem, /范围外的操作（包括尝试）留给玩家/u);
  assert.match(prompt, /\[已知资源限制，不是新增危险\] 食物资源匮乏/u);
  assert.ok(prompt.length < oldTask.task.user.length);
  assert.deepEqual(card.narrativeActionAuthority.inventoryItems, []);
  assert.equal(JSON.stringify(card), before);
  assert.ok(card.levelFacts.validationSourceRecords.some(entry => entry.text.includes('我们建议')));
});
