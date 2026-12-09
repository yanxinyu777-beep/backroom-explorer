import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRevision, revisionMetrics, focusRevision, rejectedRevisionFeedback, canFinishRejectedRevision } from './revision-progress.js';

test('真正的段落组织改进不被当成同一坏稿，普通空白仍去重', () => {
  const bad = revisionMetrics({ narrative: '我看见白墙。墙面很新。' }, { qualityResult: { errors: [{ code: 'opening_report_hook', severity: 'high' }] }, passed: false });
  const good = revisionMetrics({ narrative: '我看见白墙。\n\n墙面很新。' }, { qualityResult: { errors: [] }, passed: true });
  assert.notEqual(bad.digest, good.digest);
  assert.equal(compareRevision(bad, good, new Set([bad.digest])).accepted, true);
  const spaces = revisionMetrics({ narrative: '我看见 白墙。墙面很新。' }, { qualityResult: { errors: [] } });
  assert.equal(bad.digest, spaces.digest);
});

test('最后一轮可补齐有改善的短稿，但不能沿用引入事实错误的稿子', () => {
  assert.equal(canFinishRejectedRevision({ reason: 'regression', improved: ['dynamic_phrase_repetition'], regressed: ['narrative_under_literary_floor', 'paragraph_first_person_overuse'] }), true);
  assert.equal(canFinishRejectedRevision({ reason: 'regression', improved: ['simile_overuse'], regressed: ['unsupported_scene_assertion'] }), false);
  assert.equal(canFinishRejectedRevision({ reason: 'regression', improved: ['narrative_under_literary_floor'], regressed: ['unauthorized_relocation'] }), true);
  assert.equal(canFinishRejectedRevision({ reason: 'repeated_candidate', improved: [], regressed: [] }), false);
});

test('真实泳池修订路径：事实已修好仅比喻超量时，下一次编辑该候选而非重复旧稿', () => {
  assert.equal(canFinishRejectedRevision({ reason: 'regression', improved: ['unauthorized_relocation', 'safe_level_forced_threat'], regressed: ['simile_overuse'] }), true);
  assert.equal(canFinishRejectedRevision({ reason: 'regression', improved: ['simile_overuse'], regressed: ['unsupported_direct_observation'] }), false);
  const baseline = { digest: 'old', defects: { unauthorized_relocation: 1 }, han: 1000 };
  const candidate = { digest: 'candidate', defects: { simile_overuse: 2 }, han: 1000, passed: false };
  assert.equal(compareRevision(baseline, candidate).accepted, false);
});

test('下一轮收到具体退步原因，最多两项且不夹带退步正文', () => {
  const feedback = rejectedRevisionFeedback({ accepted: false, regressed: ['non_action_reassurance_loop', 'unowned_held_item', 'simile_overuse'] });
  assert.match(feedback, /没触碰/u);
  assert.match(feedback, /已经拿到手中/u);
  assert.doesNotMatch(feedback, /比较词/u);
  assert.equal(rejectedRevisionFeedback({ accepted: true }), '');
});

test('四阶段可以递进，但分数提升不能换来新事实错误或另一项退步', () => {
  let best = { digest: '1', han: 1000, defects: { unsupported_scene_assertion: 1, dynamic_phrase_repetition: 4, simile_overuse: 6 }, passed: false };
  for (const candidate of [
    { ...best, digest: '2', defects: { dynamic_phrase_repetition: 4, simile_overuse: 6 } },
    { ...best, digest: '3', defects: { simile_overuse: 6 } },
    { ...best, digest: '4', defects: {}, passed: true },
  ]) { assert.equal(compareRevision(best, candidate).accepted, true); best = candidate; }
  assert.equal(compareRevision(best, { ...best, digest: '5', defects: { unowned_held_item: 1 }, passed: false }).accepted, false);
  assert.equal(compareRevision(best, best).reason, 'repeated_candidate');
});

test('换字但没有减少缺陷不算进步，旧候选不可循环', () => {
  const old = { digest: 'a', han: 1000, defects: { simile_overuse: 3 }, passed: false };
  assert.equal(compareRevision(old, { ...old, digest: 'b' }).reason, 'no_measured_improvement');
  assert.equal(compareRevision(old, { ...old, digest: 'c', defects: { simile_overuse: 2 } }, new Set(['c'])).reason, 'repeated_candidate');
});

test('已过硬门的短章只接受朝600字目标增长且不增加文风问题的版本', () => {
  const shortPass = { digest: 'short', han: 502, defects: {}, editorial: {}, passed: true };
  const expanded = { digest: 'expanded', han: 621, defects: {}, editorial: {}, passed: true };
  const shorter = { digest: 'shorter', han: 500, defects: {}, editorial: {}, passed: true };
  assert.equal(compareRevision(shortPass, expanded).reason, 'target_length_improvement');
  assert.equal(compareRevision(shortPass, shorter).accepted, false);
});

test('空稿不能压住后续可读候选，先建立正文基线再继续修', () => {
  const empty = { digest: 'empty', han: 0, defects: { narrative_missing: 1 }, passed: false };
  const recovered = { digest: 'recovered', han: 397, defects: { narrative_too_short: 103, source_verbatim_copy: 2 }, passed: false };
  const decision = compareRevision(empty, recovered);
  assert.equal(decision.accepted, true);
  assert.equal(decision.reason, 'recovered_missing_content');
});

test('跨过500进入620展示线前的增长不能被换错误码误判成退步', () => {
  const before = { digest: '490', han: 490, defects: { narrative_too_short: 10 }, passed: false };
  const after = { digest: '530', han: 530, defects: { narrative_under_literary_floor: 90 }, passed: false };
  assert.equal(compareRevision(before, after).accepted, true);
  assert.equal(compareRevision(before, { ...after, digest: 'invented', defects: { ...after.defects, unsupported_scene_assertion: 1 } }).accepted, false);
});

test('清除旧错也不能以新增另一项硬错为代价', () => {
  const previous = { digest: 'old', han: 540, defects: {
    unsupported_scene_assertion: 3, semantic_conclusion_repetition: 3, unauthorized_relocation: 1, unchosen_posture_action: 1,
  }, passed: false };
  const structural = { digest: 'better', han: 574, defects: { semantic_fact_restatement: 2, unauthorized_relocation: 1 }, passed: false };
  const accepted = compareRevision(previous, structural);
  assert.equal(accepted.accepted, false);
  assert.equal(accepted.reason, 'regression');
  const invented = { digest: 'invented', han: 600, defects: { unsupported_scene_assertion: 1 }, passed: false };
  assert.equal(compareRevision({ ...previous, defects: { semantic_fact_restatement: 2 } }, invented).accepted, false);
});

test('缺陷度量用实际正文，不把模型自报分数当进步；每轮先修事实', () => {
  const inspection = { passed: false, qualityResult: { errors: [{ code: 'simile_overuse', severity: 'high' }, { code: 'unowned_held_item', severity: 'high' }] } };
  const metrics = revisionMetrics({ narrative: '像冰。'.repeat(10) }, inspection);
  assert.equal(metrics.defects.simile_overuse, 6);
  assert.deepEqual(focusRevision(inspection, 2).errors.map((issue) => issue.code), ['unowned_held_item']);
});
