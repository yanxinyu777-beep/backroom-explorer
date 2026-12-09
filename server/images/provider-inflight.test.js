import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import sharp from 'sharp';
import { createProviderInflight } from './provider-inflight.js';
import { createImageOperationSignal } from './image-operation-signal.js';
import { GenerationBudget, currentGenerationBudget, spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const deadlineError = error => error?.code === 'GENERATION_BUDGET_EXHAUSTED' && error.budgetKind === 'total_deadline';
const stopped = (wait, signal) => new Promise((resolve, reject) => {
  const cancel = () => { signal?.removeEventListener('abort', cancel); reject(signal.reason); };
  signal?.addEventListener('abort', cancel, { once: true });
  wait.then(resolve, reject).finally(() => signal?.removeEventListener('abort', cancel));
  if (signal?.aborted) cancel();
});
const empty = async inflight => {
  const expected = { pending: 0, assetLocks: 0, running: 0, waiting: 0 };
  // A subscriber may already be rejected while native decode and its actual
  // lock cleanup are still finishing. Assert the drained state, not that all
  // asynchronous I/O must finish within a single event-loop turn.
  await tick();
  for (let attempt = 0; attempt < 200 && JSON.stringify(inflight.snapshot()) !== JSON.stringify(expected); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual(inflight.snapshot(), expected);
};

test('不同原账本即使所有字段相同，也不共用在途模型 Promise，各次真实请求各记原预算', async () => {
  const inflight = createProviderInflight(), gate = deferred();
  const a = new GenerationBudget({ now: () => 0 }), b = new GenerationBudget({ now: () => 0 });
  const owners = [];
  const work = async () => { owners.push(currentGenerationBudget()); spendGenerationBudget('imageHttp'); await gate.promise; return { id: 'same-asset' }; };
  const first = withGenerationBudget(a, () => inflight.run('same-asset', work));
  const second = withGenerationBudget(b, () => inflight.run('same-asset', work));
  const done = Promise.all([first, second]);
  await tick(); assert.deepEqual(owners, [a]);
  assert.deepEqual(inflight.snapshot(), { pending: 2, assetLocks: 1, running: 1, waiting: 1 });
  gate.resolve(); await done;
  assert.deepEqual(owners, [a, b]);
  assert.equal(a.used.imageHttp, 1); assert.equal(b.used.imageHttp, 1);
  assert.equal(a.used.visionHttp, 0); assert.equal(b.used.visionHttp, 0);
  assert.equal(a.startedAt, 0); assert.equal(b.startedAt, 0); await empty(inflight);
});

test('同一预算对象可合并在途请求，结果独立复制且完成 Promise 不常驻', async () => {
  const inflight = createProviderInflight(), gate = deferred(), budget = new GenerationBudget(); let calls = 0;
  const work = async () => { calls++; spendGenerationBudget('imageHttp'); await gate.promise; return { fields: ['original'] }; };
  const first = inflight.run('shared', work, { budget });
  const second = inflight.run('shared', work, { budget });
  await tick(); assert.equal(calls, 1); gate.resolve();
  const [left, right] = await Promise.all([first, second]);
  left.fields.push('consumer-change'); assert.deepEqual(right, { fields: ['original'] });
  await inflight.run('shared', work, { budget });
  assert.equal(calls, 2); assert.equal(budget.used.imageHttp, 2); await empty(inflight);
});

test('意外不可复制的适配器返回值立即拒绝订阅，不悬挂或污染下一请求', async () => {
  const inflight = createProviderInflight(), budget = new GenerationBudget();
  await assert.rejects(inflight.run('unexpected', () => ({ badField: () => {} }), { budget }), { name: 'DataCloneError' });
  assert.deepEqual(await inflight.run('unexpected', () => ({ id: 'next' }), { budget }), { id: 'next' });
  await empty(inflight);
});

test('同一账本的首订阅取消只取消自己，活跃订阅仍拿到同一次原生成', async () => {
  const inflight = createProviderInflight(), gate = deferred(), budget = new GenerationBudget();
  const a = new AbortController(), b = new AbortController(); let calls = 0, workSignal;
  const work = async signal => { calls++; workSignal = signal; spendGenerationBudget('imageHttp'); await stopped(gate.promise, signal); return { id: 'original' }; };
  const first = inflight.run('shared', work, { budget, signal: a.signal });
  const second = inflight.run('shared', work, { budget, signal: b.signal });
  const done = Promise.allSettled([first, second]); await tick();
  const reason = new Error('first subscriber disconnected'); a.abort(reason); await tick();
  assert.equal(workSignal.aborted, false); gate.resolve();
  const results = await done;
  assert.equal(results[0].status, 'rejected'); assert.equal(results[0].reason, reason);
  assert.equal(results[1].status, 'fulfilled'); assert.equal(calls, 1); assert.equal(budget.used.imageHttp, 1); await empty(inflight);
});

test('后加入订阅取消立即返回，不等生成结束也不误杀先前订阅', async () => {
  const inflight = createProviderInflight(), gate = deferred(), budget = new GenerationBudget();
  const later = new AbortController(); let settled = false, workSignal;
  const work = async signal => { workSignal = signal; spendGenerationBudget('imageHttp'); await stopped(gate.promise, signal); return { id: 'shared' }; };
  const first = inflight.run('shared', work, { budget });
  const second = inflight.run('shared', work, { budget, signal: later.signal })
    .then(value => { settled = true; return value; }, error => { settled = true; throw error; });
  const done = Promise.allSettled([first, second]); await tick();
  const reason = new Error('later subscriber cancelled'); later.abort(reason); await tick();
  assert.equal(settled, true); assert.equal(workSignal.aborted, false);
  gate.resolve(); const results = await done;
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].reason, reason);
  assert.equal(budget.used.imageHttp, 1); await empty(inflight);
});

test('无预算显式调用独立；即使在有预算的父上下文里显式传 null 也不能借账本', async () => {
  const inflight = createProviderInflight(), gate = deferred(), budget = new GenerationBudget(); let calls = 0;
  const work = async () => { calls++; assert.equal(currentGenerationBudget(), null); spendGenerationBudget('imageHttp'); await gate.promise; return { id: 'unowned' }; };
  const first = withGenerationBudget(budget, () => inflight.run('unowned', work, { budget: null }));
  const second = inflight.run('unowned', work, { budget: null });
  const done = Promise.all([first, second]); await tick(); assert.equal(calls, 1);
  gate.resolve(); await done; assert.equal(calls, 2); assert.equal(budget.used.imageHttp, 0); await empty(inflight);
});

test('预取消和已经过期的原账本不进入锁、不启动工作、不计请求', async () => {
  const inflight = createProviderInflight(), controller = new AbortController(), reason = new Error('before admission');
  controller.abort(reason); let calls = 0;
  assert.throws(() => inflight.run('cancelled', () => calls++, { signal: controller.signal }), error => error === reason);
  let now = 0; const budget = new GenerationBudget({ now: () => now }); now = 420001;
  assert.throws(() => inflight.run('expired', () => calls++, { budget }), deadlineError);
  assert.equal(calls, 0); assert.equal(budget.used.imageHttp, 0); await empty(inflight);
});

test('同 asset 等锁时取消即时退队且零计费，后续原预算仍可执行', async () => {
  const inflight = createProviderInflight(), gate = deferred();
  const budgets = [new GenerationBudget(), new GenerationBudget(), new GenerationBudget()];
  const controller = new AbortController(); const calls = [];
  const work = name => async () => { calls.push(name); spendGenerationBudget('imageHttp'); if (name === 'first') await gate.promise; return { id: name }; };
  const first = inflight.run('same', work('first'), { budget: budgets[0] });
  const second = inflight.run('same', work('cancelled'), { budget: budgets[1], signal: controller.signal });
  const secondRejected = assert.rejects(second, /queued owner ended/u);
  const third = inflight.run('same', work('next'), { budget: budgets[2] });
  await tick(); assert.deepEqual(calls, ['first']);
  controller.abort(new Error('queued owner ended')); await secondRejected; await tick();
  assert.deepEqual(inflight.snapshot(), { pending: 2, assetLocks: 1, running: 1, waiting: 1 });
  gate.resolve(); await Promise.all([first, third]); assert.deepEqual(calls, ['first', 'next']);
  assert.deepEqual(budgets.map(budget => budget.used.imageHttp), [1, 0, 1]); await empty(inflight);
});

test('最后订阅取消后新请求不继承死 Promise，且必须等待旧底层真实清理才写同 asset', async () => {
  const inflight = createProviderInflight(), oldCleanup = deferred(), oldBudget = new GenerationBudget(), nextBudget = new GenerationBudget();
  const controller = new AbortController(); const events = []; let oldSignal;
  const first = inflight.run('original', async signal => {
    oldSignal = signal; events.push('old-start'); spendGenerationBudget('imageHttp');
    await oldCleanup.promise; events.push('old-cleanup-end'); signal.throwIfAborted(); return { id: 'old' };
  }, { budget: oldBudget, signal: controller.signal });
  const rejected = assert.rejects(first, /last owner ended/u); await tick();
  controller.abort(new Error('last owner ended')); await rejected;
  assert.equal(oldSignal.aborted, true);
  const fresh = inflight.run('original', () => { events.push('new-start'); spendGenerationBudget('imageHttp'); return { id: 'new' }; }, { budget: nextBudget });
  await tick(); assert.deepEqual(events, ['old-start']); assert.equal(nextBudget.used.imageHttp, 0);
  oldCleanup.resolve(); assert.equal((await fresh).id, 'new');
  assert.deepEqual(events, ['old-start', 'old-cleanup-end', 'new-start']);
  assert.equal(oldBudget.used.imageHttp, 1); assert.equal(nextBudget.used.imageHttp, 1); await empty(inflight);
});

test('最后订阅在工作启动前取消，不运行或扣费；同账本随后显式请求创建新任务', async () => {
  const inflight = createProviderInflight(), controller = new AbortController(), budget = new GenerationBudget(); let calls = 0;
  const work = () => { calls++; spendGenerationBudget('imageHttp'); return { id: 'fresh' }; };
  const first = inflight.run('asset', work, { budget, signal: controller.signal });
  const rejected = assert.rejects(first, /before queued admission/u); controller.abort(new Error('before queued admission'));
  const next = inflight.run('asset', work, { budget });
  await rejected; assert.equal((await next).id, 'fresh'); assert.equal(calls, 1); assert.equal(budget.used.imageHttp, 1); await empty(inflight);
});

test('排队合并任务的所有订阅取消后撤掉等待，新订阅不复用已关闭任务', async () => {
  const inflight = createProviderInflight(), headGate = deferred(), headBudget = new GenerationBudget(), budget = new GenerationBudget();
  const head = inflight.run('same', async () => { await headGate.promise; return { id: 'head' }; }, { budget: headBudget });
  const controllers = [new AbortController(), new AbortController()]; let deadCalls = 0, newCalls = 0;
  const deadWork = () => { deadCalls++; spendGenerationBudget('imageHttp'); return { id: 'dead' }; };
  const jobs = controllers.map(controller => inflight.run('same', deadWork, { budget, signal: controller.signal }));
  const done = Promise.allSettled(jobs); await tick(); assert.equal(inflight.snapshot().waiting, 1);
  controllers[0].abort(); await tick(); assert.equal(inflight.snapshot().waiting, 1);
  controllers[1].abort(); await done; await tick(); assert.equal(inflight.snapshot().waiting, 0);
  const fresh = inflight.run('same', () => { newCalls++; spendGenerationBudget('imageHttp'); return { id: 'fresh' }; }, { budget });
  await tick(); assert.equal(inflight.snapshot().waiting, 1); headGate.resolve(); await Promise.all([head, fresh]);
  assert.equal(deadCalls, 0); assert.equal(newCalls, 1); assert.equal(budget.used.imageHttp, 1); await empty(inflight);
});

test('首账本工作失败不能污染等待的其它账本；失败 Promise 不驻留', async () => {
  const inflight = createProviderInflight(), gate = deferred(), a = new GenerationBudget(), b = new GenerationBudget();
  const error = new Error('first provider failed'); let nextRuns = 0;
  const first = inflight.run('same', async () => { spendGenerationBudget('imageHttp'); await gate.promise; throw error; }, { budget: a });
  const rejected = assert.rejects(first, value => value === error);
  const second = inflight.run('same', () => { nextRuns++; spendGenerationBudget('imageHttp'); return { id: 'second' }; }, { budget: b });
  await tick(); assert.equal(nextRuns, 0); gate.resolve(); await rejected;
  assert.equal((await second).id, 'second'); assert.equal(nextRuns, 1);
  assert.equal(a.used.imageHttp, 1); assert.equal(b.used.imageHttp, 1); await empty(inflight);
});

test('原期限在等锁期间耗尽即时退出，无新 HTTP，旧任务结束后也不补执行', async () => {
  let now = 0; const timers = new Map(); let timerId = 0;
  const inflight = createProviderInflight({ createOperation: (signal, options) => createImageOperationSignal(signal, { ...options,
    schedule: callback => { const id = ++timerId; timers.set(id, callback); return id; }, unschedule: id => timers.delete(id),
  }) });
  const gate = deferred(), headBudget = new GenerationBudget(), budget = new GenerationBudget({ now: () => now });
  const head = inflight.run('asset', async () => { await gate.promise; return { id: 'head' }; }, { budget: headBudget });
  let calls = 0;
  const queued = inflight.run('asset', () => { calls++; spendGenerationBudget('imageHttp'); return { id: 'late' }; }, { budget });
  const rejected = assert.rejects(queued, deadlineError); await tick(); now = 420001;
  [...timers.values()][1](); await rejected; await tick();
  assert.equal(calls, 0); assert.equal(budget.used.imageHttp, 0); assert.equal(budget.startedAt, 0);
  gate.resolve(); await head; assert.equal(calls, 0); await empty(inflight); assert.equal(timers.size, 0);
});

test('旧任务返回时原期限已经过去，不把晚到成功交给仍等待的订阅', async () => {
  const inflight = createProviderInflight(); let now = 0;
  const budget = new GenerationBudget({ now: () => now });
  await assert.rejects(inflight.run('late', async () => { spendGenerationBudget('imageHttp'); now = 420001; return { id: 'too-late' }; }, { budget }), deadlineError);
  assert.equal(budget.used.imageHttp, 1); assert.equal(budget.startedAt, 0); await empty(inflight);
});

test('不同 asset 只各自互斥，不人为增加全局生成/下载锁', async () => {
  const inflight = createProviderInflight(), gate = deferred(), budget = new GenerationBudget(); const started = [];
  const work = id => async () => { started.push(id); await gate.promise; return { id }; };
  const jobs = ['one', 'two', 'three'].map(id => inflight.run(id, work(id), { budget }));
  await tick(); assert.deepEqual(started, ['one', 'two', 'three']); assert.equal(inflight.snapshot().running, 3);
  gate.resolve(); await Promise.all(jobs); await empty(inflight);
});

test('纯导入 cogview 不得 mkdir、裁剪、覆盖或删除真实缓存目录', t => {
  const moduleUrl = new URL('../cogview.js', import.meta.url).href;
  const observedStart = Date.now();
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const calls = [];
    for (const name of ['mkdir', 'readdir', 'stat', 'unlink', 'writeFile']) {
      const original = fs[name];
      fs[name] = async function (...args) {
        if (String(args[0]).replaceAll('\\\\', '/').includes('/.cache/cogview')) {
          calls.push(name); throw new Error('REAL_CACHE_IO_PROHIBITED_IN_TEST');
        }
        return original.apply(this, args);
      };
    }
    syncBuiltinESMExports();
    process.stderr.write('before-cogview-import\\n');
    await import(${JSON.stringify(moduleUrl)});
    process.stderr.write('after-cogview-import\\n');
    await new Promise(resolve => setImmediate(resolve));
    process.stdout.write(JSON.stringify(calls));
  `], { encoding: 'utf8', timeout: 60000 });
  // This bounds isolated cold-process observation, not a provider/operation
  // allowance. Cache access guards and exact empty observations stay strict.
  t.diagnostic(JSON.stringify({ isolatedChildMs: Date.now() - observedStart, phases: child.stderr }));
  assert.equal(child.error, undefined, JSON.stringify({ stdout: child.stdout, stderr: child.stderr }));
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), []);
});

// All integration work below uses memory storage and exact local PNG fixture
// bytes. Guard the real provider directory even against an accidental default
// dependency or a regression to eager module-import pruning.
const realCacheCalls = [], restoredMethods = new Map(); let offlineCogView;
async function loadOfflineCogView() {
  if (!offlineCogView) {
    for (const name of ['mkdir', 'readFile', 'readdir', 'stat', 'unlink', 'writeFile']) {
      const original = fs[name]; restoredMethods.set(name, original);
      fs[name] = async function (...args) {
        if (String(args[0]).replaceAll('\\', '/').includes('/.cache/cogview')) {
          realCacheCalls.push(name); throw new Error('REAL_CACHE_IO_PROHIBITED_IN_TEST');
        }
        return original.apply(this, args);
      };
    }
    syncBuiltinESMExports();
    offlineCogView = import('../cogview.js');
  }
  return offlineCogView;
}
after(() => {
  for (const [name, method] of restoredMethods) fs[name] = method;
  syncBuiltinESMExports(); assert.deepEqual(realCacheCalls, []);
});

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fixturePixels = sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#a2a0a1' } }).png().toBuffer();
async function assetHarness({ onInitialize, onReadMetadata, onReadBlob, onRequest, onMaterialize, onPreserve, onStore } = {}) {
  const provider = await loadOfflineCogView(); const pixels = await fixturePixels;
  const metadata = new Map(), blobs = new Map();
  const events = [], counts = { initialized: 0, requested: 0, preserved: 0, stored: 0, materialized: 0 };
  const generator = provider.createCogViewAssetGenerator({
    initializeCache: async () => { counts.initialized++; await onInitialize?.(); },
    // This harness owns an in-memory ephemeral cache, not the production
    // immutable original store. Do not leak a real filesystem lookup into
    // the deterministic event ordering (or reuse a user's retained asset).
    readRetainedOriginal: async () => null,
    readMetadata: async id => { events.push('read'); await onReadMetadata?.(id); return structuredClone(metadata.get(id) ?? null); },
    readBlob: async id => { await onReadBlob?.(id); if (!blobs.has(id)) throw Object.assign(new Error('fixture missing original'), { code: 'ENOENT' }); return Buffer.from(blobs.get(id)); },
    requestImage: async args => {
      counts.requested++; events.push('request'); spendGenerationBudget('imageHttp', args.signal); await onRequest?.(args);
      return { sourceUrl: '', buffer: Buffer.from(pixels), contentType: 'image/png', providerReceipt: provider.imageProviderReceipt({ id: 'offline-provider-receipt' }, args.prompt) };
    },
    preserveImage: async original => { counts.preserved++; await onPreserve?.(original); return provider.preserveProviderImage(original); },
    storeAsset: async (id, bytes, meta, signal) => { await onStore?.(id, bytes, meta, signal); counts.stored++; events.push('store'); blobs.set(id, Buffer.from(bytes)); metadata.set(id, structuredClone(meta)); },
    materialize: async (id, url, meta, signal) => { counts.materialized++; await onMaterialize?.(id, url, meta, signal); },
  });
  const inflight = createProviderInflight();
  const request = { cacheKey: 'same-asset-fixture', slot: 0, prompt: 'offline fixture: empty tiled room', caption: 'offline raw image', userId: 'offline-only' };
  const run = (budget = new GenerationBudget(), signal) => withGenerationBudget(budget, () => provider.resolvePromptSlot({ ...request, signal }, { generateAsset: generator, inflight }));
  return { provider, pixels, metadata, blobs, events, counts, generator, inflight, request, run };
}

test('真实 slot/asset 路径：不同账本等锁后重读完整 SHA 原件缓存，不合并在途 Promise 也不重复生图', async () => {
  const gate = deferred(); const harness = await assetHarness({ onRequest: async () => { await gate.promise; } });
  const a = new GenerationBudget(), b = new GenerationBudget();
  const first = harness.run(a), second = harness.run(b);
  const done = Promise.all([first, second]); await tick();
  assert.deepEqual(harness.events, ['read', 'request']); assert.equal(b.used.imageHttp, 0);
  gate.resolve(); const [left, right] = await done;
  assert.notEqual(left, right); assert.deepEqual(left, right);
  assert.deepEqual(harness.events, ['read', 'request', 'store', 'read']);
  assert.equal(a.used.imageHttp, 1); assert.equal(b.used.imageHttp, 0);
  assert.equal(harness.counts.requested, 1); assert.equal(harness.counts.stored, 1);
  const meta = harness.metadata.get(left.id); const bytes = harness.blobs.get(left.id);
  assert.deepEqual(bytes, harness.pixels); assert.equal(meta.providerReceipt.pixelSha256, digest(bytes));
  assert.equal(meta.pixelsPreserved, true); assert.equal(meta.watermarkCropped, false);
  assert.equal(meta.originalHeight, 1024); assert.equal(meta.croppedHeight, 1024);
  assert.equal(Object.hasOwn(right, 'qualityApproved'), false); assert.equal(Object.hasOwn(meta, 'qualityApproved'), false);
  assert.equal(a.used.visionHttp, 0); assert.equal(b.used.visionHttp, 0); await empty(harness.inflight);
});

test('非空不等于已完成原件：SHA 改变后不复用、不重新生成覆盖，也不回填旧记录', async () => {
  const harness = await assetHarness(); const original = await harness.run();
  const meta = structuredClone(harness.metadata.get(original.id));
  harness.blobs.set(original.id, Buffer.from('different nonempty original'));
  const budget = new GenerationBudget();
  await assert.rejects(harness.run(budget), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: 'original_changed', retryable: false });
  assert.equal(harness.counts.requested, 1); assert.equal(harness.counts.stored, 1); assert.equal(harness.counts.materialized, 0);
  assert.deepEqual(harness.metadata.get(original.id), meta); assert.equal(harness.blobs.get(original.id).toString(), 'different nonempty original');
  assert.equal(budget.used.imageHttp, 0); await empty(harness.inflight);
});

test('未知来源/旧裁图/错模型/错提示缓存均不能当成已验证原件，也不能静默覆盖证据', async () => {
  const mutations = [
    meta => { delete meta.providerReceipt.pixelSha256; },
    meta => { meta.sanitizationVersion = 'footer-crop-v1'; },
    meta => { meta.pixelsPreserved = false; },
    meta => { meta.watermarkCropped = true; },
    meta => { meta.model = 'not-the-free-model'; },
    meta => { meta.providerReceipt.requestedModel = 'different-receipt-model'; },
    meta => { meta.providerReceipt.requestedSize = '256x256'; },
    meta => { meta.providerReceipt.requestedQuality = 'different-quality'; },
    meta => { meta.providerReceipt.promptSha256 = digest('different prompt'); },
    meta => { meta.id = 'different-identity'; },
  ];
  for (const mutate of mutations) {
    const harness = await assetHarness(); const original = await harness.run();
    const meta = harness.metadata.get(original.id); mutate(meta); const retained = structuredClone(meta);
    const budget = new GenerationBudget();
    await assert.rejects(harness.run(budget), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: 'original_unverified' });
    assert.deepEqual(harness.metadata.get(original.id), retained); assert.deepEqual(harness.blobs.get(original.id), harness.pixels);
    assert.equal(budget.used.imageHttp, 0); assert.equal(harness.counts.requested, 1); assert.equal(harness.counts.stored, 1);
    await empty(harness.inflight);
  }
});

test('已有元数据但原件缺失时不以同 ID 生新图；能补载时必须仍是准确原 SHA', async () => {
  const harness = await assetHarness(); const original = await harness.run();
  harness.blobs.delete(original.id); const budget = new GenerationBudget();
  await assert.rejects(harness.run(budget), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: 'original_missing' });
  assert.equal(budget.used.imageHttp, 0); assert.equal(harness.counts.requested, 1); assert.equal(harness.counts.stored, 1);
  await empty(harness.inflight);
  const changed = await assetHarness({ onMaterialize: async id => { changed.blobs.set(id, Buffer.from('rehosted different pixels')); } });
  const source = await changed.run(); changed.metadata.get(source.id).sourceUrl = 'https://offline.invalid/provider-original.png'; changed.blobs.delete(source.id);
  await assert.rejects(changed.run(), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: 'original_changed' });
  assert.equal(changed.counts.materialized, 1); assert.equal(changed.counts.requested, 1); assert.equal(changed.counts.stored, 1);
  await empty(changed.inflight);
});

test('完成缓存补载准确原 SHA 可以跨账本复用，但不生成质量批准也不占新生图次数', async () => {
  const harness = await assetHarness({ onMaterialize: async id => { harness.blobs.set(id, Buffer.from(harness.pixels)); } });
  const original = await harness.run(); harness.metadata.get(original.id).sourceUrl = 'https://offline.invalid/provider-original.png'; harness.blobs.delete(original.id);
  const budget = new GenerationBudget(); const recovered = await harness.run(budget);
  assert.equal(recovered.id, original.id); assert.equal(harness.counts.materialized, 1); assert.equal(harness.counts.requested, 1);
  assert.deepEqual(harness.blobs.get(original.id), harness.pixels); assert.equal(budget.used.imageHttp, 0);
  assert.equal(Object.hasOwn(harness.metadata.get(original.id), 'qualityApproved'), false); await empty(harness.inflight);
});

test('生成前初始化、缓存读取、提供方返回或原生解码后取消，均不能落盘或返回晚到成功', async () => {
  for (const phase of ['initialize', 'read', 'provider', 'preserve']) {
    const controller = new AbortController(), reason = new Error(`offline cancel ${phase}`);
    const cancel = async () => controller.abort(reason);
    const harness = await assetHarness({
      onInitialize: phase === 'initialize' ? cancel : undefined,
      onReadMetadata: phase === 'read' ? cancel : undefined,
      onRequest: phase === 'provider' ? cancel : undefined,
      onPreserve: phase === 'preserve' ? cancel : undefined,
    });
    const budget = new GenerationBudget(); await assert.rejects(harness.run(budget, controller.signal), error => error === reason);
    await empty(harness.inflight);
    assert.equal(harness.counts.requested, ['provider', 'preserve'].includes(phase) ? 1 : 0);
    assert.equal(budget.used.imageHttp, ['provider', 'preserve'].includes(phase) ? 1 : 0);
    assert.equal(harness.counts.stored, 0); assert.equal(harness.metadata.size, 0); assert.equal(harness.blobs.size, 0);
  }
});

test('真实生成路径在等待结束后复查原绝对期限，不续期、不落盘、不新增 HTTP', async () => {
  let now = 0; const budget = new GenerationBudget({ now: () => now });
  const harness = await assetHarness({ onInitialize: async () => { now = 420001; } });
  await assert.rejects(harness.run(budget), deadlineError);
  assert.equal(budget.startedAt, 0); assert.equal(budget.used.imageHttp, 0);
  assert.equal(harness.counts.requested, 0); assert.equal(harness.counts.stored, 0); await empty(harness.inflight);
});

test('真实 slot 路径首账本失败后，其它账本必须从空缓存重新独立生成并归自己计账', async () => {
  const gate = deferred(), error = new Error('offline first provider failed'); let calls = 0;
  const harness = await assetHarness({ onRequest: async () => { if (++calls === 1) { await gate.promise; throw error; } } });
  const a = new GenerationBudget(), b = new GenerationBudget();
  const first = harness.run(a), second = harness.run(b); const rejected = assert.rejects(first, value => value === error);
  await tick(); assert.equal(b.used.imageHttp, 0); gate.resolve(); await rejected; const completed = await second;
  assert.equal(harness.counts.requested, 2); assert.equal(harness.counts.stored, 1);
  assert.deepEqual(harness.blobs.get(completed.id), harness.pixels);
  assert.equal(a.used.imageHttp, 1); assert.equal(b.used.imageHttp, 1); await empty(harness.inflight);
});

test('真实 slot 路径首账本全取消后，不留下假完成缓存，也不把其错误传给下个账本', async () => {
  const gate = deferred(), controller = new AbortController(); let calls = 0;
  const harness = await assetHarness({ onRequest: async ({ signal }) => { if (++calls === 1) await stopped(gate.promise, signal); } });
  const a = new GenerationBudget(), b = new GenerationBudget();
  const first = harness.run(a, controller.signal), second = harness.run(b); const rejected = assert.rejects(first, /offline old owner ended/u);
  await tick(); controller.abort(new Error('offline old owner ended')); await rejected;
  const completed = await second; gate.resolve();
  assert.equal(harness.counts.requested, 2); assert.equal(harness.counts.stored, 1);
  assert.deepEqual(harness.blobs.get(completed.id), harness.pixels);
  assert.equal(a.used.imageHttp, 1); assert.equal(b.used.imageHttp, 1); await empty(harness.inflight);
});

test('实际补载函数在原 SHA 不符时必须先拒绝再写入；准确原件保留全像素而不造质量批准', async () => {
  const provider = await loadOfflineCogView(), pixels = await fixturePixels; let writes = 0;
  const dependencies = { downloadImage: async () => ({ buffer: pixels, contentType: 'image/png' }),
    storeAsset: async (_id, bytes, meta) => { writes++; assert.deepEqual(bytes, pixels); assert.equal(meta.providerReceipt.pixelSha256, digest(pixels));
      assert.equal(Object.hasOwn(meta, 'qualityApproved'), false); } };
  await assert.rejects(provider.materializeBlobFromSource('offline-fixture', 'https://offline.invalid/original', {
    providerReceipt: { pixelSha256: digest('different-original') },
  }, undefined, dependencies), { code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: 'original_changed' });
  assert.equal(writes, 0);
  const meta = await provider.materializeBlobFromSource('offline-fixture', 'https://offline.invalid/original', {
    providerReceipt: { pixelSha256: digest(pixels) },
  }, undefined, dependencies);
  assert.equal(writes, 1); assert.equal(meta.pixelsPreserved, true); assert.equal(meta.watermarkCropped, false);
  assert.equal(meta.originalHeight, 1024); assert.equal(meta.croppedHeight, 1024);
});

test('实际补载函数下载后取消或原期限已尽时，不解码、不写入、不重试下载', async () => {
  const provider = await loadOfflineCogView(), pixels = await fixturePixels;
  for (const phase of ['cancelled', 'expired']) {
    const controller = new AbortController(); let now = 0, decodes = 0, writes = 0, downloads = 0;
    const budget = new GenerationBudget({ now: () => now }); const reason = new Error('offline download cancelled');
    await withGenerationBudget(budget, () => assert.rejects(provider.materializeBlobFromSource(
      'fixture', 'https://offline.invalid/original', { providerReceipt: { pixelSha256: digest(pixels) } }, controller.signal, {
        downloadImage: async () => { downloads++; if (phase === 'cancelled') controller.abort(reason); else now = 420001; return { buffer: pixels, contentType: 'image/png' }; },
        preserveImage: async () => { decodes++; return {}; }, storeAsset: async () => { writes++; },
      }), error => phase === 'cancelled' ? error === reason : deadlineError(error)));
    assert.equal(downloads, 1); assert.equal(decodes, 0); assert.equal(writes, 0); assert.equal(budget.used.imageHttp, 0);
  }
});

test('生产元数据解析严格区分不存在和损坏，坏 JSON/null/数组/IO错误不能触发生图覆盖', t => {
  const observedStart = Date.now();
  const moduleUrl = new URL('../cogview.js', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    let fixture = 'null'; const io = [];
    for (const name of ['mkdir', 'readFile', 'readdir', 'stat', 'unlink', 'writeFile']) {
      const original = fs[name];
      fs[name] = async function (...args) {
        if (String(args[0]).replaceAll('\\\\', '/').includes('/.cache/cogview')) {
          io.push(name);
          if (name === 'readFile' && String(args[0]).endsWith('.json')) {
            if (fixture instanceof Error) throw fixture;
            return fixture;
          }
          throw new Error('REAL_CACHE_IO_PROHIBITED_IN_TEST');
        }
        return original.apply(this, args);
      };
    }
    syncBuiltinESMExports();
    const { createCogViewAssetGenerator } = await import(${JSON.stringify(moduleUrl)});
    let requests = 0, stores = 0; const results = [];
    const work = createCogViewAssetGenerator({ initializeCache: async () => {},
      requestImage: async () => { requests++; throw new Error('UNEXPECTED_NEW_GENERATION'); }, storeAsset: async () => { stores++; } });
    for (const value of ['not-json', 'null', '[]', 'false', Object.assign(new Error('offline IO rejection'), { code: 'EACCES' })]) {
      fixture = value;
      try { await work({ assetId: 'metadata-fixture', prompt: 'offline fixture' }); results.push('unexpected-success'); }
      catch (error) { results.push(error.reason); }
    }
    fixture = Object.assign(new Error('missing fixture'), { code: 'ENOENT' });
    try { await work({ assetId: 'missing-fixture', prompt: 'offline fixture' }); }
    catch (error) { results.push(error.message); }
    process.stdout.write(JSON.stringify({ requests, stores, results, io }));
  `], { encoding: 'utf8', timeout: 60000 });
  t.diagnostic(JSON.stringify({ isolatedMetadataChildMs: Date.now() - observedStart }));
  assert.equal(child.error, undefined); assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.requests, 1); assert.equal(result.stores, 0);
  assert.deepEqual(result.results, ['metadata_unreadable', 'metadata_unreadable', 'metadata_unreadable', 'metadata_unreadable', 'metadata_unreadable', 'UNEXPECTED_NEW_GENERATION']);
  assert.deepEqual(result.io, Array(6).fill('readFile'));
});

test('真实 provider HTTP 仍全局单并发，排队取消不扣原账本，其余不同 asset 归各自账本', async () => {
  const provider = await loadOfflineCogView(); const prior = process.env.BIGMODEL_API_KEY;
  process.env.BIGMODEL_API_KEY = 'offline-fixture-only';
  const inflight = createProviderInflight(), firstGate = deferred(), queuedCancel = new AbortController();
  const budgets = [new GenerationBudget(), new GenerationBudget(), new GenerationBudget()];
  let active = 0, peak = 0; const owners = [];
  const deps = { cooldown: { ready: async () => {} }, fetchRequest: async () => {
    owners.push(currentGenerationBudget()); active++; peak = Math.max(peak, active);
    try { if (owners.length === 1) await firstGate.promise;
      return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: 'b2ZmbGluZSBmaXh0dXJl' }] }) };
    } finally { active--; }
  } };
  try {
    const work = signal => provider.requestGeneratedImageUrl({ prompt: 'offline mock HTTP only', signal }, deps);
    const first = inflight.run('one', work, { budget: budgets[0] });
    const cancelled = inflight.run('two', work, { budget: budgets[1], signal: queuedCancel.signal });
    const rejected = assert.rejects(cancelled, /queued mock HTTP cancelled/u);
    const third = inflight.run('three', work, { budget: budgets[2] });
    await tick(); queuedCancel.abort(new Error('queued mock HTTP cancelled')); await rejected;
    assert.deepEqual(owners, [budgets[0]]); assert.equal(budgets[1].used.imageHttp, 0);
    firstGate.resolve(); await Promise.all([first, third]);
    assert.equal(peak, 1); assert.deepEqual(owners, [budgets[0], budgets[2]]);
    assert.deepEqual(budgets.map(budget => budget.used.imageHttp), [1, 0, 1]); await empty(inflight);
  } finally { firstGate.resolve(); if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});
