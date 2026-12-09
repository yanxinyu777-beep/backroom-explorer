import test from 'node:test';
import assert from 'node:assert/strict';
import { findHistoricalPropertyModifierRanges } from './assertion-scope.js';
import { currentNarrativeText, projectNarrativeMemorySpans } from './memory-marker.js';

test('旧习惯修饰语返回精确UTF16范围，动作、头名词和独立当前属性不在范围内', () => {
  for (const modifier of ['往日里最容易积灰的', '以往经常发霉的', '从前常常褪色的']) {
    const value = `😀我摸那面${modifier}墙，此刻墙上有灰尘。`;
    const [range] = findHistoricalPropertyModifierRanges(value);
    assert.equal(range.start, value.indexOf(modifier));
    assert.equal(range.end, value.indexOf(modifier) + modifier.length);
    assert.equal(value.slice(range.start, range.end), modifier);
    assert.equal(range.kind, 'historical-property-modifier');
    assert.ok(range.start > value.indexOf('摸'));
    assert.ok(range.end <= value.indexOf('墙'));
    assert.equal(currentNarrativeText(value), '😀我摸那面墙，此刻墙上有灰尘。');
  }
});

test('不是明确过去习惯名词修饰就不扣任何文字，也不跨标点或当前返回词', () => {
  for (const value of ['往日里墙面很容易积灰。', '容易积灰的墙上有灰尘。',
    '此刻最容易积灰的墙面上有灰尘。', '往日里容易积灰，现在墙上有灰尘。',
    '往日里容易积灰如今有灰尘的墙。', '往日里容易积灰的话，我会打扫。',
    '往日里容易积灰的时候，我正在打扫。']) {
    assert.deepEqual(findHistoricalPropertyModifierRanges(value), [], value);
  }
});

test('引语、条件、推测和比较的作用域不被新的修饰语角色重分类', () => {
  for (const value of ['“往日里容易积灰的墙”。', '墙上写着：“往日里容易积灰的墙”。',
    '如果往日里容易积灰的墙此刻有灰尘，我会擦拭。',
    '假如灯灭，往日里容易积灰的墙上会有东西。',
    '据说往日里容易积灰的墙上有东西。', '我想象往日里容易积灰的墙。',
    '眼前的墙像往日里容易积灰的墙。', '“往日里容易积灰的墙。']) {
    assert.deepEqual(findHistoricalPropertyModifierRanges(value), [], value);
  }
  const value = '墙上写着：“往日里容易积灰的墙”。往日里容易积灰的地面，此刻是白色的。';
  assert.deepEqual(findHistoricalPropertyModifierRanges(value).map(range => range.start), [value.lastIndexOf('往日里')]);
});

test('真正个人往事保留原字节，不拆成额外修饰语槽，后续现在仍独立投影', () => {
  const past = '我想起切入前，在出租屋里，我摸过以往容易积灰的墙。';
  const present = '眼前的墙面是白色的。';
  const projection = projectNarrativeMemorySpans(past + present);
  assert.deepEqual(projection.past.map(span => span.text), [past]);
  assert.deepEqual(projection.historicalModifiers, []);
  assert.equal(currentNarrativeText(past + present), present);
});
