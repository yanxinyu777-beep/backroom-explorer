import { config } from './config.js';
import { checkWebRelease, runtimeSourceId } from './web-release.js';
import { createGenerationBudgetMiddleware, currentGenerationBudget, GENERATION_LIMITS, WEB_BEST_DRAFT_LIMITS, usesWebBestDraft } from './generation-budget.js';
import { createGenerationLedger } from './generation-ledger.js';
import { createStoryCompletionStore, createStoryCompletionCoordinator, storyCompletionInput,
  replayStoryCompletion } from './retained-story-completions.js';
import { dossierLibrary } from './dossier-library.js';
import { sourceLevelLibrary } from './source-level-library.js';
import { ensurePersonDetectorReady } from './images/person-detector.js';
import { createImageOperationSignal } from './images/image-operation-signal.js';
import { sceneImageRequestKey } from './images/semantic-gate.js';
import { bindPlayableImageRequest } from './images/playable-text-authority.js';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { LEVEL_SLUG_PATTERN } from './level-identity.js';
import { readSourceOriginalAsset } from './source-original-assets.js';
import { fileURLToPath } from 'node:url';
import { createStoryReadingResult } from './narrative/readable-draft.js';

const [
  { default: cors },
  { default: express },
  backroomsModule,
  cogviewModule,
  imagesModule,
  storyModule,
] = await Promise.all([
  import('cors'),
  import('express'),
  import('./backrooms.js'),
  import('./cogview.js'),
  import('./images.js'),
  import('./story.js'),
]);

const levelPackModule = await import('./domain/level-pack.js');

const defaultServices = {
  buildSceneImages: backroomsModule.buildSceneImages,
  replayRetainedSceneImages: backroomsModule.replayRetainedSceneImages,
  getLevelData: backroomsModule.getLevelData,
  getWorldCompendium: backroomsModule.getWorldCompendium,
  readGeneratedImageAsset: cogviewModule.readGeneratedImageAsset,
  readLevelPackImage: levelPackModule.readLevelPackImage,
  fetchRemoteImage: imagesModule.fetchRemoteImage,
  fetchSceneImage: imagesModule.fetchSceneImage,
  continueStory: storyModule.continueStory,
  continueStoryStreaming: storyModule.continueStoryStreaming,
  enterPendingTransition: storyModule.enterPendingTransition,
  enterPendingTransitionStreaming: storyModule.enterPendingTransitionStreaming,
  startRun: storyModule.startRun,
  startRunStreaming: storyModule.startRunStreaming,
  warmStoryRuntime: storyModule.warmStoryRuntime,
  warmImageRuntime: ensurePersonDetectorReady,
  listSourceDossiers: dossierLibrary.list,
  getSourceDossier: dossierLibrary.get,
  listPrimarySourceLevels: sourceLevelLibrary.list,
  getPrimarySourceLevel: sourceLevelLibrary.get,
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');

class RouteTimeoutError extends Error {
  constructor(label) {
    super(label);
    this.name = 'RouteTimeoutError';
    this.code = 'UPSTREAM_TIMEOUT';
  }
}

async function withTimeout(promise, timeoutMs, label = 'request_timeout', onTimeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new RouteTimeoutError(label));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createRouteAbortContext(request, response, timeoutMs, label) {
  const controller = new AbortController();
  const abortDisconnected = () => {
    if (!controller.signal.aborted) controller.abort(new Error('client_disconnected'));
  };
  const abortClosed = () => {
    if (!response.writableEnded) abortDisconnected();
  };
  request.once('aborted', abortDisconnected);
  response.once('close', abortClosed);
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) controller.abort(new RouteTimeoutError(label));
  }, Math.max(1000, Number(timeoutMs) || 1000));
  timer.unref?.();
  return {
    signal: controller.signal,
    abort(reason = new Error(label)) {
      if (!controller.signal.aborted) controller.abort(reason);
    },
    dispose() {
      clearTimeout(timer);
      request.off('aborted', abortDisconnected);
      response.off('close', abortClosed);
    },
  };
}

// Used by every standalone image route, including injected services. The
// original action's absolute deadline must also cover local/late results.
// Only the explicit server-owned retained replay may run after it is closed.
export async function runSceneImageOperation(level, options, services = defaultServices) {
  const operation = createImageOperationSignal(options?.signal);
  if (options?.readOnlyResult === true || operation.expiredAtStart) {
    try {
      const restored = await services.replayRetainedSceneImages?.(level, options);
      options?.signal?.throwIfAborted?.();
      if (restored?.length === 3) return restored;
      if (options?.readOnlyResult === true) throw Object.assign(new Error('image_retained_result_unavailable'), {
        code: 'IMAGE_RETAINED_RESULT_UNAVAILABLE', retryable: false,
      });
      operation.assertActive();
    } finally { operation.dispose(); }
  }
  return operation.run(async workSignal => {
    const images = await services.buildSceneImages(level, { ...options, signal: workSignal });
    operation.assertActive();
    return images;
  });
}

function getClientKey(request) {
  return request.ip || request.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({ max, windowMs, maxKeys, now = Date.now }) {
  const buckets = new Map();

  function rateLimit(request, response, next) {
    const key = getClientKey(request);
    const currentTime = now();
    const windowStart = currentTime - windowMs;
    let timestamps = buckets.get(key);

    if (timestamps) {
      buckets.delete(key);
      while (timestamps.length > 0 && timestamps[0] <= windowStart) timestamps.shift();
    } else {
      timestamps = [];
      while (buckets.size >= maxKeys) {
        buckets.delete(buckets.keys().next().value);
      }
    }
    buckets.set(key, timestamps);

    if (timestamps.length >= max) {
      const retryAfterMs = Math.max(0, timestamps[0] + windowMs - currentTime);
      response.setHeader('Retry-After', Math.max(1, Math.ceil(retryAfterMs / 1000)));
      response.status(429).json({
        error: 'rate_limited',
        detail: '请求过于频繁，请稍后再试。',
      });
      return;
    }

    timestamps.push(currentTime);
    next();
  }

  rateLimit.getBucketCount = () => buckets.size;
  rateLimit.hasBucket = (key) => buckets.has(key);
  return rateLimit;
}

export function classifyError(error, defaultKind = 'internal') {
  if (error?.code === 'IMAGE_ORIGINAL_TRANSFER_PENDING' || error?.code === 'IMAGE_ORIGINAL_TRANSFER_HOLD') {
    const pending = error.code.endsWith('PENDING');
    return { status:pending ? 503 : 409, error: pending ? 'image_original_transfer_pending' : 'image_original_transfer_hold',
      retryable:pending, ...(pending ? {retryAfterMs:1500} : {}),
      detail:pending ? '供应商已出图，原图下载尚未完成。只会继续取回同一张，不会重新生图。'
        : '这个镜头没有可安全继续使用的原件回执或传输次数已用完。原进度保留，不会重复申请新图。' };
  }
  if (error?.code === 'IMAGE_RETAINED_RESULT_UNAVAILABLE') {
    return { status: 409, error: 'image_retained_result_unavailable', retryable: false,
      detail: '没有找到这次回合已经验收的三张原图。本次只读找回未生成、未复核图片，原存档保留。' };
  }
  if (error?.code === 'IMAGE_PIPELINE_INTERRUPTED') {
    return { status: 503, error: 'image_pipeline_interrupted', retryable: false,
      detail: '配图处理暂时中断，原进度和已保存的原图保留。可以继续本次请求，不会自动重新生成已有原图。' };
  }
  if (error?.code === 'IMAGE_SLOT_INPUT_CONFLICT' || error?.code === 'IMAGE_SLOT_LEGACY_HOLD') {
    return { status: 409, error: error.code === 'IMAGE_SLOT_INPUT_CONFLICT' ? 'image_slot_input_conflict' : 'image_slot_original_unavailable',
      retryable: false, detail: error.code === 'IMAGE_SLOT_INPUT_CONFLICT'
        ? '原配图请求已绑定另一份正文、来源或位置，本次没有重新生图；原进度保留。'
        : '这次旧回合的原配图位置记录无法确认，不会用新图替代旧结果；原图和原进度保留。' };
  }
  if (error?.code === 'STORY_COMPLETION_INPUT_CONFLICT') {
    return { status: 409, error: 'story_operation_input_conflict', retryable: false,
      detail: '本次操作已绑定另一份行动或进度，不能用同一编号改写；原存档与已生成结果保留。' };
  }
  if (error?.code === 'STORY_COMPLETION_CONTRACT_STALE') {
    return { status: 409, error: 'story_completion_contract_stale', retryable: false,
      detail: '该操作的已留存结果属于旧版生成规则，不能冒作当前验收；原结果和原预算均保留。' };
  }
  if (error?.code === 'STORY_COMPLETION_STORAGE_UNAVAILABLE' || error?.code === 'STORY_COMPLETION_CAPACITY') {
    return { status: 503, error: error.code === 'STORY_COMPLETION_CAPACITY' ? 'story_completion_capacity' : 'story_completion_storage_unavailable',
      retryable: false, detail: error.code === 'STORY_COMPLETION_CAPACITY'
        ? '已生成内容的可靠留存空间不足，已停止新生成；原结果、存档与预算记录不会被清除。'
        : '已生成内容的可靠留存暂不可用，已停止新生成和正文发送；原存档、已留存结果与预算记录保留。' };
  }
  if (error?.code === 'STORY_COMPLETION_INCOMPLETE') {
    return { status: 502, error: 'story_completion_incomplete', retryable: false,
      detail: '本次生成没有形成可可靠留存的完整回包，已停止展示候选正文；原存档与原预算保留。' };
  }
  if (error?.code === 'STORY_DRAFT_INTERRUPTED') {
    return { status: 409, error: 'story_draft_interrupted', retryable: false,
      detail: '先前的写作请求已中断，没有可取回的完整文稿。不会用剩余预算从头再写；原存档与暂存保留。' };
  }
  if (error?.code === 'TRANSITION_PENDING_INVALID') {
    return { status: 400, error: 'invalid_pending_transition', retryable: false,
      detail: '当前没有可确认进入的待转层状态；原层进度保留。' };
  }
  if (error?.code === 'TRANSITION_SOURCE_UNAVAILABLE') {
    return { status: 503, error: 'transition_source_unavailable', retryable: false,
      detail: '目标层级的完整来源资料尚未就绪，已保留当前层级和已结算行动；不会编造目标层内容。' };
  }
  if (error?.code === 'ACTION_ROUTE_UNSUPPORTED') {
    return { status: 422, error: 'action_route_unsupported', retryable: false,
      detail: '当前场景还没有确认这条路线，未移动，也未调用模型。可以修改指令，或先观察周围。' };
  }
  if (/^(?:PROSE_WORKSHOP_|ROUTE_CHAPTER_|JOURNEY_REPAIR_)/u.test(String(error?.code ?? ''))) {
    return { status: 500, error: 'writer_input_invalid', retryable: false,
      detail: '本次写作素材未通过内部编译检查，已停止后续文字请求；原进度保留，不以重复生成掩盖输入问题。' };
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (error?.code === 'SCENE_IMAGES_INCOMPLETE') {
    const count = Math.max(0, Math.min(3, Number(error.verifiedCount) || 0));
    const reasons = (error.imageReasons ?? []).slice(0, 3).join('、');
    return { status: 422, error: 'scene_images_incomplete', retryable: true, verifiedCount: count,
      detail: `已有 ${count}/3 张候选图可用于整组核对${reasons ? `；其余镜头的问题：${reasons}` : ''}。只处理缺位或明确未通过的镜头。` };
  }
  if (error?.code === 'GENERATION_LEDGER_UNAVAILABLE') {
    return { status: 503, error: 'generation_ledger_unavailable', retryable: false, detail: '生成计数记录不可用，已停止请求以避免重复消耗；请检查服务端存储，原存档保留。' };
  }
  if (error?.code === 'GENERATION_BUDGET_EXHAUSTED') {
    const imageBudget = /^(?:imageHttp|visionHttp)/u.test(error.budgetKind || '');
    const label = /deadline/u.test(error.budgetKind || '') ? '本次生成已达到总时限'
      : error.budgetKind === 'imageHttp' ? '本轮图片生成请求已达到上限'
      : error.budgetKind === 'visionHttp' ? '本轮图片复核请求已达到上限' : '本次行动的生成预算已用完';
    return { status: 422, error: 'generation_budget_exhausted', retryable: false, budgetKind: error.budgetKind, budget: error.budget,
      detail: `${label}，已停止自动请求；原进度和已合格内容保留，不会展示不合格${imageBudget ? '图片' : '稿'}。` };
  }
  if (String(error?.code ?? '').startsWith('IMAGE_DETECTOR_OCR_')) {
    return { status: 503, error: 'image_text_detector_unavailable', retryable: false,
      detail: '本地文字与水印检测未完成，已保留原图和原进度；不会把未检查图片当作合格图，也不会重复生图代替检测。' };
  }
  if (error?.code === 'IMAGE_DETECTOR_BUSY') {
    return { status: 503, error: 'image_detector_busy', retryable: false,
      detail: '本地图片检测正在处理其他原图；本次候选、正文和存档已保留，不会重复生图代替检查。' };
  }
  if (error?.code === 'IMAGE_DETECTOR_UNAVAILABLE') {
    const stage = ['initialization', 'inference', 'closed'].includes(error.detectorPhase) ? error.detectorPhase : undefined;
    const detectorReason = ['timeout', 'worker_failed', 'startup_error', 'inference_error', 'cancelled'].includes(error.detectorReason)
      ? error.detectorReason : undefined;
    return { status: 503, error: 'image_detector_unavailable', retryable: false, detectorPhase: stage,
      detectorReason,
      detail: stage === 'closed' ? '本次本地图片检测已取消，候选原图、正文和存档保留；不会重复生图代替检查。'
        : stage ? `本地图片检测器${stage === 'initialization' ? '加载' : '推理'}${detectorReason === 'timeout' ? '超时' : '未完成'}，已保留候选图、正文和存档，不将未检测图片当作合格结果。`
        : '本地图片检测器资产未就绪或运行失败。已停止生成，请检查服务端检测器安装；正文和存档已保留。' };
  }
  if (error?.code === 'IMAGE_GENERATION_CACHE_UNAVAILABLE') {
    const reasons = {
      original_unverified: '原图缓存缺少可核对的生成凭据',
      original_changed: '原图缓存字节与已存哈希不一致',
      original_missing: '已记录的原图缓存文件缺失',
      metadata_unreadable: '原图缓存记录无法完整读取',
    };
    const reason = Object.hasOwn(reasons, error.reason) ? error.reason : undefined;
    return { status: 503, error: 'image_generation_cache_unavailable', retryable: false, reason,
      detail: `${reasons[reason] || '原图缓存暂不可用'}；已保留已有材料、正文和存档，停止本次请求，不会覆盖原件或重新生成冒充旧图。` };
  }
  if (error?.code === 'IMAGE_SOURCE_SCOPE_INVALID') {
    return { status: 409, error: 'image_source_scope_invalid', retryable: false,
      detail: '图片来源与当前层级或位置的绑定已失效，已停止本次请求；原正文、原图与进度保留，不会退回整层资料猜测画面。' };
  }
  if (error?.code === 'IMAGE_PLAYABLE_STORY_BINDING_INVALID' || error?.code === 'IMAGE_PLAYABLE_STORY_REQUIRES_REGENERATE') {
    return { status: 409, error: error.code.toLowerCase(), retryable: false,
      detail: error.code === 'IMAGE_PLAYABLE_STORY_REQUIRES_REGENERATE'
        ? '本轮配图只使用绑定正文和已结算现场的完整流程；未请求图片。'
        : '配图请求与本轮留存的正文、行动或场景不一致；未请求图片，游戏进度保留。' };
  }
  if (error?.code === 'IMAGE_CURRENT_SCENE_EVIDENCE_MISSING') {
    return { status: 422, error: 'image_current_scene_evidence_missing', retryable: false,
      detail: '当前正文和位置尚未提供可绑定的现场画面，已停止本次图片请求；正文、原图和进度保留，不会借用其他区域或回忆中的画面。' };
  }
  if (String(error?.code ?? '').startsWith('IMAGE_GENERATION_')) {
    if(error.code==='IMAGE_GENERATION_CONTENT_BLOCKED'&&error.status===400&&error.providerCode==='1301'
      &&error.reason==='content_policy_blocked'){
      const slot=Number.isInteger(error.slot)&&error.slot>=0&&error.slot<=2?error.slot:null;
      return {status:422,error:'image_generation_content_blocked',providerStatus:400,providerCode:'1301',
        reason:'content_policy_blocked',retryable:false,...(slot!==null?{imageSlot:slot}:{}),
        detail:'图片服务的内容审核拦截了'+(slot===null?'这个镜头':'第'+(slot+1)+'张配图')+'。本次已停止生图，正文、已有原图和原进度保留；恢复只查原结果，不会改写或重发这个镜头。'};
    }
    const quotaLimited = error.reason === 'quota_limit';
    const authorizationFailed = error.reason === 'authorization_failed' || [401, 403].includes(Number(error.status));
    const retryable = !quotaLimited && !authorizationFailed && error.code !== 'IMAGE_GENERATION_PROVIDER_INVALID'
      && error.retryable === true;
    return { status: 503, error: 'image_generation_unavailable', retryable, retryAfterMs: error.retryAfterMs,
      providerStatus: Number.isInteger(Number(error.status)) ? Number(error.status) : undefined,
      providerCode: String(error.providerCode || '').replace(/[^a-z0-9_-]/giu, '').slice(0, 32) || undefined,
      reason: ['quota_limit', 'authorization_failed', 'concurrency_limit', 'provider_overloaded', 'provider_rejected', 'invalid_image_url'].includes(error.reason) ? error.reason : undefined,
      detail: quotaLimited ? '免费图片通路的可用额度或配额不足，已停止请求；原进度保留，不改用付费服务。'
        : authorizationFailed ? '图片服务认证或访问权限失败，重复生图不能解决；原进度保留，需要检查服务端配置。'
        : retryable ? '图片生成服务暂时繁忙，按当前回合预算冷却重试；这不是图片质量拒绝，原进度保留。'
        : '图片服务未返回有效的原图，已停止本次请求，原进度保留。' };
  }
  if (error?.code === 'IMAGE_REVIEW_MODEL_FORBIDDEN') {
    return { status: 503, error: 'image_review_model_not_allowed', retryable: false,
      detail: '图片复核请求的模型不在免费允许范围，已在请求和扣除本轮额度前拦截；原图、正文与进度保留，不会切换付费服务。' };
  }
  if (error?.code === 'IMAGE_REVIEW_INCOMPLETE') {
    const finishReason = ['length', 'sensitive', 'tool_calls', 'network_error', 'unknown'].includes(error.termination?.finishReason)
      ? error.termination.finishReason : undefined;
    return { status: 502, error: 'image_review_incomplete', retryable: false, finishReason,
      detail: '图片复核答复被截断或未正常结束，已保留正文、原图和进度；不会把未完成的答复当作通过，也不会重复生图代替复核。' };
  }
  if (error?.code === 'IMAGE_REVIEW_HOLD_TERMINATION_PENDING') {
    return { status: 503, error: 'image_review_termination_pending', retryable: false,
      detail: '旧图片观察缺少完整结束凭据，尚不能据此批准画面；原图、正文和进度保留，不会替旧记录补造通过证据。' };
  }
  if (error?.code === 'IMAGE_REVIEW_HOLD_STAGE_BUDGET') {
    const count = value => Number.isInteger(value) && value >= 0 && value <= 16 ? value : undefined;
    return { status: 422, error: 'image_review_stage_budget', retryable: false,
      requiredRequests: count(error.requiredRequests), remainingRequests: count(error.remainingRequests),
      detail: '本回合剩余的图片复核额度不足以完成必要检查，已保留正文、原图和进度；停止自动请求，不会重新生图或把未复核结果当作合格图。' };
  }
  if (error?.code === 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING') {
    const allPrepared = error.preparedCount === 3;
    return { status: 503, error: 'image_review_presence_pending', retryable: false,
      ...(allPrepared ? { preparedCount: 3 } : {}),
      detail: `${allPrepared ? '三张候选原图已经齐备，但' : '候选原图里'}有疑似物件（窗户或镜面）尚未确认，整组图片没有通过复核，暂不显示。正文、候选图和原进度已保留；不会重复生图或重置原预算。` };
  }
  if (String(error?.code ?? '').startsWith('IMAGE_REVIEW_LABEL_') || String(error?.code ?? '').startsWith('IMAGE_REVIEW_HOLD_')) {
    return { status: 503, error: 'image_review_evidence_invalid', retryable: false,
      detail: '原图检测记录不完整或与当前像素不匹配，已停止自动请求；正文、候选图与原进度保留，不会通过重复生图替代校核检测记录。' };
  }
  if (String(error?.code ?? '').startsWith('IMAGE_REVIEW_')) {
    const quotaLimited = error.reason === 'quota_limit';
    const authorizationFailed = error.reason === 'authorization_failed' || [401, 403].includes(Number(error.status));
    const retryable = !quotaLimited && !authorizationFailed && error.code !== 'IMAGE_REVIEW_INVALID'
      && (error.retryable === true || error.status === 429 || Number(error.status) >= 500);
    return { status: 503, error: 'image_review_unavailable', retryable, retryAfterMs: error.retryAfterMs,
      // Safe diagnostic fields only. Never serialize provider messages,
      // response payloads, API headers, image bytes or credentials.
      providerStatus: Number.isInteger(Number(error.status)) ? Number(error.status) : undefined,
      providerCode: String(error.providerCode || '').replace(/[^a-z0-9_-]/giu, '').slice(0, 32) || undefined,
      reason: ['quota_limit', 'concurrency_limit', 'provider_overloaded', 'provider_rejected'].includes(error.reason) ? error.reason : undefined,
      detail: quotaLimited ? '图片复核服务的可用额度或配额不足，重复请求不会补足额度；已保留候选图、正文和存档，未切换付费服务。'
        : authorizationFailed ? '图片复核服务认证或访问权限失败，需要检查服务端配置；已停止自动请求，候选图、正文和存档保留。'
        : retryable
        ? error.status === 429
          ? '图片复核服务繁忙，已保留候选图，冷却后只重试复核，不重复生图；正文和现有画面保留。'
          : '三张图片的画面一致性复核暂未完成，正在按本轮预算重试。正文和现有画面保留。'
        : error.code === 'IMAGE_REVIEW_INVALID'
          ? String(error.reviewFailurePhase || '').startsWith('openings_')
            ? '全景原图的门窗与镜面复核没有明确答复，候选图未发布；正文、候选原图和正式存档保留。'
            : '图片复核返回不完整结果，已停止重复审查同一组图；正文和现有画面保留。'
          : '图片画面复核服务未就绪，已停止自动请求。正文和现有画面保留。' };
  }
  if (/^SPARK_(?:API_PASSWORD is missing|HTTP_URL must be|MODEL must be)/u.test(message)) {
    return { status: 503, error: 'model_configuration_error', detail: '文本服务配置不完整或不正确，需要修复服务端配置；重复生成无法解决。' };
  }
  if (/Spark Ultra[^\n]*status=(?:401|403)\b/iu.test(message)) {
    return { status: 503, error: 'model_authentication_failed', detail: '文本服务认证或访问权限失败，需要检查服务端凭据和开通权限；重复生成无法解决。' };
  }
  if (error?.code === 'UPSTREAM_TIMEOUT' || /(?:timeout|timed out|aborterror|aborted)/iu.test(message)) {
    return { status: 504, error: 'upstream_timeout', detail: '上游服务响应超时，请稍后重试。' };
  }
  if (
    error?.code === 'SCENE_TEXT_HARD_FAILURE'
    || /(?:output insufficient|quality (?:check|validation|failed)|quality_failed|scene_quality_failed|text_quality|non-json content|质量检查未通过|文本仍包含不可放行|生成内容未通过质量校验|文本质量检测失败)/iu.test(message)
  ) {
    const reasonLabels = {
      narrative_too_short: '正文不足500字', narrative_under_literary_floor: '正文不足620字展示线',
      unauthorized_relocation: '擅自改变玩家位置', unchosen_tool_action: '执行了未选择的动作',
      unchosen_pickup_action: '擅自拿取物品', unchosen_device_operation: '擅自操作设备',
      unowned_held_item: '凭空持有物品', unauthorized_term: '出现了未获依据的物件或事件',
      unsupported_scene_assertion: '场景细节缺少依据', unsupported_direct_observation: '把间接资料写成亲眼观察',
      dynamic_phrase_repetition: '反复描写同一对象而未推进', action_microloop: '同一动作反复铺写',
      character_memory_scope: '往事过长或与当前场景混淆', stationary_report_loop: '反复交代停在原地',
      appearance_restatement_loop: '同一外观反复铺写',
      run_on_sentences: '多个观察被逗号串成长句',
      cognitive_reassurance_loop: '反复犹豫而没有新发现', instruction_leak: '正文混入生成指令',
      restraint_report_loop: '反复汇报不触碰、不行动，缺少实际内容',
      narrative_report_voice: '正文仍是报告式叙述', semantic_evidence_repetition: '不同段落重复展开同一事实',
      future_choice_takeover: '提前替玩家决定下一步',
      unchosen_contact_action: '擅自触碰物体', unchosen_posture_action: '擅自改变姿态扩大观察范围',
      source_semantic_review_issue: '最终核对发现来源、行动或状态错误',
      source_semantic_review_incomplete: '最终来源复核未完成',
      narrative_progress_issue_unresolved: '已定位的重复叙述仍未修改',
      narrative_progress_review_incomplete: '叙事重复与衔接诊断未完成',
      known_review_issue_unresolved: '先前已定位的问题仍未修改',
    };
    const lastDraft = Array.isArray(error.revisions) ? error.revisions.at(-1) : null;
    const localHold = lastDraft?.status === 'edited_draft_failed_local_check'
      && Array.isArray(lastDraft.attempts) ? lastDraft.attempts.findLast(row => row.stage === 'edited_draft_local_hold') : null;
    const reasonCodes = localHold ? Object.keys(localHold.defects || {}) : (error.qualityResult?.errors ?? []).map(issue => issue.code);
    const reasons = [...new Set(reasonCodes.map(code => reasonLabels[code]).filter(Boolean))].slice(0, 2);
    const calls = Number.isInteger(error.modelCalls) && error.modelCalls >= 1 && error.modelCalls <= 8 ? error.modelCalls : null;
    const drafts = Number.isInteger(error.proseDraftCount) && error.proseDraftCount >= 1 && error.proseDraftCount <= 4 ? error.proseDraftCount : null;
    const attempts = drafts && calls ? `经过${drafts}稿、${calls}次模型调用（含复核），`
      : calls ? `经过${calls}次模型调用（含复核），` : '';
    const failure = lastDraft?.status?.startsWith('repair_timeout_') ? '定向修订超时，未获得可完整复核的修订稿'
      : localHold ? '修订稿仍未通过本地检查' : '正文仍未达到展示要求';
    return { status: 422, error: 'quality_check_failed', retryable: false, detail: `${attempts}${failure}${reasons.length ? `：${reasons.join('；')}` : ''}。已停止本次生成，原进度保留。` };
  }
  if (
    error?.code === 'UPSTREAM_RATE_LIMIT'
    || /(?:rate[\s_-]*limit|too many requests|速率限制|请求过于频繁|请求频率|\b429\b)/iu.test(message)
  ) {
    return { status: 429, error: 'upstream_rate_limited', detail: '生成服务请求过于频繁，请稍候再试。' };
  }
  if (
    error instanceof ReferenceError
    || error instanceof TypeError
    || error instanceof SyntaxError
    || /(?:is not defined|Cannot read properties|Cannot access .* before initialization)/u.test(message)
  ) {
    return { status: 500, error: 'server_error', detail: '服务器处理请求时发生错误。' };
  }
  if (defaultKind === 'upstream') {
    return { status: 502, error: 'upstream_failed', detail: '上游服务暂时不可用，请稍后重试。' };
  }
  return { status: 500, error: 'server_error', detail: '服务器处理请求时发生错误。' };
}

function validateStoryContinuation(body) {
  const action = String(body?.action ?? '').trim();
  if (!action) {
    return { status: 400, error: 'action_required', detail: '请输入具体行动。' };
  }
  if (action.length > 500) {
    return { status: 400, error: 'action_too_long', detail: '行动指令不能超过 500 个字符。' };
  }
  if (!body?.runId || !body?.currentLevel?.slug || !isJsonObject(body?.currentScene)) {
    return { status: 400, error: 'invalid_game_state', detail: '缺少继续游戏所需的运行状态。' };
  }
  return null;
}

function validateStoryTransition(body) {
  const pending = body?.pendingTransition;
  const currentSlug = String(body?.currentLevel?.slug ?? '').trim().toLowerCase();
  const targetSlug = String(pending?.toLevel?.slug ?? '').trim().toLowerCase();
  const fromSlug = String(pending?.fromLevel?.slug ?? '').trim().toLowerCase();
  const waiting = Number(pending?.version) === 2 && pending?.awaitingEntry === true;
  if (!body?.runId || !isJsonObject(body?.currentScene) || body.currentScene.death
    || !Number.isInteger(Number(body.turnCount)) || Number(body.turnCount) < 0
    || !LEVEL_SLUG_PATTERN.test(currentSlug) || fromSlug !== currentSlug
    || !LEVEL_SLUG_PATTERN.test(targetSlug) || targetSlug === currentSlug
    || (!waiting && !isJsonObject(pending?.nextScene))) {
    return { status: 400, error: 'invalid_pending_transition', retryable: false,
      detail: '缺少已结算的待转层状态，原层级和进度保留。' };
  }
  return null;
}

function logFailure(logger, label, error) {
  logger.error?.(`[${label}]`, error instanceof Error ? error.stack || error.message : error);
}

function sendFailure(response, logger, label, error, defaultKind = 'upstream') {
  const publicError = classifyError(error, defaultKind);
  logFailure(logger, label, error);
  response.status(publicError.status).json(publicError);
}

function openSseStream(request, response, { heartbeatMs, absoluteMs, logger, label }) {
  let writable = true;
  let finished = false;
  let heartbeat;
  let absoluteTimer;
  const controller = new AbortController();

  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  function stopHeartbeat() {
    clearInterval(heartbeat);
    clearTimeout(absoluteTimer);
  }

  function markDisconnected() {
    if (finished || !writable) return;
    writable = false;
    stopHeartbeat();
    controller.abort(new Error('client_disconnected'));
    logger.warn?.(`[sse:${label}] client disconnected; upstream work may continue but output is disabled.`);
  }

  function write(payload) {
    if (!writable || response.destroyed || response.writableEnded) return false;
    try {
      response.write(payload);
      return true;
    } catch (error) {
      markDisconnected();
      logFailure(logger, `sse:${label}:write`, error);
      return false;
    }
  }

  function emit(event, data) {
    return write(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
  }

  function finish() {
    if (finished) return;
    finished = true;
    stopHeartbeat();
    request.off('aborted', markDisconnected);
    response.off('close', markDisconnected);
    if (writable && !response.destroyed && !response.writableEnded) response.end();
    writable = false;
  }

  request.once('aborted', markDisconnected);
  response.once('close', markDisconnected);
  write(': connected\n\n');
  heartbeat = setInterval(() => write(': heartbeat\n\n'), heartbeatMs);
  heartbeat.unref?.();
  if (Number.isFinite(Number(absoluteMs)) && Number(absoluteMs) > 0) {
    absoluteTimer = setTimeout(
      () => controller.abort(new RouteTimeoutError(`${label}_absolute_timeout`)),
      Math.max(1000, Number(absoluteMs)),
    );
    absoluteTimer.unref?.();
  }

  return {
    emit,
    finish,
    signal: controller.signal,
    cancelWork: () => controller.abort(new Error('stream_timeout')),
    isWritable: () => writable,
  };
}

function isJsonObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

export function createApp({
  runtimeConfig = config,
  services = defaultServices,
  logger = console,
  generationLedger = null,
  newOperationLimits = GENERATION_LIMITS,
  serveWeb = true,
  loadedRuntime = null,
  storyCompletionStore = null,
  playableTextEnabled = false,
} = {}) {
  const app = express();
  const rateLimit = createRateLimiter(runtimeConfig.rateLimit);
  const readingRateLimit = createRateLimiter(runtimeConfig.rateLimit);
  const storyCompletions = createStoryCompletionCoordinator({ store: storyCompletionStore ?? createStoryCompletionStore() });
  const playableImageAuthority = request => {
    if (!playableTextEnabled && !Object.hasOwn(request.body?.currentScene ?? {}, 'playableText')) return null;
    return bindPlayableImageRequest(storyCompletions.readPlayableImageStory(request.generationOperationId),
      request.generationOperationId, request.body);
  };

  app.disable('x-powered-by');
  app.set('trust proxy', runtimeConfig.trustProxy);
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(createGenerationBudgetMiddleware({ store: generationLedger, newOperationLimits }));

  async function withReadingResult(request, kind, label, options, work) {
    const budget = currentGenerationBudget();
    if (!usesWebBestDraft(budget)) return work(options);
    let level = kind === 'continue' ? request.body?.currentLevel : kind === 'transition' ? request.body?.pendingTransition?.toLevel : null;
    if (kind === 'start' && options.levelSlug) level = { slug: options.levelSlug };
    const onLevelSelected = options.onLevelSelected && (chosen => { options.onLevelSelected(chosen); level = chosen; });
    const allowPlayableText = playableTextEnabled && request.generationOperationCreated === true;
    try { return await work({ ...options, onLevelSelected, allowPlayableText }); }
    catch (error) {
      if (options.signal?.aborted || error?.code === 'ACTION_ROUTE_UNSUPPORTED'
        || /^(?:STORY_COMPLETION_|GENERATION_LEDGER_)/u.test(error?.code || '')) throw error;
      const draft = error?.storyReading;
      if (draft?.level && level?.slug && draft.level.slug !== level.slug) throw error;
      const status = classifyError(error, 'upstream');
      const readable = createStoryReadingResult({ operationId: request.generationOperationId, kind,
        draft: allowPlayableText && draft ? { ...draft, narrative: '' } : draft, level,
        attempts: budget.used.textHttp,
        reason: `本轮没有收到可读的新正文。${status.detail || '原进度保留。'}`.slice(0, 360) });
      if (!readable) throw error;
      logFailure(logger, `${label}-reading`, error);
      return readable;
    }
  }

  async function retainedStoryJson(request, response, kind, label, work, levelSlug = '') {
    const routeContext = createRouteAbortContext(request, response, runtimeConfig.timeouts.storyRouteMs, `${label}_timeout`);
    try {
      const result = await withTimeout(storyCompletions.run({
        operationId: request.generationOperationId, kind,
        input: storyCompletionInput(kind, { state: request.body, levelSlug }), signal: routeContext.signal,
      }, ({ signal, levelSlug: pinnedLevelSlug, onLevelSelected }) => withReadingResult(request, kind, label, { signal,
        levelSlug: pinnedLevelSlug || levelSlug, onLevelSelected, generationOperationId: request.generationOperationId }, work)),
      runtimeConfig.timeouts.storyRouteMs, `${label}_timeout`, () => routeContext.abort(new RouteTimeoutError(`${label}_timeout`)));
      response.json(result);
    } catch (error) {
      sendFailure(response, logger, label, error);
    } finally {
      routeContext.dispose();
    }
  }

  async function retainedStoryStream(request, response, kind, label, work, levelSlug = '') {
    const stream = openSseStream(request, response, {
      heartbeatMs: runtimeConfig.timeouts.sseHeartbeatMs, absoluteMs: 0, logger, label,
    });
    let metaSent = false;
    try {
      const result = await storyCompletions.run({ operationId: request.generationOperationId, kind,
        input: storyCompletionInput(kind, { state: request.body, levelSlug }), signal: stream.signal,
        emit: (event, value) => { if (event === 'meta') metaSent = true; stream.emit(event, value); },
      }, ({ signal, emit, levelSlug: pinnedLevelSlug, onLevelSelected }) => withReadingResult(request, kind, label,
        { signal, levelSlug: pinnedLevelSlug || levelSlug, onLevelSelected, generationOperationId: request.generationOperationId }, async options => {
        let completed;
        await work((event, value) => {
          if (event === 'meta' || event === 'progress') emit(event, value);
          else if (event === 'complete') {
            if (completed) throw Object.assign(new Error('duplicate_story_complete'), { code: 'STORY_COMPLETION_INCOMPLETE' });
            completed = JSON.parse(JSON.stringify(value));
          }
          // narrative/images are intentionally not sent until complete has
          // been durably retained. Their canonical data comes from complete.
        }, options);
        if (!completed) throw Object.assign(new Error('missing_story_complete'), { code: 'STORY_COMPLETION_INCOMPLETE' });
        return completed;
      }));
      replayStoryCompletion(kind, result, stream.emit, { includeMeta: !metaSent });
    } catch (error) {
      const publicError = classifyError(error, 'upstream');
      logFailure(logger, `${label}-stream`, error);
      if (stream.isWritable()) stream.emit('error', publicError);
    } finally {
      stream.finish();
    }
  }

  let readiness = null;
  app.get('/api/readiness', (_request, response) => {
    if(!readiness || Date.now()-readiness.checkedAt>5000) {
      const web = serveWeb ? checkWebRelease() : { ready:false, reason:'api-only' };
      let matchesDisk=false;
      if(loadedRuntime) { try { matchesDisk=runtimeSourceId()===loadedRuntime; } catch { /* unreadable is not ready */ } }
      const configured = runtimeConfig.health?.ready ?? runtimeConfig.ready === true;
      readiness={checkedAt:Date.now(),status:web.ready && configured && matchesDisk ? 200 : 503,
        body:{web,runtime:{loaded:loadedRuntime,matchesDisk},configured,upstreamVerified:false}};
    }
    response.set('Cache-Control','no-store').status(readiness.status).json(readiness.body);
  });

  app.get('/api/health', (_request, response) => {
    const status = runtimeConfig.health ?? {
      ready: runtimeConfig.ready === true,
      provider: runtimeConfig.llmProvider,
      checks: {},
    };
    response.status(status.ready ? 200 : 503).json({
      ok: status.ready,
      status: status.ready ? 'ready' : 'not_ready',
      config: status,
    });
  });

  app.get('/api/images/proxy', rateLimit, async (request, response) => {
    const target = String(request.query.target ?? '');
    if (!/^https?:\/\//i.test(target)) {
      response.status(400).json({ error: 'invalid_image_target' });
      return;
    }

    try {
      const { buffer, contentType } = await withTimeout(
        services.fetchRemoteImage(target, runtimeConfig.timeouts.imageProxyMs, 3),
        runtimeConfig.timeouts.imageProxyMs,
        'image_proxy_timeout',
      );
      response.setHeader('Content-Type', contentType);
      response.setHeader('Cache-Control', 'public, max-age=21600');
      response.end(buffer);
    } catch (error) {
      sendFailure(response, logger, 'image-proxy', error);
    }
  });

  app.get('/api/images/source/:assetHash', async (request, response) => {
    try {
      const asset = await readSourceOriginalAsset(String(request.params.assetHash || ''));
      if (!asset) { response.status(404).json({ error: 'source_original_not_found' }); return; }
      response.setHeader('Content-Type', asset.contentType);
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      response.setHeader('ETag', `"${asset.assetHash}"`);
      response.end(asset.buffer);
    } catch { response.status(404).json({ error: 'source_original_not_found' }); }
  });

  app.get('/api/images/generated/:id', async (request, response) => {
    try {
      // Display is a local original read, never an unbudgeted remote retry.
      const asset = await services.readGeneratedImageAsset(String(request.params.id ?? ''), { localOnly: true });
      if (!asset) {
        response.status(404).json({ error: 'generated_image_not_found' });
        return;
      }
      response.setHeader('Content-Type', asset.contentType);
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      response.end(asset.buffer);
    } catch {
      response.status(404).json({ error: 'generated_image_not_found' });
    }
  });

  app.get('/api/images/level-pack/:slug/:filename', async (request, response) => {
    try {
      if (!services.readLevelPackImage) {
        response.status(404).json({ error: 'level_pack_image_not_found' });
        return;
      }
      const asset = await services.readLevelPackImage(
        String(request.params.slug ?? ''),
        String(request.params.filename ?? ''),
      );
      if (!asset) {
        response.status(404).json({ error: 'level_pack_image_not_found' });
        return;
      }
      response.setHeader('Content-Type', asset.contentType);
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      response.end(asset.buffer);
    } catch {
      response.status(404).json({ error: 'level_pack_image_not_found' });
    }
  });

  async function sendSceneImage(request, response) {
    const levelSlug = String(request.query.level ?? '');
    const pack = String(request.query.pack ?? '');
    const prompt = String(request.query.prompt ?? '');
    const key = String(request.query.key ?? prompt);
    const slot = Math.max(0, Math.min(2, Number(request.query.slot ?? request.query.variant ?? 0) || 0));

    try {
      const { buffer, contentType, sourceUrl } = await withTimeout(
        services.fetchSceneImage({ levelSlug, pack, prompt, key, slot }),
        runtimeConfig.timeouts.imageProxyMs,
        'scene_image_timeout',
      );
      response.setHeader('Cache-Control', 'public, max-age=21600');
      response.setHeader('Content-Type', contentType);
      response.setHeader('X-Backrooms-Image-Source', sourceUrl);
      response.end(buffer);
    } catch (error) {
      sendFailure(response, logger, 'scene-image', error);
    }
  }

  app.get('/api/images/scene', rateLimit, sendSceneImage);
  app.get('/api/images/thematic', rateLimit, sendSceneImage);

  app.post('/api/images/quick-scene', rateLimit, async (request, response) => {
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }

    const level = request.body.currentLevel;
    const scene = request.body.currentScene || {};
    if (!level?.slug) {
      response.status(400).json({ error: 'invalid_scene_payload', detail: '缺少 currentLevel。' });
      return;
    }

    const runId = String(request.body.runId || crypto.randomUUID());
    const turnCount = Number(request.body.turnCount ?? 0) || 0;
    const levelTurn = Number(request.body.levelTurn ?? 0) || 0;
    const actionText = String(request.body.actionText || scene.actionText || scene.statusText || '');
    const sceneKey = `quick:${runId}:${level.slug}:${turnCount}:${levelTurn}:${crypto
      .createHash('sha1')
      .update(actionText || scene.sceneTitle || level.slug)
      .digest('hex')
      .slice(0, 10)}`;

    const routeContext = createRouteAbortContext(request, response, 8000, 'quick_scene_images_timeout');
    try {
      // This abbreviated legacy route lacks the final body fields. A new
      // playable-text turn must use the full independent image pipeline.
      if (playableImageAuthority(request)) throw Object.assign(new Error('image_playable_story_requires_regenerate'), {
        code: 'IMAGE_PLAYABLE_STORY_REQUIRES_REGENERATE', retryable: false,
      });
      const sceneImages = await withTimeout(
        runSceneImageOperation(level, {
          sceneKey,
          sceneTitle: scene.sceneTitle || level.label || level.title,
          narrative: scene.narrative || '',
          sourceScope: scene.sourceScope,
          situation: scene.situation || '',
          prompts: [scene.imagePromptText, ...(scene.imagePrompts ?? [])].filter(Boolean),
          turnCount,
          levelTurn,
          actionText,
          entityBehavior: scene.entityBehavior,
          visualContinuity: scene.visualContinuity || request.body.visualContinuity,
          retainedSceneImages: scene.sceneImages,
          signal: routeContext.signal,
        }, services),
        8000,
        'quick_scene_images_timeout',
        () => routeContext.abort(new RouteTimeoutError('quick_scene_images_timeout')),
      );
      response.json({ sceneImages });
    } catch (error) {
      sendFailure(response, logger, 'quick-scene', error);
    } finally {
      routeContext.dispose();
    }
  });

  app.post('/api/images/regenerate-scene', rateLimit, async (request, response) => {
    response.set('Cache-Control', 'no-store');
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }

    if (!request.body.currentLevel?.slug || !isJsonObject(request.body.currentScene)) {
      response.status(400).json({ error: 'invalid_scene_payload', detail: '缺少 currentLevel 或 currentScene。' });
      return;
    }

    const routeContext = createRouteAbortContext(
      request,
      response,
      runtimeConfig.timeouts.storyRouteMs,
      'regenerate_scene_images_timeout',
    );
    try {
      const retained = playableImageAuthority(request);
      const level = retained?.level ?? request.body.currentLevel;
      const scene = retained?.scene ?? request.body.currentScene;
      const runId = retained?.runId ?? String(request.body.runId || crypto.randomUUID());
      const turnCount = retained?.turnCount ?? (Number(request.body.turnCount ?? 0) || 0);
      const levelTurn = retained?.levelTurn ?? (Number(request.body.levelTurn ?? 0) || 0);
      const sceneKey = sceneImageRequestKey(runId, level.slug, turnCount, levelTurn, scene);
      const generationAttempt = Math.max(0, Number(request.body.generationAttempt ?? 0) || 0);
      const sceneImages = await withTimeout(
        runSceneImageOperation(level, {
          runId,
          sceneKey,
          operationId: request.generationOperationId,
          readOnlyResult: request.get('X-Read-Only-Generation-Result') === '1',
          sceneTitle: scene.sceneTitle,
          narrative: scene.narrative,
          sourceScope: scene.sourceScope,
          situation: scene.situation,
          statusText: scene.statusText,
          transitionHint: scene.transitionHint,
          changed: scene.changed,
          primaryAnomaly: scene.primaryAnomaly,
          temporaryAnchor: scene.temporaryAnchor,
          entityBehavior: scene.entityBehavior,
          prompts: [scene.imagePromptText, ...(scene.imagePrompts ?? [])].filter(Boolean),
          turnCount,
          levelTurn,
          actionText: retained ? (scene.actionText || scene.statusText || '') : (request.body.actionText || scene.actionText || scene.statusText || ''),
          visualContinuity: scene.visualContinuity || (!retained ? request.body.visualContinuity : undefined),
          recentImageIdentities: Array.isArray(request.body.recentImageIdentities)
            ? request.body.recentImageIdentities.slice(-18)
            : [],
          previousLevelSlug: !retained && request.body.previousLevelSlug === level.slug ? level.slug : '',
          previousScene: !retained && request.body.previousLevelSlug === level.slug && isJsonObject(request.body.previousScene)
            ? request.body.previousScene : null,
          generationAttempt,
          forceGeneratedOnOpening: true,
          retainedSceneImages: scene.sceneImages,
          signal: routeContext.signal,
        }, services),
        runtimeConfig.timeouts.storyRouteMs,
        'regenerate_scene_images_timeout',
        () => routeContext.abort(new RouteTimeoutError('regenerate_scene_images_timeout')),
      );
      response.json({ sceneImages });
    } catch (error) {
      sendFailure(response, logger, 'regenerate-scene', error);
    } finally {
      routeContext.dispose();
    }
  });

  app.get('/api/session/start', rateLimit, async (request, response) => {
    const requestedLevel = typeof request.query.level === 'string' && LEVEL_SLUG_PATTERN.test(request.query.level.trim())
      ? request.query.level.trim().toLowerCase() : '';
    await retainedStoryJson(request, response, 'start', 'session-start', options => services.startRun(options), requestedLevel);
  });

  app.get('/api/session/start/stream', rateLimit, async (request, response) => {
    const requestedLevel = typeof request.query.level === 'string' && LEVEL_SLUG_PATTERN.test(request.query.level.trim())
      ? request.query.level.trim().toLowerCase() : '';
    await retainedStoryStream(request, response, 'start', 'session-start',
      (emit, options) => services.startRunStreaming(emit, options), requestedLevel);
  });

  // A lost finish event must not turn "read the saved draft" into another
  // generation. This endpoint is outside the budget admission middleware
  // and checks exactly the same operation and input binding as the writer.
  app.post('/api/story/reading', readingRateLimit, (request, response) => {
    response.set('Cache-Control', 'no-store');
    const operationId = request.get('X-Generation-Operation');
    const { kind, state, levelSlug = '' } = request.body ?? {};
    if (!operationId?.trim() || operationId.length > 128 || !['start', 'continue', 'transition'].includes(kind)
      || typeof levelSlug !== 'string' || levelSlug.length > 128 || (levelSlug && (kind !== 'start' || !LEVEL_SLUG_PATTERN.test(levelSlug)))
      || (kind !== 'start' && !isJsonObject(state))) return response.status(400).json({ error: 'invalid_story_reading_lookup' });
    const invalid = kind === 'continue' ? validateStoryContinuation(state) : kind === 'transition' ? validateStoryTransition(state) : null;
    if (invalid) return response.status(invalid.status).json(invalid);
    try {
      const reading = storyCompletions.readReading({ operationId, kind, input: storyCompletionInput(kind, { state, levelSlug }) });
      return reading ? response.json({ reading }) : response.status(204).end();
    } catch (error) { return sendFailure(response, logger, 'story-reading-lookup', error); }
  });

  app.post('/api/story/continue/stream', rateLimit, async (request, response) => {
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }
    const validationError = validateStoryContinuation(request.body);
    if (validationError) {
      response.status(validationError.status).json(validationError);
      return;
    }

    await retainedStoryStream(request, response, 'continue', 'story-continue',
      (emit, options) => services.continueStoryStreaming(request.body, emit, options));
  });

  app.post('/api/story/continue', rateLimit, async (request, response) => {
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }
    const validationError = validateStoryContinuation(request.body);
    if (validationError) {
      response.status(validationError.status).json(validationError);
      return;
    }

    await retainedStoryJson(request, response, 'continue', 'story-continue',
      options => services.continueStory(request.body, { ...options, skipImages: request.body.__skipImages === true }));
  });

  app.post('/api/story/transition/stream', rateLimit, async (request, response) => {
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }
    const validationError = validateStoryTransition(request.body);
    if (validationError) {
      response.status(validationError.status).json(validationError);
      return;
    }
    await retainedStoryStream(request, response, 'transition', 'story-transition',
      (emit, options) => services.enterPendingTransitionStreaming(request.body, emit, options));
  });

  app.post('/api/story/transition', rateLimit, async (request, response) => {
    if (!isJsonObject(request.body)) {
      response.status(400).json({ error: 'invalid_request_body', detail: '请求体必须是 JSON 对象。' });
      return;
    }
    const validationError = validateStoryTransition(request.body);
    if (validationError) {
      response.status(validationError.status).json(validationError);
      return;
    }
    await retainedStoryJson(request, response, 'transition', 'story-transition',
      options => services.enterPendingTransition(request.body, { ...options, skipImages: request.body.__skipImages === true }));
  });

  app.get('/api/library/levels', async (request, response) => {
    try {
      const list = services.listPrimarySourceLevels || defaultServices.listPrimarySourceLevels;
      response.json(await list({ q: String(request.query.q || '').slice(0, 80), offset: request.query.offset, limit: request.query.limit }));
    } catch (error) { sendFailure(response, logger, 'primary-source-list', error); }
  });

  app.get('/api/library/levels/:slug', async (request, response) => {
    const slug = String(request.params.slug || '');
    if (!/^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu.test(slug)) {
      response.status(400).json({ error: 'primary_source_id_invalid', detail: '层级档案地址无效。' }); return;
    }
    try {
      const get = services.getPrimarySourceLevel || defaultServices.getPrimarySourceLevel;
      const level = await get(slug);
      if (!level) { response.status(404).json({ error: 'primary_source_not_cached', detail: '本地尚未归档这份主来源资料，不以其他版本或生成文本替代。' }); return; }
      response.json({ level, readOnly: true, generationRequests: 0 });
    } catch (error) { sendFailure(response, logger, 'primary-source-detail', error); }
  });

  app.get('/api/library/dossiers', async (request, response) => {
    if (request.query.source && request.query.source !== 'fandom-zh') {
      response.status(400).json({ error: 'dossier_source_unknown', detail: '这份资料库尚未接入该来源。' }); return;
    }
    try {
      const list = services.listSourceDossiers || defaultServices.listSourceDossiers;
      response.json(await list({ q: String(request.query.q || '').slice(0, 80), kind: request.query.kind === 'related' ? 'related' : request.query.kind === 'level' ? 'level' : '',
        offset: request.query.offset, limit: request.query.limit }));
    } catch (error) { sendFailure(response, logger, 'dossier-list', error); }
  });

  app.get('/api/library/dossiers/:id', async (request, response) => {
    if (!/^[a-f0-9]{64}$/u.test(request.params.id)) {
      response.status(400).json({ error: 'dossier_id_invalid', detail: '档案地址无效。' }); return;
    }
    try {
      const get = services.getSourceDossier || defaultServices.getSourceDossier;
      const dossier = await get(request.params.id);
      if (!dossier) { response.status(404).json({ error: 'dossier_not_found', detail: '这份档案尚未入库。' }); return; }
      response.json({ dossier });
    } catch (error) { sendFailure(response, logger, 'dossier-detail', error); }
  });

  app.get('/api/world/compendium', async (_request, response) => {
    try {
      response.json(await services.getWorldCompendium());
    } catch (error) {
      sendFailure(response, logger, 'world-compendium', error);
    }
  });

  app.get('/api/levels/:slug', async (request, response) => {
    const slug = String(request.params.slug || '').trim();
    if (!slug) {
      response.status(400).json({ error: 'invalid_level_slug', detail: '缺少层级 slug。' });
      return;
    }

    const routeContext = createRouteAbortContext(request, response, 5000, 'level_fetch_timeout');
    try {
      const level = await services.getLevelData(slug, {
        forceRefresh: false,
        timeoutMs: 4500,
        retries: 1,
        fetchBranches: false,
        fetchSupplementary: false,
        preferWikidot: true,
        allowMiraheze: false,
        staleWhileRevalidate: true,
        signal: routeContext.signal,
      });
      response.json({ level });
    } catch (error) {
      sendFailure(response, logger, 'level-fetch', error);
    } finally {
      routeContext.dispose();
    }
  });

  if (serveWeb && existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((request, response, next) => {
      if (request.method !== 'GET' || request.path.startsWith('/api')) {
        next();
        return;
      }
      response.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((error, _request, response, next) => {
    if (!error) {
      next();
      return;
    }
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error.type === 'entity.parse.failed' || (error instanceof SyntaxError && 'body' in error)) {
      response.status(400).json({
        error: 'invalid_json_body',
        detail: '请求 JSON 解析失败，请检查是否为完整合法的 JSON。',
      });
      return;
    }
    if (error.type === 'entity.too.large') {
      response.status(413).json({ error: 'payload_too_large', detail: '请求体过大。' });
      return;
    }
    sendFailure(response, logger, 'express', error, 'internal');
  });

  return app;
}

// Importing createApp for an isolated probe must not even read the real
// player's accounting. Production persistence is instantiated only when the
// production server is actually requested. Tests may choose a temporary root.
export function createProductionApp({ runtimeConfig = config, services = defaultServices, serveWeb = true,
  logger = console, persistenceDirectory = path.resolve(__dirname, '../.cache'), newOperationLimits = WEB_BEST_DRAFT_LIMITS } = {}) {
  return createApp({ runtimeConfig, services, logger, serveWeb, newOperationLimits, loadedRuntime:runtimeSourceId(), playableTextEnabled: true,
    generationLedger: createGenerationLedger(path.join(persistenceDirectory, 'generation-ledger.json')),
    storyCompletionStore: createStoryCompletionStore({ directory: path.join(persistenceDirectory, 'story-completions') }) });
}

export function startServer({
  app: injectedApp,
  serveWeb = true,
  runtimeConfig = config,
  services = defaultServices,
  logger = console,
} = {}) {
  if (!injectedApp && serveWeb && !checkWebRelease().ready) throw Error('网页版本未校验或已过期。请用 npm start 自动重建后启动。');
  const serverApp = injectedApp ?? createProductionApp({ runtimeConfig, services, logger, serveWeb });
  const sockets = new Set();
  let shuttingDown = false;
  const server = serverApp.listen(runtimeConfig.port, () => {
    logger.log?.(`Backrooms server listening on http://localhost:${runtimeConfig.port}`);
    Promise.resolve()
      .then(() => services.warmStoryRuntime())
      .catch((error) => logFailure(logger, 'warm-story-runtime', error));
    Promise.resolve()
      .then(() => services.warmImageRuntime?.())
      .catch((error) => logFailure(logger, 'warm-image-runtime', error));
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log?.(`[shutdown] ${signal} received; draining connections.`);

    const forceTimer = setTimeout(() => {
      logger.error?.(`[shutdown] timed out after ${runtimeConfig.timeouts.shutdownMs}ms; closing remaining sockets.`);
      for (const socket of sockets) socket.destroy();
    }, runtimeConfig.timeouts.shutdownMs);
    forceTimer.unref?.();

    server.close((error) => {
      clearTimeout(forceTimer);
      if (error) {
        process.exitCode = 1;
        logFailure(logger, 'shutdown', error);
        return;
      }
      logger.log?.('[shutdown] server stopped.');
    });
    server.closeIdleConnections?.();
  }

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) startServer({ serveWeb: !process.argv.includes('--dev-api-only') });
