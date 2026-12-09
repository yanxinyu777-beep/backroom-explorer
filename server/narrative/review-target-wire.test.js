import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { reviewSentenceSpans, decodeBoundReviewFindings, preserveBoundReviewFindings } from './review-findings.js';
import { inspectExplicitFindingTargets } from './finding-targets.js';
import { createReviewCorrectionChallenge } from './review-protocol-correction.js';

const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const planFor = narrative => {
  const binding = { narrativeSha256: sha(narrative) };
  return { eligible: true, narrative, spans: reviewSentenceSpans(narrative), binding,
    bindingSha256: sha(JSON.stringify(binding)), packetSha256: sha(`wire:${narrative}`), sources: [] };
};
const simple = () => planFor('我看着电缆塔。\n\n我手里有一部手机。\n\n我按了手机的开关。');
const fact = sentence => ({ kind: 'fact', sentence, related: '', reason: '正文新增未在角色库存中记载的手机。' });

test('编号的精确显示外框与空关系占位只做传输归一，负面诊断仍绑定原文', () => {
  const plan = simple(); const raw = [fact('[T2]')]; const before = JSON.stringify(raw);
  const decoded = decodeBoundReviewFindings(plan, raw);
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues.length, 1);
  assert.equal(decoded.issues[0].sentence, 'T2');
  assert.equal(decoded.issues[0].original, plan.spans[1].original);
  assert.equal(decoded.issues[0].related, null);
  assert.ok(decoded.normalizations.some(item => item.from === '[T2]' && item.to === 'T2'));
  assert.ok(decoded.normalizations.some(item => item.field === 'related' && item.from === '' && item.to === null));
  assert.equal(JSON.stringify(raw), before);
});

test('单句的非空关系、未知和非规范地址不能借显示外框通过', () => {
  const plan = simple();
  for (const sentence of ['[T999]', '[T02]', 'T02', '[[T2]]', '[T2] trailing', ' [T2]', '[t2]', '[T2][T3]']) {
    const decoded = decodeBoundReviewFindings(plan, [fact(sentence)]);
    assert.equal(decoded.protocolValid, false, sentence);
    assert.equal(decoded.issues.length, 0, sentence);
    assert.ok(decoded.protocolHolds.length, sentence);
  }
  const extra = decodeBoundReviewFindings(plan, [{ ...fact('[T2]'), related: '[T3]' }]);
  assert.equal(extra.protocolValid, false);
  assert.equal(extra.issues.length, 1, 'malformed metadata cannot erase an already located negative');
  assert.ok(extra.protocolHolds.length);
});

test('理由内带外框的显式错句仍拒绝错绑，UTF16位置及原理由不变', () => {
  const reason = '问题位于「[T2]」，正文新增了不存在的物品。';
  const checked = inspectExplicitFindingTargets({ kind: 'fact', sentence: '[T1]', reason });
  assert.equal(checked.compatible, false);
  assert.equal(checked.conflicts[0].id, 'T2');
  assert.equal(checked.conflicts[0].start, reason.indexOf('T2'));
  assert.equal(checked.conflicts[0].original, 'T2');
  const decoded = decodeBoundReviewFindings(simple(), [{ ...fact('[T1]'), reason }]);
  assert.equal(decoded.protocolValid, false);
  assert.equal(decoded.issues.length, 0);
  assert.ok(decoded.rejected.includes('conflicting_explicit_target'));
});

test('双句关系可认两个外框地址，缺失对端仍不自动改成事实或通过', () => {
  const plan = simple();
  const raw = { kind: 'link', sentence: '[T3]', related: '[T2]', reason: 'T3操作手机承接T2已经拿着手机的状态，两句库存都不成立。' };
  const paired = decodeBoundReviewFindings(plan, [raw]);
  assert.equal(paired.protocolValid, true);
  assert.equal(paired.issues[0].first.id, 'T2');
  assert.equal(paired.issues[0].second.id, 'T3');
  const unpaired = decodeBoundReviewFindings(plan, [{ ...raw, related: '' }]);
  assert.equal(unpaired.protocolValid, false);
  assert.equal(unpaired.issues.length, 0);
  assert.equal(unpaired.unboundFindings[0].target.id, 'T3');
  assert.equal(unpaired.unboundFindings[0].rawFinding.sentence, '[T3]');
});

test('真实603原审稿保留四条单句否定和两条关系hold，不能借空审稿清洗', async () => {
  const source = new URL('../../artifacts/text-validation/player-c603-20261109-before-review-transport/runtime-failure.json', import.meta.url);
  const record = JSON.parse(await readFile(source, 'utf8'));
  assert.equal(record.slug, 'level-603');
  assert.equal(record.recordedAt, '2026-11-09T08:11:41.463Z');
  const plan = planFor(record.rejectedNarrative);
  const raw = record.reviewResponses[0].response.issues; const before = JSON.stringify(raw);
  const decoded = decodeBoundReviewFindings(plan, raw);
  assert.equal(decoded.protocolValid, false);
  assert.deepEqual(decoded.issues.map(item => item.sentence), ['T5', 'T14', 'T7', 'T10']);
  assert.deepEqual(decoded.unboundFindings.map(item => item.target.id), ['T6', 'T13']);
  assert.ok(decoded.rejected.every(code => code === 'unbound_progress_relation'));
  const challenge = createReviewCorrectionChallenge(plan, { ...decoded, status: 'incomplete', reviewCompleted: false });
  assert.equal(challenge.eligible, true, challenge.blockedReasons.join(','));
  const empty = preserveBoundReviewFindings(plan, { ...decoded, issues: [] }, decoded.issues);
  assert.equal(empty.protocolValid, false);
  assert.equal(empty.issues.length, 4);
  assert.equal(empty.protocolHolds.length, 2);
  assert.equal(JSON.stringify(raw), before);
});

test('正确分类的同一批603否定无需第二个正文句号，仍不是质量批准', async () => {
  const record = JSON.parse(await readFile(new URL('../../artifacts/text-validation/player-c603-20261109-before-review-transport/runtime-failure.json', import.meta.url), 'utf8'));
  // Simulated producer output for the documented unary-source category. Not
  // a transformation of a provider receipt and not a real model acceptance.
  const simulated = record.reviewResponses[0].response.issues.map(item => ({ ...item,
    ...(item.kind === 'link' ? { kind: 'fact', related: null } : {}) }));
  const decoded = decodeBoundReviewFindings(planFor(record.rejectedNarrative), simulated);
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues.length, 6);
  assert.equal(decoded.protocolHolds.length, 0);
});
