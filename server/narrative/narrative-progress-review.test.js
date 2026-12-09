import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { projectLegacyRelationForFixture } from '../../test/fixtures/review-protocol-fixture.js';
import { createNarrativeProgressReviewPlan, buildNarrativeProgressReviewTask,
  decodeNarrativeProgressReview, createNarrativeProgressReviewReceipt,
  validateNarrativeProgressReviewReceipt, unchangedProgressFindings,
  NARRATIVE_PROGRESS_REVIEW_LIMITS } from './narrative-progress-review.js';

const text = '墙上覆着一层薄水雾。没有一处砖面是干燥的。\n\n每片瓷砖上都覆着水雾。我到现在才发现墙面并不干燥。';
function cardFixture() {
  const fact = '墙面始终覆有一层薄水雾。';
  return { action: '原地观察墙面', result: '看清墙面', protagonist: { currentNeed: '弄清环境' },
    narrativeActionAuthority: { canRelocate: false },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text: fact }],
      writingUnits: [{ id: 'wall', role: 'observation', text: fact, originalText: fact,
        sourceRef: { entryIndex: 0, text: fact, charStart: 0, charEnd: fact.length } }] } };
}
const finding = () => ({ kind: 'repeat', related: 'T2', sentence: 'T4',
  reason: '后句又把墙面并不干燥作为新发现，没有比前句增加任何认识。' });
const diagnose = (card = cardFixture(), body = text, response = { issues: [finding()] }) => {
  const plan = createNarrativeProgressReviewPlan(card, body);
  const decoded = decodeNarrativeProgressReview(plan, response);
  return { plan, decoded, receipt: createNarrativeProgressReviewReceipt(plan, decoded) };
};

test('关系原文中的明确第三问题端点完整传播到progress收据，不产生错pair批准', () => {
  const raw = { kind: 'repeat', sentence: 'T4', related: 'T1', reason: 'T2和T4内容重复，没有带来任何新的认识。' };
  const { decoded, receipt } = diagnose(cardFixture(), text, { issues: [raw] });
  assert.equal(decoded.protocolValid, false); assert.deepEqual(decoded.issues, []);
  assert.deepEqual(decoded.unboundFindings[0].rawFinding, raw);
  assert.deepEqual(receipt.unboundFindings, decoded.unboundFindings);
  assert.deepEqual(receipt.protocolHolds, decoded.protocolHolds); assert.equal(receipt.reviewCompleted, false);
  assert.equal(validateNarrativeProgressReviewReceipt(receipt, cardFixture(), text).valid, false);
});

test('只让模型报统一T关系，句段位置由程序绑定，初终审使用同一份来源与全文', () => {
  const { plan, receipt } = diagnose(); const task = buildNarrativeProgressReviewTask(plan);
  assert.equal(plan.eligible, true);
  assert.ok(task.system.length < 500); assert.ok(task.system.length + task.user.length < NARRATIVE_PROGRESS_REVIEW_LIMITS.taskCharacters);
  assert.equal(task.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, ''), text);
  assert.doesNotMatch(task.user, /\[P\d+\]|firstParagraph/u);
  assert.equal(plan.packetSha256, crypto.createHash('sha256').update(`${task.system}\n${task.user}`).digest('hex'));
  assert.doesNotMatch(task.user, /validationSource|sourceRef|写作示例/u);
  assert.match(task.system, /不数同词/u);
  assert.match(task.system, /不强求回忆、转折或危险/u);
  assert.match(task.system, /变义回响不算重复/u);
  assert.match(task.system, /不报偏好、源号、改句或通过/u);
  assert.equal(receipt.issues[0].first.paragraphStart, 0);
  assert.equal(receipt.issues[0].second.end, text.length);
  assert.equal(receipt.issues[0].first.original, '没有一处砖面是干燥的。');
  assert.equal(receipt.literaryAcceptance, false); assert.equal(receipt.factualProof, false);
});

test('定位编号可区分不同段落完全相同的句子，不能只靠全文indexOf', () => {
  const sentence = '这些瓷砖从来没有干燥的时候。';
  const { decoded } = diagnose(cardFixture(), `${sentence}\n\n${sentence}`, { issues: [{ ...finding(), related: 'T1', sentence: 'T2' }] });
  assert.equal(decoded.protocolValid, true);
  assert.notEqual(decoded.issues[0].first.start, decoded.issues[0].second.start);
});

test('无效、越界、非整数、同一句及试图夹带文本不成为有效定位，不猜旧P段号', () => {
  for (const bad of [{ first: '薄水雾' }, { first: '这句话并不存在于原稿中。' },
    { firstParagraph: 0 }, { firstParagraph: 99 }, { firstParagraph: '1' }, { firstParagraph: 1.5 },
    { firstParagraph: 2, secondParagraph: 1 }, { secondParagraph: 1 },
    { related: 'T0' }, { related: '1' }, { related: 1.5 }, { related: 'T999' }, { related: 'T4' }]) {
    const { decoded, receipt } = diagnose(cardFixture(), text, { issues: [{ ...finding(), ...bad }] });
    assert.equal(decoded.protocolValid, false); assert.equal(receipt.reviewCompleted, false);
  }
});

test('多余字段、主观打分、超容量及不明确原因不被默认为合格', () => {
  for (const response of [{ score: 95, issues: [] }, { issues: [{ ...finding(), score: 95 }] },
    { issues: [{ ...finding(), kind: 'style' }] }, { issues: [{ ...finding(), reason: '不够好' }] },
    { issues: Array.from({ length: NARRATIVE_PROGRESS_REVIEW_LIMITS.issues + 1 }, finding) }]) {
    assert.equal(diagnose(cardFixture(), text, response).receipt.reviewCompleted, false);
  }
});

test('同一段对出现两次合并理由，不丢掉有效诊断或浪费重试，不构成文学认证', () => {
  const secondReason = '前后还反复强调了发现的突然性，没有新的认识却再次写成刚刚发现。';
  const { decoded, receipt } = diagnose(cardFixture(), text, { issues: [finding(), { ...finding(), reason: secondReason }] });
  assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues.length, 1);
  assert.equal(decoded.issues[0].mergedReports, 1);
  assert.match(decoded.issues[0].reason, /墙面并不干燥/u); assert.ok(decoded.issues[0].reason.includes(secondReason));
  assert.equal(receipt.reviewCompleted, true); assert.equal(receipt.literaryAcceptance, false);
});

test('来源、动作、人物状态或正文变化均令旧诊断失效；改过不是已重新文学验收', () => {
  const card = cardFixture(); const { receipt } = diagnose(card);
  assert.equal(validateNarrativeProgressReviewReceipt(receipt, card, text).valid, true);
  for (const mutate of [c => { c.action = '走向远处'; }, c => { c.protagonist.currentNeed = '马上离开'; },
    c => { c.levelFacts.validationSourceRecords[0].text += '另一个事实。'; }]) {
    const changed = structuredClone(card); mutate(changed);
    assert.equal(validateNarrativeProgressReviewReceipt(receipt, changed, text).valid, false);
  }
  assert.equal(validateNarrativeProgressReviewReceipt(receipt, card, `${text}我想了想。`).valid, false);
  assert.equal(unchangedProgressFindings(receipt, `${text}\n\n只是增添结尾。`).length, 1);
  assert.equal(unchangedProgressFindings(receipt, text.replace('我到现在才发现墙面并不干燥。', '我没有别的发现。')).length, 0);
  assert.equal(receipt.literaryAcceptance, false);
});

test('无完整来源或输入超界不截去正文尾部伪造审查', () => {
  const card = cardFixture(); card.levelFacts.validationSourceRecords = [];
  assert.equal(buildNarrativeProgressReviewTask(createNarrativeProgressReviewPlan(card, text)), null);
  const plan = createNarrativeProgressReviewPlan(cardFixture(), '长'.repeat(NARRATIVE_PROGRESS_REVIEW_LIMITS.narrativeCharacters + 1));
  assert.equal(plan.narrative.length, NARRATIVE_PROGRESS_REVIEW_LIMITS.narrativeCharacters + 1);
  assert.equal(buildNarrativeProgressReviewTask(plan), null);
});

test('静景、比喻、同物不同作用可保留，协议空列表不构成模型确实识别的证据', () => {
  const body = '水雾遮住了砖面的光泽。\n\n这些水雾让我想到没擦过的浴室镜子。';
  const { receipt } = diagnose(cardFixture(), body, { issues: [] });
  assert.equal(receipt.reviewCompleted, true); assert.equal(receipt.issues.length, 0);
  assert.equal(receipt.literaryAcceptance, false);
});

test('真实681字反例的已知食物重复可绑定两段原句，不把人工注解冒充模型检出', async () => {
  const directory = new URL('../../artifacts/text-validation/source-review-v24-20261017/', import.meta.url);
  const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory), 'utf8')).sceneCard;
  const body = (await readFile(new URL('best-narrative.txt', directory), 'utf8')).trim();
  const plan = createNarrativeProgressReviewPlan(card, body);
  const firstPart = plan.paragraphs.find(part => part.text.includes('干粮、饮水'));
  const secondPart = plan.paragraphs.find(part => part.text.includes('早就听过的提醒'));
  // A human-authored binding fixture, not a claim that a model detected it.
  const first = plan.spans.find(span => span.start >= firstPart.start && span.original.includes('干粮、饮水'));
  const second = plan.spans.find(span => span.start >= secondPart.start && span.original.includes('早就听过的提醒'));
  assert.ok(first && second);
  const decoded = decodeNarrativeProgressReview(plan, { issues: [{ kind: 'repeat', related: first.id, sentence: second.id,
    reason: '前段已说明缺食物造成的窘迫，后段又将没有食物作为新结论再解释不能久留。' }] });
  assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues.length, 1);
  assert.equal(decoded.issues[0].narrativeSha256, plan.binding.narrativeSha256);
  assert.equal(decoded.issues[0].first.original, first.original);
  assert.equal(decoded.issues[0].first.paragraphSha256, crypto.createHash('sha256').update(firstPart.text).digest('hex'));
  assert.equal(buildNarrativeProgressReviewTask(plan).user.replace(/\[T\d+\]/gu, '').includes(firstPart.text), true);
});

test('旧v25/v26段号只作明确标注的离线句首投影，不声称真实模型已适配或批准', async () => {
  for (const name of ['progress-source-v25-20261017', 'expression-scope-v26-20261017']) {
    const directory = new URL(`../../artifacts/text-validation/${name}/`, import.meta.url);
    const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory), 'utf8')).sceneCard;
    const body = (await readFile(new URL('best-narrative.txt', directory), 'utf8')).trim();
    for (const file of ['06-model_response.json', '09-model_response.json']) {
      const response = JSON.parse(await readFile(new URL(file, directory), 'utf8')).response;
      const plan = createNarrativeProgressReviewPlan(card, body);
      const projected = { issues: response.issues.map(issue => projectLegacyRelationForFixture(plan, issue)) };
      const decoded = decodeNarrativeProgressReview(plan, projected);
      assert.equal(decoded.protocolValid, true, `${name}/${file}`);
      assert.equal(decoded.issues.length, new Set(projected.issues.map(issue => `${issue.kind}:${issue.related}:${issue.sentence}`)).size);
      for (const issue of decoded.issues) {
        assert.equal(body.slice(issue.first.start, issue.first.end), issue.first.original);
        assert.equal(body.slice(issue.second.start, issue.second.end), issue.second.original);
      }
      if (response.issues.length) assert.equal(decodeNarrativeProgressReview(plan, response).protocolValid, false);
    }
  }
});

test('引用段落带缩进时仍用原始全文的UTF16位置，不用trim后的假偏移', () => {
  const indented = `  ${text.replace('\n\n', '\n\n  ')}  `;
  const { decoded } = diagnose(cardFixture(), indented);
  assert.equal(decoded.protocolValid, true);
  assert.equal(indented.slice(decoded.issues[0].first.start, decoded.issues[0].first.end), '没有一处砖面是干燥的。');
  assert.equal(decoded.issues[0].first.paragraphStart, 2);
});

test('同段两句仍可重复，明确反向两T按实际顺序规范，原上下文未变就不能抹去否定', () => {
  const body = '墙面有水雾。我这才发现墙面不干燥。';
  const { decoded, receipt } = diagnose(cardFixture(), body, { issues: [{ ...finding(), sentence: 'T1', related: 'T2' }] });
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues[0].first.paragraph, decoded.issues[0].second.paragraph);
  assert.equal(decoded.issues[0].sentence, 'T2');
  assert.equal(unchangedProgressFindings(receipt, `${body}\n\n结尾。`).length, 1);
  assert.equal(unchangedProgressFindings(receipt, body.replace('这才', '并未')).length, 0);
});
