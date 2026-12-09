import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enhanceLevelWithFacts,
  filterPlayableLevelsFromEnhanced,
  needsLevelIntroUpdate,
  getStableLevelIntro,
  validateLevelIntro,
  getLevelIntroStats,
  LEVEL_FACTS_VERSION,
} from '../server/level-enhancer.js';

test('enhanceLevelWithFacts 从 HTML 生成 facts 和介绍', async () => {
  const level = {
    slug: 'level-828',
    label: '枕头堡',
    url: 'https://example.com/level-828',
  };

  const html = `
    <div id="page-content">
      <h2>描述</h2>
      <p>Level 828是一座封闭的建筑综合体。</p>
      <p>墙壁、地面和天花板由枕头和毛毯构成。</p>
      <p>温度为8至12摄氏度。</p>

      <h2>现象</h2>
      <p>寝具之间存在神秘吸引力。</p>
    </div>
  `;

  const enhanced = await enhanceLevelWithFacts(level, html);

  assert.equal(enhanced.slug, 'level-828');
  assert.ok(enhanced.facts);
  assert.ok(Array.isArray(enhanced.levelIntro));
  assert.equal(enhanced.levelIntroVersion, LEVEL_FACTS_VERSION);
  assert.ok(enhanced.playability);
});

test('enhanceLevelWithFacts 用来源正文修复受脚注污染的草原介绍', async () => {
  const level = {
    slug: 'level-c-396',
    label: 'Level C-396',
    summary: [],
    blocks: [
      'Level C-396是后室C层群的第396层。',
      'Level C-396推测是一片无边界的草原，时间与特征随季节改变。',
      '春原的草坪呈亮绿色，草丛中有青绿色花朵，天空为青绿色。',
    ],
    url: 'https://example.com/level-c-396',
  };
  const html = `
    <div id="page-content">
      <h2>描述</h2>
      <p>Level C-396推测是一片无边界的草原，时间<sup>1</sup>、特征随季节改变。</p>
    </div>`;
  const enhanced = await enhanceLevelWithFacts(level, html);
  const intro = enhanced.levelIntro.join(' ');

  assert.equal(enhanced.levelIntroVersion, LEVEL_FACTS_VERSION);
  assert.equal(intro.includes('时间1'), false);
  assert.doesNotMatch(intro, /推测|无边界/u);
  assert.match(intro, /青绿色花朵|青绿色/u);
  assert.equal(intro.includes('后室C层群的第396层'), false);
});

test('enhanceLevelWithFacts 不允许当前版本的空 facts 放行旧介绍', async () => {
  const level = {
    slug: 'level-test',
    label: '测试',
    facts: { identity: { slug: 'level-test' } },
    levelIntro: ['已存在的介绍'],
    levelIntroVersion: LEVEL_FACTS_VERSION,
  };

  const enhanced = await enhanceLevelWithFacts(level, '');
  assert.deepEqual(enhanced.levelIntro, []);
});

test('enhanceLevelWithFacts 失败时返回原层级', async () => {
  const level = {
    slug: 'level-test',
    label: '测试',
  };

  // 空 HTML 会导致数据不足
  const enhanced = await enhanceLevelWithFacts(level, '');
  assert.equal(enhanced.slug, 'level-test');
  // 应该仍然尝试增强但可能失败
});

test('filterPlayableLevelsFromEnhanced 过滤不可玩层级', () => {
  const levels = [
    {
      slug: 'level-1',
      playability: { playable: true, category: 'explorable' },
    },
    {
      slug: 'level-2',
      playability: { playable: true, category: 'safe-haven' },
    },
    {
      slug: 'level-3',
      playability: { playable: false, category: 'narrative' },
    },
    {
      slug: 'level-4',
      // 没有 playability，保留
    },
  ];

  const playable = filterPlayableLevelsFromEnhanced(levels);
  assert.equal(playable.length, 3);
  assert.ok(playable.some(l => l.slug === 'level-1'));
  assert.ok(playable.some(l => l.slug === 'level-2'));
  assert.ok(playable.some(l => l.slug === 'level-4'));
  assert.ok(!playable.some(l => l.slug === 'level-3'));
});

test('needsLevelIntroUpdate 检测需要更新的层级', () => {
  assert.equal(needsLevelIntroUpdate({}), true);
  assert.equal(needsLevelIntroUpdate({ levelIntro: [] }), true);
  assert.equal(needsLevelIntroUpdate({ levelIntro: ['test'], levelIntroVersion: 'legacy' }), true);
  assert.equal(needsLevelIntroUpdate({ levelIntro: ['test'], levelIntroVersion: LEVEL_FACTS_VERSION }), false);
});

test('版本号不能让没有现场事实的介绍绕过清洗', () => {
  const level = {
    levelIntro: ['Facts 介绍'],
    levelIntroVersion: LEVEL_FACTS_VERSION,
  };

  const intro = getStableLevelIntro(level);
  assert.deepEqual(intro, []);
});

test('getStableLevelIntro 从 facts 现场编译', () => {
  const level = {
    facts: {
      space: ['封闭的建筑'],
      materials: ['枕头', '毛毯'],
      sensoryRules: ['温度为8至12摄氏度'],
      anomalies: ['寝具之间存在吸引力'],
      hazards: [],
      entities: [],
      playability: { category: 'safe-haven' },
    },
  };

  const intro = getStableLevelIntro(level);
  assert.ok(Array.isArray(intro));
  assert.ok(intro.length > 0);
  assert.ok(intro.join(' ').includes('建筑'));
});

test('旧介绍只能作为待清洗来源，不能原样返回', () => {
  const level = {
    levelIntro: ['旧介绍1', '砖石走廊尽头是一间白色房间。', '根据记录曾有人员失踪。'],
  };

  const intro = getStableLevelIntro(level);
  assert.deepEqual(intro, ['砖石走廊尽头是一间白色房间。', '主要材质包括砖石。']);
});

test('无现场信息的 summary 不会成为介绍', () => {
  const level = {
    summary: ['Summary 1', 'Summary 2', 'Summary 3', 'Summary 4'],
  };

  const intro = getStableLevelIntro(level);
  assert.deepEqual(intro, []);
});

test('validateLevelIntro 检测空介绍', () => {
  const result = validateLevelIntro([]);
  assert.equal(result.valid, false);
  assert.ok(result.reason.includes('空'));
});

test('validateLevelIntro 检测噪声内容', () => {
  const intro = ['正常描述', '[[include component:level-class]]', '更多描述'];
  const result = validateLevelIntro(intro);
  assert.equal(result.valid, false);
  assert.ok(result.reason.includes('噪声'));
});

test('validateLevelIntro 检测所有行都太短', () => {
  const intro = ['短', '很短', '也短'];
  const result = validateLevelIntro(intro);
  assert.equal(result.valid, false);
  assert.ok(result.reason.includes('太短'));
});

test('validateLevelIntro 通过有效介绍', () => {
  const intro = [
    'Level 828是一座封闭的建筑综合体。',
    '墙壁、地面和天花板由枕头构成。',
    '温度为8至12摄氏度。',
  ];
  const result = validateLevelIntro(intro);
  assert.equal(result.valid, true);
});

test('getLevelIntroStats 生成正确的统计', () => {
  const levels = [
    {
      slug: 'level-828',
      levelIntro: ['Level 828是一座封闭的建筑综合体。'],
      levelIntroVersion: LEVEL_FACTS_VERSION,
    },
    {
      levelIntro: ['这里的砖石走廊沿山体延伸，宽阔的地面由白色瓷砖铺成。'],
      levelIntroVersion: 'legacy',
    },
    {
      levelIntro: [],
    },
    {
      levelIntro: ['[[include component]]'],
      levelIntroVersion: LEVEL_FACTS_VERSION,
    },
  ];

  const stats = getLevelIntroStats(levels);
  assert.equal(stats.total, 4);
  assert.equal(stats.withFactsIntro, 1);
  assert.equal(stats.withLegacyIntro, 1);
  assert.equal(stats.withoutIntro, 2);
  assert.equal(stats.validIntro, 1);
  assert.equal(stats.invalidIntro, 1);
});
