import { setTimeout as delay } from 'node:timers/promises';

// A provider overload is not a bad image. Hold the retained candidate set and
// wait before the next HTTP request; waiting must neither charge nor renew a
// generation budget. Shared across scenes so another waiter cannot hammer it.
export function createProviderCooldown({ now = Date.now, wait = delay } = {}) {
  let until = 0;
  return {
    defer(retryAfter) {
      const seconds = Number(retryAfter);
      const dateMs = Date.parse(retryAfter);
      const requested = retryAfter && Number.isFinite(seconds) ? seconds * 1000
        : Number.isFinite(dateMs) ? dateMs - now() : 30000;
      const ms = Math.min(60000, Math.max(1000, requested));
      until = Math.max(until, now() + ms);
      return ms;
    },
    async ready(signal) {
      signal?.throwIfAborted();
      while (now() < until) {
        await wait(until - now(), undefined, { signal });
        signal?.throwIfAborted();
      }
    },
  };
}
