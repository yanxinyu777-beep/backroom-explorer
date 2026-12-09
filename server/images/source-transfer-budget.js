// One bounded source acquisition run, shared by metadata and original pixels.
// Every redirect is another GET. No retries, model calls or player budget.
const MiB = 1024 * 1024;
const fail = (code) => Object.assign(new Error(code), { code, retryable: false });
export function createSourceTransferBudget({ maxRequests = 15, maxBytes = 30 * MiB,
  maxResponseBytes = 5 * MiB, fetchImpl = globalThis.fetch } = {}) {
  if (![maxRequests, maxBytes, maxResponseBytes].every((n) => Number.isSafeInteger(n) && n >= 0)
    || maxRequests > 15 || maxBytes > 30 * MiB || maxResponseBytes > 5 * MiB
    || typeof fetchImpl !== 'function') throw fail('SOURCE_TRANSFER_BUDGET_INVALID');
  let requests = 0; let receivedBytes = 0; const receipts = [];
  return {
    snapshot: () => ({ maxRequests, maxBytes, maxResponseBytes, requests, receivedBytes,
      receipts: receipts.map((receipt) => ({ ...receipt })) }),
    async fetch(url, options = {}) {
      if ((options.method || 'GET') !== 'GET' || options.redirect !== 'manual') throw fail('SOURCE_TRANSFER_READ_ONLY_REQUIRED');
      if (requests >= maxRequests || receivedBytes >= maxBytes || maxResponseBytes === 0) throw fail('SOURCE_TRANSFER_BUDGET_EXHAUSTED');
      requests++;
      const receipt = { request: requests, host: new URL(url).hostname, status: null, receivedBytes: 0 };
      receipts.push(receipt);
      const response = await fetchImpl(url, options);
      receipt.status = response.status;
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > Math.min(maxResponseBytes, maxBytes - receivedBytes)) {
        await response.body?.cancel().catch(() => {}); receipt.stopped = 'declared-response-too-large';
        throw fail('SOURCE_TRANSFER_RESPONSE_TOO_LARGE');
      }
      if (!response.body) return response;
      const reader = response.body.getReader();
      const stream = new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) { controller.close(); return; }
            const bytes = value.byteLength;
            // A read chunk has already crossed the transport boundary. Count
            // it even when it is rejected, so a failed stream cannot hide its
            // actual bytes or donate them back to the next request's budget.
            receipt.receivedBytes += bytes; receivedBytes += bytes;
            if (receipt.receivedBytes > maxResponseBytes || receivedBytes > maxBytes) {
              receipt.stopped = 'stream-byte-budget'; await reader.cancel();
              controller.error(fail('SOURCE_TRANSFER_RESPONSE_TOO_LARGE')); return;
            }
            controller.enqueue(value);
          } catch (error) { controller.error(error); }
        },
        cancel: () => reader.cancel(),
      });
      return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
  };
}
