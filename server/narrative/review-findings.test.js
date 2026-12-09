import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { reviewSentenceSpans, decodeBoundReviewFindings, preserveBoundReviewFindings, REVIEW_FINDINGS_LIMIT } from './review-findings.js';
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const body = '墙面有薄雾。墙面并不干燥。\n\n我又觉得墙面是湿的。';
const plan = (text = body) => ({ narrative: text, spans: reviewSentenceSpans(text), eligible: true,
  binding: { narrativeSha256: sha(text) }, bindingSha256: sha('offline-binding'), sources: [{ id: 'S1' }] });
const finding = (extra = {}) => ({ kind: 'fact', sentence: 'T1', related: null,
  reason: '该句是一个绑定定位的否定夹具，不是实际来源判断。', ...extra });

test('三项必要字段与可选无赋权来源编号，单句与双句只用同一T注册表', () => {
  const input = [finding(), { kind: 'action', sentence: 2, reason: '这是另一类同号绑定问题，未增加任何新授权。' },
    finding({ kind: 'repeat', sentence: 3, related: 1, reason: '后句仍把墙面湿润作为新发现，没有新增证据与意义。' })];
  const before = JSON.stringify(input); const checked = decodeBoundReviewFindings(plan(), input);
  assert.equal(checked.protocolValid, true); assert.equal(checked.issues.length, 3);
  assert.equal(checked.issues[1].id, 'T2'); assert.deepEqual(checked.issues[0].sourceIds, []);
  assert.equal(checked.issues[2].first.original, '墙面有薄雾。');
  assert.equal(checked.issues[2].second.original, '我又觉得墙面是湿的。');
  assert.equal(checked.issues[2].first.paragraphSha256, sha(body.split('\n\n')[0]));
  assert.equal(JSON.stringify(input), before);
});

test('同段两句与跨段两句都精确绑定上下文，明确反向pair仅按文本顺序规范', () => {
  const checked = decodeBoundReviewFindings(plan(), [finding({ kind: 'repeat', sentence: 'T1', related: 'T2',
    reason: '同一段两句反复说明墙面湿润，没有新的认识。' })]);
  assert.equal(checked.protocolValid, true); const issue = checked.issues[0];
  assert.equal(issue.first.paragraph, issue.second.paragraph);
  assert.equal(issue.sentence, 'T2'); assert.equal(issue.related, 'T1');
  assert.ok(checked.normalizations.some(value => value.disposition === 'explicit-pair-text-order'));
  for (const span of [issue.first, issue.second]) assert.equal(body.slice(span.start, span.end), span.original);
});

test('同句多类型及同键多理由均保留否定，不因重复又请求模型或清空问题', () => {
  const checked = decodeBoundReviewFindings(plan(), [finding(), finding({ sentence: 1, reason: '还有另一条完整诊断原因，不能用去重丢掉它。' }),
    finding({ kind: 'state' })]);
  assert.equal(checked.protocolValid, true); assert.equal(checked.issues.length, 2);
  assert.equal(checked.issues[0].mergedReports, 1);
  assert.match(checked.issues[0].reason, /另一条完整诊断/u);
  assert.equal(checked.issues[1].kind, 'state');
});

test('非法T号、猜段号、未知字段/来源、单句夹带相关句与缺关系都不猜绑定', () => {
  for (const issue of [finding({ sentence: 0 }), finding({ sentence: '2' }), finding({ sentence: 'T01' }),
    finding({ sentence: 'P1' }), finding({ sentence: 'T999' }), finding({ sentence: 1.5 }),
    finding({ score: 100 }), finding({ sourceIds: ['S999'] }), finding({ sourceIds: ['S1', 'S1'] }),
    finding({ kind: 'unknown' }), finding({ related: 'T2' }), finding({ kind: 'repeat' }),
    finding({ kind: 'repeat', related: 'T1' })]) {
    assert.equal(decodeBoundReviewFindings(plan(), [issue]).protocolValid, false, JSON.stringify(issue));
  }
  assert.equal(decodeBoundReviewFindings(plan(), Array(REVIEW_FINDINGS_LIMIT + 1).fill(finding())).protocolValid, false);
  const broken = plan(); broken.spans[0].original = '伪造原句';
  assert.equal(decodeBoundReviewFindings(broken, []).protocolValid, false);
});

test('词句偏好不覆盖同句明确语病，带定位的真错仍保留', () => {
  const input = plan('我盼着能找到点充饥霪雨。');
  const checked = decodeBoundReviewFindings(input, [finding({ kind: 'grammar', reason: '“充饥霪雨”读起来有些生硬，不够顺畅。' }),
    finding({ kind: 'grammar', reason: '“霪雨”表示连绵的雨，不能表示充饥的食物。' })]);
  assert.equal(checked.protocolValid, true); assert.equal(checked.issues.length, 1); assert.equal(checked.suggestions.length, 1);
  assert.deepEqual(checked.protocolHolds, []);
});

test('同包合并前复核关系双端及父段SHA，篡改旧端点不能借顶层原句正确重新绑定', () => {
  const context = plan();
  const original = decodeBoundReviewFindings(context, [finding({ kind: 'repeat', related: 'T1', sentence: 'T2',
    reason: '同段后句把湿润状态再当新认识，没有新证据。' })]);
  const empty = decodeBoundReviewFindings(context, []);
  assert.equal(preserveBoundReviewFindings(context, empty, original.issues).issues.length, 1);
  for (const mutate of [issue => { issue.first.start++; }, issue => { issue.first.paragraphSha256 = 'forged'; },
    issue => { issue.second.originalSha256 = 'forged'; }, issue => { issue.paragraphStart++; }]) {
    const issue = structuredClone(original.issues[0]); mutate(issue);
    assert.equal(preserveBoundReviewFindings(context, empty, [issue]).protocolValid, false);
  }
});

test('单句错误related保持未完成，但不丢掉已确定T句和原始否定', () => {
  for (const related of ['S1', 'T2', ['T2'], { sentence: 'T2' }]) {
    const input = [finding({ related })]; const before = JSON.stringify(input);
    const decoded = decodeBoundReviewFindings(plan(), input);
    assert.equal(decoded.protocolValid, false);
    assert.equal(decoded.issues.length, 1);
    assert.equal(decoded.issues[0].original, '墙面有薄雾。');
    assert.equal(decoded.issues[0].reason, input[0].reason);
    assert.equal(decoded.issues[0].related, null, 'never guess the bad field into a relationship');
    assert.ok(decoded.issues[0].protocolErrors.includes('unexpected_related_sentence'));
    assert.ok(decoded.protocolHolds.includes('uninspected_single_related:T1'));
    assert.equal(JSON.stringify(input), before);
  }
});

test('所有非空未解析finding都有逐项hold，不猜缺失kind或未绑定T', () => {
  const variants = [
    { reason: '墙面异常光圈没有任何当前来源，应核对。' },
    finding({ kind: 'unsupported-kind' }), finding({ sentence: 'T999' }),
    finding({ reason: { message: '未解析的真实负面信息不能直接丢掉。' } }),
    finding({ reason: '无源' }), finding({ kind: 'repeat' }),
    finding({ kind: 'grammar', reason: '原句存在一个未能定位到原文的语病，不能将诊断抹去。' }),
    ['原句存在尚未检查的来源问题'], '原句存在尚未检查的来源问题',
  ];
  for (const item of variants) {
    const before = JSON.stringify(item); const decoded = decodeBoundReviewFindings(plan(), [item]);
    assert.equal(decoded.protocolValid, false);
    assert.equal(decoded.issues.length, 0); assert.equal(decoded.suggestions.length, 0);
    assert.ok(decoded.protocolHolds.some(hold => /^uninspected_finding:0:/u.test(hold)), JSON.stringify(item));
    assert.equal(JSON.stringify(item), before);
  }
  const decoded = decodeBoundReviewFindings(plan(), [variants[0], variants[1]]);
  assert.ok(decoded.protocolHolds.some(hold => hold.startsWith('uninspected_finding:1:')));
});

test('已绑定否定夹带未知非空字段仍保留原问题并hold，未知false不是空内容', () => {
  for (const extra of [{ warning: '未检查的额外负面结论' }, { passed: false }, { sourceIds: ['S999'] }]) {
    const decoded = decodeBoundReviewFindings(plan(), [finding(extra)]);
    assert.equal(decoded.protocolValid, false); assert.equal(decoded.issues.length, 1);
    assert.equal(decoded.issues[0].original, '墙面有薄雾。');
    assert.ok(decoded.protocolHolds.length, JSON.stringify(extra));
  }
});

test('真正空finding只有格式错误，不伪造未检查负面或语义硬错', () => {
  for (const item of [null, undefined, '', {}, []]) {
    const decoded = decodeBoundReviewFindings(plan(), [item]);
    assert.equal(decoded.protocolValid, false); assert.deepEqual(decoded.protocolHolds, []);
    assert.deepEqual(decoded.issues, []); assert.deepEqual(decoded.suggestions, []);
  }
});

test('未知非枚举或symbol诊断同样保持hold，不只检查可枚举JSON字段', () => {
  const hidden = finding(); Object.defineProperty(hidden, 'hidden', { value: '未检查的隐藏负面判断', enumerable: false });
  const symbolic = finding(); symbolic[Symbol('negative')] = { reason: '未检查的额外负面判断' };
  for (const item of [hidden, symbolic]) {
    const decoded = decodeBoundReviewFindings(plan(), [item]);
    assert.equal(decoded.protocolValid, false); assert.equal(decoded.issues.length, 1);
    assert.ok(decoded.protocolHolds.includes('uninspected_finding:0:issue_fields'));
  }
});

test('明确诊断目标与字段冲突时不误绑、不猜修号，其他准确负面继续保留', () => {
  const wrong = finding({ sentence: 3, reason: 'T1表述超出已知事实范围，不能当作已确认观察。', extra: { negative: '完整原始元数据' } });
  const correct = finding({ sentence: 'T2', reason: '根据T1，T2的断言缺少当前来源依据。' });
  const before = JSON.stringify(wrong); const checked = decodeBoundReviewFindings(plan(), [wrong, correct]);
  assert.equal(checked.protocolValid, false); assert.equal(checked.issues.length, 1); assert.equal(checked.issues[0].sentence, 'T2');
  assert.equal(checked.suggestions.length, 0); assert.ok(checked.rejected.includes('conflicting_explicit_target'));
  assert.ok(checked.protocolHolds.includes('uninspected_finding:0:conflicting_explicit_target'));
  assert.deepEqual(checked.unboundFindings[0].rawFinding, wrong);
  assert.deepEqual(checked.unboundFindings[0].targetConflict.conflicts.map(value => value.id), ['T1']);
  assert.equal(checked.unboundFindings[0].rawFinding.sentence, 3); assert.equal(JSON.stringify(wrong), before);
});

test('relation明确第三端点不猜成字段pair，context第三句不误判', () => {
  const correct = finding({ kind: 'repeat', sentence: 'T3', related: 'T1', reason: '根据T2，T1与T3表述重复，没有任何新的认识。' });
  assert.equal(decodeBoundReviewFindings(plan(), [correct]).protocolValid, true);
  const wrong = { ...correct, reason: 'T2和T3内容重复，没有增加任何新的认识。' };
  const checked = decodeBoundReviewFindings(plan(), [wrong]);
  assert.equal(checked.protocolValid, false); assert.deepEqual(checked.issues, []);
  assert.deepEqual(checked.unboundFindings[0].rawFinding, wrong);
});

test('conflict原文留存不执行额外getter，无法序列化时明确capture hold而非乐观绑定', () => {
  let calls = 0; const item = finding({ sentence: 'T3', reason: 'T1表述超出已知依据范围。' });
  Object.defineProperty(item, 'extra', { enumerable: true, get() { calls++; return 'uninspected'; } });
  const checked = decodeBoundReviewFindings(plan(), [item]);
  assert.equal(calls, 0); assert.equal(checked.protocolValid, false); assert.equal(checked.issues.length, 0);
  assert.equal(checked.unboundFindings[0].rawFinding.reason, item.reason);
  assert.equal(checked.unboundFindings[0].rawFindingCaptureError, true);
});

test('存在型语病、相互矛盾与多端定位同样保持unbound，另一准确诊断不丢', () => {
  const variants = [
    finding({ kind: 'grammar', sentence: 'T3', reason: 'T1存在语病，“墙面”前缺少谓语。' }),
    finding({ kind: 'link', sentence: 'T3', related: 'T1', reason: 'T1与T2相互矛盾，两个位置的状态不能并存。' }),
    finding({ kind: 'link', sentence: 'T3', related: 'T1', reason: '😀复核，问题在T1和T2，此处的关系必须重新核查。' }),
  ];
  for (const wrong of variants) {
    const correct = finding({ sentence: 'T2', reason: '该句的当前观察仍缺少完整来源依据。' });
    const checked = decodeBoundReviewFindings(plan(), [wrong, correct]);
    assert.equal(checked.protocolValid, false);
    assert.deepEqual(checked.issues.map(value => value.sentence), ['T2']);
    assert.deepEqual(checked.suggestions, []);
    assert.ok(checked.protocolHolds.includes('uninspected_finding:0:conflicting_explicit_target'));
    assert.deepEqual(checked.unboundFindings[0].rawFinding, wrong);
    for (const reference of checked.unboundFindings[0].targetConflict.explicitTargets) {
      assert.equal(wrong.reason.slice(reference.start, reference.end), reference.original);
    }
  }
});
