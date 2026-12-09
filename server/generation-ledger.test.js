import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import crypto from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGenerationLedger } from './generation-ledger.js';
import { createGenerationBudgetMiddleware, currentGenerationBudget, GENERATION_LIMITS } from './generation-budget.js';
import * as budgetProfiles from './generation-budget.js';

test('服务重启后正文与补图共用原计数、原截止时间，不存正文或密钥', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backroom-budget-'));
  const file = path.join(dir, 'ledger.json');
  const store = createGenerationLedger(file);
  let now = 1000;
  let budget;
  const request = { path: '/api/session/start', get: () => 'private-operation', body: { narrative: 'private-story' } };
  const first = createGenerationBudgetMiddleware({ store, now: () => now });
  first(request, {}, () => { budget = currentGenerationBudget(); });
  for (let i = 0; i < 4; i += 1) budget.take('textCalls');
  budget.take('imageHttp');
  now += 10000;
  const restarted = createGenerationBudgetMiddleware({ store: createGenerationLedger(file), now: () => now });
  restarted({ ...request, path: '/api/images/regenerate-scene' }, {}, () => { budget = currentGenerationBudget(); });
  assert.equal(budget.used.textCalls, 4);
  assert.equal(budget.used.imageHttp, 1);
  assert.equal(budget.startedAt, 1000);
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  now = 1000 + GENERATION_LIMITS.totalMs;
  assert.throws(() => budget.take('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private-operation|private-story/u);
});

test('计数写入失败时在上游调用前停止，不能退回内存并继续消费', () => {
  let saves = 0;
  const error = Object.assign(new Error('disk unavailable'), { code: 'GENERATION_LEDGER_UNAVAILABLE' });
  const store = { load: () => [], save: () => { if (++saves > 1) throw error; } };
  let budget;
  const middleware = createGenerationBudgetMiddleware({ store });
  const request = { path: '/api/session/start', get: () => 'one' };
  middleware(request, {}, () => { budget = currentGenerationBudget(); });
  assert.throws(() => budget.take('imageHttp'), { code: 'GENERATION_LEDGER_UNAVAILABLE' });
  let payload;
  middleware(request, { status: (code) => { assert.equal(code, 503); return { json: (body) => { payload = body; } }; } }, () => assert.fail('不得继续'));
  assert.equal(payload.retryable, false);
});

test('损坏账本不静默清零，已消耗旧操作不因过期获得新额度', () => {
  const broken = createGenerationBudgetMiddleware({ store: { load() { throw new Error('corrupt'); } } });
  const request = { path: '/api/session/start', get: () => 'one' };
  broken(request, { status: (code) => { assert.equal(code, 503); return { json: (body) => assert.equal(body.retryable, false) }; } }, () => assert.fail('不得继续'));
  let saved;
  const store = { load: () => [{ key: 'a'.repeat(64), startedAt: 0, used: { textCalls: 2, textHttp: 3, imageHttp: 12, visionHttp: 4 } }], save: (value) => { saved = value; } };
  createGenerationBudgetMiddleware({ store, now: () => 1800001 })(request, {}, () => {});
  assert.equal(saved.length, 2);
  assert.equal(saved[0].used.textCalls, 2);
  assert.equal(saved[1].used.textCalls, 0);
});

test('同一补图操作超过保留时间后仍沿用耗尽计数与原截止，不靠重连或重启复活', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backroom-budget-retention-'));
  const store = createGenerationLedger(path.join(dir, 'ledger.json'));
  let now = 1000; let budget;
  const request = { path: '/api/images/regenerate-scene', get: () => 'same-expired-review', body: {} };
  createGenerationBudgetMiddleware({ store, now: () => now })(request, {}, () => { budget = currentGenerationBudget(); });
  for (let index = 0; index < 4; index++) budget.take('visionHttp');
  now += 1800001;
  createGenerationBudgetMiddleware({ store, now: () => now })(request, {}, () => { budget = currentGenerationBudget(); });
  assert.equal(budget.startedAt, 1000); assert.equal(budget.used.visionHttp, 4);
  assert.throws(() => budget.take('visionHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

const ledgerEntry = (operation, overrides = {}) => ({
  key: crypto.createHash('sha256').update(operation).digest('hex'), startedAt: 1000,
  used: { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 }, ...overrides,
});
const ledgerFixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backroom-budget-profiles-'));
  const file = path.join(dir, 'ledger.json');
  return { file, store: createGenerationLedger(file) };
};

test('旧三字段账仅在内存明确legacy，候选设置和重启绝不把旧4次变8次', () => {
  const { file, store } = ledgerFixture();
  const entry = ledgerEntry('legacy-closed', { used: { textCalls: 4, textHttp: 6, imageHttp: 2, visionHttp: 1 } });
  const original = JSON.stringify({ version: 1, entries: [entry] }, null, 2);
  writeFileSync(file, original);
  const originalStat = statSync(file);
  const loaded = store.load();
  assert.equal(loaded[0].profile, 'legacy-v1');
  assert.deepEqual(loaded[0].limits, GENERATION_LIMITS);
  const middleware = createGenerationBudgetMiddleware({ store, now: () => 11000,
    newOperationLimits: budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS });
  let restored;
  const request = { path: '/api/story/continue/stream', get: () => 'legacy-closed' };
  middleware(request, {}, () => { restored = currentGenerationBudget(); });
  assert.equal(restored.startedAt, 1000);
  assert.equal(restored.profile, 'legacy-v1');
  assert.deepEqual(restored.used, entry.used);
  assert.deepEqual(restored.limits, GENERATION_LIMITS);
  assert.throws(() => restored.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.equal(readFileSync(file, 'utf8'), original, '仅加载和耗尽的重连不得后台迁移旧文件');
  assert.equal(statSync(file).mtimeMs, originalStat.mtimeMs);
});

test('候选新账持久化实际profile/降额limits，默认重启、重连和补图保留原账', () => {
  assert.ok(budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS);
  const { file, store } = ledgerFixture();
  const limits = { ...budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS, imageHttp: 0, visionHttp: 0 };
  let clock = 1000; let budget;
  const request = { path: '/api/session/start/stream', get: () => 'new-four-drafts' };
  createGenerationBudgetMiddleware({ store, now: () => clock, newOperationLimits: limits })(request, {}, () => {
    budget = currentGenerationBudget();
  });
  limits.textCalls = 999;
  for (let index = 0; index < 6; index++) budget.take('textCalls');
  for (let index = 0; index < 7; index++) budget.take('textHttp');
  const stored = JSON.parse(readFileSync(file, 'utf8')).entries[0];
  assert.equal(stored.profile, 'reviewed-four-drafts-v1');
  assert.deepEqual(stored.limits, { ...budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS, imageHttp: 0, visionHttp: 0 });
  clock = 11000;
  const restarted = createGenerationBudgetMiddleware({ store: createGenerationLedger(file), now: () => clock });
  const reconnects = [request, { ...request, path: '/api/story/continue' }, {
    path: '/api/images/regenerate-scene', get: () => 'cannot-open-new-allowance',
    body: { currentScene: { generationOperationId: 'new-four-drafts' } },
  }];
  const budgets = [];
  for (const reconnect of reconnects) restarted(reconnect, {}, () => budgets.push(currentGenerationBudget()));
  for (const current of budgets) {
    assert.equal(current.startedAt, 1000); assert.equal(current.profile, 'reviewed-four-drafts-v1');
    assert.equal(current.used.textCalls, 6); assert.equal(current.used.textHttp, 7);
    assert.equal(current.limits.textCalls, 8); assert.equal(current.limits.imageHttp, 0);
  }
  assert.equal(budgets[0], budgets[2]);
  budget = budgets[0]; budget.take('textCalls'); budget.take('textCalls');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.throws(() => budget.take('imageHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  clock = 1000 + GENERATION_LIMITS.textMs;
  assert.throws(() => budget.take('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.equal(budget.remainingMs('imageHttp'), GENERATION_LIMITS.totalMs - GENERATION_LIMITS.textMs);
  restarted({ path: '/api/session/start', get: () => 'different-new-legacy' }, {}, () => {
    assert.equal(currentGenerationBudget().profile, 'legacy-v1');
    assert.deepEqual(currentGenerationBudget().limits, GENERATION_LIMITS);
  });
});

test('账本load/save均拒绝错误、未知、缺半边和擅增的预算元数据且不覆盖原文件', () => {
  const { file, store } = ledgerFixture();
  const legacy = ledgerEntry('strict-validation');
  const withLegacy = { ...legacy, profile: 'legacy-v1', limits: { ...GENERATION_LIMITS } };
  const four = { ...legacy, profile: 'reviewed-four-drafts-v1', limits: {
    ...GENERATION_LIMITS, textCalls: 8, textHttp: 10, maxProseDrafts: 4 } };
  const badEntries = [
    { ...legacy, allowance: 8 }, { ...legacy, used: { ...legacy.used, hiddenRequests: 0 } },
    { ...legacy, used: { ...legacy.used, textCalls: 5 } },
    { ...withLegacy, profile: 'unknown' }, { ...legacy, profile: 'legacy-v1' },
    { ...legacy, limits: { ...GENERATION_LIMITS } }, { ...withLegacy, limits: null },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, textCalls: 8 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, textHttp: 7 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, imageHttp: 13 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, visionHttp: 5 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, textMs: 270001 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, totalMs: 420001 } },
    { ...withLegacy, limits: { ...GENERATION_LIMITS, maxProseDrafts: 4 } },
    { ...four, limits: { ...four.limits, textCalls: 9 } },
    { ...four, limits: { ...four.limits, textHttp: 11 } },
    { ...four, limits: { ...four.limits, maxProseDrafts: 5 } },
    { ...four, limits: { ...four.limits, maxProseDrafts: '4' } },
    { ...four, limits: { ...four.limits, unknownLimit: 1 } },
    { ...four, used: { ...four.used, textHttp: 11 } },
  ];
  const validText = JSON.stringify({ version: 1, entries: [legacy] });
  for (const entry of badEntries) {
    writeFileSync(file, JSON.stringify({ version: 1, entries: [entry] }));
    assert.throws(() => store.load(), { code: 'GENERATION_LEDGER_UNAVAILABLE' }, JSON.stringify(entry));
    writeFileSync(file, validText);
    assert.throws(() => store.save([entry]), { code: 'GENERATION_LEDGER_UNAVAILABLE' }, JSON.stringify(entry));
    assert.equal(readFileSync(file, 'utf8'), validText);
  }
  for (const invalidEnvelope of [{ version: 1, entries: [legacy], extraProfile: 'new' },
    { version: 1, entries: [legacy, legacy] }, { version: 2, entries: [legacy] }]) {
    writeFileSync(file, JSON.stringify(invalidEnvelope));
    assert.throws(() => store.load(), { code: 'GENERATION_LEDGER_UNAVAILABLE' });
  }
});

test('自定义store返回的原limits/used对象后改不能重置恢复的计数或上限', () => {
  const entry = ledgerEntry('custom-store-copy', { profile: 'legacy-v1', limits: { ...GENERATION_LIMITS },
    used: { textCalls: 3, textHttp: 5, imageHttp: 0, visionHttp: 0 } });
  let budget;
  const middleware = createGenerationBudgetMiddleware({ store: { load: () => [entry], save() {} }, now: () => 2000 });
  middleware({ path: '/api/story/continue', get: () => 'custom-store-copy' }, {}, () => { budget = currentGenerationBudget(); });
  entry.limits.textCalls = 100; entry.used.textCalls = 0;
  assert.equal(budget.limits.textCalls, 4); assert.equal(budget.used.textCalls, 3);
  budget.take('textCalls');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

test('坏自定义store和不完整元数据同样停机，不把null视为没有旧账', () => {
  const legacy = ledgerEntry('bad-custom-store');
  let getterReads = 0;
  const accessor = { ...legacy };
  Object.defineProperty(accessor, 'used', { enumerable: true,
    get() { getterReads++; return legacy.used; } });
  const accessorArray = [];
  Object.defineProperty(accessorArray, '0', { enumerable: true,
    get() { getterReads++; return legacy; } });
  const badLoads = [null, undefined, {}, [accessor], accessorArray,
    Object.assign([legacy], { hiddenAllowance: 8 }), Array(1),
    [{ ...legacy, key: { toString: () => legacy.key } }],
    [{ ...legacy, profile: undefined, limits: { ...GENERATION_LIMITS } }]];
  for (const loaded of badLoads) {
    let saves = 0;
    const middleware = createGenerationBudgetMiddleware({ store: {
      load: () => loaded, save() { saves++; },
    } });
    middleware({ path: '/api/session/start', get: () => 'must-not-open' }, {
      status(code) { assert.equal(code, 503); return { json(body) {
        assert.equal(body.code, 'GENERATION_LEDGER_UNAVAILABLE'); assert.equal(body.retryable, false);
      } }; },
    }, () => assert.fail('坏账不能重开预算'));
    assert.equal(saves, 0);
  }
  assert.equal(getterReads, 0);
});

test('运行中只减额也持久化，并在默认重启后保留原始起点', () => {
  const { file, store } = ledgerFixture();
  let clock = 1000; let budget;
  const request = { path: '/api/story/continue', get: () => 'reduce-without-reset' };
  createGenerationBudgetMiddleware({ store, now: () => clock })(request, {}, () => { budget = currentGenerationBudget(); });
  budget.take('textCalls');
  budget.limits = { ...budget.limits, textCalls: 2, textMs: 20000 };
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).entries[0].limits.textCalls, 2);
  clock = 11000;
  createGenerationBudgetMiddleware({ store, now: () => clock,
    newOperationLimits: budgetProfiles.REVIEWED_FOUR_DRAFT_LIMITS })(request, {}, () => { budget = currentGenerationBudget(); });
  assert.equal(budget.startedAt, 1000); assert.equal(budget.remainingMs('textCalls'), 10000);
  assert.equal(budget.profile, 'legacy-v1'); assert.equal(budget.used.textCalls, 1);
  budget.take('textCalls');
  assert.throws(() => budget.take('textCalls'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  clock = 21000;
  assert.throws(() => budget.take('textHttp'), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});
