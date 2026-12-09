import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { buildPixelInspectionViews, inspectionViewReceipts } from './pixel-inspection-views.js';
import { SINGLE_PHYSICAL_VERSION } from './single-pixel-physical.js';
import { SINGLE_OPENING_VERSION } from './single-opening-observation.js';
import { VISUAL_TERMINATION_VERSION } from './visual-termination.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../generation-budget.js';
import { reviewPixelGroundedSceneImageSet, parsePixelObservationReview, enforceObservedObjectAuthority,
  validateStoredSceneReview, replayStoredReviewProtocol, PIXEL_OBSERVATION_VERSION, VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION } from './scene-visual-review.js';

process.env.BIGMODEL_API_KEY = 'offline-pixel-first-fixture-only';
const termination = () => ({ version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true });
// A stub ONLY for protocol/scene-binding tests. Real visual acceptance uses
// the default provider observer; these synthetic pictures prove no quality.
async function physicalFixture(buffer) {
  return { version: SINGLE_PHYSICAL_VERSION, model: VISUAL_REVIEW_MODEL, termination: termination(),
    assetHash: crypto.createHash('sha256').update(buffer).digest('hex'),
    inspectionViews: inspectionViewReceipts(await buildPixelInspectionViews([buffer])),
    observed: '协议模拟的洗手池，不代表实际图片质量验收。', framing: 'closeup', issues: [], uncertain: false, valid: true };
}
async function openingFixture(buffer) {
  return { version: SINGLE_OPENING_VERSION, model: VISUAL_REVIEW_MODEL, termination: termination(),
    assetHash: crypto.createHash('sha256').update(buffer).digest('hex'),
    windows: [], mirrors: [], uncertain: false, grantsQualityApproval: false };
}
const response = (content) => ({ ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }] }) });
function observationStore() {
  const records = new Map();
  const key = (input) => `${input.version}:${JSON.stringify(input.labels)}:${input.buffers.map((buffer) => crypto.createHash('sha256').update(buffer).digest('hex')).join(':')}`;
  return { read: async (input) => records.has(key(input)) ? structuredClone(records.get(key(input))) : null,
    record: async (input, value) => records.set(key(input), structuredClone(value)) };
}
function sample() {
  const buffers = [0, 1, 2].map((index) => Buffer.from(`${crypto.randomUUID()}-${index}`));
  const pixels = { images: [
    { index: 0, observed: '卫生间全景，白瓷砖墙面围着洗手池和浴缸，白光均匀。', framing: 'wide', issues: [], uncertain: false },
    { index: 1, observed: '白色瓷砖表面与拼缝细节。', framing: 'detail', issues: [], uncertain: false },
    { index: 2, observed: '洗手池近景，背景白瓷砖墙面，白光均匀。', framing: 'closeup', issues: [], uncertain: false },
  ], setIssues: [] };
  return { buffers, pixels, options: { evidence: '卫生间里有洗手台和浴缸，白瓷砖墙，白光。',
    finalText: '我站在卫生间里，看着白瓷砖墙、洗手台与浴缸，白光照在墙面。',
    shots: ['', '瓷砖', '洗手台'], physicalObserver: { observe: physicalFixture, localOnly: true },
    openingObserver: { observe: openingFixture, localOnly: true },
    observationStore: observationStore(), cooldown: { ready: async () => {}, defer: () => 0 } } };
}

test('首次真实审图请求不带剧情/来源/镜头答案；两阶段只用原预算，保留独立实际所见', async () => {
  const fixture = sample(); const bodies = []; const budget = new GenerationBudget();
  const result = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, fetchImpl: async (_, options) => { const body = JSON.parse(options.body); bodies.push(body); return response(fixture.pixels); },
  }));
  assert.equal(result.valid, true); assert.equal(bodies.length, 2); assert.equal(budget.used.visionHttp, 2);
  const first = bodies[0].messages.flatMap((message) => typeof message.content === 'string' ? [message.content]
    : message.content.filter((item) => item.type === 'text').map((item) => item.text)).join('；');
  assert.doesNotMatch(first, /卫生间|洗手台|洗手池|浴缸|瓷砖|唯一场景材料|本图镜头主体/u);
  assert.match(JSON.stringify(bodies[1]), /独立像素观察|唯一场景材料/u);
  assert.equal(result.pixelObservation.version, PIXEL_OBSERVATION_VERSION);
  assert.equal(result.images[0].observed, fixture.pixels.images[0].observed);
});

test('默认完整通路用单图门窗、单图构造、三图盲审、来源对照四次请求，不把检视副本列成新镜头', async () => {
  const fixture = sample(); const bodies = []; const budget = new GenerationBudget();
  const result = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, physicalObserver: undefined, openingObserver: undefined,
    fetchImpl: async (_, options) => {
      const body = JSON.parse(options.body); bodies.push(body);
      return response(bodies.length === 1 ? { windows: [], mirrors: [], uncertain: false }
        : bodies.length === 2 ? { observed: '协议模拟的洗手池，不作为图片质量验收。', framing: 'closeup', issues: [], uncertain: false } : fixture.pixels);
    },
  }));
  assert.equal(result.valid, true); assert.equal(bodies.length, 4); assert.equal(budget.used.visionHttp, 4);
  assert.equal(bodies[0].messages[1].content.filter((item) => item.type === 'image_url').length, 1);
  assert.match(JSON.stringify(bodies[1]), /不输出images数组或编号/u);
  assert.doesNotMatch(JSON.stringify(bodies[0]), /卫生间|洗手台|浴缸|唯一场景材料/u);
  assert.equal(bodies[2].messages[1].content.filter((item) => item.type === 'image_url').length, 3);
  assert.match(JSON.stringify(bodies[3]), /唯一场景材料/u);
  assert.ok(JSON.stringify(bodies[3]).includes(fixture.options.finalText));
  assert.equal(result.fullFinalTextHash, crypto.createHash('sha256').update(fixture.options.finalText).digest('hex'));
});

test('已定位的疑点进入已预约的三图盲审，缺项或真实多余窗仍不会到终审', async () => {
  for (const outcome of ['confirmed-other', 'unsupported-window', 'missing-target']) {
    const fixture = sample(); const bodies = []; const budget = new GenerationBudget();
    const checked = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
      ...fixture.options, physicalObserver: undefined, openingObserver: undefined,
      fetchImpl: async (_, options) => {
        const body = JSON.parse(options.body); bodies.push(body);
        if (bodies.length === 1) return response({ windows: [], mirrors: [], uncertain: ['后墙的亮矩形'] });
        if (bodies.length === 2) return response({ observed: fixture.pixels.images[2].observed,
          framing: 'closeup', issues: [], uncertain: false });
        if (bodies.length === 3 && outcome !== 'missing-target') return response({ ...fixture.pixels,
          openingInspections: [{ index: 0, unresolved: [], resolutions: [{ target: '后墙的亮矩形', position: '后墙',
            ...(outcome === 'unsupported-window' ? { kind: 'window', visible: '矩形窗框内分隔成四格玻璃' }
              : { kind: 'other', visible: '门扇右边有把手和铰链' }) }] }] });
        return response(fixture.pixels);
      },
    }));
    assert.match(JSON.stringify(bodies[2]), /同一位置/u);
    assert.equal(bodies[2].messages[1].content.filter((item) => item.type === 'image_url').length, 3);
    assert.doesNotMatch(JSON.stringify(bodies[2]), /卫生间|唯一场景材料/u);
    if (outcome !== 'confirmed-other') {
      assert.equal(checked.valid, false);
      assert.equal(checked.pendingPresenceReview, outcome === 'missing-target');
      if (outcome === 'unsupported-window') assert.match(checked.images[0].issues.join('；'), /无依据窗户/u);
      assert.equal(bodies.length, 3);
      continue;
    }
    assert.equal(checked.valid, true);
    assert.equal(bodies.length, 4);
    assert.equal(budget.used.visionHttp, 4);
    assert.match(JSON.stringify(bodies[3]), /唯一场景材料/u);
    assert.deepEqual(checked.pixelObservation.openingObservation.clarifiedTargets, ['后墙的亮矩形']);
  }
});

test('四个新阶段的任何前段重试不能挤占必做后段；传输或盲审格式失败保留真实已耗数', async () => {
  for (const failedStage of [1, 3]) {
    const fixture = sample(); const budget = new GenerationBudget(); let calls = 0;
    await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
      ...fixture.options, physicalObserver: undefined, openingObserver: undefined,
      fetchImpl: async () => {
        calls++;
        if (calls === failedStage) return failedStage === 1
          ? { ok: false, status: 503, json: async () => ({}) } : response('{}');
        return response(calls === 1 ? { windows: [], mirrors: [], uncertain: false }
          : calls === 2 ? { observed: fixture.pixels.images[2].observed, framing: 'closeup', issues: [], uncertain: false }
            : fixture.pixels);
      },
    })), { code: failedStage === 1 ? 'IMAGE_REVIEW_UNAVAILABLE' : 'IMAGE_REVIEW_INVALID' });
    assert.equal(calls, failedStage); assert.equal(budget.used.visionHttp, failedStage);
    assert.equal(budget.limits.visionHttp, 4);
  }
});

test('四个未缓存阶段只有三次剩余额度时，第一HTTP之前就hold，不先花完才发现终审缺额', async () => {
  const fixture = sample(); const budget = new GenerationBudget(); budget.used.visionHttp = 1; let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, physicalObserver: undefined, openingObserver: undefined,
    fetchImpl: async () => { calls++; assert.fail('Known stage shortage cannot start HTTP'); },
  })), { code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 4, remainingRequests: 3 });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 1); assert.deepEqual(budget.requests, []);
});

test('只换近景复用未变原像素观察，仍用新原图及全文源对照，不复用旧整组通过结论', async () => {
  const fixture = sample(); let phaseCalls = 0;
  const fetchImpl = async (_, options) => {
    phaseCalls++;
    const text = JSON.stringify(JSON.parse(options.body).messages);
    return response(text.includes('不输出images数组或编号')
      ? { observed: '洗手池及其白色瓷砖背景，协议模拟而非实际审美验收。', framing: 'closeup', issues: [], uncertain: false }
      : fixture.pixels);
  };
  assert.equal((await reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture.options, physicalObserver: undefined, fetchImpl })).valid, true);
  assert.equal(phaseCalls, 3);
  const changed = [...fixture.buffers]; changed[2] = Buffer.from(`replacement-${crypto.randomUUID()}`);
  const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, visionHttp: 2 } });
  const result = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(changed, {
    ...fixture.options, physicalObserver: undefined, fetchImpl,
    evidence: `${fixture.options.evidence}物资未被取走。`,
  }));
  assert.equal(result.valid, true); assert.equal(phaseCalls, 5); assert.equal(budget.used.visionHttp, 2);
  assert.notEqual(result.pixelObservation.assetHashes[2], crypto.createHash('sha256').update(fixture.buffers[2]).digest('hex'));
  assert.equal(result.pixelObservation.assetHashes[0], crypto.createHash('sha256').update(fixture.buffers[0]).digest('hex'));
});

test('三张全是洗手台不能被空issues批准；正确特写不必含全部设施', async () => {
  const fixture = sample(); fixture.pixels.images[0].observed = '洗手池中景，白色瓷砖墙，白光。'; fixture.pixels.images[0].framing = 'medium';
  let calls = 0; const budget = new GenerationBudget();
  const result = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, fetchImpl: async () => { calls++; return response(fixture.pixels); },
  }));
  assert.equal(result.valid, false); assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
  assert.match(result.images[0].issues.join('；'), /全景取景太近|关键对象浴缸/u);
  assert.deepEqual(result.images[1].issues, []);
});

test('盲审看到的镜柜/窗户/玻璃隔断没有依据时就地拒绝，不再请求带来源的模型来改口', async () => {
  const fixture = sample(); fixture.pixels.images[0].observed += '墙面上有镜柜，窗户旁是玻璃隔断。';
  let calls = 0; const result = await reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, fetchImpl: async () => { calls++; return response(fixture.pixels); },
  });
  assert.equal(result.valid, false); assert.equal(calls, 1);
  assert.match(result.images[0].issues.join('；'), /镜子|窗户|玻璃隔断/u);
});

test('正文变化可复用同原图的独立观察，但必须重新对照，不复用旧通过意见', async () => {
  const fixture = sample(); let calls = 0;
  const fetchImpl = async () => { calls++; return response(fixture.pixels); };
  assert.equal((await reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture.options, fetchImpl })).valid, true);
  const changedBudget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, visionHttp: 1 } });
  const changed = await withGenerationBudget(changedBudget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, {
    ...fixture.options, evidence: fixture.options.evidence + '墙缝干净。', fetchImpl,
  }));
  assert.equal(changed.valid, true); assert.equal(calls, 3); assert.equal(changedBudget.used.visionHttp, 1);
  const rejected = await reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture.options,
    evidence: '这是一间只有白瓷砖墙的房间。', shots: ['', '瓷砖', '洗手台'], fetchImpl });
  assert.equal(rejected.valid, false); assert.equal(calls, 3, '可见浴缸无依据应离线拒绝，不调用模型');
});

test('盲审框架缺失或布尔值不明确仍拒绝，不把格式故障变成审图放宽', () => {
  const fixture = sample(); assert.equal(parsePixelObservationReview(JSON.stringify(fixture.pixels), 3).valid, true);
  delete fixture.pixels.images[1].framing;
  assert.throws(() => parsePixelObservationReview(JSON.stringify(fixture.pixels), 3), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_framing' });
});

test('独立观察证据绑定原字节；存储重读仍检查实际缺浴缸，不能被源感知通过覆盖', async () => {
  const buffers = await Promise.all(['#ddd', '#def', '#fed'].map((background) => sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
  const fixture = sample(); const proof = { version: PIXEL_OBSERVATION_VERSION, termination: termination(), images: fixture.pixels.images, setIssues: [],
    inspectionViews: inspectionViewReceipts(await buildPixelInspectionViews(buffers)),
    physicalObservation: await physicalFixture(buffers.at(-1)),
    openingObservation: await openingFixture(buffers[0]),
    assetHashes: buffers.map((buffer) => crypto.createHash('sha256').update(buffer).digest('hex')) };
  const verdict = { images: fixture.pixels.images, setIssues: [], valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION, termination: termination(),
    fullFinalTextHash: crypto.createHash('sha256').update(fixture.options.finalText).digest('hex'), pixelObservation: proof };
  assert.equal((await validateStoredSceneReview(verdict, buffers, fixture.options)).valid, true);
  const changedProof = structuredClone(verdict); changedProof.pixelObservation.assetHashes[0] = 'a'.repeat(64);
  await assert.rejects(validateStoredSceneReview(changedProof, buffers, fixture.options), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_proof_binding' });
  const mismatch = structuredClone(verdict); mismatch.pixelObservation.images[0].observed = '白色洗手池中景。';
  assert.equal((await validateStoredSceneReview(mismatch, buffers, fixture.options)).valid, false);
});

test('未做完来源对照的盲审协议记录不可离线提升成批准', async () => {
  const fixture = sample(); const final = JSON.stringify(fixture.pixels);
  const record = { model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
    history: [{ finalAvailable: true, truncated: false, finishReason: 'stop', finalCharacters: final.length,
      finalContent: final, phase: 'pixel_compared_image_fields' }] };
  assert.equal(await replayStoredReviewProtocol(record, fixture.buffers, fixture.options), null);
});

test('盲审格式回放可保留明确镜柜拒绝，但不能把通过的盲审当整组批准', async () => {
  const buffers = await Promise.all(['#ddd', '#def', '#fed'].map((background) => sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
  const fixture = sample(); const raw = JSON.stringify(fixture.pixels);
  const record = (content) => ({ model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
    history: [{ finalAvailable: true, truncated: false, finishReason: 'stop', finalCharacters: content.length, finalContent: content, phase: 'pixel_json' }] });
  assert.equal(await replayStoredReviewProtocol(record(raw), buffers, fixture.options), null);
  const bad = raw.replace('卫生间全景，', '镜柜出现在墙上，卫生间全景，');
  const replay = await replayStoredReviewProtocol(record(bad), buffers, fixture.options);
  assert.equal(replay.valid, false); assert.match(replay.images[0].issues.join('；'), /镜子/u);
  assert.equal(replay.pixelObservation.version, PIXEL_OBSERVATION_VERSION);
});
