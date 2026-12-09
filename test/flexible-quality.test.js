import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENE_TYPES,
  inferSceneType,
  getLengthStandard,
  validateNarrativeLength,
  comprehensiveQualityCheck,
  generateLengthFeedback,
  meetsMinimumLength,
} from '../server/flexible-quality.js';

// ==================== 场景类型推断测试 ====================

test('inferSceneType 识别开场', () => {
  const type = inferSceneType({ turnNumber: 0 });
  assert.equal(type, SCENE_TYPES.OPENING);
});

test('inferSceneType 识别观察', () => {
  const type = inferSceneType({ turnNumber: 5, actionText: '仔细观察墙壁' });
  assert.equal(type, SCENE_TYPES.OBSERVATION);
});

test('inferSceneType 识别转场', () => {
  const type = inferSceneType({ turnNumber: 5, actionText: '穿过门进入房间' });
  assert.equal(type, SCENE_TYPES.TRANSITION);
});

test('inferSceneType 识别危机', () => {
  const type = inferSceneType({ turnNumber: 5, actionText: '迅速逃跑' });
  assert.equal(type, SCENE_TYPES.CRISIS);
});

test('inferSceneType 默认为探索', () => {
  const type = inferSceneType({ turnNumber: 5 });
  assert.equal(type, SCENE_TYPES.EXPLORATION);
});

// ==================== 长度标准测试 ====================

test('getLengthStandard 返回正确标准', () => {
  const opening = getLengthStandard(SCENE_TYPES.OPENING);
  assert.ok(opening.min >= 600);
  assert.ok(opening.target > opening.min);
  assert.ok(opening.max > opening.target);
});

test('getLengthStandard 处理未知类型', () => {
  const standard = getLengthStandard('unknown');
  assert.ok(standard.min);
  assert.equal(standard.name, '通用');
});

// ==================== 长度验证测试 ====================

test('validateNarrativeLength 拒绝极短文本', () => {
  const text = '你走了几步。'; // 约5字
  const result = validateNarrativeLength(text, SCENE_TYPES.ACTION);

  assert.equal(result.passed, false);
  assert.equal(result.severity, 'critical');
});

test('validateNarrativeLength 接受最低标准', () => {
  const text = '我'.repeat(800); // 行动场景最低800字
  const result = validateNarrativeLength(text, SCENE_TYPES.ACTION);

  assert.equal(result.passed, true);
  assert.ok(['none', 'low'].includes(result.severity));
});

test('validateNarrativeLength 理想长度', () => {
  const text = '我'.repeat(1100); // 探索场景目标
  const result = validateNarrativeLength(text, SCENE_TYPES.EXPLORATION);

  assert.equal(result.passed, true);
  assert.equal(result.severity, 'none');
});

test('validateNarrativeLength 警告过长', () => {
  const text = '我'.repeat(1500); // 超过行动场景上限
  const result = validateNarrativeLength(text, SCENE_TYPES.ACTION);

  assert.equal(result.passed, false);
  assert.equal(result.severity, 'medium');
});

test('validateNarrativeLength 不同场景类型有不同标准', () => {
  const text = '我'.repeat(800); // 转场可接受，开场仍偏短

  const transition = validateNarrativeLength(text, SCENE_TYPES.TRANSITION);
  const opening = validateNarrativeLength(text, SCENE_TYPES.OPENING);

  // 转场800字可以接受，开场800字太短
  assert.equal(transition.passed, true);
  assert.equal(opening.passed, false);
});

// ==================== 综合质量检查测试 ====================

test('comprehensiveQualityCheck 检测重复内容', () => {
  const scene = {
    narrative: '你走了几步。' + '你走了几步。'.repeat(100), // 大量重复
  };

  const result = comprehensiveQualityCheck(scene, SCENE_TYPES.ACTION);

  assert.ok(result.qualityIssues.length > 0);
  assert.ok(result.qualityIssues.some(issue => issue.includes('重复')));
});

test('comprehensiveQualityCheck 检测段落过少', () => {
  const scene = {
    narrative: '你'.repeat(600), // 600字但没有分段
  };

  const result = comprehensiveQualityCheck(scene, SCENE_TYPES.EXPLORATION);

  assert.ok(result.qualityIssues.length > 0);
  assert.ok(result.qualityIssues.some(issue => issue.includes('段落')));
});

test('comprehensiveQualityCheck 接受高质量文本', () => {
  const scene = {
    narrative: [
      '你推开门，走进房间。',
      '',
      '房间里很安静，只有风扇的嗡鸣声。',
      '',
      '你看到墙角有一个箱子。',
      '',
      '箱子是木制的，表面有些磨损。',
      '',
      '你走过去检查箱子。',
    ].join('\n'),
  };

  const result = comprehensiveQualityCheck(scene, SCENE_TYPES.ACTION);

  // 虽然较短，但结构良好
  assert.ok(result.qualityIssues.length === 0 || result.qualityIssues.length <= 1);
});

test('comprehensiveQualityCheck 检测短段落', () => {
  const scene = {
    narrative: [
      '你走。',
      '',
      '看。',
      '',
      '听。',
      '',
      '想。',
      '',
      '做。',
    ].join('\n'),
  };

  const result = comprehensiveQualityCheck(scene, SCENE_TYPES.ACTION);

  assert.ok(result.qualityIssues.some(issue => issue.includes('段落过短')));
});

// ==================== 反馈生成测试 ====================

test('generateLengthFeedback 生成反馈', () => {
  const check = {
    lengthCheck: {
      length: 450,
      severity: 'low',
      message: '长度可接受（450字）',
    },
    qualityIssues: ['存在重复内容'],
  };

  const feedback = generateLengthFeedback(check);

  assert.ok(feedback.includes('长度可接受'));
  assert.ok(feedback.includes('重复'));
});

test('generateLengthFeedback 对理想情况显示通过', () => {
  const check = {
    lengthCheck: {
      length: 650,
      severity: 'none',
      message: '长度理想',
    },
    qualityIssues: [],
  };

  const feedback = generateLengthFeedback(check);

  assert.ok(feedback.includes('✅'));
});

// ==================== 向后兼容测试 ====================

test('meetsMinimumLength 接受符合标准的文本', () => {
  const text = '我'.repeat(500);
  assert.equal(meetsMinimumLength(text), true);
});

test('meetsMinimumLength 拒绝极短文本', () => {
  const text = '你走了几步。';
  assert.equal(meetsMinimumLength(text), false);
});

test('meetsMinimumLength 500字硬下限', () => {
  const text = '我'.repeat(500);
  assert.equal(meetsMinimumLength(text), true);

  const tooShort = '我'.repeat(499);
  assert.equal(meetsMinimumLength(tooShort), false);
});
