import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { buildSceneImages, loadSceneImageOriginal, normalizeVerifiedGeneratedImages,
  reviewCompletedSceneImages } from '../backrooms.js';

const deadline = error => error?.code === 'GENERATION_BUDGET_EXHAUSTED'
  && error.budgetKind === 'total_deadline';
const budgetClock = (initial = 419999) => {
  let clock = initial;
  const budget = new GenerationBudget({ now: () => clock });
  budget.startedAt = 0;
  return { budget, advance: value => { clock = value; } };
};
const level = { slug: 'level-operation-deadline-fixture', label: 'Deadline fixture', title: 'Deadline fixture',
  summary: ['白色瓷砖铺满空房间，房间使用白光照明。'], blocks: [], images: [], openingActions: [] };
const scene = { sceneKey: 'unit:absolute-image-deadline', narrative: '白色瓷砖铺满空房间，白光照在墙面。' };
const original = { source: 'generated', id: 'a'.repeat(40) };
const promptSpecs = [{ slot: 0, visualSpec: { semanticContract: { evidencePresent: true } } }];

test('补图原始420秒总期限：离线候选读取晚到后不得初始化检测器或返回空成功', async () => {
  const clock = budgetClock(); let detectors = 0; let checks = 0;
  await withGenerationBudget(clock.budget, () => assert.rejects(buildSceneImages(level, scene, {
    sourceCandidates: async () => { clock.advance(420001); return { candidates: [], heldIdentities: [], loadAsset: async () => null }; },
    ensureDetector: async () => { detectors++; }, verifyCandidates: async () => { checks++; return []; },
    completedReview: async () => assert.fail('expired candidates cannot reach review'),
  }), deadline));
  assert.equal(detectors, 0); assert.equal(checks, 0);
  assert.equal(clock.budget.startedAt, 0);
  assert.deepEqual(clock.budget.used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
});

test('生成原件读取跨过原总期限时，不得再启动OCR或人物检测', async () => {
  const clock = budgetClock(); let checks = 0;
  await withGenerationBudget(clock.budget, () => assert.rejects(normalizeVerifiedGeneratedImages(
    [original], promptSpecs, 'absolute-normalize-fixture', [], 0, '', undefined, {
      loadAsset: async () => { clock.advance(420001); return { buffer: Buffer.from('late original') }; },
      qualityCheck: async () => { checks++; return { valid: false, score: 0, issues: ['unit rejection'] }; },
    },
  ), deadline));
  assert.equal(checks, 0);
});

test('原图交付和最终联合结果在原总期限后均不能成为本次成功', async () => {
  const readClock = budgetClock();
  await withGenerationBudget(readClock.budget, () => assert.rejects(loadSceneImageOriginal(original, {
    loadGeneratedOriginal: async () => { readClock.advance(420001); return { buffer: Buffer.from('late original') }; },
  }), deadline));
  const reviewClock = budgetClock();
  await withGenerationBudget(reviewClock.budget, () => assert.rejects(reviewCompletedSceneImages(
    [{}, {}, {}], 'absolute-final-fixture', '白色瓷砖空房间。', undefined, {
      jointReview: async () => { reviewClock.advance(420001); return { valid: true }; },
    },
  ), deadline));
});

test('原总期限已关闭且没有准确旧批准时，补图不得读取候选、下载或启动检测', async () => {
  const clock = budgetClock(420001); let starts = 0;
  await withGenerationBudget(clock.budget, () => assert.rejects(buildSceneImages(level, scene, {
    sourceCandidates: async () => { starts++; return { candidates: [], heldIdentities: [] }; },
    ensureDetector: async () => { starts++; }, verifyCandidates: async () => { starts++; return []; },
  }), deadline));
  assert.equal(starts, 0);
  assert.deepEqual(clock.budget.requests, []);
});
