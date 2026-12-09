import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAssertionClauses, findComparisonScopeRanges, isWithinComparisonScope,
  findDeniedCapabilityComplementRanges, isWithinDeniedCapabilityComplement } from './assertion-scope.js';

test('共用 clause 保留原文 UTF16 位置，不把逗号前否定接到后一个宾语', () => {
  const text = '😀墙没有裂纹，像旧物件。台面有瓶子,门外无声；我没动\n灯还亮着';
  const clauses = splitAssertionClauses(text);
  assert.deepEqual(clauses.map(({ text }) => text), ['😀墙没有裂纹', '像旧物件', '台面有瓶子', '门外无声', '我没动', '灯还亮着']);
  for (const clause of clauses) assert.equal(text.slice(clause.start, clause.end), clause.text);
  assert.equal(clauses[1].start, text.indexOf('像旧物件'));
});

test('开放时间场景比较只继承明确依赖续句，局部真实断言不被吞掉', () => {
  for (const text of [
    '凉意像深秋清晨里刚推开窗，正好有一阵风吹到脸上。',
    '水光如同午后刚走进院子，恰好有一片云遮住太阳。',
    '安静仿佛雨停的时候站在街口，正巧有一盏灯亮起来。',
  ]) {
    const ranges = findComparisonScopeRanges(text);
    assert.equal(ranges.length, 2, text);
    assert.ok(isWithinComparisonScope(ranges, text.indexOf('有'), text.length - 1), text);
    for (const range of ranges) assert.equal(text.slice(range.start, range.end), range.text);
    assert.equal(isWithinComparisonScope(ranges, 0, 1), false);
  }
  for (const text of ['光线像旧影院一样，墙角现在有风。',
    '凉意像清晨推开窗，但这里有风吹过。',
    '凉意像深秋清晨里刚推开窗，墙上有一盏灯。',
    '凉意像深秋清晨里刚推开窗，正好有风现在吹过。',
    '水面像玻璃，泛着白光。',
    '凉意像清晨里刚打开的窗，正好有风吹过。']) {
    const ranges = findComparisonScopeRanges(text);
    const comma = text.indexOf('，');
    assert.equal(ranges.length, 1, text);
    assert.equal(isWithinComparisonScope(ranges, comma + 1, text.length - 1), false, text);
  }
});

test('否定能力补语只界定候选范围，转折与随后真实动作不被否定吞掉', () => {
  for (const text of ['也帮不了我走出这间屋子', '无法帮助我走到门口',
    '这些东西没法让我走进房间', '这不能使我走到门口']) {
    const start = text.indexOf('走');
    assert.equal(isWithinDeniedCapabilityComplement(text, start, text.length), true, text);
    const ranges = findDeniedCapabilityComplementRanges(text);
    assert.ok(ranges.length > 0);
    for (const range of ranges) assert.equal(text.slice(range.start, range.end), range.text);
  }
  for (const separator of ['但我', '然而我', '接着我', '随后我', '接着', '然后我']) {
    const text = `这帮不了我走到门口${separator}退回原处`;
    assert.equal(isWithinDeniedCapabilityComplement(text, text.indexOf('走到'), text.indexOf('门口') + 2), true, text);
    assert.equal(isWithinDeniedCapabilityComplement(text, text.indexOf('退回'), text.length), false, text);
  }
  for (const text of ['我走出这间屋子', '我不拿东西就走到门口', '我拿起瓶子但帮不了别人']) {
    assert.equal(findDeniedCapabilityComplementRanges(text).length, 0, text);
  }
});
