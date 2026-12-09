import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyParagraphReplacements } from './paragraph-editor.js';
import { inspectJourneyNarrativeOccurrences, verifyJourneyNarrativeBindings } from './journey-occurrence.js';
import { buildJourneyRepairPlan, buildJourneyRepairRequest, assertJourneyRepairPlanCurrent,
  assessJourneyRepairCandidate } from './journey-repair-plan.js';

const recorded = JSON.parse(readFileSync(new URL('../../artifacts/gameplay-validation/2026-10-09T09-03-29-839Z-source-itinerary.json', import.meta.url)));
const route = recorded.routePlan;
const realBad = { narrative: recorded.error.rejectedNarrative };
const referenceDoc = readFileSync(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
const reference = { narrative: referenceDoc.match(/```text\r?\n([\s\S]*?)\r?\n```/u)[1].trim() };
const impairedReference = () => ({ narrative: reference.narrative.replace('进入扶手水道', '遥望扶手水道') });

test('真实684字失败稿精确修第3与第5段，不再只报笼统范围错误或重写全文', () => {
  const original = realBad.narrative;
  assert.equal((original.match(/\p{Script=Han}/gu) ?? []).length, 684);
  const plan = buildJourneyRepairPlan({ route, finalScene: realBad });
  assert.equal(plan.status, 'located-edit-pending');
  assert.deepEqual(plan.targets.map((target) => target.index), [2, 4]);
  assert.deepEqual(plan.lockedParagraphIndices, [0, 1, 3, 5]);
  assert.deepEqual(plan.targets[0].missingFactIds, route.steps[1].coreFactIds);
  assert.deepEqual(plan.targets[1].missingFactIds, []);
  assert.deepEqual(plan.nodes.map((node) => node.arrivalMissing), [false, true, true]);
  assert.deepEqual(plan.nodes[0].missingFactIds, []);
  for (const target of plan.targets) {
    assert.equal(original.slice(target.quotedSpan.start, target.quotedSpan.end), target.original);
    assert.equal(target.actualArrivalRequirement.completedTraversalRequired, true);
    assert.equal(target.contextIsFactualAuthority, false);
  }
  assert.equal(plan.modelCalls, 0);
  assert.equal(plan.textHttpCalls, 0);
  assert.equal(plan.publicationReady, false);
  assert.equal(plan.grantsOccurrence, false);
  assert.equal(plan.minimumNarrativeHan, 684);
  assert.equal(realBad.narrative, original);
  assert.ok(!plan.nodes.flatMap((node) => node.sourceFacts).some((fact) => /石质地面|脚踝|湿滑|湍急/u.test(fact.text)));
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene: realBad }).valid, false);
});

test('1131字原创控制仍经过实际到达与全部核心断言检验，不是模型验收成绩', () => {
  assert.equal((reference.narrative.match(/\p{Script=Han}/gu) ?? []).length, 1131);
  const result = verifyJourneyNarrativeBindings({ route, finalScene: reference });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.publicationReady, false);
  assert.equal(buildJourneyRepairPlan({ route, finalScene: reference }), null);
});

test('诊断分开完整所见和实际经过，引用跨度可原样回查', () => {
  const result = inspectJourneyNarrativeOccurrences({ route, finalScene: realBad });
  assert.equal(result.grantsOccurrence, false);
  assert.deepEqual(result.nodes.map((node) => node.arrivals.length), [0, 0, 0]);
  assert.deepEqual(result.nodes.map((node) => node.facts.filter((fact) => fact.isCore && fact.matches.length).length), [2, 0, 2]);
  for (const node of result.nodes) for (const fact of node.facts) for (const match of fact.matches) {
    assert.equal(realBad.narrative.slice(match.span.start, match.span.end), match.text);
  }
  const invalid = verifyJourneyNarrativeBindings({ route, finalScene: realBad });
  const details = invalid.errors.find((error) => error.code === 'journey_paragraph_ranges_invalid').details;
  assert.equal(details.length, 3);
  assert.deepEqual(details[2].paragraphIndices, [4, 5]);
  assert.equal(details[2].arrivalMissing, true);
  assert.deepEqual(details[2].missingFactIds, []);
});

test('调用方分片窗口只能建议编辑位置，原地文本不会被程序visited捐赠经过', () => {
  const staticScene = { narrative: '我看着圆柱水厅。\n\n我遥望扶手水道。\n\n我想去圆拱通道。' };
  const suggestedNodeRanges = route.steps.map((step, index) => ({ nodeId: step.nodeId,
    paragraphStart: index, paragraphEnd: index + 1 }));
  const plan = buildJourneyRepairPlan({ route, finalScene: staticScene, suggestedNodeRanges });
  assert.equal(plan.usedCallerHints, true);
  assert.deepEqual(plan.nodes.map((node) => node.arrivalMissing), [false, true, true]);
  assert.ok(plan.nodes.every((node) => node.grantsOccurrence === false));
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene: staticScene }).valid, false);
  assert.equal(buildJourneyRepairPlan({ finalScene: staticScene }), null);
});

test('没有实际地点或完整局部断言锚点，不按字数三等分制造修订位置', () => {
  const finalScene = { narrative: '我还在这里。\n\n我心里只想歇会儿。\n\n我仍不知道以后会怎样。' };
  const plan = buildJourneyRepairPlan({ route, finalScene });
  assert.equal(plan.status, 'structural-diagnosis-required');
  assert.equal(plan.targets.length, 0);
  assert.equal(plan.candidateNodeRanges, null);
});

test('短请求只含欠缺与须保留的完整源事实，保留原段而非整份档案或全文', () => {
  const plan = buildJourneyRepairPlan({ route, finalScene: realBad });
  const request = buildJourneyRepairRequest(plan);
  assert.ok(request.promptCharacters <= 1600);
  assert.ok(request.user.includes('左右都有细长深色扶手'));
  assert.ok(request.user.includes('右侧墙体有大曲面'));
  assert.ok(request.user.includes('一连串圆形拱洞沿水道延伸'));
  assert.ok(!request.user.includes('sourceIdentity'));
  assert.ok(!request.user.includes('visited'));
  assert.equal(request.plan.targets.length, 2);
  assert.equal(request.modelCalls, 0);
  assert.throws(() => buildJourneyRepairRequest(plan, { maximumCharacters: 500 }),
    { code: 'JOURNEY_REPAIR_PACKET_TOO_LARGE' });
});

test('定位编辑恢复实际到达，可通过完整经过复核；不插行进句或减少原正文', () => {
  const baseScene = impairedReference();
  const plan = buildJourneyRepairPlan({ route, finalScene: baseScene });
  assert.deepEqual(plan.targets.map((target) => target.index), [3]);
  assert.equal(plan.targets[0].actualArrivalRequirement.positionText, '扶手水道');
  const response = { replacements: [{ index: 3,
    text: plan.targets[0].original.replace('遥望扶手水道', '进入扶手水道') }] };
  const narrative = applyParagraphReplacements(plan, response);
  assert.equal(narrative, reference.narrative);
  const assessment = assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene: { narrative } });
  assert.equal(assessment.acceptedForWholeSceneValidation, true, JSON.stringify(assessment));
  assert.equal(assessment.fullyBound, true);
  assert.equal(assessment.publicationReady, false);
});

test('未来到达、没改善、擅改锁定段与旧计划均不能收口', () => {
  const baseScene = impairedReference();
  const plan = buildJourneyRepairPlan({ route, finalScene: baseScene });
  const unchanged = assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene: baseScene });
  assert.equal(unchanged.acceptedForWholeSceneValidation, false);
  assert.equal(unchanged.reason, 'journey-no-improvement');
  const future = { narrative: baseScene.narrative.replace('遥望扶手水道', '准备进入扶手水道') };
  assert.equal(assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene: future }).acceptedForWholeSceneValidation, false);
  const unauthorized = { narrative: reference.narrative.replace('竟有点舍不得走', '竟有点舍不得离开') };
  assert.equal(assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene: unauthorized }).reason, 'locked-paragraphs-changed');
  assert.throws(() => assertJourneyRepairPlanCurrent(plan, { route, finalScene: reference }),
    { code: 'JOURNEY_REPAIR_BASE_CHANGED' });
});

test('完整源事实与到达仍按当前节点复核，不能把图2对象补进图1换取收口', () => {
  const baseScene = impairedReference();
  const plan = buildJourneyRepairPlan({ route, finalScene: baseScene });
  const target = plan.targets[0];
  const mixed = { narrative: baseScene.narrative.replace(target.original,
    `${target.original.replace('遥望扶手水道', '进入扶手水道')}墙面和柱面各有狭长的矩形亮斑。`) };
  const assessment = assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene: mixed });
  assert.equal(assessment.acceptedForWholeSceneValidation, false);
  assert.ok(assessment.verification.errors.some((error) => error.code === 'journey_mixed_local_scene'));
});
