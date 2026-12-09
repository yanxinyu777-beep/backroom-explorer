// A UI timeout must cancel provider work, not merely abandon a Promise while
// the HTTP request continues spending resources in the background.
export async function callWithDeadline(work, { signal, timeoutMs, label }) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(Object.assign(new Error(label), { code: 'SCENE_MODEL_TIMEOUT' })), timeoutMs);
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(combined.reason);
    combined.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work(combined), aborted]); }
  finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
}
