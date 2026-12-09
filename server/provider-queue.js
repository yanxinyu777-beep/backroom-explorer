import { AsyncResource } from 'node:async_hooks';
// Abortable FIFO. A cancelled waiter never starts work or holds a slot.
export function createProviderQueue(concurrency = 1) {
  let active = 0;
  const waiting = [];
  function drain() {
    while (active < concurrency && waiting.length) {
      const job = waiting.shift();
      job.signal?.removeEventListener('abort', job.cancel);
      if (job.signal?.aborted) { job.reject(job.signal.reason); continue; }
      active += 1;
      Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => { active -= 1; drain(); });
    }
  }
  return {
    run(work, signal) {
      signal?.throwIfAborted();
      return new Promise((resolve, reject) => {
        // drain() may run in another request's async context.
        const job = { work: AsyncResource.bind(work), signal, resolve, reject };
        job.cancel = () => {
          const index = waiting.indexOf(job);
          if (index >= 0) waiting.splice(index, 1);
          signal.removeEventListener('abort', job.cancel);
          reject(signal.reason);
        };
        signal?.addEventListener('abort', job.cancel, { once: true });
        waiting.push(job);
        drain();
      });
    },
    snapshot: () => ({ active, waiting: waiting.length }),
  };
}
