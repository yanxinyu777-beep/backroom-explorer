// Optional diagnostic only. No shader, sampling, draw, readback or encoding
// path lives here. Wall waiting is NOT a GPU timestamp or a quality verdict.
export const COMPLETION_OBSERVER_VERSION = 'webgl-completion-wall-v1';
export const MAX_DIAGNOSTIC_WALL_MS = 420000;

export function validateDiagnosticDeadline(deadlineEpochMs, { startedAtEpochMs, nowEpochMs } = {}) {
  if (!Number.isSafeInteger(deadlineEpochMs) || !Number.isFinite(startedAtEpochMs)
    || !Number.isFinite(nowEpochMs) || nowEpochMs < startedAtEpochMs
    || deadlineEpochMs <= nowEpochMs || deadlineEpochMs > startedAtEpochMs + MAX_DIAGNOSTIC_WALL_MS) {
    throw new RangeError('DIAGNOSTIC_REQUIRES_ORIGINAL_ABSOLUTE_DEADLINE_WITHIN_420_SECONDS');
  }
  return deadlineEpochMs;
}

/** A zero-timeout fence observation after the SAME final present. WebGL2
 * requires returning to the browser event loop before a new fence can be
 * reported signaled. Even the FIRST poll therefore follows a real task.
 * See https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.14
 * now/yieldTask are fake-clock seams for pure tests, not production options. */
export async function observeRenderCompletion(canvas, { deadlineEpochMs,
  now = () => Date.now(), yieldTask = delay => new Promise(resolve => setTimeout(resolve, delay)) } = {}) {
  if (!Number.isSafeInteger(deadlineEpochMs)) throw new TypeError('DIAGNOSTIC_ABSOLUTE_DEADLINE_REQUIRED');
  const remaining = () => {
    const value = deadlineEpochMs - now();
    if (!Number.isFinite(value) || value <= 0) throw new Error('DIAGNOSTIC_ORIGINAL_DEADLINE_EXPIRED');
    return value;
  };
  remaining();
  const gl = canvas?.getContext('webgl2');
  if (!gl) throw new Error('DIAGNOSTIC_WEBGL2_REQUIRED');
  if (gl.getContextAttributes()?.preserveDrawingBuffer !== true) {
    throw new Error('DIAGNOSTIC_REQUIRES_PRESERVED_DRAWING_BUFFER');
  }
  const check = () => {
    remaining();
    if (gl.isContextLost()) throw new Error('DIAGNOSTIC_CONTEXT_LOST');
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`DIAGNOSTIC_WEBGL_ERROR_${error}`);
  };
  check();
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) throw new Error('DIAGNOSTIC_FENCE_UNAVAILABLE');
  let polls = 0;
  try {
    gl.flush(); check();
    await yieldTask(0);
    for (;;) {
      check();
      const status = gl.clientWaitSync(sync, 0, 0); polls++;
      check();
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
        return { version: COMPLETION_OBSERVER_VERSION, status: 'complete', polls,
          deadlineEpochMs, preserveDrawingBuffer: true, pollIntervalMs: 16,
          scope: 'Wall completion observation; not GPU time, a speedup, or image acceptance.' };
      }
      if (status === gl.WAIT_FAILED) throw new Error('DIAGNOSTIC_FENCE_WAIT_FAILED');
      if (status !== gl.TIMEOUT_EXPIRED) throw new Error(`DIAGNOSTIC_UNKNOWN_FENCE_STATUS_${status}`);
      await yieldTask(Math.min(16, remaining()));
    }
  } finally {
    gl.deleteSync(sync);
  }
}
