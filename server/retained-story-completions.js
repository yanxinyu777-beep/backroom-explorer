import crypto from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION,
  SCENE_IMAGE_CONTRACT_VERSION, SCENE_IMAGE_QUALITY_VERSION } from '../src/content-contract.js';
import { currentGenerationBudget, usesWebAdaptiveReview, usesWebBestDraft } from './generation-budget.js';
import { LEVEL_SLUG_PATTERN } from './level-identity.js';
import { readStoryReading } from '../src/story-reading.js';

export const STORY_COMPLETION_VERSION = 1;
export const STORY_COMPLETION_LIMITS = Object.freeze({ entries: 1000, totalBytes: 128 * 1024 * 1024, resultBytes: 4 * 1024 * 1024 });
// Preserve the durable v55 operation binding. A new display-only source
// introduction does not change an already completed text or its authority.
const LEGACY_COMPLETION_INTRO_FIELD = 19;
export const STORY_COMPLETION_CONTRACT = Object.freeze({ version: STORY_COMPLETION_VERSION,
  flow: 'one-scene-explicit-entry-durable-completion-pinned-start-deadline-v2', intro: LEGACY_COMPLETION_INTRO_FIELD,
  text: SCENE_TEXT_CONTRACT_VERSION, textValidator: SCENE_TEXT_VALIDATOR_VERSION,
  image: SCENE_IMAGE_CONTRACT_VERSION, imageQuality: SCENE_IMAGE_QUALITY_VERSION,
  drafting: ['blocks', 'chapters'].includes(process.env.TEXT_DRAFTING_MODE) ? process.env.TEXT_DRAFTING_MODE : 'standard' });

const HASH = /^[a-f0-9]{64}$/u;
const KINDS = new Set(['start', 'continue', 'transition']);
const jsonClone = value => JSON.parse(JSON.stringify(value));
const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const stable = value => JSON.stringify(sorted(jsonClone(value)));
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const failure = (code, reason = '') => Object.assign(new Error(`${code.toLowerCase()}${reason ? `:${reason}` : ''}`), { code, retryable: false });
const unavailable = () => failure('STORY_COMPLETION_STORAGE_UNAVAILABLE');
const capacity = () => failure('STORY_COMPLETION_CAPACITY');
const conflict = () => failure('STORY_COMPLETION_INPUT_CONFLICT');
const stale = () => failure('STORY_COMPLETION_CONTRACT_STALE');

// Only known presentation locations are stripped. Source records, source
// hashes, actions, character state and unknown future fields stay binding.
const INTRO_FIELDS = new Set(['levelIntro', 'levelIntroVersion', 'levelIntroSections', 'levelIntroDocuments',
  'levelIntroContractVersion', 'levelIntroStats', 'levelIntroStatus', 'levelIntroSource']);
const LEVEL_PATHS = new Set(['currentLevel', 'pendingTransition.fromLevel', 'pendingTransition.toLevel']);
const SCENE_PATHS = new Set(['currentScene', 'pendingTransition.nextScene']);
function canonicalState(value, location = '') {
  if (Array.isArray(value)) return value.map((item, index) => canonicalState(item, `${location}.${index}`));
  if (!value || typeof value !== 'object') return value;
  const backedLevel = LEVEL_PATHS.has(location) && Boolean(value.loreSource?.entries?.length
    || value.summary?.some(Boolean) || value.blocks?.some(Boolean)
    || Object.values(value.facts ?? {}).some(field => Array.isArray(field) && field.some(Boolean)));
  return Object.fromEntries(Object.keys(value).filter(key => {
    if (!location && (key === 'lastSavedAt' || key === '__skipImages')) return false;
    return !(INTRO_FIELDS.has(key) && (SCENE_PATHS.has(location) || backedLevel));
  }).map(key => [key, canonicalState(value[key], location ? `${location}.${key}` : key)]));
}

export function storyCompletionInput(kind, { state = {}, levelSlug = '' } = {}) {
  if (!KINDS.has(kind)) throw new TypeError('Unknown story completion kind');
  return kind === 'start' ? { levelSlug: String(levelSlug || '').trim().toLowerCase() }
    : canonicalState(jsonClone(state));
}

function binding(operationId, kind, input, contract) {
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 4096 || !KINDS.has(kind)) throw conflict();
  return { key: sha(operationId), kind, inputSha256: sha(stable(input)), contractSha256: sha(stable(contract)) };
}
function sameBinding(entry, expected) {
  if (entry.kind !== expected.kind || entry.inputSha256 !== expected.inputSha256) throw conflict();
  if (entry.contractSha256 !== expected.contractSha256) throw stale();
}

const startLevelDigest = (entry, levelSlug) => sha(stable({ key: entry.key, kind: entry.kind,
  inputSha256: entry.inputSha256, contractSha256: entry.contractSha256, levelSlug }));
function selectedStartLevelSlug(level) {
  const levelSlug = typeof level?.slug === 'string' ? level.slug.trim().toLowerCase() : '';
  if (!levelSlug || levelSlug.length > 256 || !LEVEL_SLUG_PATTERN.test(levelSlug)) throw failure('STORY_COMPLETION_INCOMPLETE', 'start_level');
  return levelSlug;
}

function resultLevelSlug(result) { return result.reading ? result.reading.level?.slug : result.currentLevel?.slug; }

function validateRecord(record, key, limits) {
  if (!record || record.version !== STORY_COMPLETION_VERSION || record.key !== key || !HASH.test(key)
    || !KINDS.has(record.kind) || !HASH.test(record.inputSha256 || '') || !HASH.test(record.contractSha256 || '')
    || !Number.isSafeInteger(record.createdAt) || record.createdAt < 0 || !['pending', 'complete'].includes(record.status)) throw unavailable();
  if (record.startLevel !== undefined) {
    const pin = record.startLevel;
    if (record.kind !== 'start' || !pin || typeof pin !== 'object' || Array.isArray(pin)
      || typeof pin.levelSlug !== 'string' || pin.levelSlug.length > 256 || !LEVEL_SLUG_PATTERN.test(pin.levelSlug)
      || pin.levelSlug !== pin.levelSlug.trim().toLowerCase() || pin.sha256 !== startLevelDigest(record, pin.levelSlug)) throw unavailable();
  }
  if (record.status === 'complete') {
    if (!record.result || typeof record.result !== 'object' || Array.isArray(record.result)) throw unavailable();
    const body = stable(record.result);
    if (Buffer.byteLength(body) > limits.resultBytes || sha(body) !== record.resultSha256) throw unavailable();
    if (Object.hasOwn(record.result, 'reading')) {
      const reading = readStoryReading(record.result.reading, { kind: record.kind });
      if (Object.keys(record.result).length !== 1 || !reading || sha(reading.operationId) !== key
        || stable(reading) !== stable(record.result.reading)) throw unavailable();
    }
    if (record.startLevel && resultLevelSlug(record.result) !== record.startLevel.levelSlug) throw unavailable();
  } else if (record.result !== undefined || record.resultSha256 !== undefined) throw unavailable();
}

// Single local server, one atomically replaced file per operation. The file
// name is a hash, but the complete result necessarily includes its scene's
// operation id. No credentials or original request/prompt are persisted.
export function createStoryCompletionStore({ directory = null, limits = STORY_COMPLETION_LIMITS,
  now = Date.now, fs = { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync } } = {}) {
  const records = new Map(); const sizes = new Map(); const abandonedSizes = new Map();
  const reservations = new Map();
  let loaded = false, loadFailure = null;
  const total = () => [...sizes.values(), ...abandonedSizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  const committedAndReserved = (changedKey = '', nextSize = 0) => {
    const actual = total() - (sizes.get(changedKey) || 0) - (abandonedSizes.get(changedKey) || 0) + (changedKey ? nextSize : 0);
    return actual + [...reservations].reduce((sum, [key, reserved]) =>
      sum + Math.max(0, reserved - (key === changedKey ? nextSize : (sizes.get(key) || 0) + (abandonedSizes.get(key) || 0))), 0);
  };
  function load() {
    if (loadFailure) throw loadFailure;
    if (loaded) return;
    try {
      if (directory) {
        let files;
        try { files = fs.readdirSync(directory); } catch (error) { if (error.code !== 'ENOENT') throw error; files = []; }
        if (files.length > limits.entries * 2) throw unavailable();
        for (const file of files) {
          if (/^[a-f0-9]{64}\.json\.pending$/u.test(file)) {
            // Never replay uncommitted bytes, but count their actual disk
            // use after a crash. Do not silently delete recoverable files.
            const raw = fs.readFileSync(path.join(directory, file));
            if (raw.length > limits.resultBytes + 8192 || total() + raw.length > limits.totalBytes) throw unavailable();
            abandonedSizes.set(file.slice(0, -13), raw.length);
            continue;
          }
          if (!/^[a-f0-9]{64}\.json$/u.test(file) || records.size >= limits.entries) throw unavailable();
          const key = file.slice(0, -5);
          const raw = fs.readFileSync(path.join(directory, file), 'utf8');
          if (Buffer.byteLength(raw) > limits.resultBytes + 8192 || total() + Buffer.byteLength(raw) > limits.totalBytes) throw unavailable();
          const record = JSON.parse(raw); validateRecord(record, key, limits);
          records.set(key, record); sizes.set(key, Buffer.byteLength(raw));
        }
      }
      loaded = true;
    } catch { loadFailure = unavailable(); throw loadFailure; }
  }
  function write(record) {
    const raw = JSON.stringify(record);
    const bytes = Buffer.byteLength(raw);
    if (committedAndReserved(record.key, bytes) > limits.totalBytes
      || (!records.has(record.key) && records.size >= limits.entries)) throw capacity();
    try {
      if (directory) {
        fs.mkdirSync(directory, { recursive: true });
        const file = path.join(directory, `${record.key}.json`);
        fs.writeFileSync(`${file}.pending`, raw, { mode: 0o600, flush: true });
        fs.renameSync(`${file}.pending`, file);
      }
    } catch {
      if (directory) {
        try { abandonedSizes.set(record.key, fs.readFileSync(path.join(directory, `${record.key}.json.pending`)).length); } catch { /* The next attempt/restart fails closed if unreadable. */ }
      }
      throw unavailable();
    }
    abandonedSizes.delete(record.key);
    records.set(record.key, record); sizes.set(record.key, bytes);
    return jsonClone(record);
  }
  return {
    limits: { ...limits },
    readReading(expected) {
      load();
      const current = records.get(expected.key);
      if (!current) return null;
      sameBinding(current, expected);
      return current.status === 'complete' && current.result.reading ? jsonClone(current.result.reading) : null;
    },
    readPlayableImageStory(key, contractSha256) {
      load();
      const current = records.get(key);
      if (current?.status !== 'complete') return null;
      const scene = current.kind === 'continue' ? current.result.scene : current.result.currentScene;
      if (!scene?.playableText) return null;
      if (current.contractSha256 !== contractSha256) throw stale();
      const state = current.kind === 'continue' ? current.result.imageContext : current.result;
      // Server-only authority. Do not expose a read-by-operation story or any
      // character state to the browser; the image route uses only these fields.
      return jsonClone({ kind: current.kind, scene, level: state?.currentLevel,
        runId: state?.runId, turnCount: state?.turnCount, levelTurn: state?.levelTurn });
    },
    prepare(expected, { interruptedText = false } = {}) {
      load();
      const current = records.get(expected.key);
      if (current) {
        sameBinding(current, expected);
        if (current.status === 'complete') return jsonClone(current);
        // No checkpoint or completed text exists for a charged, interrupted
        // attempt. Never turn the remaining edit allowance into another first
        // draft. Read the old pin and ledger without rewriting either.
        if (interruptedText) throw failure('STORY_DRAFT_INTERRUPTED');
        // A retry of incomplete work probes durable writing before any more
        // provider work. It neither reopens nor modifies its budget ledger.
        return write(current);
      }
      if (interruptedText) throw failure('STORY_DRAFT_INTERRUPTED');
      return write({ version: STORY_COMPLETION_VERSION, ...expected, status: 'pending', createdAt: now() });
    },
    reserve(expected) {
      load();
      const current = records.get(expected.key);
      if (!current) throw unavailable();
      sameBinding(current, expected);
      if (current.status === 'complete' || reservations.has(expected.key)) return;
      // An active writer reserves its largest legal result plus the file
      // envelope BEFORE provider work. Failed work without a complete result
      // releases this reservation, retaining only its small identity record.
      const bytes = limits.resultBytes + 8192;
      if (committedAndReserved() + Math.max(0, bytes - (sizes.get(expected.key) || 0) - (abandonedSizes.get(expected.key) || 0)) > limits.totalBytes) throw capacity();
      reservations.set(expected.key, bytes);
    },
    release(expected) { reservations.delete(expected.key); },
    pinStartLevel(expected, levelSlug) {
      load();
      const current = records.get(expected.key);
      if (!current || expected.kind !== 'start') throw unavailable();
      sameBinding(current, expected);
      if (selectedStartLevelSlug({ slug: levelSlug }) !== levelSlug) throw conflict();
      if (current.startLevel) {
        if (current.startLevel.levelSlug !== levelSlug) throw conflict();
        return jsonClone(current);
      }
      if (current.status === 'complete') throw unavailable();
      return write({ ...current, startLevel: { levelSlug, sha256: startLevelDigest(current, levelSlug) } });
    },
    complete(expected, value) {
      load();
      const current = records.get(expected.key);
      if (!current) throw unavailable();
      sameBinding(current, expected);
      if (current.status === 'complete') return jsonClone(current.result);
      const result = jsonClone(value); const body = stable(result);
      if (Buffer.byteLength(body) > limits.resultBytes) throw capacity();
      if (current.startLevel && resultLevelSlug(result) !== current.startLevel.levelSlug) throw conflict();
      write({ ...current, status: 'complete', result, resultSha256: sha(body) });
      reservations.delete(expected.key);
      return jsonClone(result);
    },
  };
}

function bindResultOperation(kind, value, operationId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('STORY_COMPLETION_INCOMPLETE');
  if (Object.hasOwn(value, 'reading')) {
    const reading = Object.keys(value).length === 1 && readStoryReading(value.reading, { operationId, kind });
    if (!reading) throw conflict();
    return { reading };
  }
  const result = jsonClone(value);
  const field = kind === 'continue' ? 'scene' : 'currentScene';
  if (!result[field] || typeof result[field] !== 'object' || Array.isArray(result[field])) throw failure('STORY_COMPLETION_INCOMPLETE');
  result[field].generationOperationId = operationId;
  result[field].imageGenerationOperationId = operationId;
  return result;
}

function publicProgressValue(event, value) {
  const data = jsonClone(value);
  if (event !== 'meta' || !data || typeof data !== 'object') return data;
  // Metadata must not become a side door around the buffered-story rule.
  for (const target of [data, data.currentScene, data.scene].filter(item => item && typeof item === 'object')) {
    if (Object.hasOwn(target, 'narrative')) target.narrative = '';
    if (Object.hasOwn(target, 'situation')) target.situation = '';
    if (Object.hasOwn(target, 'sceneImages')) target.sceneImages = [];
  }
  return data;
}

export function createStoryCompletionCoordinator({ store = createStoryCompletionStore(), contract = STORY_COMPLETION_CONTRACT } = {}) {
  const inFlight = new Map();
  // If the disk fails after the writer finished, retain the full result in
  // this process so a retry attempts persistence, never another generation.
  const awaitingPersistence = new Map();
  function subscribe(task, signal, emit) {
    signal?.throwIfAborted?.();
    const id = Symbol('story-subscriber');
    const listener = { emit, signal };
    task.listeners.set(id, listener);
    if (task.meta && emit) emit('meta', jsonClone(task.meta));
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => {
        task.listeners.delete(id);
        if (!task.listeners.size && !task.completed) task.controller.abort(signal.reason || new Error('client_disconnected'));
        reject(signal.reason || new Error('client_disconnected'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([task.promise, aborted]).then(jsonClone).finally(() => {
      signal?.removeEventListener('abort', onAbort);
      task.listeners.delete(id);
    });
  }
  return {
    readReading({ operationId, kind, input }) {
      return store.readReading(binding(operationId, kind, input, contract));
    },
    readPlayableImageStory(operationId) {
      if (typeof operationId !== 'string' || !operationId || operationId.length > 128) return null;
      return store.readPlayableImageStory?.(sha(operationId), sha(stable(contract))) ?? null;
    },
    async run({ operationId, kind, input, signal, emit }, work) {
      signal?.throwIfAborted?.();
      const expected = binding(operationId, kind, input, contract);
      const ready = awaitingPersistence.get(expected.key);
      if (ready) {
        sameBinding(ready.binding, expected);
        const result = store.complete(expected, ready.result);
        awaitingPersistence.delete(expected.key);
        return result;
      }
      let task = inFlight.get(expected.key);
      const budget = currentGenerationBudget();
      const interruptedText = !task && (usesWebAdaptiveReview(budget) || usesWebBestDraft(budget)) && budget.used.textCalls > 0;
      const record = store.prepare(expected, { interruptedText });
      if (record.status === 'complete') return jsonClone(record.result);
      if (!task) {
        const limits = store.limits ?? STORY_COMPLETION_LIMITS;
        const occupied = new Set([...inFlight.keys(), ...awaitingPersistence.keys()]);
        // Reserve bounded memory for a complete result before provider work,
        // including the exceptional case where its final disk commit fails.
        if (occupied.size >= Math.max(1, Math.floor(limits.totalBytes / limits.resultBytes))) throw capacity();
        store.reserve?.(expected);
        // The original ALS budget, not the time of a reconnect, owns this
        // whole shared work item. Local work must obey the same total limit
        // even when it makes no further provider request.
        const checkDeadline = () => {
          if (budget && !budget.remainingMs('total')) throw budget.fail('total_deadline');
        };
        task = { controller: new AbortController(), listeners: new Map(), meta: null, completed: false, promise: null };
        const active = task;
        active.promise = Promise.resolve().then(async () => {
          active.controller.signal.throwIfAborted();
          checkDeadline();
          let deadlineTimer, abortListener;
          const interrupted = new Promise((_, reject) => {
            abortListener = () => reject(active.controller.signal.reason || new Error('story_work_aborted'));
            active.controller.signal.addEventListener('abort', abortListener, { once: true });
          });
          if (budget) {
            deadlineTimer = setTimeout(() => active.controller.abort(budget.fail('total_deadline')), budget.remainingMs('total'));
            deadlineTimer.unref?.();
          }
          let pinnedLevelSlug = record.startLevel?.levelSlug || '';
          const onLevelSelected = kind === 'start' ? level => {
            active.controller.signal.throwIfAborted(); checkDeadline();
            const selected = selectedStartLevelSlug(level);
            if ((input.levelSlug && input.levelSlug !== selected) || (pinnedLevelSlug && pinnedLevelSlug !== selected)) throw conflict();
            const pinned = store.pinStartLevel(expected, selected);
            pinnedLevelSlug = pinned.startLevel.levelSlug;
            active.controller.signal.throwIfAborted(); checkDeadline();
          } : undefined;
          const progress = (event, value) => {
            // These are the only events allowed before a durable complete.
            if (!['meta', 'progress'].includes(event)) return;
            active.controller.signal.throwIfAborted(); checkDeadline();
            // Injected test services may only expose a selected level in
            // meta. Real start services call the synchronous hook before
            // any generator, so a failed pin cannot spend model allowance.
            if (event === 'meta' && kind === 'start' && value?.currentLevel) onLevelSelected(value.currentLevel);
            const publicValue = publicProgressValue(event, value);
            if (event === 'meta') active.meta = publicValue;
            for (const listener of active.listeners.values()) {
              if (!listener.signal?.aborted) listener.emit?.(event, jsonClone(publicValue));
            }
          };
          try {
            const value = await Promise.race([Promise.resolve().then(() => {
              active.controller.signal.throwIfAborted(); checkDeadline();
              return work({ signal: active.controller.signal, emit: progress, levelSlug: pinnedLevelSlug, onLevelSelected });
            }), interrupted]);
            active.controller.signal.throwIfAborted(); checkDeadline();
            // Result fallback keeps isolated ordinary-service fixtures
            // usable; the production functions already pinned at selection.
            const result = bindResultOperation(kind, value, operationId);
            if (kind === 'start') {
              if (result.reading) {
                if (pinnedLevelSlug || result.reading.level) onLevelSelected(result.reading.level);
              } else onLevelSelected(result.currentLevel);
            }
            if (Buffer.byteLength(stable(result)) > limits.resultBytes) throw capacity();
            // A result that arrived after the original deadline is never a
            // ready result. A ready result formed in time can subsequently
            // be re-persisted with zero provider work after a disk failure.
            checkDeadline();
            awaitingPersistence.set(expected.key, { binding: expected, result });
            const persisted = store.complete(expected, result);
            awaitingPersistence.delete(expected.key);
            active.completed = true;
            return persisted;
          } finally {
            clearTimeout(deadlineTimer);
            active.controller.signal.removeEventListener('abort', abortListener);
          }
        }).catch(error => {
          if (!awaitingPersistence.has(expected.key)) store.release?.(expected);
          throw error;
        }).finally(() => { if (inFlight.get(expected.key) === active) inFlight.delete(expected.key); });
        active.promise.catch(() => {}); // Every subscriber can cancel independently.
        inFlight.set(expected.key, active);
      }
      return subscribe(task, signal, emit);
    },
  };
}

export function replayStoryCompletion(kind, result, emit, { includeMeta = true } = {}) {
  if (result.reading) { emit('complete', result); return; }
  const scene = kind === 'continue' ? result.scene : result.currentScene;
  const turnId = result.turnId || `retained-${sha(stable(result)).slice(0, 24)}`;
  if (includeMeta) {
    if (kind === 'continue') emit('meta', { turnId, sceneTitle: scene.sceneTitle, actionFeedback: scene.actionFeedback,
      narrativeState: scene.narrativeState, visualContinuity: scene.visualContinuity, entityStatus: scene.entityStatus,
      difficultyCurve: scene.difficultyCurve, danger: scene.danger });
    else emit('meta', { ...result, turnId, currentScene: { ...scene, narrative: '', situation: '',
      suggestedActions: [], sceneImages: [], effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } } });
  }
  emit('narrative', { turnId, scene, ...scene });
  emit('images', { turnId, sceneImages: scene.sceneImages ?? [] });
  emit('complete', { ...result, turnId });
}
