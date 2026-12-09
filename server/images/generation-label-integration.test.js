import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { interpretNativeOcrResponse } from './native-text-detector.js';
import { buildGenerationLabelEvidence } from './generation-label-policy.js';
import { checkImageQuality } from './quality-filter.js';
import { buildImageSemanticContract } from './semantic-gate.js';
import { enforceObservedObjectAuthority, preserveFormatRepairRejections, reviewSceneImageSet,
  parseSourceItineraryVisualReview } from './scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';

// Deliberately synthetic native-protocol/provider fixtures, not approved
// photographs. Real cached originals are replayed by the separate script.
const hash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const pixels = () => sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ddd' } }).png().toBuffer();
function inspection(bytes) {
  const regions = [{ id: 'whole', left: 0, top: 0, width: 1024, height: 1024, scale: 1 },
    ...['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((id) => ({ id,
      left: id.endsWith('right') ? 666 : 0, top: id.startsWith('bottom') ? 799 : 0,
      width: 358, height: 225, scale: 3 }))];
  const raw = { available: true, version: 'windows-media-ocr-v1', language: 'zh-Hans-CN',
    results: regions.map((region) => ({ id: region.id, text: '', width: region.width * region.scale,
      height: region.height * region.scale, lines: [] })) };
  raw.results[0].text = 'AI 生 成';
  raw.results[0].lines = [{ text: 'AI 生 成', words: [{ text: 'AI 生 成', x: 866, y: 958, width: 121, height: 39 }] }];
  return interpretNativeOcrResponse(raw, { width: 1024, height: 1024, regions }, hash(bytes));
}
const evidence = '一间空的白色瓷砖房间。';
const image = (observed = '白色瓷砖房间。右下角有小字AI生成水印。', verdict = true) => ({
  index: 0, observed, issues: [], uncertain: false, unapprovedOverlayAbsent: verdict,
});

test('只保留已检查的小AI角标，原始检出/可读文字信息仍为真，不冒称无字', async () => {
  const buffer = await pixels();
  const quality = await checkImageQuality(buffer, { textDetector: async () => inspection(buffer),
    personDetector: async () => ({ version: 'unit-fixture-only', people: [] }) });
  assert.equal(quality.valid, true); assert.equal(quality.metrics.watermarkDetected, true);
  assert.equal(quality.metrics.hasReadableText, true); assert.equal(quality.metrics.textAbsenceCertified, false);
  assert.equal(quality.metrics.hasText, false, 'legacy hasText describes a rejected overlay, not text absence');
  assert.equal(quality.metrics.generationLabelEvidence.assetHash, hash(buffer));
});

test('AI角标许可不跳过人物检测，图中有人的候选仍拒绝', async () => {
  const buffer = await pixels();
  const quality = await checkImageQuality(buffer, { textDetector: async () => inspection(buffer), semanticReview: 'joint',
    visualSpec: { evidenceText: evidence, semanticContract: buildImageSemanticContract({ narrative: evidence }) },
    personDetector: async () => ({ people: [{ score: 0.99 }] }) });
  assert.equal(quality.valid, false); assert.ok(quality.issues.some((issue) => issue.includes('unauthorized_person_detected')));
});

test('视觉原生观测只豁免绑定的角落标签，缺其他覆盖物结论、人物、其他字及大水印都拒绝', async () => {
  const buffer = await pixels(); const allowed = buildGenerationLabelEvidence(inspection(buffer));
  const run = (value, labels = [allowed]) => enforceObservedObjectAuthority({ images: [value], setIssues: [] },
    evidence, ['瓷砖'], { generationLabels: labels });
  assert.equal(run(image()).valid, true);
  assert.equal(run(image(), []).valid, false);
  assert.equal(run(image(undefined, false)).valid, false);
  const absentVerdict = image(); delete absentVerdict.unapprovedOverlayAbsent;
  assert.throws(() => run(absentVerdict), { code: 'IMAGE_REVIEW_INVALID' });
  assert.equal(run(image('白瓷砖房间里有人影；右下角有小字AI生成水印。')).valid, false);
  assert.equal(run(image('白瓷砖走廊尽头有一名黑衣男子；右下角有小字AI生成水印。')).valid, false);
  assert.equal(run(image('右下角有小字AI生成水印；墙中央有可读文字和网址。白瓷砖。')).valid, false);
  assert.equal(run(image('白瓷砖房间，中央有巨大的AI生成水印。')).valid, false);
});

test('视觉协议修正不能清掉已观察到的其他覆盖物，不把缺字段当成禁止AI小标的依据', async () => {
  const buffer = await pixels(); const allowed = buildGenerationLabelEvidence(inspection(buffer));
  const current = { images: [image()], setIssues: [], valid: true };
  const missingField = image(); delete missingField.unapprovedOverlayAbsent;
  const repaired = preserveFormatRepairRejections(structuredClone(current), JSON.stringify({ images: [missingField], setIssues: [] }),
    { evidence, generationLabels: [allowed] });
  assert.equal(repaired.valid, true);
  const negative = preserveFormatRepairRejections(structuredClone(current), JSON.stringify({ images: [image(undefined, false)], setIssues: [] }),
    { evidence, generationLabels: [allowed] });
  assert.equal(negative.valid, false); assert.ok(negative.images[0].issues.some((issue) => issue.includes('未经允许覆盖')));
});

test('原地三图复核请求含实际SHA/尺寸核对过的标签许可；只改审图规则、不发生成请求', async () => {
  const buffer = await pixels(); const allowed = buildGenerationLabelEvidence(inspection(buffer));
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'fixture-not-a-real-key';
  const budget = new GenerationBudget(); let calls = 0;
  try {
    const result = await withGenerationBudget(budget, () => reviewSceneImageSet([buffer], { evidence,
      generationLabels: [allowed], fetchImpl: async (_, request) => {
        calls++; const body = JSON.parse(request.body);
        assert.match(body.messages[1].content.at(-1).text, /本地OCR确认允许保留/u);
        assert.match(body.messages[1].content.at(-1).text, /otherOverlaySeen/u);
        assert.match(body.messages[1].content.at(-1).text, /允许的AI角标不算“其他”/u);
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ images: [image()], setIssues: [] }) }, finish_reason: 'stop' }] }) };
      } }));
    assert.equal(result.valid, true); assert.equal(calls, 1);
    assert.equal(budget.used.visionHttp, 1); assert.equal(budget.used.imageHttp, 0); assert.equal(budget.used.textCalls, 0);
    await assert.rejects(reviewSceneImageSet([await sharp(buffer).tint('#ffaaaa').png().toBuffer()], {
      evidence, generationLabels: [allowed], fetchImpl: async () => assert.fail('A changed SHA must fail before HTTP'),
    }), { code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID' });
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});

test('行程判定报告真实有标记，不伪造watermarkAbsent；节点、人物及其他文字仍分别判定', async () => {
  const buffer = await pixels(); const allowed = buildGenerationLabelEvidence(inspection(buffer));
  const plan = { mode: 'source-itinerary', routeDigest: 'fixture-route', finalTextDigest: 'fixture-text',
    groups: [0, 1, 2].map((index) => ({ nodeId: `node-${index}`, assetHash: hash(buffer), evidenceText: evidence,
      localFacts: [{ id: `fact-${index}`, text: evidence }], coreFactIds: [`fact-${index}`] })),
    continuity: { transitions: [{ fromNodeId: 'node-0', toNodeId: 'node-1' }, { fromNodeId: 'node-1', toNodeId: 'node-2' }] } };
  const raw = { images: plan.groups.map((group, index) => ({ ...image(), index,
    checks: { personAbsent: true, watermarkAbsent: false, readableTextAbsent: false, nodeMatch: true, uncertain: false },
    factChecks: [{ factId: group.coreFactIds[0], observed: evidence, matched: true, uncertain: false }] })), setIssues: [],
    routeCheck: { nodeOrder: plan.groups.map((group) => group.nodeId), uncertain: false, issues: [],
      completedTransitions: plan.continuity.transitions.map((transition) => ({ ...transition, completed: true, uncertain: false })) } };
  const result = parseSourceItineraryVisualReview(JSON.stringify(raw), plan, { generationLabels: [allowed, allowed, allowed] });
  assert.equal(result.valid, true); assert.equal(result.images[0].checks.watermarkAbsent, false);
  raw.images[1].checks.personAbsent = false;
  assert.equal(parseSourceItineraryVisualReview(JSON.stringify(raw), plan, { generationLabels: [allowed, allowed, allowed] }).valid, false);
});
