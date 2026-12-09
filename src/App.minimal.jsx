import { useEffect, useMemo, useRef, useState } from 'react';
import DossierBrowser from './DossierBrowser.jsx';
import { readSourceLevelIntro } from './level-intro.js';
import { displayLevelTitle } from './level-title.js';
import { LEVEL_INTRO_VERSION, SCENE_TEXT_CONTRACT_VERSION, SCENE_IMAGE_CONTRACT_VERSION, hasCurrentImageCertificates, sceneImageOperationId } from './content-contract.js';
import { prepareSceneImageUpgrade, persistSceneImageUpgrade } from './image-upgrade.js';
import LevelIntro from './LevelIntro.jsx';
import { readWithIdleTimeout, waitForRetry } from './async-control.js';
import { applyTurn, clearSave, hasScenePublicationText, loadSave, resolvePendingTransition, storeLevelStay, storeSave } from './gameState.js';
import { layoutNarrativeImages, readSourceImageCredit } from './image-credit.js';
import { prepareTurnCommit, prepareTransitionCommit, assertOpeningCandidate, verifyTurnPublicationText, requestCandidateImages, IMAGE_RESPONSE_TRANSPORT_LIMIT_MS,
  createPendingTransitionEntry, loadPendingTransitionEntry, storePendingTransitionEntry,
  removePendingTransitionEntry, pendingTransitionEntryMatches } from './turn-commit.js';
import { clearGenerationHold, closedGenerationMessage, generationHoldForError, loadGenerationHold,
  repeatsOperationError, storeGenerationHold } from './operation-errors.js';
import { EXISTING_GENERATION_HEADERS, READ_ONLY_GENERATION_HEADERS, readOperationStatus } from './operation-status.js';
import { createPendingAction, loadPendingAction, storePendingAction, removePendingAction, pendingActionMatches } from './pending-action.js';
import { createPendingGeneration, loadPendingGeneration, storePendingGeneration,
  removePendingGeneration, pendingGenerationMatches, pinPendingOpeningLevel, replacePendingOpening } from './pending-generation.js';
import { fetchRetainedStoryReading, loadStoryReading, readStoryReading, storeStoryReading } from './story-reading.js';

// 开局和行动正文只在 SSE 会话内有界修订，不由客户端重置预算；用户离开、
// 重新开始或关闭页面时仍会通过 AbortController 立即取消。
const START_REQUEST_TIMEOUT_MS = 0;
const ACTION_REQUEST_TIMEOUT_MS = 0;
const LEVEL_INTRO_TIMEOUT_MS = 15000;
// 服务端按三个镜头槽位保存已通过质量门的结果，后续请求只补缺。
// 自动尝试仍有预算上限，防止上游长期异常时无限消耗请求。
const IMAGE_AUTO_RETRY_LIMIT = 5;
// 创作修订由服务端统一执行；客户端不得重开一整组创作预算。
const MODEL_QUALITY_RETRY_LIMIT = 0;
const MODEL_QUALITY_RETRY_DELAY_MS = 1200;

function createTimedRequest(timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  return {
    controller,
    timeoutId,
    didTimeOut: () => timedOut,
  };
}

function clearTimedRequest(request) {
  if (request?.timeoutId != null) {
    window.clearTimeout(request.timeoutId);
  }
}

function isRetryableModelGenerationError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /(?:生成内容未通过质量校验|quality_check_failed|scene_quality_failed|non-JSON content|服务返回了非 JSON 响应)/iu.test(message);
}

function waitForModelRetry(signal) {
  return waitForRetry(MODEL_QUALITY_RETRY_DELAY_MS, signal);
}

function resolveImageUrl(url) {
  try {
    return new URL(String(url ?? ''), window.location.origin).toString();
  } catch {
    return String(url ?? '');
  }
}

function appendImageRefreshToken(url, token) {
  const value = String(url ?? '').trim();
  const marker = String(token ?? '').trim();
  if (!value || !marker || /^data:/i.test(value)) {
    return value;
  }
  return `${value}${value.includes('?') ? '&' : '?'}sceneRefresh=${encodeURIComponent(marker)}`;
}

function isGeneratedSceneImage(image = {}) {
  const url = String(image?.url ?? '');
  // generated（动态生成）和 level_pack（基础图库）都是有效的真实图片，无需重新生成
  return (
    image?.source === 'generated' ||
    image?.source === 'level_pack' ||
    /^\/api\/images\/(?:generated|level-pack)\//i.test(url)
  );
}

function sceneImageIdentity(image = {}) {
  return String(image?.rawUrl ?? image?.url ?? image?.id ?? '').trim();
}

function stableTextHash(value = '') {
  let hash = 2166136261;
  const text = String(value ?? '');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function buildImageSceneKey(save) {
  if (!save) return '';
  const scene = save.currentScene ?? {};
  const finalText = [
    scene.narrative,
    scene.situation,
    scene.statusText,
    scene.transitionHint,
    ...(Array.isArray(scene.changed) ? scene.changed : []),
  ].filter(Boolean).join('|');
  const visualFacts = [
    scene.primaryAnomaly,
    scene.temporaryAnchor,
    scene.imagePromptText,
    ...(Array.isArray(scene.imagePrompts) ? scene.imagePrompts : []),
  ].filter(Boolean).join('|');
  return [
    save.runId,
    save.currentLevel?.slug,
    save.turnCount ?? 0,
    save.levelTurn ?? 0,
    `text-${stableTextHash(finalText)}`,
    `facts-${stableTextHash(visualFacts)}`,
  ].join('|');
}

function isPlaceholderOrScenePoolImage(image = {}) {
  const url = String(image?.url ?? '');
  const caption = String(image?.caption ?? '');
  return (
    image?.source === 'placeholder' ||
    (/^data:image\/svg/i.test(url) && /场景(?:补位|占位)/u.test(caption)) ||
    /\/api\/images\/(?:scene|thematic)\?/i.test(url)
  );
}

function needsSceneImageRegeneration(save) {
  const scene = save?.currentScene;
  const level = save?.currentLevel;
  if (!scene || !level?.slug) {
    return false;
  }
  const images = Array.isArray(scene.sceneImages) ? scene.sceneImages : [];
  return (
    !hasCurrentImageCertificates(images, save.currentScene)
    || images.length < 3
    || images.some(isPlaceholderOrScenePoolImage)
  );
}

function isLegacyShortTextSave(save) {
  const narrative = String(save?.currentScene?.narrative ?? '').trim();
  return narrative.length > 0 && narrative.length < 500;
}

function isIncompleteSceneSave(save) {
  const scene = save?.currentScene;
  if (!scene) {
    return false;
  }
  const narrative = String(scene.narrative ?? '').trim();
  const actions = Array.isArray(scene.suggestedActions) ? scene.suggestedActions.filter(Boolean) : [];
  return narrative.length === 0 || actions.length === 0;
}

function isLegacyTextContractSave(save) {
  const scene = save?.currentScene;
  const narrative = String(scene?.narrative ?? '');
  if (!narrative) return false;
  return Number(scene?.textContractVersion ?? 0) < SCENE_TEXT_CONTRACT_VERSION
    || /(?:程序(?:给出|提供|要求|允许|禁止)|系统提示|编辑指令|候选行动.{0,12}(?:界面|正文)|只输出.{0,12}JSON)/u.test(narrative);
}

function isArchiveNoiseText(text = '') {
  return /(?:后室英文维基开始使用层级等级|全面替代此组件|component:level-class|component:old-level-class|环境危害分级|请译者自行甄别|^fig\s*\*?\d+|^图\s*\d+|^图片\s*\d+|^图注[:：]|各式各样的拟植物和它们的幼体|^Level\s+[A-Z0-9.\-]+\s*是后室[^。]{0,30}第[^。]{0,20}层|^Level\s+[A-Z0-9.\-]+\s*于\d{4}年\d{1,2}月\d{1,2}日被首次确认|入口|进入方式|传送至此处|传送至本层|有可能切入|可能切入|在[^。]{0,48}中切入|出口|离开方式|通往其他层级|返回此处|发现日志|开始记录|记录结束|摄像机|档案管理员|编辑内容被标注|信息或许已过时)/iu.test(
    String(text ?? ''),
  );
}

function cleanLevelSummary(...sources) {
  const cleaned = sources
    .flatMap((source) => (Array.isArray(source) ? source : typeof source === 'string' ? [source] : []))
    .map((item) => {
      // 支持 block 对象（{type, content}）和纯字符串
      const text = typeof item === 'object' && item?.content ? item.content : String(item ?? '');
      return text
        .replace(/(?<=[\p{Script=Han}”」』)])\d{1,2}(?=[，。！？；：])/gu, '')
        .replace(/(?<=[\p{Script=Han}”」』)])\d{1,2}(?=(?:其|该|此|这|并|而|但|同时|通常|其中))/gu, '')
        .replace(/是一处广袤无垠的公园\d*其为/gu, '是一处')
        .replace(/是一处其为/gu, '是一处')
        .replace(/是一个其为/gu, '是一个')
        .replace(/\s+/g, ' ')
        .trim();
    })
    .filter(Boolean);

  const lines = [...new Set(
    cleaned.flatMap((line) => line.match(/[^。！？]+[。！？]?/gu) ?? [line]),
  )].filter((line) => line.length >= 24 && !isArchiveNoiseText(line));

  const categories = [
    /(?:(?:(?:该|此|本)?(?:层级|空间|区域)|Level\s+[A-Z0-9.\-]+)[^。！？]{0,36}由.{0,60}(?:构成|组成|相连而成)|(?:是|为|呈现为|表现为).{0,60}(?:空间|区域|房间|走廊|阳台|岛屿|海洋|建筑体|节点)|构成了?.{0,24}主体|(?:占地)?面积.{0,16}(?:平方米|无限)|层高约?\d|无限延伸)/u,
    /(?:材质|瓷砖|方砖|填缝|墙面|地面|扶手|栏杆|日光灯|荧光灯|光源|颜色|海水|乌云|天幕)/u,
    /(?:(?:涟漪|回声|声音|几何|方向|方位|重力|时间流逝|光线|温度|路径|空间)[^。！？]{0,50}(?:异常|失真|错位|改变|失效|不规则|不可预测|没有明显|不再|重复)|无法找到[^。！？]{0,20}原因|坚不可摧)/u,
    /(?:实体|危险|生物|流浪者|殖民地|前哨站|基地)/u,
    /(?:入口|出口|通道|进入|离开|切出)/u,
  ];

  const selected = [];
  for (const pattern of categories) {
    const line = lines.find((candidate) => !selected.includes(candidate) && pattern.test(candidate));
    if (line) selected.push(line);
  }

  for (const line of lines) {
    if (selected.length >= 8) break;
    if (!selected.includes(line)) selected.push(line);
  }

  return selected.slice(0, 8);
}

function isPlayableSave(save) {
  const scene = save?.currentScene;
  return Boolean(
    save?.runId &&
    save?.currentLevel?.slug &&
    scene &&
    String(scene.narrative ?? '').trim() &&
    Array.isArray(scene.suggestedActions) &&
    scene.suggestedActions.some(Boolean),
  );
}

async function parseJsonSafely(response) {
  const raw = await response.text();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch {
    if (response.ok) {
      throw new Error('服务返回了非 JSON 响应');
    }
    throw new Error('服务响应不完整，请重试');
  }
}

const SSE_IDLE_TIMEOUT_MS = 90000;

async function consumeSseStream(response, onEvent) {
  if (!response.ok) {
    const payload = await parseJsonSafely(response).catch(() => ({}));
    throw Object.assign(new Error(payload?.detail || payload?.error || `服务返回 ${response.status}`), { retryable: payload?.retryable, code: payload?.error, budget: payload?.budget, budgetKind: payload?.budgetKind });
  }
  if (!response.body) {
    throw new Error('服务未返回可读取的数据流');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminalEvent = '';

  async function dispatchChunk(rawChunk) {
    const chunk = rawChunk.trim();
    if (!chunk || chunk.split(/\r?\n/).every((line) => line.startsWith(':'))) {
      return;
    }

    let event = 'message';
    const dataLines = [];
    for (const line of rawChunk.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) {
        continue;
      }
      const separator = line.indexOf(':');
      if (separator === -1) {
        throw new Error('服务返回了畸形的事件流');
      }
      const field = line.slice(0, separator);
      const value = line.slice(separator + 1).replace(/^ /, '');
      if (field === 'event') {
        event = value.trim() || 'message';
      } else if (field === 'data') {
        dataLines.push(value);
      } else if (!['id', 'retry'].includes(field)) {
        throw new Error(`服务返回了无法识别的事件字段：${field || '空字段'}`);
      }
    }

    if (dataLines.length === 0) {
      throw new Error(`事件 ${event} 缺少数据`);
    }
    if (terminalEvent) {
      throw new Error(`事件流在 ${terminalEvent} 后仍返回了额外数据`);
    }

    let data;
    try {
      data = JSON.parse(dataLines.join('\n'));
    } catch {
      throw new Error(`事件 ${event} 的数据格式无效`);
    }

    if (event === 'complete' || event === 'error') {
      terminalEvent = event;
    }
    await onEvent(event, data);

    if (event === 'error') {
      throw Object.assign(new Error(data?.detail || data?.message || data?.error || '服务返回了未知错误'), { retryable: data?.retryable, code: data?.error, budget: data?.budget, budgetKind: data?.budgetKind });
    }
  }

  try {
    while (true) {
      const { done, value } = await readWithIdleTimeout(reader, SSE_IDLE_TIMEOUT_MS);
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.match(/\r?\n\r?\n/);
      while (boundary) {
        const boundaryIndex = boundary.index;
        const chunk = buffer.slice(0, boundaryIndex);
        buffer = buffer.slice(boundaryIndex + boundary[0].length);
        await dispatchChunk(chunk);
        boundary = buffer.match(/\r?\n\r?\n/);
      }
    }

    if (buffer.trim()) {
      await dispatchChunk(buffer);
    }
    if (!terminalEvent) {
      throw new Error('事件流提前结束，未收到完成或错误事件');
    }
    return terminalEvent;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function ParagraphBlock({ text, className = '' }) {
  const paragraphs = String(text ?? '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <div className={className}>
      {paragraphs.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
    </div>
  );
}

function ImageTile({ image, refreshToken = '', priority = false, onFailure }) {
  const credit = readSourceImageCredit(image);
  const sourceUrls = [image.url, ...(Array.isArray(image.fallbackUrls) ? image.fallbackUrls : [])]
    .filter(Boolean)
    .map((url) => String(url));
  const sourceUrlsKey = JSON.stringify(sourceUrls);
  const candidates = useMemo(() => {
    return [...new Set(sourceUrls)].map((url) => appendImageRefreshToken(resolveImageUrl(url), refreshToken));
  }, [sourceUrlsKey, refreshToken]);
  const resolvedSrc = candidates[0] || '';
  const [failed, setFailed] = useState(false);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const primarySrc = candidates[0] || resolvedSrc;
  const inlineFallbackIndex = candidates.findIndex((url, index) => index > 0 && /^data:image\//i.test(url));
  const shouldPreloadPrimary =
    inlineFallbackIndex > 0 && /\/api\/images\/(?:scene|thematic)\?/i.test(primarySrc);

  useEffect(() => {
    setFailed(false);
    if (shouldPreloadPrimary) {
      setCandidateIndex(inlineFallbackIndex);
      let cancelled = false;
      const preload = new Image();
      preload.onload = () => {
        if (!cancelled) {
          setCandidateIndex(0);
        }
      };
      preload.src = primarySrc;
      return () => {
        cancelled = true;
      };
    }
    setCandidateIndex(0);
    return undefined;
  }, [candidates, inlineFallbackIndex, primarySrc, shouldPreloadPrimary]);

  const activeSrc = candidates[candidateIndex] || resolvedSrc;

  return (
    <figure className="image-tile">
      {failed ? (
        <div className="image-fallback">
          <span>图片加载失败</span>
        </div>
      ) : (
        <img
          src={activeSrc}
          alt={image.caption}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          onError={() => {
            if (candidateIndex + 1 < candidates.length) {
              setCandidateIndex(candidateIndex + 1);
            } else {
              setFailed(true);
              onFailure?.();
            }
          }}
        />
      )}
      {credit && (
        <figcaption className="image-credit">
          {credit.creatorLink ? <a href={credit.creatorLink} target="_blank" rel="noreferrer">{credit.creator}</a> : credit.creator}
          {credit.workPage && <>{' · '}<a href={credit.workPage} target="_blank" rel="noreferrer">{credit.workTitle}</a></>}
          {' · '}<a href={credit.sourcePage} target="_blank" rel="noreferrer">{credit.workPage?'层级出处':'原图来源'}</a>
          {' · '}<a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a>
          {credit.modifications ? ` · ${credit.modifications}` : ''}
        </figcaption>
      )}
    </figure>
  );
}

function NarrativeWithImages({
  text,
  images = [],
  turnCount = 0,
  imageRefreshToken = '',
  onFailure,
}) {
  const paragraphs = layoutNarrativeImages(text, images);
  return (
    <div className="narrative-text">
      {paragraphs.map(({ text: paragraph, imageIndices }, paragraphIndex) => (
        <div className="narrative-paragraph-group" key={`${turnCount}-${paragraphIndex}`}>
          <p>{paragraph}</p>
          {imageIndices.map(imageIndex => (
            <div className="narrative-inline-image" key={imageIndex}>
              <ImageTile image={images[imageIndex]} refreshToken={`${turnCount}-${imageIndex}-${imageRefreshToken}`}
                priority={imageIndex === 0} onFailure={onFailure} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const contentRefusalNotice = hold => hold?.code === 'image_generation_content_blocked'
  ? '图片服务的内容审核已拦截本次配图；只可找回已验收的原图，不会再次生图。'
  : hold?.code === 'image_review_presence_pending'
    ? '有候选原图尚未完成门窗或镜面复核，整组图片暂不显示。正文和原进度已保留。' : '';
const readingHold = Object.freeze({ stage: 'closed', code: 'story_reading_available' });

function readTerminalReading(data, request, kind, levelSlug) {
  if (!data || !Object.hasOwn(data, 'reading')) return null;
  const value = Object.keys(data).length === 1
    ? readStoryReading(data.reading, { operationId: request.operationId, kind, levelSlug }) : null;
  if (!value) throw new Error('本轮可读结果与请求身份不一致；未替换原进度。');
  return value;
}

function pendingTextReading(scene, level) {
  if (!hasScenePublicationText(scene, { levelSlug: level?.slug }) || !scene.narrative?.trim()) return null;
  return { mode: 'pending-images', narrative: scene.narrative, level,
    reason: hasCurrentImageCertificates(scene.sceneImages, scene)
      ? '正文已完成，存档尚未提交。' : '正文已完成；三张配图还未全部通过，存档暂不切换。', references: [] };
}

function StoryReadingView({ reading }) {
  // A legacy failed operation cannot become a new committed game turn or
  // reopen its allowance. New usable prose goes through the scene path.
  if (!reading || reading.mode === 'best-draft') return null;
  const title = reading.mode === 'pending-images' ? '本轮正文' : '本轮资料';
  return <section className="story-reading" aria-label={title}>
    <h2>{reading.level?.title ? `${displayLevelTitle(reading.level)} · ` : ''}{title}</h2>
    <p className="story-reading-status">{reading.reason}
      {Number.isInteger(reading.attempts) && reading.attempts > 0 ? ` 本轮实际发出 ${reading.attempts} 次文字请求（含复核）。` : ''}</p>
    {reading.narrative && reading.narrative.split(/\n\s*\n+/u).filter(Boolean).map((part, index) => <p key={index}>{part}</p>)}
    {!reading.narrative && reading.references.map(({ label, text }, index) => <p key={index}><strong>{label}：</strong>{text}</p>)}
    {!reading.narrative && reading.sourceUrl && <a href={reading.sourceUrl} target="_blank" rel="noreferrer">查看原始层级资料</a>}
  </section>;
}

function OpeningNotice({ opening, busy, loading, loadingHint, failure, onResume, original = false }) {
  if (!opening && !busy && !failure) return null;
  const closed = opening?.outdated || opening?.closed;
  const stopped = opening?.outdated ? '旧版候选正文已留存，不能作为新版结果提交。'
    : opening?.hold?.code === 'quality_check_failed' ? '新开局正文未通过检查，本次没有进入配图。'
      : opening?.closed ? closedGenerationMessage(opening.hold) : '';
  const detail = busy ? loadingHint || '正在准备新开局…'
    : failure || (closed ? stopped : opening?.readOnly
      ? contentRefusalNotice(opening.hold) || `已停止继续生成；${opening.hasBody ? '正文已保留，只可找回已验收的原图。' : '只可找回原来已完成的结果。'}`
      : opening?.ready ? '图文已齐，等待写入存档。' : opening?.hasBody ? '正文已保留，三图尚待完成。'
        : '本次开局尚未完成，可继续同一请求。');
  return <section className="opening-notice" aria-label="新开局进度">
    {opening?.title && <p>新开局候选：{displayLevelTitle(opening)}</p>}
    <p role={!busy && (failure || closed) ? 'alert' : 'status'}>{detail}</p>
    {closed && !busy && <p>这次已结束。如要开启新一局，请重新随机开始。</p>}
    {original && (busy || opening) && <p>{busy ? '正文与三张图都通过后才会切换存档。' : '原存档未替换，可以继续原来的探索。'}</p>}
    {original && opening && !closed && !busy && onResume && <button type="button" className="inline-retry-button" onClick={onResume} disabled={loading}>
      {opening.readOnly ? '找回已验收的开局' : '继续完成本次开局'}
    </button>}
  </section>;
}

function IntroView({ hasSave, onContinue, onStart, onRestart, opening, openingReading, loading, loadingHint, openingError, error }) {
  const [showOpening, setShowOpening] = useState(false);
  const closed = opening?.outdated || opening?.closed;
  return (
    <main className="intro-view" aria-busy={loading}>
      <div className="intro-content">
        <h1>后室探索</h1>
        <p>一个纯粹的文字冒险游戏</p>
        <div className="home-actions" aria-label="游戏菜单">
          {hasSave && <button type="button" className="start-button" onClick={onContinue} disabled={loading}>继续游戏</button>}
          <button type="button" className={hasSave ? 'start-button home-secondary' : 'start-button'}
            onClick={() => { setShowOpening(true); onRestart(); }} disabled={loading}>
            {loading ? '正在准备新开局…' : '开始新游戏'}
          </button>
          {opening && !closed && !loading && <button type="button" className="inline-retry-button"
            onClick={() => { setShowOpening(true); onStart(); }}>
            {opening.readOnly ? '找回已验收的开局' : '继续完成本次开局'}
          </button>}
        </div>
        {(showOpening || loading) && <>
          <OpeningNotice opening={opening} busy={loading} loading={loading} loadingHint={loadingHint} failure={openingError} original={hasSave} />
          <StoryReadingView reading={openingReading} />
        </>}
        <div className="intro-dossier-entry"><DossierBrowser /></div>
        {!loading && error && <div className="error-message" role="alert">{error}</div>}
      </div>
    </main>
  );
}

function GameView({
  save,
  compatibilityNotice,
  pendingActionNotice,
  hasPendingAction,
  actionHold,
  transitionHold,
  opening,
  openingReading,
  turnReading,
  openingBusy,
  openingError,
  onResumeOpening,
  onDiscardPendingAction,
  canStayInLevel,
  onStayInLevel,
  loading,
  loadingHint,
  error,
  archivedIntro,
  levelIntroError,
  levelIntroLoading,
  imageError,
  imageLoading,
  imageRetryStopped,
  imageSavePending,
  imageRefreshToken,
  actionInput,
  onActionInput,
  onSubmitAction,
  onQuickAction,
  onRestart,
  onHome,
  onRetryLevelIntro,
  onRetryImages,
  onImageFailure,
}) {
  const latestScene = save.currentScene;
  const level = save.currentLevel || {};
  const isTransitionScene = latestScene.sceneType === 'transition';
  const awaitingEntry = Boolean(save.pendingTransition?.toLevel?.slug);
  const mainHold = awaitingEntry ? transitionHold : actionHold;
  const submitClosed = mainHold?.stage === 'closed';
  const transitionHint = save.pendingTransition?.transitionHint || (isTransitionScene ? latestScene.transitionHint : '');
  const rawSceneImages = Array.isArray(latestScene.sceneImages) ? latestScene.sceneImages : [];
  const usableSceneImages = rawSceneImages.filter((image) => !isPlaceholderOrScenePoolImage(image));
  const sceneImages = usableSceneImages;
  const primaryImage = sceneImages[0];
  const repeatedImageError = repeatsOperationError(error, imageError);
  const imageStatusText =
    imageError ||
    (imageLoading
      ? '正在核对并准备场景图片…'
      : !primaryImage
        ? '场景图片尚未生成，先显示正文。'
        : '');
  const quoteText = typeof latestScene.impressionQuote === 'string'
    ? latestScene.impressionQuote
    : latestScene.impressionQuote?.text;
  const quoteAuthor = typeof latestScene.impressionQuote === 'string'
    ? ''
    : latestScene.impressionQuote?.author;

  function handleActionKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.nativeEvent?.isComposing) {
        return;
      }
      event.preventDefault();
      if (!loading && !submitClosed) {
        onSubmitAction();
      }
    }
  }

  function handleActionSubmit(event) {
    event.preventDefault();
    if (!loading && !submitClosed) {
      onSubmitAction();
    }
  }

  return (
    <main className="game-view" aria-busy={loading}>
      <header className="level-header">
        <h1 className="level-title">{displayLevelTitle(level)}</h1>
        <div className="window-actions">
          <DossierBrowser currentTitle={displayLevelTitle(level)} />
          <button type="button" className="restart-button" onClick={onHome} disabled={loading || imageLoading}>返回主页</button>
          <button type="button" className="restart-button" onClick={onRestart} disabled={loading}>
            {openingBusy ? '正在准备新开局…' : opening ? '放弃候选并重新开始' : '重新开始'}
          </button>
        </div>
      </header>

      <OpeningNotice opening={opening} busy={openingBusy} loading={loading} loadingHint={loadingHint}
        failure={openingError} onResume={onResumeOpening} original />
      <StoryReadingView reading={openingReading} />
      <StoryReadingView reading={turnReading} />

      {!isTransitionScene && <LevelIntro level={archivedIntro || level} loading={levelIntroLoading} error={levelIntroError} onRetry={onRetryLevelIntro} />}

      {quoteText && (
        <blockquote className="level-quote">
          <p>"{quoteText}"</p>
          {quoteAuthor && <cite>— {quoteAuthor}</cite>}
        </blockquote>
      )}

      <div className="narrative-section">
        {(openingReading || turnReading) && <p className="save-compatibility-notice">原存档场景</p>}
        <NarrativeWithImages
          text={latestScene.narrative}
          images={sceneImages}
          turnCount={save.turnCount}
          imageRefreshToken={imageRefreshToken}
          onFailure={onImageFailure}
        />
      </div>

      {transitionHint && (
        <section className="transition-bridge" aria-label="层级过渡">
          <h2>层级过渡</h2>
          <ParagraphBlock text={transitionHint} />
        </section>
      )}

      <div className="action-section">
        {!awaitingEntry && Array.isArray(latestScene.suggestedActions) && latestScene.suggestedActions.length > 0 && (
          <div className="suggested-actions">
            {latestScene.suggestedActions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="action-chip"
                onClick={() => onQuickAction(suggestion)}
                disabled={loading || hasPendingAction}
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}

        <form className="action-form" onSubmit={handleActionSubmit}>
          {!awaitingEntry && <>
            <label htmlFor="action-input">你准备做什么？</label>
            <textarea
              id="action-input"
              value={actionInput}
              onChange={(event) => onActionInput(event.target.value)}
              onKeyDown={handleActionKeyDown}
              placeholder="输入你的行动..."
              rows={3}
              disabled={loading || hasPendingAction}
            />
          </>}
          <div className="action-controls">
            <button type="submit" className="primary-button" disabled={loading || submitClosed}>
              {loading ? '推演中...' : submitClosed ? '本次请求已停止' : awaitingEntry
                ? mainHold?.stage === 'read-only' ? '找回已验收的下一层' : '进入下一层'
                : mainHold?.stage === 'read-only' ? '找回已验收的行动' : hasPendingAction ? '继续完成本次行动' : '确定'}
            </button>
            {hasPendingAction && !loading && <button type="button" className="inline-retry-button" onClick={onDiscardPendingAction}>放弃本次行动，保留原进度</button>}
            {awaitingEntry && canStayInLevel && !loading && <button type="button" className="inline-retry-button" onClick={onStayInLevel}>留在本层</button>}
          </div>
        </form>

        {loading && !openingBusy && (
          <div className="action-loading" role="status" aria-live="polite">
            <div className="loading-dot" />
            <span>{loadingHint || '正在推演文字并生成匹配的场景图'}</span>
          </div>
        )}

        {compatibilityNotice && <p className="save-compatibility-notice" role="status">{compatibilityNotice}</p>}
        {pendingActionNotice && <p className="save-compatibility-notice" role="status">{pendingActionNotice}</p>}
        {awaitingEntry && transitionHold && <p className="save-compatibility-notice" role="status">
          {submitClosed ? closedGenerationMessage(transitionHold) : contentRefusalNotice(transitionHold) || '目标层已停止继续生成，只可找回已验收的结果；当前仍显示原层。'}
        </p>}
        {error && <div className="error-message" role="alert">{error}</div>}
      </div>

      {imageStatusText && (
        <div className={`image-operation ${imageError ? 'is-error' : ''}`} role={imageError && !repeatedImageError ? 'alert' : 'status'}>
          {!repeatedImageError && <span>{imageStatusText}</span>}
          {imageError && !imageRetryStopped && (
            <button type="button" className="inline-retry-button" onClick={onRetryImages} disabled={imageLoading || loading}>
              {imageLoading || loading ? '稍候…' : imageSavePending ? '重试保存' : '重试图片'}
            </button>
          )}
        </div>
      )}
    </main>
  );
}

function GameApp() {
  const [view, setView] = useState('intro');
  const [save, setSave] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [pendingActionPersisted, setPendingActionPersisted] = useState(true);
  const pendingActionRef = useRef(null);
  const [pendingStart, setPendingStart] = useState(null);
  const pendingStartRef = useRef(null);
  const [pendingActionRequest, setPendingActionRequest] = useState(null);
  const pendingActionRequestRef = useRef(null);
  const pendingTransitionEntryRef = useRef(null);
  const [pendingTransitionOperationId, setPendingTransitionOperationId] = useState('');
  const [operationHolds, setOperationHolds] = useState({});
  const [readings, setReadings] = useState({});
  const [loading, setLoading] = useState(false);
  const [loadingHint, setLoadingHint] = useState('');
  const [openingError, setOpeningError] = useState('');
  const [error, setError] = useState('');
  const [levelIntroError, setLevelIntroError] = useState('');
  const [levelIntroLoading, setLevelIntroLoading] = useState(false);
  const [archivedIntro, setArchivedIntro] = useState(null);
  const [levelIntroRetryToken, setLevelIntroRetryToken] = useState(0);
  const [imageError, setImageError] = useState('');
  const [imageLoading, setImageLoading] = useState(false);
  const [stoppedImageKey, setStoppedImageKey] = useState('');
  const [imageRetryToken, setImageRetryToken] = useState(0);
  const [actionInput, setActionInput] = useState('');
  const submittingRef = useRef(false);
  const actionDraftRef = useRef('');
  const imageGenerationAttemptsRef = useRef(new Set());
  const imageRetryCountsRef = useRef(new Map());
  const mainRequestRef = useRef(null);
  const imageRequestRef = useRef(null);
  const pendingImageWrite = useRef(null);
  const latestImageSave = useRef(save);
  latestImageSave.current = save;
  const levelIntroRequestRef = useRef(null);
  const manualImageRetryRef = useRef('');
  const requestSequenceRef = useRef(0);
  const mountedRef = useRef(false);

  function abortRequestRef(requestRef) {
    const request = requestRef.current;
    if (!request) {
      return;
    }
    requestRef.current = null;
    clearTimedRequest(request);
    request.controller.abort();
  }

  function abortMainRequest() {
    abortRequestRef(mainRequestRef);
    submittingRef.current = false;
    actionDraftRef.current = '';
  }

  function abortSupportingRequests() {
    abortRequestRef(imageRequestRef);
    // Archive data has its own identity and cleanup. A failed or same-level
    // game operation must not leave this independent panel waiting forever.
  }

  function beginMainRequest(kind, timeoutMs, operationId) {
    abortMainRequest();
    const timedRequest = createTimedRequest(timeoutMs);
    const request = {
      ...timedRequest,
      id: ++requestSequenceRef.current,
      operationId: operationId || crypto.randomUUID(),
      kind,
    };
    mainRequestRef.current = request;
    return request;
  }

  function isActiveMainRequest(request) {
    return mountedRef.current && mainRequestRef.current?.id === request.id;
  }

  function finishMainRequest(request) {
    if (mainRequestRef.current?.id !== request.id) {
      return false;
    }
    mainRequestRef.current = null;
    clearTimedRequest(request);
    request.controller.abort();
    return true;
  }

  const operationHold = (operationId) => {
    if (!operationId) return null;
    const persisted = loadGenerationHold(operationId);
    return persisted?.stage === 'closed' ? persisted : (Object.hasOwn(operationHolds, operationId) ? operationHolds[operationId] : persisted);
  };

  function retainReading(reading) {
    setReadings(previous => ({ ...previous, [reading.kind]: reading }));
    // If storage is unavailable, display now and let an original-only
    // reconnect retrieve the server's retained result after a refresh.
    if (storeStoryReading(reading)) rememberOperationHold(reading.operationId, readingHold);
    else setOperationHolds(previous => ({ ...previous, [reading.operationId]: readingHold }));
  }

  function readingFor(kind, operationId, levelSlug) {
    const binding = { kind, operationId, levelSlug };
    return operationId ? readStoryReading(readings[kind], binding) || loadStoryReading(binding) : null;
  }

  function rememberOperationHold(operationId, hold) {
    if (!operationId || !hold) return;
    storeGenerationHold(operationId, hold);
    setOperationHolds(previous => previous[operationId]?.stage === 'closed' ? previous : { ...previous, [operationId]: hold });
  }

  function forgetOperationHold(operationId) {
    clearGenerationHold(operationId);
    setOperationHolds(previous => {
      if (!Object.hasOwn(previous, operationId)) return previous;
      const next = { ...previous }; delete next[operationId]; return next;
    });
  }

  async function readRecoveryMode(request, scene) {
    if (hasCurrentImageCertificates(scene?.sceneImages, scene)) return 'local';
    const hold = operationHold(request.operationId);
    if (hold?.stage === 'closed') throw Object.assign(new Error(closedGenerationMessage(hold)), { code: hold.code });
    const clock = await readOperationStatus(request.operationId, { signal: request.controller.signal }).catch(() => null);
    request.controller.signal.throwIfAborted();
    if (clock?.known === false) throw Object.assign(new Error(closedGenerationMessage({ code: 'generation_original_unavailable' })),
      { code: 'generation_original_unavailable', retryable: false });
    if (clock?.known && clock.remainingMs === 0) {
      rememberOperationHold(request.operationId, { stage: 'read-only', code: 'generation_budget_exhausted' });
      return 'read-only';
    }
    // Only a verified unchanged candidate can attempt another image POST.
    // If this read is unavailable the strict original-only server header
    // remains the authority; its failure never allocates another operation.
    return hold?.stage === 'read-only' ? 'read-only' : 'resume';
  }

  useEffect(() => {
    mountedRef.current = true;
    const existingSave = loadSave();
    try {
      const start = loadPendingGeneration('start');
      // Landing is read-only. A stale completed intent is hidden below;
      // an explicit new game can atomically replace that same opening slot.
      if (start) { pendingStartRef.current = start; setPendingStart(start); }
    } catch (storageError) { setOpeningError(storageError.message); }
    if (existingSave) {
      if (isLegacyShortTextSave(existingSave) || isIncompleteSceneSave(existingSave)) {
        setError('检测到旧版或未完成存档。原存档已保留，请重新开始生成完整场景。');
      } else if (!isPlayableSave(existingSave)) {
        setError('存档结构不完整。原存档已保留，请重新开始。');
      } else {
        setSave(existingSave);
        try {
          pendingTransitionEntryRef.current = loadPendingTransitionEntry(existingSave);
          setPendingTransitionOperationId(pendingTransitionEntryRef.current?.operationId || '');
        }
        catch (storageError) { setError(storageError.message); }
        try {
          const intent = loadPendingGeneration('action', existingSave, undefined, { allowChangedBase: true });
          if (intent) {
            pendingActionRequestRef.current = intent; setPendingActionRequest(intent); setActionInput(intent.action);
            if (!pendingGenerationMatches(intent, 'action', existingSave)) setError('本次未完成行动的原始进度已发生变化；请先明确放弃该行动，不会自动重开预算。');
          }
        } catch (storageError) { setError(storageError.message); }
        try {
          const retained = loadPendingAction(existingSave);
          if (retained) {
            pendingActionRef.current = retained; setPendingAction(retained);
            setActionInput(retained.action);
          }
        } catch (storageError) { setError(storageError.message); }
        // A contract upgrade is not permission to erase or strand a playable
        // save. Keep its old scene; the next selected action uses current rules.
        // Legacy version is a compatibility status, not a failed operation.
        // Its version remains unchanged until a real subsequent turn passes.
      }
    }

    return () => {
      mountedRef.current = false;
      requestSequenceRef.current += 1;
      abortRequestRef(mainRequestRef);
      abortRequestRef(imageRequestRef);
      abortRequestRef(levelIntroRequestRef);
      submittingRef.current = false;
      actionDraftRef.current = '';
    };
  }, []);

  const openingInProgress = loading && mainRequestRef.current?.kind === 'start';
  const pendingOpening = pendingStart?.candidate?.runId && pendingStart.candidate.runId === save?.runId ? null : pendingStart;
  const openingScene = pendingOpening?.candidate?.currentScene;
  const openingOutdated = Boolean(openingScene) && !hasScenePublicationText(openingScene, {
    operationId: pendingOpening?.operationId, kind: 'start', levelSlug: pendingOpening?.openingLevel?.slug,
  });
  const openingCompleteLocally = !openingOutdated && hasCurrentImageCertificates(openingScene?.sceneImages, openingScene);
  const openingOperationId = pendingOpening?.operationId || '';
  const openingResult = readingFor('start', openingOperationId, pendingOpening?.openingLevel?.slug);
  const openingReading = openingResult || pendingTextReading(openingScene, pendingOpening?.candidate?.currentLevel);
  const openingHold = openingResult ? readingHold : operationHold(openingOperationId);
  const pendingActionOperationId = pendingAction?.operationId || pendingActionRequest?.operationId || '';
  const actionResult = readingFor('continue', pendingActionOperationId, save?.currentLevel?.slug);
  const pendingActionHold = hasCurrentImageCertificates(pendingAction?.candidate?.currentScene?.sceneImages, pendingAction?.candidate?.currentScene)
    ? null : actionResult ? readingHold : operationHold(pendingActionOperationId);
  const transitionScene = pendingTransitionEntryRef.current?.candidate?.currentScene;
  const transitionResult = readingFor('transition', pendingTransitionOperationId, save?.pendingTransition?.toLevel?.slug);
  const transitionHold = hasCurrentImageCertificates(transitionScene?.sceneImages, transitionScene)
    ? null : transitionResult ? readingHold : operationHold(pendingTransitionOperationId);
  const turnReading = transitionResult || pendingTextReading(transitionScene, save?.pendingTransition?.toLevel)
    || actionResult || pendingTextReading(pendingAction?.candidate?.currentScene, pendingAction?.candidate?.currentLevel);
  const opening = pendingOpening ? {
    title: pendingOpening.openingLevel?.title || pendingOpening.candidate?.currentLevel?.title || openingResult?.level?.title,
    hasBody: openingReading?.mode !== 'best-draft' && Boolean(openingReading?.narrative),
    outdated: openingOutdated,
    ready: openingCompleteLocally,
    hold: openingHold,
    closed: !openingCompleteLocally && openingHold?.stage === 'closed',
    readOnly: !openingCompleteLocally && openingHold?.stage === 'read-only',
  } : null;
  // Closing the generation budget does not close the retained reading. A
  // ledger lookup may even finish before this read or outlive its own entry.
  const recoverableReading = (id, received, candidate) => id && !received && !candidate ? id : '';
  const readingStartId = recoverableReading(openingOperationId, openingResult, openingScene);
  const readingActionId = pendingGenerationMatches(pendingActionRequest, 'action', save)
    ? recoverableReading(pendingActionOperationId, actionResult, pendingAction?.candidate) : '';
  const readingTransitionId = pendingTransitionEntryMatches(pendingTransitionEntryRef.current, save)
    ? recoverableReading(pendingTransitionOperationId, transitionResult, transitionScene) : '';
  const readingStartSlug = pendingOpening?.openingLevel?.slug;
  const readingActionText = pendingActionRequest?.action;
  useEffect(() => {
    if (view !== 'game' || loading || (!readingStartId && !readingActionId && !readingTransitionId)) return undefined;
    const controller = new AbortController();
    const lookup = (kind, id, levelSlug, state, currentId) => {
      if (!id) return;
      fetchRetainedStoryReading({ operationId: id, kind, levelSlug }, { state, signal: controller.signal }).then(reading => {
        if (reading && !controller.signal.aborted && !mainRequestRef.current && currentId() === id) retainReading(reading);
      }).catch(() => { /* a failed read does not re-open generation */ });
    };
    lookup('start', readingStartId, readingStartSlug, undefined, () => pendingStartRef.current?.operationId);
    lookup('continue', readingActionId, save?.currentLevel?.slug, { ...save, action: readingActionText },
      () => pendingActionRequestRef.current?.operationId);
    lookup('transition', readingTransitionId, save?.pendingTransition?.toLevel?.slug, save,
      () => pendingTransitionEntryRef.current?.operationId);
    return () => controller.abort();
  }, [view, loading, readingStartId, readingStartSlug, readingActionId, readingActionText, readingTransitionId, save]);
  useEffect(() => {
    if (view !== 'game' || loading) return undefined;
    const outstanding = [!openingCompleteLocally && !openingOutdated && openingOperationId,
      !(hasCurrentImageCertificates(pendingAction?.candidate?.currentScene?.sceneImages, pendingAction?.candidate?.currentScene)) && pendingActionOperationId,
      !(hasCurrentImageCertificates(transitionScene?.sceneImages, transitionScene)) && pendingTransitionOperationId]
      .filter(id => id && !operationHold(id));
    if (!outstanding.length) return undefined;
    const controller = new AbortController();
    for (const id of outstanding) readOperationStatus(id, { signal: controller.signal }).then(status => {
      if (controller.signal.aborted || !status) return;
      if (!status.known) rememberOperationHold(id, { stage: 'closed', code: 'generation_original_unavailable' });
      else if (status.remainingMs === 0) rememberOperationHold(id, { stage: 'read-only', code: 'generation_budget_exhausted' });
    }).catch(() => { /* a failed status read is not permission to reset */ });
    return () => controller.abort();
  }, [view, openingOperationId, pendingActionOperationId, pendingTransitionOperationId, loading,
    openingCompleteLocally, openingOutdated, pendingAction, transitionScene]);

  const levelIntroRunId = save?.runId || '';
  const levelIntroSlug = save?.currentLevel?.slug || '';
  const awaitingPendingTransition = Boolean(save?.pendingTransition?.toLevel?.slug);
  const levelIntroIdentity = `${levelIntroRunId}:${levelIntroSlug}`;
  const introduction = archivedIntro?.identity === levelIntroIdentity ? archivedIntro.level : null;
  const levelIntroIsCurrent = (introduction?.levelIntroContractVersion ?? save?.currentLevel?.levelIntroContractVersion) === LEVEL_INTRO_VERSION;
  const levelIntroHasContent = readSourceLevelIntro(introduction || save?.currentLevel).length > 0;

  useEffect(() => {
    if (view !== 'game' || !levelIntroSlug || (levelIntroIsCurrent && levelIntroHasContent)) {
      setLevelIntroLoading(false);
      setLevelIntroError('');
      return undefined;
    }

    const requestKey = `${levelIntroRunId || 'saved-run'}:${levelIntroSlug}:${levelIntroRetryToken}`;
    const request = {
      ...createTimedRequest(LEVEL_INTRO_TIMEOUT_MS),
      key: requestKey,
    };
    levelIntroRequestRef.current = request;
    setLevelIntroLoading(true);
    setLevelIntroError('');

    fetch(`/api/library/levels/${encodeURIComponent(levelIntroSlug)}`, { signal: request.controller.signal })
      .then((response) => parseJsonSafely(response).then((payload) => {
        if (!response.ok) {
          throw new Error(payload?.detail || payload?.error || '层级介绍加载失败');
        }
        return payload;
      }))
      .then((payload) => {
        if (levelIntroRequestRef.current !== request || payload.level?.slug !== levelIntroSlug) {
          return;
        }
        if (payload.readOnly !== true || payload.generationRequests !== 0 || readSourceLevelIntro(payload.level).length === 0) {
          throw new Error('当前来源暂未提供可核验的层级介绍摘录；不会用生成内容补齐。');
        }
        // This is the archive panel, not a new gameplay source revision.
        // Never replace embedded lore, scene, gallery or progress in a save.
        setArchivedIntro({ identity: levelIntroIdentity, level: payload.level });
      })
      .catch((caughtError) => {
        if (levelIntroRequestRef.current === request) {
          setLevelIntroError(
            request.didTimeOut()
              ? '层级介绍加载超时。'
              : caughtError instanceof Error
              ? `层级介绍加载失败：${caughtError.message}`
              : '层级介绍加载失败。',
          );
        }
      })
      .finally(() => {
        clearTimedRequest(request);
        if (levelIntroRequestRef.current === request) {
          levelIntroRequestRef.current = null;
          setLevelIntroLoading(false);
        }
      });

    return () => {
      if (levelIntroRequestRef.current === request) {
        levelIntroRequestRef.current = null;
      }
      clearTimedRequest(request);
      request.controller.abort();
    };
  }, [
    view,
    levelIntroRunId,
    levelIntroSlug,
    levelIntroIdentity,
    levelIntroIsCurrent,
    levelIntroHasContent,
    levelIntroRetryToken,
  ]);

  const imageSceneKey = buildImageSceneKey(save);
  const sceneNeedsImages = needsSceneImageRegeneration(save);

  useEffect(() => {
    const manuallyRequested = manualImageRetryRef.current === imageSceneKey;
    // Formal turns already have all three images. A contract upgrade or
    // refresh must not auto-open an expired image request on an older save.
    if (loading || pendingActionRequest || awaitingPendingTransition
      || view !== 'game' || !save || !manuallyRequested) {
      return undefined;
    }

    if (imageGenerationAttemptsRef.current.has(imageSceneKey)) {
      return undefined;
    }
    imageGenerationAttemptsRef.current.add(imageSceneKey);
    manualImageRetryRef.current = '';
    const request = {
      ...createTimedRequest(IMAGE_RESPONSE_TRANSPORT_LIMIT_MS),
      key: imageSceneKey,
    };
    imageRequestRef.current = request;
    setImageLoading(true);
    setImageError('');

    const operationId = sceneImageOperationId(save.currentScene);
    readOperationStatus(operationId, { signal: request.controller.signal }).then(status => {
      if (!status?.known) throw Object.assign(
        new Error('旧档画面保留；无可用的原请求记录。可以继续行动，不会为旧档另开预算。'),
        { retryable: false, code: 'IMAGE_UPGRADE_BUDGET_CLOSED' });
      return fetch('/api/images/regenerate-scene', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'X-Generation-Operation': operationId, ...EXISTING_GENERATION_HEADERS, ...(status.remainingMs === 0 ? READ_ONLY_GENERATION_HEADERS : {}) },
      signal: request.controller.signal,
      body: JSON.stringify({
        runId: save.runId,
        currentLevel: save.currentLevel,
        currentScene: save.currentScene,
        turnCount: save.turnCount ?? 0,
        levelTurn: save.levelTurn ?? 0,
        actionText:
          save.currentScene?.actionText
          || save.history?.at?.(-1)?.action
          || save.currentScene?.statusText
          || '',
        recentImageIdentities: Array.isArray(save.recentImageIdentities)
          ? save.recentImageIdentities.slice(-18)
          : [],
        generationAttempt: imageRetryCountsRef.current.get(imageSceneKey) ?? 0,
        visualContinuity: save.visualContinuity,
      }),
      });
    })
      .then((response) => parseJsonSafely(response).then((payload) => {
        if (!response.ok) {
          throw Object.assign(new Error(payload?.detail || payload?.error || '图像生成失败'), { retryable: payload?.retryable, retryAfterMs: payload?.retryAfterMs });
        }
        return payload;
      }))
      .then((payload) => {
        const sceneImages = Array.isArray(payload.sceneImages) ? payload.sceneImages.filter(Boolean) : [];
        if (imageRequestRef.current !== request) {
          return;
        }
        // Count alone is not a certificate, including for old saved scenes.
        // Validate against the requested final body before scheduling a save.
        const current = latestImageSave.current;
        if (!current || buildImageSceneKey(current) !== imageSceneKey) return;
        prepareSceneImageUpgrade(current, sceneImages);
        pendingImageWrite.current = { key: imageSceneKey, images: sceneImages };
        const nextSave = persistSceneImageUpgrade(current, sceneImages, storeSave);
        pendingImageWrite.current = null;
        setSave(nextSave);
        imageRetryCountsRef.current.delete(imageSceneKey);
        setImageError('');
      })
      .catch((failure) => {
        if (imageRequestRef.current === request) {
          if (failure?.code === 'IMAGE_UPGRADE_STORAGE_FAILED') {
            setImageError(failure.message);
            return;
          }
          if (request.didTimeOut() || failure?.retryable !== true) {
            setImageError(request.didTimeOut() ? '补图连接已超过本次等待时间；原画面和存档保留。' : failure.message);
            setStoppedImageKey(imageSceneKey);
            return;
          }
          imageGenerationAttemptsRef.current.delete(imageSceneKey);
          const retryCount = (imageRetryCountsRef.current.get(imageSceneKey) ?? 0) + 1;
          imageRetryCountsRef.current.set(imageSceneKey, retryCount);
          if (retryCount >= IMAGE_AUTO_RETRY_LIMIT) {
            setImageError(`${failure.message || '图片未达到展示要求。'} 自动补图已达到本轮上限，停止继续消耗请求。`);
            return;
          }
          const retryDelay = Number.isFinite(failure.retryAfterMs)
            ? Math.min(60000, Math.max(1000, failure.retryAfterMs))
            : Math.min(10000, 1500 * (2 ** Math.min(3, retryCount - 1)));
          setImageError(`${failure.message || '图片暂未通过质量校验。'} 正在后台补图（${retryCount + 1}/${IMAGE_AUTO_RETRY_LIMIT}）。`);
          window.setTimeout(() => {
            if (mountedRef.current) {
              manualImageRetryRef.current = imageSceneKey;
              setImageRetryToken((value) => value + 1);
            }
          }, retryDelay);
        }
      })
      .finally(() => {
        clearTimedRequest(request);
        if (imageRequestRef.current === request) {
          imageRequestRef.current = null;
          setImageLoading(false);
        }
      });

    return () => {
      if (imageRequestRef.current === request) {
        imageRequestRef.current = null;
      }
      clearTimedRequest(request);
      request.controller.abort();
    };
  }, [
    loading,
    view,
    imageSceneKey,
    imageRetryToken,
    pendingActionRequest,
    awaitingPendingTransition,
  ]);

  async function startNewRun({ rollbackSave = null, fresh = false } = {}) {
    if (mainRequestRef.current) return;
    setOpeningError('');
    let retained;
    try {
      retained = pendingStartRef.current || loadPendingGeneration('start');
    } catch (storageError) { setOpeningError(storageError.message); return; }
    const resuming = Boolean(!fresh && retained);
    abortSupportingRequests();
    const request = beginMainRequest('start', START_REQUEST_TIMEOUT_MS, resuming ? retained.operationId : undefined);
    let staged = resuming ? retained : null;
    let readOnlyRecovery = false;
    setLoading(true);
    setLoadingHint(resuming ? '正在检查本次开局的暂存进度…' : '正在随机选择新层级…');
    setError('');
    setImageError('');
    setImageLoading(false);

    try {
      staged = staged || createPendingGeneration('start', rollbackSave, request.operationId);
      const stageOpening = (next, failureMessage, supersedes = null) => {
        const stored = supersedes ? replacePendingOpening(supersedes, next) : storePendingGeneration(next);
        if (!stored) throw Object.assign(new Error(failureMessage), { retryable: false });
        staged = next; pendingStartRef.current = next; setPendingStart(next);
      };
      stageOpening(staged, '未能暂存新开局，未发起生成；原存档和原操作仍保留。可刷新页面后重试。', fresh ? retained : null);
      if (fresh && retained) forgetOperationHold(retained.operationId);
      let finalSave = staged.candidate ? structuredClone(staged.candidate) : null;
      if (resuming) readOnlyRecovery = (await readRecoveryMode(request, finalSave?.currentScene)) === 'read-only';
      if (!isActiveMainRequest(request)) return;
      if (!finalSave) {
        let metaRunId = '';
        let metaTurnId = '';
        let reading = null;
        // One stream per request. Only metadata/progress may update the
        // opening notice; candidate story and images never replace the save.
        const response = await fetch('/api/session/start/stream', {
          cache: 'no-store',
          headers: { Accept: 'text/event-stream', 'X-Generation-Operation': request.operationId,
            ...(resuming ? EXISTING_GENERATION_HEADERS : {}) },
          signal: request.controller.signal,
        });
        await consumeSseStream(response, (event, data) => {
          if (!isActiveMainRequest(request)) throw new DOMException('请求已取消', 'AbortError');
          if (event === 'meta') {
            if (metaRunId || !data?.runId || !data?.turnId) throw new Error('开局事件身份不完整');
            stageOpening(pinPendingOpeningLevel(staged, data.currentLevel), '浏览器未能暂存开局层级；原存档保留。');
            metaRunId = data.runId; metaTurnId = data.turnId;
            setLoadingHint('正在创作新开局正文…');
          } else if (event === 'narrative' || event === 'images') {
            if (!metaRunId || data?.turnId !== metaTurnId) throw new Error('开局事件与暂存层级不一致');
            if (event === 'narrative') setLoadingHint('新开局正文已完成，正在准备核对三张配图…');
          } else if (event === 'progress') {
            setLoadingHint(data?.message || '正在核查新开局正文…');
          } else if (event === 'complete') {
            reading = readTerminalReading(data, request, 'start', staged.openingLevel?.slug);
            if (reading) return;
            if (!metaRunId || data?.runId !== metaRunId || data?.turnId !== metaTurnId
              || data.currentLevel?.slug !== staged.openingLevel?.slug || !data.currentScene) {
              throw new Error('开局完成事件与本次候选不一致；原存档保留。');
            }
            const savedAt = new Date().toISOString();
            finalSave = { ...data, logs: [{ id: crypto.randomUUID(), type: 'scene', createdAt: savedAt,
              levelSlug: data.currentLevel.slug, action: '完成切入', scene: data.currentScene }], lastSavedAt: savedAt };
          }
        });
        if (reading && isActiveMainRequest(request)) { retainReading(reading); return; }
      }

      if (!finalSave) {
        throw new Error('开局事件流未返回完整结果');
      }
      if (!isActiveMainRequest(request)) {
        return;
      }
      const boundOpening = pinPendingOpeningLevel(staged, finalSave.currentLevel);
      assertOpeningCandidate(finalSave, { operationId: request.operationId, levelSlug: boundOpening.openingLevel.slug });
      await verifyTurnPublicationText(finalSave.currentScene, request.operationId, request.controller.signal,
        { kind: 'start', levelSlug: finalSave.currentLevel.slug });
      if (!isActiveMainRequest(request)) return;
      stageOpening({ ...boundOpening, candidate: structuredClone(finalSave) },
        '开局完整正文暂存失败，已保留本次请求身份；继续会取回原结果，不会重新创作。');
      finalSave = await prepareTurnCommit(finalSave, {
        operationId: request.operationId, signal: request.controller.signal, fetchImages: requestCandidateImages,
        readOnly: readOnlyRecovery,
        onProgress: ({ attempt, maximum }) => setLoadingHint(readOnlyRecovery ? '正在查找已验收的原图，不重新生成…'
          : `新开局正文已完成，正在核对三张配图（${attempt}/${maximum}）...`),
        onSceneReady: (scene) => {
          if (!isActiveMainRequest(request)) return;
          stageOpening({ ...staged, candidate: { ...staged.candidate, currentScene: scene } },
            '开局图片进度暂存失败；原请求身份和原进度保留，不会重开生成。');
        },
      });
      if (!isActiveMainRequest(request)) return;
      setLoadingHint('');
      const saved = storeSave(finalSave);
      if (!saved) {
        setOpeningError('新开局图文已通过，但未能写入正式存档。原进度和新开局暂存均保留，可继续提交而不重新生成。');
        return;
      }
      setSave(finalSave);
      if (removePendingGeneration(staged)) {
        forgetOperationHold(request.operationId);
        pendingStartRef.current = null; setPendingStart(null);
      } else {
        // A cleanup failure must not create a hidden new opening allowance.
        // The formal save is authoritative; this exact candidate can retry
        // its save/cleanup without calling the writer again.
        pendingStartRef.current = staged; setPendingStart(staged);
        setOpeningError('开局已保存，暂存清理尚未完成；刷新后仍显示已保存的开局。');
      }
      pendingActionRef.current = null; setPendingAction(null);
      pendingActionRequestRef.current = null; setPendingActionRequest(null);
      pendingTransitionEntryRef.current = null; setPendingTransitionOperationId('');
      setActionInput('');
      actionDraftRef.current = '';
      setView('game');
    } catch (caughtError) {
      if (!isActiveMainRequest(request)) {
        return;
      }
      rememberOperationHold(request.operationId, generationHoldForError(caughtError,
        { readOnly: readOnlyRecovery, hasCandidate: Boolean(staged?.candidate) }));
      const failureMessage =
        request.didTimeOut()
          ? '开局请求超时，请重试。'
          : caughtError instanceof Error
          ? caughtError.message
          : '启动失败';
      setOpeningError(failureMessage);
    } finally {
      if (finishMainRequest(request)) {
        setLoading(false);
        setLoadingHint('');
      }
    }
  }

  function restartRun() {
    if (mainRequestRef.current) return;
    const rollbackSave = save;
    setImageRetryToken((value) => value + 1);
    imageGenerationAttemptsRef.current.clear();
    imageRetryCountsRef.current.clear();
    manualImageRetryRef.current = '';
    void startNewRun({ rollbackSave, fresh: true });
  }

  async function enterNextLevel(baseSave) {
    if (!baseSave?.pendingTransition?.toLevel?.slug) {
      setError('待进入的层级数据不完整，原进度已保留。');
      return;
    }
    let retained;
    try {
      retained = pendingTransitionEntryMatches(pendingTransitionEntryRef.current, baseSave)
        ? pendingTransitionEntryRef.current : loadPendingTransitionEntry(baseSave);
    } catch (storageError) { setError(storageError.message); return; }
    abortSupportingRequests();
    const request = beginMainRequest('transition', ACTION_REQUEST_TIMEOUT_MS, retained?.operationId);
    submittingRef.current = true;
    setLoading(true);
    setLoadingHint(retained?.candidate ? '沿用目标层已完成正文，正在核对三张配图...' : '正在准备进入下一层...');
    setError(''); setImageError(''); setImageLoading(false);
    let staged = retained; let readOnlyRecovery = false;
    try {
      staged = staged || createPendingTransitionEntry(baseSave, request.operationId);
      pendingTransitionEntryRef.current = staged;
      setPendingTransitionOperationId(request.operationId);
      // Persist the identity before the first request. Reconnection, failure,
      // cancellation and reload must not silently create another entry budget.
      if (!storePendingTransitionEntry(staged)) {
        throw new Error('浏览器未能保留本次进入请求的暂存，未继续请求；原层已保留。');
      }
      if (retained) readOnlyRecovery = (await readRecoveryMode(request, staged.candidate?.currentScene)) === 'read-only';
      if (!isActiveMainRequest(request)) return;
      if (!staged.candidate) {
        let metaSave = null;
        let completeSave = null;
        let reading = null;
        const response = await fetch('/api/story/transition/stream', {
          method: 'POST',
          headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json',
            'X-Generation-Operation': request.operationId, ...(retained ? EXISTING_GENERATION_HEADERS : {}) },
          signal: request.controller.signal,
          body: JSON.stringify(baseSave),
        });
        await consumeSseStream(response, (event, data) => {
          if (!isActiveMainRequest(request)) throw new DOMException('请求已取消', 'AbortError');
          if (event === 'meta') {
            if (data?.currentLevel?.slug !== baseSave.pendingTransition.toLevel.slug || data.runId !== baseSave.runId) {
              throw new Error('进入下一层的开场事件与待进入层级不一致');
            }
            metaSave = data;
            setLoadingHint(`正在进入 ${data.currentLevel.label || data.currentLevel.title || '下一层'}...`);
          } else if (event === 'narrative' || event === 'images') {
            if (!metaSave) throw new Error('进入下一层的事件顺序无效：缺少 meta');
            setLoadingHint(event === 'narrative' ? '目标层正文已返回，正在准备对应三张配图...' : '正在核对目标层图文...');
          } else if (event === 'progress') {
            setLoadingHint(data?.message || '正在审校目标层正文...');
          } else if (event === 'complete') {
            reading = readTerminalReading(data, request, 'transition', baseSave.pendingTransition.toLevel.slug);
            if (reading) return;
            if (!metaSave || !data?.currentLevel?.slug || !data?.currentScene) throw new Error('进入下一层未返回完整结果');
            const logs = Array.isArray(data.logs) ? data.logs : [];
            const hasEntryLog = logs.slice(baseSave.logs?.length ?? 0).some(log => log.type === 'scene'
              && log.levelSlug === data.currentLevel.slug && log.scene?.narrative === data.currentScene.narrative);
            completeSave = { ...data, logs: hasEntryLog ? logs : [...logs, {
              id: crypto.randomUUID(), type: 'scene', createdAt: new Date().toISOString(),
              levelSlug: data.currentLevel.slug, action: '进入下一层', scene: data.currentScene,
            }], lastSavedAt: new Date().toISOString() };
          }
        });
        if (reading && isActiveMainRequest(request)) { retainReading(reading); return; }
        if (!completeSave) throw new Error('进入下一层的事件流未返回完整结果');
        staged = { ...staged, candidate: structuredClone(completeSave) };
        pendingTransitionEntryRef.current = staged;
        if (!storePendingTransitionEntry(staged)) throw new Error('目标层正文暂存失败，原层仍已保留；本次请求不会重开。');
      }
      if (!isActiveMainRequest(request)) return;
      await verifyTurnPublicationText(staged.candidate.currentScene, request.operationId, request.controller.signal,
        { kind: 'transition', levelSlug: baseSave.pendingTransition.toLevel.slug });
      const nextSave = await prepareTransitionCommit(baseSave, staged.candidate, {
        operationId: request.operationId, signal: request.controller.signal, fetchImages: requestCandidateImages, readOnly: readOnlyRecovery,
        onProgress: ({ attempt, maximum }) => setLoadingHint(readOnlyRecovery ? '正在查找目标层已验收的原图，不重新生成…'
          : `目标层正文已返回，正在核对三张配图（${attempt}/${maximum}）...`),
        onSceneReady: scene => {
          if (!isActiveMainRequest(request)) return;
          // Keep the baseline notebook in the candidate. Formal memory facts
          // are applied once by prepareTransitionCommit after all three images.
          staged = { ...staged, candidate: { ...staged.candidate, currentScene: scene } };
          pendingTransitionEntryRef.current = staged;
          if (!storePendingTransitionEntry(staged)) throw Object.assign(new Error('目标层图片进度暂存失败，已停止继续请求；原层、原编号和已完成候选保留。'), { retryable: false });
        },
      });
      if (!isActiveMainRequest(request)) return;
      const saved = storeSave(nextSave);
      setSave(saved ? nextSave : baseSave); setView('game'); setActionInput(''); actionDraftRef.current = '';
      if (saved) {
        removePendingTransitionEntry(staged);
        forgetOperationHold(request.operationId);
        pendingTransitionEntryRef.current = null; setPendingTransitionOperationId('');
      } else setError('目标层图文已完成，但浏览器未能写入正式存档；原层与候选均保留，继续只重试提交，不重新生成。');
    } catch (caughtError) {
      if (!isActiveMainRequest(request)) return;
      rememberOperationHold(request.operationId, generationHoldForError(caughtError,
        { readOnly: readOnlyRecovery, hasCandidate: Boolean(staged?.candidate) }));
      setSave(baseSave); setView('game');
      const message = request.didTimeOut() ? '进入请求超时。'
        : caughtError instanceof Error ? caughtError.message : '目标层生成未完成。';
      setError(`进入下一层失败，已完成的上一行动与原层画面均已保留：${message}`);
    } finally {
      if (finishMainRequest(request)) {
        submittingRef.current = false; setLoading(false); setLoadingHint('');
      }
    }
  }

  async function submitAction(forcedAction) {
    if (submittingRef.current) {
      setError('剧情正在推演中，请稍候。');
      return;
    }

    if (mainRequestRef.current) return;

    if (save?.pendingTransition) {
      const nextSave = resolvePendingTransition(save);
      if (nextSave === save) await enterNextLevel(save);
      else {
        try { await verifyTurnPublicationText(nextSave.currentScene, nextSave.currentScene.generationOperationId); }
        catch (qualityError) { setError(qualityError.message); return; }
        if (mainRequestRef.current) return;
        const saved = storeSave(nextSave);
        if (saved) { setSave(nextSave); setActionInput(''); actionDraftRef.current = ''; }
        setLoadingHint(''); setView('game');
        setError(saved ? '' : '下一层图文已齐，但浏览器未能写入存档；仍在原层，暂存未改。');
      }
      return;
    }

    let intent; let retained;
    try {
      intent = pendingActionRequestRef.current || (save ? loadPendingGeneration('action', save) : null);
      if (intent && !pendingGenerationMatches(intent, 'action', save)) throw new Error('本次未完成行动的原始进度已发生变化；请先明确放弃该行动，不会自动重开预算。');
      retained = pendingActionMatches(pendingActionRef.current, save)
        ? pendingActionRef.current : save ? loadPendingAction(save) : null;
    } catch (storageError) { setError(storageError.message); return; }
    const draft = intent?.action || retained?.action || (forcedAction != null ? String(forcedAction) : String(actionInput ?? ''));
    const action = draft.trim();
    if (!action || !save) {
      if (!action) {
        setError('请输入行动指令后再确定。');
      }
      return;
    }

    const baseSave = save;
    if (retained && intent && retained.operationId !== intent.operationId) {
      setError('本次行动的请求身份与候选正文不一致；原数据均已保留，请先明确放弃本次行动。'); return;
    }
    const request = beginMainRequest('action', ACTION_REQUEST_TIMEOUT_MS, intent?.operationId || retained?.operationId);
    const resumeExistingAction = Boolean(intent || retained);
    submittingRef.current = true;
    actionDraftRef.current = action;
    setLoading(true);
    setLoadingHint(retained ? '沿用已完成正文，正在继续核对三张配图...' : '正在推演文字...');
    setError('');
    setImageError('');
    if (!retained) { setPendingAction(null); pendingActionRef.current = null; }
    let staged = retained; let readOnlyRecovery = false;

    try {
      intent = intent || createPendingGeneration('action', baseSave, request.operationId, { action });
      pendingActionRequestRef.current = intent; setPendingActionRequest(intent);
      // The intent is small and contains no candidate prose. It must survive
      // a disconnect before complete, not only failures after image generation.
      if (!storePendingGeneration(intent)) throw new Error('浏览器未能暂存本次行动身份，未继续请求；原存档和原操作均保留。');
      if (resumeExistingAction) readOnlyRecovery = (await readRecoveryMode(request, retained?.candidate?.currentScene)) === 'read-only';
      if (!isActiveMainRequest(request)) return;
      let payload = null;
      let reading = null;

      for (let attempt = 0; !retained && attempt <= MODEL_QUALITY_RETRY_LIMIT; attempt += 1) {
        let activeTurnId = '';
        payload = null;
        if (attempt > 0) {
          setError('');
        }

        try {
          const response = await fetch('/api/story/continue/stream', {
            method: 'POST',
            headers: {
              Accept: 'text/event-stream',
              'Content-Type': 'application/json',
              'X-Generation-Operation': request.operationId,
              ...(resumeExistingAction ? EXISTING_GENERATION_HEADERS : {}),
            },
            signal: request.controller.signal,
            body: JSON.stringify({
              ...baseSave,
              action,
            }),
          });

          await consumeSseStream(response, (event, data) => {
            if (!isActiveMainRequest(request)) {
              throw new DOMException('请求已取消', 'AbortError');
            }
            if (event === 'narrative') {
              activeTurnId = String(data?.turnId ?? '').trim();
              if (!activeTurnId) {
                throw new Error('行动正文事件缺少 turnId');
              }
              setLoadingHint('新正文已完成，正在准备核对配图；当前场景保留…');
            } else if (event === 'images') {
              if (!activeTurnId || data?.turnId !== activeTurnId) throw new Error('行动配图事件与正文不一致');
            } else if (event === 'progress') {
              setLoadingHint(data?.message || '大模型正在重写未通过校验的文本...');
            } else if (event === 'complete') {
              reading = readTerminalReading(data, request, 'continue', baseSave.currentLevel.slug);
              if (reading) return;
              if (!data?.scene) {
                throw new Error('行动完成事件缺少场景数据');
              }
              if (!data?.turnId) {
                throw new Error('行动完成事件缺少 turnId');
              }
              if (!activeTurnId || data.turnId !== activeTurnId) {
                throw new Error('行动事件 turnId 不一致');
              }
              payload = { ...data, scene: { ...data.scene, generationOperationId: request.operationId } };
            }
          });
          break;
        } catch (attemptError) {
          if (
            attempt < MODEL_QUALITY_RETRY_LIMIT &&
            isRetryableModelGenerationError(attemptError) &&
            isActiveMainRequest(request)
          ) {
            setLoadingHint(`模型输出未通过质量校验，正在等待第 ${attempt + 2} 次生成...`);
            await waitForModelRetry(request.controller.signal);
            continue;
          }
          throw attemptError;
        }
      }

      if (reading && isActiveMainRequest(request)) { retainReading(reading); return; }
      if (!retained && !payload) {
        throw new Error('行动事件流未返回完整结果');
      }
      if (!isActiveMainRequest(request)) {
        return;
      }

      if (!staged) {
        staged = createPendingAction(baseSave, action, applyTurn(baseSave, action, payload), request.operationId);
        pendingActionRef.current = staged; setPendingAction(staged);
        const persisted = storePendingAction(staged); setPendingActionPersisted(persisted);
        if (!persisted) throw new Error('行动完整正文暂存失败，已保留本次请求身份；继续会取回原结果，不会重新创作。');
      }
      await verifyTurnPublicationText(staged.candidate.currentScene, request.operationId, request.controller.signal,
        { kind: 'continue', levelSlug: baseSave.currentLevel.slug });
      const nextSave = await prepareTurnCommit(staged.candidate, {
        operationId: request.operationId, signal: request.controller.signal, fetchImages: requestCandidateImages, readOnly: readOnlyRecovery,
        previousScene: baseSave.currentScene, previousLevelSlug: baseSave.currentLevel.slug,
        onProgress: ({ attempt, maximum }) => setLoadingHint(readOnlyRecovery ? '正在查找已验收的原图，不重新生成…'
          : `正文已返回，正在核对三张配图（${attempt}/${maximum}）...`),
        onSceneReady: (scene, level) => {
          if (!isActiveMainRequest(request)) return;
          const candidate = { ...staged.candidate };
          if (level.slug === candidate.currentLevel.slug) candidate.currentScene = scene;
          staged = { ...staged, candidate }; pendingActionRef.current = staged; setPendingAction(staged);
          const persisted = storePendingAction(staged); setPendingActionPersisted(persisted);
          if (!persisted) throw Object.assign(new Error('行动图片进度暂存失败；原请求身份和原进度保留，不会重开生成。'), { retryable: false });
        },
      });
      if (!isActiveMainRequest(request)) return;
      let saved = true;
      if (nextSave.currentScene.death) {
        saved = clearSave();
        if (saved) {
          setSave(null); setView('intro');
          setError(`探索结束：${nextSave.currentScene.deathReason || '未知原因'}`);
        }
      } else {
        saved = storeSave(nextSave);
        if (saved) setSave(nextSave);
      }
      if (saved) {
        removePendingAction(staged); removePendingGeneration(intent);
        forgetOperationHold(request.operationId);
        pendingActionRef.current = null; setPendingAction(null);
        pendingActionRequestRef.current = null; setPendingActionRequest(null);
      } else {
        setSave(baseSave);
        setError('本次行动已完成，但浏览器未能写入正式存档；原进度和暂存均保留，继续只重试提交，不重新创作。');
      }

      setActionInput('');
      actionDraftRef.current = '';
      setLoadingHint('');
    } catch (caughtError) {
      if (!isActiveMainRequest(request)) {
        return;
      }
      if (caughtError?.code === 'action_route_unsupported' && !staged && intent?.operationId === request.operationId) {
        if (removePendingGeneration(intent)) {
          forgetOperationHold(request.operationId);
          pendingActionRequestRef.current = null;
          setPendingActionRequest(null);
        } else rememberOperationHold(request.operationId, { stage: 'closed', code: 'action_route_unsupported' });
        setError(caughtError.message);
        return;
      }
      rememberOperationHold(request.operationId, generationHoldForError(caughtError,
        { readOnly: readOnlyRecovery, hasCandidate: Boolean(staged?.candidate) }));
      setError(
        request.didTimeOut()
          ? '行动请求超时，请再试一次。'
          : caughtError instanceof Error
          ? caughtError.message
          : '剧情演算失败',
      );
      if (staged) {
        pendingActionRef.current = staged; setPendingAction(staged); setPendingActionPersisted(storePendingAction(staged));
      }
    } finally {
      if (finishMainRequest(request)) {
        submittingRef.current = false;
        setLoading(false);
        setLoadingHint('');
      }
    }
  }

  function stayInLevel() {
    const retained = pendingTransitionEntryRef.current;
    if (mainRequestRef.current || !pendingTransitionEntryMatches(retained, save)) return;
    // Leaving an offered doorway is not a new turn and never applies the
    // destination's memories, counters, text or images to the current save.
    const next = storeLevelStay(save);
    if (!next) { setError('无法保存留在本层的选择，可能有另一页面已更新存档；原进度和暂存均保留。'); return; }
    removePendingTransitionEntry(retained);
    pendingTransitionEntryRef.current = null;
    setPendingTransitionOperationId('');
    setError(''); setSave(next);
  }

  function retryLevelIntro() {
    abortRequestRef(levelIntroRequestRef);
    setLevelIntroError('');
    setLevelIntroLoading(false);
    setLevelIntroRetryToken((value) => value + 1);
  }

  function discardPendingAction() {
    const retained = pendingActionRef.current;
    const intent = pendingActionRequestRef.current;
    if (loading || (!retained && !intent)) return;
    if (retained && !removePendingAction(retained) && pendingActionPersisted) {
      setError('浏览器未能保留放弃本次行动的决定；原操作和原存档保留，未重开请求。'); return;
    }
    if (intent && !removePendingGeneration(intent)) {
      setError('浏览器未能保留放弃本次行动的决定；原操作和原存档保留，未重开请求。'); return;
    }
    forgetOperationHold(intent?.operationId || retained?.operationId);
    pendingActionRef.current = null; setPendingAction(null);
    pendingActionRequestRef.current = null; setPendingActionRequest(null);
    setActionInput(''); setError(''); setImageError('');
  }

  function retrySceneImages() {
    if (save && pendingImageWrite.current?.key === imageSceneKey) {
      try {
        const next = persistSceneImageUpgrade(save, pendingImageWrite.current.images, storeSave);
        pendingImageWrite.current = null;
        setSave(next); setImageError('');
      } catch (failure) { setImageError(failure.message); }
      return;
    }
    if (!save || !imageSceneKey || stoppedImageKey === imageSceneKey) {
      return;
    }
    abortRequestRef(imageRequestRef);
    imageGenerationAttemptsRef.current.delete(imageSceneKey);
    imageRetryCountsRef.current.set(imageSceneKey, 0);
    manualImageRetryRef.current = imageSceneKey;
    // This is still the same turn. Neither a human click nor an automatic
    // retry creates a new generation identity or renews the server budget.
    setImageError('');
    setImageLoading(false);
    setImageRetryToken((value) => value + 1);
  }

  function reportImageFailure() {
    setImageError((current) => current || '图片加载失败，未使用占位图。');
  }

  if (view === 'intro') {
    return <IntroView hasSave={Boolean(save)} onContinue={() => setView('game')}
      onStart={() => startNewRun({ rollbackSave: save })} onRestart={restartRun}
      opening={opening} openingReading={openingReading} loading={loading} loadingHint={loadingHint} openingError={openingError} error={error} />;
  }

  if (view === 'game' && save) {
    return (
      <GameView
        save={save}
        compatibilityNotice={isLegacyTextContractSave(save) || sceneNeedsImages
          ? '原存档及其图文保留，未按新版重新验收。后续行动使用当前规则。' : ''}
        pendingActionNotice={pendingActionHold?.stage === 'closed' ? closedGenerationMessage(pendingActionHold)
          : pendingActionHold?.stage === 'read-only' ? (contentRefusalNotice(pendingActionHold) || '本次行动已停止继续生成，只可找回已验收的结果；原进度保留。')
          : pendingAction ? pendingActionPersisted
          ? '本次行动的正文已暂存，画面尚待完成；继续只核对图片，不重新创作或重复扣除资源。'
          : '本次正文仅留在当前页面，请求身份仍已保留；继续沿用同一操作取回结果，不会重开预算。' : pendingActionRequest
          ? '本次行动尚未收到完整结果，请求身份已暂存；继续会重连同一行动和原预算，不重复扣除已提交的状态。' : ''}
        hasPendingAction={Boolean(pendingAction || pendingActionRequest)}
        actionHold={pendingActionHold}
        transitionHold={transitionHold}
        opening={opening}
        openingReading={openingReading}
        turnReading={turnReading}
        openingBusy={openingInProgress}
        openingError={openingError}
        onResumeOpening={() => startNewRun({ rollbackSave: save })}
        onDiscardPendingAction={discardPendingAction}
        canStayInLevel={Boolean(pendingTransitionOperationId)}
        onStayInLevel={stayInLevel}
        loading={loading}
        loadingHint={loadingHint}
        error={error}
        levelIntroError={levelIntroError}
        archivedIntro={introduction}
        levelIntroLoading={levelIntroLoading}
        imageError={imageError}
        imageLoading={imageLoading}
        imageRetryStopped={stoppedImageKey === imageSceneKey}
        imageSavePending={pendingImageWrite.current?.key === imageSceneKey}
        imageRefreshToken={imageRetryToken}
        actionInput={actionInput}
        onActionInput={setActionInput}
        onSubmitAction={() => submitAction()}
        onQuickAction={(action) => submitAction(action)}
        onRestart={restartRun}
        onHome={() => { if (!mainRequestRef.current && !imageRequestRef.current) setView('intro'); }}
        onRetryLevelIntro={retryLevelIntro}
        onRetryImages={retrySceneImages}
        onImageFailure={reportImageFailure}
      />
    );
  }

  return null;
}

// The existing source library can be inspected independently of the game.
// Do not mount GameApp here: even restoring a saved pending operation would
// be an unwanted side effect of a read-only archive visit.
export default function App() {
  const archiveOnly = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('view') === 'archive';
  if (archiveOnly) return (
    <main className="intro-view">
      <div className="intro-content">
        <h1>后室档案馆</h1>
        <p>只读信源资料，不启动探索，也不更改存档。</p>
        <DossierBrowser initiallyOpen />
        <p><a className="dossier-link" href="/">返回游戏</a></p>
      </div>
    </main>
  );
  return <GameApp />;
}
