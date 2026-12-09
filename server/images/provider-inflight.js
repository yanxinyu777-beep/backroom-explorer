import { currentGenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createProviderQueue } from '../provider-queue.js';
import { createImageOperationSignal } from './image-operation-signal.js';

const cancellation = signal => signal?.reason ?? new DOMException('Image generation subscriber cancelled.', 'AbortError');

/** Model work belongs to its original action ledger, unlike intrinsic native
 * observations which may be shared across ledgers. Completed asset reuse is
 * performed by the caller AFTER acquiring the per-asset exclusion below.
 * No completed promises, budget renewals or request charges live here. */
export function createProviderInflight({ createOperation = createImageOperationSignal } = {}) {
  const byBudget = new WeakMap();
  const assetQueues = new Map();
  const pending = new Set();
  function entriesFor(budget) {
    // Unowned diagnostic/legacy calls must never accidentally join another
    // explicit call. They may still read a completed immutable disk asset.
    if (!budget) return new Map();
    let entries = byBudget.get(budget);
    if (!entries) { entries = new Map(); byBudget.set(budget, entries); }
    return entries;
  }
  async function exclusive(key, signal, work) {
    let queue = assetQueues.get(key);
    if (!queue) { queue = createProviderQueue(1); assetQueues.set(key, queue); }
    try { return await queue.run(work, signal); }
    finally {
      // The FIFO releases an ACTIVE slot only when the actual work settles,
      // not when its subscribers stop waiting. Never permit a new owner to
      // overwrite that asset during the former owner's cancellation cleanup.
      setImmediate(() => {
        const state = queue.snapshot();
        if (!state.active && !state.waiting && assetQueues.get(key) === queue) assetQueues.delete(key);
      });
    }
  }
  function subscribe(entry, signal) {
    return new Promise((resolve, reject) => {
      const subscriber = { active: true };
      const detach = reason => {
        if (!subscriber.active) return;
        subscriber.active = false;
        signal?.removeEventListener('abort', cancel);
        entry.subscribers.delete(subscriber);
        if (!entry.settled && !entry.subscribers.size) {
          entry.closed = true;
          if (entry.entries.get(entry.key) === entry) entry.entries.delete(entry.key);
          entry.controller.abort(reason ?? new DOMException('No active image generation owners.', 'AbortError'));
        }
      };
      const cancel = () => { const reason = cancellation(signal); detach(reason); reject(reason); };
      entry.subscribers.add(subscriber);
      signal?.addEventListener('abort', cancel, { once: true });
      entry.promise.then(value => {
        if (!subscriber.active) return;
        try {
          const copy = structuredClone(value);
          detach(); resolve(copy);
        } catch (error) {
          // Unexpected provider/adapter values must reject this consumer,
          // never leave an active Promise waiting forever after work settled.
          detach(); reject(error);
        }
      }, error => {
        if (!subscriber.active) return;
        detach(); reject(error);
      });
      if (signal?.aborted) cancel();
    });
  }
  return {
    run(key, work, { signal, budget = currentGenerationBudget() } = {}) {
      signal?.throwIfAborted?.();
      if (typeof key !== 'string' || !key || typeof work !== 'function') throw new TypeError('PROVIDER_INFLIGHT_INPUT_INVALID');
      if (budget && budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
      const entries = entriesFor(budget);
      const previous = entries.get(key);
      if (previous && !previous.closed && !previous.operation.signal.aborted) return subscribe(previous, signal);
      const controller = new AbortController();
      const operation = createOperation(controller.signal, { budget: budget ?? null });
      const entry = { key, entries, controller, operation, subscribers: new Set(), settled: false, closed: false, promise: null };
      entries.set(key, entry); pending.add(entry);
      // Register subscribers and preserve the first ledger BEFORE asynchronous
      // queue admission; cancellation while queued must not start/charge work.
      entry.promise = Promise.resolve().then(() => operation.run(taskSignal => exclusive(key, taskSignal, () => {
        operation.assertActive();
        return withGenerationBudget(budget, () => work(taskSignal));
      }))).then(value => {
        operation.assertActive(); entry.settled = true;
        return value;
      }).finally(() => {
        entry.settled = true; pending.delete(entry);
        if (entries.get(key) === entry) entries.delete(key);
        operation.dispose();
      });
      entry.promise.catch(() => {});
      return subscribe(entry, signal);
    },
    snapshot() {
      const queues = [...assetQueues.values()].map(queue => queue.snapshot());
      return { pending: pending.size, assetLocks: assetQueues.size,
        running: queues.reduce((sum, state) => sum + state.active, 0), waiting: queues.reduce((sum, state) => sum + state.waiting, 0) };
    },
  };
}
