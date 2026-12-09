import test from 'node:test';
import assert from 'node:assert/strict';
import { extractIndexEntriesFromPage, getReadyOpeningLevels, hasReadyLevelContent } from './backrooms.js';
import { pickRandomReadyLevel, shuffleReadyLevelSlugs } from './story.js';
import { LEVEL_FACTS_VERSION } from './level-enhancer.js';
import { LORE_SOURCE_VERSION } from './lore-source.js';

test('bundled opening catalog is immediately ready without network access', () => {
  const levels = getReadyOpeningLevels();
  assert.ok(levels.length >= 8);
  for (const level of levels) {
    assert.ok(level.slug);
    assert.ok(level.visualPrompt);
    assert.ok(Array.isArray(level.summary));
    assert.ok(level.summary.length >= 3);
    assert.ok(level.sourceContract);
    assert.ok(level.semanticContract);
    assert.notEqual(level.playability?.playable, false);
    assert.equal(level.levelIntroVersion, LEVEL_FACTS_VERSION);
    assert.ok(level.levelIntro.length > 0);
    assert.ok(level.facts.space.length > 0);
    assert.equal(hasReadyLevelContent(level), true);
  }
});

test('网页按钮文字不能伪装成可玩的随机层级', () => {
  assert.equal(hasReadyLevelContent({
    slug: 'level-c-ui-only',
    visualPrompt: 'generic room',
    playability: { playable: true },
    levelIntro: ['请点击确定开始，并保持专注。'],
    sourceContract: {
      evidence: [],
      operableObjects: [],
      visualCues: [],
      spatialAnchors: [],
      pathObjects: [],
    },
  }), false);
});

test('资料不足的诗性页面不能进入随机开场池', () => {
  const thin = {
    slug: 'level-97.5',
    summarySource: 'wiki',
    visualPrompt: 'empty corridor',
    playability: { playable: true },
    levelIntro: ['走廊在夜里重复。', '墙上有字。', '没有人解释它。'],
    facts: { space: ['走廊在夜里重复'], sensoryRules: ['墙上有字'] },
    loreSource: { version: LORE_SOURCE_VERSION, entries: [{ text: '走廊在夜里重复。' }], chars: 235, truncated: false },
    sourceContract: { evidence: ['走廊在夜里重复'], operableObjects: ['墙'], visualCues: [], spatialAnchors: ['走廊'], pathObjects: [] },
  };
  assert.equal(hasReadyLevelContent(thin), false);
  assert.equal(hasReadyLevelContent({ ...thin, loreSource: { ...thin.loreSource, chars: 600 }, facts: { space: ['相连的走廊', '墙上有字'] } }), true);
});

test('旧缓存的错误不可玩标记会用现行事实规则重新判定', () => {
  const level = {
    slug: 'level-c-1408',
    summarySource: 'wiki',
    visualPrompt: 'exhibition hall',
    playability: { playable: false, category: 'observatory' },
    levelIntro: ['展厅之间通过走廊连接。'],
    loreSource: { version: LORE_SOURCE_VERSION, entries: [{ text: '展厅之间通过走廊连接。' }], chars: 900, truncated: false },
    facts: {
      identity: { slug: 'level-c-1408', title: '展馆' },
      space: ['展厅之间通过走廊连接', '窗外无法观测到展馆外墙'],
      sensoryRules: ['展品上方有白色射灯'],
      anomalies: [], hazards: [], entities: [], resources: [],
    },
    sourceContract: { evidence: ['展厅之间通过走廊连接'], operableObjects: ['展厅'], visualCues: [], spatialAnchors: ['走廊'], pathObjects: [] },
  };
  assert.equal(hasReadyLevelContent(level), true);
});

test('线上目录忽略 NO DATA 与数据缺失占位项', () => {
  const html = `<div id="page-content"><ul>
    <li><a href="/level-719">Level 719</a> [NO DATA]</li>
    <li><a href="/level-c-1791">Level C-1791</a> [数据缺失]</li>
    <li><a href="/level-88">Level 88</a> 霜骨</li>
  </ul></div>`;
  assert.deepEqual(extractIndexEntriesFromPage(html).map((entry) => entry.slug), ['level-88']);
});

test('shuffle bag is a permutation and avoids the previous opening at the cycle boundary', () => {
  const levels = getReadyOpeningLevels().slice(0, 8);
  const previous = levels[0].slug;
  const bag = shuffleReadyLevelSlugs(levels, previous, () => 0);

  assert.equal(bag.length, levels.length);
  assert.equal(new Set(bag).size, levels.length);
  assert.notEqual(bag[0], previous);
  assert.deepEqual(
    [...bag].sort(),
    levels.map((level) => level.slug).sort(),
  );
});

test('injectable random selection covers the ready catalog evenly across 200 games', () => {
  const levels = getReadyOpeningLevels().slice(0, 8);
  const counts = new Map(levels.map((level) => [level.slug, 0]));

  for (let index = 0; index < 200; index += 1) {
    const sample = ((index % levels.length) + 0.5) / levels.length;
    const selected = pickRandomReadyLevel(levels, [], () => sample);
    counts.set(selected.slug, counts.get(selected.slug) + 1);
  }

  assert.equal(counts.size, 8);
  assert.ok([...counts.values()].every((count) => count === 25));
});

test('random selection respects exclusions while alternatives exist', () => {
  const levels = getReadyOpeningLevels().slice(0, 8);
  const excluded = levels.slice(0, 7).map((level) => level.slug);
  const selected = pickRandomReadyLevel(levels, excluded, () => 0);
  assert.equal(selected.slug, levels[7].slug);
});
