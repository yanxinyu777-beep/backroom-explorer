import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createReadableDraftShelf, createStoryReadingResult } from './readable-draft.js';
import { buildCleanRecompositionTask, generateSceneWithSceneCard } from './scene-generator.js';
import { LIVE_CHARACTER_MEMORY_POLICY } from './character-memory.js';
import { startRunStreaming } from '../story.js';
import { normalizeRuntimeLevel } from '../level-enhancer.js';
import { GenerationBudget, WEB_BEST_DRAFT_LIMITS, spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';

const json = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const fixtures = () => Promise.all([
  json('../../artifacts/text-validation/replay-2026-11-28T14-08-54-161Z-level-11-12df1b23-1354-41ae-a39b-636378614054.json'),
  json('../../data/primary-source-archive-v1/level-11/a0cbcebaf2bd9603d61a7fcc94fd81421784fb7aabd020fb53707a5b4fccbc09.json'),
]);

test('最佳稿按实质缺陷比较；更长、更新、仅回一个字都不能压过已有可读稿', () => {
  const shelf = createReadableDraftShelf();
  const clean = '这是一份完整的隔离测试正文，不进入任何实际游戏。'.repeat(28);
  const bad = `${clean}这个地点缺少依据。`;
  shelf.consider({ narrative: clean }, { qualityResult: { score: 50, errors: [] } });
  shelf.consider({ narrative: bad }, { qualityResult: { score: 90,
    errors: [{ code: 'unsupported_scene_assertion', severity: 'high', details: ['没有来源的新场景'] }] } });
  shelf.consider({ narrative: '嗯。' }, { qualityResult: { score: 100, errors: [] } });
  assert.equal(shelf.best(), clean);
  shelf.consider({ narrative: clean }, { qualityResult: { score: 50, errors: [] } }, { reviewCompleted: true, issues: [
    { kind: 'fact', original: '第一个事实', reason: '不符' }, { kind: 'action', original: '第一个动作', reason: '未选' },
  ] });
  shelf.consider({ narrative: clean }, { qualityResult: { score: 50, errors: [] } });
  assert.equal(shelf.best(), bad, '故障回报不得把旧审稿确认的两个硬错误冲掉');
});

test('审稿 JSON 和模型故障包都不能在没有正文时冒充只读故事', () => {
  const shelf = createReadableDraftShelf();
  for (const narrative of ['{"issues":[]}', '```json\n{"error":{"message":"服务暂不可用"}}\n```']) {
    shelf.consider({ narrative }, { qualityResult: { score: 90 } });
  }
  assert.equal(shelf.best(), '');
  shelf.consider({ narrative: '“门在哪？”我问。' }, { qualityResult: { score: 75 } });
  assert.equal(shelf.best(), '“门在哪？”我问。');
});

test('有满500字的候选时，只读页不会为了少一个一般性问题而选不满500字的稿件', () => {
  const shelf = createReadableDraftShelf();
  const short = '这是长度优先级测试用字，不是预写小说。'.repeat(22);
  const full = '这是更完整的长度测试用字，不是预写小说。'.repeat(32);
  shelf.consider({ narrative: short }, { qualityResult: { score: 50, errors: [] } });
  assert.equal(shelf.best(), short, '只有短稿时仍然不返回空结果');
  shelf.consider({ narrative: full }, { qualityResult: { score: 44,
    errors: [{ code: 'unsupported_scene_assertion', severity: 'high', details: ['一个尚未核对的非关键句'] }] } });
  assert.equal(shelf.best(), full);
});

test('Level 80 真实退步稿的往事串场：独立重写不再指示补写回忆，仍给现有动作与现场材料', async () => {
  const evidence = await json('../../artifacts/text-validation/replay-2026-11-29T13-29-09-108Z-level-80-0abbe79d-1854-472e-a6d3-7de32a7ce751.json');
  const diagnostic = evidence.revisions[1].drafts.at(-1);
  assert.ok(diagnostic.metrics.defects.character_memory_scope > 0);
  const fact = '这里没有光源，也没有昼夜交替。';
  const card = { action: '原地观察沼泽', result: '仍停在原处', writingFacts: [fact],
    protagonist: { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, memoryCue: '软泥让我想起每周三的通勤',
      backgroundFacts: ['前厅中的上班族'] } };
  const task = buildCleanRecompositionTask(card, { errors: Object.keys(diagnostic.metrics.defects).map(code => ({ code })) });
  assert.match(task.user, /本稿全在眼前，不写往事、不引未在场的人说话/u);
  assert.match(task.user, /原地观察沼泽/u);
  assert.ok(task.user.includes(fact));
  assert.doesNotMatch(task.user, /软泥让我想起每周三的通勤|允许新编|生成新往事/u);
  assert.equal(card.protagonist.memoryPolicy, LIVE_CHARACTER_MEMORY_POLICY, '仅影响这一次将发出的写作材料');
});

test('Level 11 实稿隔离回放：第二稿退步仍走完新任务和终审；6 次没过交回最佳稿而非最后一稿', async t => {
  const [record, archived] = await fixtures();
  const original = record.drafts[0].paragraphs.join('\n\n');
  const second = record.drafts[1].paragraphs.join('\n\n');
  const third = `${second.replace('踩上去没有异常的响动', '我走进了街道尽头的门').replace('没有多余装饰', '没有门窗也没有出路')}\n\n我抬手敲了两下墙。接着翻开柜子拿起一瓶矿泉水，然后走进另一间房。`;
  const level = { ...normalizeRuntimeLevel(archived.level), gallery: [] };
  const budget = new GenerationBudget({ limits: WEB_BEST_DRAFT_LIMITS });
  const calls = []; const emitted = [];
  t.mock.method(globalThis, 'fetch', () => { throw new Error('ISOLATED_REPLAY_NO_HTTP'); });
  await assert.rejects(withGenerationBudget(budget, () => startRunStreaming((event) => emitted.push(event), {
    recordMemory: false, openingLevelProvider: async () => level,
    sceneGenerator: args => generateSceneWithSceneCard({ ...args, modelComplete: async task => {
      spendGenerationBudget('textCalls', task.signal); spendGenerationBudget('textHttp', task.signal);
      calls.push(task);
      if (calls.length === 1) return original;
      if (calls.length === 2) return record.reviewResponses[0].response;
      if (calls.length === 3) return second;
      if (calls.length === 4) return { issues: [] };
      if (calls.length === 5) return third;
      if (calls.length === 6) return { issues: [] };
      assert.fail('第七次调用不得发生');
    } }),
  })), error => {
    assert.equal(error.code, 'SCENE_TEXT_HARD_FAILURE');
    assert.equal(error.storyReading.level.slug, 'level-11');
    assert.match(error.storyReading.narrative, /踩上去没有异常的响动/u);
    assert.doesNotMatch(error.storyReading.narrative, /走进了街道|悬着的金属牌/u);
    return true;
  });
  assert.equal(calls.length, 6);
  assert.equal(calls[4].writingStage, 'recomposition');
  assert.deepEqual(calls.map(task => task.reserveFinalReviewHttp === true), [false, false, true, false, true, false]);
  assert.doesNotMatch(calls[4].user, /踩上去没有异常的响动|悬着的金属牌/u);
  assert.equal(calls[5].reviewStage, 'source-semantic');
  assert.deepEqual(budget.used, { textCalls: 6, textHttp: 6, imageHttp: 0, visionHttp: 0 });
  assert.ok(emitted.every(event => !['narrative', 'images', 'complete'].includes(event)));
});

test('没有任何正文时回层级原文而非预写故事；没有取得首层也有具体说明', async () => {
  const [, archived] = await fixtures();
  for (const level of [archived.level, null]) {
    const result = createStoryReadingResult({ operationId: 'isolated-no-story', kind: 'start', level,
      attempts: 0, reason: '未收到模型正文。' });
    assert.equal(result.reading.narrative, '');
    assert.equal(result.reading.mode, 'reference');
    assert.equal(result.reading.reason, '未收到模型正文。');
    assert.equal(Object.hasOwn(result, 'currentScene'), false);
    if (level) {
      assert.equal(result.reading.level.slug, 'level-11');
      assert.ok(result.reading.references.length > 0);
      assert.match(result.reading.sourceUrl, /\/level-11$/u);
    } else assert.equal(result.reading.level, null);
  }
});

test('初稿空响应可换一份短任务；实际正文已返回才到文字时限则保留只读，不审稿或绘图', async t => {
  const [record, archived] = await fixtures();
  const received = record.drafts[0].paragraphs.join('\n\n');
  const level = { ...normalizeRuntimeLevel(archived.level), gallery: [] };
  t.mock.method(globalThis, 'fetch', () => { throw new Error('ISOLATED_REPLAY_NO_HTTP'); });
  for (const initiallyEmpty of [false, true]) {
    let now = 500;
    const budget = new GenerationBudget({ now: () => now, limits: WEB_BEST_DRAFT_LIMITS });
    const calls = []; const emitted = [];
    await assert.rejects(withGenerationBudget(budget, () => startRunStreaming((event) => emitted.push(event), {
      recordMemory: false, openingLevelProvider: async () => level,
      sceneGenerator: args => generateSceneWithSceneCard({ ...args, modelComplete: async task => {
        spendGenerationBudget('textCalls', task.signal); spendGenerationBudget('textHttp', task.signal);
        calls.push(task);
        if (initiallyEmpty && calls.length === 1) throw new Error('Spark Ultra returned empty content.');
        return received;
      }, onDiagnostic: event => {
        if (event.stage === 'model_response') now += WEB_BEST_DRAFT_LIMITS.textMs;
      } }),
    })), error => {
      assert.equal(error.code, 'GENERATION_BUDGET_EXHAUSTED');
      assert.equal(error.budgetKind, 'textCalls_deadline');
      assert.equal(error.storyReading.level.slug, 'level-11');
      assert.match(error.storyReading.narrative, /悬着的金属牌/u);
      return true;
    });
    const expectedCalls = initiallyEmpty ? 2 : 1;
    assert.equal(calls.length, expectedCalls);
    if (initiallyEmpty) assert.equal(calls[1].writingStage, 'recomposition');
    assert.deepEqual(budget.used, { textCalls: expectedCalls, textHttp: expectedCalls, imageHttp: 0, visionHttp: 0 });
    assert.ok(emitted.every(event => !['narrative', 'images', 'complete'].includes(event)));
  }
});
