import { hasCurrentImageCertificates, readPlayableSceneText, SCENE_IMAGE_CONTRACT_VERSION } from './content-contract.js';
import { waitForRetry } from './async-control.js';
import { applyCharacterMemoryProposal } from './character-memory.js';
import { hasCurrentSceneTextApproval, hasScenePublicationText } from './gameState.js';
import { pendingActionBaseKey, pendingActionIdentityKey } from './pending-action.js';
import { EXISTING_GENERATION_HEADERS, READ_ONLY_GENERATION_HEADERS } from './operation-status.js';

const failure = (message, properties = {}) => Object.assign(new Error(message), properties);
// Server work is still limited by the original 420 s operation. This is a
// transport guard (15 s grace), not more time or another provider allowance.
export const IMAGE_RESPONSE_TRANSPORT_LIMIT_MS = 435000;
const ENTRY_STORAGE_KEY = 'backrooms-pending-transitions-v1';
// Deployed v1 records and map locations retain this exact key. New v2 records
// additionally bind the complete state and identify their original entry slot.
const entryBaseKey = save => JSON.stringify([pendingActionBaseKey(save), save?.characterMemories ?? []]);
const entryHold = (message = '待进入暂存无法可靠读取，已停止新请求；原记录和原预算保留。') =>
  failure(message, { code: 'TRANSITION_ENTRY_STORAGE_HOLD', retryable: false });
const validTurn = value => Number.isInteger(value) && value >= 0;
function recordValid(record) {
  return Boolean(record && [1, 2].includes(record.version) && record.baseKey && record.runId
    && record.toLevelSlug && typeof record.operationId === 'string' && record.operationId.trim()
    && (record.version === 1 || (validTurn(record.turnCount) && record.fromLevelSlug && record.baselineIdentity))
    && (!record.candidate || (record.candidate.runId === record.runId
      && record.candidate.currentLevel?.slug === record.toLevelSlug && validTurn(record.candidate.turnCount))));
}

// A legacy incomplete record has no turn/from fields. If its old key no
// longer matches, the same run cannot be assumed to mean a different entry.
// A complete legacy candidate can at least prove a distinct real turn.
function possiblySameSlot(record, probe) {
  if (!record || typeof record !== 'object' || !record.runId) return true;
  if (record.runId !== probe.runId) return false;
  if (record.version === 2 && validTurn(record.turnCount)) {
    return record.turnCount === probe.turnCount;
  }
  if (record.version === 1 && validTurn(record.candidate?.turnCount)) return record.candidate.turnCount === probe.turnCount;
  return true;
}

export function pendingTransitionEntryMatches(record, baseSave) {
  return Boolean(recordValid(record) && baseSave?.runId && baseSave.pendingTransition?.toLevel?.slug
    && record.baseKey === entryBaseKey(baseSave) && record.runId === baseSave.runId
    && record.toLevelSlug === baseSave.pendingTransition.toLevel.slug && record.operationId
    && (record.version === 1 || (record.baselineIdentity === pendingActionIdentityKey(baseSave)
      && record.turnCount === Number(baseSave.turnCount ?? 0) && record.fromLevelSlug === baseSave.currentLevel?.slug))
    && (!record.candidate || (record.candidate.runId === baseSave.runId
      && record.candidate.currentLevel?.slug === record.toLevelSlug
      && record.candidate.turnCount === baseSave.turnCount)));
}

export function createPendingTransitionEntry(baseSave, operationId, candidate = null) {
  if (!baseSave?.runId || !baseSave.currentLevel?.slug || !baseSave.pendingTransition?.toLevel?.slug
    || !validTurn(Number(baseSave.turnCount ?? 0)) || !String(operationId ?? '').trim()) {
    throw failure('待进入的层级数据不完整，原层已保留');
  }
  const record = { version: 2, baseKey: entryBaseKey(baseSave), baselineIdentity: pendingActionIdentityKey(baseSave),
    runId: baseSave.runId, turnCount: Number(baseSave.turnCount ?? 0), fromLevelSlug: baseSave.currentLevel.slug,
    toLevelSlug: baseSave.pendingTransition.toLevel.slug, operationId: String(operationId).trim(),
    createdAt: new Date().toISOString(), candidate: candidate ? structuredClone(candidate) : null };
  if (!pendingTransitionEntryMatches(record, baseSave)) throw failure('进入下一层的暂存与原进度不一致');
  return record;
}

function readPendingEntries(storage) {
  if (!storage) throw entryHold();
  const raw = storage.getItem(ENTRY_STORAGE_KEY);
  if (!raw) return {};
  const value = JSON.parse(raw);
  if (!value || value.version !== 1 || !value.entries || typeof value.entries !== 'object'
    || Array.isArray(value.entries)) throw failure('待进入暂存无法读取');
  return value.entries;
}

export function loadPendingTransitionEntry(baseSave, storage = globalThis.localStorage) {
  if (!baseSave?.pendingTransition?.toLevel?.slug) return null;
  try {
    const records = Object.values(readPendingEntries(storage));
    const matching = records.find(record => pendingTransitionEntryMatches(record, baseSave));
    const probe = { runId: baseSave.runId, turnCount: Number(baseSave.turnCount ?? 0), fromLevelSlug: baseSave.currentLevel?.slug };
    if (matching) {
      if (records.some(record => record !== matching && possiblySameSlot(record, probe)
        && record?.operationId !== matching.operationId)) throw entryHold('同一进入回合存在无法区分的旧请求，已保留全部原记录；不会任意选择或重开预算。');
      return matching;
    }
    if (records.some(record => possiblySameSlot(record, probe))) {
      throw entryHold('原进入请求与当前进度无法可靠匹配，已停止新请求；原编号、候选和原预算保留，不会自动另开操作。');
    }
    return null;
  } catch (error) { throw error?.code === 'TRANSITION_ENTRY_STORAGE_HOLD' ? error : entryHold(); }
}

export function storePendingTransitionEntry(record, storage = globalThis.localStorage) {
  if (!storage || !recordValid(record)) return false;
  try {
    const entries = readPendingEntries(storage);
    // A reconnect/update must never replace this same entry's operation ID.
    const existing = entries[record.baseKey];
    if (existing && (existing.operationId !== record.operationId || existing.version !== record.version
      || (record.version === 2 && existing.baselineIdentity !== record.baselineIdentity))) return false;
    const probe = { runId: record.runId, turnCount: record.version === 2 ? record.turnCount : record.candidate?.turnCount,
      fromLevelSlug: record.fromLevelSlug };
    if (Object.entries(entries).some(([key, other]) => key !== record.baseKey && possiblySameSlot(other, probe))) return false;
    // Reading/reconnecting a deployed record is not a migration or a write.
    // Preserve its original bytes when no candidate state has actually changed.
    if (existing && JSON.stringify(existing) === JSON.stringify(record)) return true;
    entries[record.baseKey] = structuredClone(record);
    storage.setItem(ENTRY_STORAGE_KEY, JSON.stringify({ version: 1, entries }));
    return true;
  } catch { return false; }
}

export function removePendingTransitionEntry(record, storage = globalThis.localStorage) {
  if (!storage || !record?.baseKey) return false;
  try {
    const entries = readPendingEntries(storage);
    if (entries[record.baseKey]?.operationId !== record.operationId) return false;
    delete entries[record.baseKey];
    storage.setItem(ENTRY_STORAGE_KEY, JSON.stringify({ version: 1, entries }));
    return true;
  } catch { return false; }
}

// Prepare a complete candidate without mutating/saving it. The caller commits
// only this returned value. All retries retain the text action's operation ID;
// the server's single budget remains the authority over actual model calls.
export async function prepareTurnCommit(candidate, { fetchImages, operationId, signal,
  previousScene = null, previousLevelSlug = '', readOnly = false,
  onProgress = () => {}, onSceneReady = () => {}, wait = waitForRetry, maxAttempts = 12 } = {}) {
  if (!candidate?.currentScene || typeof fetchImages !== 'function' || !operationId) throw failure('图文提交缺少必要数据');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 12) throw failure('补图尝试次数无效');
  signal?.throwIfAborted();
  // Validate this scene's facts before spending its image quota. A pending
  // destination is a different, explicitly confirmed operation; its old or
  // incomplete preview must not block committing this successful action.
  const characterMemories = applyCharacterMemoryProposal(candidate.characterMemories ?? [], candidate.currentScene);
  const completeScene = async (level, scene, levelTurn) => {
    if (scene.sceneImages?.length === 3 && hasCurrentImageCertificates(scene.sceneImages, scene)) return scene;
    let lastError;
    const maximum = readOnly ? 1 : maxAttempts;
    for (let attempt = 0; attempt < maximum; attempt++) {
      signal?.throwIfAborted();
      onProgress({ attempt: attempt + 1, maximum, level });
      try {
        const images = await fetchImages({ ...candidate, currentLevel: level, currentScene: scene, levelTurn,
          ...(previousScene && previousLevelSlug === level.slug ? { previousScene, previousLevelSlug } : {}),
          generationAttempt: attempt }, { operationId, signal, ...(readOnly ? { readOnly } : {}) });
        signal?.throwIfAborted();
        if (!Array.isArray(images) || images.length !== 3 || !hasCurrentImageCertificates(images, scene)) {
          throw failure('图片尚未形成与最终正文匹配的三张合格结果', { code: 'IMAGE_CERTIFICATE_INVALID', retryable: false });
        }
        const complete = { ...scene, sceneImages: images, imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION,
          generationOperationId: operationId, imageGenerationOperationId: operationId };
        onSceneReady(complete, level);
        return complete;
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
        // Only an affirmative server disposition can authorize automatic
        // work. Unknown exceptions, aborted reads and detector failures
        // preserve this operation for recovery without regenerating images.
        if (error.retryable !== true || attempt + 1 >= maximum) throw error;
        const delay = Number.isFinite(error.retryAfterMs) ? Math.max(1000, Math.min(60000, error.retryAfterMs))
          : Math.min(10000, 1500 * (2 ** attempt));
        await wait(delay, signal);
      }
    }
    throw lastError ?? failure('图片未完成');
  };
  const currentScene = await completeScene(candidate.currentLevel, candidate.currentScene, candidate.levelTurn ?? 0);
  signal?.throwIfAborted();
  // Do not mutate the candidate notebook while an image request can fail.
  const identities = (scene) => scene.sceneImages.map((image) => image.rawUrl || image.url || image.id).filter(Boolean);
  return { ...candidate, currentScene, characterMemories,
    logs: candidate.logs?.map((log) => log.type === 'scene' && log.levelSlug === candidate.currentLevel?.slug
      && log.scene?.narrative === candidate.currentScene.narrative ? { ...log, scene: currentScene } : log),
    recentImageIdentities: [...(candidate.recentImageIdentities ?? []), ...identities(currentScene)].slice(-18) };
}

export function assertOpeningCandidate(candidate, { operationId, levelSlug } = {}) {
  if (!operationId || !levelSlug || !candidate?.runId || candidate.currentLevel?.slug !== levelSlug
    || candidate.turnCount !== 0 || candidate.levelTurn !== 0 || candidate.pendingTransition
    || candidate.currentScene?.generationOperationId !== operationId
    || !hasScenePublicationText(candidate.currentScene, { operationId, kind: 'start', levelSlug })
    || (String(candidate.currentScene.narrative ?? '').match(/\p{Script=Han}/gu)?.length ?? 0) < 500) {
    throw failure('开局正文、层级或审查凭据与本次请求不一致；原存档保留，未继续补图。', {
      code: 'OPENING_COMMIT_INVALID', retryable: false,
    });
  }
  return candidate;
}

/** Every newly displayed turn must bind the exact bytes, whether it has a
 * full review or is the usable output of the fixed writing budget.
 * Called at the web publication boundary, not for preserving old saves. */
export async function verifyTurnPublicationText(scene, operationId, signal, { kind, levelSlug } = {}) {
  const reject = () => failure('正文与本次请求绑定不一致，原进度保留，未发布候选。',
    { code: 'TURN_TEXT_BINDING_INVALID', retryable: false });
  const narrative = scene?.narrative;
  const digest = hasCurrentSceneTextApproval(scene) ? scene.textQuality.sourceReview.narrativeSha256
    : kind && levelSlug ? readPlayableSceneText(scene, { operationId, kind, levelSlug })?.narrativeSha256 : null;
  if (!operationId || scene?.generationOperationId !== operationId || !digest
    || typeof narrative !== 'string' || (narrative.match(/\p{Script=Han}/gu)?.length ?? 0) < 500
    || !globalThis.crypto?.subtle) throw reject();
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(narrative)));
  signal?.throwIfAborted();
  if (Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
    !== digest.toLowerCase()) throw reject();
}

// The destination is staged separately from the already committed old-level
// action. Reject reset/mismatched responses before any image request. Neither
// this helper nor its callbacks persist or mutate the original save.
export async function prepareTransitionCommit(baseSave, candidate, options = {}) {
  const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const keepsPrefix = (before, after) => Array.isArray(after)
    && equal(after.slice(0, before.length), before);
  const pending = baseSave?.pendingTransition;
  if (!baseSave?.runId || !pending?.toLevel?.slug || !candidate?.currentScene
    || candidate.runId !== baseSave.runId || candidate.currentLevel?.slug !== pending.toLevel.slug
    || candidate.turnCount !== baseSave.turnCount || candidate.levelTurn !== 0 || candidate.pendingTransition
    || !equal(candidate.player, baseSave.player) || !equal(candidate.inventory ?? [], baseSave.inventory ?? [])
    || !equal(candidate.discovered ?? null, baseSave.discovered ?? null)
    || !equal(candidate.telemetry ?? null, baseSave.telemetry ?? null)
    || (candidate.elapsedMinutes ?? 0) !== (baseSave.elapsedMinutes ?? 0)
    || !equal(candidate.characterMemories ?? [], baseSave.characterMemories ?? [])
    || !equal(candidate.history ?? [], baseSave.history ?? [])
    || !keepsPrefix(baseSave.logs ?? [], candidate.logs ?? [])
    || !hasScenePublicationText(candidate.currentScene, { operationId: options.operationId, kind: 'transition', levelSlug: pending.toLevel.slug })
    || !String(candidate.currentScene.actionText ?? '').trim()
    || candidate.currentScene.generationOperationId !== options.operationId) {
    throw failure('进入下一层的完整结果与原进度不一致，原层已保留', {
      code: 'TRANSITION_COMMIT_INVALID', retryable: false,
    });
  }
  return prepareTurnCommit(candidate, options);
}

export async function requestCandidateImages(candidate, { operationId, signal, readOnly = false, fetchImpl = globalThis.fetch } = {}) {
  const timeout = AbortSignal.timeout(IMAGE_RESPONSE_TRANSPORT_LIMIT_MS);
  const transportFailure = () => timeout.aborted
    ? failure('图片连接已超过原操作等待时间，正文、候选和原存档保留。', { code: 'IMAGE_TRANSPORT_TIMEOUT', retryable: false })
    : failure('图片连接中断；原正文与存档已保留，恢复连接后可继续同一次请求。', { code: 'IMAGE_TRANSPORT_INTERRUPTED', retryable: false });
  let response;
  try {
    response = await fetchImpl('/api/images/regenerate-scene', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operationId,
        ...EXISTING_GENERATION_HEADERS, ...(readOnly ? READ_ONLY_GENERATION_HEADERS : {}) },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: JSON.stringify({ ...candidate, actionText: candidate.currentScene.actionText
        || candidate.history?.at(-1)?.action || candidate.currentScene.statusText || '' }),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted || error instanceof TypeError) throw transportFailure();
    throw error;
  }
  let payload;
  try { payload = await response.json(); } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted || error instanceof TypeError) throw transportFailure();
    throw failure('图片服务返回了无法读取的响应；原进度保留。', { retryable: false });
  }
  if (!response.ok) throw failure(payload?.detail || payload?.error || '图片生成失败',
    { code: payload?.error, reason: payload?.reason, budgetKind: payload?.budgetKind,
      retryable: !readOnly && payload?.retryable === true, retryAfterMs: payload?.retryAfterMs });
  return payload.sceneImages;
}
