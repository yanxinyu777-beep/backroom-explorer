import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { reviewSceneImageSet, reviewSourceItineraryImageSet,
  VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION, SOURCE_ITINERARY_REVIEW_VERSION,
  extractFinalVisualReviewContent, parseVisualReview, VISUAL_REVIEW_OUTPUT_TOKEN_LIMIT } from './scene-visual-review.js';
import { GenerationBudget, currentGenerationBudget, withGenerationBudget } from '../generation-budget.js';

// Protocol/concurrency fixtures only. No photographs, real provider requests,
// user ledger, source download or image/literature acceptance occurs here.
process.env.BIGMODEL_API_KEY = 'offline-pending-review-fixture-only';
const modes = ['stationary', 'itinerary'];
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const tick = () => new Promise((resolve) => setImmediate(resolve));
const cooldown = { ready: async () => {}, defer: () => 0 };

function fixture(mode) {
  const tag = crypto.randomUUID();
  const buffers = [0, 1, 2].map((slot) => Buffer.from(`offline-${mode}-pending-${tag}-${slot}`));
  const materials = ['白色瓷砖空间，灯光稳定。', '另一处白色瓷砖空间，灯光稳定。', '最后一处白色瓷砖空间，灯光稳定。'];
  const reviewPlan = { mode: 'source-itinerary', status: 'pending-pixel-semantic-review', sceneQualified: false,
    routeDigest: crypto.createHash('sha256').update(tag).digest('hex'), finalTextDigest: 'a'.repeat(24),
    groups: materials.map((text, index) => ({ nodeId: `node-${tag}-${index}`, slots: [index],
      evidenceText: text, narrativeText: text, localFacts: [{ id: `core-${index}`, text }], coreFactIds: [`core-${index}`] })),
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true,
      transitions: [{ fromNodeId: `node-${tag}-0`, toNodeId: `node-${tag}-1`, authority: 'program-selected-compatible-layout' },
        { fromNodeId: `node-${tag}-1`, toNodeId: `node-${tag}-2`, authority: 'program-selected-compatible-layout' }] } };
  const verdict = { images: materials.map((observed, index) => ({ index, observed, counts: {}, issues: [], uncertain: false,
    ...(mode === 'itinerary' ? { checks: { personAbsent: true, watermarkAbsent: true, readableTextAbsent: true, nodeMatch: true, uncertain: false },
      factChecks: [{ factId: `core-${index}`, observed, matched: true, uncertain: false }] } : {}) })), setIssues: [],
    ...(mode === 'itinerary' ? { routeCheck: { nodeOrder: reviewPlan.groups.map((group) => group.nodeId),
      completedTransitions: reviewPlan.continuity.transitions.map((edge) => ({ ...edge, completed: true, uncertain: false })),
      uncertain: false, issues: [] } } : {}) };
  const options = mode === 'stationary' ? { evidence: materials.join('；') }
    : { reviewPlan, finalText: `协议夹具${tag}：已经依次经过三处。` };
  return { mode, buffers, options, verdict,
    invoke(budget, additions = {}) {
      return withGenerationBudget(budget, () => (mode === 'stationary' ? reviewSceneImageSet : reviewSourceItineraryImageSet)(buffers,
        { ...options, cooldown, ...additions }));
    } };
}
function response(verdict) { return { ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content: JSON.stringify(verdict) }, finish_reason: 'stop' }] }) }; }
const outcome = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

test('4.1 final-content adapter accepts only one completed leading think block plus subsequent final JSON', () => {
  const verdict = { images: [{ index: 0, observed: '白色瓷砖空间', counts: {}, issues: [], uncertain: false }], setIssues: [] };
  const json = JSON.stringify(verdict);
  assert.equal(extractFinalVisualReviewContent(`<think>Private protocol fixture, not a verdict.</think>\n${json}`), json);
  assert.equal(parseVisualReview(`<think>Ignore this reasoning JSON: {\"valid\":true}</think>\n${json}`, 1).valid, true);
  assert.equal(parseVisualReview(`<think></think>\n\x60\x60\x60json\n${json}\n\x60\x60\x60`, 1).valid, true);
  for (const raw of [`<think>${json}`, `<think>${json}</think>`, `<think><think>nested</think></think>${json}`,
    `<think>complete</think><think>second</think>${json}`, `<think>complete</think>${json.slice(0, -1)}`,
    `Here is my answer: <think>complete</think>${json}`]) {
    assert.throws(() => parseVisualReview(raw, 1), { code: 'IMAGE_REVIEW_INVALID' });
  }
  assert.equal(extractFinalVisualReviewContent(`<think>complete</think>${json}`, { model: 'not-the-authorized-4.1-model' }),
    `<think>complete</think>${json}`);
});

for (const mode of modes) {
  test(`${mode}: slow independent-fact disk checks register reconnects before a fast provider failure`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const readStarted = deferred(); const releaseRead = deferred(); let calls = 0;
    const options = { amendmentStore: { read: async () => { readStarted.resolve(); await releaseRead.promise; return []; } },
      fetchImpl: async () => { calls++; return { ok: false, status: 401, json: async () => ({ error: { code: '1000' } }) }; } };
    const first = outcome(sample.invoke(budget, options)); await readStarted.promise;
    const second = outcome(sample.invoke(budget, options)); const third = outcome(sample.invoke(budget, options));
    await tick(); assert.equal(calls, 0); releaseRead.resolve();
    const results = await Promise.all([first, second, third]);
    assert.ok(results.every((result) => result.error?.code === 'IMAGE_REVIEW_UNAVAILABLE'));
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
  });
  test(`${mode}: the sole authorized free vision model receives no incompatible disabled-thinking override`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let body;
    const result = await sample.invoke(budget, { fetchImpl: async (endpoint, request) => {
      body = JSON.parse(request.body); return response(sample.verdict);
    } });
    assert.equal(VISUAL_REVIEW_MODEL, 'glm-4.1v-thinking-flash'); assert.equal(body.model, VISUAL_REVIEW_MODEL);
    assert.equal(Object.hasOwn(body, 'thinking'), false); assert.equal(body.temperature, 0.1);
    assert.equal(body.max_tokens, VISUAL_REVIEW_OUTPUT_TOKEN_LIMIT); assert.equal(body.max_tokens, 4096);
    assert.equal(Object.hasOwn(body, 'response_format'), false, 'The official vision schema does not support JSON-mode response_format');
    assert.equal(body.messages[1].content.filter((part) => part.type === 'image_url').length, 3);
    assert.equal(result.model, VISUAL_REVIEW_MODEL);
    assert.equal(result.version, mode === 'stationary' ? VISUAL_REVIEW_VERSION : SOURCE_ITINERARY_REVIEW_VERSION);
    assert.equal(budget.used.visionHttp, 1);
  });

  test(`${mode}: a completed leading think block uses its complete final verdict in one HTTP, not repeated format requests`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let calls = 0;
    const result = await sample.invoke(budget, { fetchImpl: async () => {
      calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: {
        reasoning_content: '', content: `<think>Closed reasoning fixture; not a game result.</think>\n${JSON.stringify(sample.verdict)}`,
      }, finish_reason: 'stop' }] }) };
    } });
    assert.equal(result.valid, true); assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
  });

  test(`${mode}: private reasoning or an unclosed think block without complete final content never becomes approval`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let calls = 0;
    const result = await outcome(sample.invoke(budget, { fetchImpl: async () => {
      calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: {
        reasoning_content: JSON.stringify(sample.verdict), content: `<think>${JSON.stringify(sample.verdict)}`,
      }, finish_reason: 'stop' }] }) };
    } }));
    assert.equal(result.error?.code, 'IMAGE_REVIEW_INVALID'); assert.equal(calls, 2);
    assert.equal(budget.used.visionHttp, 2);
    assert.doesNotMatch(result.error.reviewOutput, /白色瓷砖空间|"images"/u);
  });

  test(`${mode}: malformed final JSON diagnostics never expose the stripped reasoning prefix`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const result = await outcome(sample.invoke(budget, { fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ choices: [{ message: { content: '<think>PRIVATE-REASONING-FIXTURE</think>\n{}' }, finish_reason: 'stop' }] }),
    }) }));
    assert.equal(result.error?.code, 'IMAGE_REVIEW_INVALID'); assert.equal(result.error.reviewOutput, '{}');
    assert.equal(budget.used.visionHttp, 2);
    assert.equal(result.error.reviewProtocolHistory.length, 2);
    assert.ok(result.error.reviewProtocolHistory.every((entry) => entry.finalContent === '{}' && entry.phase === 'set_fields'));
    assert.doesNotMatch(JSON.stringify(result.error.reviewProtocolHistory), /PRIVATE-REASONING/);
  });

  test(`${mode}: a one-HTTP audit captures length termination and incomplete final response without a second request`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget({ limits: { textCalls: 0, textHttp: 0, imageHttp: 0,
      visionHttp: 1, textMs: 0, totalMs: 60000 } }); let requests = 0;
    const result = await outcome(sample.invoke(budget, { fetchImpl: async () => { requests++;
      return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'length',
        message: { reasoning_content: 'PRIVATE-NOT-FINAL', content: '<think>PRIVATE-THINK</think>\n{"images":' } }] }) };
    } }));
    assert.equal(result.error.code, 'IMAGE_REVIEW_INCOMPLETE'); assert.equal(requests, 1); assert.equal(budget.used.visionHttp, 1);
    assert.equal(result.error.reviewProtocolHistory[0].finishReason, 'length');
    assert.match(result.error.reviewProtocolHistory[0].phase, /termination$/u);
    assert.doesNotMatch(JSON.stringify(result.error.reviewProtocolHistory), /PRIVATE-/);
  });

  test(`${mode}: prefix adaptation also preserves typed negative observations across protocol repair`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let calls = 0;
    const negative = structuredClone(sample.verdict);
    negative.images[0].observed = '白色瓷砖空间内有一个人影。';
    delete negative.images[0].uncertain;
    const result = await sample.invoke(budget, { fetchImpl: async () => {
      calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: {
        content: `<think>Completed reasoning fixture.</think>\n${JSON.stringify(calls === 1 ? negative : sample.verdict)}`,
      }, finish_reason: 'stop' }] }) };
    } });
    assert.equal(result.valid, false); assert.ok(result.images[0].issues.some((issue) => /前次像素所见.*人物/u.test(issue)));
    assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
  });

  test(`${mode}: identical live calls in one action ledger share a single provider task and HTTP charge`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const started = deferred(); const release = deferred(); t.after(release.resolve); let calls = 0;
    const fetchImpl = async () => { calls++; assert.strictEqual(currentGenerationBudget(), budget);
      started.resolve(); await release.promise; return response(sample.verdict); };
    const work = [sample.invoke(budget, { fetchImpl }), sample.invoke(budget, { fetchImpl }), sample.invoke(budget, { fetchImpl })];
    await started.promise; await tick(); assert.equal(calls, 1); release.resolve();
    const results = await Promise.all(work);
    assert.ok(results.every((result) => result.valid)); assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
    assert.notStrictEqual(results[0], results[1]);
    results[0].images[0].issues.push('consumer-only mutation'); assert.deepEqual(results[1].images[0].issues, []);
  });

  test(`${mode}: reconnects with distinct signals share a ledger task; one cancellation cannot cancel another subscriber`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const firstController = new AbortController(); const secondController = new AbortController();
    t.after(() => { firstController.abort(); secondController.abort(); });
    const started = deferred(); const release = deferred(); t.after(release.resolve);
    let calls = 0; let providerSignal;
    const fetchImpl = async (url, options) => { calls++; providerSignal = options.signal;
      started.resolve(); await release.promise; return response(sample.verdict); };
    const first = outcome(sample.invoke(budget, { fetchImpl, signal: firstController.signal }));
    const second = sample.invoke(budget, { fetchImpl, signal: secondController.signal });
    await started.promise; await tick();
    const reason = new Error('first-reconnecting-subscriber-left'); firstController.abort(reason);
    assert.strictEqual((await first).error, reason); assert.equal(providerSignal.aborted, false);
    release.resolve(); assert.equal((await second).valid, true);
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
  });

  test(`${mode}: identical work also joins while its provider job is queued behind another action`, { timeout: 3000 }, async (t) => {
    const blocker = fixture(mode); const sample = fixture(mode); const budgets = [new GenerationBudget(), new GenerationBudget()];
    const blocked = deferred(); const release = deferred(); t.after(release.resolve); let calls = 0;
    const blockerWork = blocker.invoke(budgets[0], { fetchImpl: async () => {
      blocked.resolve(); await release.promise; return response(blocker.verdict);
    } });
    await blocked.promise;
    const fetchImpl = async () => { calls++; assert.strictEqual(currentGenerationBudget(), budgets[1]); return response(sample.verdict); };
    const queued = [sample.invoke(budgets[1], { fetchImpl }), sample.invoke(budgets[1], { fetchImpl }), sample.invoke(budgets[1], { fetchImpl })];
    await tick(); assert.equal(calls, 0); assert.equal(budgets[1].used.visionHttp, 0);
    release.resolve(); assert.equal((await blockerWork).valid, true);
    assert.ok((await Promise.all(queued)).every((result) => result.valid));
    assert.equal(calls, 1); assert.deepEqual(budgets.map((budget) => budget.used.visionHttp), [1, 1]);
  });

  test(`${mode}: an allowed transport retry is shared, never multiplied by reconnecting subscribers`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const retryStarted = deferred(); const release = deferred(); t.after(release.resolve); let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls === 1) return { ok: true, status: 200, headers: new Headers(),
        json: async () => ({ error: { code: '1305', message: 'offline overloaded fixture' } }) };
      retryStarted.resolve(); await release.promise; return response(sample.verdict);
    };
    const first = sample.invoke(budget, { fetchImpl }); await retryStarted.promise;
    const subscribers = [first, sample.invoke(budget, { fetchImpl, signal: new AbortController().signal }), sample.invoke(budget, { fetchImpl })];
    await tick(); assert.equal(calls, 2); release.resolve();
    assert.ok((await Promise.all(subscribers)).every((result) => result.valid));
    assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
  });

  test(`${mode}: all subscribers cancelling closes old work; late completion cannot cache or delete a replacement task`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budget = new GenerationBudget();
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    t.after(() => controllers.forEach((controller) => controller.abort()));
    const firstStarted = deferred(); const firstRelease = deferred(); const secondStarted = deferred(); const secondRelease = deferred();
    t.after(() => { firstRelease.resolve(); secondRelease.resolve(); });
    let calls = 0; let oldProviderSignal;
    const fetchImpl = async (url, options) => {
      calls++;
      if (calls === 1) { oldProviderSignal = options.signal; firstStarted.resolve(); await firstRelease.promise; }
      else { secondStarted.resolve(); await secondRelease.promise; }
      // Deliberately ignore cancellation for this fixture to test late success.
      return response(sample.verdict);
    };
    const first = outcome(sample.invoke(budget, { fetchImpl, signal: controllers[0].signal }));
    const firstJoiner = outcome(sample.invoke(budget, { fetchImpl, signal: controllers[1].signal }));
    await firstStarted.promise; await tick();
    controllers[0].abort(new Error('first-left')); controllers[1].abort(new Error('last-owner-left'));
    assert.ok((await first).error); assert.ok((await firstJoiner).error); assert.equal(oldProviderSignal.aborted, true);
    const replacement = sample.invoke(budget, { fetchImpl, signal: controllers[2].signal });
    await tick(); firstRelease.resolve(); await secondStarted.promise; await tick();
    // This joins the replacement after old finally ran. It must not start a
    // third job or inherit the cancelled original's apparent success.
    const replacementJoiner = sample.invoke(budget, { fetchImpl, signal: controllers[3].signal });
    await tick(); assert.equal(calls, 2); secondRelease.resolve();
    assert.equal((await replacement).valid, true); assert.equal((await replacementJoiner).valid, true);
    assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
  });

  test(`${mode}: identical content in different live ledgers never shares pending or skips either charge`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budgets = [new GenerationBudget(), new GenerationBudget()];
    const firstStarted = deferred(); const release = deferred(); t.after(release.resolve);
    const scopes = []; let calls = 0;
    const fetchImpl = async () => { scopes.push(currentGenerationBudget()); calls++;
      if (calls === 1) { firstStarted.resolve(); await release.promise; } return response(sample.verdict); };
    const first = sample.invoke(budgets[0], { fetchImpl }); await firstStarted.promise;
    const second = sample.invoke(budgets[1], { fetchImpl }); await tick(); release.resolve();
    assert.equal((await first).valid, true); assert.equal((await second).valid, true);
    assert.equal(calls, 2); assert.deepEqual(budgets.map((budget) => budget.used.visionHttp), [1, 1]);
    assert.strictEqual(scopes[0], budgets[0]); assert.strictEqual(scopes[1], budgets[1]);
  });

  test(`${mode}: one ledger leaving cannot cancel a queued task belonging to another ledger`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); const budgets = [new GenerationBudget(), new GenerationBudget()];
    const controller = new AbortController(); t.after(() => controller.abort());
    const firstStarted = deferred(); let calls = 0;
    const fetchImpl = async (url, options) => {
      calls++; if (calls === 1) { firstStarted.resolve();
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
      } return response(sample.verdict);
    };
    const first = outcome(sample.invoke(budgets[0], { fetchImpl, signal: controller.signal }));
    await firstStarted.promise;
    const second = sample.invoke(budgets[1], { fetchImpl }); await tick(); controller.abort(new Error('first-ledger-left'));
    assert.ok((await first).error); assert.equal((await second).valid, true);
    assert.equal(calls, 2); assert.deepEqual(budgets.map((budget) => budget.used.visionHttp), [1, 1]);
  });

  test(`${mode}: unavailable shared work is removed, never cached as approval, and retry continues the same ledger`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let calls = 0;
    const broken = async () => { calls++; return { ok: false, status: 401, json: async () => ({ error: { code: '1000' } }) }; };
    const errors = await Promise.all([outcome(sample.invoke(budget, { fetchImpl: broken })), outcome(sample.invoke(budget, { fetchImpl: broken }))]);
    assert.ok(errors.every((result) => result.error?.code === 'IMAGE_REVIEW_UNAVAILABLE'));
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
    const next = await sample.invoke(budget, { fetchImpl: async () => { calls++; return response(sample.verdict); } });
    assert.equal(next.valid, true); assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
  });

  test(`${mode}: malformed shared responses spend at most existing format attempts, never yield a cached empty approval`, async () => {
    const sample = fixture(mode); const budget = new GenerationBudget(); let calls = 0;
    const malformed = async () => { calls++; return response({}); };
    const errors = await Promise.all([outcome(sample.invoke(budget, { fetchImpl: malformed })), outcome(sample.invoke(budget, { fetchImpl: malformed }))]);
    assert.ok(errors.every((result) => result.error?.code === 'IMAGE_REVIEW_INVALID' && result.error.formatAttempts === 2));
    assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
    assert.equal((await sample.invoke(budget, { fetchImpl: async () => { calls++; return response(sample.verdict); } })).valid, true);
    assert.equal(calls, 3); assert.equal(budget.used.visionHttp, 3);
  });

  test(`${mode}: completed conclusive approval may cross identical-content ledgers, but never revives an aborted subscriber`, async () => {
    const sample = fixture(mode); const originalBudget = new GenerationBudget(); const secondBudget = new GenerationBudget(); let calls = 0;
    const fetchImpl = async () => { calls++; return response(sample.verdict); };
    const result = await sample.invoke(originalBudget, { fetchImpl }); assert.equal(result.valid, true);
    const cached = await sample.invoke(secondBudget, { fetchImpl }); assert.equal(cached.valid, true);
    assert.equal(calls, 1); assert.equal(secondBudget.used.visionHttp, 0);
    result.images[0].issues.push('consumer-mutation');
    assert.deepEqual((await sample.invoke(secondBudget, { fetchImpl })).images[0].issues, []);
    const controller = new AbortController(); const reason = new Error('do-not-revive-aborted-subscriber'); controller.abort(reason);
    assert.strictEqual((await outcome(sample.invoke(secondBudget, { fetchImpl, signal: controller.signal }))).error, reason);
    assert.equal(calls, 1); assert.equal(secondBudget.used.visionHttp, 0);
  });

  test(`${mode}: merging on the last remaining vision slot never renews four-call budget or original deadline`, { timeout: 3000 }, async (t) => {
    const sample = fixture(mode); let now = 0; const budget = new GenerationBudget({ now: () => now }); budget.used.visionHttp = 3;
    const started = deferred(); const release = deferred(); t.after(release.resolve); let calls = 0;
    const fetchImpl = async () => { calls++; started.resolve(); await release.promise; return response(sample.verdict); };
    const first = sample.invoke(budget, { fetchImpl }); await started.promise;
    const joiner = sample.invoke(budget, { fetchImpl }); await tick(); release.resolve();
    assert.equal((await first).valid, true); assert.equal((await joiner).valid, true);
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 4); assert.equal(budget.startedAt, 0);
    const other = fixture(mode);
    assert.equal((await outcome(other.invoke(budget, { fetchImpl }))).error?.code, 'GENERATION_BUDGET_EXHAUSTED');
    assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 4);
    const expired = new GenerationBudget({ now: () => now }); now = 420001;
    assert.equal((await outcome(fixture(mode).invoke(expired, { fetchImpl }))).error?.code, 'GENERATION_BUDGET_EXHAUSTED');
    assert.equal(expired.startedAt, 0); assert.equal(expired.used.visionHttp, 0); assert.equal(calls, 1);
  });
}
