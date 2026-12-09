import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { readFile, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { observeSingleOpenings, parseSingleOpeningObservation, SINGLE_OPENING_VERSION,
  VISIBLE_CUES_OPENING_VERSION, UNIFORM_ARRAY_OPENING_VERSION, clarifySingleOpeningObservation,
  projectOpeningReceipt, openingClarificationTargets, independentOpeningTargets } from './single-opening-observation.js';
import { createPixelObservationStore } from './pixel-observation-store.js';
import { reviewPixelGroundedSceneImageSet, replayStoredReviewProtocol, VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from './scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';

const actualResponse = async () => JSON.parse(await readFile(new URL('../../test/fixtures/window-presence-response-v1.json', import.meta.url), 'utf8'));
const actualPixels = async () => readFile(new URL('../../test/fixtures/window-presence-original-v1.img', import.meta.url));

test('Level 614 的真实尾注不清除，两个已定位候选同时交给独立整图检查', () => {
  const positions = ['右侧木屋中部墙面', '中间偏左木屋墙面'];
  const content = JSON.stringify({ windows: positions.map(position => ({ position, present: true,
    visible: '矩形木质窗框，透光结构' })), mirrors: [], uncertain: [] });
  const rawFinal = `${content}\n（注：因原图细节需精准判断，此处基于视觉观察推测符合条件的窗户存在，若实际无则可调整为空数组；镜子确无符合条件目标故列为空。）`;
  const parsed = parseSingleOpeningObservation(rawFinal, { version: SINGLE_OPENING_VERSION });
  const receipt = { ...parsed, version: SINGLE_OPENING_VERSION, rawFinal,
    termination: { version: 'visual-response-stop-v1', finishReason: 'stop', complete: true } };
  assert.equal(parsed.pendingPresenceReview, true);
  assert.equal(parsed.uncertain, true);
  assert.deepEqual(openingClarificationTargets(receipt), []);
  assert.deepEqual(independentOpeningTargets(receipt), positions);
  assert.deepEqual(independentOpeningTargets({ ...receipt, rawFinal: `${content}（注：推测有镜子，另有后墙反光未辨明。）` }), []);
  assert.deepEqual(independentOpeningTargets({ ...receipt, rawFinal: content.replace('"uncertain":[]', '"uncertain":true') }), []);
});

test('C-945 留存答复仍是不确定；新协议只收真正有窗镜歧义的部位，碎玻璃不是独立窗形依据', () => {
  // Exact C-945 model final, archived without promoting it or calling its provider.
  const raw = '{"windows":[{"position":"右侧墙面","present":true,"visible":"带有破损和红色涂鸦的玻璃结构"}],"mirrors":[],"uncertain":["左侧远处的门","中间的木质柜体","地面"]}';
  const old = parseSingleOpeningObservation(raw, { version: UNIFORM_ARRAY_OPENING_VERSION });
  assert.equal(old.uncertain, true); assert.equal(old.presenceClaims[0].evidenceState, 'visible-cues');
  const read = value => parseSingleOpeningObservation(value, { version: SINGLE_OPENING_VERSION });
  const projected = read(raw);
  assert.deepEqual(projected.scopeExcludedUncertainty, ['左侧远处的门', '中间的木质柜体', '地面']);
  assert.equal(projected.authorityObserved, ''); assert.equal(projected.pendingPresenceReview, true);
  const concrete = raw.replace('带有破损和红色涂鸦的玻璃结构', '黑色窗框内有开裂玻璃和红色痕迹');
  assert.equal(read(concrete).pendingPresenceReview, false);
  assert.equal(read(concrete).grantsQualityApproval, false);
  for (const info of ['门上的亮矩形', '中间未知的反光表面', '地面映出墙壁倒影', '右侧靠窗亮面看不清']) {
    assert.equal(read(concrete.replace('左侧远处的门', info)).pendingPresenceReview, true, info);
  }
});

test('同一原图一次有定位的补看可解释疑点，不借其他位置、未结束答复或空数组洗掉原观察', async () => {
  const targets = ['后墙的亮矩形']; const buffer = Buffer.from('synthetic-targeted-clarification');
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-clarification-')) });
  const reply = (content, stop = 'stop') => ({ choices: [{ finish_reason: stop, message: { content: JSON.stringify(content) } }] });
  const model = VISUAL_REVIEW_MODEL;
  const original = await observeSingleOpenings(buffer, { model, observationStore,
    request: async () => reply({ windows: [], mirrors: [], uncertain: targets }) });
  const originalBytes = JSON.stringify(await observationStore.read({ buffers: [buffer], labels: [], model, version: SINGLE_OPENING_VERSION }));
  for (const [label, rows, stop] of [
    ['unmatched', [{ target: targets[0], position: '左墙', kind: 'other', visible: '门扇边有把手和铰链' }], 'stop'],
    ['empty', [], 'stop'],
    ['truncated', [{ target: targets[0], position: '后墙', kind: 'other', visible: '门扇边有把手和铰链' }], 'length'],
    ['weak', [{ target: targets[0], position: '后墙', kind: 'other', visible: '不是镜子，应该是灯' }], 'stop'],
  ]) {
    const bytes = Buffer.from(label); let calls = 0;
    const first = await observeSingleOpenings(bytes, { model, observationStore,
      request: async () => reply({ windows: [], mirrors: [], uncertain: targets }) });
    const pending = await clarifySingleOpeningObservation(bytes, first, { model, observationStore,
      request: async () => { calls++; return reply({ resolutions: rows }, stop); } });
    assert.equal(pending.pendingPresenceReview, true, label);
    assert.equal(pending.grantsQualityApproval, false);
    assert.strictEqual(await clarifySingleOpeningObservation(bytes, pending, { model, observationStore,
      request: () => assert.fail('resolved or inconclusive result must not be rerolled') }), pending);
    assert.equal(calls, 1);
  }
  const clarified = await clarifySingleOpeningObservation(buffer, original, { model, observationStore,
    request: async body => {
      assert.equal(body.messages[1].content.filter(({ type }) => type === 'image_url').length, 1);
      assert.match(body.messages[1].content[1].text, /后墙的亮矩形/u);
      return reply({ resolutions: [{ target: targets[0], position: '后墙', kind: 'other', visible: '门扇边有把手和铰链' }] });
    } });
  assert.equal(clarified.pendingPresenceReview, false);
  assert.equal(clarified.grantsQualityApproval, false);
  assert.deepEqual(clarified.clarifiedTargets, targets);
  assert.equal(projectOpeningReceipt(clarified).pendingPresenceReview, false);
  assert.equal(JSON.stringify(await observationStore.read({ buffers: [buffer], labels: [], model, version: SINGLE_OPENING_VERSION })), originalBytes);
});

test('C-868 的旧布尔协议答复保持无效；新协议显式列表只解析本次明确的疑点', () => {
  const raw = '{\n  "windows": [],\n  "mirrors": [],\n  "uncertain": []\n}';
  for (const version of [undefined, VISIBLE_CUES_OPENING_VERSION]) {
    assert.throws(() => parseSingleOpeningObservation(raw, { version }), { reviewFailurePhase: 'openings_fields' });
  }
  const options = { version: SINGLE_OPENING_VERSION };
  const observed = parseSingleOpeningObservation(raw, options);
  assert.equal(observed.uncertain, false); assert.equal(observed.grantsQualityApproval, false);
  const doubtful = parseSingleOpeningObservation('{"windows":[],"mirrors":[],"uncertain":["左侧亮矩形看不清"]}', options);
  assert.equal(doubtful.pendingPresenceReview, true); assert.ok(doubtful.issues.includes('左侧亮矩形看不清'));
  for (const invalid of ['{"windows":[],"mirrors":[]}', '{"windows":[],"mirrors":[],"uncertain":[false]}',
    '{"windows":[],"mirrors":[],"uncertain":[],"note":"左侧看不清"}', '{"windows":[],"mirrors":[],"uncertain":"false"}']) {
    assert.throws(() => parseSingleOpeningObservation(invalid, options), { code: 'IMAGE_REVIEW_INVALID' });
  }
});

test('新版审图在一个原图请求内解析列表，拒绝未结束答复且仅留像素观察', async () => {
  const raw = '{"windows":[],"mirrors":[],"uncertain":[]}';
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-array-protocol-')) });
  let calls = 0;
  const run = (bytes, finish) => observeSingleOpenings(Buffer.from(bytes), {
    model: VISUAL_REVIEW_MODEL, maxTokens: 4096, observationStore, request: async body => {
      calls++; assert.match(body.messages[1].content[1].text, /三个键都是列表/u);
      return { choices: [{ message: { content: raw }, finish_reason: finish }] };
    },
  });
  await assert.rejects(run('truncated', 'length'), { code: 'IMAGE_REVIEW_INCOMPLETE' });
  const observation = await run('complete', 'stop');
  assert.equal(observation.version, SINGLE_OPENING_VERSION);
  assert.equal(observation.grantsQualityApproval, false);
  assert.deepEqual(await run('complete', 'stop'), observation);
  assert.equal(calls, 2);
});
test('retained real model position claim remains visible but never becomes an independently established window', async () => {
  const fixture = await actualResponse(); const parsed = parseSingleOpeningObservation(fixture.finalContent);
  assert.deepEqual(parsed.windows, ['左墙上方']); assert.equal(parsed.uncertain, false);
  assert.equal(parsed.pendingPresenceReview, true); assert.equal(parsed.authorityObserved, '');
  assert.equal(parsed.presenceClaims[0].source, 'vision-model-original-pixels');
  assert.equal(parsed.presenceClaims[0].evidenceState, 'location-only');
  assert.equal(parsed.presenceClaims[0].independentFact, false); assert.equal(parsed.grantsQualityApproval, false);
  for (const presence of [false, 'true', undefined]) {
    assert.throws(() => parseSingleOpeningObservation(JSON.stringify({ windows: [{ position: '左墙上方', present: presence }], mirrors: [], uncertain: false })),
      { code: 'IMAGE_REVIEW_INVALID' });
  }
  assert.throws(() => parseSingleOpeningObservation('{"windows":[],"mirrors":[],"uncertain":"false"}'), { code: 'IMAGE_REVIEW_INVALID' });
});
test('single completed JSON plus actual parenthetical tail preserves presence but NEVER creates absence approval', async () => {
  const raw = '{"windows":["中间墙面"],"mirrors":[],"uncertain":false}\n（注：中间墙面有窗户，其他墙面无镜子。）';
  const parsed = parseSingleOpeningObservation(raw);
  assert.deepEqual(parsed.windows, ['中间墙面']); assert.equal(parsed.uncertain, true); assert.equal(parsed.grantsQualityApproval, false);
  assert.equal(parseSingleOpeningObservation('{"windows":[],"mirrors":[],"uncertain":false}\n（注：有未结构化补充。）').uncertain, true);
  for (const invalid of ['说明：' + raw, raw + '\n{"windows":[],"mirrors":[],"uncertain":false}',
    '{"windows":[],"mirrors":[],"uncertain":false}\n（注：{"windows":[]}）']) {
    assert.throws(() => parseSingleOpeningObservation(invalid), { code: 'IMAGE_REVIEW_INVALID' });
  }
  const record = { model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
    history: [{ phase: 'openings_json', finalContent: raw, finalAvailable: true, truncated: false, finishReason: 'stop', finalCharacters: raw.length }] };
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-replay-protocol-')) });
  const review = await replayStoredReviewProtocol(record, [Buffer.from('wide'), Buffer.from('surface'), Buffer.from('near')],
    { evidence: '封闭白墙房间', observationStore, amendmentStore: { read: async () => [] } });
  assert.equal(review.valid, false); assert.equal(review.incompletePixelReview, true);
  assert.deepEqual(review.images.map((image) => image.index), [0]);
  assert.equal(review.images[0].uncertain, true);
  assert.match(review.images[0].issues.join('；'), /模型位置断言|待复核/u);
  assert.doesNotMatch(review.images[0].issues.join('；'), /观测到无依据窗户/u);
});
test('targeted original-only observation has no source/story hints; exact same pixels reuse facts, not approval', async () => {
  const fixture = await actualResponse(); const buffer = await actualPixels(); let requests = 0;
  assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'), fixture.assetHash);
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-observation-')) });
  const options = { model: fixture.model, maxTokens: 4096, observationStore, request: async (body) => {
    requests++; assert.equal(body.messages[1].content.filter((item) => item.type === 'image_url').length, 1);
    assert.doesNotMatch(JSON.stringify(body.messages.filter((message) => message.role === 'system')), /卫生间|封闭|C-770|正确|通过/u);
    return { choices: [{ message: { content: fixture.finalContent }, finish_reason: 'stop' }] };
  } };
  const first = await observeSingleOpenings(buffer, options); const next = await observeSingleOpenings(buffer, options);
  assert.deepEqual(next.windows, ['左墙上方']); assert.equal(first.grantsQualityApproval, false); assert.equal(requests, 1);
});
test('normal fresh gate retains a known real model location-only response as uncertainty, not approval or a confirmed source fact', async () => {
  const fixture = await actualResponse(); const buffer = await actualPixels(); let requests = 0;
  // Only a broad caption after an anchored doubt does not resolve it; the
  // already reserved blind call must provide explicit same-frame evidence.
  const budget = new GenerationBudget({ limits: { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 4, totalMs: 60000, textMs: 0 } });
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-production-')) });
  const previousKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-protocol-response-not-live-call';
  try {
    const review = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet([buffer, Buffer.from('surface-test'), Buffer.from('near-test')], {
      evidence: '封闭狭小的卫生间，白瓷砖，灯光，洗手台与浴缸。',
      finalText: '我留在狭小的白瓷砖卫生间里，看着洗手台与浴缸。', observationStore,
      amendmentStore: { read: async () => [] }, cooldown: { ready: async () => {}, defer: () => 0 },
      fetchImpl: async () => {
        requests++;
        assert.ok(requests < 4, 'Unresolved presence must not reach final approval');
        const content = requests === 1 ? fixture.finalContent : JSON.stringify(requests === 2
          ? { observed: '洗手池盆面近景。', framing: 'closeup', issues: [], uncertain: false }
          : { images: [0, 1, 2].map((index) => ({ index, observed: '无特指窗镜的通用描述。',
            framing: ['wide', 'detail', 'closeup'][index], issues: [], uncertain: false })), setIssues: [] });
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(review.valid, false); assert.equal(review.incompletePixelReview, true);
    assert.equal(review.images[0].uncertain, true);
    assert.match(review.images[0].issues.join('；'), /模型位置断言|待复核/u);
    assert.doesNotMatch(review.images[0].issues.join('；'), /观测到无依据窗户/u);
    assert.equal(requests, 3); assert.equal(budget.used.visionHttp, 3);
  } finally { if (previousKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previousKey; }
});
