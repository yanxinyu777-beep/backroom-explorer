export const EXISTING_GENERATION_HEADERS = Object.freeze({ 'X-Require-Existing-Generation': '1' });
export const READ_ONLY_GENERATION_HEADERS = Object.freeze({ 'X-Read-Only-Generation-Result': '1' });

export async function readOperationStatus(operationId, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!operationId) return null;
  const timeout = AbortSignal.timeout(5000);
  const response = await fetchImpl('/api/generation/status', {
    headers: { 'X-Generation-Operation': operationId },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: 'no-store',
  });
  if (!response.ok) return null;
  const status = await response.json();
  if (status?.known === false) return { known: false };
  return status?.known === true && Number.isSafeInteger(status.remainingMs) && status.remainingMs >= 0
    ? { known: true, remainingMs: status.remainingMs } : null;
}
