import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { observeSingleOpenings, readSingleOpeningObservation, SINGLE_OPENING_VERSION, LEGACY_SINGLE_OPENING_VERSION } from './single-opening-observation.js';
import { observeSinglePhysical, SINGLE_PHYSICAL_VERSION } from './single-pixel-physical.js';
import { reviewSceneImageSet, reviewPixelGroundedSceneImageSet, preserveFormatRepairRejections,
  replayStoredReviewProtocol, validateStoredSceneReview, VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION,
  PIXEL_OBSERVATION_VERSION, reviewSourceItineraryImageSet, preserveStoredProtocolRejections } from './scene-visual-review.js';
import { createVisualProviderRequest } from './visual-provider-request.js';
import { VISUAL_TERMINATION_VERSION, isCompleteVisualTermination, combineCompleteVisualTerminations } from './visual-termination.js';

// In-memory evidence and fake HTTP only; these do not inspect photographs or
// approve product picture quality, and never write the real cache/save.
process.env.BIGMODEL_API_KEY = 'offline-visual-proof-regression-only';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const stop = () => ({ version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true });
const cooldown = { ready: async () => {}, defer: () => 0 };
const emptyAmendments = { read: async () => [] };
function memoryStore() {
  const records = new Map();
  const key = input => JSON.stringify([input.version, input.model, input.labels, input.buffers.map(sha)]);
  return { read: async input => structuredClone(records.get(key(input)) ?? null),
    record: async (input, value) => { if (!records.has(key(input))) records.set(key(input), structuredClone(value)); } };
}
function sample() {
  const buffers = [0, 1, 2].map(index => Buffer.from(`proof-${crypto.randomUUID()}-${index}`));
  const images = ['白墙空房间全景，光线均匀。', '白墙表面细节，光线均匀。', '白墙近景，光线均匀。']
    .map((observed, index) => ({ index, observed, counts: {}, framing: ['wide', 'detail', 'closeup'][index], issues: [], uncertain: false }));
  return { buffers, finalText: '我留在白墙空房间里，光线均匀。', evidence: '白墙空房间，光线均匀。',
    images, observationStore: memoryStore(), amendmentStore: emptyAmendments, cooldown };
}
const response = (content, finish_reason = 'stop', extras = {}) => ({ ok: true, status: 200,
  json: async () => ({ ...extras, choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) },
    ...(finish_reason === null ? {} : { finish_reason }) }] }) });
async function seedGroup(fixture) {
  const openingObservation = { version: SINGLE_OPENING_VERSION, model: VISUAL_REVIEW_MODEL, termination: stop(),
    assetHash: sha(fixture.buffers[0]), windows: [], mirrors: [], uncertain: false, grantsQualityApproval: false };
  const physicalObservation = { version: SINGLE_PHYSICAL_VERSION, model: VISUAL_REVIEW_MODEL, termination: stop(),
    assetHash: sha(fixture.buffers[2]), inspectionViews: [], observed: fixture.images[2].observed, framing: 'closeup', issues: [], uncertain: false };
  const proof = { version: PIXEL_OBSERVATION_VERSION, termination: stop(), assetHashes: fixture.buffers.map(sha), inspectionViews: [],
    openingObservation, physicalObservation, images: fixture.images, setIssues: [] };
  await fixture.observationStore.record({ buffers: fixture.buffers, labels: [null, null, null], model: VISUAL_REVIEW_MODEL,
    version: PIXEL_OBSERVATION_VERSION }, proof);
  return proof;
}

test('完整正向JSON的length/sensitive/unknown/缺失终止不能批准或绑定全文，且不重复请求', async () => {
  for (const reason of ['length', 'sensitive', 'not-a-finish', null]) {
    const fixture = sample(); const budget = new GenerationBudget(); let calls = 0;
    await assert.rejects(withGenerationBudget(budget, () => reviewSceneImageSet(fixture.buffers, { ...fixture,
      fetchImpl: async () => { calls++; return response({ images: fixture.images, setIssues: [] }, reason); },
    })), error => {
      assert.equal(error.code, 'IMAGE_REVIEW_INCOMPLETE'); assert.equal(error.fullFinalTextHash, undefined);
      assert.equal(error.retryable, false); return true;
    });
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
  }
});

test('门窗与局部构造均拒绝未正常结束的正向答复，不落可复用正收据', async () => {
  for (const [observer, content] of [[observeSingleOpenings, { windows: [], mirrors: [], uncertain: false }],
    [observeSinglePhysical, { observed: '白墙表面光线均匀。', framing: 'closeup', issues: [], uncertain: false }]]) {
    const fixture = sample(); let records = 0;
    await assert.rejects(observer(fixture.buffers[0], { model: VISUAL_REVIEW_MODEL, maxTokens: 4096,
      observationStore: { read: async () => null, record: async () => { records++; } },
      request: async () => (await response(content, 'length').json()),
    }), { code: 'IMAGE_REVIEW_INCOMPLETE' });
    assert.equal(records, 0);
  }
});

test('旧无终止字段正证与非stop离线协议不能被默认stop复用，旧负证据仍保留', async () => {
  const fixture = sample();
  const positive = { valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION,
    images: fixture.images, setIssues: [], fullFinalTextHash: sha(fixture.finalText) };
  await assert.rejects(validateStoredSceneReview(positive, fixture.buffers, fixture), { code: 'IMAGE_REVIEW_HOLD_TERMINATION_PENDING' });
  for (const finishReason of ['sensitive', 'unknown', undefined, 'stop']) {
    const finalContent = JSON.stringify({ images: fixture.images, setIssues: [] });
    const record = { model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
      fullFinalTextHash: sha(fixture.finalText), history: [{ phase: 'set_fields', finalContent,
        finalCharacters: finalContent.length, finalAvailable: true, truncated: false, finishReason }] };
    assert.equal(await replayStoredReviewProtocol(record, fixture.buffers, fixture), null);
  }
  const negative = structuredClone(positive); negative.valid = false;
  negative.images[0].issues.push('旧观察确认有人影');
  const retained = await validateStoredSceneReview(negative, fixture.buffers, fixture);
  assert.equal(retained.valid, false); assert.match(retained.images[0].issues.join('；'), /有人影/u);
});

test('659字旧观察末尾的人物不能被截成前500字而消失', () => {
  const observed = '墙面洁白，'.repeat(130) + '角落里有一名男人。';
  assert.equal(observed.length, 659);
  const review = { valid: true, images: [{ index: 0, observed: '白墙房间，没有人物。', issues: [], uncertain: false }], setIssues: [] };
  const result = preserveFormatRepairRejections(review, JSON.stringify({ images: [{ index: 0, observed, issues: [] }], setIssues: [] }),
    { evidence: '白墙空房间。' });
  assert.equal(result.valid, false); assert.match(result.images[0].issues.join('；'), /前次像素所见.*人物/u);
});

test('转发默认observer的wrapper不是零成本：只余3/4时4阶段在首HTTP前hold', async () => {
  const fixture = sample(); const budget = new GenerationBudget(); budget.used.visionHttp = 1; let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    openingObserver: (...args) => observeSingleOpenings(...args),
    physicalObserver: (...args) => observeSinglePhysical(...args),
    fetchImpl: async () => { calls++; return response({ windows: [], mirrors: [], uncertain: false }); },
  })), { code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 4, remainingRequests: 3 });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 1);
});

test('显式localOnly请求没有HTTP能力，也不消费共享额度', async () => {
  const budget = new GenerationBudget(); let calls = 0;
  const request = createVisualProviderRequest({ endpoint: 'https://example.test/not-real', apiKey: 'fixture', cooldown,
    localOnly: true, fetchImpl: async () => { calls++; assert.fail('Local-only observer cannot call HTTP'); } });
  await assert.rejects(withGenerationBudget(budget, () => request({})), { code: 'IMAGE_REVIEW_LOCAL_ONLY_HTTP_FORBIDDEN' });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 0);
});

test('命中整组像素观察仍需处理非wide新增pending：余1需2时0HTTP hold', async () => {
  const fixture = sample();
  await seedGroup(fixture);
  await fixture.observationStore.record({ buffers: [fixture.buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION },
    { version: LEGACY_SINGLE_OPENING_VERSION, assetHash: sha(fixture.buffers[1]), model: VISUAL_REVIEW_MODEL,
      windows: ['左墙'], mirrors: [], uncertain: false, grantsQualityApproval: false });
  const budget = new GenerationBudget(); budget.used.visionHttp = 3; let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    fetchImpl: async () => { calls++; return response({ images: fixture.images, setIssues: [] }); },
  })), { code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 2, remainingRequests: 1 });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 3);
});

test('四个真实阶段任一非stop都立即停止，不以完整JSON重试或生成全文证明', async () => {
  for (const failedStage of [1, 2, 3, 4]) {
    const fixture = sample(); const budget = new GenerationBudget(); let calls = 0;
    await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
      fetchImpl: async () => {
        calls++;
        const content = calls === 1 ? { windows: [], mirrors: [], uncertain: false }
          : calls === 2 ? { observed: fixture.images[2].observed, framing: 'closeup', issues: [], uncertain: false }
            : { images: fixture.images, setIssues: [] };
        return response(content, calls === failedStage ? 'sensitive' : 'stop');
      },
    })), error => {
      assert.equal(error.code, 'IMAGE_REVIEW_INCOMPLETE'); assert.equal(error.fullFinalTextHash, undefined);
      assert.equal(error.reviewProtocolHistory.at(-1).finishReason, 'sensitive'); return true;
    });
    assert.equal(calls, failedStage); assert.equal(budget.used.visionHttp, failedStage);
    assert.equal(budget.limits.visionHttp, 4);
  }
});

test('行程终审同样必须stop，不因路线字段完整而批准或生成全文SHA', async () => {
  const fixture = sample(); let calls = 0;
  const groups = fixture.images.map((image, index) => ({ nodeId: `node-${index}`, slots: [index], evidenceText: fixture.evidence,
    narrativeText: '我已经经过这处白墙空房间。', localFacts: [{ id: `fact-${index}`, text: fixture.evidence }], coreFactIds: [`fact-${index}`] }));
  const transitions = [0, 1].map(index => ({ fromNodeId: `node-${index}`, toNodeId: `node-${index + 1}`, authority: 'fixture' }));
  const reviewPlan = { mode: 'source-itinerary', status: 'pending-pixel-semantic-review', sceneQualified: false, groups,
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true, transitions } };
  const verdict = { images: fixture.images.map((image, index) => ({ ...image,
    checks: { personAbsent: true, watermarkAbsent: true, readableTextAbsent: true, nodeMatch: true, uncertain: false },
    factChecks: [{ factId: `fact-${index}`, observed: image.observed, matched: true, uncertain: false }] })), setIssues: [],
    routeCheck: { nodeOrder: groups.map(group => group.nodeId), completedTransitions: transitions.map(edge => ({ ...edge, completed: true, uncertain: false })),
      uncertain: false, issues: [] } };
  await assert.rejects(reviewSourceItineraryImageSet(fixture.buffers, { ...fixture, reviewPlan,
    fetchImpl: async () => { calls++; return response(verdict, 'length'); },
  }), error => { assert.equal(error.code, 'IMAGE_REVIEW_INCOMPLETE'); assert.equal(error.fullFinalTextHash, undefined); return true; });
  assert.equal(calls, 1);
});

test('显式localOnly observer不能转发HTTP，unknown wrapper仍保留全部四阶段成本', async () => {
  const fixture = sample(); const budget = new GenerationBudget(); let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    openingObserver: { localOnly: true, observe: (...args) => observeSingleOpenings(...args) },
    fetchImpl: async () => { calls++; assert.fail('Explicit local-only capability cannot fetch'); },
  })), { code: 'IMAGE_REVIEW_LOCAL_ONLY_HTTP_FORBIDDEN' });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 0);
  const full = sample(); const fullBudget = new GenerationBudget(); let stages = 0;
  const complete = await withGenerationBudget(fullBudget, () => reviewPixelGroundedSceneImageSet(full.buffers, { ...full,
    openingObserver: (...args) => observeSingleOpenings(...args), physicalObserver: (...args) => observeSinglePhysical(...args),
    fetchImpl: async () => { stages++; return response(stages === 1 ? { windows: [], mirrors: [], uncertain: false }
      : stages === 2 ? { observed: full.images[2].observed, framing: 'closeup', issues: [], uncertain: false }
        : { images: full.images, setIssues: [] }); },
  }));
  assert.equal(complete.valid, true); assert.equal(stages, 4); assert.equal(fullBudget.used.visionHttp, 4);
});

test('整组cache加非wide pending有两次余量时必须先做该原图专项，再做全文终审', async () => {
  const fixture = sample(); fixture.evidence += '左墙窗户的窗框和百叶帘可见。'; await seedGroup(fixture);
  await fixture.observationStore.record({ buffers: [fixture.buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION },
    { version: LEGACY_SINGLE_OPENING_VERSION, assetHash: sha(fixture.buffers[1]), model: VISUAL_REVIEW_MODEL,
      windows: ['左墙'], mirrors: [], uncertain: false, grantsQualityApproval: false });
  const budget = new GenerationBudget(); budget.used.visionHttp = 2; const bodies = [];
  const result = await withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body); bodies.push(body);
      return response(bodies.length === 1 ? { windows: [{ position: '左墙', present: true, visible: '矩形窗框和多条百叶帘横条清晰可见' }],
        mirrors: [], uncertain: false } : { images: fixture.images, setIssues: [] });
    },
  }));
  assert.equal(result.valid, true); assert.equal(bodies.length, 2); assert.equal(budget.used.visionHttp, 4);
  assert.equal(bodies[0].messages[1].content.filter(part => part.type === 'image_url').length, 1);
  assert.equal(bodies[0].messages[1].content.find(part => part.type === 'image_url').image_url.url, fixture.buffers[1].toString('base64'));
  assert.match(JSON.stringify(bodies[1]), /最终稿全文/u);
});

test('新stop正证不能擦掉旧uncertain，旧无stop正证不能被默认完成', async () => {
  const fixture = sample(); const buffer = fixture.buffers[0];
  const prior = { version: LEGACY_SINGLE_OPENING_VERSION, assetHash: sha(buffer), model: VISUAL_REVIEW_MODEL,
    windows: [], mirrors: [], uncertain: true, grantsQualityApproval: false };
  await fixture.observationStore.record({ buffers: [buffer], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION }, prior);
  await fixture.observationStore.record({ buffers: [buffer], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION },
    { ...prior, version: SINGLE_OPENING_VERSION, uncertain: false, termination: stop() });
  const checked = await readSingleOpeningObservation(buffer, { observationStore: fixture.observationStore, model: VISUAL_REVIEW_MODEL });
  assert.equal(checked.pendingPresenceReview, true); assert.equal(checked.uncertain, true);
  const other = fixture.buffers[1];
  await fixture.observationStore.record({ buffers: [other], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION },
    { ...prior, version: SINGLE_OPENING_VERSION, assetHash: sha(other), uncertain: false });
  const oldPositive = await readSingleOpeningObservation(other, { observationStore: fixture.observationStore, model: VISUAL_REVIEW_MODEL });
  assert.equal(oldPositive.terminationPending, true); assert.equal(oldPositive.pendingPresenceReview, true);
});

test('组合观察保留每份真实stop，未知分量不能伪造新的provider终止', () => {
  const composed = combineCompleteVisualTerminations([stop(), stop()]);
  assert.equal(isCompleteVisualTermination(composed), true); assert.equal(composed.finishReason, undefined);
  assert.throws(() => combineCompleteVisualTerminations([stop(), undefined]), { code: 'IMAGE_REVIEW_HOLD_TERMINATION_PENDING' });
  assert.equal(isCompleteVisualTermination({ ...composed, components: [stop(), { ...stop(), finishReason: 'length' }] }), false);
});

test('超限截断的历史留证只能hold，不能靠后来的空issues洗掉未知尾部', () => {
  const fixture = sample();
  const positive = { valid: true, images: fixture.images, setIssues: [] };
  const record = { model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
    history: [{ finalAvailable: true, finalContent: '{"images":', truncated: true }] };
  const result = preserveStoredProtocolRejections(positive, record, fixture);
  assert.equal(result.valid, false); assert.equal(result.incompletePixelReview, true);
  assert.match(result.setIssues.join('；'), /截断/u);
});

test('旧无stop的局部构造正证即使在新盲审前被复用，也必须0HTTP hold', async () => {
  const fixture = sample(); let calls = 0;
  await fixture.observationStore.record({ buffers: [fixture.buffers[0]], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION },
    { version: SINGLE_OPENING_VERSION, assetHash: sha(fixture.buffers[0]), model: VISUAL_REVIEW_MODEL, termination: stop(),
      windows: [], mirrors: [], uncertain: false, grantsQualityApproval: false });
  await fixture.observationStore.record({ buffers: [fixture.buffers[2]], labels: [''], model: VISUAL_REVIEW_MODEL, version: SINGLE_PHYSICAL_VERSION },
    { version: SINGLE_PHYSICAL_VERSION, assetHash: sha(fixture.buffers[2]), model: VISUAL_REVIEW_MODEL,
      inspectionViews: [], observed: fixture.images[2].observed, framing: 'closeup', issues: [], uncertain: false });
  const result = await reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    fetchImpl: async () => { calls++; return response({ images: fixture.images, setIssues: [] }); },
  });
  assert.equal(result.valid, false); assert.equal(result.incompletePixelReview, true);
  assert.equal(calls, 0); assert.match(result.images[0].issues.join('；'), /完整结束证据/u);
});

test('付费/未知/缺失/非字符串模型在视觉HTTP能力边界前拒绝，不冷却不扣额不fetch', async () => {
  for (const model of ['PAID_MODEL_AUDIT_FIXTURE', '', undefined, null, { name: VISUAL_REVIEW_MODEL }]) {
    const budget = new GenerationBudget(); let calls = 0; let waits = 0;
    const request = createVisualProviderRequest({ endpoint: 'https://example.test/not-a-provider', apiKey: 'fixture',
      cooldown: { ready: async () => { waits++; }, defer: () => 0 },
      fetchImpl: async () => { calls++; return response({}); } });
    await assert.rejects(withGenerationBudget(budget, () => request({ model, messages: [] })),
      { code: 'IMAGE_REVIEW_MODEL_FORBIDDEN', retryable: false });
    assert.equal(calls, 0); assert.equal(waits, 0); assert.equal(budget.used.visionHttp, 0);
  }
});

test('wrapper偷偷改模型不能越过唯一免费模型边界，且不会消耗首个视觉名额', async () => {
  const fixture = sample(); const budget = new GenerationBudget(); let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(fixture.buffers, { ...fixture,
    openingObserver: (buffer, options) => observeSingleOpenings(buffer, { ...options, model: 'PAID_MODEL_AUDIT_FIXTURE' }),
    fetchImpl: async () => { calls++; return response({ windows: [], mirrors: [], uncertain: false }); },
  })), { code: 'IMAGE_REVIEW_MODEL_FORBIDDEN', retryable: false });
  assert.equal(calls, 0); assert.equal(budget.used.visionHttp, 0);
});
