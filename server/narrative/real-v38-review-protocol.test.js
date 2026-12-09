import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createSourceSemanticReviewPlan, decodeSourceSemanticReview,
  createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

const root = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
const names = ['01-scene_card.json', 'best-narrative.txt', '12-model_response.json',
  '13-source_semantic_review.json', 'result.json', 'failure-evidence-v1/manifest.json'];
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('实际v38末审错误S-related仍保留三条否定，空重试不能清洗，原操作原样关闭', async () => {
  const bytes = await Promise.all(names.map(name => readFile(new URL(name, root))));
  const hashes = bytes.map(sha);
  const card = JSON.parse(bytes[0]).sceneCard;
  const body = bytes[1].toString('utf8');
  const raw = JSON.parse(bytes[2]).response;
  const original = JSON.parse(bytes[4]);
  let requests = 0; const nativeFetch = globalThis.fetch;
  globalThis.fetch = async () => { requests++; assert.fail('Offline retained evidence replay cannot request a provider'); };
  try {
    const plan = createSourceSemanticReviewPlan(card, body);
    const receipt = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, raw));
    assert.equal(receipt.reviewCompleted, false);
    assert.deepEqual(receipt.issues.map(issue => issue.kind), ['fact', 'state', 'link']);
    assert.deepEqual(receipt.protocolHolds, ['uninspected_single_related:T4', 'uninspected_single_related:T6']);
    assert.equal(receipt.issues[2].first.id, 'T5');
    assert.equal(receipt.issues[2].second.id, 'T12');
    const retried = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: receipt });
    assert.equal(retried.reviewCompleted, false);
    assert.equal(retried.issues.length, 3);
    assert.equal(validateSourceSemanticReviewReceipt(retried, card, body).valid, false);
    // Protocol binding retains findings; it does not prove these accusations
    // semantically true or improve the original rejected novel.
    assert.equal(receipt.factualProof, false);
    assert.equal(receipt.literaryAcceptance, false);
    assert.equal(original.machinePassed, false);
    assert.equal(original.budget.used.textHttp, 4);
    assert.equal(original.budget.used.imageHttp, 0);
    assert.equal(requests, 0);
  } finally { globalThis.fetch = nativeFetch; }
  for (const [index, name] of names.entries()) assert.equal(sha(await readFile(new URL(name, root))), hashes[index], name);
});
