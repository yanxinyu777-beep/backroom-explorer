import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSceneCard,
  buildNarrativePrompt,
  buildImagePrompts,
} from './scene-card.js';
import { getVisualBible } from './visual-bible.js';
import { generateVisualBibleFromFacts } from './dynamic-visual-bible.js';
import { buildSceneWritingSystem } from '../narrative/writing-action-system.js';

test('所有层级服从当前事实，弱资料不回落为黄色走廊或混凝土', () => {
  for (const levelSlug of ['level-0', 'level-1', 'level-2', 'level-5', 'level-7', 'level-c-1235', 'level-any']) {
    const card = buildSceneCard({ levelSlug, action: '观察墙面', result: '墙面保持平整', newPressure: '光来自哪里？', levelFacts: { spaceDescription: '白色瓷砖房间' } });
    assert.equal(card.visualBeats[0].subject, '白色瓷砖房间');
    assert.equal(card.visualBeats[1].subject, '墙面保持平整');
    assert.doesNotMatch(JSON.stringify(card.visualBeats), /逐段熄灭|异常纹理|三岔口|追逐征兆/u);
    const bible = generateVisualBibleFromFacts(levelSlug, {});
    assert.deepEqual(bible.materials, []);
    assert.deepEqual(bible.palette, []);
  }
});

test('buildSceneCard 生成完整结构', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '贴墙检查右侧走廊',
    result: '发现墙纸后存在空腔',
    cost: '噪声上升',
    newPressure: '远处灯光逐段熄灭',
    previousContext: '玩家在三岔口发现右侧灯光闪烁',
    motif: '墙纸下鼓动的空气',
    levelFacts: { allowedFacts: ['黄色墙纸', '潮湿地毯'] },
  });

  assert.equal(card.levelSlug, 'level-0');
  assert.equal(card.action, '贴墙检查右侧走廊');
  assert.equal(card.result, '发现墙纸后存在空腔');
  assert.equal(card.motif, '墙纸下鼓动的空气');
});

test('场景事实原样进入正文提示与全部三张图片提示', () => {
  const card = buildSceneCard({
    levelSlug: 'level-industrial',
    action: '观察管道',
    result: '看清管道连接方式',
    levelFacts: {
      allowedFacts: ['混凝土机房内布满锈蚀管道'],
      spaceDescription: '封闭的混凝土机房',
    },
  });
  const visualBible = {
    palette: ['锈红色', '冷白色'],
    materials: ['混凝土', '金属'],
    lighting: '顶部工业灯',
    quality: '真实建筑摄影',
  };

  const narrativePrompt = buildNarrativePrompt(card, card.levelFacts);
  const imagePrompts = buildImagePrompts(card, visualBible);

  assert.match(narrativePrompt, /混凝土机房/u);
  assert.equal(imagePrompts.length, 3);
  for (const prompt of imagePrompts) {
    assert.match(prompt, /锈红色|混凝土|金属/u);
  }
});

test('buildSceneCard 生成恰好三个视觉节拍', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查墙纸',
    result: '发现空腔',
    newPressure: '灯光熄灭',
    levelFacts: {},
  });

  assert.equal(card.visualBeats.length, 3);
  assert.equal(card.visualBeats[0].type, 'space');
  assert.equal(card.visualBeats[1].type, 'evidence');
  assert.equal(card.visualBeats[2].type, 'pressure');
});

test('buildSceneCard 只记录场面职责，不生成六个固定段落或回忆槽位', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '前进',
    result: '到达',
    levelFacts: {},
  });

  assert.equal(card.narrativeBeats.length, 4);
  const types = card.narrativeBeats.map((b) => b.type);
  assert.deepEqual(types, [
    'action_result',
    'scene_detail',
    'personal_stakes',
    'concrete_end',
  ]);
  assert.ok(card.narrativeBeats.every((beat) => beat.targetLength === undefined));
  assert.equal(card.requiresMemoryContrast, false);
});

test('buildNarrativePrompt 包含关键要素', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查墙纸',
    result: '发现空腔',
    cost: '噪声上升',
    newPressure: '灯光熄灭',
    motif: '鼓动的空气',
    levelFacts: { allowedFacts: ['黄色墙纸'] },
  });

  const prompt = buildNarrativePrompt(card, { allowedFacts: ['黄色墙纸'] });

  assert.doesNotMatch(prompt, /level-0/);
  assert.match(prompt, /检查墙纸/);
  assert.match(prompt, /发现空腔/);
  assert.match(prompt, /1000至1400/);
  assert.match(prompt, /长短自然分段，段间空行/u);
  assert.doesNotMatch(prompt, /建议6至9段/u);
  assert.match(prompt, /取材可选/u);
  assert.match(prompt, /只返回JSON.*paragraphs.*situation/u);
  assert.doesNotMatch(prompt, /六段推进|写恰好6段|每段.{0,8}150|第[1-8]段/u);
  assert.doesNotMatch(prompt, /不需要给它加来历|只把这点记住|其余留在原地/u);
  assert.doesNotMatch(prompt, /操作范围：|原站位/u);
  const system = buildSceneWritingSystem('只返回JSON。', card);
  assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  assert.match(system, /缺失的权限或结果保留未知/u);
  assert.ok(prompt.length < 3800, `普通模型提示词过长: ${prompt.length}`);
});

test('JSON与正式单稿沿用同一可选记忆契约，不另附固定第5段大纲', () => {
  const withMemory = buildSceneCard({
    levelSlug: 'level-memory', action: '观察云层', result: '看见云层',
    levelFacts: { allowedFacts: ['云层遮住下方。'] },
  });
  withMemory.protagonist = { memoryCue: '记忆底稿：出租屋厨房、水龙头里的清水、冰箱的嗡鸣；只取其中一个细节' };
  const prompt = buildNarrativePrompt(withMemory, withMemory.levelFacts);
  assert.match(prompt, /也可以不写回忆/u);
  assert.match(prompt, /出租屋厨房/u);
  assert.doesNotMatch(prompt, /记忆底稿/u);
  assert.doesNotMatch(prompt, /第五段|第5段|80至120字|以“我想起”/u);
  const required = buildSceneCard({ requiresMemoryContrast: true });
  assert.equal(required.requiresMemoryContrast, true);
});

test('buildImagePrompts 生成三个提示词且包含视觉规范', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查墙纸',
    result: '发现空腔',
    newPressure: '灯光熄灭',
    levelFacts: {},
  });

  const bible = getVisualBible('level-0');
  const prompts = buildImagePrompts(card, bible);

  assert.equal(prompts.length, 3);
  // 每个提示词都应包含层级色彩
  for (const prompt of prompts) {
    assert.match(prompt, /脏黄/);
    assert.match(prompt, /无人/);
    assert.match(prompt, /无文字/);
    assert.match(prompt, /16:9/);
  }
});

test('buildImagePrompts 提示词长度控制在合理范围', () => {
  const card = buildSceneCard({
    levelSlug: 'level-0',
    action: '检查墙纸',
    result: '发现空腔',
    newPressure: '灯光熄灭',
    levelFacts: {},
  });

  const bible = getVisualBible('level-0');
  const prompts = buildImagePrompts(card, bible);

  for (const prompt of prompts) {
    // 提示词不应过长（报告要求 150-300 字符）
    assert.ok(prompt.length <= 300, `提示词过长: ${prompt.length} 字符`);
  }
});
