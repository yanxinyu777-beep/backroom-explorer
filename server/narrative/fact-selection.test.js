import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseNarrativeFacts } from './fact-selection.js';
import { areRuntimeFactsSemanticallyDuplicate } from '../runtime-fact-contract.js';

test('再次观察优先同源未提供素材，旧约束仍可选且原始证据不变', () => {
  const facts = ['墙面铺白瓷砖。', '地面有通向水底的阶梯。'];
  const limits = { count: 1, chars: 1000 };
  const prior = chooseNarrativeFacts(facts, '', limits).facts[0];
  const fresh = chooseNarrativeFacts(facts, '', limits, { isPreviouslyProvided: (fact) => fact === prior });
  assert.equal(fresh.facts[0], facts.find((fact) => fact !== prior));
  assert.equal(facts.length, 2);
  assert.equal(chooseNarrativeFacts([facts[0]], '', limits, { isPreviouslyProvided: () => true }).facts[0], facts[0]);
});

test('相似字面不能合并不同条件、否定和数量', () => {
  for (const [a, b] of [
    ['白色铁门在警铃停止之后才会自动打开。', '白色铁门在警铃停止之前不会自动打开。'],
    ['收银机旁边摆放着2台读取物品信息的扫描器。', '收银机旁边摆放着3台读取物品信息的扫描器。'],
  ]) {
    assert.equal(areRuntimeFactsSemanticallyDuplicate(a, b), false);
    assert.equal(chooseNarrativeFacts([a, b]).facts.length, 2);
  }
});

test('取材兼顾物件和规则，不因免费/结算排在后面而丢掉', () => {
  const candidates = ['入口门厅里有一台读取物品信息的扫描器。', '门厅内放着扫描器。', '门厅内放着扫描器。', '商品虽然免费，离开前仍必须完成结算。', '灰色墙壁上透着冷光。'];
  const selected = chooseNarrativeFacts(candidates, '观察扫描器');
  assert.match(selected.facts.join(''), /免费.*结算/u);
  assert.ok(selected.audit.categories.includes('rule'));
  assert.ok(selected.audit.deduplicated < candidates.length);
  assert.ok(selected.audit.chars <= 1000);
});

test('同一属性的口号短句不重复挤占事实位置，条件规则仍保留', () => {
  const selected = chooseNarrativeFacts(['每件货物表面都有序列编号，柜台旁的读取器可以识别编号。', '所有物件都有编号，样样如此。', '此处一切，都拥有一个编号。', '货物免费，但离开前仍须结算。'], '观察柜台');
  assert.match(selected.facts.join(''), /须结算/u);
  assert.ok(selected.facts.length <= 3);
});

test('信息预算不剪断条件句，不能把代价或否定截掉', () => {
  const rule = '只有在结算完所有物品之后，门才会打开，否则门保持关闭。';
  const selected = chooseNarrativeFacts([rule, '入口有白色瓷砖。'], '观察门', { count: 10, chars: 20 });
  assert.ok(!selected.facts.some((fact) => fact.includes('只有')));
});
