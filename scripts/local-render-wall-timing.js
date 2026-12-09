// Host-side wall-clock observations only. These spans include IPC and any
// awaited GPU work; they are not GPU timestamps or a performance acceptance.
export const LOCAL_RENDER_TIMING_VERSION = 'local-render-wall-phases-v1';

export function createRenderPhaseTimer({ now = () => performance.now(), startedAtMs, scope = 'camera' } = {}) {
  const phases = new Map();
  let lastAtMs = startedAtMs ?? now();
  const originMs = lastAtMs;
  let active = false;
  if (!Number.isFinite(originMs)) throw new TypeError('timing origin must be finite');

  function readClock() {
    const value = now();
    if (!Number.isFinite(value) || value < lastAtMs) throw new RangeError('timing clock must be finite and monotonic');
    lastAtMs = value;
    return value;
  }

  function begin(name) {
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('phase name is required');
    if (active || phases.has(name)) throw new Error('timing phases must be sequential and uniquely named');
    const start = readClock();
    const phase = { startedAfterMs: start - originMs, elapsedMs: 0, status: 'running' };
    phases.set(name, phase);
    active = true;
    return { phase, start };
  }

  function finish(measurement, status) {
    const end = readClock();
    measurement.phase.elapsedMs = end - measurement.start;
    measurement.phase.status = status;
    active = false;
  }

  return Object.freeze({
    async measure(name, operation) {
      const measurement = begin(name);
      try {
        const result = await operation();
        finish(measurement, 'complete');
        return result;
      } catch (error) {
        if (measurement.phase.status === 'running') finish(measurement, 'failed');
        throw error;
      }
    },
    measureSync(name, operation) {
      const measurement = begin(name);
      try {
        const result = operation();
        finish(measurement, 'complete');
        return result;
      } catch (error) {
        if (measurement.phase.status === 'running') finish(measurement, 'failed');
        throw error;
      }
    },
    snapshot() {
      if (active) throw new Error('cannot snapshot an unfinished timing phase');
      const elapsedMs = readClock() - originMs;
      const measuredPhaseMs = [...phases.values()].reduce((sum, phase) => sum + phase.elapsedMs, 0);
      return Object.freeze({
        version: LOCAL_RENDER_TIMING_VERSION, scope, elapsedMs, measuredPhaseMs,
        // Deliberately report gaps instead of attributing them to GPU sampling,
        // PNG encoding, or another unmeasured step.
        unattributedMs: Math.max(0, elapsedMs - measuredPhaseMs),
        phases: Object.freeze(Object.fromEntries([...phases].map(([name, phase]) => [name, Object.freeze({ ...phase })])))
      });
    }
  });
}
