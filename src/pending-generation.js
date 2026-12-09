import { pendingActionIdentityKey } from './pending-action.js';

const KEY = 'backrooms-pending-generations-v1';
const VERSION = 1;
const KINDS = new Set(['start', 'action']);
const failure = (message = '浏览器未能读取本次请求身份，已停止新请求；原存档和暂存记录均保留。') =>
  Object.assign(new Error(message), { code: 'PENDING_GENERATION_STORAGE_UNAVAILABLE' });
const slot = record => record.kind === 'start' ? 'start' : `action:${record.runId}:${record.turnCount}:${record.levelSlug}`;
const sameOperation = (a, b) => a?.operationId === b?.operationId && a?.kind === b?.kind && a?.baseKey === b?.baseKey;
const validOpeningLevel = level => level && typeof level.slug === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(level.slug)
  && typeof level.title === 'string' && level.title.trim() && level.title.length <= 180;
function validate(record) {
  if (!record || record.version !== VERSION || !KINDS.has(record.kind)
    || typeof record.operationId !== 'string' || !record.operationId.trim() || record.operationId.length > 128
    || typeof record.baseKey !== 'string' || !record.baseKey || typeof record.createdAt !== 'string') return false;
  if (record.kind === 'action' && (!record.runId || !record.levelSlug || !Number.isInteger(record.turnCount)
    || record.turnCount < 0 || typeof record.action !== 'string' || !record.action.trim())) return false;
  if (record.candidate !== undefined && (record.kind !== 'start' || !record.candidate?.runId
    || !record.candidate?.currentLevel?.slug || !record.candidate?.currentScene)) return false;
  if (record.openingLevel !== undefined && (record.kind !== 'start' || !validOpeningLevel(record.openingLevel)
    || record.candidate && record.candidate.currentLevel.slug !== record.openingLevel.slug)) return false;
  return true;
}

// The server owns the random selection. The browser records it separately
// from the formal save and rejects a response that tries to change it.
export function pinPendingOpeningLevel(record, currentLevel) {
  const slug = String(currentLevel?.slug ?? '').trim();
  const title = String(currentLevel?.title || currentLevel?.label || slug).trim().slice(0, 180);
  const level = { slug, title };
  if (!validate(record) || record.kind !== 'start' || !validOpeningLevel(level)
    || record.openingLevel && record.openingLevel.slug !== slug
    || record.candidate && record.candidate.currentLevel.slug !== slug) {
    throw Object.assign(new Error('开局返回的层级与本次暂存不一致；原存档和候选均保留。'),
      { code: 'OPENING_LEVEL_MISMATCH', retryable: false });
  }
  return record.openingLevel ? record : { ...record, openingLevel: level };
}
function readEntries(storage) {
  if (!storage) throw failure();
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed?.version !== VERSION || !parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) throw failure();
    // Future or unknown records are preserved, not silently repaired/deleted.
    return parsed.entries;
  } catch { throw failure(); }
}

export function createPendingGeneration(kind, baseSave, operationId, { action = '', candidate } = {}) {
  const record = { version: VERSION, kind, operationId: String(operationId || '').trim(),
    baseKey: pendingActionIdentityKey(baseSave || {}), createdAt: new Date().toISOString(),
    ...(kind === 'action' ? { runId: baseSave?.runId, turnCount: Number(baseSave?.turnCount ?? 0),
      levelSlug: baseSave?.currentLevel?.slug, action: String(action).trim() } : {}),
    ...(candidate ? { candidate: structuredClone(candidate) } : {}) };
  if (!validate(record)) throw new Error('invalid_pending_generation');
  return record;
}

export function pendingGenerationMatches(record, kind, baseSave, action) {
  return validate(record) && record.kind === kind && (kind === 'start'
    || (record.baseKey === pendingActionIdentityKey(baseSave || {}) && (action === undefined || record.action === String(action).trim())));
}

// A changed baseline for the same run/turn is not permission to mint another
// operation. The caller must explicitly abandon that pending action first.
export function loadPendingGeneration(kind, baseSave = null, storage = globalThis.localStorage, { allowChangedBase = false } = {}) {
  const probe = { kind, runId: baseSave?.runId, turnCount: Number(baseSave?.turnCount ?? 0), levelSlug: baseSave?.currentLevel?.slug };
  const record = readEntries(storage)[slot(probe)];
  if (record === undefined) return null;
  if (!validate(record) || record.kind !== kind) throw failure();
  if (!allowChangedBase && kind !== 'start' && !pendingGenerationMatches(record, kind, baseSave)) {
    throw failure('本次未完成行动的原始进度已发生变化，已停止请求；请先明确放弃该行动，不会自动重开预算。');
  }
  return structuredClone(record);
}

export function storePendingGeneration(record, storage = globalThis.localStorage) {
  if (!validate(record)) return false;
  try {
    const entries = readEntries(storage); const key = slot(record); const prior = entries[key];
    // Replacement of an unfinished operation requires explicit removal. A
    // quota failure, refresh or retry may only update the same operation.
    if (prior !== undefined && (!validate(prior) || !sameOperation(prior, record)
      || prior.openingLevel && prior.openingLevel.slug !== record.openingLevel?.slug
      || prior.candidate && (prior.candidate.runId !== record.candidate?.runId
        || prior.candidate.currentLevel.slug !== record.candidate?.currentLevel?.slug
        || prior.candidate.currentScene.narrative !== record.candidate?.currentScene?.narrative))) return false;
    entries[key] = structuredClone(record);
    storage.setItem(KEY, JSON.stringify({ version: VERSION, entries }));
    return true;
  } catch { return false; }
}

// An explicit fresh start may replace only the opening the player saw. Write
// in one step so a quota or storage failure cannot leave the old slot empty.
export function replacePendingOpening(previous, next, storage = globalThis.localStorage) {
  if (!validate(previous) || previous.kind !== 'start' || !validate(next) || next.kind !== 'start'
    || previous.operationId === next.operationId || next.openingLevel || next.candidate) return false;
  try {
    const entries = readEntries(storage);
    if (!validate(entries.start) || !sameOperation(entries.start, previous)) return false;
    entries.start = structuredClone(next);
    storage.setItem(KEY, JSON.stringify({ version: VERSION, entries }));
    return true;
  } catch { return false; }
}

export function removePendingGeneration(record, storage = globalThis.localStorage) {
  if (!validate(record)) return false;
  try {
    const entries = readEntries(storage); const key = slot(record);
    if (entries[key] === undefined) return true;
    if (!sameOperation(entries[key], record)) return false;
    delete entries[key]; storage.setItem(KEY, JSON.stringify({ version: VERSION, entries })); return true;
  } catch { return false; }
}
