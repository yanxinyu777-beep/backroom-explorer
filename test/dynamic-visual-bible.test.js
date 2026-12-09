import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateVisualBibleFromFacts,
  getVisualBible,
  formatVisualBibleAsPrompt,
} from '../server/domain/dynamic-visual-bible.js';

// ==================== 调色板提取测试 ====================

test('从 colors 提取调色板', () => {
  const levelFacts = {
    colors: [
      { name: '脏黄' },
      { name: '灰绿' },
      { name: '褪色棕' },
    ],
    space: [{ description: '黄色走廊' }],
    materials: [{ name: '地毯' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.palette.length > 0);
  assert.ok(bible.palette.includes('脏黄'));
});

test('从 space 描述提取颜色词', () => {
  const levelFacts = {
    space: [
      { description: '黄色的墙纸和灰色的地毯' },
    ],
    materials: [{ name: '地毯' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.palette.length > 0);
  assert.ok(bible.palette.some(c => /黄色/.test(c)));
});

// ==================== 材质提取测试 ====================

test('从 materials 提取材质', () => {
  const levelFacts = {
    materials: [
      { name: '潮湿地毯' },
      { name: '旧墙纸' },
      { name: '塑料灯罩' },
    ],
    space: [{ description: '房间' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.materials.length > 0);
  assert.ok(bible.materials.includes('潮湿地毯'));
});

test('从 space 描述提取材质词', () => {
  const levelFacts = {
    space: [
      { description: '混凝土地面和金属管道' },
    ],
    colors: [{ name: '灰色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.materials.length > 0);
  assert.ok(bible.materials.some(m => /混凝土|金属/.test(m)));
});

// ==================== 光照提取测试 ====================

test('从 lighting 提取光照', () => {
  const levelFacts = {
    lighting: [
      { description: '低照度荧光灯，局部闪烁' },
    ],
    space: [{ description: '走廊' }],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.lighting.includes('荧光灯'));
});

test('从 space 描述推断光照', () => {
  const levelFacts = {
    space: [
      { description: '昏暗的房间，荧光灯闪烁' },
    ],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.lighting);
  assert.ok(/荧光灯|昏暗/.test(bible.lighting));
});

test('从危险等级推断光照', () => {
  const levelFacts = {
    danger: 'safe',
    space: [{ description: '房间' }],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.lighting);
  assert.ok(/自然|明亮/.test(bible.lighting));
});

// ==================== 镜头规格提取测试 ====================

test('从 space 描述推断镜头', () => {
  const levelFacts = {
    space: [
      { description: '狭窄的走廊' },
    ],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.lens);
  assert.ok(/28mm|走廊/.test(bible.lens));
});

// ==================== 画质风格提取测试 ====================

test('从层级类型推断画质', () => {
  const levelFacts = {
    space: [
      { description: '废弃的酒店走廊' },
    ],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.quality);
  assert.ok(/酒店/.test(bible.quality));
});

// ==================== 空间特征提取测试 ====================

test('从 space 提取空间特征', () => {
  const levelFacts = {
    space: [
      { description: '无限延伸的黄色走廊' },
    ],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.spatial);
  assert.ok(bible.spatial.length > 0);
});

test('从 spatialGeometry 提取空间特征', () => {
  const levelFacts = {
    spatialGeometry: { type: 'infinite' },
    space: [], // 空的space，让spatialGeometry生效
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.spatial);
  assert.ok(/无限|延伸/.test(bible.spatial));
});

// ==================== 禁用元素提取测试 ====================

test('基础禁用元素', () => {
  const levelFacts = {
    space: [{ description: '房间' }],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.forbidden.includes('人物'));
  assert.ok(bible.forbidden.includes('文字'));
  assert.ok(bible.forbidden.includes('水印'));
});

test('安全层级禁止威胁元素', () => {
  const levelFacts = {
    danger: 'safe',
    space: [{ description: '房间' }],
    materials: [{ name: '地毯' }],
    colors: [{ name: '黄色' }],
  };

  const bible = generateVisualBibleFromFacts('level-test', levelFacts);

  assert.ok(bible.forbidden.includes('实体'));
});

// ==================== 完整生成测试 ====================

test('Level 0 完整生成', () => {
  const levelFacts = {
    identity: { label: 'Level 0', alias: 'The Lobby' },
    colors: [
      { name: '脏黄' },
      { name: '灰绿' },
    ],
    materials: [
      { name: '潮湿地毯' },
      { name: '旧墙纸' },
    ],
    lighting: [
      { description: '低照度荧光灯，局部闪烁' },
    ],
    space: [
      { description: '单色黄色墙纸的房间' },
    ],
    danger: 'medium',
  };

  const bible = generateVisualBibleFromFacts('level-0', levelFacts);

  assert.equal(bible.source, 'dynamic');
  assert.ok(bible.palette.length > 0);
  assert.ok(bible.materials.length > 0);
  assert.ok(bible.lighting);
  assert.ok(bible.lens);
  assert.ok(bible.quality);
  assert.ok(bible.spatial);
  assert.ok(bible.forbidden.length >= 3);
});

test('Level 828 枕头堡完整生成', () => {
  const levelFacts = {
    identity: { label: 'Level 828', alias: '枕头堡' },
    materials: [
      { name: '枕头' },
      { name: '羽绒' },
    ],
    space: [
      { description: '由枕头构成的房间' },
    ],
    danger: 'minimal',
    colors: [{ name: '白色' }, { name: '米色' }],
  };

  const bible = generateVisualBibleFromFacts('level-828', levelFacts);

  assert.equal(bible.source, 'dynamic');
  assert.ok(bible.materials.includes('枕头'));
  assert.ok(bible.forbidden.includes('实体')); // 安全层级
});

// ==================== 回退测试 ====================

test('空 levelFacts 回退到硬编码', () => {
  const bible = generateVisualBibleFromFacts('level-0', null);

  assert.notEqual(bible.source, 'dynamic');
});

test('不完整的当前事实保持未知，不用硬编码猜测材质色彩', () => {
  const levelFacts = {
    space: [{ description: '房间' }],
    // 缺少 materials 和 colors
  };

  const bible = generateVisualBibleFromFacts('level-0', levelFacts);

  assert.equal(bible.source, 'dynamic');
  assert.deepEqual(bible.materials, []);
  assert.deepEqual(bible.palette, []);
});

// ==================== getVisualBible 统一接口测试 ====================

test('getVisualBible 优先使用动态生成', () => {
  const levelFacts = {
    colors: [{ name: '黄色' }],
    materials: [{ name: '地毯' }],
    space: [{ description: '走廊' }],
  };

  const bible = getVisualBible('level-0', levelFacts);

  assert.equal(bible.source, 'dynamic');
});

test('getVisualBible 无 levelFacts 时回退', () => {
  const bible = getVisualBible('level-0');

  assert.notEqual(bible.source, 'dynamic');
});

// ==================== 格式化测试 ====================

test('formatVisualBibleAsPrompt 生成提示词', () => {
  const bible = {
    palette: ['黄色', '灰色'],
    materials: ['地毯', '墙纸'],
    lighting: '昏暗光线',
    lens: '35mm',
    quality: '真实摄影',
    spatial: '走廊空间',
    forbidden: ['人物', '文字'],
    source: 'dynamic',
  };

  const prompt = formatVisualBibleAsPrompt(bible);

  assert.ok(prompt.includes('调色板'));
  assert.ok(prompt.includes('黄色'));
  assert.ok(prompt.includes('地毯'));
  assert.ok(prompt.includes('自动生成'));
});
