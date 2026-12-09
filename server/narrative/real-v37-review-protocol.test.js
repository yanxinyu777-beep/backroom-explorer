// Explicit OFFLINE replay, not a new model verdict or a reopened operation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { createInitialDraftReviewPlan, createInitialDraftReviewReceipt } from './initial-draft-review.js';
import { runSourceReviewedDraft } from './source-reviewed-draft.js';

const directory = new URL('../../artifacts/text-validation/unified-findings-v37-20261024/', import.meta.url);
const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
const body = await readFile(new URL('best-narrative.txt', directory), 'utf8');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const snapshot = async () => Promise.all(['01-scene_card.json', '03-model_response.json', '06-model_response.json',
  '09-model_response.json', 'result.json', 'failure-evidence-v1/manifest.json'].map(async file => ({ file,
  sha256: sha(await readFile(new URL(file, directory))) })));

test('v37实际裸数组/空关系的离线新解码保留2/3项否定，原真实结果仍为失败并闭账', async () => {
  const before = await snapshot();
  const plan = createInitialDraftReviewPlan(card, body);
  for (const [file, count] of [['06-model_response.json', 2], ['09-model_response.json', 3]]) {
    const raw = JSON.parse(await readFile(new URL(file, directory))).response;
    const rawBefore = JSON.stringify(raw);
    const receipt = createInitialDraftReviewReceipt(plan, raw);
    assert.equal(receipt.reviewCompleted, true, 'only the new offline wire/shape check is complete');
    assert.equal(receipt.sourceIssues.length, count);
    assert.equal(receipt.publicationReady, false);
    assert.equal(receipt.literaryAcceptance, false);
    assert.ok(receipt.protocolNormalizations.some(item => item.disposition === 'empty-single-related-as-null'));
    for (const issue of receipt.sourceIssues) assert.equal(body.slice(issue.start, issue.end), issue.original);
    assert.equal(JSON.stringify(raw), rawBefore);
  }
  const result = JSON.parse(await readFile(new URL('result.json', directory)));
  assert.equal(result.machinePassed, false); assert.equal(result.budget.used.textHttp, 3);
  assert.deepEqual(await snapshot(), before);
});

test('v37原稿原答复可离线到达第三次编辑，但无效替身编辑仍拒绝，不虚构改善或最终审校', async () => {
  const before = await snapshot();
  const inspection = JSON.parse(await readFile(new URL('04-draft_inspection.json', directory)));
  const raw = JSON.parse(await readFile(new URL('06-model_response.json', directory))).response;
  let simulatedSlots = 1; let handedOff;
  const result = await runSourceReviewedDraft({ card, scene: { narrative: body },
    inspection: { passed: inspection.passed, qualityResult: inspection.quality },
    remainingCalls: () => 4 - simulatedSlots,
    request: async task => { simulatedSlots++; assert.equal(task.reviewStage, 'initial-draft'); return raw; },
    repair: async input => { simulatedSlots++; handedOff = input;
      // No authored replacement prose. An unchanged mock is intentionally bad.
      return { scene: input.scene, inspection: input.inspection }; },
  });
  assert.equal(simulatedSlots, 3); assert.ok(handedOff);
  assert.equal(handedOff.scene.narrative, body); assert.equal(handedOff.sourceIssues.length, 2);
  assert.ok(handedOff.inspection.qualityResult.errors.some(issue => issue.code === 'unsupported_scene_assertion'));
  assert.equal(result.diagnostic.status, 'repair_no_change');
  assert.equal(result.diagnostic.sourceReviewCalls, 0);
  assert.equal(result.diagnostic.publicationReady, false); assert.equal(result.inspection.passed, false);
  assert.deepEqual(await snapshot(), before);
});
