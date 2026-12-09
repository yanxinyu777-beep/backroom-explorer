import { createHash } from 'node:crypto';

export const NATIVE_INSPECTION_QUEUE_VERSION = 'original-bound-native-prefetch-v1';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** Prefetch ONLY independent native detector queues. Quality decisions,
 * source/colour checks and duplicate comparisons still run in manifest order.
 * Per-run promises are pinned even on failure: a later caller cannot turn an
 * evicted detector error into another inference or into an empty result. */
export function prepareNativeInspectionBatch(originals, { textDetector, personDetector, signal } = {}) {
  signal?.throwIfAborted?.();
  if (!Array.isArray(originals) || originals.length !== 3 || originals.some(bytes => !Buffer.isBuffer(bytes) || !bytes.length)
    || typeof textDetector !== 'function' || typeof personDetector !== 'function') {
    throw new TypeError('NATIVE_PREFETCH_REQUIRES_THREE_ORIGINALS_AND_BOTH_REAL_DETECTORS');
  }
  const records = new Map(); const observed = [];
  const schedule = (kind, operation) => {
    const row = { kind, status: 'pending' }; observed.push(row);
    // Every rejection is handled at scheduling time, even before its image
    // reaches the ordered final loop. Failed work is retained, not retried.
    let value;
    try { value = operation(); } catch (error) { value = Promise.reject(error); }
    return Promise.resolve(value).then(result => {
      row.status = 'fulfilled'; return { status: 'fulfilled', result };
    }, error => {
      row.status = 'rejected'; row.error = { code: error?.code || null, message: error?.message || String(error) };
      return { status: 'rejected', error };
    });
  };
  for (const bytes of originals) {
    const hash = sha(bytes);
    if (records.has(hash)) continue; // identical original bytes, not scene approval
    const immutableInput = Buffer.from(bytes);
    const record = { hash, text: schedule('text', () => textDetector(immutableInput, { signal })),
      person: schedule('person', () => personDetector(immutableInput)) };
    records.set(hash, record);
  }
  const lookup = (kind, bytes, options = {}) => {
    options.signal?.throwIfAborted?.(); signal?.throwIfAborted?.();
    const record = Buffer.isBuffer(bytes) && records.get(sha(bytes));
    if (!record) throw new Error('NATIVE_PREFETCH_UNKNOWN_OR_CHANGED_ORIGINAL');
    return record[kind].then(value => { if (value.status === 'rejected') throw value.error; return value.result; });
  };
  return Object.freeze({
    textDetector: (bytes, options) => lookup('text', bytes, options),
    personDetector: bytes => lookup('person', bytes),
    async drain() {
      await Promise.all([...records.values()].flatMap(record => [record.text, record.person]));
      return { version: NATIVE_INSPECTION_QUEUE_VERSION, originalImages: originals.length, uniqueOriginals: records.size,
        textJobs: observed.filter(row => row.kind === 'text').length,
        personJobs: observed.filter(row => row.kind === 'person').length,
        allSettled: observed.every(row => row.status !== 'pending'),
        allFulfilled: observed.every(row => row.status === 'fulfilled'),
        jobs: observed.map(row => ({ ...row })),
        limitation: 'Queue completion is not pixel, person, source, geometry or scene-quality acceptance.' };
    }
  });
}
