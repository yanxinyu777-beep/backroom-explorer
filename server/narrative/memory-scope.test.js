import test from 'node:test';
import assert from 'node:assert/strict';
import { projectNarrativeMemorySpans, currentNarrativeText, currentNarrativeClauses } from './memory-marker.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';

const exactSpans = (value, projection) => {
  for (const span of [...projection.past, ...projection.current]) {
    assert.equal(value.slice(span.start, span.end), span.text);
    assert.ok(span.start >= 0 && span.end > span.start && span.end <= value.length);
  }
  for (const past of projection.past) for (const current of projection.current) {
    assert.ok(past.end <= current.start || current.end <= past.start);
  }
};

test('过去的明确转述跨逗号保留完整，不把同事说的现在截成可入档残片', () => {
  for (const value of [
    '我想起切入前，同事说，现在趁热吃，别等饭凉了。',
    '我想起切入前，同事说现在趁热吃，别等饭凉了。',
    '我想起切入前，同事说：“现在趁热吃，别等饭凉了。”',
    '我想起切入前，母亲叮嘱我，现在趁热吃，别等饭凉了。',
    '我想起切入前，同事说：“母亲总说‘现在趁热吃’，我现在也这么想。”',
  ]) {
    const projected = projectNarrativeMemorySpans(value);
    exactSpans(value, projected);
    assert.deepEqual(projected.past.map(({ text }) => text), [value]);
    assert.equal(projected.current.length, 0);
    assert.equal(currentNarrativeText(value), '');
  }
});

test('句内现在的持物断言留在当前，不能跟随记忆成为入档免检区', () => {
  for (const cue of ['现在', '如今', '此刻', '眼下']) {
    const past = '我想起切入前，同事送过我一把美工刀。';
    const present = `那把刀${cue}就在我手里。`;
    const value = past + present;
    const projected = projectNarrativeMemorySpans(value);
    exactSpans(value, projected);
    assert.deepEqual(projected.past.map(({ text }) => text), [past]);
    assert.equal(currentNarrativeText(value), present);
    assert.ok(currentNarrativeClauses(value).some((clause) => clause.includes('就在我手里')));
    const evidence = extractCurrentVisualEvidence(value, { visualTerms: ['那把刀'], retainOriginal: true });
    assert.ok(evidence.some(({ text }) => text.includes(present.replace('。', ''))));
    assert.ok(evidence.every(({ originalText }) => value.includes(originalText)));
  }
});

test('过去人物说话结束后，当前动作和场景变化仍经动作与视觉检查', () => {
  const past = '我想起切入前，同事说，现在趁热吃，别等饭凉了。';
  const present = '我现在拿起一把美工刀。那扇门如今已经打开。';
  const value = past + present;
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.deepEqual(projected.past.map(({ text }) => text), [past]);
  assert.equal(currentNarrativeText(value), present);
  assert.ok(findNarrativeActionViolations(value, { actionKind: 'observe', canRelocate: false,
    activeItems: [], inventoryItems: [], capabilityIds: [] }).some(({ code }) => code === 'unchosen_pickup_action'));
  for (const photographicOnly of [false, true]) {
    const evidence = extractCurrentVisualEvidence(value, { photographicOnly }).map(({ text }) => text).join('；');
    assert.match(evidence, /那扇门如今已经打开/u);
    assert.doesNotMatch(evidence, /同事|饭凉/u);
  }
});

test('过去引语内部标点不切时态；闭引号之后无额外标点也能正确回来', () => {
  const past = '我想起切入前，同事说：“现在趁热吃，别等饭凉了。”';
  const present = '那扇门现在已经打开。';
  const value = past + present;
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.deepEqual(projected.past.map(({ text }) => text), [past]);
  assert.equal(currentNarrativeText(value), present);
  assert.match(extractCurrentVisualEvidence(value).map(({ text }) => text).join('；'), /门现在已经打开/u);
});

test('过去现在再过去得到两个独立past区间，不能合并跨过当前断言', () => {
  const first = '我想起切入前，下班的地铁总很挤。';
  const current = '现在我站在墙边。';
  const second = '我又想起现实里，母亲常在门边等我。';
  const value = first + current + second;
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.equal(projected.past.length, 2);
  assert.equal(projected.past[0].text, first);
  assert.ok(projected.past[1].text.includes('现实里'));
  assert.match(currentNarrativeText(value), /现在我站在墙边/u);
});

test('UTF16位置精确，段内合并、换段不合并，原文及引语一字不改', () => {
  const first = '我想起切入前，同事说：“现在吃吧。”';
  const second = '小时候，我会等母亲下班。';
  const value = `  灯还亮着。\r\n\r\n  ${first}  \r\n\r\n${second}\r\n\r\n🙂现在墙上有一面镜子。`;
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.deepEqual(projected.past.map(({ text }) => text), [first, second]);
  assert.notEqual(projected.past[0].paragraphIndex, projected.past[1].paragraphIndex);
  assert.equal(projected.past[0].start, value.indexOf(first));
  assert.equal(projected.past[1].end, value.indexOf(second) + second.length);
  assert.match(currentNarrativeText(value), /🙂现在墙上有一面镜子/u);
});

test('无法闭合的引语或同子句来回切换，不允许整个段落获得过去免检', () => {
  for (const value of ['我想起切入前，同事说：“现在趁热吃。那把刀现在就在我手里。',
    '我想起切入前的公司但现在门已经打开。']) {
    const projected = projectNarrativeMemorySpans(value);
    exactSpans(value, projected);
    assert.equal(projected.past.length, 0);
    assert.ok(projected.ambiguous.length > 0);
    assert.ok(currentNarrativeText(value).includes('现在'));
  }
});

test('当前墙面引文中的切入前或想起，不会制造人物往事豁免', () => {
  const value = '墙上写着：“切入前我想起那间办公室。”那扇门现在打开了。';
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.equal(projected.past.length, 0);
  assert.equal(currentNarrativeText(value), value);
});

test('明确收起回忆是返回当前，不被回忆这个词再次打开过去区间', () => {
  const value = '我想起家里的地毯。\n\n我把这份回忆压回心里，继续看着自动售货机。';
  const projected = projectNarrativeMemorySpans(value);
  exactSpans(value, projected);
  assert.equal(projected.past.length, 1);
  assert.match(currentNarrativeText(value), /自动售货机/u);
  assert.match(extractCurrentVisualEvidence(value).map(({ text }) => text).join('；'), /自动售货机/u);
});
