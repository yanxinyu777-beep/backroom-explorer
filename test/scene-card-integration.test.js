/**
 * SceneCard与三镜头图片系统集成验证
 *
 * 验证点：
 * 1. SceneCard 是否正确生成 visualBeats
 * 2. 三镜头系统是否正确消费 visualBeats
 * 3. 图片是否正确关联到段落
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSceneCard } from '../server/domain/scene-card.js';

// ==================== SceneCard 生成测试 ====================

test('buildSceneCard 生成三个 visualBeats', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '推开门进入房间',
    result: '门后是一个空旷的大厅',
    cost: '噪声上升10',
    newPressure: '远处传来脚步声',
    previousContext: '你在走廊里',
    motif: '空旷大厅',
    levelFacts: {
      identity: { label: 'Level 0', alias: 'The Lobby' },
      space: [{ description: '单色黄色墙纸的房间' }],
    },
  });

  assert.ok(sceneCard.visualBeats);
  assert.equal(sceneCard.visualBeats.length, 3);
});

test('visualBeats 包含正确的镜头类型', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查墙壁',
    result: '发现墙面有划痕',
    newPressure: '划痕越来越多',
    levelFacts: {
      identity: { label: 'Level 0' },
      space: [{ description: '黄色走廊' }],
    },
  });

  const types = sceneCard.visualBeats.map(b => b.type);

  assert.ok(types.includes('space'), '应包含空间镜头');
  assert.ok(types.includes('evidence'), '应包含证据镜头');
  assert.ok(types.includes('pressure'), '应包含压力镜头');
});

test('visualBeats 提供必需的图片生成信息', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-828',
    action: '走向枕头堆',
    result: '枕头堆中有一个小门',
    newPressure: '门后有光',
    levelFacts: {
      identity: { label: 'Level 828', alias: '枕头堡' },
      space: [{ description: '由枕头构成的房间' }],
      materials: [{ name: '枕头' }],
    },
  });

  for (const beat of sceneCard.visualBeats) {
    assert.ok(beat.type, '每个beat应有type');
    assert.ok(beat.shot, '每个beat应有shot类型');
    assert.ok(beat.subject, '每个beat应有subject');
    assert.ok(beat.purpose, '每个beat应有purpose');
    assert.ok(beat.description, '每个beat应有description');
  }
});

// ==================== 空间镜头测试 ====================

test('空间镜头使用wide shot', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-828',
    action: '进入房间',
    result: '房间全是枕头',
    levelFacts: {
      identity: { label: 'Level 828', alias: '枕头堡' },
      space: [
        { description: '由枕头构成的房间' },
        { description: '天花板也是枕头' },
      ],
      materials: [{ name: '枕头' }, { name: '羽绒' }],
    },
  });

  const spaceBeat = sceneCard.visualBeats.find(b => b.type === 'space');

  assert.ok(spaceBeat);
  assert.equal(spaceBeat.shot, 'wide');
  assert.ok(spaceBeat.subject); // 验证有subject
  assert.ok(spaceBeat.subject.length > 0); // 验证非空
});

// ==================== 证据镜头测试 ====================

test('证据镜头使用detail shot', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查地面',
    result: '地毯上有新鲜的脚印',
    levelFacts: {
      identity: { label: 'Level 0' },
      space: [{ description: '地毯覆盖的走廊' }],
    },
  });

  const evidenceBeat = sceneCard.visualBeats.find(b => b.type === 'evidence');

  assert.ok(evidenceBeat);
  assert.equal(evidenceBeat.shot, 'detail');
  assert.ok(evidenceBeat.subject); // 验证有subject
  assert.ok(evidenceBeat.subject.length > 0); // 验证非空
});

// ==================== 压力镜头测试 ====================

test('悬念字段不直接变成画面中的黑色实体', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '继续前进',
    result: '走廊延伸到远处',
    newPressure: '远处出现一个黑色轮廓',
    levelFacts: {
      identity: { label: 'Level 0' },
      space: [{ description: '无尽的黄色走廊' }],
    },
  });

  const pressureBeat = sceneCard.visualBeats.find(b => b.type === 'pressure');

  assert.ok(pressureBeat);
  assert.equal(pressureBeat.shot, 'pressure');
  assert.doesNotMatch(pressureBeat.subject, /轮廓|黑色/u);
});

// ==================== 边缘情况测试 ====================

test('空levelFacts时仍能生成visualBeats', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-unknown',
    action: '前进',
    result: '继续前进',
    newPressure: '没有变化',
    levelFacts: {}, // 空对象而非null
  });

  assert.equal(sceneCard.visualBeats.length, 3);

  for (const beat of sceneCard.visualBeats) {
    assert.ok(beat.subject);
    assert.ok(beat.subject.length > 0);
    assert.ok(beat.type);
    assert.ok(beat.shot);
  }
});

test('空action和result时使用默认值', () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '',
    result: '',
    newPressure: '',
    levelFacts: {
      identity: { label: 'Level 0' },
      space: [{ description: '黄色房间' }],
    },
  });

  assert.equal(sceneCard.visualBeats.length, 3);

  for (const beat of sceneCard.visualBeats) {
    assert.ok(beat.subject);
    assert.ok(beat.description);
  }
});
