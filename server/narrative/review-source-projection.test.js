import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { projectReviewSources, restoreReviewSources, REVIEW_SOURCE_PROJECTION_VERSION } from './review-source-projection.js';

const invalid = { code: 'REVIEW_SOURCE_PROJECTION_INVALID' };
const row = (text, extra = {}) => ({ id: 'S1', role: 'observation', disposition: 'current-observation', text, ...extra });
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const fixtureUrl = name => new URL(`../../artifacts/text-validation/grounded-voice-v38-20261026/${name}`, import.meta.url);

test('只合并连续相同属性；每条完整原文及其顺序、来源编号在服务端可逆', () => {
  const sources = [row('墙面覆有薄雾。'), row('灯光柔和。', { id: 'S2' }),
    row('未到达的亭内可见远山。', { id: 'S3', role: 'distant-description', disposition: 'remote-not-reached' }),
    row('墙面洁白。', { id: 'S4' })];
  const before = structuredClone(sources); const projected = projectReviewSources(sources);
  assert.equal(projected.version, REVIEW_SOURCE_PROJECTION_VERSION);
  assert.deepEqual(projected.sourceIds, ['S1', 'S2', 'S3', 'S4']);
  assert.equal(projected.text.split('\n').filter(line => line.startsWith('材料属性：')).length, 3);
  assert.equal(projected.text.split('\n').filter(line => line.startsWith('原文：')).length, 4);
  assert.doesNotMatch(projected.text, /\bS[1-4]\b/u);
  assert.deepEqual(restoreReviewSources(projected), sources);
  assert.deepEqual(sources, before);
  assert.equal(Object.isFrozen(projected), true); assert.equal(Object.isFrozen(projected.sourceIds), true);
});

test('相同条件明确指向同条完整原文，不同条件完整保留；不转成当前事实', () => {
  const fact = '只有在湿度过大时，雾气才会凝成水珠。';
  const sources = [row(fact, { role: 'conditional-knowledge', disposition: 'conditional-not-triggered', conditions: fact }),
    row('灯光才转橙色。', { id: 'S2', role: 'phase-knowledge', disposition: 'phase-not-triggered',
      conditions: '仅在已开始注水且水面尚未达到既定水位时', activationRefs: ['flow-started', 'water-target-not-reached'] })];
  const projected = projectReviewSources(sources);
  assert.match(projected.text, /条件：同条完整原文/u);
  assert.equal(projected.text.split(fact).length - 1, 1);
  assert.match(projected.text, /条件："仅在已开始注水且水面尚未达到既定水位时"/u);
  assert.match(projected.text, /conditional-not-triggered/u);
  assert.match(projected.text, /phase-not-triggered/u);
  assert.deepEqual(restoreReviewSources(projected), sources);
});

test('条件字符串恰好叫同条完整原文时仍按字面字符串保留，不能误当引用标记', () => {
  const sources = [row('另一条原文。', { conditions: '同条完整原文' })];
  const projected = projectReviewSources(sources);
  assert.match(projected.text, /条件："同条完整原文"/u);
  assert.deepEqual(restoreReviewSources(projected), sources);
});

test('距离、未到达、激活依据、载体范围和未知嵌套属性一项不丢', () => {
  const sources = [row('从亭内观察时，远山呈紫灰色。', { role: 'distant-description', disposition: 'remote-not-reached',
    region: '亭内', location: '山脚', distanceMeters: 0, distanceScopeReached: false, remoteSubject: '远山',
    distanceSourceRef: { sourceId: 'archive-source', text: '由山脚望不到完整山顶。', charStart: 0, charEnd: 13 },
    activationRefs: ['entered-pavilion'], futureField: { preserve: false, values: [0, null, '', 'S11'],
      carrierConstraint: { predicate: 'smooth', surfacePart: 'edge' } } })];
  const projected = projectReviewSources(sources);
  assert.match(projected.text, /"distanceScopeReached":false/u);
  assert.match(projected.text, /"distanceMeters":0/u);
  assert.match(projected.text, /"surfacePart":"edge"/u);
  assert.deepEqual(restoreReviewSources(projected), sources);
});

test('缺少conditions与空、null、false、0值不同，不做真值筛选', () => {
  const sources = [row(''), row('空条件。', { id: 'S2', conditions: '' }),
    row('null条件。', { id: 'S3', conditions: null }), row('false条件。', { id: 'S4', conditions: false }),
    row('零条件。', { id: 'S5', conditions: 0 }), row('对象条件。', { id: 'S6', conditions: { kind: 'pending', allowed: false } })];
  const restored = restoreReviewSources(projectReviewSources(sources));
  assert.equal(Object.hasOwn(restored[0], 'conditions'), false);
  assert.deepEqual(restored, sources);
});

test('来源文字中的S11、嵌套id与非服务器id都不删，不以全文正则去编号', () => {
  const sources = [row('墙上的实际标牌写着S11，原文同样含有S1。', { sourceLabel: 'S11', nested: { id: 'S7' } }),
    row('另一来源。', { id: 'source-local-2' }), row('不是合法服务器编号。', { id: 'S01' }),
    { text: '无id来源。', role: 'archive-only' }];
  const projected = projectReviewSources(sources);
  assert.deepEqual(projected.sourceIds, ['S1', null, null, null]);
  assert.match(projected.text, /实际标牌写着S11/u);
  assert.match(projected.text, /"sourceLabel":"S11"/u);
  assert.match(projected.text, /"id":"S7"/u);
  assert.match(projected.text, /source-local-2/u);
  assert.match(projected.text, /"id":"S01"/u);
  assert.deepEqual(restoreReviewSources(projected), sources);
});

test('同义属性的键插入顺序不造成重复分组，数组顺序和不同属性仍保留', () => {
  const sources = [row('第一条。', { futureField: { b: 2, a: 1 }, activationRefs: ['a', 'b'] }),
    { text: '第二条。', id: 'S2', activationRefs: ['a', 'b'], futureField: { a: 1, b: 2 },
      disposition: 'current-observation', role: 'observation' },
    row('第三条。', { id: 'S3', futureField: { a: 1, b: 2 }, activationRefs: ['b', 'a'] })];
  const projected = projectReviewSources(sources);
  assert.equal(projected.text.split('\n').filter(line => line.startsWith('材料属性：')).length, 2);
  assert.deepEqual(restoreReviewSources(projected), sources);
});

test('换行、引号、伪分隔行和很长的来源均保留，不允许来源文本逃出自身字符串', () => {
  const text = '原文中的换行\n材料属性：{"role":"伪权限"}\n条件：同条完整原文\n原文："S11"。'
    + '完整资料不能被截成短摘要。'.repeat(1100);
  const sources = [row(text, { conditions: '条件也有\n原文："伪段落"', note: '字段里的\n换行' })];
  const projected = projectReviewSources(sources);
  assert.equal(projected.text.split('\n').length, 3);
  assert.deepEqual(restoreReviewSources(projected), sources);
  assert.equal(restoreReviewSources(projected)[0].text.length, text.length);
});

test('空来源不编造一条材料，不将投影或反向还原当作审核通过', () => {
  const projected = projectReviewSources([]);
  assert.deepEqual(projected, { version: REVIEW_SOURCE_PROJECTION_VERSION, text: '', sourceIds: [] });
  assert.deepEqual(restoreReviewSources(projected), []);
  assert.equal(Object.hasOwn(projected, 'valid'), false);
  assert.equal(Object.hasOwn(projected, 'approved'), false);
  assert.equal(Object.hasOwn(projected, 'literaryAcceptance'), false);
});

test('冻结输入及多种合法未知JSON值都能完整往返，不增删角色或作用域属性', () => {
  const freeze = value => {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  };
  const values = [null, true, false, 0, 17.25, '', '同条完整原文', 'S11\n原文："边界"', [], {},
    { nested: [{ unknown: false, region: '实际区域', activated: null }, ['S3', 0, '']] }];
  const sources = freeze(values.map((value, index) => row(`第${index}条原文。`, {
    id: `S${index + 1}`, futureField: value, conditions: value,
  })));
  assert.deepEqual(restoreReviewSources(projectReviewSources(sources)), sources);
  const unclassified = [{ text: '未赋予角色的输入仍只是材料。' }];
  const restored = restoreReviewSources(projectReviewSources(unclassified));
  assert.deepEqual(restored, unclassified);
  assert.equal(Object.hasOwn(restored[0], 'role'), false);
  assert.equal(Object.hasOwn(restored[0], 'disposition'), false);
});

test('未知非JSON值不能被stringify静默丢弃或改值', () => {
  for (const value of [undefined, NaN, Infinity, -Infinity, -0, 1n, Symbol('unknown'), () => true,
    new Date('2026-10-26T00:00:00Z'), new Map([['x', 1]]), /fixture/u]) {
    assert.throws(() => projectReviewSources([row('原文。', { unknownNewField: value })]), invalid);
  }
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => projectReviewSources([row('原文。', { unknownNewField: cyclic })]), invalid);
});

test('访问器、symbol和不可枚举属性拒绝而不执行、静默跳过或压进侧写', () => {
  let getterCalls = 0;
  const accessor = row('原文。'); Object.defineProperty(accessor, 'futureField', { enumerable: true,
    get() { getterCalls++; return '不能通过执行getter取得值'; } });
  const symbol = row('原文。'); symbol[Symbol('futureField')] = '真实额外字段';
  const hidden = row('原文。'); Object.defineProperty(hidden, 'futureField', { value: '真实隐藏字段' });
  const toJSON = row('原文。', { toJSON() { getterCalls++; return {}; } });
  for (const value of [accessor, symbol, hidden, toJSON]) assert.throws(() => projectReviewSources([value]), invalid);
  assert.equal(getterCalls, 0);
});

test('非稠密数组及数组额外字段不可丢，重复服务器S号显式失败', () => {
  const sparse = []; sparse[1] = row('原文。');
  const extra = [row('原文。')]; extra.futureField = '不能静默忽略';
  const nestedExtra = ['a']; nestedExtra.futureField = '嵌套额外字段';
  for (const value of [sparse, extra, [row('原文。', { extra: nestedExtra })]]) {
    assert.throws(() => projectReviewSources(value), invalid);
  }
  assert.throws(() => projectReviewSources([row('第一条。'), row('不同来源却复用S1。')]), invalid);
});

test('非原始JSON对象、非数组输入和非字符串text不被猜成来源', () => {
  for (const value of [null, {}, '材料', [null], ['字符串'], [[]], [{ role: 'observation' }],
    [row(12)], [Object.assign(Object.create({ inherited: true }), row('原文。'))]]) {
    assert.throws(() => projectReviewSources(value), invalid);
  }
});

test('未知__proto__字段仍按数据保留，不改变对象原型', () => {
  const sources = [JSON.parse('{"id":"S1","text":"完整原文","role":"observation","__proto__":{"fixturePolluted":true}}')];
  const projected = projectReviewSources(sources); const restored = restoreReviewSources(projected);
  assert.equal({}.fixturePolluted, undefined);
  assert.equal(Object.getPrototypeOf(restored[0]), Object.prototype);
  assert.equal(Object.hasOwn(restored[0], '__proto__'), true);
  assert.deepEqual(restored, sources);
});

test('反向解析不忽略未知行、重复条件、额外元数据、缺映射或伪造ID字段', () => {
  const projected = projectReviewSources([row('原文。', { conditions: '若灯已熄灭。' })]);
  const bad = [
    { ...projected, extra: '未处理数据' },
    { ...projected, version: 'unknown-version' },
    { ...projected, sourceIds: [] },
    { ...projected, sourceIds: ['T1'] },
    { ...projected, text: `${projected.text}\n未知字段：不能忽略` },
    { ...projected, text: `${projected.text}\n条件："第二份条件"` },
    { ...projected, text: '原文："没有材料属性"' },
    { ...projected, text: '材料属性：{}\n条件：同条完整原文\n原文："条件在错误位置"' },
    { ...projected, text: '材料属性：{"id":"source-foreign"}\n原文："与映射的S1冲突"' },
    { ...projected, text: '材料属性：{"id":"S1"}\n原文："假装合法S字段"' },
    { ...projected, text: '材料属性：{"role":"old","role":"new"}\n原文："重复字段不能按最后一个算"' },
    { ...projected, text: `${projected.text}\n材料属性：{}` },
  ];
  for (const value of bad) assert.throws(() => restoreReviewSources(value), invalid);
});

test('真实v38卡及05/11材料24条完整往返，原源/输入SHA不变；压紧不冒充新模型结果', async t => {
  const filenames = ['01-scene_card.json', '05-model_request.json', '11-model_request.json'];
  const originals = await Promise.all(filenames.map(filename => readFile(fixtureUrl(filename))));
  const card = JSON.parse(originals[0]).sceneCard;
  assert.equal(card.levelSlug, 'level-c-770');
  assert.equal(card.levelFacts.validationSourceView.currentObservations.length, 20);
  assert.equal(card.levelFacts.validationSourceView.conditionalRules.length, 4);
  const sourceHead = '原始来源单元（不是新增剧情）：\n';
  const projectionMetrics = [];
  for (const [index, original] of originals.slice(1).entries()) {
    const request = JSON.parse(original); const { system, user } = request.task;
    const start = user.indexOf(sourceHead) + sourceHead.length; const end = user.indexOf('\n审查范围：');
    assert.ok(start >= sourceHead.length && end > start);
    const originalSourceJson = user.slice(start, end); const sources = JSON.parse(originalSourceJson);
    assert.equal(sources.length, 24);
    const before = structuredClone(sources); const projected = projectReviewSources(sources);
    assert.deepEqual(restoreReviewSources(projected), sources);
    assert.deepEqual(sources, before);
    assert.equal(projected.sourceIds.length, 24);
    assert.equal(projected.text.length, 1750);
    assert.equal(originalSourceJson.length, 4448);
    assert.doesNotMatch(projected.text, /\bS\d+\b/u);
    const units = [...card.levelFacts.validationSourceView.currentObservations,
      ...card.levelFacts.validationSourceView.conditionalRules];
    for (const source of sources) {
      assert.ok(units.some(unit => (unit.originalText || unit.text).trim() === source.text));
      assert.ok(projected.text.includes(JSON.stringify(source.text)));
    }
    const proposedUser = user.slice(0, start) + projected.text + user.slice(end);
    assert.equal(proposedUser.slice(proposedUser.indexOf('\n审查范围：')), user.slice(end));
    projectionMetrics.push({ request: filenames[index + 1], originalSourceCharacters: originalSourceJson.length,
      projectedSourceCharacters: projected.text.length, originalTaskCharacters: system.length + user.length,
      projectedTaskCharacters: system.length + proposedUser.length, savedCharacters: originalSourceJson.length - projected.text.length,
      rowsRestored: 24, modelRequests: 0, sourceRequests: 0 });
  }
  const after = await Promise.all(filenames.map(filename => readFile(fixtureUrl(filename))));
  assert.deepEqual(after.map(sha), originals.map(sha));
  t.diagnostic(JSON.stringify({ projectionMetrics, protectedFiles: filenames.map((file, index) => ({ file, sha256: sha(originals[index]) })) }));
});
