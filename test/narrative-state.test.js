import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEBT_TYPES,
  WOUND_TYPES,
  createDebt,
  advanceDebts,
  checkDueDebts,
  resolveDebt,
  createWound,
  advanceWounds,
  checkSevereWounds,
  calculateMobility,
  healWound,
  advanceNarrativeState,
  narrativeStateToConstraints,
  extractNarrativeElements,
  INITIAL_NARRATIVE_STATE,
} from '../server/narrative-state.js';

// ==================== 债务系统测试 ====================

test('createDebt 创建债务', () => {
  const debt = createDebt('PROMISE', '我会回来找你');

  assert.equal(debt.type, 'PROMISE');
  assert.equal(debt.description, '我会回来找你');
  assert.equal(debt.severity, 'medium');
  assert.ok(debt.ttl > 0);
  assert.ok(debt.createdAt);
});

test('advanceDebts 推进债务', () => {
  const debts = [
    createDebt('PROMISE', '承诺1', { ttl: 3 }),
    createDebt('BARGAIN', '交换2', { ttl: 2 }),
  ];

  const advanced = advanceDebts(debts);

  assert.equal(advanced.length, 2);
  assert.equal(advanced[0].ttl, 2);
  assert.equal(advanced[1].ttl, 1);
});

test('advanceDebts 移除过期债务', () => {
  const debts = [
    createDebt('PROMISE', '承诺1', { ttl: 1 }),
  ];

  const advanced = advanceDebts(debts);
  assert.equal(advanced.length, 0);
});

test('checkDueDebts 检测到期债务', () => {
  const debts = [
    createDebt('PROMISE', '承诺1', { ttl: 5 }),
    createDebt('BARGAIN', '交换2', { ttl: 2 }), // 到期
    createDebt('STOLEN', '盗取3', { ttl: 1 }),  // 到期
  ];

  const due = checkDueDebts(debts);

  assert.equal(due.length, 2);
  assert.ok(due.some(d => d.description === '交换2'));
  assert.ok(due.some(d => d.description === '盗取3'));
});

test('resolveDebt 移除已兑现债务', () => {
  const debt1 = createDebt('PROMISE', '承诺1');
  const debt2 = createDebt('BARGAIN', '交换2');
  const debts = [debt1, debt2];

  const resolved = resolveDebt(debts, debt1);

  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].description, '交换2');
});

test('advanceDebts 添加新债务', () => {
  const debts = [createDebt('PROMISE', '承诺1')];
  const newDebt = createDebt('BARGAIN', '新交换');

  const advanced = advanceDebts(debts, newDebt);

  assert.equal(advanced.length, 2);
  assert.ok(advanced.some(d => d.description === '新交换'));
});

test('advanceDebts 最多保留5个债务', () => {
  const debts = [
    createDebt('PROMISE', '1', { ttl: 10 }),
    createDebt('PROMISE', '2', { ttl: 10 }),
    createDebt('PROMISE', '3', { ttl: 10 }),
    createDebt('PROMISE', '4', { ttl: 10 }),
    createDebt('PROMISE', '5', { ttl: 10 }),
  ];

  const newDebt = createDebt('PROMISE', '6', { ttl: 10 });
  const advanced = advanceDebts(debts, newDebt);

  assert.equal(advanced.length, 5);
  assert.ok(!advanced.some(d => d.description === '1')); // 最早的被移除
  assert.ok(advanced.some(d => d.description === '6'));
});

// ==================== 伤害系统测试 ====================

test('createWound 创建伤害', () => {
  const wound = createWound('PHYSICAL', '右腿擦伤');

  assert.equal(wound.type, 'PHYSICAL');
  assert.equal(wound.description, '右腿擦伤');
  assert.equal(wound.severity, 'high');
  assert.equal(wound.intensity, 100);
  assert.ok(wound.decay > 0);
  assert.ok(wound.createdAt);
});

test('advanceWounds 推进伤害衰减', () => {
  const wounds = [
    createWound('PHYSICAL', '擦伤', { intensity: 50, decay: 5 }),
    createWound('EXHAUSTION', '疲劳', { intensity: 30, decay: 2 }),
  ];

  const advanced = advanceWounds(wounds);

  assert.equal(advanced.length, 2);
  assert.equal(advanced[0].intensity, 45); // 50 - 5
  assert.equal(advanced[1].intensity, 28); // 30 - 2
});

test('advanceWounds 移除已痊愈伤害', () => {
  const wounds = [
    createWound('PHYSICAL', '轻微擦伤', { intensity: 3, decay: 5 }),
  ];

  const advanced = advanceWounds(wounds);

  assert.equal(advanced.length, 0); // intensity 降到0，移除
});

test('checkSevereWounds 检测严重伤害', () => {
  const wounds = [
    createWound('PHYSICAL', '轻伤', { intensity: 30 }),
    createWound('INFECTION', '感染', { intensity: 70 }), // 严重
    createWound('POISONED', '中毒', { intensity: 80 }),  // 严重
  ];

  const severe = checkSevereWounds(wounds);

  assert.equal(severe.length, 2);
  assert.ok(severe.some(w => w.description === '感染'));
  assert.ok(severe.some(w => w.description === '中毒'));
});

test('calculateMobility 计算行动能力', () => {
  // 无伤害
  assert.equal(calculateMobility([]), 100);

  // 轻微伤害
  const lightWounds = [
    createWound('PHYSICAL', '擦伤', { intensity: 20, severity: 'low' }),
  ];
  const lightMobility = calculateMobility(lightWounds);
  assert.ok(lightMobility > 90);

  // 严重伤害
  const severeWounds = [
    createWound('PHYSICAL', '骨折', { intensity: 80, severity: 'high' }),
  ];
  const severeMobility = calculateMobility(severeWounds);
  assert.ok(severeMobility < 50);

  // 多重伤害
  const multipleWounds = [
    createWound('PHYSICAL', '擦伤', { intensity: 40, severity: 'medium' }),
    createWound('EXHAUSTION', '疲劳', { intensity: 60, severity: 'medium' }),
  ];
  const multipleMobility = calculateMobility(multipleWounds);
  assert.ok(multipleMobility < 100);
  assert.ok(multipleMobility > 0);
});

test('healWound 治疗伤害', () => {
  const wound1 = createWound('PHYSICAL', '伤口', { intensity: 80 });
  const wound2 = createWound('EXHAUSTION', '疲劳', { intensity: 50 });
  const wounds = [wound1, wound2];

  const healed = healWound(wounds, wound1, 30);

  assert.equal(healed[0].intensity, 50); // 80 - 30
  assert.equal(healed[1].intensity, 50); // 未改变
});

test('advanceWounds 添加新伤害', () => {
  const wounds = [createWound('PHYSICAL', '旧伤')];
  const newWound = createWound('EXHAUSTION', '新疲劳');

  const advanced = advanceWounds(wounds, newWound);

  assert.equal(advanced.length, 2);
  assert.ok(advanced.some(w => w.description === '新疲劳'));
});

// ==================== 统一状态系统测试 ====================

test('INITIAL_NARRATIVE_STATE 包含所有字段', () => {
  assert.ok('noiseLevel' in INITIAL_NARRATIVE_STATE);
  assert.ok('debts' in INITIAL_NARRATIVE_STATE);
  assert.ok('wounds' in INITIAL_NARRATIVE_STATE);
  assert.ok('mobility' in INITIAL_NARRATIVE_STATE);
  assert.equal(INITIAL_NARRATIVE_STATE.mobility, 100);
});

test('advanceNarrativeState 推进完整状态', () => {
  const state = {
    ...INITIAL_NARRATIVE_STATE,
    unresolvedHooks: [{ text: '旧伏笔', ttl: 2 }],
    debts: [createDebt('PROMISE', '旧承诺', { ttl: 3 })],
    wounds: [createWound('PHYSICAL', '旧伤', { intensity: 50, decay: 5 })],
  };

  const newDebt = createDebt('BARGAIN', '新交换');
  const newWound = createWound('EXHAUSTION', '新疲劳');

  const advanced = advanceNarrativeState(state, {
    newHook: '新伏笔',
    newDebt,
    newWound,
  });

  // 检查伏笔
  assert.equal(advanced.unresolvedHooks.length, 2);
  assert.ok(advanced.unresolvedHooks.some(h => h.text === '新伏笔'));

  // 检查债务
  assert.equal(advanced.debts.length, 2);
  assert.equal(advanced.debts[0].ttl, 2); // 旧承诺推进
  assert.ok(advanced.debts.some(d => d.description === '新交换'));

  // 检查伤害
  assert.equal(advanced.wounds.length, 2);
  assert.equal(advanced.wounds[0].intensity, 45); // 旧伤衰减
  assert.ok(advanced.wounds.some(w => w.description === '新疲劳'));

  // 检查行动能力
  assert.ok(advanced.mobility < 100);
});

test('narrativeStateToConstraints 生成约束文本', () => {
  const state = {
    ...INITIAL_NARRATIVE_STATE,
    debts: [createDebt('BARGAIN', '尚未兑现的交换', { ttl: 1 })],
    wounds: [createWound('INFECTION', '严重感染', { intensity: 70 })],
    mobility: 60,
  };

  const constraints = narrativeStateToConstraints(state);

  assert.ok(constraints.includes('债务到期'));
  assert.ok(constraints.includes('严重伤害'));
  assert.ok(constraints.includes('行动受限'));
});

test('extractNarrativeElements 从场景提取元素', () => {
  const scene = {
    unresolvedHook: '神秘的声音',
    newDebt: {
      type: 'PROMISE',
      description: '答应帮助某人',
    },
    newWound: {
      type: 'PHYSICAL',
      description: '摔伤了膝盖',
    },
  };

  const elements = extractNarrativeElements(scene);

  assert.equal(elements.newHook, '神秘的声音');
  assert.equal(elements.newDebt.description, '答应帮助某人');
  assert.equal(elements.newWound.description, '摔伤了膝盖');
});

test('extractNarrativeElements 处理空场景', () => {
  const elements = extractNarrativeElements({});
  assert.ok(typeof elements === 'object');
  assert.ok(!elements.newHook);
  assert.ok(!elements.newDebt);
  assert.ok(!elements.newWound);
});
