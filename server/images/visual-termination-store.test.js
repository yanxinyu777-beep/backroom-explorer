import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { createRetainedReviewStore } from './retained-review-store.js';
import { reviewSceneImageSet, replayStoredReviewProtocol, preserveStoredProtocolRejections,
  VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from './scene-visual-review.js';
import { VISUAL_TERMINATION_VERSION } from './visual-termination.js';

process.env.BIGMODEL_API_KEY = 'offline-visual-termination-store-fixture';
const noCache = { read: async () => null, record: async () => assert.fail('Source-aware protocol fixture has no pixel writes') };
const noAmendments = { read: async () => [] };
const stop = () => ({ version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'visual-termination-store-'));
  const store = createRetainedReviewStore({ directory: path.join(root, 'jobs'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(root, 'pixels') }) });
  const buffers = await Promise.all(['#ddd', '#def', '#fed'].map(background => sharp({ create:
    { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
  const evidence = '白墙空房间，光线均匀。'; const finalText = `${evidence}我想起以前交不完的报表。${crypto.randomUUID()}`;
  const images = buffers.map((_buffer, index) => ({ index, observed: evidence, counts: {}, issues: [], uncertain: false }));
  const job = await store.retain({ buffers, evidence, finalText, model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION });
  return { root, store, buffers, evidence, finalText, images, job,
    options: { evidence, finalText, observationStore: noCache, amendmentStore: noAmendments } };
}

test('stop加provider truncated的实际hold持久化后仍非完成，不因丢字段被离线批准', async () => {
  const sample = await fixture(); let calls = 0; let failure;
  try {
    await reviewSceneImageSet(sample.buffers, { ...sample.options, cooldown: { ready: async () => {}, defer: () => 0 },
      fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({ truncated: true,
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ images: sample.images, setIssues: [] }) } }] }) }; },
    });
    assert.fail('Provider truncation cannot approve');
  } catch (error) { assert.equal(error.code, 'IMAGE_REVIEW_INCOMPLETE'); failure = error; }
  assert.equal(calls, 1); assert.equal(failure.fullFinalTextHash, undefined);
  await sample.store.recordProtocolFailure(sample.job, failure);
  const retained = await sample.store.readProtocolFailure(sample.job);
  assert.equal(retained.history[0].finishReason, 'stop'); assert.equal(retained.history[0].truncated, false,
    'diagnostic character cap is independent of provider truncation');
  assert.deepEqual(retained.history[0].termination, { ...stop(), complete: false });
  assert.equal(retained.fullFinalTextHash, undefined); assert.equal(await sample.store.readResult(sample.job), null);
  assert.equal(await replayStoredReviewProtocol(retained, sample.buffers, sample.options), null);
});

test('旧无termination历史原样保留不补stop，旧negative仍能否决新正证', async () => {
  const sample = await fixture();
  const content = JSON.stringify({ images: [{ index: 0, observed: '白墙下有一名男人。', issues: [] }], setIssues: [] });
  const item = { formatAttempt: 1, phase: 'image_fields', finalContent: content, finalCharacters: content.length,
    finalAvailable: true, truncated: false, finishReason: 'unknown' };
  await sample.store.recordProtocolFailure(sample.job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [item] });
  const retained = await sample.store.readProtocolFailure(sample.job);
  assert.deepEqual(retained.history, [item]); assert.equal(Object.hasOwn(retained.history[0], 'termination'), false);
  const result = preserveStoredProtocolRejections({ valid: true, images: sample.images, setIssues: [], termination: stop() }, retained, sample.options);
  assert.equal(result.valid, false); assert.match(result.images[0].issues.join('；'), /人物/u);
});

test('旧stop加本地留证未截断不证明provider完整；缺termination正证hold而负证保留', async () => {
  for (const explicitTermination of [false, true]) {
    const sample = await fixture();
    const content = JSON.stringify({ images: sample.images, setIssues: [] });
    const item = { formatAttempt: 1, phase: 'final_format', finalContent: content,
      finalCharacters: content.length, finalAvailable: true, truncated: false, finishReason: 'stop',
      ...(explicitTermination ? { termination: stop() } : {}) };
    await sample.store.recordProtocolFailure(sample.job, { code: 'IMAGE_REVIEW_INVALID',
      reviewProtocolHistory: [item], fullFinalTextHash: crypto.createHash('sha256').update(sample.finalText).digest('hex') });
    const retained = await sample.store.readProtocolFailure(sample.job);
    assert.equal(Object.hasOwn(retained.history[0], 'termination'), explicitTermination);
    const result = await replayStoredReviewProtocol(retained, sample.buffers, sample.options);
    if (explicitTermination) assert.equal(result.valid, true, '只有显式完整终止的协议夹具可以通过');
    else assert.equal(result, null, '旧本地truncated字段仅记录字符留证上限，不能倒推出provider的截断状态');
    const negative = structuredClone(retained);
    const negativeContent = JSON.stringify({ images: sample.images.map((image, index) => index ? image
      : { ...image, observed: '白墙旁站着一名男人。' }), setIssues: [] });
    negative.history[0] = { ...negative.history[0], finalContent: negativeContent, finalCharacters: negativeContent.length };
    delete negative.history[0].termination;
    const rejected = await replayStoredReviewProtocol(negative, sample.buffers, sample.options);
    assert.equal(rejected.valid, false);
    assert.match(rejected.images[0].issues.join('；'), /人物/u);
  }
});

test('真实终止字段严格同号保留；伪造完整、冲突或错误类型不能入库', async () => {
  const sample = await fixture(); const raw = JSON.stringify({ images: [], setIssues: [] });
  const item = { formatAttempt: 1, phase: 'set_fields', finalContent: raw, finalCharacters: raw.length,
    finalAvailable: true, truncated: false, finishReason: 'stop', termination: stop() };
  await sample.store.recordProtocolFailure(sample.job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [item] });
  assert.deepEqual((await sample.store.readProtocolFailure(sample.job)).history, [item]);
  for (const termination of [null, { ...stop(), complete: 'true' }, { ...stop(), version: 'old' },
    { ...stop(), finishReason: 'length' }, { ...stop(), kind: 'composed-observations', components: [stop()] }]) {
    await assert.rejects(sample.store.recordProtocolFailure(sample.job,
      { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [{ ...item, termination }] }), { code: 'RETAINED_REVIEW_DIAGNOSTIC_INVALID' });
  }
  assert.deepEqual((await sample.store.readProtocolFailure(sample.job)).history, [item]);
});
