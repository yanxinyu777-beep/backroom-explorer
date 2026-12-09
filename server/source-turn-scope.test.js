import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { extractLoreSource } from './lore-source.js';
import { createInitialSourceScope, validateSourceScope, projectSourceTurn, settledSourceScope, mapSourceWritingUnits,
  isSourceWritingUnitEligible, selectSourceWritingUnits, matchSourceWritingUnits, buildSourceValidationView,
  SOURCE_TURN_PROJECTION_VERSION } from './source-turn-scope.js';
const makeLevel = (body) => ({ slug: 'level-fixture', loreSource: extractLoreSource(`<div id="page-content">${body}</div>`, { url: 'https://source.example/level-fixture' }) });

test('real C-945 keeps relative warehouse variants outside the generic opening; legacy image evidence is unchanged', async () => {
  const file = new URL('../data/primary-source-archive-v1/level-c-945/1f9b9d23a02a8f8c275d35c9033fc5579513d618e2b6e46e7aaa39e1e4e6ff25.json', import.meta.url);
  const bytes = await readFile(file);
  const { level } = JSON.parse(bytes);
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '仓库');
  assert.equal(scope.sourceRefs[0].entryIndex, 7);
  const current = projectSourceTurn(level, scope, { strictLocalVariants: true });
  const legacy = projectSourceTurn(level, scope);
  const observations = current.observations.map(({ text }) => text).join('\n');
  assert.match(observations, /空无一物的货架上满是污迹/u);
  assert.match(observations, /破损的玻璃窗/u);
  assert.doesNotMatch(observations, /杏仁水|红字|红笔|板条箱|半人深|消毒水|尼龙绳|地下室|猩红|跑。/u);
  assert.ok(legacy.observations.some(unit => unit.text.includes('杏仁水')), 'older bound image work keeps its original inputs');
  for (const index of [8, 9, 13, 14, 15, 16, 17, 18, 19]) {
    assert.ok(current.knowledge.some(unit => unit.entryIndex === index && unit.role === 'location-knowledge'), `entry ${index}`);
    assert.equal(current.validationEntries[index].text, level.loreSource.entries[index].text);
  }
  assert.deepEqual(await readFile(file), bytes);
});

test('inline site qualifiers do not invade the first room or an independent later description in the same section', () => {
  const level = makeLevel('<h2>描述</h2><p>房间地面铺着瓷砖。</p>'
    + '<p>少数库房保持干燥。内部货架上有水壶。墙上留着可辨识的字迹如下：</p><p>不要回头。</p>'
    + '<p>普通房间的墙上挂着圆镜。</p><p>积水淹没了少数房间。积水约有膝盖深。</p><p>这些积水中有水草。</p>'
    + '<h2>规则</h2><p>房间都有白光。</p>');
  const scope = createInitialSourceScope(level);
  const current = projectSourceTurn(level, scope, { strictLocalVariants: true });
  const observations = current.observations.map(unit => unit.text).join('\n');
  assert.match(observations, /墙上挂着圆镜/u);
  assert.match(observations, /房间都有白光/u);
  assert.doesNotMatch(observations, /水壶|不要回头|膝盖深|水草/u);
  assert.ok(current.knowledge.some(unit => unit.role === 'location-knowledge' && unit.text.includes('水壶')));
});

test('real Level 614 follows the explicitly declared central arrival and preserves previously issued forest scope', async () => {
  const file = new URL('../data/primary-source-archive-v1/level-614/80b01997df36076f10851f06658a6728954a3a4583ad4ec6a5b0412967101f96.json', import.meta.url);
  const bytes = await readFile(file);
  const { level } = JSON.parse(bytes);
  const center = createInitialSourceScope(level);
  assert.equal(center.selectionReason, 'source-arrival');
  assert.equal(center.location, '中心');
  assert.deepEqual(center.sourceRefs, [{ entryIndex: 13, text: level.loreSource.entries[13].text }]);
  assert.equal(validateSourceScope(level, center), true);
  const current = projectSourceTurn(level, center, { strictLocalVariants: true });
  assert.match(current.observations.map(unit => unit.text).join('\n'), /有一座长满青草的小丘，丘顶矗立着一块石碑/u);
  assert.doesNotMatch(current.observations.map(unit => unit.text).join('\n'), /小屋|亭阁|喷发|蓝膏|黑雾|靠近它|强风|麋鹿|环境環境/u);
  assert.ok(current.knowledge.some(unit => unit.role === 'conditional-knowledge' && /频繁喷发/u.test(unit.text)));
  const fear = current.knowledge.find(unit => /任何靠近它的人/u.test(unit.text));
  assert.equal(fear?.role, 'conditional-knowledge');
  assert.equal(fear?.text, fear?.sourceRef.text.slice(fear.sourceRef.charStart, fear.sourceRef.charEnd));
  assert.equal(current.validationEntries[15].text, level.loreSource.entries[15].text);
  const retained = { ...center, selectionReason: 'session-choice', location: '森林', region: '森林',
    sourceRefs: [{ entryIndex: 15, text: level.loreSource.entries[15].text }] };
  assert.equal(validateSourceScope(level, retained), true);
  const existing = projectSourceTurn(level, retained, { strictLocalVariants: true });
  assert.deepEqual(existing.scope, retained);
  assert.ok(existing.observations.some(unit => /配备齐全的小屋/u.test(unit.text)));
  assert.deepEqual(await readFile(file), bytes);
});

test('an appositional arrival is not inferred from a possible or conditional entry', () => {
  const level = makeLevel('<h2>描述</h2><p>此处有一条铺着瓷砖的走廊。若在该层级的中央，也就是所有流浪者进入该层级时所处的位置，有一扇门就能出去。</p>');
  const initial = createInitialSourceScope(level);
  assert.equal(initial.location, '走廊');
  assert.notEqual(initial.selectionReason, 'source-arrival');
});

test('独立入场定位从同句推测里抽出，不能越过门权限或把条件入场当默认', () => {
  const level = makeLevel('<h2>描述</h2><p>本层级被认为没有可测的面积，流浪者在进入该层级时总是会处于地下大厅，二楼通向室外的门必须带钥匙才能打开。大厅底部铺着白瓷砖。</p>');
  const projection = projectSourceTurn(level);
  assert.equal(projection.scope.location, '地下大厅');
  assert.equal(projection.scope.selectionReason, 'source-arrival');
  assert.ok(projection.observations.some(unit => unit.text === '大厅底部铺着白瓷砖。'));
  assert.ok(projection.knowledge.some(unit => unit.role === 'location-knowledge' && /二楼通向/u.test(unit.text)));
  assert.ok(!projection.observations.some(unit => /面积|钥匙/u.test(unit.text)));
  const condition = makeLevel('<h2>描述</h2><p>如果听到警报，进入该层级之后便会抵达地下大厅。这里是一片草地。草地上没有人。</p>');
  assert.notEqual(createInitialSourceScope(condition).selectionReason, 'source-arrival');
});

test('有署名的洞穴日志只复用早期地貌观察，后续章节和触发操作不升到当前', () => {
  const level = makeLevel(`<p>作者：林西。</p><h2>抵达</h2><p>我抵达这片洞穴时借着相机才辨明方向。</p>
    <h2>洞穴</h2><p>这里的空气有股刺鼻的气味。这里的地面覆盖着碎石。</p><p>当我启动机器时，我观察着周围的环境。我周围的墙面覆盖着石砖。</p>
    <h2>大厅</h2><p>我看见大厅有一台电话。</p><p>我忽然觉得自己像一面铁墙。</p><p>电话上挂着钢钥匙。</p>`);
  const projection = projectSourceTurn(level);
  assert.equal(projection.scope.location, '洞穴');
  assert.ok(projection.observations.some(unit => /空气有股刺鼻/u.test(unit.text)));
  assert.ok(projection.observations.every(unit => !/石砖|电话|钢钥匙|相机|铁墙/u.test(unit.text)));
  assert.ok(projection.validationEntries.some(unit => /钢钥匙/u.test(unit.text)));
});

test('结构activation条件不能被观察role或空length提升为current，完整知识不删除', () => {
  const text = '墙上装有电话。房间里亮着白灯。';
  for (const activationRefs of [{}, { requires: '开灯' }, { satisfied: true }, ['开灯'], '', false, 0]) {
    const unit = { id: 'activation-unit', entryIndex: 1, text, role: 'observation', activationRefs,
      sourceRef: { entryIndex: 1, text, charStart: 0, charEnd: text.length } };
    const whole = matchSourceWritingUnits(text, [unit]);
    assert.equal(whole.fullyCovered, true, 'whole qualified knowledge is still present');
    assert.equal(whole.observationOnly, false, JSON.stringify(activationRefs));
    assert.deepEqual(whole.units[0].activationRefs, activationRefs);
    const detached = matchSourceWritingUnits('房间里亮着白灯。', [unit]);
    assert.equal(detached.fullyCovered, false, 'cannot detach a current consequence from a qualified parent');
  }
});

test('activation省略或旧空数组仍允许同源观察拆句，原role和距离门保持独立', () => {
  const text = '墙面是白色的。房间里亮着白灯。';
  for (const extra of [{}, { activationRefs: undefined }, { activationRefs: null }, { activationRefs: [] }]) {
    const unit = { id: 'plain', text, role: 'observation', ...extra };
    assert.equal(matchSourceWritingUnits('房间里亮着白灯。', [unit]).observationOnly, true);
    for (const guarded of [{ ...unit, conditions: '只有开灯后' },
      { ...unit, distanceMeters: 500, distanceScopeReached: false }, { ...unit, role: 'phase-knowledge' }]) {
      assert.equal(matchSourceWritingUnits(text, [guarded]).observationOnly, false);
      assert.equal(matchSourceWritingUnits('房间里亮着白灯。', [guarded]).fullyCovered, false);
    }
  }
  assert.equal(SOURCE_TURN_PROJECTION_VERSION, 'source-turn-v10-narrator-and-arrival-scope');
});

test('map及后续拆句保留对象式前置条件和未知元数据，而不冒充当前观察', () => {
  const text = '墙上装有电话。房间里亮着白灯。';
  const activationRefs = { requires: '开灯', futureQualifier: { branch: 'A', satisfied: true } };
  const metadata = { scope: 'another-state', unknown: ['keep', 'literal'] };
  const unit = { id: 'mapped-activation', entryIndex: 2, text, role: 'observation', activationRefs,
    conditions: '', distanceMeters: 700, distanceScopeReached: true,
    sourceRef: { entryIndex: 2, text, charStart: 0, charEnd: text.length }, unknownQualifier: metadata };
  const before = structuredClone(unit);
  const mapped = mapSourceWritingUnits([unit], value => value.match(/[^。]+。/gu));
  assert.equal(mapped.length, 2);
  for (const child of mapped) {
    assert.equal(child.activationRefs, activationRefs); assert.equal(child.unknownQualifier, metadata);
    assert.equal(child.sourceRef, unit.sourceRef); assert.equal(child.originalText, text);
    assert.equal(child.distanceMeters, 700); assert.equal(child.distanceScopeReached, true);
    assert.equal(matchSourceWritingUnits(child.text, [child]).observationOnly, false);
  }
  assert.deepEqual(unit, before);
});

test('同id同文不同activation或未知限定全部保留，不靠来源顺序吞掉后一个读法', () => {
  const text = '房间里亮着白灯。';
  const base = { id: 'same', entryIndex: 2, text, role: 'observation' };
  const alternatives = [{ ...base, activationRefs: [], unknownQualifier: { branch: 'A' } },
    { ...base, activationRefs: { requires: '开灯' }, unknownQualifier: { branch: 'B' } }];
  for (const units of [alternatives, [...alternatives].reverse()]) {
    const matched = matchSourceWritingUnits(text, units);
    assert.equal(matched.fullyCovered, true); assert.equal(matched.eligible, true);
    assert.equal(matched.observationOnly, false); assert.equal(matched.units.length, 2);
    assert.deepEqual(new Set(matched.units.map(unit => unit.unknownQualifier.branch)), new Set(['A', 'B']));
  }
  const repeated = matchSourceWritingUnits(text, [base, base]);
  assert.equal(repeated.fullyCovered, true); assert.equal(repeated.observationOnly, true);
  assert.deepEqual(repeated.roles, ['observation']);
});

test('map和match复制不执行activation或未知字段getter，非法条件不可衍生为current', () => {
  let reads = 0;
  const unit = { id: 'accessor', text: '墙面是白色的。房间里亮着白灯。', role: 'observation' };
  Object.defineProperty(unit, 'activationRefs', { enumerable: true,
    get() { reads++; throw new Error('no activation getter execution'); } });
  Object.defineProperty(unit, 'unknownQualifier', { enumerable: true,
    get() { reads++; throw new Error('no unknown getter execution'); } });
  const mapped = mapSourceWritingUnits([unit]);
  assert.equal(mapped.length, 1);
  assert.equal(Object.getOwnPropertyDescriptor(mapped[0], 'activationRefs').get,
    Object.getOwnPropertyDescriptor(unit, 'activationRefs').get);
  const whole = matchSourceWritingUnits(unit.text, [unit]);
  assert.equal(whole.observationOnly, false);
  assert.equal(matchSourceWritingUnits('房间里亮着白灯。', [unit]).fullyCovered, false);
  assert.equal(reads, 0);
});

test('目录第一深度不是本回合落点，海上局部为程序选择而非原文入场规定', () => {
  const level = makeLevel('<h1>描述</h1><p>岛屿的海上部分由沙砾构成。岛屿海底部分呈柱状。</p><h2>表层区：0m ~ 343m</h2><p>该区域阳光充足。</p><h2>深水区：343m ~ 600m</h2><p>深水区逐渐黑暗。</p>');
  const before = JSON.stringify(level);
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '海上部分');
  assert.equal(scope.selectionReason, 'session-choice');
  assert.equal(scope.region, '');
  const projection = projectSourceTurn(level, scope);
  assert.match(projection.observations.map((entry) => entry.text).join(''), /沙砾/u);
  assert.doesNotMatch(projection.observations.map((entry) => entry.text).join(''), /海底|深水区|阳光充足/u);
  assert.match(projection.knowledge.map((entry) => entry.text).join(''), /海底/u);
  assert.equal(JSON.stringify(level), before);
});

test('首次抵达来源有明文；观察提及其他房间不移动，结算移动才能更新', () => {
  const level = makeLevel('<h1>描述</h1><h2>前厅</h2><p>前厅是进入层级后最先到达的地方，内有售货机。</p><h2>机房</h2><p>机房地面由金属板铺成。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.selectionReason, 'source-arrival');
  assert.equal(scope.region, '前厅');
  const observe = settledSourceScope(level, scope, { authorized: true, target: '机房' }, false);
  assert.equal(observe.region, '前厅');
  const moved = settledSourceScope(level, scope, { authorized: true, target: '机房' }, true);
  assert.equal(moved.region, '机房');
  assert.equal(validateSourceScope(level, moved), true);
  assert.doesNotMatch(projectSourceTurn(level, scope).observations.map((entry) => entry.text).join(''), /金属板/u);
});

test('两公里屏障及其测试属性只是远处知识，幻觉楼梯不进入当前物件', () => {
  const level = makeLevel('<h1>描述</h1><p>房间的墙面是黄色的。</p><p>以切入点为中心，被半径2km的透明屏障隔绝。该屏障不能被破坏。</p><p>人员幻觉通常包括以下几种：</p><p>看见楼梯出现。</p>');
  const projected = projectSourceTurn(level, createInitialSourceScope(level));
  const observed = projected.observations.map((entry) => entry.text).join('');
  assert.doesNotMatch(observed, /屏障|楼梯/u);
  assert.ok(projected.knowledge.some((entry) => entry.role === 'distance-knowledge' && entry.distanceMeters === 2000));
  assert.ok(projected.knowledge.some((entry) => entry.role === 'perception-example'));
  assert.match(projected.validationEntries.map((entry) => entry.text).join(''), /楼梯/u);
});

test('局部scope严格绑定来源/版本/完整原文，伪造或过期引用无效', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面是白瓷砖。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(validateSourceScope(level, scope), true);
  for (const bad of [
    { ...scope, levelSlug: 'level-other' }, { ...scope, sourceUrl: 'https://other.example/level-fixture' },
    { ...scope, archiveHash: '0'.repeat(64) }, { ...scope, location: '不存在的电梯' },
    { ...scope, sourceRefs: [{ entryIndex: 0, text: '编造句子' }] },
  ]) assert.equal(validateSourceScope(level, bad), false);
});

test('首条件与后续代词/效果保持源单位，不把潜水或合影后件变成现场', () => {
  const dive = '若选择潜入洞中，流浪者不能携带任何呼吸装置。他们的眼睛能够无影响地在水中正常睁开。在最初一段时间，视野仍然会非常狭窄，前方永远被黑暗覆盖。';
  const picture = '当流浪者提出要离开时，旧友会显露不舍。此时要求与旧友合影，旧友会同意。通过一台拍立得照相，就能获得只有旧友一个人的照片。';
  const level = makeLevel(`<h1>描述</h1><p>房间由白色瓷砖铺成。</p><p>${dive}</p><p>${picture}</p>`);
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /眼睛|拍立得|合影/u);
  assert.ok(result.knowledge.some((entry) => entry.text === dive && entry.role === 'conditional-knowledge'));
  assert.ok(result.knowledge.some((entry) => entry.text === picture && entry.conditions === picture));
  assert.ok(result.validationEntries.some((entry) => entry.text === dive));
});

test('恒常薄雾与高湿凝珠分属当前/条件，保持原段精确连续字符范围', () => {
  const invariant = '无论何时，瓷砖上都覆满一层稀薄的水雾';
  const condition = '倘若房间的湿度过大，雾汽则以小水珠的形式凝结。';
  const action = '无论何时按下开关，灯光都会变成橘黄色。';
  const original = `房间墙面铺着洁白瓷砖。${invariant}，${condition}`;
  const level = makeLevel(`<h1>描述</h1><p>${original}</p><p>${action}</p>`);
  const before = JSON.stringify(level);
  const projection = projectSourceTurn(level, createInitialSourceScope(level));
  const current = projection.observations.find((unit) => unit.text === invariant);
  const triggered = projection.knowledge.find((unit) => unit.text === condition);
  assert.ok(current, JSON.stringify(projection.observations));
  assert.equal(triggered.role, 'conditional-knowledge');
  assert.equal(triggered.conditions, condition);
  assert.ok(projection.knowledge.some((unit) => unit.text === action && unit.role === 'conditional-knowledge'));
  assert.ok(!projection.observations.some((unit) => /小水珠|橘黄色/u.test(unit.text)));
  for (const unit of [current, triggered]) {
    assert.equal(unit.sourceRef.text, original);
    assert.equal(original.slice(unit.sourceRef.charStart, unit.sourceRef.charEnd), unit.text);
    assert.ok(unit.sourceRef.charStart >= 0);
  }
  assert.equal(JSON.stringify(level), before);
});

test('原样C796/C87真实归档的首条件后件不作为本回合观察', async () => {
  const cache = await readPrimarySourceFixture();
  for (const slug of ['level-c-796', 'level-c-87']) {
    const level = cache.entries.find(({ level }) => level.slug === slug)?.level;
    assert.ok(level, `Fixture source missing: ${slug}`);
    const before = JSON.stringify(level);
    const result = projectSourceTurn(level, createInitialSourceScope(level));
    const original = level.loreSource.entries.find((entry) => slug === 'level-c-796'
      ? entry.text.startsWith('若选择潜入洞中') : entry.text.startsWith('当流浪者提出要离开'));
    assert.ok(original);
    assert.ok(result.knowledge.some((entry) => entry.originalText === original.text && entry.conditions === original.text));
    assert.ok(!result.observations.some((entry) => entry.sourceRef.text === original.text));
    assert.equal(JSON.stringify(level), before);
  }
});

test('候选外观仅作为程序实例选择，scope不伪称固定入场且不新增公园树木', () => {
  const level = makeLevel('<h1>描述</h1><p>据报告，生成场景包括但不限于公园、写字楼、学校。</p><p>场景总处于黎明，光照昏暗。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '公园');
  assert.equal(scope.selectionReason, 'session-choice');
  assert.equal(scope.candidateAppearance.certainty, 'source-candidate');
  assert.equal(validateSourceScope(level, scope), true);
  const result = projectSourceTurn(level, scope);
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /树|长凳|草坪/u);
  assert.equal(validateSourceScope(level, { ...scope, candidateAppearance: { ...scope.candidateAppearance, value: '游乐场' } }), false);
});

test('trigger后新阶段跨段继承条件，没有结算激活就只是阶段知识', () => {
  const level = makeLevel('<h1>描述</h1><p>庭院里只有石砖。</p><p>当访客按下装置后，一切都变了。</p><p>新世界里有一座塔。塔上挂着钟。</p><p>在新世界中，每个居民都不再说话。</p><h1>普通规则</h1><p>庭院里的石砖不能被破坏。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /一座塔|居民/u);
  assert.ok(result.knowledge.some((entry) => entry.role === 'phase-knowledge' && entry.text.includes('一座塔') && entry.activationRefs[0].text.includes('按下装置')));
  assert.ok(result.knowledge.some((entry) => entry.text.includes('石砖不能被破坏') && !entry.activationRefs));
});

test('原样C1235未触发铜板时，神界后续原段只为阶段知识', async () => {
  const cache = await readPrimarySourceFixture();
  const level = cache.entries.find(({ level }) => level.slug === 'level-c-1235')?.level;
  assert.ok(level);
  const before = JSON.stringify(level);
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /神界中居住|在神界中|每一位神灵存在的意义/u);
  const stage = result.knowledge.filter((entry) => entry.role === 'phase-knowledge');
  assert.ok(stage.some((entry) => entry.text.includes('神界中居住')));
  assert.ok(stage.every((entry) => entry.activationRefs[0].text.includes('转动')));
  assert.ok(result.validationEntries.some((entry) => entry.text.includes('神界中居住')));
  assert.equal(JSON.stringify(level), before);
});

test('writingUnits经过统一文字规范化/拆分仍保留来源角色而非摘要猜测', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面贴白砖。</p><p>以切入点为中心，场景被半径2km的透明屏障隔绝。该屏障不反射光。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  const mapped = mapSourceWritingUnits(result.writingUnits, (text) => text.replace('2km', '两公里').split('。').filter(Boolean));
  const distant = mapped.filter((unit) => unit.role === 'distance-knowledge');
  assert.ok(distant.length >= 2);
  assert.ok(distant.some((unit) => unit.text.includes('两公里')));
  assert.ok(distant.every((unit) => unit.sourceRef.text.includes('2km') && unit.distanceMeters === 2000 && unit.originalText));
  assert.ok(mapped.every((unit) => Number.isInteger(unit.entryIndex) && unit.parentUnitId && Array.isArray(unit.sourceRef.section)));
});

test('推广框架和来源猜说不作为当下道具，但原文与规则仍可独立复验', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面覆盖白色瓷砖。</p><p>看了这么多，想必各位已经想要购买门票了吧？</p><p>该水体据说有排毒功效。</p><p>在此，小编为读者推荐这间房间。</p><p>在此，我们提醒离开前必须扫码结算。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /购买门票|排毒|小编/u);
  assert.ok(result.withheld.some((entry) => entry.role === 'article-presentation'));
  assert.ok(result.knowledge.some((entry) => entry.role === 'uncertain-knowledge' && entry.text.includes('排毒')));
  assert.ok(result.knowledge.some((entry) => entry.text.includes('必须扫码')));
  assert.ok(result.validationEntries.some((entry) => entry.text.includes('小编')));
});

test('无区域标题的明确异地地标仍保持地点关系，不搬进初始庭院', () => {
  const level = makeLevel('<h1>描述</h1><p>庭院地面是白色石板。</p><p>钟塔位于北部山谷，外壁悬挂铜铃。其顶楼有一个平台。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map((entry) => entry.text).join(''), /铜铃|顶楼/u);
  const distant = result.knowledge.filter((entry) => entry.role === 'location-knowledge');
  assert.ok(distant.length);
  assert.ok(distant.every((entry) => entry.location === '钟塔' && entry.sourceRef.text.includes('北部山谷')));
});

test('街道入口只用当地表面和恒定光照，丢失的比较/房内陈列/据住址名单仍可查原档', () => {
  const level = makeLevel(`<h1>描述</h1><p>街道用石板铺成。这些建筑的内部陈设包括青铜钟。外部景观由高窗和白墙组成。</p>
    <p>这里永远停留在白日，虽然其他层级会在傍晚看到同样的颜色。</p>
    <p>居民甲驻扎在山脚下的基地。</p><p>街道上有一名正在扫地的居民。</p>
    <h1>发现</h1><p>这条街起初是勘探队看到的。屋内有人反复敲钟。</p>`);
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.equal(result.scope.location, '街道');
  const current = result.observations.map(({ text }) => text).join('\n');
  assert.match(current, /街道用石板铺成.*外部景观.*永远停留在白日.*正在扫地/su);
  assert.doesNotMatch(current, /傍晚|青铜钟|居民甲|勘探队|反复敲钟/u);
  const localTime = result.observations.find(unit => unit.text.includes('白日'));
  const { charStart, charEnd, text } = localTime.sourceRef;
  assert.match(text, /虽然其他层级/u);
  assert.equal(text.slice(charStart, charEnd), localTime.text);
  assert.ok(result.knowledge.some(({ role, text }) => role === 'location-knowledge' && /青铜钟/u.test(text)));
  assert.ok(result.knowledge.some(({ role, text }) => role === 'location-knowledge' && /驻扎在山脚下/u.test(text)));
  assert.ok(result.withheld.some(({ role, text }) => role === 'historical-record' && /反复敲钟/u.test(text)));
});

test('带日期的事故段落保留原档；相邻现状不受影响，庭院不继承室内路线距离或器材', () => {
  const level = makeLevel(`<h1>描述</h1>
    <p>本层级的内部环境尚未查明，最远一次探索距离达到3000公里。外部景观是一栋带庭院的建筑，院内有石桌。且子层级显现了Level 12相同的性质，在视觉中呈现出失真的状态。</p>
    <p>子层级的内部拥有白墙。还有一块黑板。</p>
    <p>自撤离事件之后，工作人员曾把消防柜搬到了这里。柜内还留着一把斧子。</p>
    <h2>过夜事故</h2><p>2020.6.1，队员在地下走廊听见了敲击声。木门从内侧反锁。</p>
    <p>几间卧室还传出说话声。</p>
    <h2>日常维护</h2><p>庭院里铺有石板。</p>`);
  const before = JSON.stringify(level);
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '庭院');
  const result = projectSourceTurn(level, scope);
  const sight = result.observations.map(({ text }) => text).join('');
  assert.match(sight, /院内有石桌.*失真.*铺有石板/u);
  assert.doesNotMatch(sight, /Level 12|3000|黑板|敲击声|锁|卧室|斧子/u);
  const visual = result.observations.find(unit => unit.text.includes('失真'));
  assert.equal(visual.sourceRef.text.slice(visual.sourceRef.charStart, visual.sourceRef.charEnd), visual.text);
  assert.match(visual.sourceRef.text, /Level 12/u);
  assert.ok(result.knowledge.some(row => row.role === 'location-knowledge' && row.text.includes('黑板')));
  const incident = result.withheld.filter(row => row.role === 'historical-record').map(row => row.text).join('');
  assert.match(incident, /斧子.*敲击声.*卧室/u);
  assert.match(result.validationEntries.map(row => row.text).join(''), /反锁.*说话声/u);
  assert.equal(settledSourceScope(level, scope, { authorized: true, target: '走进卧室' }, true), scope);
  assert.equal(JSON.stringify(level), before);
});

test('同段后半报告不抹掉确定入場材料，首条件后的物品却不能用来初始化', () => {
  const level = makeLevel('<h1>描述</h1><p>城市里有普通房间。许多流浪者报告称旧桥变成了火海。</p><p>若警报响起，岛屿海上部分会出现。平台上会有木屋。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '城市');
  assert.equal(scope.selectionReason, 'session-choice');
  assert.equal(validateSourceScope(level, scope), true);
  assert.ok(!scope.sourceRefs.some((ref) => ref.text.startsWith('若警报')));
});

test('写作角色门拒绝未触发阶段、口述、来源假说和广告，完整知识没有删', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面贴白砖。</p><p>据说房间内有金色灯具。</p><p>水面可能被潮汐力控制。</p><p>当访客按下装置后，一切都变了。</p><p>新世界里悬挂一轮红月。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  const selected = selectSourceWritingUnits(result.writingUnits);
  assert.ok(selected.every(isSourceWritingUnitEligible));
  assert.doesNotMatch(selected.map(({ text }) => text).join(''), /金色灯具|潮汐力|红月/u);
  assert.ok(result.writingUnits.some(({ role }) => role === 'phase-knowledge'));
  assert.match(result.validationEntries.map(({ text }) => text).join(''), /金色灯具|潮汐力|红月/u);
});

test('最终拆句和合束可按同链转换恢复角色；未知短句不得猜为环境', () => {
  const units = [
    { id: 'a', entryIndex: 1, text: 'Level X墙壁贴白砖。地面是灰砖。', role: 'observation' },
    { id: 'b', entryIndex: 2, text: '以中心点为原点，有半径2km的屏障。屏障无法被破坏。', role: 'distance-knowledge' },
    { id: 'c', entryIndex: 3, text: '钟塔存在一轮红月。', role: 'phase-knowledge' },
  ];
  const transform = (text) => text.replace('Level X', '这里').replace('2km', '两公里').match(/[^。]+。?/gu);
  const mapped = mapSourceWritingUnits(units, transform);
  const bundle = matchSourceWritingUnits('这里墙壁贴白砖。屏障无法被破坏。', mapped);
  assert.equal(bundle.fullyCovered, true);
  assert.equal(bundle.eligible, true);
  assert.equal(bundle.observationOnly, false);
  assert.deepEqual(bundle.roles.sort(), ['distance-knowledge', 'observation']);
  assert.equal(matchSourceWritingUnits('钟塔存在一轮红月。', mapped).eligible, false);
  const unknown = matchSourceWritingUnits('墙壁变成了绿色。', mapped);
  assert.equal(unknown.fullyCovered, false);
  assert.equal(unknown.eligible, false);
  assert.deepEqual(unknown.roles, []);
});

test('相同派生子句仍保留不同父条件和来源角色，不被一个观察来源覆盖', () => {
  const units = [
    { id: 'a', entryIndex: 1, text: '屋顶有一盏灯。', role: 'observation' },
    { id: 'b', entryIndex: 2, text: '若触发新世界，屋顶有一盏灯。', role: 'phase-knowledge', conditions: '若触发新世界' },
  ];
  const result = matchSourceWritingUnits('屋顶有一盏灯。', units, { transform: (text) => text.split('，').at(-1) });
  assert.equal(result.fullyCovered, true);
  assert.equal(result.eligible, false);
  assert.ok(result.roles.includes('phase-knowledge'));
  assert.equal(result.units.find(({ role }) => role === 'phase-knowledge').conditions, '若触发新世界');
});

test('完整验证原文保留记录/版权/旧案例，但当前规则独立于条件/阶段桶', () => {
  const level = makeLevel('<h1>描述</h1><p>庭院地面贴白砖。</p><p>庭院石砖不能破坏。</p><p>若警报响起，所有门必须关闭。</p><p>当访客按下装置后，一切都变了。</p><p>新世界的天空永远是红色的。</p><h1>探索日志</h1><p>我看见门自己开了。</p><h1>版权</h1><p>作者：虚构署名，仅用于测试。</p>');
  const before = JSON.stringify(level);
  const projected = projectSourceTurn(level, createInitialSourceScope(level));
  const view = buildSourceValidationView(projected);
  assert.equal(view.sourceEntries.length, level.loreSource.entries.length);
  assert.ok(view.sourceEntries.every((entry, index) => entry.text === level.loreSource.entries[index].text
    && entry.sourceRef.entryIndex === index && entry.sourceRef.text === entry.text));
  assert.ok(view.sourceEntries.some((entry) => /我看见/u.test(entry.text) && entry.archiveOnly));
  assert.ok(view.sourceEntries.some((entry) => /虚构署名/u.test(entry.text) && entry.archiveOnly));
  assert.match(view.currentRules.map(({ text }) => text).join(''), /石砖不能破坏/u);
  assert.doesNotMatch(view.currentRules.map(({ text }) => text).join(''), /警报|红色/u);
  assert.match(view.conditionalRules.map(({ text }) => text).join(''), /若警报/u);
  assert.match(view.phaseRules.map(({ text }) => text).join(''), /天空永远是红色/u);
  assert.equal(JSON.stringify(level), before);
});

test('宏观移动长target提取真实地点而非要求整句出现在原文', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面由白砖铺成，走廊连接其他房间。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '房间');
  const moved = settledSourceScope(level, scope, { authorized: true, target: '沿走廊确认另一侧空间' }, true);
  assert.equal(moved.location, '走廊');
  assert.equal(moved.selectionReason, 'settled-move');
  assert.equal(validateSourceScope(level, moved), true);
  assert.equal(settledSourceScope(level, scope, { authorized: true, target: '沿走廊确认另一侧空间' }, false).location, '房间');
});

test('宏观target不能从幻觉、未触发新阶段、口述准入或否定地点取得落点', () => {
  const level = makeLevel('<h1>描述</h1><p>庭院地面是石砖。</p><p>人员幻觉包括以下几种：</p><p>楼梯连接一个大厅。</p><h1>地标</h1><p>塔楼位于北部，塔楼内部只有铜板。不允许普通访客进入，仅能通过居民口述得知内部陈设。</p><h1>新阶段</h1><p>当访客按下装置后，一切都变了。</p><p>新世界里有海湾。</p><h1>常态</h1><p>走廊连接庭院。</p>');
  const scope = createInitialSourceScope(level);
  for (const target of ['沿楼梯走向大厅确认空间', '进入塔楼查看铜板', '走向海湾确认水色', '避开走廊']) {
    assert.equal(settledSourceScope(level, scope, { authorized: true, target }, true).location, scope.location, target);
  }
});

test('不同同名走廊不会只因目录顺序跨区，明确机房目标则更新区', () => {
  const level = makeLevel('<h1>描述</h1><h2>机房</h2><p>机房的走廊铺着金属板。</p><h2>前厅</h2><p>前厅是进入层级后最先到达的地方。前厅的走廊铺白砖。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.region, '前厅');
  const local = settledSourceScope(level, scope, { authorized: true, target: '沿走廊确认另一侧' }, true);
  assert.equal(local.region, '前厅');
  const destination = settledSourceScope(level, scope, { authorized: true, target: '从前厅走进机房检查环境' }, true);
  assert.equal(destination.region, '机房');
});

test('区域分布和例示动态只为知识，不在初始观察演出未结算变化', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白砖。</p><p>该结构用途难以解释：在某些区域，会有石柱从水中伸出；而在更开阔的区域，没有平台。光线从不规律角度射入。</p><p>声音会受到严重的干扰。例如，环境噪音突然减小，水波不再发出声音。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(result.observations.map(({ text }) => text).join(''), /石柱|突然减小|受到严重/u);
  assert.ok(result.knowledge.some(({ text, role }) => text.startsWith('在某些区域') && role === 'conditional-knowledge'));
  assert.ok(result.knowledge.some(({ text, role }) => text.includes('突然减小') && role === 'behavior-knowledge'));
  assert.ok(result.knowledge.some(({ text, role }) => text.includes('受到严重') && role === 'behavior-knowledge'));
  assert.ok(result.observations.some(({ text }) => text.startsWith('光线')));
  assert.match(result.validationEntries.map(({ text }) => text).join(''), /石柱|突然减小/u);
});

test('初始地点不取可能出现/未知猜想，某段确定先句仍可绑定真实局部', () => {
  const optional = makeLevel('<h1>描述</h1><p>树林有时会突然出现。</p><p>或许存在一座公园。</p>');
  assert.equal(createInitialSourceScope(optional).selectionReason, 'unbound');
  const mixed = makeLevel('<h1>描述</h1><p>庭院铺白色石砖。这些石砖可能由古代工匠制作。</p>');
  const scope = createInitialSourceScope(mixed);
  assert.equal(scope.location, '庭院');
  assert.equal(validateSourceScope(mixed, scope), true);
});

test('无法解释原因不抹掉可见确定属性；实际破坏/通行限制仍是规则', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白砖。</p><p>水面一直荡漾着轻微涟漪，但无法找到这些涟漪出现的原因。</p><p>屏障无法被破坏。</p><p>门不能打开。</p>');
  const result = projectSourceTurn(level, createInitialSourceScope(level));
  const visible = result.observations.find(({ text }) => text.includes('轻微涟漪'));
  assert.ok(visible);
  assert.equal(visible.epistemicQualifier.scope, 'cause-only');
  assert.ok(result.knowledge.some(({ role, text }) => role === 'known-rule' && text.includes('无法被破坏')));
  assert.ok(result.knowledge.some(({ role, text }) => role === 'known-rule' && text.includes('不能打开')));
});

test('确定沙漠等地形可程序落点；疑似实体/探查情报不冒充当下现场', () => {
  const level = makeLevel('<h1>描述</h1><p>这里是一片由蓝砂组成的纯蓝色沙漠，面积未知。</p><p>疑似存在一种潜于蓝砂下的未知实体。这种说法只是推测。</p><p>根据前两次得到的探查情报，钟楼每次都停在不同时间。</p>');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '沙漠');
  assert.equal(scope.selectionReason, 'session-choice');
  const result = projectSourceTurn(level, scope);
  assert.doesNotMatch(result.observations.map(({ text }) => text).join(''), /未知实体|钟楼/u);
  assert.ok(result.knowledge.some(({ text, role }) => text.includes('疑似') && role === 'uncertain-knowledge'));
  assert.ok(result.knowledge.some(({ text, role }) => text.includes('钟楼') && role === 'reported'));
});

test('远距数值不被距锚点的贪婪前缀吞掉，500米仓库及后句资源不是本轮现场', () => {
  for (const description of [
    '距离房间500米有一座仓库。其中的货架上放有三瓶杏仁水。',
    '距房间500米有一座仓库。其中的货架上放有三瓶杏仁水。',
    '距离房间500米的仓库。货架上放有三瓶杏仁水。',
    '500米外有一座仓库。货架上放有三瓶杏仁水。',
    '前方500米处有一座仓库。货架上放有三瓶杏仁水。',
  ]) {
    const level = makeLevel(`<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>${description}</p>`);
    const before = JSON.stringify(level);
    const projection = projectSourceTurn(level, createInitialSourceScope(level));
    assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /仓库|杏仁水/u, description);
    const distant = projection.knowledge.filter(({ text }) => /仓库|杏仁水/u.test(text));
    assert.ok(distant.length, description);
    assert.ok(distant.every((unit) => unit.role === 'distance-knowledge' && unit.distanceMeters === 500), description);
    assert.ok(distant.every((unit) => unit.remoteSubject === '仓库' && unit.distanceScopeReached === false), description);
    assert.ok(distant.every((unit) => unit.distanceSourceRef?.entryIndex === 1
      && description.includes(unit.distanceSourceRef.text.slice(unit.distanceSourceRef.charStart, unit.distanceSourceRef.charEnd))), description);
    assert.equal(JSON.stringify(level), before);
  }
});

test('半径2km屏障及后句保留两公里范围，0.5米近物与物体长度不变成遥远区域', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>以切入点为中心，被半径2km的透明屏障隔绝。该屏障不能被破坏。</p><p>距离房间0.5米有一只开放柜子。柜子上摆着洗发水。</p><p>一条长500米的走廊连着房间。</p>');
  const projection = projectSourceTurn(level, createInitialSourceScope(level));
  const boundary = projection.knowledge.filter(({ text }) => text.includes('屏障'));
  assert.ok(boundary.length);
  assert.ok(boundary.every((unit) => unit.distanceMeters === 2000 && unit.remoteSubject === '屏障'
    && unit.role === 'distance-knowledge' && unit.distanceScopeReached === false));
  const near = projection.observations.find(({ text }) => text.includes('0.5米'));
  assert.ok(near);
  assert.equal(near.distanceMeters, 0.5);
  assert.ok(!projection.knowledge.some(({ text, role }) => role === 'distance-knowledge' && /柜子|洗发水/u.test(text)));
  assert.ok(projection.observations.some(({ text, distanceMeters }) => text.includes('长500米') && distanceMeters === null));
});

test('远处对象不要求旧六种名词，未知远处物资也不能因对象名不认识而成为现场', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>距房间1.25公里有一间储藏室。货架上留有两盒饼干。</p><p>800米外留有一些补给。其中有一瓶水。</p>');
  const projection = projectSourceTurn(level, createInitialSourceScope(level));
  assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /储藏室|饼干|补给|一瓶水/u);
  assert.ok(projection.knowledge.some((unit) => unit.text.includes('储藏室')
    && unit.role === 'distance-knowledge' && unit.distanceMeters === 1250));
  assert.ok(projection.knowledge.some((unit) => unit.text.includes('补给')
    && unit.role === 'distance-knowledge' && unit.distanceMeters === 800));
});

test('只有真实授权移动到达同源仓库后资源才进入当地观察，观察和失败动作不切换scope', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>距离房间500米有一座仓库。货架上放有三瓶杏仁水。</p><p>如果打开密封柜，柜内才会出现两盒饼干。</p>');
  const scope = createInitialSourceScope(level);
  for (const [resolution, canRelocate] of [
    [{ authorized: true, target: '观察仓库' }, false],
    [{ authorized: false, target: '进入仓库' }, true],
  ]) {
    const unchanged = settledSourceScope(level, scope, resolution, canRelocate);
    assert.equal(unchanged.location, '房间');
    assert.doesNotMatch(projectSourceTurn(level, unchanged).observations.map(({ text }) => text).join(''), /杏仁水|饼干/u);
  }
  const arrived = settledSourceScope(level, scope, { authorized: true, target: '进入仓库', actionKind: 'traverse' }, true);
  assert.equal(arrived.location, '仓库');
  assert.equal(arrived.selectionReason, 'settled-move');
  const projection = projectSourceTurn(level, arrived);
  const available = projection.observations.filter(({ text }) => /仓库|杏仁水/u.test(text));
  assert.ok(available.some(({ text }) => text.includes('杏仁水')));
  assert.ok(available.every((unit) => unit.distanceScopeReached === true
    && unit.distanceMeters === 500 && unit.remoteSubject === '仓库'));
  assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /饼干|打开密封柜/u);
  assert.ok(projection.knowledge.some(({ text, role }) => text.includes('密封柜') && role === 'conditional-knowledge'));
});

test('结算到达一个仓库不靠通名解锁另一原段仓库，距离继承限于同一来源段落', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>距离房间500米有一座仓库。货架上放有三瓶杏仁水。</p><p>另一个仓库位于800米外。其中有两箱食物。</p><p>房间里的灯光是白色的。</p>');
  const scope = createInitialSourceScope(level);
  const arrived = settledSourceScope(level, scope, { authorized: true, target: '进入500米外的仓库' }, true);
  assert.equal(arrived.sourceRefs[0].entryIndex, 1);
  const projection = projectSourceTurn(level, arrived);
  assert.ok(projection.observations.some(({ text }) => text.includes('杏仁水')));
  assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /两箱食物/u);
  assert.ok(projection.knowledge.some((unit) => unit.text.includes('食物')
    && unit.distanceMeters === 800 && unit.distanceScopeReached === false));
  assert.ok(projection.observations.some(({ text, distanceMeters }) => text.includes('灯光是白色') && distanceMeters === null));
});

test('同段距离只向后继承，同名远处对象的歧义不因通名移动而取得访问权限', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。500米外有一座仓库。货架上放有三瓶杏仁水。另一个仓库位于800米外。货架上放有两箱食物。</p>');
  const scope = createInitialSourceScope(level);
  const before = JSON.stringify(level);
  const initial = projectSourceTurn(level, scope);
  assert.ok(initial.observations.some(({ text, distanceMeters }) => text.includes('白色瓷砖') && distanceMeters === null));
  assert.doesNotMatch(initial.observations.map(({ text }) => text).join(''), /杏仁水|食物/u);
  const arrived = settledSourceScope(level, scope, { authorized: true, target: '进入仓库' }, true);
  const projected = projectSourceTurn(level, arrived);
  assert.doesNotMatch(projected.observations.map(({ text }) => text).join(''), /杏仁水|食物/u);
  assert.ok(projected.knowledge.filter(({ text }) => /杏仁水|食物/u.test(text))
    .every(({ distanceScopeReached }) => distanceScopeReached === false));
  const supplies = initial.knowledge.find(({ text }) => text.includes('两箱食物'));
  assert.equal(supplies.distanceMeters, 800);
  assert.equal(supplies.remoteSubject, '仓库');
  assert.equal(supplies.distanceSourceRef.text.slice(supplies.distanceSourceRef.charStart, supplies.distanceSourceRef.charEnd),
    '另一个仓库位于800米外。');
  assert.equal(JSON.stringify(level), before);
});

test('同名远处仓库的结算目标须消除来源歧义，明确800米不误选500米源段', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>500米外有一座仓库。货架上放有三瓶杏仁水。</p><p>800米外有另一座仓库。货架上放有两箱食物。</p>');
  const scope = createInitialSourceScope(level);
  const ambiguous = settledSourceScope(level, scope, { authorized: true, target: '进入仓库' }, true);
  assert.deepEqual(ambiguous, scope);
  const absent = settledSourceScope(level, scope, { authorized: true, target: '进入999米外的仓库' }, true);
  assert.deepEqual(absent, scope);
  const arrived = settledSourceScope(level, scope, { authorized: true, target: '进入800米外的仓库' }, true);
  assert.equal(arrived.sourceRefs[0].entryIndex, 2);
  assert.equal(validateSourceScope(level, arrived), true);
  const projection = projectSourceTurn(level, arrived);
  assert.ok(projection.observations.some(({ text, distanceMeters, distanceScopeReached }) => text.includes('两箱食物')
    && distanceMeters === 800 && distanceScopeReached === true));
  assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /杏仁水/u);
});

test('同一原段中的两个同名仓库也按结算距离和精确源句绑定，而非同时解锁', () => {
  const level = makeLevel('<h1>描述</h1><p>房间地面铺白色瓷砖。</p><p>500米外有一座仓库。货架上放有三瓶杏仁水。800米外有另一座仓库。货架上放有两箱食物。</p>');
  const scope = createInitialSourceScope(level);
  assert.deepEqual(settledSourceScope(level, scope, { authorized: true, target: '进入仓库' }, true), scope);
  const arrived = settledSourceScope(level, scope, { authorized: true, target: '进入800米外的仓库' }, true);
  assert.equal(arrived.location, '仓库');
  assert.equal(validateSourceScope(level, arrived), true);
  const projection = projectSourceTurn(level, arrived);
  assert.ok(projection.observations.some(({ text, distanceScopeReached }) => text.includes('两箱食物') && distanceScopeReached));
  assert.doesNotMatch(projection.observations.map(({ text }) => text).join(''), /杏仁水/u);
  assert.equal(arrived.distanceSourceRef.text.slice(arrived.distanceSourceRef.charStart, arrived.distanceSourceRef.charEnd),
    '800米外有另一座仓库。');
  assert.equal(validateSourceScope(level, { ...arrived, distanceSourceRef: { ...arrived.distanceSourceRef, measurementStart: 99999 } }), false);
});
