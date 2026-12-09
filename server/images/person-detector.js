import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { createSharedNativeDetectionQueue } from './native-detection-queue.js';

export const PERSON_DETECTOR_VERSION = 'yolos-tiny-e2f9c767-fp32-person055-v1';
const modelPath = fileURLToPath(new URL('../../.cache/models/yolos-tiny/', import.meta.url));
const MODEL_HASH = '0dbdd37573fb6b6ed836aa980ab729c81b659deec900799f37b6a09a57762e88';
let readiness;

function unavailable() {
  return Object.assign(new Error('图片人物检测器不可用，请先运行 scripts/setup-image-detector.ps1；不会把未检测图片当作合格结果。'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
}

function detectorFailure(phase, reason = 'worker_failed') {
  const message = phase === 'closed' ? '本次人物检测已取消，原图保留。'
    : `本地人物检测${phase === 'initialization' ? '初始化' : '推理'}${reason === 'timeout' ? '超时' : '未完成'}，原图保留；不会把未检测图片当作合格结果。`;
  return Object.assign(new Error(message), { code: 'IMAGE_DETECTOR_UNAVAILABLE',
    detectorPhase: phase, detectorReason: phase === 'closed' ? 'cancelled' : reason });
}

function validatePersonDetectorAssets() {
  if (!readiness) {
    readiness = (async () => {
      const [weights, config, processor] = await Promise.all([
        readFile(new URL('../../.cache/models/yolos-tiny/onnx/model.onnx', import.meta.url)),
        readFile(new URL('../../.cache/models/yolos-tiny/config.json', import.meta.url), 'utf8'),
        readFile(new URL('../../.cache/models/yolos-tiny/preprocessor_config.json', import.meta.url), 'utf8'),
      ]);
      if (crypto.createHash('sha256').update(weights).digest('hex') !== MODEL_HASH) throw unavailable();
      if (crypto.createHash('sha256').update(config).digest('hex') !== 'ce8640ba6bd97a7b36ccf2d0dba9a6ac233211e2dc0c5dc4c63d922e80338c08'
        || crypto.createHash('sha256').update(processor).digest('hex') !== 'b010730968cdbccf8767b61b0a8e903396d831fd97f3c44cc9f0c0437deb7b7f') throw unavailable();
      if (JSON.parse(config).id2label?.['1'] !== 'person' || !JSON.parse(processor).do_normalize) throw unavailable();
      return true;
    })().catch(() => { readiness = null; throw unavailable(); });
  }
  return readiness;
}

/** Asset validity, model initialization and inference are separate stages.
 * A valid 26 MB model may take >30 seconds to cold-load on this machine;
 * the inference deadline must start AFTER the ready signal, not at spawn. */
export function createWorkerDetectorRunner({ validateAssets, createWorker,
  initializationTimeoutMs = 60000, inferenceTimeoutMs = 45000 } = {}) {
  let worker;
  let boot;
  let nextId = 0;
  let closed = false;
  let closing;
  let stopping = Promise.resolve();
  const failed = detectorFailure;
  async function ready() {
    if (closed) throw failed('closed');
    await validateAssets();
    if (closed) throw failed('closed');
    let observedStop;
    do { observedStop = stopping; await observedStop; } while (observedStop !== stopping);
    if (closed) throw failed('closed');
    if (!worker) {
      const created = createWorker();
      worker = created;
      const forget = () => { if (worker === created) { worker = null; boot = null; } };
      created.once('error', forget);
      created.once('exit', forget);
      boot = new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          created.off('message', onMessage);
          created.off('error', onFailure);
          created.off('exit', onFailure);
          created.unref();
        };
        const onFailure = trigger => {
          if (settled) return;
          settled = true;
          cleanup(); forget();
          const error = failed(closed ? 'closed' : 'initialization', typeof trigger === 'string' ? trigger : 'worker_failed');
          // A failed termination is not proof that the old child exited.
          // Keep that rejected barrier for later callers, but settle this
          // call with its original initialization failure in either case.
          stopping = closed ? Promise.resolve() : Promise.resolve().then(() => created.terminate());
          void stopping.then(() => reject(error), () => reject(error));
        };
        const onMessage = (message) => {
          if (message.startupError) return onFailure('startup_error');
          if (!message.ready) return;
          if (settled) return;
          settled = true;
          cleanup(); resolve(created);
        };
        const timer = setTimeout(() => onFailure('timeout'), initializationTimeoutMs);
        created.on('message', onMessage);
        created.once('error', onFailure);
        created.once('exit', onFailure);
      });
    }
    return boot;
  }
  async function run(bytes, { signal } = {}) {
    signal?.throwIfAborted?.();
    const current = await ready();
    if (closed) throw failed('closed');
    signal?.throwIfAborted?.();
    current.ref();
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        current.off('message', onMessage);
        current.off('error', onFailure);
        current.off('exit', onFailure);
        signal?.removeEventListener('abort', onAbort);
        current.unref();
      };
      const onFailure = trigger => {
        if (settled) return;
        settled = true;
        cleanup();
        if (worker === current) { worker = null; boot = null; }
        const error = trigger === 'cancelled' ? signal.reason
          : failed(closed ? 'closed' : 'inference', typeof trigger === 'string' ? trigger : 'worker_failed');
        // Do not admit the next queued image while the old native process is
        // still terminating. Other coalesced live owners keep signal alive.
        stopping = closed ? Promise.resolve() : Promise.resolve().then(() => current.terminate());
        // Observe a failed stop without turning it into a successful barrier
        // or losing the original timeout/cancellation reason for this call.
        void stopping.then(() => reject(error), () => reject(error));
      };
      const onAbort = () => onFailure('cancelled');
      const onMessage = (result) => {
        if (result.id !== id) return;
        if (settled) return;
        if (result.error) return onFailure('inference_error');
        settled = true;
        cleanup();
        resolve({ version: PERSON_DETECTOR_VERSION, people: result.people, inferenceMs: result.inferenceMs });
      };
      const timer = setTimeout(() => onFailure('timeout'), inferenceTimeoutMs);
      current.on('message', onMessage);
      current.once('error', onFailure);
      current.once('exit', onFailure);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) return onAbort();
      current.postMessage({ id, bytes });
    });
  }
  function close() {
    if (closing) return closing;
    closed = true;
    const owned = worker; worker = null; boot = null;
    closing = Promise.resolve().then(async () => { await stopping; await owned?.terminate(); }).then(() => undefined);
    return closing;
  }
  return { ready, run, close };
}

/** Native ONNX inference must be process-isolated. On Windows, terminating a
 * Worker during native inference reproduced parent exit code 1 AFTER the
 * timeout was already handled. A child can be killed without losing the web
 * service, pending text, or its retry budget. Never forward API credentials. */
export function createDetectorProcess() {
  const childEnv = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(?:PATH|SystemRoot|WINDIR|TEMP|TMP)$/iu.test(name)));
  const child = fork(fileURLToPath(new URL('./person-detector-process.js', import.meta.url)), [modelPath], {
    execArgv: [], env: childEnv, windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
  });
  let termination;
  const terminate = () => {
    if (termination) return termination;
    termination = new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      // Inference/boot cleanup unrefs the idle adapter BEFORE awaiting this
      // barrier. A Promise alone cannot keep a standalone CLI alive to see
      // its child's exit. Own that lifetime only until actual exit/close;
      // the detector remains unref'ed while idle, without a keepalive timer.
      child.ref(); child.channel?.ref();
      let finished = false;
      const cleanup = () => {
        child.off('exit', complete); child.off('close', complete); child.off('error', observeError);
        child.unref(); child.channel?.unref();
      };
      const complete = () => {
        if (finished) return;
        finished = true; cleanup(); resolve();
      };
      // Error alone is not evidence that a running native process stopped.
      // Failed spawn has no exit, but does emit close after its error.
      const observeError = () => {};
      child.once('exit', complete); child.once('close', complete); child.on('error', observeError);
      // A failed spawn may still be awaiting its error/close notification.
      // kill() before a PID exists throws EINVAL on Windows.
      if (child.pid !== undefined) child.kill();
    });
    return termination;
  };
  return {
    on: (...args) => child.on(...args), once: (...args) => child.once(...args), off: (...args) => child.off(...args),
    ref: () => { child.ref(); child.channel?.ref(); },
    unref: () => { child.unref(); child.channel?.unref(); },
    postMessage: (value) => child.send(value),
    terminate,
  };
}

const workerRunner = createWorkerDetectorRunner({ validateAssets: validatePersonDetectorAssets,
  createWorker: createDetectorProcess });
export async function ensurePersonDetectorReady() { await workerRunner.ready(); return true; }
const runWorker = workerRunner.run;

/** Serialize CPU inference, coalesce identical pixels, bound queued work and
 * cache only detector results (not scene authorization). No paid API calls. */
export function createPersonDetector({ run = runWorker, capacity = 64, maxPending = 12 } = {}) {
  return createSharedNativeDetectionQueue({ run, capacity, maxPending,
    keyOf: bytes => crypto.createHash('sha256').update(bytes).digest('hex'),
    busyError: () => Object.assign(new Error('图片检测队列已满'), { code: 'IMAGE_DETECTOR_BUSY' }),
    validate: value => { if (!Array.isArray(value?.people)) throw unavailable(); } });
}

export const detectPeople = createPersonDetector();

/** An explicitly owned lifetime for a bounded offline pipeline. Closing it
 * cannot terminate the default game service detector or start a replacement.
 * Computation, pinned assets, dtype, threshold and serialized queue are the
 * SAME as the default detector; this changes ownership, not inference. */
export function createPersonDetectorSession() {
  const runner = createWorkerDetectorRunner({ validateAssets: validatePersonDetectorAssets,
    createWorker: createDetectorProcess });
  const cached = createPersonDetector({ run: runner.run });
  let sessionClosed = false;
  return { detect(bytes, options) {
    if (sessionClosed) return Promise.reject(detectorFailure('closed'));
    return cached(bytes, options);
  }, ready: runner.ready, close() { sessionClosed = true; return runner.close(); } };
}
