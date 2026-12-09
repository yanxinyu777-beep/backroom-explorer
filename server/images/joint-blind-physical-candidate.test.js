import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { buildJointBlindPhysicalCandidate, decodeJointBlindPhysicalCandidate,
  JOINT_BLIND_PHYSICAL_CANDIDATE_VERSION } from './joint-blind-physical-candidate.js';
import { buildGenerationLabelEvidence } from './generation-label-policy.js';
import { NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';

// Synthetic protocol pixels only. No photograph, scene quality or model
// accuracy is certified by these tests, and this candidate has no HTTP API.
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const originals = Promise.all(['#bbccee', '#ddccee', '#eeddcc'].map(background => sharp({ create: {
  width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
const copy = value => structuredClone(value);
const verdict = () => ({ images: ['wide', 'detail', 'closeup'].map((framing, index) => ({
  index, observed: `图${index}实际像素的空间、物件和光照。`, framing, counts: {}, issues: [], uncertain: false,
})), setIssues: [], nearPhysical: { originalIndex: 2, observed: '局部所见组件连为整体，底部承托清楚。',
  framing: 'closeup', issues: [], uncertain: false } });
const payload = (value = verdict(), finish_reason = 'stop') => ({ id: 'synthetic-response-only',
  model: 'glm-4.1v-thinking-flash', choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) }, finish_reason }] });
const makePlan = async options => buildJointBlindPhysicalCandidate(await originals, options);
function label(buffer) {
  const line = { text: 'AI生成', region: 'bottom-right', classification: 'known-generation-watermark',
    bounds: { x: 920, y: 980, width: 80, height: 20 } };
  return buildGenerationLabelEvidence({ available: true, complete: true, version: NATIVE_TEXT_DETECTOR_VERSION,
    assetHash: sha(buffer), width: 1024, height: 1024,
    scannedRegions: ['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
    watermarkDetected: true, hasReadableText: true, lines: [line], watermarkLines: [line], sceneText: [] });
}

test('candidate is source-blind and binds three distinct originals plus native near copies, no extra photos', async () => {
  const plan = await makePlan();
  assert.equal(plan.version, JOINT_BLIND_PHYSICAL_CANDIDATE_VERSION);
  assert.equal(plan.model, 'glm-4.1v-thinking-flash');
  assert.equal(plan.request.model, plan.model);
  assert.equal(plan.binding.originals.length, 3);
  assert.equal(new Set(plan.binding.originals.map(image => image.assetHash)).size, 3);
  assert.equal(plan.binding.inspectionViews.length, 2);
  assert.ok(plan.binding.inspectionViews.every(view => view.originalIndex === 2 && view.inspectionOnly));
  assert.equal(plan.request.messages[1].content.filter(part => part.type === 'image_url').length, 5);
  const text = plan.request.messages.map(message => typeof message.content === 'string' ? message.content
    : message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')).join('\n');
  assert.doesNotMatch(text, /C-770|瓷砖|洗手台|瓶盖|泵头|唯一场景材料|最终稿全文/u);
  assert.match(text, /不是新增照片/u);
  assert.equal(Object.isFrozen(plan.request.messages[1].content), true);
  assert.equal(sha(JSON.stringify(plan.request)), plan.requestHash);
});

test('one parent produces two explicitly shared observations, never independent or quality approval', async () => {
  const plan = await makePlan(); const raw = payload(); const result = await decodeJointBlindPhysicalCandidate(plan, raw);
  assert.equal(result.valid, true);
  assert.equal(result.grantsQualityApproval, false);
  assert.equal(result.independentRequestCount, 1);
  assert.equal(result.blindReview.sharedObservationParent, result.parentReceiptId);
  assert.equal(result.nearPhysical.sharedObservationParent, result.parentReceiptId);
  assert.equal(result.nearPhysical.originalIndex, 2);
  assert.notEqual(result.nearPhysical.version, 'one-original-physical-v2-framing');
  assert.equal(result.payloadHash, sha(JSON.stringify(raw)));
  assert.deepEqual(result.payload, raw);
  assert.deepEqual(result.protocolHolds, []);
});

test('same original repeated, too small or undecodable bytes never receive a bound plan', async () => {
  const buffers = await originals;
  await assert.rejects(buildJointBlindPhysicalCandidate([buffers[0], buffers[0], buffers[2]]), { code: 'JOINT_BLIND_PHYSICAL_INPUT' });
  await assert.rejects(buildJointBlindPhysicalCandidate(buffers.slice(0, 2)), { code: 'JOINT_BLIND_PHYSICAL_INPUT' });
  const small = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'red' } }).png().toBuffer();
  await assert.rejects(buildJointBlindPhysicalCandidate([buffers[0], buffers[1], small]), { code: 'JOINT_BLIND_PHYSICAL_INPUT' });
  await assert.rejects(buildJointBlindPhysicalCandidate([buffers[0], buffers[1], Buffer.from('not a native image')]), { code: 'JOINT_BLIND_PHYSICAL_INPUT' });
  await assert.rejects(makePlan({ evidence: 'a source hint must not silently enter the blind task' }), { code: 'JOINT_BLIND_PHYSICAL_INPUT' });
});

test('recompute actual request, originals and copy binding instead of trusting stored hashes', async () => {
  const plan = await makePlan();
  for (const alter of [
    changed => { changed.binding.inspectionViews[0].originalIndex = 0; },
    changed => { changed.binding.inspectionViews[1].roi.left++; },
    changed => { changed.request.messages[1].content.filter(part => part.type === 'image_url')[3].image_url.url = changed.request.messages[1].content.filter(part => part.type === 'image_url')[0].image_url.url; },
    changed => { changed.request.messages[1].content.filter(part => part.type === 'image_url')[2].image_url.url = changed.request.messages[1].content.filter(part => part.type === 'image_url')[1].image_url.url; },
    changed => { changed.request.messages[0].content += ' 某来源要求图里有椅子'; },
    changed => { changed.request.model = changed.model = 'unapproved-model'; },
  ]) {
    const changed = copy(plan); alter(changed);
    changed.requestHash = sha(JSON.stringify(changed.request));
    changed.bindingHash = sha(JSON.stringify(changed.binding));
    await assert.rejects(decodeJointBlindPhysicalCandidate(changed, payload()), { code: 'JOINT_BLIND_PHYSICAL_BINDING' });
  }
});

test('non-stop, missing finish, extra choices and mismatched provider model hold without losing raw response', async () => {
  const plan = await makePlan();
  for (const alter of [
    value => { value.choices[0].finish_reason = 'length'; },
    value => { delete value.choices[0].finish_reason; },
    value => { value.truncated = true; },
    value => { value.choices.push(copy(value.choices[0])); },
    value => { value.model = 'different-model'; },
  ]) {
    const raw = payload(); alter(raw);
    const result = await decodeJointBlindPhysicalCandidate(plan, raw);
    assert.equal(result.valid, false); assert.ok(result.protocolHolds.length);
    assert.deepEqual(result.payload, raw); assert.equal(result.grantsQualityApproval, false);
  }
});

test('unknown nonempty negative fields at every level hold, retaining complete raw content', async () => {
  const plan = await makePlan();
  for (const alter of [
    value => { value.negativeFinding = 'a reflected person is present'; },
    value => { value.images[1].unsupportedWarning = 'watermark seen'; },
    value => { value.nearPhysical.extraIssue = 'floating component'; },
    value => { value.images[0].issues = ['actual bad geometry']; value.tail = { warning: 'must not disappear' }; },
  ]) {
    const value = verdict(); alter(value); const raw = payload(value);
    const result = await decodeJointBlindPhysicalCandidate(plan, raw);
    assert.equal(result.valid, false); assert.ok(result.protocolHolds.some(hold => hold.includes('unknown')));
    assert.equal(result.rawContent, raw.choices[0].message.content);
    assert.deepEqual(result.payload, raw);
  }
});

test('wrong near original, wrong image indices and missing flat verdict are not repaired by guessing', async () => {
  const plan = await makePlan();
  for (const alter of [
    value => { value.nearPhysical.originalIndex = 0; },
    value => { value.images[0].index = 2; },
    value => { delete value.nearPhysical; },
    value => { value.nearPhysical = { images: [] }; },
    value => { value.nearPhysical.uncertain = 'false'; },
    value => { value.nearPhysical.issues = ''; },
  ]) {
    const value = verdict(); alter(value); const result = await decodeJointBlindPhysicalCandidate(plan, payload(value));
    assert.equal(result.valid, false); assert.ok(result.protocolHolds.length);
  }
});

test('both source-blind and near physical negatives reject, even when the other component is empty', async () => {
  const plan = await makePlan();
  for (const alter of [
    value => { value.images[0].issues.push('actual unwanted person'); },
    value => { value.setIssues.push('two images show contradictory geometry'); },
    value => { value.nearPhysical.observed = '实际有漂浮瓶盖，缺少连接。'; },
    value => { value.nearPhysical.uncertain = true; },
  ]) {
    const value = verdict(); alter(value); const result = await decodeJointBlindPhysicalCandidate(plan, payload(value));
    assert.equal(result.valid, false); assert.deepEqual(result.protocolHolds, []);
    assert.ok(result.blindReview.images.some(image => image.issues.length) || result.blindReview.setIssues.length || result.nearPhysical.issues.length);
  }
});

test('previous same-plan holds and negatives survive empty later issues, without trusting mutable valid flags', async () => {
  const plan = await makePlan();
  const value = verdict(); value.nearPhysical.issues.push('actual prior disconnected component');
  const negative = await decodeJointBlindPhysicalCandidate(plan, payload(value));
  const mutable = copy(negative); mutable.valid = true; mutable.nearPhysical.issues = [];
  const result = await decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [mutable] });
  assert.equal(result.valid, false);
  assert.ok(result.nearPhysical.issues.includes('actual prior disconnected component'));
  const unknown = verdict(); unknown.newNegative = 'actual earlier unparsed warning';
  const held = await decodeJointBlindPhysicalCandidate(plan, payload(unknown));
  const retained = await decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [held] });
  assert.equal(retained.valid, false); assert.ok(retained.protocolHolds.some(hold => hold.includes('unknown')));
});

test('previous history remains bound to this exact plan and payload, never contaminating another set', async () => {
  const plan = await makePlan(); const previous = await decodeJointBlindPhysicalCandidate(plan, payload());
  const buffers = await originals; const otherPlan = await buildJointBlindPhysicalCandidate([buffers[1], buffers[0], buffers[2]]);
  await assert.rejects(decodeJointBlindPhysicalCandidate(otherPlan, payload(), { previousReceipts: [previous] }), { code: 'JOINT_BLIND_PHYSICAL_BINDING' });
  const changed = copy(previous); changed.payload.choices[0].message.content = '{}';
  await assert.rejects(decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [changed] }), { code: 'JOINT_BLIND_PHYSICAL_BINDING' });
});

test('strict single complete JSON accepts one complete thinking wrapper, not optimistic replacement or unfinished wrappers', async () => {
  const plan = await makePlan();
  assert.equal((await decodeJointBlindPhysicalCandidate(plan, payload(`<think>private reasoning</think>\n\`\`\`json\n${JSON.stringify(verdict())}\n\`\`\``))).valid, true);
  for (const raw of [`<think>unfinished${JSON.stringify(verdict())}`, `${JSON.stringify(verdict())}\n${JSON.stringify(verdict())}`,
    `<think>a<think>b</think>${JSON.stringify(verdict())}`]) {
    const result = await decodeJointBlindPhysicalCandidate(plan, payload(raw));
    assert.equal(result.valid, false); assert.ok(result.protocolHolds.length);
  }
});

test('exact AI corner allowance stays original-bound and requires independent explicit overlay answers', async () => {
  const buffers = await originals; const allowed = label(buffers[2]); assert.ok(allowed);
  const plan = await makePlan({ generationLabels: [null, null, allowed] });
  const missing = await decodeJointBlindPhysicalCandidate(plan, payload());
  assert.equal(missing.valid, false); assert.ok(missing.protocolHolds.some(hold => hold.includes('overlay')));
  const value = verdict(); value.images[2].otherOverlaySeen = false; value.nearPhysical.otherOverlaySeen = false;
  assert.equal((await decodeJointBlindPhysicalCandidate(plan, payload(value))).valid, true);
  value.nearPhysical.otherOverlaySeen = true;
  assert.equal((await decodeJointBlindPhysicalCandidate(plan, payload(value))).valid, false);
  await assert.rejects(buildJointBlindPhysicalCandidate([buffers[2], buffers[1], buffers[0]], {
    generationLabels: [null, null, allowed] }), { code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID' });
});

test('duplicate JSON keys cannot erase a prior negative before existing parsers see it', async () => {
  const plan = await makePlan();
  const raw = JSON.stringify(verdict()).replace('"issues":[]', '"issues":["actual earlier person"],"issues":[]');
  const result = await decodeJointBlindPhysicalCandidate(plan, payload(raw));
  assert.equal(result.valid, false); assert.ok(result.protocolHolds.some(hold => hold.includes('duplicate')));
  assert.equal(result.rawContent, raw);
  const retained = await decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [result] });
  assert.equal(retained.valid, false); assert.ok(retained.protocolHolds.some(hold => hold.includes('duplicate')));
});

test('explicit negative overlay verdict is a veto even without a label allowance or issue text', async () => {
  const plan = await makePlan(); const value = verdict(); value.images[0].unapprovedOverlayAbsent = false;
  const result = await decodeJointBlindPhysicalCandidate(plan, payload(value));
  assert.equal(result.valid, false); assert.ok(result.blindReview.images[0].issues.length);
  const unknown = verdict(); unknown.authorized = false;
  assert.ok((await decodeJointBlindPhysicalCandidate(plan, payload(unknown))).protocolHolds.some(hold => hold.includes('unknown')));
});

test('transitive raw history, not derived optimism, retains first-response rejection after two later responses', async () => {
  const plan = await makePlan(); const value = verdict(); value.nearPhysical.issues.push('actual disconnected part');
  const first = await decodeJointBlindPhysicalCandidate(plan, payload(value));
  const second = await decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [first] });
  const third = await decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [second] });
  assert.equal(third.valid, false); assert.ok(third.nearPhysical.issues.includes('actual disconnected part'));
  assert.equal(third.history.length, 2);
  const erased = copy(second); erased.history = [];
  await assert.rejects(decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [erased] }), { code: 'JOINT_BLIND_PHYSICAL_BINDING' });
});

test('escaped duplicate names, unknown false flags and malformed old receipts fail closed', async () => {
  const plan = await makePlan();
  const raw = JSON.stringify(verdict()).replace('"issues":[]', '"issues":["earlier issue"],"\\u0069ssues":[]');
  const result = await decodeJointBlindPhysicalCandidate(plan, payload(raw));
  assert.equal(result.valid, false); assert.ok(result.protocolHolds.some(hold => hold.includes('duplicate')));
  for (const previous of [{}, { history: [] }, { payload: null }, { payload: {}, history: 'not an array' }]) {
    await assert.rejects(decodeJointBlindPhysicalCandidate(plan, payload(), { previousReceipts: [previous] }), { code: 'JOINT_BLIND_PHYSICAL_BINDING' });
  }
});
