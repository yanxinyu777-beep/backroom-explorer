import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { sceneImageOperationId } from '../src/content-contract.js';

const scope = new AsyncLocalStorage();
export const GENERATION_LIMITS = Object.freeze({ textCalls: 4, textHttp: 6, imageHttp: 12, visionHttp: 4, textMs: 270000, totalMs: 420000 });
export const LEGACY_GENERATION_LIMITS = GENERATION_LIMITS;
// Prospective, explicit candidate only. Never use a changed default to restore
// an operation whose allowance was fixed when it first entered the ledger.
export const REVIEWED_FOUR_DRAFT_LIMITS = Object.freeze({ ...GENERATION_LIMITS,
  textCalls: 8, textHttp: 10, maxProseDrafts: 4 });
// The web admits one extra edit/review pair only for a genuinely improving
// new draft. Its ledger allowance is fixed on admission, never by a retry.
export const WEB_ADAPTIVE_REVIEW_LIMITS = Object.freeze({ ...REVIEWED_FOUR_DRAFT_LIMITS,
  textCalls: 6, textHttp: 8, maxProseDrafts: 3 });
export const usesWebAdaptiveReview = ({ limits } = {}) => limits?.maxProseDrafts === WEB_ADAPTIVE_REVIEW_LIMITS.maxProseDrafts
  && limits.textCalls === WEB_ADAPTIVE_REVIEW_LIMITS.textCalls && limits.textHttp === WEB_ADAPTIVE_REVIEW_LIMITS.textHttp;
// New operations only. A retry inside the provider adapter is still an
// actual upstream request and cannot create a hidden seventh attempt.
export const WEB_BEST_DRAFT_LIMITS = Object.freeze({ ...WEB_ADAPTIVE_REVIEW_LIMITS, textHttp: 6 });
export const usesWebBestDraft = ({ limits } = {}) => limits?.maxProseDrafts === WEB_BEST_DRAFT_LIMITS.maxProseDrafts
  && limits.textCalls === WEB_BEST_DRAFT_LIMITS.textCalls && limits.textHttp === WEB_BEST_DRAFT_LIMITS.textHttp;
const PROFILE_LIMITS = Object.freeze({
  'legacy-v1': LEGACY_GENERATION_LIMITS,
  'reviewed-four-drafts-v1': REVIEWED_FOUR_DRAFT_LIMITS,
});
const COUNTER_KINDS = Object.freeze(['textCalls', 'textHttp', 'imageHttp', 'visionHttp']);
const invalidLimits = () => Object.assign(new TypeError('generation_budget_limits_invalid'), {
  code: 'GENERATION_BUDGET_LIMITS_INVALID', retryable: false,
});
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

// Read only plain data. Accessors/unknown fields are not a second, uninspected
// channel for changing an allowance during load or copying it into a budget.
function exactDataKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const actual = Reflect.ownKeys(descriptors);
  return actual.length === keys.length && actual.every((key) => typeof key === 'string'
    && keys.includes(key) && own(descriptors[key], 'value') && descriptors[key].enumerable);
}

export function normalizeGenerationBudgetLimits(limits, profile) {
  const resolvedProfile = profile === undefined
    ? (limits && own(limits, 'maxProseDrafts') ? 'reviewed-four-drafts-v1' : 'legacy-v1') : profile;
  if (typeof resolvedProfile !== 'string' || !own(PROFILE_LIMITS, resolvedProfile)) throw invalidLimits();
  const ceiling = PROFILE_LIMITS[resolvedProfile];
  if (!exactDataKeys(limits, Object.keys(ceiling))) throw invalidLimits();
  const copied = {};
  for (const key of Object.keys(ceiling)) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > ceiling[key]) throw invalidLimits();
    copied[key] = value;
  }
  return { profile: resolvedProfile, limits: Object.freeze(copied) };
}

// Shared by the durable store and custom/in-memory store restoration. Legacy
// entries receive explicit metadata in memory; merely loading never saves it.
export function normalizeGenerationLedgerEntries(entries) {
  if (!Array.isArray(entries) || Object.getPrototypeOf(entries) !== Array.prototype
    || entries.length > 1000) throw invalidLimits();
  const descriptors = Object.getOwnPropertyDescriptors(entries);
  if (Reflect.ownKeys(descriptors).length !== entries.length + 1) throw invalidLimits();
  for (let index = 0; index < entries.length; index++) {
    if (!own(descriptors, String(index)) || !own(descriptors[index], 'value')
      || !descriptors[index].enumerable) throw invalidLimits();
  }
  const keys = new Set();
  return Array.from(entries, (entry) => {
    const hasProfile = entry && own(entry, 'profile');
    const hasLimits = entry && own(entry, 'limits');
    if (hasProfile !== hasLimits || !exactDataKeys(entry,
      hasProfile ? ['key', 'startedAt', 'used', 'profile', 'limits'] : ['key', 'startedAt', 'used'])
      || (hasProfile && typeof entry.profile !== 'string')
      || typeof entry.key !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.key) || keys.has(entry.key)
      || !Number.isSafeInteger(entry.startedAt) || entry.startedAt < 0
      || !exactDataKeys(entry.used, COUNTER_KINDS)) throw invalidLimits();
    const configuration = normalizeGenerationBudgetLimits(hasLimits ? entry.limits : GENERATION_LIMITS,
      hasProfile ? entry.profile : 'legacy-v1');
    const used = {};
    for (const kind of COUNTER_KINDS) {
      const count = entry.used[kind];
      if (!Number.isSafeInteger(count) || count < 0 || count > configuration.limits[kind]) throw invalidLimits();
      used[kind] = count;
    }
    keys.add(entry.key);
    return { key: entry.key, startedAt: entry.startedAt, used, ...configuration };
  });
}

export class GenerationBudget {
  #limits;
  #profile;
  constructor({ now = Date.now, limits = GENERATION_LIMITS, profile, onCharge = null } = {}) {
    const configuration = normalizeGenerationBudgetLimits(limits, profile);
    this.now = now;
    this.#limits = configuration.limits;
    this.#profile = configuration.profile;
    this.startedAt = now();
    this.used = { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 };
    this.requests = [];
    this.onCharge = onCharge;
  }
  get profile() { return this.#profile; }
  get limits() { return this.#limits; }
  set limits(limits) {
    const configuration = normalizeGenerationBudgetLimits(limits, this.#profile);
    if (Object.keys(this.#limits).some((kind) => configuration.limits[kind] > this.#limits[kind])
      || COUNTER_KINDS.some((kind) => configuration.limits[kind] < this.used[kind])) throw invalidLimits();
    this.#limits = configuration.limits;
    this.onCharge?.();
  }
  snapshot() {
    return { used: { ...this.used }, limits: { ...this.limits }, profile: this.profile,
      requests: this.requests.map((entry) => ({ ...entry })), elapsedMs: this.now() - this.startedAt };
  }
  record(kind, status, elapsedMs) { this.requests.push({ kind, status, elapsedMs }); }
  fail(reason) {
    return Object.assign(new Error(`generation_budget_exhausted:${reason}`), {
      code: 'GENERATION_BUDGET_EXHAUSTED', retryable: false, budgetKind: reason, budget: this.snapshot(),
    });
  }
  remainingMs(kind) {
    const limit = kind.startsWith('text') ? this.limits.textMs : this.limits.totalMs;
    return Math.max(0, this.startedAt + limit - this.now());
  }
  take(kind) {
    if (!COUNTER_KINDS.includes(kind)) throw new TypeError(`Unknown generation budget: ${kind}`);
    if (!this.remainingMs(kind) || this.used[kind] >= this.limits[kind]) throw this.fail(kind);
    this.used[kind] += 1;
    this.onCharge?.();
  }
  signal(kind, signal) {
    const remaining = this.remainingMs(kind);
    if (!remaining) throw this.fail(`${kind}_deadline`);
    const deadline = AbortSignal.timeout(remaining);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  }
}

export const withGenerationBudget = (budget, work) => scope.run(budget, work);
export const currentGenerationBudget = () => scope.getStore();
export function spendGenerationBudget(kind, signal) {
  signal?.throwIfAborted();
  const budget = currentGenerationBudget();
  budget?.take(kind);
  return budget ? budget.signal(kind, signal) : signal;
}

// Across HTTP reconnects/image top-ups, without storing prompts or secrets.
// Retention is fixed, not refreshed by a repeatedly failing request.
export function createGenerationBudgetMiddleware({ now = Date.now, maxEntries = 1000, retentionMs = 1800000,
  store = null, newOperationLimits = GENERATION_LIMITS } = {}) {
  const newOperationConfiguration = normalizeGenerationBudgetLimits(newOperationLimits);
  const ledger = new Map();
  let storageError = null;
  const persist = () => {
    if (storageError) throw storageError;
    try {
      store?.save([...ledger].map(([key, budget]) => ({ key, startedAt: budget.startedAt,
        used: { ...budget.used }, profile: budget.profile, limits: { ...budget.limits } })));
    } catch (error) { storageError = error; throw error; }
  };
  try {
    for (const entry of normalizeGenerationLedgerEntries(store ? store.load() : [])) {
      // A used action is a closed tombstone after its deadline, not a new
      // allowance after retention/restart. Only unused abandoned slots expire.
      if (now() - entry.startedAt > retentionMs && Object.values(entry.used).every((count) => count === 0)) continue;
      const budget = new GenerationBudget({ now, onCharge: persist, limits: entry.limits, profile: entry.profile });
      budget.startedAt = entry.startedAt;
      budget.used = { ...entry.used };
      ledger.set(entry.key, budget);
    }
  } catch (error) { storageError = error; }
  return (request, response, next) => {
    if (request.method === 'GET' && request.path === '/api/generation/status') {
      // A status query must never allocate, charge or refresh an operation.
      // A completed local candidate does not need this network check.
      response.set('Cache-Control', 'no-store');
      if (storageError) return response.status(503).json({ known: false, unavailable: true });
      const token = request.get('X-Generation-Operation');
      const budget = typeof token === 'string' && token.length > 0 && token.length <= 128
        ? ledger.get(crypto.createHash('sha256').update(token).digest('hex')) : undefined;
      if (!budget) return response.json({ known: false });
      const remainingMs = budget.remainingMs('imageHttp');
      return response.json({ known: true, remainingMs });
    }
    if (!/^\/api\/(?:session\/start|story\/(?:continue|transition)|images\/(?:regenerate-scene|quick-scene))(?:\/stream)?$/u.test(request.path)) return next();
    if (storageError) return response.status(503).json({ code: 'GENERATION_LEDGER_UNAVAILABLE', retryable: false, detail: '生成计数记录不可用，已停止请求以避免重复消耗。请检查服务端存储。' });
    const body = request.body ?? {};
    const imageRequest = request.path.startsWith('/api/images/');
    // A supplemental image UUID/header must not bypass the originating turn's
    // accumulated requests and deadline. Legacy scenes keep their stable id.
    const headerToken = request.get('X-Generation-Operation');
    const imageToken = imageRequest ? sceneImageOperationId(body.currentScene) : '';
    const token = String(imageToken || headerToken || '').slice(0, 128);
    const readOnlyResult = request.get('X-Read-Only-Generation-Result') === '1';
    if (readOnlyResult && !(request.method === 'POST' && request.path === '/api/images/regenerate-scene')) {
      return response.status(400).json({ error: 'generation_read_only_unsupported', retryable: false,
        detail: '这个入口不支持只读找回，未发起生成。' });
    }
    const requireExisting = readOnlyResult || request.get('X-Require-Existing-Generation') === '1';
    const missingOriginal = () => response.status(409).json({ error: 'generation_original_unavailable', retryable: false,
      detail: '找不到与本次恢复相符的原请求记录，未生成新内容或重开预算；原存档和暂存保留。' });
    // Resume is an atomic constraint, not a prior status check. A ledger may
    // disappear between a read and the next request (restart/eviction).
    if (requireExisting && (!token || headerToken !== token || readOnlyResult && !imageToken)) return missingOriginal();
    const fallback = request.path.includes('/session/start') ? crypto.randomUUID()
      : request.path.startsWith('/api/story/transition')
        // Entry is a separate explicit operation, never a continuation/image
        // top-up. Legacy reconnects still share one stable entry allowance.
        ? `${body.runId}|${body.turnCount}|${body.currentLevel?.slug}|transition|${body.pendingTransition?.toLevel?.slug || ''}`
        : `${body.runId}|${body.turnCount}|${body.currentLevel?.slug}|${body.action || body.currentScene?.narrative || ''}`;
    const key = crypto.createHash('sha256').update(token || fallback).digest('hex');
    request.generationOperationId = token || fallback;
    for (const [id, entry] of ledger) if (now() - entry.startedAt > retentionMs
      && Object.values(entry.used).every((count) => count === 0)) ledger.delete(id);
    request.generationOperationCreated = !ledger.has(key);
    if (request.generationOperationCreated) {
      if (requireExisting) return missingOriginal();
      if (ledger.size >= maxEntries) return response.status(503).json({ error: 'generation_capacity', retryable: false, detail: '生成任务过多，请稍后再试。' });
      ledger.set(key, new GenerationBudget({ now, onCharge: persist, ...newOperationConfiguration }));
      try { persist(); } catch (error) { return next(error); }
    }
    withGenerationBudget(ledger.get(key), next);
  };
}
