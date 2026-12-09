import { sceneTextFingerprint } from './content-contract.js';

const KEY = 'backrooms-pending-actions-v1';
const VERSION = 1;
const RECORD_VERSION = 2;
const digest = (text) => {
  let first = 2166136261; let second = 5381;
  for (const char of text) { first = Math.imul(first ^ char.codePointAt(0), 16777619) >>> 0;
    second = (Math.imul(second, 33) ^ char.codePointAt(0)) >>> 0; }
  return `${text.length}:${first.toString(16)}:${second.toString(16)}`;
};

const INTRO_FIELDS = new Set(['levelIntro', 'levelIntroVersion', 'levelIntroSections', 'levelIntroDocuments',
  'levelIntroContractVersion', 'levelIntroStats', 'levelIntroStatus', 'levelIntroSource']);
const PRESENTATION_PATHS = new Set(['currentLevel', 'currentScene', 'pendingTransition.fromLevel',
  'pendingTransition.toLevel', 'pendingTransition.nextScene']);
function stableState(value, location = '') {
  if (Array.isArray(value)) return value.map((item, index) => stableState(item, `${location}.${index}`));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => {
    if (!location && ['lastSavedAt', '__skipImages'].includes(key)) return false;
    return !(PRESENTATION_PATHS.has(location) && INTRO_FIELDS.has(key));
  }).map(key => [key, stableState(value[key], location ? `${location}.${key}` : key)]));
}

// Only known presentation refreshes are ignored. A retained operation must
// remain bound to its complete baseline, including memories, source records,
// historical actions, meters and unknown future state fields. This is a local
// stale-state fingerprint, not a security signature or review certificate.
export function pendingActionIdentityKey(save = {}) {
  return `base-v2:${digest(JSON.stringify(stableState(save)))}`;
}

// Deployed v1 candidate/entry records already depend on this exact identity.
// Keep it readable; stronger new records use the separate v2 identity above.
export function pendingActionBaseKey(save = {}) {
  return digest(JSON.stringify([save.runId, save.currentLevel?.slug, save.turnCount ?? 0, save.levelTurn ?? 0,
    sceneTextFingerprint(save.currentScene), save.player ?? {}, save.inventory ?? [],
    save.narrativeState ?? null, save.pendingTransition ?? null]));
}

export function createPendingAction(baseSave, action, candidate, operationId) {
  if (!baseSave?.runId || !candidate?.currentScene || !String(action).trim() || !String(operationId).trim()
    || candidate.runId !== baseSave.runId || candidate.turnCount !== (baseSave.turnCount ?? 0) + 1) {
    throw new Error('invalid_pending_action');
  }
  return { version: RECORD_VERSION, baseKey: pendingActionIdentityKey(baseSave), action: String(action).trim(),
    operationId: String(operationId).trim(), createdAt: new Date().toISOString(), candidate: structuredClone(candidate) };
}

export function pendingActionMatches(record, baseSave, action) {
  const knownVersion = record?.version === VERSION || record?.version === RECORD_VERSION;
  const identity = record?.version === VERSION ? pendingActionBaseKey(baseSave) : pendingActionIdentityKey(baseSave);
  const legacyFactsMatch = record?.version !== VERSION || (JSON.stringify(stableState(record.candidate?.currentLevel ?? {}, 'currentLevel'))
    === JSON.stringify(stableState(baseSave?.currentLevel ?? {}, 'currentLevel'))
    && JSON.stringify(record.candidate?.characterMemories ?? []) === JSON.stringify(baseSave?.characterMemories ?? []));
  return Boolean(knownVersion && record.baseKey === identity && legacyFactsMatch
    && record.operationId && record.candidate?.runId === baseSave?.runId
    && record.candidate?.turnCount === (baseSave?.turnCount ?? 0) + 1
    && record.candidate?.currentScene && (action === undefined || record.action === String(action).trim()));
}

function readEntries(storage) {
  const raw = storage.getItem(KEY);
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || parsed.version !== VERSION || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
    throw new Error('pending_action_storage_invalid');
  }
  return parsed.entries;
}
const entryKey = (record) => digest(`${record.baseKey}|${record.action}`);

export function loadPendingAction(baseSave, action, storage = globalThis.localStorage) {
  if (!storage || !baseSave) return null;
  try {
    const records = Object.values(readEntries(storage));
    const matching = records.filter((record) => pendingActionMatches(record, baseSave, action))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (matching) return matching;
    if (records.some(record => record?.candidate?.runId === baseSave.runId
      && record.candidate.turnCount === (baseSave.turnCount ?? 0) + 1
      && record.candidate.currentLevel?.slug === baseSave.currentLevel?.slug
      && (action === undefined || record.action === String(action).trim()))) {
      throw new Error('原行动候选与当前进度无法可靠匹配，已保留其原请求和原预算；不会把旧记录当作不存在而重新生成。');
    }
    return null;
  } catch (error) {
    if (/原行动候选/u.test(error.message)) throw error;
    throw new Error('浏览器的行动暂存无法可靠读取，已停止新请求；原数据保留，不会通过重开操作绕过。');
  }
}

export function storePendingAction(record, storage = globalThis.localStorage) {
  if (!storage) return false;
  try { const entries = readEntries(storage); entries[entryKey(record)] = structuredClone(record);
    storage.setItem(KEY, JSON.stringify({ version: VERSION, entries })); return true; }
  catch { return false; }
}

// Only remove the exact completed operation, after its full save was stored.
// Other unfinished alternatives remain recoverable; no original save is edited.
export function removePendingAction(record, storage = globalThis.localStorage) {
  if (!storage || !record) return false;
  try { const entries = readEntries(storage); const key = entryKey(record);
    if (entries[key]?.operationId !== record.operationId) return false;
    delete entries[key]; storage.setItem(KEY, JSON.stringify({ version: VERSION, entries })); return true; }
  catch { return false; }
}
