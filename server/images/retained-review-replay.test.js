import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { reviewVerifiedSceneImageSet } from './verified-candidates.js';
import { validateStoredSceneReview, replayStoredReviewProtocol, preserveStoredProtocolRejections,
  VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from './scene-visual-review.js';
import { buildGenerationLabelEvidence } from './generation-label-policy.js';
import { NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';
import { VISUAL_TERMINATION_VERSION } from './visual-termination.js';

const pixels = () => Promise.all(['#ddd', '#def', '#fed'].map((background) => sharp({ create:
  { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
function verdict() {
  return { valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION,
    termination: { version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true },
    fullFinalTextHash: crypto.createHash('sha256').update('白瓷砖空房间。').digest('hex'),
    images: [0, 1, 2].map((index) => ({ index, observed: '空的白瓷砖房间，没有人物或其他物件。',
      counts: {}, issues: [], uncertain: false })), setIssues: [] };
}
function nativeLabel(buffer) {
  const entry = { text: 'AI生成', bounds: { x: 870, y: 970, width: 120, height: 30 },
    region: 'whole', classification: 'known-generation-watermark' };
  return buildGenerationLabelEvidence({ version: NATIVE_TEXT_DETECTOR_VERSION, available: true, complete: true,
    assetHash: crypto.createHash('sha256').update(buffer).digest('hex'), width: 1024, height: 1024,
    language: 'zh-Hans-CN', scannedRegions: ['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
    lines: [entry], watermarkLines: [entry], watermarkDetected: true, hasReadableText: true,
    sceneText: [], textAbsenceCertified: false });
}

test('已合格的严格同输入存储判定可在原账本关闭后复用，不执行HTTP、不重置原计数', async () => {
  const buffers = await pixels(); const budget = new GenerationBudget({ now: () => 1000000 });
  budget.startedAt = 0; budget.used.visionHttp = 4;
  const images = buffers.map((_, index) => ({ id: index, qualityVerified: true, visualFocus: '瓷砖' }));
  let retained = 0;
  const result = await withGenerationBudget(budget, () => reviewVerifiedSceneImageSet(images, {
    evidence: '白瓷砖空房间。', finalText: '白瓷砖空房间。', loadAsset: async (image) => ({ buffer: buffers[image.id] }),
    reviewStore: { retain: async (input) => {
      retained++; assert.deepEqual(input.buffers, buffers); assert.equal(input.model, VISUAL_REVIEW_MODEL);
      return { id: 'fixture' };
    }, readResult: async () => verdict(), recordResult: async () => { throw new Error('Cached verdict must not be rewritten'); } },
  }));
  assert.equal(result.valid, true); assert.equal(retained, 1);
  assert.equal(budget.used.visionHttp, 4); assert.equal(budget.startedAt, 0); assert.deepEqual(budget.requests, []);
});

test('valid:true不能覆盖实际人物、额外物件、数量、整组三图矛盾或不确定记录', async () => {
  const buffers = await pixels();
  for (const mutate of [
    (value) => { value.images[0].observed = '一名男子站在白瓷砖房间。'; },
    (value) => { value.images[1].observed = '白瓷砖房间有一盆盆栽。'; },
    (value) => { value.images[2].counts = { 自动售货机: 3 }; },
    (value) => { value.setIssues = ['主体几何在三个镜头中矛盾']; },
    (value) => { value.images[0].uncertain = true; },
  ]) {
    const value = verdict(); value.images.forEach((image) => { image.counts = { 自动售货机: 1 }; }); mutate(value);
    const checked = await validateStoredSceneReview(value, buffers, { evidence: '白瓷砖门厅只有一台自动售货机。' });
    assert.equal(checked.valid, false);
    assert.ok(checked.setIssues.length || checked.images.some((image) => image.issues.length));
  }
});

test('旧模型/规则、缺项或跨图重复编号的存储判定不能放行', async () => {
  const buffers = await pixels();
  for (const value of [{ ...verdict(), model: 'glm-4.6v-flash' }, { ...verdict(), version: 'old' },
    { ...verdict(), images: [] }, { ...verdict(), images: verdict().images.map((image) => ({ ...image, index: 0 })) }]) {
    await assert.rejects(validateStoredSceneReview(value, buffers, { evidence: '白瓷砖空房间。' }), { code: 'IMAGE_REVIEW_INVALID' });
  }
});

test('存储AI角标证据必须仍绑定实际像素/尺寸，其他覆盖文字仍需独立完整判定', async () => {
  const buffers = await pixels(); const labels = buffers.map(nativeLabel); const value = verdict();
  value.images.forEach((image) => { image.observed = '白瓷砖空房间，右下角有AI生成小标记。'; image.unapprovedOverlayAbsent = true; });
  assert.equal((await validateStoredSceneReview(value, buffers, { evidence: '白瓷砖空房间。', generationLabels: labels })).valid, true);
  await assert.rejects(validateStoredSceneReview(value, buffers, { evidence: '白瓷砖空房间。',
    generationLabels: [labels[1], labels[0], labels[2]] }), { code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID' });
  delete value.images[0].unapprovedOverlayAbsent;
  await assert.rejects(validateStoredSceneReview(value, buffers, { evidence: '白瓷砖空房间。', generationLabels: labels }), { code: 'IMAGE_REVIEW_INVALID' });
  value.images[0].unapprovedOverlayAbsent = false;
  assert.equal((await validateStoredSceneReview(value, buffers, { evidence: '白瓷砖空房间。', generationLabels: labels })).valid, false);
});

test('存储拒绝不能因重新解析而被改成批准', async () => {
  const value = verdict(); value.valid = false;
  assert.equal((await validateStoredSceneReview(value, await pixels(), { evidence: '白瓷砖空房间。' })).valid, false);
});

function protocolItem(finalContent, additions = {}) {
  const finishReason = additions.finishReason ?? 'stop';
  return { finalContent, finalCharacters: finalContent.length, finalAvailable: true, truncated: false,
    finishReason, termination: { version: VISUAL_TERMINATION_VERSION, finishReason, complete: finishReason === 'stop' },
    formatAttempt: 1, phase: 'json', ...additions };
}
function protocolRecord(history) { return { model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION, history }; }

test('封存完整最终JSON可严格离线校核，截断/缺字段/没有最终答复或旧版本不能恢复', async () => {
  const buffers = await pixels(); const final = JSON.stringify(verdict()); const options = { evidence: '白瓷砖空房间。' };
  assert.equal((await replayStoredReviewProtocol(protocolRecord([protocolItem(final)]), buffers, options)).valid, true);
  for (const record of [protocolRecord([protocolItem(final, { finishReason: 'length' })]),
    protocolRecord([protocolItem(final, { termination: undefined })]),
    protocolRecord([protocolItem(final, { truncated: true })]), protocolRecord([protocolItem(final, { finalAvailable: false })]),
    protocolRecord([protocolItem('{"valid":true}')]), { ...protocolRecord([protocolItem(final)]), model: 'old' },
    protocolRecord([protocolItem(final, { finalCharacters: final.length + 100 })])]) {
    assert.equal(await replayStoredReviewProtocol(record, buffers, options), null);
  }
});

test('离线格式恢复及后续同图判定不得洗掉前次实际人物/物件负面观察', async () => {
  const buffers = await pixels(); const options = { evidence: '白瓷砖空房间。' };
  const negative = verdict(); negative.images[0].observed = '空房间内有一个人影。'; delete negative.images[0].uncertain;
  const record = protocolRecord([protocolItem(JSON.stringify(negative)), protocolItem(JSON.stringify(verdict()))]);
  assert.equal((await replayStoredReviewProtocol(record, buffers, options)).valid, false);
  assert.equal(preserveStoredProtocolRejections(verdict(), record, options).valid, false);
});

test('同一返回的草稿/说明/明确最终JSON可离线解析，只纠正已验证AI角标的草稿双重否定误解', async () => {
  const buffers = await pixels(); const generationLabels = buffers.map(nativeLabel);
  const draft = verdict(); const final = verdict();
  draft.images.forEach((image) => { image.unapprovedOverlayAbsent = false; });
  final.images.forEach((image) => { image.unapprovedOverlayAbsent = true; });
  const raw = `${JSON.stringify(draft)}\n字段定义纠正说明，不能作为像素批准。\n最终确定后的JSON如下：${JSON.stringify(final)}`;
  const record = protocolRecord([protocolItem(raw)]);
  const options = { evidence: '白瓷砖空房间。', generationLabels };
  assert.equal((await replayStoredReviewProtocol(record, buffers, options)).valid, true);
  assert.equal(preserveStoredProtocolRejections(final, record, options).valid, true);
});

test('最终标记不允许洗掉草稿中的人物、未知覆盖物、数量、明确问题或不确定', async () => {
  const buffers = await pixels(); const generationLabels = buffers.map(nativeLabel);
  const options = { evidence: '白瓷砖门厅只有一台自动售货机。', generationLabels };
  for (const mutate of [
    (draft) => { draft.images[0].observed = '空房间里站着一个人影。'; },
    (draft) => { draft.images[0].observed = '空房间有清晰广告水印。'; },
    (draft) => { draft.images[0].issues = ['存在额外文字']; },
    (draft) => { draft.images[0].uncertain = true; },
    (draft) => { draft.images[0].counts = { 自动售货机: 3 }; },
    (draft) => { draft.images[0].otherOverlaySeen = true; },
  ]) {
    const draft = verdict(); const final = verdict();
    for (const object of [draft, final]) object.images.forEach((image) => {
      image.unapprovedOverlayAbsent = object === final; image.counts = { 自动售货机: 1 };
    });
    mutate(draft);
    const raw = `${JSON.stringify(draft)}\n最终确定后的JSON如下：${JSON.stringify(final)}`;
    const checked = await replayStoredReviewProtocol(protocolRecord([protocolItem(raw)]), buffers, options);
    assert.equal(checked.valid, false);
  }
});

test('不同HTTP先前明确覆盖物否定不能被后来的标记或同图复核改成批准', async () => {
  const buffers = await pixels(); const options = { evidence: '白瓷砖空房间。', generationLabels: buffers.map(nativeLabel) };
  const previous = verdict(); previous.images.forEach((image) => { image.unapprovedOverlayAbsent = false; });
  const final = verdict(); final.images.forEach((image) => { image.unapprovedOverlayAbsent = true; });
  const record = protocolRecord([protocolItem(JSON.stringify(previous)), protocolItem(JSON.stringify(final))]);
  assert.equal((await replayStoredReviewProtocol(record, buffers, options)).valid, false);
});

test('混合回复合并所有判定，多个最终标记、尾随说明或未关闭草稿仍不猜批准', async () => {
  const buffers = await pixels(); const final = JSON.stringify(verdict()); const options = { evidence: '白瓷砖空房间。' };
  assert.equal((await replayStoredReviewProtocol(protocolRecord([protocolItem(`${final}\n说明\n${final}`)]), buffers, options)).valid, true);
  const rejected = verdict(); rejected.images[0].issues = ['可见未经允许的物件'];
  assert.equal((await replayStoredReviewProtocol(protocolRecord([protocolItem(`${JSON.stringify(rejected)}\n说明\n${final}`)]), buffers, options)).valid, false);
  for (const raw of [`最终JSON如下：${final}\n最终JSON如下：${final}`,
    `最终JSON如下：${final}\n再加一句说明`, `{"images":\n最终JSON如下：${final}`]) {
    assert.equal(await replayStoredReviewProtocol(protocolRecord([protocolItem(raw)]), buffers, options), null);
  }
});

test('简单正向覆盖物问题与旧字段等价，冲突、实际额外文字及绑定错图仍拒绝', async () => {
  const buffers = await pixels(); const options = { evidence: '白瓷砖空房间。', generationLabels: buffers.map(nativeLabel) };
  const final = verdict(); final.images.forEach((image) => { image.otherOverlaySeen = false; });
  assert.equal((await validateStoredSceneReview(final, buffers, options)).valid, true);
  final.images[0].otherOverlaySeen = true;
  assert.equal((await validateStoredSceneReview(final, buffers, options)).valid, false);
  final.images[0].unapprovedOverlayAbsent = true;
  await assert.rejects(validateStoredSceneReview(final, buffers, options), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'conflicting_overlay_verdict' });
});
