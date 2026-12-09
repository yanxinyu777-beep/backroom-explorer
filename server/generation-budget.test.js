import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget, spendGenerationBudget, currentGenerationBudget, createGenerationBudgetMiddleware } from './generation-budget.js';
import { completeJson } from './glm.js';
import * as budgetProfiles from './generation-budget.js';

test('跨并发镜头共用12次实际请求预算，重新进入作用域不重置', async () => {
  const budget = new GenerationBudget();
  const results = await withGenerationBudget(budget, () => Promise.allSettled(Array.from({ length: 18 }, async () => {
    await Promise.resolve();
    spendGenerationBudget('imageHttp');
  })));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 12);
  assert.equal(budget.used.imageHttp, 12);
  assert.throws(() => withGenerationBudget(budget, () => spendGenerationBudget('imageHttp')), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

test('文字与图片各有次数上限，共享不可延长的总截止时间', () => {
  let now = 0;
  const budget = new GenerationBudget({ now: () => now });
  for (let i = 0; i < 4; i += 1) budget.take('textCalls');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  now = GENERATION_LIMITS.textMs;
  assert.throws(() => budget.take('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  budget.take('imageHttp');
  now = GENERATION_LIMITS.totalMs;
  assert.throws(() => budget.take('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

test('取消后的调用不消耗预算，不同操作互不串账', async () => {
  const a = new GenerationBudget();
  const b = new GenerationBudget();
  await Promise.all([a, b].map((budget) => withGenerationBudget(budget, async () => {
    await Promise.resolve();
    spendGenerationBudget('textCalls');
    assert.equal(currentGenerationBudget(), budget);
    assert.throws(() => spendGenerationBudget('textHttp', AbortSignal.abort()), { name: 'AbortError' });
  })));
  assert.deepEqual(a.used, { textCalls: 1, textHttp: 0, imageHttp: 0, visionHttp: 0 });
  assert.deepEqual(a.used, b.used);
});

test('HTTP重连和已存场景补图使用同一本账', () => {
  const middleware = createGenerationBudgetMiddleware();
  const budgets = [];
  for (const request of [
    { path: '/api/session/start/stream', get: () => 'operation-a' },
    { path: '/api/session/start/stream', get: () => 'operation-a' },
    { path: '/api/images/regenerate-scene', get: () => '', body: { currentScene: { generationOperationId: 'operation-a' } } },
  ]) middleware(request, {}, () => budgets.push(currentGenerationBudget()));
  assert.equal(budgets[0], budgets[1]);
  assert.equal(budgets[1], budgets[2]);
});

test('开局状态只读：查询未知请求不分配，查询到期请求不刷新时限或账本', () => {
  let now = 1000; let writes = 0;
  const middleware = createGenerationBudgetMiddleware({ now: () => now, store: { load: () => [], save: () => writes++ } });
  const query = token => {
    const response = { set(name, value) { assert.equal(name, 'Cache-Control'); assert.equal(value, 'no-store'); },
      json(value) { return value; } };
    return middleware({ method: 'GET', path: '/api/generation/status', get: () => token }, response, () => assert.fail('read-only route fell through'));
  };
  assert.deepEqual(query('test-open'), { known: false }); assert.equal(writes, 0);
  middleware({ path: '/api/session/start/stream', get: () => 'test-open' }, {}, () => spendGenerationBudget('textCalls'));
  assert.deepEqual(query('test-open'), { known: true, remainingMs: GENERATION_LIMITS.totalMs });
  now += GENERATION_LIMITS.totalMs;
  assert.deepEqual(query('test-open'), { known: true, remainingMs: 0 }); assert.equal(writes, 2);
});

test('恢复和补图必须已有同一原账本；旧账本缺失不分配，到期不收费但可交给只读回放', () => {
  let now = 1000; let persisted = []; let writes = 0;
  const store = { load: () => structuredClone(persisted), save: value => { writes++; persisted = structuredClone(value); } };
  const create = () => createGenerationBudgetMiddleware({ now: () => now, store });
  let middleware = create();
  const send = (path, token, { resume = true, body } = {}, handler = () => assert.fail('missing original reached work')) => {
    const response = { status(code) { this.code = code; return this; }, json(payload) { return { code: this.code, ...payload }; } };
    const headers = { 'X-Generation-Operation': token, ...(resume ? { 'X-Require-Existing-Generation': '1' } : {}) };
    return middleware({ path, body, get: name => headers[name] }, response, handler);
  };
  for (const path of ['/api/session/start/stream', '/api/story/continue/stream', '/api/story/transition/stream', '/api/images/regenerate-scene']) {
    assert.deepEqual(Object.values(send(path, 'missing')).slice(0, 3), [409, 'generation_original_unavailable', false]);
  }
  assert.equal(writes, 0);
  send('/api/session/start/stream', 'original', { resume: false }, () => spendGenerationBudget('textCalls'));
  assert.equal(writes, 2);
  const original = structuredClone(persisted);
  now += GENERATION_LIMITS.totalMs + 1;
  middleware = create();
  send('/api/session/start/stream', 'original', {}, () => {
    assert.equal(currentGenerationBudget().remainingMs('total'), 0);
    assert.throws(() => spendGenerationBudget('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  });
  send('/api/images/regenerate-scene', 'original', { body: { currentScene: { imageGenerationOperationId: 'original' } } }, () => {
    assert.equal(currentGenerationBudget().remainingMs('imageHttp'), 0);
    assert.throws(() => spendGenerationBudget('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  });
  assert.equal(send('/api/images/regenerate-scene', 'other', { body: { currentScene: { generationOperationId: 'original' } } }).code, 409);
  assert.deepEqual(persisted, original);
  assert.equal(writes, 2);
});

test('旧客户端的新行动不继承前一场景的预算，补图仍继承', () => {
  const middleware = createGenerationBudgetMiddleware();
  const budgets = [];
  const base = { runId: 'run', turnCount: 1, action: '观察', currentLevel: { slug: 'level-any' }, currentScene: { generationOperationId: 'previous' } };
  for (const request of [
    { path: '/api/images/regenerate-scene', body: base },
    { path: '/api/story/continue/stream', body: base },
    { path: '/api/story/continue/stream', body: base },
  ]) middleware({ ...request, get: () => '' }, {}, () => budgets.push(currentGenerationBudget()));
  assert.notEqual(budgets[0], budgets[1]);
  assert.equal(budgets[1], budgets[2]);
});

test('明确进入下一层：普通、流式重连和目标场景补图共用独立账本', () => {
  const middleware = createGenerationBudgetMiddleware();
  const budgets = [];
  const requests = [
    { path: '/api/story/continue/stream', get: () => 'completed-current-action' },
    { path: '/api/story/transition', get: () => 'explicit-enter-action' },
    { path: '/api/story/transition/stream', get: () => 'explicit-enter-action' },
    { path: '/api/images/regenerate-scene', get: () => 'ignore-new-image-id', body: { currentScene: { generationOperationId: 'explicit-enter-action' } } },
  ];
  for (const request of requests) middleware(request, {}, () => budgets.push(currentGenerationBudget()));
  assert.notEqual(budgets[0], budgets[1]);
  assert.equal(budgets[1], budgets[2]);
  assert.equal(budgets[2], budgets[3]);
  for (let count = 0; count < GENERATION_LIMITS.textCalls; count++) budgets[1].take('textCalls');
  assert.throws(() => budgets[2].take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.equal(budgets[0].used.textCalls, 0, '进入不能借用上一行动余额，也不修改上一行动');
});

test('旧客户端的明确进入操作按存档目标稳定记账，不与当前行动混账', () => {
  const middleware = createGenerationBudgetMiddleware();
  const budgets = [];
  const body = {
    runId: 'existing-run', turnCount: 5, currentLevel: { slug: 'level-current' },
    currentScene: { narrative: '已完成且仍保留的当前正文', generationOperationId: 'previous-action' },
    pendingTransition: { toLevel: { slug: 'level-next' }, awaitingEntry: true },
  };
  for (const path of ['/api/story/continue', '/api/story/transition', '/api/story/transition/stream']) {
    middleware({ path, body, get: () => '' }, {}, () => budgets.push(currentGenerationBudget()));
  }
  assert.notEqual(budgets[0], budgets[1]);
  assert.equal(budgets[1], budgets[2]);
  const outside = [];
  middleware({ path: '/api/story/transition/invalid', body, get: () => '' }, {}, () => outside.push(currentGenerationBudget()));
  assert.deepEqual(outside, [undefined], '路由前缀不能误获生成预算');
});

test('手动补图的新UUID或请求头不能重开当前文字行动的账本', () => {
  const middleware = createGenerationBudgetMiddleware(); const budgets = [];
  for (const id of ['', 'human-image-retry', 'human-image-retry']) {
    middleware({ path: '/api/images/regenerate-scene', get: () => id, body: {
      currentScene: { generationOperationId: 'original-text-turn', imageGenerationOperationId: id },
    } }, {}, () => budgets.push(currentGenerationBudget()));
  }
  assert.equal(budgets[0], budgets[1]);
  assert.equal(budgets[1], budgets[2]);
  assert.equal(budgets[1].startedAt, budgets[2].startedAt);
  for (let attempt = 0; attempt < 12; attempt++) budgets[0].take('imageHttp');
  assert.throws(() => budgets[1].take('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.equal(budgets[2].used.imageHttp, 12);
});

test('真实HTTP封装：网络恢复、格式错误、创作和实际传输分别计账', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] })));
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_BASE_MS', 'SPARK_RETRY_MAX'];
  const old = names.map((key) => process.env[key]);
  process.env.SPARK_API_PASSWORD = 'test-not-a-real-credential';
  process.env.SPARK_RETRY_BASE_MS = '100';
  process.env.SPARK_RETRY_MAX = '1';
  try {
    const budget = new GenerationBudget();
    let requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      if (requests === 1) throw new Error('fetch failed', { cause: { code: 'ECONNRESET' } });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
    };
    await withGenerationBudget(budget, async () => {
      assert.deepEqual(await completeJson({ system: 'test', user: 'test' }), { ok: true });
      assert.deepEqual(await completeJson({ system: 'repair', user: 'test' }), { ok: true });
      await completeJson({ system: 'third revision', user: 'test' });
      await completeJson({ system: 'fourth revision', user: 'test' });
      await assert.rejects(completeJson({ system: 'fifth draft', user: 'test' }), { code: 'GENERATION_BUDGET_EXHAUSTED' });
    });
    assert.equal(requests, 5);
    assert.deepEqual(budget.used, { textCalls: 4, textHttp: 5, imageHttp: 0, visionHttp: 0 });
    requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'bad model JSON' } }] }));
    };
    await withGenerationBudget(new GenerationBudget(), () => assert.rejects(completeJson({ system: 'test', user: 'test' })));
    assert.equal(requests, 1, '格式错误不能偷偷再次创作');
  } finally {
    names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; });
  }
});

test('可读稿策略硬封顶六次Spark派发；内部网络重试也计入同一个上限', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++requests === 1) throw new Error('mock connection reset', { cause: { code: 'ECONNRESET' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  });
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_BASE_MS', 'SPARK_RETRY_MAX'];
  const old = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'isolated-never-sent';
  process.env.SPARK_RETRY_BASE_MS = '100'; process.env.SPARK_RETRY_MAX = '1';
  try {
    const budget = new GenerationBudget({ limits: budgetProfiles.WEB_BEST_DRAFT_LIMITS });
    assert.equal(budgetProfiles.usesWebBestDraft(budget), true);
    assert.equal(budgetProfiles.usesWebAdaptiveReview(budget), false);
    await withGenerationBudget(budget, async () => {
      for (let index = 0; index < 5; index++) assert.deepEqual(await completeJson({ user: 'offline' }), { ok: true });
      await assert.rejects(completeJson({ user: 'offline' }), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'textHttp' });
    });
    assert.deepEqual(budget.used, { textCalls: 6, textHttp: 6, imageHttp: 0, visionHttp: 0 });
    assert.equal(requests, 6);
  } finally {
    names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; });
  }
});

test('四稿是显式候选而非生产默认，旧六字段上限保持不变', () => {
  assert.deepEqual(GENERATION_LIMITS, { textCalls: 4, textHttp: 6, imageHttp: 12,
    visionHttp: 4, textMs: 270000, totalMs: 420000 });
  assert.equal(budgetProfiles.LEGACY_GENERATION_LIMITS, GENERATION_LIMITS);
  assert.deepEqual(budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS, { ...GENERATION_LIMITS,
    textCalls: 8, textHttp: 10, maxProseDrafts: 4 });
  const legacy = new GenerationBudget();
  assert.equal(legacy.profile, 'legacy-v1');
  assert.deepEqual(legacy.snapshot().limits, GENERATION_LIMITS);
  assert.equal(legacy.snapshot().profile, 'legacy-v1');
});

test('预算配置严格拒绝未知、缺失、错误或超出所属profile的字段', () => {
  const badLimits = [null, [], { ...GENERATION_LIMITS, textCalls: 8 },
    { ...GENERATION_LIMITS, textHttp: 7 }, { ...GENERATION_LIMITS, imageHttp: 13 },
    { ...GENERATION_LIMITS, visionHttp: 5 }, { ...GENERATION_LIMITS, textMs: 270001 },
    { ...GENERATION_LIMITS, totalMs: 420001 }, { ...GENERATION_LIMITS, extraAllowance: 2 },
    { ...GENERATION_LIMITS, textCalls: -1 }, { ...GENERATION_LIMITS, textCalls: 1.5 },
    { ...GENERATION_LIMITS, textCalls: '4' }, { ...GENERATION_LIMITS, textCalls: undefined },
    Object.fromEntries(Object.entries(GENERATION_LIMITS).filter(([key]) => key !== 'textMs'))];
  for (const limits of badLimits) assert.throws(() => new GenerationBudget({ limits }),
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' }, JSON.stringify(limits));
  assert.throws(() => new GenerationBudget({ profile: 'arbitrary-larger-plan' }),
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  assert.throws(() => createGenerationBudgetMiddleware({ newOperationLimits: { ...GENERATION_LIMITS, textCalls: 8 } }),
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
});

test('候选四稿保留原时间/图片/审图上限，配置复制且不能事后扩额', () => {
  assert.ok(budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS);
  let clock = 1000;
  const supplied = { ...budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS, imageHttp: 0, visionHttp: 0 };
  const budget = new GenerationBudget({ limits: supplied, now: () => clock });
  supplied.textCalls = 100;
  assert.equal(budget.profile, 'reviewed-four-drafts-v1');
  assert.equal(budget.limits.textCalls, 8);
  assert.equal(budget.limits.maxProseDrafts, 4);
  assert.throws(() => { budget.limits.textCalls = 100; }, TypeError);
  assert.throws(() => { budget.limits = { ...budget.limits, textCalls: 9 }; },
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  for (let index = 0; index < 8; index++) budget.take('textCalls');
  for (let index = 0; index < 10; index++) budget.take('textHttp');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.throws(() => budget.take('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.throws(() => budget.take('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  const copy = budget.snapshot(); copy.limits.textCalls = 999; copy.used.textCalls = 0;
  assert.equal(budget.limits.textCalls, 8); assert.equal(budget.used.textCalls, 8);
  clock = 1000 + GENERATION_LIMITS.textMs;
  assert.equal(budget.remainingMs('textHttp'), 0);
  assert.equal(budget.remainingMs('imageHttp'), GENERATION_LIMITS.totalMs - GENERATION_LIMITS.textMs);
});

test('既有隔离配置仍可只减额，但不得减后再增以重开请求', () => {
  const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, imageHttp: 0, visionHttp: 0 } });
  budget.limits = { ...budget.limits, textCalls: 1 };
  assert.equal(budget.limits.textCalls, 1);
  assert.throws(() => { budget.limits = { ...budget.limits, textCalls: 4 }; },
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  budget.take('textCalls');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

test('profile和limits不接受原型/访问器通道，真实请求计数不能借继承属性', () => {
  let getterReads = 0;
  const accessor = { ...GENERATION_LIMITS };
  Object.defineProperty(accessor, 'textCalls', { enumerable: true,
    get() { getterReads++; return 4; } });
  for (const limits of [accessor, { ...GENERATION_LIMITS, [Symbol('extra')]: 1 },
    Object.assign(Object.create({ inheritedAllowance: 100 }), GENERATION_LIMITS)]) {
    assert.throws(() => new GenerationBudget({ limits }), { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  }
  for (const profile of [null, ['legacy-v1'], new String('legacy-v1'), '__proto__', 'constructor']) {
    assert.throws(() => new GenerationBudget({ profile }), { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  }
  assert.equal(getterReads, 0);
  const budget = new GenerationBudget();
  assert.throws(() => { budget.profile = 'reviewed-four-drafts-v1'; }, TypeError);
  for (const kind of ['toString', '__proto__', 'maxProseDrafts']) assert.throws(() => budget.take(kind), TypeError);
  assert.deepEqual(budget.used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
});

test('已消费预算不能改写成低于已记账数的限额', () => {
  const budget = new GenerationBudget();
  budget.take('textCalls'); budget.take('textCalls');
  assert.throws(() => { budget.limits = { ...budget.limits, textCalls: 1 }; },
    { code: 'GENERATION_BUDGET_LIMITS_INVALID' });
  assert.equal(budget.used.textCalls, 2);
  assert.equal(budget.limits.textCalls, 4);
});

test('候选同一Spark封装允许8次实际调用和至多10次传输，不另加模型或重连额度', async (t) => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (requests === 1 || requests === 6) throw new Error('mock connection reset', { cause: { code: 'ECONNRESET' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  });
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_BASE_MS', 'SPARK_RETRY_MAX'];
  const old = names.map((name) => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'test-not-a-real-credential';
  process.env.SPARK_RETRY_BASE_MS = '100'; process.env.SPARK_RETRY_MAX = '1';
  try {
    const budget = new GenerationBudget({ limits: budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS });
    await withGenerationBudget(budget, async () => {
      for (let index = 0; index < 8; index++) assert.deepEqual(await completeJson({ system: 'offline', user: 'offline' }), { ok: true });
      await assert.rejects(completeJson({ system: 'ninth-call', user: 'offline' }), { code: 'GENERATION_BUDGET_EXHAUSTED' });
    });
    assert.equal(requests, 10);
    assert.deepEqual(budget.used, { textCalls: 8, textHttp: 10, imageHttp: 0, visionHttp: 0 });
    assert.equal(budget.profile, 'reviewed-four-drafts-v1');
  } finally {
    names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; });
  }
});
