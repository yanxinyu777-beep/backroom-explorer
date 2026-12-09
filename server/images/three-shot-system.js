/**
 * 三镜头图片生成系统
 *
 * 核心理念：
 * 1. 每回合生成3张图片，分别对应空间、证据、压力
 * 2. 每个镜头继承层级视觉圣经
 * 3. 每个镜头生成2-4个候选，自动筛选最佳
 * 4. 优先使用基础图库，减少实时生成
 */

import { getVisualBible } from '../domain/dynamic-visual-bible.js';
import { getVisualBible as getLegacyVisualBible } from '../domain/visual-bible.js';
import { generateCogViewImageSet, readGeneratedImageAsset } from '../cogview.js';
import { matchImageFromPack, readLevelPackImage } from '../domain/level-pack.js';
import { checkImageQuality, hammingDistance } from './quality-filter.js';
import { buildImageSemanticContract } from './semantic-gate.js';
import { extractCurrentVisualEvidence, selectDistributedEvidence } from './current-scene-evidence.js';
import { ensurePersonDetectorReady } from './person-detector.js';
import { verifyImageCandidates, SCENE_IMAGE_QUALITY_VERSION } from './verified-candidates.js';

const USE_DYNAMIC_VISUAL_BIBLE = process.env.USE_DYNAMIC_VISUAL_BIBLE !== 'false'; // 默认启用

/**
 * 为场景生成三镜头图片
 * @param {SceneCard} sceneCard
 * @param {Object} options
 * @returns {Promise<Array<Image>>}
 */
export async function generateThreeShotImages(sceneCard, options = {}) {
  await ensurePersonDetectorReady();
  const {
    signal,
    onProgress = null,
    candidatesPerShot = 2, // 每个镜头生成几个候选
    useLevelPack = false,  // 仅在调用方明确确认资产包已质检时启用
    sceneKey = '',
    scene = {},
  } = options;

  // 使用动态视觉圣经（如果启用且有levelFacts）
  const visualBible = USE_DYNAMIC_VISUAL_BIBLE && sceneCard.levelFacts
    ? getVisualBible(sceneCard.levelSlug, sceneCard.levelFacts)
    : getLegacyVisualBible(sceneCard.levelSlug);
  const sceneEvidence = buildSceneEvidence(sceneCard, scene);
  const semanticContract = buildImageSemanticContract({
    levelSlug: sceneCard.levelSlug,
    narrative: scene.narrative,
    situation: scene.situation,
    statusText: scene.statusText,
    changed: scene.changed,
    currentEvidence: sceneEvidence,
    whitelistEvidence: (sceneCard.levelFacts?.allowedFacts ?? []).join('；'),
    visualBible,
    visibleEntityEvidence: [scene.primaryAnomaly, sceneCard.newPressure].filter(Boolean).join('；'),
  });
  // 三个镜头互不依赖，并行执行；失败镜头保持 pending，不让占位图冒充成品。
  const settled = await Promise.all(sceneCard.visualBeats.map(async (beat, index) => {
    signal?.throwIfAborted?.();
    onProgress?.({
      phase: 'generating_images',
      current: index + 1,
      total: sceneCard.visualBeats.length,
      message: `正在生成${beat.purpose}...`,
    });
    try {
      let image = useLevelPack ? await matchFromLevelPack(sceneCard.levelSlug, beat) : null;
      if (image) {
        [image] = await verifyImageCandidates([image], {
          loadAsset: (candidate) => readLevelPackImage(sceneCard.levelSlug, candidate.metadata.filename),
          visualSpecs: [{ evidenceText: sceneEvidence, semanticContract }], signal,
        });
      }
      if (!image) {
        image = await generateShotWithCandidates(
          beat,
          visualBible,
          candidatesPerShot,
          signal,
          sceneEvidence,
          sceneKey,
          semanticContract,
        );
      }
      return image || null;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (String(error?.code ?? '').startsWith('IMAGE_DETECTOR_')) throw error;
      if (String(error?.code ?? '').startsWith('GENERATION_')) throw error;
      console.error(`[three-shot] 镜头 ${index + 1} 生成失败:`, error.message);
      return null;
    }
  }));

  const unique = [];
  for (const image of settled.filter(Boolean)) {
    const duplicate = unique.some((existing) =>
      (image.id && image.id === existing.id)
      || (image.url && image.url === existing.url)
      || (
        image.perceptualHash
        && existing.perceptualHash
        && hammingDistance(image.perceptualHash, existing.perceptualHash) <= 5
      ));
    if (!duplicate) unique.push(image);
  }
  return unique;
}

/**
 * 从层级基础图库匹配图片
 * @param {string} levelSlug
 * @param {VisualBeat} beat
 * @returns {Promise<Image|null>}
 */
async function matchFromLevelPack(levelSlug, beat) {
  try {
    return await matchImageFromPack(levelSlug, beat);
  } catch (error) {
    console.warn('[three-shot] LevelPack 匹配失败:', error.message);
    return null;
  }
}

/**
 * 生成单个镜头（带候选筛选）
 * @param {VisualBeat} beat
 * @param {Object} visualBible
 * @param {number} candidateCount
 * @param {AbortSignal} signal
 * @returns {Promise<Image>}
 */
async function generateShotWithCandidates(beat, visualBible, candidateCount, signal, sceneEvidence, sceneKey = '', semanticContract = null) {
  const prompt = buildShotPrompt(beat, visualBible, sceneEvidence);
  if (!prompt) return null;
  const cacheKey = `shot:${beat.type}:${hashString(`${sceneKey}|${prompt}`)}`;

  // Candidate calls are independent and concurrent. Each CogView slot performs
  // its own retry, so one slow or failed candidate cannot serialize the group.
  const candidateTasks = Array.from({ length: candidateCount }, async (_, i) => {
    try {
      const images = await generateCogViewImageSet({
        cacheKey: `${cacheKey}:${i}`,
        promptSpecs: [{
          prompt,
          caption: `${beat.type} ${i + 1}`,
          visualSpec: {
            evidenceText: sceneEvidence,
            evidenceDigest: hashString(sceneEvidence),
            shot: beat.type,
            semanticContract,
          },
        }],
        signal,
      });
      return images?.[0] ?? null;
    } catch (error) {
      if (signal?.aborted || String(error?.code ?? '').startsWith('GENERATION_')) throw error;
      console.warn(`[three-shot] 候选 ${i + 1} 生成失败:`, error.message);
      return null;
    }
  });
  const candidates = (await Promise.all(candidateTasks)).filter(Boolean);

  // 如果没有候选成功，返回 null
  if (candidates.length === 0) {
    return null;
  }

  // 筛选最佳候选
  const bestCandidate = await selectBestCandidate(candidates, visualBible, sceneEvidence, semanticContract);

  return bestCandidate;
}

/**
 * 构建单个镜头的提示词
 * @param {VisualBeat} beat
 * @param {Object} visualBible
 * @returns {string}
 */
export function buildShotPrompt(beat, visualBible, sceneEvidence = '') {
  const evidence = normalizeEvidence(sceneEvidence);
  const subject = normalizeEvidence(beat?.subject);
  const concreteSubject = /(?:当前所在空间全景|本回合发现的关键证据|本回合行动留下的物理后果)/u.test(subject)
    ? ''
    : subject;
  const groundedSubject = concreteSubject && evidence.includes(concreteSubject)
    ? concreteSubject
    : '';
  if (!evidence && !groundedSubject) return '';

  const palette = (visualBible?.palette ?? [])
    .map(normalizeEvidence)
    .filter((value) => value && evidence.includes(value));
  const materials = (visualBible?.materials ?? [])
    .map(normalizeEvidence)
    .filter((value) => value && evidence.includes(value));
  const groundedStyle = [...palette, ...materials].join('、');
  const shotInstruction = beat.type === 'space'
    ? '广角远景，呈现证据中明确存在的空间关系'
    : beat.type === 'evidence'
      ? '中近景，只呈现证据中明确存在的一项可见细节及其既有状态'
      : '人眼高度的连续视角，只复用证据中已存在的空间与物件';
  const rawPrompt = [
    `视觉证据：${evidence}`,
    groundedSubject ? `本镜头主体：${groundedSubject}` : '',
    groundedStyle ? `已证实的色彩或材质：${groundedStyle}` : '',
    shotInstruction,
    '不得增加证据未提及的任何内容，也不得推断证据没有陈述的变化',
    '真实环境摄影，无人物，无版式文字，无水印，16:9',
  ].filter(Boolean).join('。');
  return rawPrompt;
}

/**
 * 从候选中选择最佳图片
 * @param {Array<Image>} candidates
 * @param {Object} visualBible
 * @returns {Promise<Image>}
 */
async function selectBestCandidate(candidates, visualBible, sceneEvidence, semanticContract) {
  // 为每个候选计算质量分数
  const scored = await Promise.all(
    candidates.map(async (candidate) => {
      const quality = await evaluateImageQuality(candidate, visualBible, sceneEvidence, semanticContract);
      return { candidate, quality };
    }),
  );

  // 按分数排序，返回最高分
  scored.sort((a, b) => b.quality.score - a.quality.score);
  const best = scored[0];
  return best?.quality.score >= 80
    ? {
      ...best.candidate,
      perceptualHash: best.quality.perceptualHash,
      qualityVerified: true,
      qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
      semanticContractDigest: semanticContract?.digest ?? '',
      finalTextDigest: semanticContract?.finalTextDigest ?? '',
      finalTextFingerprint: semanticContract?.finalTextFingerprint ?? '',
    }
    : null;
}

/**
 * 评估图片质量
 * @param {Image} image - CogView 返回的图片对象 {id, url, source}
 * @param {Object} visualBible
 * @returns {Promise<number>} 0-100分
 */
async function evaluateImageQuality(image, visualBible, sceneEvidence, semanticContract) {
  // 生成的图片存储在磁盘，通过 id 读取 buffer 进行真实检查
  if (image?.source === 'generated' && image?.id) {
    try {
      const asset = await readGeneratedImageAsset(image.id);
      if (asset?.buffer) {
        const result = await checkImageQuality(asset.buffer, {
          minWidth: 1024,
          minHeight: 932,
          checkText: true,
          visualBible,
          visualSpec: {
            evidenceText: sceneEvidence,
            evidenceDigest: hashString(sceneEvidence),
            semanticContract,
          },
        });
        return {
          score: result.valid ? result.score : 0,
          perceptualHash: result.metrics.perceptualHash ?? '',
        };
      }
    } catch (error) {
      console.warn('[three-shot] 质量评估读取失败:', error.message);
      if (String(error?.code ?? '').startsWith('IMAGE_DETECTOR_')) throw error;
    }
  }

  // 无法检查的图片不能获得质量证书。
  return { score: 0, perceptualHash: '' };
}

function normalizeEvidence(value) {
  return String(value ?? '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function buildSceneEvidence(sceneCard, scene = {}) {
  if (String(scene.narrative || '').trim()) {
    // Final prose is the current camera, not the level-wide inventory. Other
    // rooms and possible device functions must not leak back into the shot.
    return selectDistributedEvidence(extractCurrentVisualEvidence(scene.narrative), 8)
      .map((item) => item.text).join('；').slice(0, 1200);
  }
  const facts = sceneCard?.levelFacts ?? {};
  const factValues = [
    ...(facts.allowedFacts ?? []),
    ...(facts.space ?? []).map((entry) => entry?.description ?? entry),
    ...(facts.materials ?? []).map((entry) => entry?.name ?? entry?.material ?? entry),
    ...(facts.lighting ?? []).map((entry) => entry?.description ?? entry?.type ?? entry),
    facts.spaceDescription,
  ];
  return [
    ...selectDistributedEvidence(extractCurrentVisualEvidence(scene?.narrative), 8).map((item) => item.text),
    ...extractCurrentVisualEvidence(scene?.situation).map((item) => item.text),
    ...extractCurrentVisualEvidence([scene?.statusText, ...(Array.isArray(scene?.changed) ? scene.changed : []), scene?.primaryAnomaly, scene?.temporaryAnchor].filter(Boolean).join('。')).map((item) => item.text),
    ...factValues,
    sceneCard?.action,
    sceneCard?.result,
    sceneCard?.newFact,
  ]
    .map(normalizeEvidence)
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index)
    .join('；')
    .slice(0, 1200);
}

/**
 * 创建占位图片
 * @param {VisualBeat} beat
 * @returns {Image}
 */
function createPlaceholderImage(beat) {
  return {
    url: createPlaceholderSvg(beat),
    source: 'placeholder',
    caption: `${beat.purpose}（占位图）`,
    alt: beat.subject,
  };
}

/**
 * 创建占位 SVG
 * @param {VisualBeat} beat
 * @returns {string} data:image/svg+xml URL
 */
function createPlaceholderSvg(beat) {
  const colors = {
    space: '#2c3e50',
    evidence: '#34495e',
    pressure: '#7f8c8d',
  };

  const color = colors[beat.type] || '#95a5a6';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450">
    <rect width="800" height="450" fill="${color}"/>
    <text x="400" y="225" font-family="sans-serif" font-size="20" fill="#ecf0f1" text-anchor="middle">
      ${beat.purpose}
    </text>
    <text x="400" y="255" font-family="sans-serif" font-size="14" fill="#bdc3c7" text-anchor="middle">
      ${beat.subject}
    </text>
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/**
 * 简单的字符串哈希函数
 */
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(36);
}
