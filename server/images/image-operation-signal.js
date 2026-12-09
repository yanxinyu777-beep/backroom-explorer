import { currentGenerationBudget } from '../generation-budget.js';

const ownedSignals = new WeakMap();

/** The original action's absolute deadline covers local work as well as the
 * next provider request. Reconnecting must not create another 420 seconds.
 * Read-only replay is deliberately outside run(): only a separately verified
 * retained approval can use that exception, never fresh native/model work. */
export function createImageOperationSignal(routeSignal, {
  budget = currentGenerationBudget(), schedule = setTimeout, unschedule = clearTimeout,
} = {}) {
  routeSignal?.throwIfAborted?.();
  const controller = budget ? new AbortController() : null;
  const signal = controller
    ? routeSignal ? AbortSignal.any([routeSignal, controller.signal]) : controller.signal
    : routeSignal;
  const remainingMs = () => budget ? budget.remainingMs('total') : Infinity;
  const expiredAtStart = remainingMs() <= 0;
  let timer;
  const assertActive = () => {
    routeSignal?.throwIfAborted?.();
    signal?.throwIfAborted?.();
    if (budget && remainingMs() <= 0) {
      const error = budget.fail('total_deadline');
      controller.abort(error);
      throw error;
    }
  };
  if (controller) {
    ownedSignals.set(signal, { assertActive });
    if (!expiredAtStart) {
      timer = schedule(() => controller.abort(budget.fail('total_deadline')), remainingMs());
      timer?.unref?.();
    }
  }
  const dispose = () => { if (timer !== undefined) { unschedule(timer); timer = undefined; } };
  return { signal, expiredAtStart, assertActive, dispose,
    async run(work) {
      let cancel;
      try {
        assertActive();
        const interrupted = signal ? new Promise((_resolve, reject) => {
          cancel = () => reject(signal.reason);
          signal.addEventListener('abort', cancel, { once: true });
          if (signal.aborted) cancel();
        }) : null;
        const pending = Promise.resolve().then(() => { assertActive(); return work(signal); });
        const result = await (interrupted ? Promise.race([pending, interrupted]) : pending);
        assertActive();
        return result;
      } finally {
        if (cancel) signal.removeEventListener('abort', cancel);
        dispose();
      }
    },
  };
}

export function assertImageOperationActive(signal) {
  const owned = signal && ownedSignals.get(signal);
  if (owned) return owned.assertActive();
  signal?.throwIfAborted?.();
  const budget = currentGenerationBudget();
  if (budget && budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
}

export async function withImageOperationSignal(signal, work) {
  return createImageOperationSignal(signal).run(work);
}
