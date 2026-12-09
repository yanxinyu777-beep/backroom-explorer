import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateSceneWithSceneCard } from './scene-generator.js';
import { buildJourneyRepairPlan, assessJourneyRepairCandidate } from './journey-repair-plan.js';
import { verifyJourneyNarrativeBindings } from './journey-occurrence.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget, currentGenerationBudget,
  spendGenerationBudget } from '../generation-budget.js';

// Dated immutable inputs. The manual reference is a development control, not
// model output or a literary/image acceptance claim. There is no live API,
// source fetch, image review, diagnostic-file capture or player-save write.
const recorded = JSON.parse(readFileSync(new URL('../../artifacts/gameplay-validation/2026-10-09T09-03-29-839Z-source-itinerary.json', import.meta.url)));
const route = recorded.routePlan;
const doc = readFileSync(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
const control = doc.match(/```text\r?\n([\s\S]*?)\r?\n```/u)[1].trim();
const controlParagraphs = control.split(/\n\s*\n+/u);
const impaired = control.replace('进入扶手水道', '遥望扶手水道')
  .replace('两侧细长的深色扶手一直伸在墙边，', '');
const level = { slug: route.sourceIdentity.levelSlug, url: route.sourceIdentity.sourcePage,
  label: '本地集成回归，不是产品成绩', summary: route.steps[0].localFacts.map(({ text }) => text),
  blocks: [], entities: [], hazards: [] };

function options(modelComplete, onProgress) {
  return { level, sourceRoute: route, splitDrafting: false, singleDraft: true,
    actionText: '沿已确认的局部路径前进，经过扶手水道，到圆拱通道',
    context: { isContinuation: true, levelTurn: 1, previousPosition: '圆柱水厅',
      currentSourceNodeId: route.currentNodeId, inventory: [] },
    turnContract: { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } },
    modelComplete, onProgress };
}

function localProvider(budget, responses, trace) {
  return async (request) => {
    assert.equal(currentGenerationBudget(), budget, '修订必须沿用同一个动作总账');
    // Simulate the existing provider charge hooks, never send a request. The
    // scene wrapper itself limits compositions; transport hooks share limits.
    spendGenerationBudget('textCalls', request.signal);
    spendGenerationBudget('textHttp', request.signal);
    trace.push(request);
    const response = responses[Math.min(trace.length - 1, responses.length - 1)];
    return typeof response === 'function' ? response(request, trace.length) : structuredClone(response);
  };
}

function disallowNetwork(t) {
  const network = { calls: 0 };
  t.mock.method(globalThis, 'fetch', async () => {
    network.calls++;
    throw new Error('Integration regression tests must not use external HTTP');
  });
  return network;
}

test('两条核心皆缺但明确遥望已给定地点时定位原遥望段，不借前一段人物底色作到达证据', () => {
  const narrative = control.replace('进入扶手水道', '遥望扶手水道')
    .replace('两侧细长的深色扶手一直伸在墙边，右侧墙体弯成一大片曲面，廊道往后延伸到更明亮的空间。',
      '廊道往后延伸到更明亮的空间。');
  const plan = buildJourneyRepairPlan({ route, finalScene: { narrative } });
  assert.equal(plan.targets[0].index, 3);
  assert.match(plan.targets[0].original, /遥望扶手水道/u);
  assert.deepEqual(plan.targets[0].missingFactIds, route.steps[1].coreFactIds);
  assert.equal(plan.targets[0].actualArrivalRequirement.completedTraversalRequired, true);
  assert.ok(plan.lockedParagraphIndices.includes(2));
  assert.equal(plan.grantsOccurrence, false);
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene: { narrative } }).valid, false);
});

test('真实生成入口把缺实际到达/核心事实送入定位编辑，只恢复指定段且继续最终整稿校验', async (t) => {
  const network = disallowNetwork(t);
  const budget = new GenerationBudget();
  const trace = []; const progress = [];
  const scene = await withGenerationBudget(budget, () => generateSceneWithSceneCard(options(
    localProvider(budget, [impaired, { replacements: [{ index: 0, text: controlParagraphs[3] }] }], trace),
    (event) => progress.push(event),
  )));
  assert.equal(trace.length, 2);
  assert.equal(trace[0].outputMode, 'prose');
  assert.match(trace[1].system, /只改指定段落/u);
  assert.match(trace[1].user, /已经到达扶手水道/u);
  assert.match(trace[1].user, /完整现场断言：左右都有细长深色扶手/u);
  assert.match(trace[1].user, /index=0/u);
  assert.ok(trace[1].system.length + trace[1].user.length <= 1600);
  assert.doesNotMatch(trace[1].user, /重写任务|原稿：|sourceIdentity/u);
  const outputParagraphs = scene.narrative.split(/\n\s*\n+/u);
  const beforeParagraphs = impaired.split(/\n\s*\n+/u);
  assert.equal(outputParagraphs.length, beforeParagraphs.length);
  for (const [index, paragraph] of beforeParagraphs.entries()) {
    assert.equal(outputParagraphs[index], index === 3 ? controlParagraphs[3] : paragraph,
      `第${index + 1}段不得由定位编辑改动`);
  }
  assert.equal(scene._qualityResult.valid, true);
  assert.equal(scene.journeyNodeBindings.valid, true);
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene: scene }).valid, true);
  assert.equal(scene.journeyNodeBindings.publicationReady, false, '文本经过不是图片证书');
  assert.ok(scene._revisionHistory.some((revision) => revision.attempt === 2 && revision.accepted));
  assert.ok(progress.some((event) => event.phase === 'revision_evaluated'));
  assert.equal(budget.used.textCalls, 2);
  assert.equal(budget.used.textHttp, 2);
  assert.equal(budget.used.imageHttp, 0);
  assert.equal(budget.used.visionHttp, 0);
  assert.deepEqual(budget.limits, GENERATION_LIMITS);
  assert.equal(network.calls, 0);
});

test('旅程编辑可通过局部经过检查但篇幅退化仍由真实最终整稿门拒绝，不拿局部进步冒充显示合格', async (t) => {
  const network = disallowNetwork(t);
  const budget = new GenerationBudget();
  budget.take('textCalls'); budget.take('textCalls'); // Work already spent in THIS operation.
  budget.take('textHttp'); budget.take('textHttp');
  const plan = buildJourneyRepairPlan({ route, finalScene: { narrative: impaired } });
  const overlongParagraph = `${controlParagraphs[3]}${'深'.repeat(1800)}。`;
  const localCandidate = { narrative: impaired.replace(impaired.split(/\n\s*\n+/u)[3], overlongParagraph) };
  const localResult = assessJourneyRepairCandidate({ plan, route,
    baseScene: { narrative: impaired }, candidateScene: localCandidate });
  assert.equal(localResult.fullyBound, true);
  assert.equal(localResult.acceptedForWholeSceneValidation, true);
  assert.equal(localResult.publicationReady, false);
  const trace = []; const progress = [];
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard(options(
    localProvider(budget, [impaired, { replacements: [{ index: 0, text: overlongParagraph }] }], trace),
    (event) => progress.push(event),
  ))), (error) => {
    assert.equal(error.code, 'SCENE_TEXT_HARD_FAILURE');
    assert.equal(error.modelCalls, 2);
    assert.equal(error.maxModelCalls, 4);
    assert.equal(error.budget.used.textCalls, 4);
    assert.equal(error.rejectedNarrative, impaired);
    assert.equal(error.qualityResult.valid, false);
    return true;
  });
  assert.equal(trace.length, 2);
  assert.match(trace[1].system, /只改指定段落/u);
  assert.ok(progress.some((event) => event.phase === 'revision_evaluated'
    && event.regressed?.includes('narrative_too_long')), JSON.stringify(progress));
  assert.deepEqual(budget.limits, GENERATION_LIMITS);
  assert.equal(network.calls, 0);
});

test('定位编辑回复越出目标索引不改锁定段，连续无效编辑仍只占原四次创作/六次HTTP预算', async (t) => {
  const network = disallowNetwork(t);
  const budget = new GenerationBudget(); const trace = [];
  const unauthorized = { replacements: [{ index: 1, text: '我擅自把锁定段全部改掉。' }] };
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard(options(
    localProvider(budget, [impaired, unauthorized], trace),
  ))), (error) => {
    assert.equal(error.code, 'SCENE_TEXT_HARD_FAILURE');
    assert.equal(error.modelCalls, 4);
    assert.equal(error.maxModelCalls, 4);
    assert.equal(error.rejectedNarrative, impaired);
    assert.equal(error.qualityResult.valid, false);
    assert.ok(error.qualityResult.errors.some((issue) => issue.code.startsWith('journey_')));
    return true;
  });
  assert.equal(trace.length, 4);
  assert.ok(trace.slice(1).every((request) => /只改指定段落/u.test(request.system)));
  assert.equal(budget.used.textCalls, 4);
  assert.equal(budget.used.textHttp, 4);
  assert.equal(budget.limits.textCalls, 4);
  assert.equal(budget.limits.textHttp, 6);
  assert.equal(budget.limits.textMs, 270000);
  assert.equal(budget.limits.totalMs, 420000);
  assert.equal(network.calls, 0);
});

test('同一动作总账只剩初稿槽时不借定位编辑新建预算或请求第五次', async (t) => {
  const network = disallowNetwork(t);
  const budget = new GenerationBudget(); const trace = [];
  for (let index = 0; index < 3; index++) { budget.take('textCalls'); budget.take('textHttp'); }
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard(options(
    localProvider(budget, [impaired, { replacements: [{ index: 0, text: controlParagraphs[3] }] }], trace),
  ))), (error) => {
    assert.equal(error.code, 'SCENE_TEXT_HARD_FAILURE');
    assert.equal(error.modelCalls, 1);
    assert.equal(error.budget.used.textCalls, 4);
    assert.equal(error.budget.used.textHttp, 4);
    assert.ok(error.qualityResult.errors.some((issue) => issue.code.startsWith('journey_')));
    return true;
  });
  assert.equal(trace.length, 1);
  assert.deepEqual(budget.limits, GENERATION_LIMITS);
  assert.equal(network.calls, 0);
});
