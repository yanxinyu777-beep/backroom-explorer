import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createInitialDraftReviewPlan, createInitialDraftReviewReceipt, validateInitialDraftReviewReceipt } from './initial-draft-review.js';
import { validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

test('真实v34首审的纯数字句号和无源新增指控可离线绑定，不重开旧调用也不批准旧坏稿', async () => {
  const root = new URL('../../artifacts/text-validation/writing-authority-v34-20261023/', import.meta.url);
  const sceneCard = JSON.parse(await readFile(new URL('01-scene_card.json', root), 'utf8')).sceneCard;
  const narrative = await readFile(new URL('best-narrative.txt', root), 'utf8');
  const response = JSON.parse(await readFile(new URL('06-model_response.json', root), 'utf8')).response;
  const raw = JSON.stringify(response);
  const plan = createInitialDraftReviewPlan(sceneCard, narrative);
  const receipt = createInitialDraftReviewReceipt(plan, response);
  assert.equal(receipt.reviewCompleted, false, 'nonempty legacy P relations cannot silently become completed T review');
  assert.equal(receipt.sourceIssues.length, 6);
  assert.equal(receipt.protocolNormalizations.length, 6);
  assert.equal(validateInitialDraftReviewReceipt(receipt, sceneCard, narrative), false);
  assert.ok(receipt.rejected.includes('review_fields'));
  const smell = receipt.sourceIssues.find(issue => issue.reason.includes('清洁气味'));
  assert.match(smell.original, /清洁气味/u);
  assert.deepEqual(smell.sourceIds, []); assert.equal(smell.sourceReferenceMode, 'no-provided-support-alleged');
  for (const issue of receipt.sourceIssues) assert.equal(issue.original, plan.sourcePlan.spans.find(span => span.id === issue.id).original);
  assert.equal(receipt.publicationReady, false); assert.equal(receipt.literaryAcceptance, false);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, sceneCard, narrative).valid, false);
  assert.equal(JSON.stringify(response), raw);
});
