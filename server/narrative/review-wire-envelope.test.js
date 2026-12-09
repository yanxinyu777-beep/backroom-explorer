import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { normalizeReviewWireEnvelope } from './review-wire-envelope.js';
import { createSourceSemanticReviewPlan, decodeSourceSemanticReview,
  createSourceSemanticReviewReceipt } from './source-semantic-review.js';

const finding = (extra = {}) => ({ kind: 'fact', sentence: 'T1', related: '',
  reason: '这是精确句号上的否定诊断夹具，不是对真实正文质量的认证。', ...extra });
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
function cardFixture(personalMemories = []) {
  const fact = '墙面始终覆有一层薄水雾。';
  return { action: '原地观察墙面', result: '看清墙面',
    protagonist: { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text: fact }],
      writingUnits: [{ id: 'wall', role: 'observation', text: fact, originalText: fact,
        sourceRef: { entryIndex: 0, text: fact, charStart: 0, charEnd: fact.length } }] } };
}

test('稠密纯数组复制包装为issues，原数组、原因、句号与可选来源元数据不变', () => {
  const raw = [finding({ sourceIds: ['S1'] }), finding({ kind: 'action', sentence: 2 })];
  const before = structuredClone(raw); const normalized = normalizeReviewWireEnvelope(raw);
  assert.deepEqual(raw, before); assert.notEqual(normalized.response.issues, raw);
  assert.equal(Array.isArray(normalized.response), false);
  assert.deepEqual(normalized.response.issues, raw.map(item => ({ ...item, related: null })));
  assert.deepEqual(normalized.normalizations, [
    { field: 'response', disposition: 'wrapped-bare-issues-array', from: 'array', to: 'object-with-issues' },
    { field: 'issues[0].related', disposition: 'empty-single-related-as-null', from: '', to: null },
    { field: 'issues[1].related', disposition: 'empty-single-related-as-null', from: '', to: null },
  ]);
  assert.deepEqual(normalized.protocolHolds, []);
  assert.equal(Object.hasOwn(normalized.response, 'memory'), false);
});

test('空纯数组可包装，但不增加通过结论、文学认证或memory字段', () => {
  const normalized = normalizeReviewWireEnvelope([]);
  assert.deepEqual(normalized.response, { issues: [] });
  assert.equal(normalized.normalizations.length, 1);
  assert.deepEqual(normalized.protocolHolds, []);
});

test('仅四种单句的精确空字符串归为null，null与缺失related不强加字段', () => {
  for (const kind of ['fact', 'action', 'state', 'grammar']) {
    const raw = { issues: [finding({ kind })] };
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response.issues[0].related, null);
    assert.equal(raw.issues[0].related, '');
    assert.equal(normalized.normalizations.length, 1);
  }
  const absent = finding(); delete absent.related;
  const raw = { issues: [absent, finding({ related: null })] };
  const normalized = normalizeReviewWireEnvelope(raw);
  assert.equal(Object.hasOwn(normalized.response.issues[0], 'related'), false);
  assert.equal(normalized.response.issues[1].related, null);
  assert.deepEqual(normalized.normalizations, []);
});

test('关系缺少另一精确T号不能猜，其他kind及所有非空related值原样保留', () => {
  for (const kind of ['repeat', 'link', 'unknown', '', null]) {
    const raw = { issues: [finding({ kind })] };
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response.issues[0].related, '');
    assert.deepEqual(normalized.normalizations, []);
  }
  for (const related of [' ', 'null', 'T2', 'P2', 2, 0, false, [], {}]) {
    const raw = { issues: [finding({ related })] };
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response.issues[0].related, related);
    assert.deepEqual(normalized.normalizations, []);
  }
  const plan = createSourceSemanticReviewPlan(cardFixture(), '墙面覆着薄水雾。墙面并不干燥。');
  for (const related of ['', null, undefined]) {
    const raw = { issues: [finding({ kind: 'repeat', sentence: 'T2', related })] };
    assert.equal(decodeSourceSemanticReview(plan, normalizeReviewWireEnvelope(raw).response).protocolValid, false);
  }
});

test('有效关系双T及未知项/未知字段不删改，不因格式适配授予来源或行动', () => {
  const unknownItem = { kind: 'other', sentence: 'P1', related: '', metadata: { denial: true } };
  const raw = { issues: [finding({ extra: '不得丢掉的字段' }),
    finding({ kind: 'link', sentence: 'T2', related: 'T1' }), unknownItem, null, 'bad-item', []],
  errors: [{ reason: '未知容器中的非空诊断也不能删' }], memory: 'M1' };
  const before = structuredClone(raw); const normalized = normalizeReviewWireEnvelope(raw);
  assert.deepEqual(raw, before);
  assert.equal(normalized.response.issues[0].extra, raw.issues[0].extra);
  assert.equal(normalized.response.issues[1].related, 'T1');
  assert.equal(normalized.response.issues[2], unknownItem);
  assert.deepEqual(normalized.response.issues.slice(3), [null, 'bad-item', []]);
  assert.deepEqual(normalized.response.errors, raw.errors);
  assert.equal(normalized.response.memory, 'M1');
  assert.equal(normalized.normalizations.length, 1);
});

test('裸数组任何额外own属性含空值、非枚举、symbol均拒绝包装并hold', () => {
  const variants = [
    raw => { raw.metadata = ''; },
    raw => { raw.metadata = []; },
    raw => { raw.metadata = null; },
    raw => { raw['-1'] = finding(); },
    raw => { raw['01'] = undefined; },
    raw => { raw[Symbol('uninspected')] = []; },
    raw => { Object.defineProperty(raw, 'hidden', { value: '', enumerable: false }); },
  ];
  for (const mutate of variants) {
    const raw = [finding()]; mutate(raw);
    const before = Object.getOwnPropertyDescriptors(raw);
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response, raw);
    assert.deepEqual(Object.getOwnPropertyDescriptors(raw), before);
    assert.deepEqual(normalized.normalizations, []);
    assert.deepEqual(normalized.protocolHolds, ['uninspected_bare_array_envelope']);
    assert.equal(raw[0].related, '');
  }
});

test('稀疏、索引accessor及自定义原型数组不读值、不猜缺项、不包装', () => {
  let reads = 0;
  const accessor = [];
  Object.defineProperty(accessor, '0', { enumerable: true, get() { reads++; return finding(); } });
  const sparse = [finding(), , finding()];
  const custom = [finding()]; Object.setPrototypeOf(custom, Object.create(Array.prototype));
  for (const raw of [sparse, accessor, custom]) {
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response, raw);
    assert.deepEqual(normalized.protocolHolds, ['uninspected_bare_array_envelope']);
    assert.deepEqual(normalized.normalizations, []);
  }
  assert.equal(reads, 0);
  assert.equal(Object.hasOwn(sparse, '1'), false);
});

test('issues内数组也不能用map丢掉额外属性或稀疏项', () => {
  for (const issues of [[finding()], [finding(), , finding()]]) {
    if (issues.length === 1) issues[Symbol('denial')] = '未检查的否定';
    const raw = { issues, memory: 'M1' };
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response, raw);
    assert.equal(normalized.response.memory, 'M1');
    assert.deepEqual(normalized.protocolHolds, ['uninspected_issues_array']);
    assert.deepEqual(normalized.normalizations, []);
    assert.equal(raw.issues[0].related, '');
  }
});

test('非空错误issues容器与缺字段不猜测修复，交核心拒绝并hold', () => {
  for (const raw of [null, undefined, '', '   ', {},
    { issues: finding() }, { issues: '非空但错误的诊断容器' }, { issues: 1 }, { issues: null }]) {
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response, raw);
    assert.deepEqual(normalized.normalizations, []);
    assert.deepEqual(normalized.protocolHolds, []);
  }
});

test('非空根字符串和非对象标量原样保留并hold，不猜JSON字符串或被空重试洗掉', () => {
  for (const raw of ['bad-response', '{"issues":[]}', '[]', 1, 0, false, true, NaN, 1n, Symbol('uninspected')]) {
    const normalized = normalizeReviewWireEnvelope(raw);
    assert.equal(normalized.response, raw);
    assert.deepEqual(normalized.normalizations, []);
    assert.deepEqual(normalized.protocolHolds, ['uninspected_review_wire_value']);
  }
});

test('不截断超容量诊断，容量与准确定位仍由现有核心校核', () => {
  const raw = Array.from({ length: 10 }, () => finding());
  const normalized = normalizeReviewWireEnvelope(raw);
  assert.equal(normalized.response.issues.length, 10);
  assert.equal(raw.every(item => item.related === ''), true);
  const plan = createSourceSemanticReviewPlan(cardFixture(), '墙面覆着薄水雾。');
  const decoded = decodeSourceSemanticReview(plan, normalized.response);
  assert.equal(decoded.protocolValid, false);
  assert.ok(decoded.rejected.includes('finding_capacity'));
});

test('复制保留冻结对象、非枚举与symbol元数据，不通过JSON往返删证据', () => {
  const symbol = Symbol('item-evidence');
  const item = finding();
  Object.defineProperty(item, 'hidden', { value: '完整保留', enumerable: false });
  item[symbol] = { denial: '完整保留' }; Object.freeze(item);
  const raw = { issues: Object.freeze([item]), memory: 'M1' };
  const envelopeSymbol = Symbol('envelope-evidence');
  Object.defineProperty(raw, 'hidden', { value: '顶层也保留', enumerable: false });
  raw[envelopeSymbol] = { denial: '顶层否定' }; Object.freeze(raw);
  const normalized = normalizeReviewWireEnvelope(raw);
  assert.equal(item.related, ''); assert.equal(normalized.response.issues[0].related, null);
  assert.equal(normalized.response.issues[0].hidden, item.hidden);
  assert.equal(normalized.response.issues[0][symbol], item[symbol]);
  assert.equal(normalized.response.hidden, raw.hidden);
  assert.equal(normalized.response[envelopeSymbol], raw[envelopeSymbol]);
  assert.equal(normalized.response.memory, 'M1');
});

test('纯格式适配幂等，无新增来源、句号、诊断或memory分类', () => {
  const once = normalizeReviewWireEnvelope([finding()]);
  const twice = normalizeReviewWireEnvelope(once.response);
  assert.deepEqual(twice.response, once.response);
  assert.deepEqual(twice.normalizations, []);
  assert.deepEqual(twice.protocolHolds, []);
  assert.deepEqual(Object.keys(twice.response), ['issues']);
});

test('已有M任务的裸数组准确否定仍保留，但不能补new/M或冒充分类完成', () => {
  const card = cardFixture([{ id: 'M1', text: '切入前我挤早高峰地铁，回到家先洗澡。' }]);
  const body = '墙面覆着薄水雾。\n\n我想起切入前挤早高峰地铁，回到家后先洗澡。\n\n我仍看着墙面的雾。';
  const plan = createSourceSemanticReviewPlan(card, body);
  assert.equal(plan.eligible, true); assert.equal(plan.characterMemory.known.length, 1);
  const raw = [finding()]; const normalized = normalizeReviewWireEnvelope(raw);
  assert.equal(Object.hasOwn(normalized.response, 'memory'), false);
  const decoded = decodeSourceSemanticReview(plan, normalized.response);
  assert.equal(decoded.protocolValid, false); assert.equal(decoded.issues.length, 1);
  assert.ok(decoded.rejected.includes('memory_choice'));
  assert.equal(decoded.memoryDecision, null);
  assert.equal(createSourceSemanticReviewReceipt(plan, decoded).reviewCompleted, false);
  const explicit = normalizeReviewWireEnvelope({ issues: raw, memory: 'M1' });
  const classified = decodeSourceSemanticReview(plan, explicit.response);
  assert.equal(classified.protocolValid, true); assert.equal(classified.memoryDecision.choice, 'M1');
  assert.equal(classified.issues.length, 1);
  assert.equal(raw[0].related, '');
});

test('v37原始06/09仅作离线格式投影，保留全部否定与原字节，不是新模型或文学验收', async () => {
  const directory = new URL('../../artifacts/text-validation/unified-findings-v37-20261024/', import.meta.url);
  const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory), 'utf8')).sceneCard;
  const body = (await readFile(new URL('best-narrative.txt', directory), 'utf8')).trim();
  const plan = createSourceSemanticReviewPlan(card, body);
  assert.equal(plan.eligible, true);
  for (const [file, count] of [['06-model_response.json', 2], ['09-model_response.json', 3]]) {
    const path = new URL(file, directory); const bytes = await readFile(path);
    const raw = JSON.parse(bytes.toString('utf8')).response;
    const before = structuredClone(raw); const normalized = normalizeReviewWireEnvelope(raw);
    assert.deepEqual(raw, before); assert.equal(sha(await readFile(path)), sha(bytes));
    assert.equal(normalized.response.issues.length, count);
    assert.equal(normalized.response.issues.every(item => item.related === null), true);
    assert.equal(normalized.normalizations.length, 3);
    assert.deepEqual(normalized.protocolHolds, []);
    assert.deepEqual(normalized.response.issues.map(({ kind, sentence, reason }) => ({ kind, sentence, reason })),
      (Array.isArray(raw) ? raw : raw.issues).map(({ kind, sentence, reason }) => ({ kind, sentence, reason })));
    const decoded = decodeSourceSemanticReview(plan, normalized.response);
    assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues.length, count);
    const receipt = createSourceSemanticReviewReceipt(plan, decoded);
    assert.equal(receipt.literaryAcceptance, false); assert.equal(receipt.factualProof, false);
    assert.ok(receipt.issues.length > 0); // Format completeness never resolves the actual diagnoses.
  }
});
