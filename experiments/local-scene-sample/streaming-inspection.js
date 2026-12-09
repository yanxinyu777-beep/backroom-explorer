import { createHash } from 'node:crypto';

export const STREAMING_INSPECTION_VERSION = 'frozen-original-ordered-native-stream-v1';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const errorInfo = error => ({ code: error?.code || null, message: error?.message || String(error),
  ...(error?.detectorPhase ? { detectorPhase: error.detectorPhase } : {}),
  ...(error?.detectorReason ? { detectorReason: error.detectorReason } : {}) });
const failure = code => Object.assign(new Error(code), { code });

/** Experimental orchestration, not an image approval. The caller supplies
 * the unchanged complete native validators and owns cancellation/worker life.
 * Originals arrive one at a time; native work may overlap the NEXT renderer,
 * while final image decisions and previous perceptual hashes stay ordered. */
export function createStreamingNativeInspection({ expectedIds, textDetector, personDetector,
  inspectImage, inspectSet, assertActive, signal, onFailure = () => {},
  now = () => performance.now(), startedAtMs = now(), deadlineEpochMs } = {}) {
  if (!Array.isArray(expectedIds) || expectedIds.length !== 3 || new Set(expectedIds).size !== 3
    || expectedIds.some(id => typeof id !== 'string' || !/^[a-z\d][a-z\d.-]{0,64}$/u.test(id))
    || [textDetector, personDetector, inspectImage, inspectSet, assertActive, onFailure, now].some(fn => typeof fn !== 'function')
    || !Number.isFinite(startedAtMs) || !Number.isSafeInteger(deadlineEpochMs)) {
    throw new TypeError('NATIVE_STREAM_REQUIRES_THREE_IDS_VALIDATORS_AND_ORIGINAL_DEADLINE');
  }
  const ids = [...expectedIds]; const entries = []; const byId = new Map();
  let sealed = false, firstFailure, finishPromise;
  let orderedTail = Promise.resolve();
  const elapsed = () => now() - startedAtMs;
  const fail = error => {
    if (!firstFailure) {
      firstFailure = { error };
      try { onFailure(error); } catch (callbackError) { firstFailure.callbackError = errorInfo(callbackError); }
    }
    return error;
  };
  const check = () => {
    if (firstFailure) throw firstFailure.error;
    try { signal?.throwIfAborted?.(); assertActive(); }
    catch (error) { throw fail(error); }
  };
  check();

  const schedule = (entry, kind, operation) => {
    const state = { status: 'pending', queuedAfterMs: elapsed() };
    entry.native[kind] = state;
    let raw;
    try { check(); raw = operation(); } catch (error) { raw = Promise.reject(error); }
    // Attach the rejection handler immediately, not when the ordered consumer
    // eventually reaches this image. Failed promises stay pinned, never retry.
    return Promise.resolve(raw).then(result => {
      state.status = 'fulfilled'; state.settledAfterMs = elapsed();
      return { status: 'fulfilled', result };
    }, error => {
      state.status = 'rejected'; state.settledAfterMs = elapsed(); state.error = errorInfo(error);
      fail(error); return { status: 'rejected', error };
    });
  };
  const suppliedDetector = (entry, kind) => async (bytes, options = {}) => {
    check(); options.signal?.throwIfAborted?.();
    if (!Buffer.isBuffer(bytes) || sha(bytes) !== entry.sha256) throw fail(failure('NATIVE_STREAM_CHANGED_OR_UNKNOWN_ORIGINAL'));
    const outcome = await entry.tasks[kind];
    check();
    if (outcome.status === 'rejected') throw outcome.error;
    return outcome.result;
  };

  function register(id, bytes, { sha256 } = {}) {
    check();
    if (sealed) throw fail(failure('NATIVE_STREAM_ALREADY_SEALED'));
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw fail(failure('NATIVE_STREAM_ORIGINAL_REQUIRED'));
    const digest = sha(bytes);
    if (sha256 !== digest) throw fail(failure('NATIVE_STREAM_ORIGINAL_SHA_MISMATCH'));
    const prior = byId.get(id);
    if (prior) {
      if (prior.sha256 !== digest) throw fail(failure('NATIVE_STREAM_ORIGINAL_REPLACED'));
      return { id, sha256: digest }; // exact reconnect before seal, no new jobs
    }
    if (entries.length >= ids.length || id !== ids[entries.length]) throw fail(failure('NATIVE_STREAM_UNEXPECTED_IMAGE_ORDER'));
    if (entries.some(entry => entry.sha256 === digest)) throw fail(failure('NATIVE_STREAM_DUPLICATE_ORIGINAL'));
    const index = entries.length;
    const entry = { id, sha256: digest, buffer: Buffer.from(bytes), registeredAfterMs: elapsed(),
      status: 'pending', native: {}, tasks: {} };
    entries.push(entry); byId.set(id, entry);
    entry.tasks.text = schedule(entry, 'text', () => textDetector(Buffer.from(entry.buffer), { signal }));
    entry.tasks.person = schedule(entry, 'person', () => personDetector(Buffer.from(entry.buffer)));
    entry.inspection = orderedTail.then(async () => {
      check(); entry.startedAfterMs = elapsed(); entry.status = 'running';
      const previousHashes = entries.slice(0, index).map(item => item.result?.local?.metrics?.perceptualHash).filter(Boolean);
      const result = await inspectImage(entry.buffer, { signal, previousHashes,
        textDetector: suppliedDetector(entry, 'text'), personDetector: suppliedDetector(entry, 'person') });
      check(); entry.result = result;
      if (result?.local?.valid !== true || result?.person?.checked !== true || result.person.valid !== true
        || result.person.sha256 !== entry.sha256) throw failure('NATIVE_STREAM_IMAGE_REJECTED_OR_INCOMPLETE');
      entry.status = 'complete'; entry.completedAfterMs = elapsed();
    }).catch(error => {
      entry.status = 'rejected'; entry.completedAfterMs = elapsed(); entry.error = errorInfo(error); fail(error);
    });
    orderedTail = entry.inspection;
    return { id, sha256: digest };
  }

  async function drain() {
    // Cleanup/evidence only: it never submits work or grants an approval,
    // and is deliberately usable AFTER cancellation and the original deadline.
    await Promise.all(entries.flatMap(entry => [entry.tasks.text, entry.tasks.person, entry.inspection]));
  }
  function snapshot() {
    return { version: STREAMING_INSPECTION_VERSION, deadlineEpochMs, expectedIds: [...ids], sealed,
      registeredImages: entries.length, failed: Boolean(firstFailure),
      ...(firstFailure ? { failure: errorInfo(firstFailure.error) } : {}),
      images: entries.map(({ id, sha256, registeredAfterMs, startedAfterMs, completedAfterMs, status, native, result, error }) => ({
        id, sha256, registeredAfterMs, startedAfterMs, completedAfterMs, status,
        native: structuredClone(native), ...(result ? { local: structuredClone(result.local), person: structuredClone(result.person) } : {}),
        ...(error ? { error } : {}) })),
      independentlyQualityAccepted: false, productionIntegrated: false };
  }
  function finish() {
    if (finishPromise) return finishPromise;
    sealed = true;
    finishPromise = (async () => {
      if (entries.length !== ids.length) throw fail(failure('NATIVE_STREAM_THREE_ORIGINALS_REQUIRED'));
      await drain(); check();
      const whiteSurfaces = await inspectSet(entries.map(entry => Buffer.from(entry.buffer)));
      check();
      if (!Array.isArray(whiteSurfaces?.outliers) || whiteSurfaces.outliers.length) {
        throw fail(failure('NATIVE_STREAM_FINAL_SET_REJECTED_OR_INCOMPLETE'));
      }
      const result = { ...snapshot(), whiteSurfaces, passedNativeChecks: true, completedAfterMs: elapsed() };
      return result;
    })().catch(error => { throw fail(error); });
    return finishPromise;
  }
  return Object.freeze({ register, finish, drain, snapshot });
}
