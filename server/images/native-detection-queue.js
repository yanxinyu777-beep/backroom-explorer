/** Shared intrinsic detector work, with caller-specific cancellation. A
 * completed observation may be cached by original SHA, not a scene approval.
 * Cancelling one consumer must not cancel a still-live coalesced consumer. */
export function createSharedNativeDetectionQueue({ run, validate, keyOf, busyError, capacity, maxPending }) {
  const cache = new Map(); let tail = Promise.resolve(); let pending = 0;
  const cancelled = signal => signal?.reason ?? Object.assign(new Error('本次本地图像检测已取消，原图保留。'), { code: 'ABORT_ERR' });
  const live = record => [...record.consumers].some(signal => signal?.aborted !== true);
  const observe = (record, signal) => {
    if (!signal) return record.promise;
    if (signal.aborted) return Promise.reject(cancelled(signal));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (complete, value) => {
        if (settled) return;
        settled = true; signal.removeEventListener('abort', onAbort); complete(value);
      };
      const onAbort = () => {
        if (record.started && !record.done && !live(record)) record.controller.abort(cancelled(signal));
        finish(reject, cancelled(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      record.promise.then(value => finish(resolve, value), error => finish(reject, error));
    });
  };
  return function detect(bytes, options = {}) {
    const signal = options?.signal ?? undefined;
    if (signal?.aborted) return Promise.reject(cancelled(signal));
    const key = keyOf(bytes);
    // A new live owner cannot join a job already irrevocably cancelled by
    // its former owners. It queues behind cleanup, not beside that inference.
    if (cache.get(key)?.controller.signal.aborted) cache.delete(key);
    if (cache.has(key)) {
      const record = cache.get(key);
      if (!record.done) record.consumers.add(signal);
      return observe(record, signal);
    }
    if (pending >= maxPending) return Promise.reject(busyError());
    pending++;
    // Queueing must not let caller mutation attach a result to the wrong SHA.
    const original = Buffer.from(bytes);
    const record = { consumers: new Set([signal]), controller: new AbortController(), done: false, started: false, promise: null };
    const result = tail.then(() => {
      if (!live(record)) throw cancelled([...record.consumers][0]);
      record.started = true;
      return run(original, { ...options, signal: record.controller.signal });
    }).then(value => {
      if (record.controller.signal.aborted) throw cancelled(record.controller.signal);
      validate(value, original); return value;
    }).catch(error => {
      if (cache.get(key) === record) cache.delete(key);
      throw error;
    }).finally(() => { pending--; record.done = true; record.consumers.clear(); });
    record.promise = result; tail = result.catch(() => {}); cache.set(key, record);
    while (cache.size > capacity) cache.delete(cache.keys().next().value);
    return observe(record, signal);
  };
}
