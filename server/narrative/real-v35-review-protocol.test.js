import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createInitialDraftReviewPlan, createInitialDraftReviewReceipt,
  validateInitialDraftReviewReceipt } from './initial-draft-review.js';
import { createSourceSemanticReviewPlan, decodeSourceSemanticReview,
  createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt } from './source-semantic-review.js';
import { generateSceneWithSceneCard } from './scene-generator.js';
import { GenerationBudget, withGenerationBudget, spendGenerationBudget } from '../generation-budget.js';
import { ENTRY_OBSERVATION_ACTION } from '../domain/entry-scene.js';
import { projectLegacyRelationForFixture } from '../../test/fixtures/review-protocol-fixture.js';

const directory = new URL('../../artifacts/text-validation/control-data-v35-20261024/', import.meta.url);
const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
const narrative = await readFile(new URL('best-narrative.txt', directory), 'utf8');

test('真实v35空memory占位不丢初审六项否定，原JSON不改、原预算不重开、旧稿仍不批准', async () => {
  const response = JSON.parse(await readFile(new URL('06-model_response.json', directory))).response;
  const before = JSON.stringify(response);
  const plan = createInitialDraftReviewPlan(card, narrative);
  const receipt = createInitialDraftReviewReceipt(plan, response);
  assert.equal(receipt.reviewCompleted, false, 'old nonempty P relations cannot be silently dropped');
  assert.equal(receipt.sourceIssues.length, 6);
  assert.equal(receipt.progressReceipt.issues.length, 0, 'no runtime P to T guessing');
  assert.ok(receipt.protocolNormalizations.some(item => item.field === 'memory' && item.disposition === 'empty-unused-placeholder'));
  assert.equal(receipt.protocolNormalizations.filter(item => item.field === 'sentence').length, 6);
  assert.equal(validateInitialDraftReviewReceipt(receipt, card, narrative), false);
  assert.ok(receipt.rejected.includes('review_fields'));
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, false);
  assert.equal(receipt.publicationReady, false); assert.equal(receipt.literaryAcceptance, false);
  assert.equal(JSON.stringify(response), before);
});

test('只容忍无旧往事时的精确空对象，不吞数组、未知字段或真正的往事决定', () => {
  const plan = createInitialDraftReviewPlan(card, narrative);
  for (const memory of [null, [], 'new', 'M1', 0, { choice: 'new' }, { id: 'M1' }]) {
    assert.equal(createInitialDraftReviewReceipt(plan, { issues: [], relations: [], memory }).reviewCompleted, false);
  }
  assert.equal(createInitialDraftReviewReceipt(plan, { issues: [], relations: [], memory: {}, extra: true }).reviewCompleted, false);
  const knownCard = structuredClone(card);
  knownCard.protagonist.personalMemories = [{ id: 'M1', text: '我想起切入前，上班时经常在地铁站等车。' }];
  const known = createInitialDraftReviewPlan(knownCard, narrative);
  assert.equal(createInitialDraftReviewReceipt(known, { issues: [], relations: [], memory: {} }).reviewCompleted, false);
  const recalled = `我想起切入前，上班时经常在地铁站等车。\n\n${narrative}`;
  const memoryPlan = createInitialDraftReviewPlan(knownCard, recalled);
  assert.ok(memoryPlan.sourcePlan.characterMemory);
  assert.equal(createInitialDraftReviewReceipt(memoryPlan, { issues: [], relations: [], memory: {} }).reviewCompleted, false);
  const source = createSourceSemanticReviewPlan(card, narrative);
  const decoded = decodeSourceSemanticReview(source, { issues: [{ kind: 'action', sentence: 'T10',
    reason: '该观察动作没有结算触摸墙面的行为，不能擅自执行。', sourceIds: [] }], memory: {} });
  assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues.length, 1);
  const receipt = createSourceSemanticReviewReceipt(source, decoded);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, false);
  assert.ok(receipt.protocolNormalizations.some(item => item.field === 'memory'));
});

test('读起来生硬或不够顺畅只是未证实偏好，真实错义和缺谓语仍是硬问题', () => {
  const plan = createSourceSemanticReviewPlan(card, '我先确定自己站稳了，再慢慢抬起目光。');
  const response = { issues: [{ kind: 'grammar', sentence: 'T1', sourceIds: [],
    reason: '“先确定自己站稳了，再慢慢抬起目光”的语序逻辑有些生硬，读起来不够顺畅。' }] };
  const checked = decodeSourceSemanticReview(plan, response);
  assert.equal(checked.protocolValid, true); assert.equal(checked.issues.length, 0);
  assert.equal(checked.suggestions.length, 1);
  const actualError = decodeSourceSemanticReview(plan, { issues: [{ ...response.issues[0],
    reason: '“先确定自己站稳了”缺少谓语，不是仅仅读起来有些生硬。' }] });
  assert.equal(actualError.protocolValid, true); assert.equal(actualError.issues.length, 1);
});

test('显式离线v35初审和本地问题合并修订，原样退回的稿不再浪费终审', async () => {
  const level = JSON.parse(await readFile(new URL('failure-evidence-v1/primary-source.json', directory)));
  const firstReview = JSON.parse(await readFile(new URL('06-model_response.json', directory))).response;
  const before = JSON.stringify(firstReview);
  const plan = createInitialDraftReviewPlan(card, narrative);
  const projected = { issues: [...firstReview.issues,
    ...firstReview.relations.map(issue => projectLegacyRelationForFixture(plan.progressPlan, issue))] };
  const budget = new GenerationBudget(); let calls = 0; let initialReviews = 0; let finalReviews = 0;
  const tasks = [];
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level, actionText: ENTRY_OBSERVATION_ACTION,
    context: { isContinuation: false, levelTurn: 0, inventory: [], characterMemories: [],
      player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } }, turnContract: {},
    singleDraft: true, splitDrafting: false, shortSentenceReview: true,
    modelComplete: async task => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++; tasks.push(task);
      if (calls === 1) return narrative;
      if (task.reviewStage === 'source-semantic') {
        if (calls === 2) { initialReviews++; return projected; }
        finalReviews++; return { issues: [] };
      }
      assert.equal(calls, 3, '本地检查和审稿所见的问题一起修');
      assert.match(task.user, /抬手去碰了碰/u);
      assert.match(task.user, /纯观察回合擅自触摸、敲击或试探现场物体/u);
      assert.match(task.user, /unchosen_contact_action/u);
      // A deliberately ineffective offline editor, never an authored story or
      // a claimed improvement: final empty issues cannot clear its bad acts.
      if (task.outputMode === 'prose') return narrative;
      const parts = [...task.user.matchAll(/\[P(\d+)\]\n([\s\S]*?)(?=\n\n\[P\d+\]|$)/gu)];
      const targets = [...task.user.split('\n')[0].matchAll(/P(\d+)（/gu)].map(match => Number(match[1]));
      assert.ok(targets.length > 0);
      return { replacements: targets.map(paragraph => ({ paragraph,
        text: parts.find(match => Number(match[1]) === paragraph)[2] })) };
    },
  })), error => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 3
    && error.qualityResult.errors.some(issue => issue.code === 'unchosen_contact_action'));
  assert.equal(calls, 3); assert.equal(initialReviews, 1); assert.equal(finalReviews, 0);
  assert.equal(budget.used.textCalls, 3); assert.equal(budget.used.textHttp, 3);
  assert.equal(budget.used.imageHttp, 0); assert.equal(budget.used.visionHttp, 0);
  assert.match(tasks[1].system, /只回JSON/u); assert.equal(tasks[2].reviewStage, undefined);
  assert.equal(JSON.stringify(firstReview), before);
});
