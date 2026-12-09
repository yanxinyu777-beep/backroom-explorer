import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectExplicitFindingTargets } from './finding-targets.js';

test('actual GLM contradiction is an unbound diagnostic, never guessed from 8 to 6', () => {
  const reason = '原始资料仅提及墙面铺瓷砖且覆水雾，未提及地面铺瓷砖，T6表述超出已知事实范围';
  const inspected = inspectExplicitFindingTargets({ kind: 'fact', sentence: 8, reason });
  assert.equal(inspected.compatible, false); assert.deepEqual(inspected.declaredTargets, ['T8']);
  assert.deepEqual(inspected.conflicts.map(value => value.id), ['T6']); assert.equal(inspected.grantsRebinding, false);
  for (const target of inspected.explicitTargets) assert.equal(reason.slice(target.start, target.end), target.original);
});

test('single diagnostic targets match only their declared sentence, for every single kind', () => {
  for (const kind of ['fact', 'action', 'state', 'grammar']) {
    for (const reason of ['T3表述超出原始依据。', '错误位于T3。', 'T3中的“地面铺砖”缺少来源依据。', '“T3”的描述明显无依据。']) {
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T2', reason }).compatible, false, reason);
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 3, reason }).compatible, true, reason);
    }
  }
});

test('source context, comparison, quoted assertions, denial and hypotheses are not other diagnostic targets', () => {
  const reasons = ['根据T6的说明，T8表述超出依据。', '参照T6，T8的描写缺少来源依据。',
    'T6提供了场景背景，T8的断言无依据。', 'T6与T8相比有不同语气，T8表述超出依据。',
    '并非T6表述超出范围，而是此处的另一个问题。', 'T6表述并没有错误。', 'T6不是没有依据。',
    '假如T6表述超出范围才需要另审。', '若T6有误则另作处理，T8表述超出范围。',
    '原句引用“错误位于T6”几个字，不是诊断T6。', '不能说问题位于T6。', 'T8没有说T6表述超出范围。'];
  for (const reason of reasons) assert.equal(inspectExplicitFindingTargets({ kind: 'fact', sentence: 'T8', reason }).compatible, true, reason);
});

test('repeat/link diagnose their actual pair, not every background reference, and reject a third diagnosed end', () => {
  for (const kind of ['repeat', 'link']) {
    for (const reason of ['T6与T8内容重复，没有任何新的认识。', 'T8重复了T6已经说明的结论。', 'T8无法承接T6。',
      '根据T1，T8与T6的因果关系不成立。', 'T1提供背景，T6和T8表述重复。']) {
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T8', related: 'T6', reason }).compatible, true, reason);
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T6', related: 'T8', reason }).compatible, true, reason);
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T8', related: 'T5', reason }).compatible, false, reason);
    }
    for (const reason of ['T1、T6和T8内容重复。', 'T6与T8表述重复，T9的断言无依据。']) {
      assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T8', related: 'T6', reason }).compatible, false, reason);
    }
    assert.equal(inspectExplicitFindingTargets({ kind, sentence: 'T8', related: 'T6', reason: 'T1和T6并非矛盾，只是给此处提供背景。' }).compatible, true);
  }
});

test('explicit existing grammar defects and reciprocal contradictions still name their diagnostic targets', () => {
  for (const reason of ['T6存在语病，主谓搭配不当。', 'T6存在搭配错误。', 'T6的表述有明显语病。']) {
    assert.equal(inspectExplicitFindingTargets({ kind: 'grammar', sentence: 'T8', reason }).compatible, false, reason);
    assert.equal(inspectExplicitFindingTargets({ kind: 'grammar', sentence: 'T6', reason }).compatible, true, reason);
  }
  for (const reason of ['T6与T7相互矛盾。', 'T6和T7的描述彼此冲突。', 'T6与T7存在逻辑矛盾。']) {
    const mismatch = inspectExplicitFindingTargets({ kind: 'link', sentence: 'T8', related: 'T6', reason });
    assert.equal(mismatch.compatible, false, reason);
    assert.ok(mismatch.conflicts.some(value => value.id === 'T7'), reason);
    assert.equal(inspectExplicitFindingTargets({ kind: 'link', sentence: 'T7', related: 'T6', reason }).compatible, true, reason);
  }
});

test('an explicit assignment covers every listed diagnostic endpoint, not just its first T address', () => {
  for (const reason of ['问题在T6和T7。', '错误位于T6、T7以及T8。', '语病定位于T6与T7。']) {
    const inspected = inspectExplicitFindingTargets({ kind: 'link', sentence: 'T8', related: 'T6', reason });
    assert.equal(inspected.compatible, false, reason);
    assert.ok(inspected.conflicts.some(value => value.id === 'T7'), reason);
    assert.equal(inspected.grantsRebinding, false);
    for (const reference of inspected.explicitTargets) assert.equal(reason.slice(reference.start, reference.end), reference.original);
  }
  assert.equal(inspectExplicitFindingTargets({ kind: 'link', sentence: 'T7', related: 'T6',
    reason: '问题在T6和T7。' }).compatible, true);
});

test('new explicit predicates do not turn denied, reported or hypothetical defects into diagnoses', () => {
  for (const reason of ['并非T6存在语病，而是T8的原句缺少主语。',
    '如果T6存在语病才需要另审。', '根据T6的表述，T8存在搭配错误。',
    'T6并不存在语病。', 'T6与T7并不相互矛盾。',
    '原句引用“T6存在语病”，这不是对T6的诊断。',
    'T6存在语病的说法并不成立。', 'T6存在语病吗？']) {
    assert.equal(inspectExplicitFindingTargets({ kind: 'grammar', sentence: 'T8', reason }).compatible, true, reason);
  }
});
