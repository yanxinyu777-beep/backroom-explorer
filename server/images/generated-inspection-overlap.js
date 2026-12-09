import { assertImageOperationActive } from './image-operation-signal.js';

/** A request-scoped sidecar, not a quality or scene certificate. An original
 * may start native checks while later provider requests are queued. Only the
 * native caches, keyed by the exact original bytes, carry work forward; the
 * final scene pipeline still checks every retained/original image itself. */
export function createGeneratedInspectionOverlap({ inspect, signal } = {}) {
  if (typeof inspect !== 'function') throw new TypeError('Image inspection callback is required.');
  const controller = new AbortController();
  const workSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const settled = [];
  let closed = false;
  return {
    onAssetReady(event) {
      if (closed || workSignal.aborted) return;
      // Observe both success and failure immediately so an early native
      // error cannot become an unhandled rejection before the batch ends.
      const task = Promise.resolve().then(async () => {
        assertImageOperationActive(workSignal);
        await inspect(event, { signal: workSignal });
        assertImageOperationActive(workSignal);
      });
      settled.push(task.then(() => ({ ok: true }), (error) => ({ ok: false, error })));
    },
    async finish() {
      closed = true;
      const results = await Promise.all(settled);
      assertImageOperationActive(workSignal);
      const failure = results.find(result => !result.ok);
      if (failure) throw failure.error;
    },
    async cancel(reason = new DOMException('Image inspection sidecar closed.', 'AbortError')) {
      // Cancel only this request's detector subscription. A shared native
      // detector or another consumer of the same original keeps its owner.
      closed = true;
      controller.abort(reason);
      await Promise.all(settled);
    },
  };
}
