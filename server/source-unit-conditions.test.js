import test from 'node:test';
import assert from 'node:assert/strict';
import { hasNoActivationPrerequisites } from './source-unit-conditions.js';

test('只有省略、undefined、null或真正空数组表示没有activation前置条件', () => {
  for (const unit of [{}, { activationRefs: undefined }, { activationRefs: null }, { activationRefs: [] },
    { activationRefs: Object.freeze([]) }, Object.create(null)]) assert.equal(hasNoActivationPrerequisites(unit), true);
  for (const activationRefs of [{}, { requires: '开灯' }, { satisfied: true },
    { requires: '开灯', satisfied: true }, ['开灯'], '', '开灯', false, true, 0, 1, NaN, new Set(), new Map()]) {
    assert.equal(hasNoActivationPrerequisites({ activationRefs }), false, String(activationRefs));
  }
  for (const unit of [null, undefined, false, 0, '', []]) assert.equal(hasNoActivationPrerequisites(unit), false);
});

test('length为0但附带额外属性或非普通Array原型的数组也不能伪装成空前置条件', () => {
  const named = Object.assign([], { requires: '开灯' });
  const hidden = []; Object.defineProperty(hidden, 'requires', { value: '开灯' });
  const symbolic = []; symbolic[Symbol('requires')] = '开灯';
  const inherited = Object.setPrototypeOf([], { requires: '开灯' });
  class Derived extends Array {}
  for (const activationRefs of [named, hidden, symbolic, inherited, new Derived()]) {
    assert.equal(hasNoActivationPrerequisites({ activationRefs }), false);
  }
});

test('activation getter不执行，继承前置条件也不能因own字段缺失而变无条件', () => {
  let reads = 0;
  const unit = {};
  Object.defineProperty(unit, 'activationRefs', { enumerable: true,
    get() { reads++; throw new Error('must not execute'); } });
  const inherited = Object.create({ get activationRefs() { reads++; throw new Error('must not execute inherited getter'); } });
  assert.equal(hasNoActivationPrerequisites(unit), false);
  assert.equal(hasNoActivationPrerequisites(inherited), false);
  assert.equal(reads, 0);
});

test('helper不改写结构条件、来源或未知普通JSON元数据，不把satisfied当程序结算', () => {
  const unit = { activationRefs: { requires: ['开灯'], satisfied: true, unknownGate: { phase: 'after-switch' } },
    conditions: '只在开灯后', sourceRef: { entryIndex: 3, text: '完整原文' }, unknownQualifier: { belongsTo: 'another-room' } };
  const before = structuredClone(unit);
  assert.equal(hasNoActivationPrerequisites(unit), false);
  assert.deepEqual(unit, before);
  const empty = { activationRefs: [], unknownQualifier: { keep: true } };
  const descriptors = Object.getOwnPropertyDescriptors(empty);
  assert.equal(hasNoActivationPrerequisites(empty), true);
  assert.deepEqual(Object.getOwnPropertyDescriptors(empty), descriptors);
});
