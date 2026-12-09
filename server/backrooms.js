import * as cheerio from 'cheerio';
import crypto from 'node:crypto';
import { establishingWaterFrame, swimmingLandmark } from './images/establishing-frame.js';
import { definiteFootSurface, surfaceOnlyPhotograph, observedSwimmingOutline, wideFootingColour } from './images/shot-local-drawing.js';
import { assertVisualStageCapacity, newSceneSetReviewFloor } from './images/visual-provider-request.js';
import { neutralSurfaceDetail } from './images/surface-detail-color.js';
import { generateCogViewImageSet, readGeneratedImageAsset, readOwnedGeneratedSlots } from './cogview.js';
import { extractGroundedPortableItems } from './item-grounding.js';
import { levelSeeds, worldReferenceSeeds } from './levelSeeds.js';
import { buildProxyImageUrl, decorateExternalImage, fetchRemoteImage } from './images.js';
import { attachSourceContract, buildSourceContract, SOURCE_CONTRACT_VERSION } from './source-contract.js';
import { fetchArchivedFandomSupplement } from './lore-collector.js';
import { fetchMirahezeLevelData, translateLevelData } from './miraheze.js';
import { enhanceLevelWithFacts, getStableLevelIntro, needsLevelIntroUpdate, normalizeRuntimeLevel } from './level-enhancer.js';
import { getFinalPlayability } from './playability-filter.js';
import { levelResourceCache } from './level-resource-cache.js';
import { checkImageQuality, hammingDistance } from './images/quality-filter.js';
import { buildImageSemanticContract, buildCurrentSceneFinalText } from './images/semantic-gate.js';
import { extractCurrentVisualEvidence, describeObservedVisualConstraints, isSceneSettingEvidence, isFlatWaterEvidence, selectDistributedEvidence, selectPhotographicEvidence, photographicObjectNames, currentSceneCoreObjects } from './images/current-scene-evidence.js';
import { findAboveWaterVantage, WATER_SURFACE_VANTAGE_MARKER } from './images/current-scene-evidence.js';
import { selectWritingEvidence } from './narrative/writing-evidence.js';
import { buildKnowledgeFrame } from './narrative/knowledge-frame.js';
import { extractVisualCountLimits } from './images/scene-visual-review.js';
import { ensurePersonDetectorReady } from './images/person-detector.js';
import { applyImageRetryFeedback, recordImageRejection, clearImageRejection, incompleteImageSet, describeVisualMaterials, imageRejectionCodes } from './images/retry-feedback.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet, SCENE_IMAGE_QUALITY_VERSION } from './images/verified-candidates.js';
import { rebindPreviousSceneImages } from './images/rebind-previous-scene.js';
import { readSourceOriginalAsset } from './source-original-assets.js';
import { prepareSourceSceneCandidates, SOURCE_SCENE_CANDIDATE_VERSION } from './images/source-scene-candidates.js';
import { selectStationarySourceShots, sourceShotHints } from './images/stationary-source-selection.js';
import { selectSceneSource } from './scene-source.js';
import { validateSourceScope } from './source-turn-scope.js';
import { extractLoreSource, LORE_SOURCE_VERSION, hasCompleteLore } from './lore-source.js';
import { fetchCnWiki, CN_READONLY_ORIGIN } from './wiki-transport.js';
import { photographicFocusHint, photographicSceneCoreHint } from './images/photographic-focus.js';
import { createImageOperationSignal, assertImageOperationActive, withImageOperationSignal } from './images/image-operation-signal.js';
import { retainedReviewStore, RETAINED_REVIEW_VERSION } from './images/retained-review-store.js';
import { pixelObservationStore } from './images/pixel-observation-store.js';
import { VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION, PIXEL_OBSERVATION_VERSION, readRetainedSourceFraming } from './images/scene-visual-review.js';
import { sceneImageApprovalStore, stableImageApprovalJson } from './images/scene-image-approval-store.js';
import { interruptedImagePipeline, sceneImageSlotStore } from './images/scene-image-slots.js';
import { createGeneratedInspectionOverlap } from './images/generated-inspection-overlap.js';
import { currentGenerationBudget } from './generation-budget.js';
import { SCENE_IMAGE_CONTRACT_VERSION } from '../src/content-contract.js';
import { composeLevelTitle } from '../src/level-title.js';

const BASE_URL = 'https://backrooms-wiki-cn.wikidot.com';
const OFFICIAL_BRANCH_URLS = [BASE_URL, 'https://backrooms-wiki.wikidot.com'];
export const SCENE_IMAGE_CACHE_VERSION = 'scene-v19-original-ocr-source-bound';
export const SEMANTIC_CONTRACT_VERSION = '2026-07-27.contract.v3';
export const SCENE_IMAGE_CLIENT_BUDGET_MS = 125_000;
const PAGE_CACHE_MAX_SIZE = Math.max(50, Number(process.env.PAGE_CACHE_MAX_SIZE) || 200);
const pageCache = new Map();
const lastSuccessfulPageCache = new Map();
const levelFetchPromises = new Map();
const VERIFIED_GENERATED_POOL_MAX_SIZE = 120;
const verifiedGeneratedScenePools = new Map();
const rejectedReviewedImageIdentities = new Map();
const ownedImageBuilds = new Map();
const operationDigest = id => crypto.createHash('sha256').update(id).digest('hex');

/**
 * Keep every image that already passed the pixel and semantic gates for one
 * exact scene. A later retry fills only the missing shot slots instead of
 * throwing away good work and waiting for a perfect 3/3 batch by chance.
 */
export function mergeVerifiedGeneratedScenePool(
  poolKey,
  images = [],
  expectedSemanticDigest = '',
) {
  const key = String(poolKey ?? '').trim();
  if (!key) return [];

  const currentApproval = (image) => image?.qualityVerified === true
    && image.qualityVersion === SCENE_IMAGE_QUALITY_VERSION
    && (!expectedSemanticDigest || image.semanticContractDigest === expectedSemanticDigest)
    && !rejectedReviewedImageIdentities.get(key)?.has(sceneImageIdentity(image));
  // A stale high score cannot block a new, correctly inspected candidate.
  // Recheck retained entries too, not only this request's incoming images.
  const slots = new Map([...(verifiedGeneratedScenePools.get(key) ?? [])]
    .filter(([, image]) => currentApproval(image)));
  const candidates = [...(Array.isArray(images) ? images : [])]
    .filter((image) => currentApproval(image) && Number.isInteger(image?.promptSlot))
    .filter((image) => image.promptSlot >= 0 && image.promptSlot < 3)
    .filter((image) => (
      !expectedSemanticDigest
      || image.semanticContractDigest === expectedSemanticDigest
    ))
    .sort((a, b) => Number(b.qualityScore ?? 0) - Number(a.qualityScore ?? 0));

  for (const image of candidates) {
    const duplicateInAnotherSlot = image.perceptualHash && [...slots.entries()].some(
      ([slot, existing]) => (
        slot !== image.promptSlot
        && existing?.perceptualHash
        && hammingDistance(existing.perceptualHash, image.perceptualHash) <= 5
      ),
    );
    if (duplicateInAnotherSlot) continue;

    const existing = slots.get(image.promptSlot);
    if (!existing || Number(image.qualityScore ?? 0) > Number(existing.qualityScore ?? 0)) {
      slots.set(image.promptSlot, image);
    }
  }

  verifiedGeneratedScenePools.delete(key);
  verifiedGeneratedScenePools.set(key, slots);
  while (verifiedGeneratedScenePools.size > VERIFIED_GENERATED_POOL_MAX_SIZE) {
    const oldestKey = verifiedGeneratedScenePools.keys().next().value;
    if (oldestKey === undefined) break;
    verifiedGeneratedScenePools.delete(oldestKey);
  }

  return [...slots.values()].sort((a, b) => a.promptSlot - b.promptSlot);
}

export function discardReviewedImages(binding, images = [], rejections = []) {
  if (!binding || !images.length) return;
  const rejected = rejectedReviewedImageIdentities.get(binding) ?? new Set();
  for (const image of images) {
    if (Number.isInteger(image?.promptSlot)) {
      if (image.source === 'generated') verifiedGeneratedScenePools.get(binding)?.delete(image.promptSlot);
      recordImageRejection(binding, image.promptSlot, ['joint_review_mismatch']);
      recordImageRejection(binding, image.promptSlot, rejections.find((item) => item.image === image)?.issues ?? []);
    }
    rejected.add(sceneImageIdentity(image));
  }
  rejectedReviewedImageIdentities.delete(binding);
  rejectedReviewedImageIdentities.set(binding, rejected);
  while (rejectedReviewedImageIdentities.size > VERIFIED_GENERATED_POOL_MAX_SIZE) {
    rejectedReviewedImageIdentities.delete(rejectedReviewedImageIdentities.keys().next().value);
  }
}

function normalizeCachedLevelContracts(level = {}) {
  const sourceCurrent = level?.sourceContract?.version === SOURCE_CONTRACT_VERSION;
  const semanticCurrent = level?.semanticContract?.version === SEMANTIC_CONTRACT_VERSION;
  if (
    level?.summarySource !== 'wiki'
    || (sourceCurrent && semanticCurrent)
  ) {
    return attachLevelSemanticContract(normalizeRuntimeLevel(level));
  }

  const sourceText = normalizeSpace([...(level.summary ?? []), ...(level.blocks ?? [])].join(' '));
  const archetypeKey = chooseDynamicArchetype(sourceText);
  const archetype = DYNAMIC_LEVEL_ARCHETYPES[archetypeKey] ?? DYNAMIC_LEVEL_ARCHETYPES.default;
  const normalizedBase = {
    ...level,
    ...(isDynamicLevel(level) ? {
      difficulty: archetype.difficulty,
      visualPrompt: archetype.visualPrompt,
    } : {}),
  };
  const sourced = sourceCurrent
    ? normalizedBase
    : attachSourceContract(normalizedBase, { worldReferences: worldReferenceSeeds });
  return attachLevelSemanticContract(normalizeRuntimeLevel(sourced));
}

function setPageCacheEntry(slug, entry) {
  if (pageCache.has(slug)) {
    pageCache.delete(slug);
  } else if (pageCache.size >= PAGE_CACHE_MAX_SIZE) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey !== undefined) {
      pageCache.delete(oldestKey);
    }
  }
  pageCache.set(slug, entry);
}
const persistentLevelCacheReady = levelResourceCache.list()
  .then((levels) => {
    for (const level of levels) {
      if (level?.slug && !lastSuccessfulPageCache.has(level.slug)) {
        const entry = {
          // Hydration is I/O, not a request to compile all 200 articles.
          // The selected level still passes normalizeRuntimeLevel on use.
          level,
          fetchedAt: Date.parse(level.loreSource?.transport?.fetchedAt || '') || 0,
        };
        lastSuccessfulPageCache.set(level.slug, entry);
        if (hasCompleteLore(level)) setPageCacheEntry(level.slug, entry);
      }
    }
  })
  .catch((error) => {
    console.warn('[backrooms] persistent level cache unavailable:', error.message);
  });
export async function ensureLevelCacheReady() { await persistentLevelCacheReady; }
let worldCompendiumPromise;
const onlineLevelHintMap = new Map();
let onlineLevelIndexPromise;
let onlineLevelIndexExpiresAt = 0;

const ONLINE_LEVEL_INDEX_SOURCES = [
  '/normal-levels-i',
  '/normal-levels-cn-i',
  '/normal-levels-cn-ii',
  '/sub-layers',
  '/sub-layers-cn',
  '/enigmatic-levels',
  '/enigmatic-series-cn',
];

const ONLINE_LEVEL_INDEX_TTL_MS = 1000 * 60 * 30;
const PAGE_CACHE_TTL_MS = Math.max(
  1000 * 60 * 20,
  Number(process.env.PAGE_CACHE_TTL_MS) || 1000 * 60 * 60 * 24,
);
const WIKI_FETCH_TIMEOUT_MS = Number(process.env.WIKI_FETCH_TIMEOUT_MS) || 12000;
const WIKI_FETCH_RETRIES = Math.max(1, Number(process.env.WIKI_FETCH_RETRIES) || 2);
const FAST_INDEX_FETCH_TIMEOUT_MS = Number(process.env.FAST_INDEX_FETCH_TIMEOUT_MS) || 4200;
const FAST_RANDOM_LEVEL_TIMEOUT_MS = Number(process.env.FAST_RANDOM_LEVEL_TIMEOUT_MS) || 3500;
const FAST_LEVEL_FETCH_TIMEOUT_MS = Number(process.env.FAST_LEVEL_FETCH_TIMEOUT_MS) || 4800;
const OPENING_LEAD_MEMORY_LIMIT = 6;
const openingLeadMemory = new Map();

const OPENING_VISUAL_LEVELS = new Set(['level-1', 'level-2', 'level-5', 'level-7', 'level-9', 'level-11', 'level-13', 'level-37']);

const LEVEL_IMPRESSIONS = {
  'level-1': [
    { text: '这里不像废弃停车场，更像一台还在运转的旧机器，你每走一步，都会觉得自己只是它齿轮之间的一粒沙。', author: 'M.E.G. 勘察员 梁峥' },
    { text: '别把这里当成空房间，它会记住脚步声，也会记住谁在回头。', author: '失联记录员 谢宁' },
  ],
  'level-2': [
    { text: '热、锈和蒸汽把人烤得像一颗快裂开的螺栓；你不是在穿过管道，你是在穿过某种工业化的恶意。', author: '无名流浪者“灰炉”' },
    { text: '先闻到铁锈，再听见阀门，最后才意识到那不是机器的呼吸，是你自己的恐惧开始学会回声。', author: '物流组残页摘录' },
  ],
  'level-5': [
    { text: '这里最可怕的不是旧酒店，而是它一直装得像还能接待客人。', author: '夜班前台 莫青' },
    { text: '地毯会吞掉你的脚步，墙纸会替你保留余味，等你离开时，整层楼都像已经认识你。', author: '旅客日志 07 号' },
  ],
  'level-7': [
    { text: '那片黑水从不真正平静，它只是耐心，耐心到让人误以为自己还能选择。', author: '潜行者 冉舟' },
    { text: '如果你听见水声变轻，不要高兴，那通常意味着有更大的东西正在下面转身。', author: '失温者 手写便条' },
  ],
  'level-9': [
    { text: '这地方像一幅被人擦掉住户之后的郊区画，房子还在，生活却只剩壳。', author: 'M.E.G. 夜巡员 顾逢' },
    { text: '路灯越安静，我越不敢靠近窗子，因为安静本身就像有人正在里面屏住呼吸。', author: '拾荒人 周惟' },
  ],
  'level-11': [
    { text: '看上去最像城市的一层，往往最擅长伪装成文明还没死透。', author: '交易站联络员 唐越' },
    { text: '玻璃幕墙会把你照得很清楚，却从不肯告诉你这座城里还有没有第二个活人。', author: '旧街区信使 林稷' },
  ],
  'level-13': [
    { text: '这里把重复做成了刀，先一点点削去距离感，再把方向感整块剜走。', author: '公寓勘测员 “门牌匠”' },
    { text: '别相信你记住的门牌；等你第二次路过，它多半已经替自己换过位置。', author: '失踪住户留言' },
  ],
  'level-37': [
    { text: '白瓷砖和温水看着像安慰，实际上只是把危险洗得太干净，干净到你来不及起疑。', author: '泳池边的无名纸条' },
    { text: '这里的光会让人想靠近水，但越接近，就越分不清脚下到底是浅池、深坑，还是另一扇门。', author: '漂流者 裴珊' },
  ],
};

const OPENING_ENVIRONMENT = {
  'level-1': '荧光灯在低矮天花板下忽明忽暗，光落到混凝土地面时像一层发白的脏水。空气里混着潮纸板、旧机油和霉味，远处偶尔有金属滚动声贴着空旷车道慢慢传来。',
  'level-2': '裸露管道把热气和铁锈味一起压进肺里，墙面发烫，蒸汽从阀门缝里一阵阵吐出来。头顶灯光偏橙，连影子都像被高温烤得发皱。',
  'level-5': '旧酒店的走廊闷得发潮，墙纸边缘轻微卷起，吊灯洒下浑浊发黄的光。厚地毯吞掉大半脚步声，只把剩下的一点拖成尾随般的回音。',
  'level-7': '黑水在平台边缘缓慢拍打，潮冷和盐腥味顺着裤脚往上贴。头顶空洞高得看不见尽头，任何一点水声都会被拉成长长一条，像有东西在深处替你接住回音。',
  'level-9': '夜色把街道压得又平又长，路灯吐出失温的橙光，草坪和门廊都安静得过分完整。房子的轮廓看上去像还住着人，可窗后那片黑却没有半点生活留下的杂音。',
  'level-11': '空旷街区亮得过分干净，玻璃幕墙把灰白天光磨成冷色，风在楼缝间穿行，却带不来任何真正属于城市的热气、车声或人声。',
  'level-13': '公寓走廊里弥漫着久未开窗的闷潮，米白墙面和旧门牌排得过分整齐。灯罩泛黄，门缝黑得发实，连拐角后的沉默都像被人提前摆好。',
  'level-37': '白瓷砖把反光折得刺眼，温水漫过脚边时只起一层极浅的纹路。潮气把回声泡软了，远近感被洗得发空，像整片空间都泡在过亮的梦里。',
};

const OPENING_HOOKS = {
  'level-1': '左前方一排承重柱后的影子更深，像还连着更宽的车道；右手边半塌的货架和板条箱堆得杂乱，里面也许有被遗漏的补给。',
  'level-2': '前方交汇的管道口更热，像有设备仍在运转；右侧一扇较冷的检修门背后则安静得反常，像能通往少人经过的支路。',
  'level-5': '走廊尽头那盏忽明忽暗的吊灯下像有一扇半掩的门，左侧更厚的地毯则把声音全吃了进去，像在故意遮住什么。',
  'level-7': '左侧更暗的水面下像藏着较浅的平台边缘，右前方传回来的回声却更空，像能通向一处更大的水域，或者一段正在下沉的结构。',
  'level-9': '街对面那户窗帘没拉严的房子像还留着一点室内光痕，左侧草坪上却有一道被拖拽过的湿痕，像有什么东西刚从门廊退回屋里。',
  'level-11': '街口更亮的玻璃楼后可能有制高点，背风巷道里几处不合时宜的反光则像被遗落的容器、补给，或者更糟的诱饵。',
  'level-13': '前方一扇门缝里透出较暖的光，背后的拐角却比先前更安静，像空间刚刚把某一段距离悄悄折了起来。',
  'level-37': '左侧水纹更碎的区域像藏着台阶或浅池，远处那道被白光切开的拐角又太过整齐，像能通往另一组完全不同的房间。',
};

const OPENING_WARNING_LINES = {
  'level-1': '你很快意识到，这里最先背叛人的不是实体，而是距离感本身。亮处未必安全，安静处也未必空着，所有看似普通的阴影都像在等你先低估它。',
  'level-2': '这里没有哪一口空气是白给的。热度、噪音和岔路一起推着判断偏斜，任何一次仓促转身都可能把你送到更烫、更窄、也更难退回来的地方。',
  'level-5': '这层楼最恶毒的地方，在于它总装得像还愿意照常营业。门牌、前台、楼梯和吊灯下的暗影都在诱导你相信再往前一步就能找到答案。',
  'level-7': '这里真正危险的不是看见什么，而是不知道水面以下已经发生了多少变化。深浅、距离和声音都会被慢慢洗花，等你反应过来时，退路常常已经不在原处。',
  'level-9': '这一层看上去最像“还能住人”的地方，也最容易让人误把熟悉当成安全。门廊、车道和修剪整齐的草坪都像布景，唯一不愿意配合演出的，是那些过分安静的窗子。',
  'level-11': '这里像城市，却只有城市的外壳。街道、橱窗和高楼都在正常站立，唯独生活被抽得一干二净，所以每一处过分的整洁都像伪装。',
  'level-13': '真正要命的不是哪一扇门后面有东西，而是重复本身正在慢慢磨钝判断。你记住的门牌、转角和步数，未必还肯为下一分钟作证。',
  'level-37': '看上去越平静的水面，越容易把深浅和去路一起洗花。这里最危险的不是直观的恶意，而是那种过分干净、过分松弛的邀请。',
};

const NOISE_PATTERNS = [
  /[^\s，。！？；]{1,24}\s*\[\d{2}\/\d{2}\/\d{2}(?:\s*[（(][^)\]）]{0,8}[)）])?\]\s*/giu,
  /(?:help\s*me|标题党|地下广场|找不到回去的路|被困在北京地下|古明地恋和我结婚吧|今风岁月|麦当劳的深处竟然有)/giu,
  /从\s*2026\s*年\s*5\s*月\s*20\s*日起[^。]*(?:后室英文维基|层级等级|component:level-class|component:old-level-class)[^。]*。?/giu,
  /最终的结果是[^。]*(?:component:level-class|component:old-level-class)[^。]*。?/giu,
  /除了外形有所变化[^。]*(?:环境危害分级|自定义维度|请译者自行甄别)[^。]*。?/giu,
  /请译者自行甄别。?/giu,
  /过去\s*24\s*小时里[^。]*(?:编辑内容|冲突|冗余|不必要)[^。]*。?/giu,
  /信息或许已过时[^。]*。?/giu,
  /如果你不喜欢新版的样式，想要用回旧版的红色边框色，只需要在你的页面中与组件一同引入下方的代码[:：]?/giu,
  /如果你不喜欢新版的样式/giu,
  /想要用回旧版的红色边框色/giu,
  /该组件支持简繁切换，如下方代码所示[:：]?/giu,
  /该组件支持简繁切换/giu,
  /如下方代码所示[:：]?/giu,
  /只需要在你的页面中与组件一同引入下方的代码[:：]?/giu,
  /引入下方的代码[:：]?/giu,
  /如需.+?其他用法.+?请参阅.+?消歧义页面/giu,
  /请参阅.+?消歧义页面/giu,
  /消歧义页面/giu,
  /其他用法/giu,
];

function hashString(value = '') {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 33 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function sleep(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickRotatingIndex(length, seed = '', scope = '') {
  if (!Number.isFinite(length) || length <= 0) {
    return 0;
  }

  const key = String(scope || 'default');
  const history = openingLeadMemory.get(key) ?? [];
  const start = hashString(String(seed)) % length;
  for (let offset = 0; offset < length; offset += 1) {
    const index = (start + offset) % length;
    if (!history.includes(index)) {
      const nextHistory = [...history, index].slice(-OPENING_LEAD_MEMORY_LIMIT);
      openingLeadMemory.set(key, nextHistory);
      return index;
    }
  }

  openingLeadMemory.set(key, [start]);
  return start;
}

async function fetchWiki(url, options = {}) {
  if (new URL(url).origin === BASE_URL) return fetchCnWiki(url, options);
  const timeoutMs = Math.max(2000, Number(options.timeoutMs ?? WIKI_FETCH_TIMEOUT_MS) || WIKI_FETCH_TIMEOUT_MS);
  const retries = Math.max(1, Number(options.retries ?? WIKI_FETCH_RETRIES) || WIKI_FETCH_RETRIES);
  const externalSignal = options?.signal;
  let lastError;

  for (let attempt = 0; attempt < retries; attempt += 1) {
    externalSignal?.throwIfAborted?.();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, controller.signal])
      : controller.signal;

    try {
      return await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 Codex Backrooms Game' },
        signal,
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw externalSignal.reason ?? error;
      }
      if (error?.name === 'AbortError') {
        lastError = new Error(`wiki_fetch_timeout:${timeoutMs}`);
      } else {
        lastError = error;
      }
      if (attempt < retries - 1) {
        await sleep(180 * (attempt + 1));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error('wiki_fetch_failed');
}

function decodeHtml(text) {
  return String(text ?? '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

export function stripNoiseText(text) {
  let normalized = decodeHtml(text);
  for (const pattern of NOISE_PATTERNS) {
    pattern.lastIndex = 0;
    normalized = normalized.replace(pattern, ' ');
  }

  return normalized
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？；：])/g, '$1')
    .trim();
}

function normalizeSpace(text) {
  return stripNoiseText(text);
}

export function normalizeLevelTextCollection(value, limit = 24) {
  const candidates = Array.isArray(value) ? value : [value];
  const normalized = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const raw = typeof candidate === 'string'
      ? candidate
      : candidate && typeof candidate === 'object'
        ? candidate.content ?? candidate.text ?? candidate.title ?? ''
        : '';
    for (const part of String(raw).split(/\n\s*\n+/u)) {
      const text = normalizeSpace(part);
      const key = text.replace(/\s+/gu, '').toLowerCase();
      if (!text || seen.has(key)) continue;
      seen.add(key);
      normalized.push(text);
      if (normalized.length >= limit) return normalized;
    }
  }
  return normalized;
}

function compactBlock(text, maxLength = 260) {
  const value = normalizeSpace(text);
  if (value.length <= maxLength) {
    return value;
  }

  const shortened = value.slice(0, maxLength);
  const lastBreak = Math.max(
    shortened.lastIndexOf('。'),
    shortened.lastIndexOf('，'),
    shortened.lastIndexOf('；'),
    shortened.lastIndexOf(' '),
  );

  const cut = lastBreak > 80 ? lastBreak : maxLength;
  return `${shortened.slice(0, cut).trim()}……`;
}

function cleanArchiveDescriptionLine(text = '') {
  return normalizeSpace(text)
    .replace(/(?<=[\p{Script=Han}”」』)])\d{1,2}(?=[，。！？；：])/gu, '')
    .replace(/(?<=[\p{Script=Han}”」』)])\d{1,2}(?=(?:其|该|此|这|并|而|但|同时|通常|其中))/gu, '')
    .replace(/是一处广袤无垠的公园\d*其为/gu, '是一处')
    .replace(/^这公园本是一片，园内/u, '公园内')
    .replace(/^抬头看到/u, '')
    .replace(/是一处其为/gu, '是一处')
    .replace(/是一个其为/gu, '是一个')
    .replace(/为一处其为/gu, '为一处')
    .replace(/。，/gu, '。')
    .trim();
}

function isNoiseBlock(text) {
  const value = normalizeSpace(text);

  if (!value || value.length < 18) {
    return true;
  }

  if (/(\[\[include|@import|module css|local--code|--theme-|wikidot|component token|ant design|简繁切换|代码所示|消歧义|请参阅|其他用法|^import\s|^export\s)/iu.test(value)) {
    return true;
  }

  if (/(?:后室英文维基开始使用层级等级|全面替代此组件|component:level-class|component:old-level-class|环境危害分级|请译者自行甄别)/iu.test(value)) {
    return true;
  }

  if (/^Level\s*\d+\s*-\s*["“「『]?/iu.test(value)) {
    return true;
  }

  if (/^[-—]\s*出自/iu.test(value)) {
    return true;
  }

  if (/(系列在线电子书|常见误解|警示寓言|两栖动物生存本能)/u.test(value)) {
    return true;
  }

  if (/^(一张|图片|图像).*(照片|图像)/u.test(value)) {
    return true;
  }

  if (/^Level\s*\d+\s*中.{0,24}(照片|走廊|房间|住房|大门|入口)。?$/u.test(value)) {
    return true;
  }

  if (/^(评分|著作信息|语言|标签|如何使用|目录|页面信息|附件|评论|源代码)/u.test(value)) {
    return true;
  }

  if (
    /(?:«|»|<<|>>)\s*Level|Level\s*[A-Z0-9.\-]+\s*[|｜]\s*Level|^(?:上一篇|下一篇|上一层|下一层|导航)[:：]?/iu.test(
      value,
    )
  ) {
    return true;
  }

  if (/(?:发现日志|探索日志|采访记录|开始记录|记录开始|记录结束|摄像机)/u.test(value)) {
    return true;
  }

  if (/\[[0-9]{2}\/[0-9]{2}\/[0-9]{2}(?:\s*[（(][^)）]{0,8}[)）])?\]/u.test(value)) {
    return true;
  }

  if (/[^\s，。！？；]{1,24}\s*\[[0-9]{2}\/[0-9]{2}\/[0-9]{2}[^\]]*\]/u.test(value)) {
    return true;
  }

  if (/(?:help\s*me|标题党|地下广场|找不到回去的路|被困在北京地下|古明地恋和我结婚吧|今风岁月|麦当劳的深处竟然有)/iu.test(value)) {
    return true;
  }

  return NOISE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

function extractDescriptionBlocks(root, $) {
  const collected = [];
  let inDescription = false;

  root.find('h1,h2,h3,p,li').each((_, element) => {
    const node = $(element);

    if (node.is('h1,h2,h3')) {
      inDescription = detectArchiveSection(node.text()) === 'description';
      return;
    }

    if (!inDescription) {
      return;
    }
    if (node.closest('.scp-image-caption,.image-container,figure,.collapsible-block,.list-pages-box').length > 0) {
      return;
    }

    const line = cleanArchiveDescriptionLine(node.text());
    if (line && !isNoiseBlock(line) && !isNarrativeArchiveLine(line)) {
      collected.push(line);
    }
  });

  return uniqueBy(collected, (line) => line);
}

function pickRoot($) {
  const articleText = normalizeSpace($('.article-contents').text());
  if (articleText.length > 200) {
    return $('.article-contents').first().clone();
  }

  return $('#page-content').first().clone();
}

function normalizeImageUrl(src) {
  if (!src) {
    return '';
  }

  let normalized = decodeHtml(src).trim();
  if (normalized.startsWith('//')) {
    normalized = `https:${normalized}`;
  } else if (normalized.startsWith('/')) {
    normalized = new URL(normalized, BASE_URL).href;
  }

  return normalized.replace(/^http:\/\//iu, 'https://');
}

function isOfficialLevelImage(url, slug) {
  if (!url) {
    return false;
  }

  try {
    const parsed = new URL(url);
    const isBackroomsHost = /(^|\.)backrooms-wiki(?:-cn)?\.(?:wdfiles\.com|wikidot\.com)$/iu.test(parsed.hostname);
    const isLocalFile = /\/local--files\//iu.test(parsed.pathname);
    const matchesSlug = new RegExp(`(?:^|/)(?:archived:)?${slug}(?:/|$)`, 'iu').test(parsed.pathname);
    return isBackroomsHost && isLocalFile && matchesSlug;
  } catch {
    return false;
  }
}

function isBackroomsImageHost(url) {
  if (!url) {
    return false;
  }

  try {
    const parsed = new URL(url);
    return /(^|\.)backrooms-wiki(?:-cn)?\.(?:wdfiles\.com|wikidot\.com)$/iu.test(parsed.hostname);
  } catch {
    return false;
  }
}

function isUsefulImage(url) {
  return (
    Boolean(url) &&
    !/(flag|avatar|black\.png|null\.png|placeholder|spacer|pixel|logo|svg|icon|button|share|license)/iu.test(url)
  );
}

function cleanImageCaption(text = '', fallback = '') {
  const caption = normalizeSpace(text || fallback).replace(/\.[a-z0-9]{2,5}$/iu, '').trim();
  return caption || fallback;
}

async function fetchBranchGallery(baseUrl, slug, label, options = {}) {
  try {
    const timeoutMs = Math.max(1500, Number(options.timeoutMs ?? WIKI_FETCH_TIMEOUT_MS) || WIKI_FETCH_TIMEOUT_MS);
    const retries = Math.max(1, Number(options.retries ?? 1) || 1);
    const response = await fetchWiki(`${baseUrl}/${slug}`, {
      timeoutMs,
      retries,
    });

    if (!response.ok) {
      return [];
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    const root = pickRoot($);
    root.find(
      'style,script,iframe,pre,code,form,textarea,.footnotes-footer,.creditRate,.code,.collapsible-block,.list-pages-box,.licensebox,.page-rate-widget-box,.toc,.options,.iframe-container,#comments,.comments,.comments-box,.forum-thread-box,.forum-thread-container,.thread-container,.discussion,.page-comments,.rate-box-with-credit',
    ).remove();
    root.find('sup.footnoteref,a.footnoteref,del,s').remove();
    root.find('[style]').filter((_, element) => {
      return /line-through/i.test($(element).attr('style') || '');
    }).remove();

    return extractOfficialPageGallery(root, $, slug, label);
  } catch {
    return [];
  }
}

function extractOfficialPageGallery(root, $, slug, label) {
  const galleryFromBlocks = root
    .find('.scp-image-block, .image-container, figure')
    .map((_, element) => {
      const container = $(element);
      const src = normalizeImageUrl(container.find('img').first().attr('src'));
      const alt = container.find('img').first().attr('alt') || '';
      const caption =
        container.find('.scp-image-caption').text() ||
        container.find('figcaption').text() ||
        alt ||
        `${label} 档案图像`;

      return {
        url: src,
        caption: cleanImageCaption(caption, `${label} 档案图像`),
      };
    })
    .get();

  const galleryFromImages = root
    .find('img')
    .map((_, element) => {
      const image = $(element);
      const src = normalizeImageUrl(image.attr('src'));
      const alt = image.attr('alt') || '';
      return {
        url: src,
        caption: cleanImageCaption(alt, `${label} 档案图像`),
      };
    })
    .get();

  const merged = uniqueBy([...galleryFromBlocks, ...galleryFromImages], (item) => item.url).filter((item) => isUsefulImage(item.url));
  // Directly embedded source images may be hosted in a sandbox/image CDN.
  // These are candidates, not quality certificates: pixel/current-scene gates
  // still run before display. Do not include arbitrary linked related pages.
  const embeddedHosts = new Set(['img.imagebed.pro', 'brsandbox-mini.wikidot.com', 'brsandbox-pro.wikidot.com']);
  const strict = merged.filter((item) => isOfficialLevelImage(item.url, slug)
    || embeddedHosts.has(new URL(item.url).hostname));
  return strict.slice(0, 12);
}

function uniqueBy(items, getKey) {
  const seen = new Set();
  return items.filter((item) => {
    const key = getKey(item);
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function normalizeInternalHref(href = '') {
  const value = decodeHtml(href).trim();
  if (!value) {
    return '';
  }

  try {
    const parsed = new URL(value, BASE_URL);
    if (![new URL(BASE_URL).hostname, new URL(CN_READONLY_ORIGIN).hostname].includes(parsed.hostname)) {
      return '';
    }
    return parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isOnlineLevelPath(pathname = '') {
  return /^\/(?:alternative:)?level[-a-z0-9:]+$/iu.test(pathname);
}

function pathToSlug(pathname = '') {
  return pathname.replace(/^\//, '').trim();
}

function buildSlugLabel(slug = '') {
  const cleaned = String(slug).replace(/^alternative:/iu, '');
  const normalized = /^level-c-/iu.test(cleaned)
    ? cleaned.replace(/^level-c-/iu, 'Level C-')
    : cleaned.replace(/^level-/iu, 'Level ');
  return normalized
    .split('-')
    .map((part, index) => (index === 0 ? part : /^\d+$/.test(part) ? part : part.toUpperCase()))
    .join('-')
    .trim();
}

function extractIndexEntryAlias(anchorText = '', rowText = '') {
  const remainder = normalizeSpace(rowText)
    .replace(normalizeSpace(anchorText), '')
    .replace(/^[-—–:：\s]+/u, '')
    .replace(/^\[[^\]]+\]\s*/u, '')
    .trim();
  return remainder ? compactBlock(remainder, 60).replace(/^["“「『]|["”」』]$/gu, '').trim() : '';
}

export function extractIndexEntriesFromPage(html = '') {
  const $ = cheerio.load(html);
  const root = $('#page-content').first();
  const entries = [];

  root.find('a').each((_, element) => {
    const anchor = $(element);
    const pathname = normalizeInternalHref(anchor.attr('href'));
    if (!isOnlineLevelPath(pathname)) {
      return;
    }

    const container = anchor.closest('li, p, td, div').first();
    const rowText = normalizeSpace(container.text() || anchor.parent().text() || anchor.text());
    if (/数据收集中|数据缺失|待补完|待撰写|占位页|\bNO\s*DATA\b/iu.test(rowText)) {
      return;
    }

    const anchorText = normalizeSpace(anchor.text()) || buildSlugLabel(pathToSlug(pathname));
    entries.push({
      slug: pathToSlug(pathname),
      label: anchorText,
      alias: extractIndexEntryAlias(anchorText, rowText),
      rowText,
    });
  });

  return uniqueBy(entries, (entry) => entry.slug);
}

async function fetchOnlineLevelIndex(options = {}) {
  const now = Date.now();
  if (onlineLevelIndexPromise && onlineLevelIndexExpiresAt > now) {
    return onlineLevelIndexPromise;
  }

  const timeoutMs = Math.max(1500, Number(options.timeoutMs ?? WIKI_FETCH_TIMEOUT_MS) || WIKI_FETCH_TIMEOUT_MS);
  const retries = Math.max(1, Number(options.retries ?? 2) || 2);
  const maxSources = Math.max(1, Math.min(ONLINE_LEVEL_INDEX_SOURCES.length, Number(options.maxSources ?? ONLINE_LEVEL_INDEX_SOURCES.length) || ONLINE_LEVEL_INDEX_SOURCES.length));
  const sourcePaths = ONLINE_LEVEL_INDEX_SOURCES.slice(0, maxSources);

  onlineLevelIndexPromise = (async () => {
    const settled = await Promise.allSettled(
      sourcePaths.map(async (path) => {
        const response = await fetchWiki(`${BASE_URL}${path}`, {
          timeoutMs,
          retries,
        });

        if (!response.ok) {
          throw new Error(`index_fetch_failed:${path}`);
        }

        return extractIndexEntriesFromPage(await response.text());
      }),
    );

    const pages = settled
      .filter((item) => item.status === 'fulfilled')
      .map((item) => item.value);
    const entries = uniqueBy(pages.flat(), (entry) => entry.slug);
    if (entries.length === 0) {
      throw new Error('index_fetch_all_failed');
    }
    onlineLevelHintMap.clear();
    for (const entry of entries) {
      onlineLevelHintMap.set(entry.slug, entry);
    }
    onlineLevelIndexExpiresAt = Date.now() + ONLINE_LEVEL_INDEX_TTL_MS;
    return entries;
  })().catch((error) => {
    onlineLevelIndexPromise = null;
    onlineLevelIndexExpiresAt = 0;
    throw error;
  });

  return onlineLevelIndexPromise;
}

function buildProxyVariantUrl(target, sceneKey = '', slot = 0, variant = '') {
  const token = variant ? `${sceneKey}:${variant}` : sceneKey;
  return appendVariant(buildProxyImageUrl(target), token, slot);
}

function buildImageFallbackUrls(images = [], sceneKey = '', slot = 0, picked = null) {
  return uniqueBy(
    images
      .filter((image) => image?.target && image.target !== picked?.target)
      .map((image, index) =>
        buildProxyVariantUrl(image.target, sceneKey, slot, `${hashString(`${image.target}|${sceneKey}|${slot}|${index}`).toString(36)}`),
      ),
    (item) => item,
  ).slice(0, 4);
}

function appendVariant(url = '', sceneKey = '', slot = 0) {
  const value = String(url ?? '');
  if (!value) {
    return value;
  }

  const joiner = value.includes('?') ? '&' : '?';
  return `${value}${joiner}variant=${encodeURIComponent(`${sceneKey}:${slot}`)}`;
}

function summarizeBlocks(blocks) {
  return uniqueBy(blocks.map(normalizeSpace), (block) => block)
    .filter((block) => !isNoiseBlock(block))
    .filter((block) => !isTransitionArchiveLine(block) && !isNarrativeArchiveLine(block))
    .slice(0, 10);
}

function normalizeArchiveHeading(line = '') {
  return normalizeSpace(line)
    .toLowerCase()
    .replace(/[：:]/g, '')
    .replace(/^[|｜·•#\-—_\s]+|[|｜·•#\-—_\s]+$/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function detectArchiveSection(line = '') {
  const heading = normalizeArchiveHeading(line);
  if (!heading) {
    return '';
  }

  if (
    /^(?:描述|简介|概要|概述|介绍|环境|description|overview|leveldescription|about)$/iu.test(heading)
  ) {
    return 'description';
  }
  if (
    /^(?:生存难度|生存等级|难度|class|survivaldifficulty)$/iu.test(heading)
  ) {
    return 'difficulty';
  }
  if (
    /^(?:危害|危险|威胁|异常|hazards?|threats?)$/iu.test(heading)
  ) {
    return 'hazard';
  }
  if (
    /^(?:实体|生物|entities?|entity)$/iu.test(heading)
  ) {
    return 'entity';
  }
  if (
    /^(?:入口|进入方式|entrances?|entry)$/iu.test(heading)
  ) {
    return 'entrance';
  }
  if (
    /^(?:出口|离开方式|exits?)$/iu.test(heading)
  ) {
    return 'exit';
  }

  return '';
}

function isTransitionArchiveLine(line = '') {
  const value = normalizeSpace(line);
  return /(?:进入方式|离开方式|传送至此处|传送至本层|来到本层|抵达本层|通往其他层级|返回前厅|有可能切入|可能切入|在[^。]{0,48}中切入|若于[^。]{0,64}(?:传送|切入)|(?:入口|出口)通往)/u.test(
    value,
  );
}

function isNarrativeArchiveLine(line = '') {
  const value = normalizeSpace(line);
  if (/^[“"「『]/u.test(value)) {
    return true;
  }
  if (/(?:^|[，。！？；：])(?:如果|若|当)?你(?:正|刚|曾|还|已|在|要|会|能|想|看|听|说|走|跑|找|感觉|发现|记得|不知道|已经|终于|现在|当时|这里|那里|这|那|们)?/u.test(value)) {
    return true;
  }
  return /^(?:你|我|我们|俺|余|吾|他|她|坐起|醒来|疲惫|紧闭|折叠的身体|所见|拿起|拾起|走进|来到|回过头)/u.test(
    value,
  );
}

function isObjectiveArchiveLine(line = '') {
  const value = normalizeSpace(line);
  if (!value) {
    return false;
  }
  if (value.length < 12 || value.length > 260) {
    return false;
  }
  if (isNoiseBlock(value)) {
    return false;
  }
  if (detectArchiveSection(value)) {
    return false;
  }
  if (isTransitionArchiveLine(value) || isNarrativeArchiveLine(value)) {
    return false;
  }
  if (/^(?:作者|标签|评分|页面|评论|备注|附录|脚注|相关页面|目录)/iu.test(value)) {
    return false;
  }
  return true;
}

function pickSectionLine(sectionLines = [], limit = 1) {
  const result = [];
  for (const line of sectionLines) {
    if (!isObjectiveArchiveLine(line)) {
      continue;
    }
    result.push(compactBlock(line, 220));
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}

function isDescriptionFallbackLine(line = '') {
  const value = cleanArchiveDescriptionLine(line);
  if (!isObjectiveArchiveLine(value)) {
    return false;
  }
  if (
    /(?:入口|进入方式|切入|传送至|来到本层|抵达本层|出口|离开方式|切出|通往其他层级|返回前厅|基地|前哨站|实体|生物|组织|日志|记录开始|记录结束|摄像|采访|作者|编辑内容|冲突|冗余|信息或许已过时)/u.test(
      value,
    )
  ) {
    return false;
  }
  return /(?:空间|区域|环境|地面|天空|建筑|房间|走廊|街道|公园|海洋|岛屿|森林|温度|气候|光照|雾|水|墙|材质|规模|景观|昼夜|地形)/u.test(
    value,
  );
}

function extractObjectiveArchiveSummary(rawBlocks = [], explicitDescriptionBlocks = []) {
  const summary = [];
  const seen = new Set();
  const add = (line) => {
    const normalized = normalizeSpace(line);
    if (!normalized) {
      return;
    }
    const key = normalized.replace(/\s+/g, '').toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    summary.push(normalized);
  };

  for (const line of explicitDescriptionBlocks) {
    const cleaned = cleanArchiveDescriptionLine(line);
    if (isDescriptionFallbackLine(cleaned)) {
      add(compactBlock(cleaned, 260));
    }
    if (summary.length >= 3) {
      return summary;
    }
  }

  return summary.slice(0, 3);
}

function getSeed(slug) {
  const localSeed = levelSeeds.find((seed) => seed.slug === slug);
  if (localSeed) {
    return localSeed;
  }

  const hint = onlineLevelHintMap.get(slug);
  return {
    slug,
    label: hint?.label || buildSlugLabel(slug),
    alias: hint?.alias || hint?.label || buildSlugLabel(slug),
    difficulty: '在线档案 / 动态解析',
    visualPrompt: 'backrooms liminal architecture, eerie documentary photography, environmental storytelling',
    openingActions: ['先确认附近参照物', '比较明显异常与退路', '搜索能带走的补给'],
    hazards: ['空间异常', '路径误导', '环境消耗'],
    entities: [],
    finds: [],
    groups: [],
  };
}

export function pickLevelImpression(level, sceneKey = '') {
  const pool = LEVEL_IMPRESSIONS[level?.slug] ?? [];
  if (pool.length === 0) {
    return {
      text: '这里从不急着杀人，它只是先把秩序一点点抽空，等你自己把错误走成必然。',
      author: '匿名流浪者',
    };
  }

  return pool[hashString(`${level.slug}|${sceneKey}`) % pool.length];
}

function buildSceneImageKey(level, sceneKey = '') {
  const hash = hashString(`${level.slug}|${sceneKey}`);
  return `${level.slug}-${hash.toString(36)}`;
}

function extractGalleryTarget(image) {
  if (!image) {
    return '';
  }

  if (image.rawUrl) {
    return image.rawUrl;
  }

  const url = String(image.url ?? '');
  if (/^https?:\/\//iu.test(url) && !/\/api\/images\/proxy\?/iu.test(url)) {
    return url;
  }

  try {
    const parsed = new URL(url, BASE_URL);
    const target = parsed.searchParams.get('target');
    return target ? decodeURIComponent(target) : '';
  } catch {
    return '';
  }
}

function getOfficialGalleryImages(level) {
  return uniqueBy(
    (level.gallery ?? [])
      .map((image) => ({
        ...image,
        target: extractGalleryTarget(image),
      }))
      .filter((image) => image.target && image.source === 'wiki'),
    (image) => image.target,
  );
}

const VISUAL_TAG_PATTERNS = [
  { tag: 'meadow', pattern: /(草原|草坪|草地|草丛|花朵|河流|羊群|meadow|grassland|prairie)/iu },
  { tag: 'water', pattern: /(海面|海水|水面|水域|水池|池水|浅池|深水|泳池|浪涌|波纹|水纹|潮湿|积水|温泉|platform above water|pool|water|ocean|marine)/iu },
  { tag: 'hallway', pattern: /(走廊|过道|长廊|hallway|corridor)/iu },
  { tag: 'room', pattern: /(房间|住房|公寓|室内|room|apartment)/iu },
  { tag: 'door', pattern: /(门|门口|门缝|door|entry)/iu },
  { tag: 'stair', pattern: /(楼梯|台阶|stair|stairs)/iu },
  { tag: 'street', pattern: /(街|道路|路灯|住宅区|street|road|suburb|house)/iu },
  { tag: 'mall', pattern: /(商场|商城|商厦|购物中心|店铺|门店|柜台|中庭|商业街|地下商业|mall|shopping)/iu },
  { tag: 'hotel', pattern: /(旅馆|酒店|前台|hotel|lobby)/iu },
  { tag: 'window', pattern: /(窗|window|glass)/iu },
  { tag: 'platform', pattern: /(平台|边缘|platform|edge)/iu },
  { tag: 'detail', pattern: /(细部|细节|污痕|反光|痕迹|detail|trace|texture)/iu },
];

function extractVisualTags(text = '') {
  return VISUAL_TAG_PATTERNS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.tag);
}

function countVisualTagHits(text = '') {
  const source = String(text ?? '');
  return VISUAL_TAG_PATTERNS.map((entry) => {
    const flags = entry.pattern.flags.includes('g') ? entry.pattern.flags : `${entry.pattern.flags}g`;
    const matcher = new RegExp(entry.pattern.source, flags);
    return {
      tag: entry.tag,
      count: source.match(matcher)?.length ?? 0,
    };
  });
}

const DYNAMIC_LEVEL_ARCHETYPES = {
  meadow: {
    difficulty: '在线档案 / 季节生态',
    visualPrompt: 'endless surreal meadow, vivid seasonal grass and flowers, colored sky and clouds, natural daylight, documentary landscape photography',
    openingActions: ['检查脚下草地与草丛', '观察花朵和风向', '比较天空与季节颜色'],
    hazards: [],
  },
  fall: {
    difficulty: '在线档案 / 坠落风险',
    visualPrompt: 'falling through a vast liminal atmosphere, abyssal cloud layers, documentary realism',
    openingActions: ['先寻找可抓附的固体结构', '调整姿态准备抗冲击', '利用大面积装备减缓下坠'],
    hazards: ['持续下坠', '冲击伤害', '切出失败'],
  },
  garden: {
    difficulty: '在线档案 / 迷失诱导',
    visualPrompt: 'endless fungal garden, blue fog, damp darkness, eerie documentary photography',
    openingActions: ['先压低动静辨认风向与光源', '沿较开阔处确认退路', '避开幽光或异常鲜艳的植株'],
    hazards: ['浓雾迷失', '未知疾病', '异常植株诱导'],
  },
  winter: {
    difficulty: '在线档案 / 低温循环',
    visualPrompt: 'snow-covered liminal forest, fog, narrow path, documentary realism',
    openingActions: ['先确认主路与脚印方向', '估算风雪遮蔽前的退路', '沿道路寻找可进入建筑'],
    hazards: ['低温失温', '脚印被雪覆盖', '反复回到原点'],
  },
  onsen: {
    difficulty: '在线档案 / 重力错置',
    visualPrompt: 'inverted traditional onsen interior, impossible gravity, eerie documentary photography',
    openingActions: ['先确认重力方向和落脚面', '避开聚集实体的温泉', '优先搜索梯子或厨房壁橱'],
    hazards: ['重力失衡', '实体徘徊', '误入异常温泉'],
  },
  monolith: {
    difficulty: '在线档案 / 单体地标',
    visualPrompt: 'black monolith in a destroyed liminal void, stark documentary realism',
    openingActions: ['先确认方碑位置与可接近面', '核对已知出口条件', '避免远离唯一参照物'],
    hazards: ['出口条件苛刻', '方向感丢失', '长时间滞留'],
  },
  water: {
    difficulty: '在线档案 / 水域未知',
    visualPrompt: 'vast liminal water chamber, reflective surface, eerie documentary photography',
    openingActions: ['先试探深浅和落脚点', '观察水纹与回声', '沿边缘确认退路'],
    hazards: ['深水误判', '湿滑失足', '回声失真'],
  },
  street: {
    difficulty: '在线档案 / 暴露风险',
    visualPrompt: 'empty uncanny suburb or city street, cold light, documentary liminal photography',
    openingActions: ['先确认视线盲区', '观察窗户和路口', '沿掩体谨慎移动'],
    hazards: ['长距离暴露', '视线误导', '远处异动'],
  },
  mall: {
    difficulty: '在线档案 / 商业迷宫',
    visualPrompt: 'empty liminal shopping mall interior, modern storefronts, polished floor reflections, eerie documentary photography',
    openingActions: ['先确认中庭与主通道关系', '核对店铺标识与时间错位痕迹', '沿可回撤边线搜索可用物资'],
    hazards: ['路径误导', '时间线错位', '长距离暴露'],
  },
  hotel: {
    difficulty: '在线档案 / 封闭空间',
    visualPrompt: 'haunted hotel interior, old wallpaper, chandelier light, eerie documentary photography',
    openingActions: ['先确认门与楼梯', '检查前台和走廊', '倾听脚步与回声'],
    hazards: ['空间错位', '门后风险', '脚步误导'],
  },
  hallway: {
    difficulty: '在线档案 / 长廊压迫',
    visualPrompt: 'repeating hallway, old lights, humid interior, liminal documentary photography',
    openingActions: ['比较门与转角差异', '统计重复结构', '确认可回撤的固定参照'],
    hazards: ['走廊重复', '方向失真', '长期消耗'],
  },
  room: {
    difficulty: '在线档案 / 室内未知',
    visualPrompt: 'liminal room interior, uncanny stillness, documentary photography',
    openingActions: ['先检查房间布局', '确认出口和可躲避点', '搜索可用物资'],
    hazards: ['视线死角', '房间误导', '隐匿威胁'],
  },
  default: {
    difficulty: '在线档案 / 动态解析',
    visualPrompt: 'backrooms liminal architecture, eerie documentary photography, environmental storytelling',
    openingActions: ['先确认附近参照物', '比较明显异常与退路', '搜索能带走的补给'],
    hazards: ['空间异常', '路径误导', '环境消耗'],
  },
};

const DYNAMIC_OPENING_TEMPLATES = {
  meadow: {
    environment: '草地、花色、风向和天光共同标出季节，远处地平线没有明显边界。',
    warning: '这里的变化来自季节与生态，不应被写成室内机关或无来源的追逐。',
    hook: '先用草色、花香、河流和天空建立参照，再判断季节正在怎样推进。',
  },
  fall: {
    environment: '高空风压把呼吸切得发硬，视野里只有层层气雾和不断下坠的失重感。',
    warning: '这类空间不会给你完整准备时间，任何一次姿态失控都可能被放大成冲击伤。',
    hook: '先盯住最近可抓附的结构和可减速的物体，再决定是否继续下落。',
  },
  garden: {
    environment: '雾和植被把距离压得很短，潮湿空气会让光线和回声一起变钝。',
    warning: '这里最危险的不是看见异常，而是把鲜艳或幽光错当成安全指引。',
    hook: '先用边线、风向和光照稀薄区建立参照，再选择推进方向。',
  },
  winter: {
    environment: '风雪覆盖了大部分痕迹，低温会让动作和判断都慢半拍。',
    warning: '只要停留过久，脚印和退路都会被雪重新抹平。',
    hook: '优先锁定脚印、主路和可进入建筑，别把体温耗在开阔地。',
  },
  onsen: {
    environment: '重力方向并不稳定，湿热与冷凝交替出现，落脚面的直觉会频繁失效。',
    warning: '这里会先让你误判上下，再在错误站位上放大代价。',
    hook: '先确认真实落脚面，再围绕梯子、厨房或壁橱构建可回撤路线。',
  },
  monolith: {
    environment: '空旷区域里只剩单一地标可反复确认，周围参照几乎没有复用价值。',
    warning: '一旦离开唯一地标太远，方向和出口条件会同时变得不可靠。',
    hook: '始终把方碑和周边空地作为主锚点，所有推进都以可回撤为前提。',
  },
  water: {
    environment: '潮冷和回声会一起压低判断精度，水面反光常常比实体更会误导方向。',
    warning: '深浅误判与湿滑失足会在同一回合叠加，不给补救时间。',
    hook: '先围绕边线、回声和落脚点做交叉验证，再考虑深入水域。',
  },
  street: {
    environment: '开阔路面把你暴露在长视距里，路灯和窗面反光会不断制造假参照。',
    warning: '这里的风险来自持续暴露，而不是某一次突发异响。',
    hook: '优先沿掩体移动，先确认路口和窗后动静，再决定是否横切开阔区。',
  },
  mall: {
    environment: '店铺和通道结构高度相似，中庭导视看似清晰却常在关键时刻改口。',
    warning: '商业结构会先稳住感官，再悄悄重写你对退路的判断。',
    hook: '先把中庭、主通道和边线关系校准，再去追逐具体店铺线索。',
  },
  hotel: {
    environment: '陈旧内装会把脚步和回声拖慢，门牌与走廊容易形成误导性的熟悉感。',
    warning: '这里最常见的失误是把重复门区错认成可回撤路径。',
    hook: '先盯住门牌、楼梯和前台阴影的差异，再决定推进哪条过道。',
  },
  hallway: {
    environment: '重复走廊会持续吞掉距离感，门与拐角的细微差异才是有效信息。',
    warning: '只靠步数和直觉推进，很快会在同构结构里失去定位。',
    hook: '先比较门缝、转角和回声落点，确认可复用锚点后再推进。',
  },
  room: {
    environment: '室内空间看似安静，但光线和死角会让可见区域与可达区域脱节。',
    warning: '房间布局的误判通常不是立刻致命，却会持续吃掉退路。',
    hook: '先确认出口与遮蔽物，再围绕可见死角做低风险试探。',
  },
  default: {
    environment: '空间细节在缓慢改位，感官反馈并不统一，必须靠局部参照维持判断。',
    warning: '这里不会直接公布规则，只会通过代价让错误策略越来越贵。',
    hook: '先建立两处可复核锚点，再决定推进、搜索或回撤。',
  },
};

const DYNAMIC_ARCHETYPE_RULES = [
  { key: 'meadow', pattern: /(草原|草坪|草地|草丛|花朵|羊群|季节[^。！？]{0,12}(?:改变|变化))/u },
  { key: 'monolith', pattern: /(方碑|长方体|龙语|唯一出口|切出以外|毁灭此地)/u },
  { key: 'fall', pattern: /(下坠|坠落|高空|冲击|空气阻力|气层|云海|浮空|蜷缩身体|切出)/u },
  { key: 'onsen', pattern: /(温泉|上下颠倒|重力定律|梯子|腰果水|厨房|壁橱|庭院)/u },
  { key: 'winter', pattern: /(冰雪|降雪|暴雪|低温|松树|树林|脚印|小屋|寒冷)/u },
  { key: 'garden', pattern: /(花园|真菌|菇林|花卉|植被|异常植株|菌丝|蘑菇)/u },
  { key: 'mall', pattern: /(商场|商城|商厦|购物中心|店铺|门店|柜台|中庭|商业街|地下商业|mall|shopping)/u },
];

const SEMANTIC_DOMAIN_CONFIG = {
  meadow: {
    label: '季节生态',
    requiredCues: ['草地', '花朵', '天空'],
    forbiddenCues: ['室内走廊', '商场中庭', '泳池', '日光灯'],
    imageKeywords: ['endless meadow', 'seasonal flowers', 'colored sky'],
  },
  water: {
    label: '水域未知',
    requiredCues: ['边缘', '回声', '落脚点'],
    forbiddenCues: ['中庭', '店铺', '柜台', '收银台', '扶梯'],
    imageKeywords: ['water chamber', 'wet tiles', 'reflective surface'],
  },
  hallway: {
    label: '长廊压迫',
    requiredCues: ['门', '拐角', '重复结构'],
    forbiddenCues: ['浪涌', '深水', '水纹'],
    imageKeywords: ['repeating hallway', 'door frame', 'humid corridor'],
  },
  room: {
    label: '室内未知',
    requiredCues: ['房间', '出口', '死角'],
    forbiddenCues: ['深水', '泳池', '浪涌'],
    imageKeywords: ['empty room', 'still interior', 'ambient dust'],
  },
  street: {
    label: '暴露风险',
    requiredCues: ['路口', '视线', '掩体'],
    forbiddenCues: ['深水', '泳池', '波纹'],
    imageKeywords: ['empty street', 'cold light', 'long exposure'],
  },
  hotel: {
    label: '封闭空间',
    requiredCues: ['门牌', '走廊', '地毯'],
    forbiddenCues: ['深水', '泳池', '商场中庭'],
    imageKeywords: ['old wallpaper', 'hotel corridor', 'chandelier light'],
  },
  mall: {
    label: '商业迷宫',
    requiredCues: ['店铺', '中庭', '导视'],
    forbiddenCues: ['水纹', '深浅', '泳池', '浪涌', '潮汐', '水下'],
    imageKeywords: ['empty shopping mall', 'storefront', 'atrium'],
  },
  garden: {
    label: '迷失诱导',
    requiredCues: ['雾', '植被', '边线'],
    forbiddenCues: ['收银台', '柜台', '中庭'],
    imageKeywords: ['fungal garden', 'blue fog', 'damp darkness'],
  },
  winter: {
    label: '低温循环',
    requiredCues: ['脚印', '风雪', '低温'],
    forbiddenCues: ['中庭', '收银台', '泳池'],
    imageKeywords: ['snow forest', 'fog path', 'frozen route'],
  },
  onsen: {
    label: '重力错置',
    requiredCues: ['重力', '温泉', '落脚面'],
    forbiddenCues: ['商场中庭', '路口', '车道'],
    imageKeywords: ['inverted onsen', 'impossible gravity', 'wet interior'],
  },
  fall: {
    label: '坠落风险',
    requiredCues: ['下坠', '抓附', '冲击'],
    forbiddenCues: ['中庭', '收银台', '店铺'],
    imageKeywords: ['falling void', 'abyss cloud', 'impact risk'],
  },
  monolith: {
    label: '单体地标',
    requiredCues: ['方碑', '唯一参照', '出口条件'],
    forbiddenCues: ['店铺', '收银台', '泳池'],
    imageKeywords: ['black monolith', 'desolate void', 'single landmark'],
  },
  default: {
    label: '动态解析',
    requiredCues: ['参照物', '异常', '退路'],
    forbiddenCues: [],
    imageKeywords: ['liminal architecture', 'environmental storytelling'],
  },
};

const FIXED_LEVEL_DOMAIN_BY_SLUG = {
  'level-1': 'room',
  'level-2': 'hallway',
  'level-5': 'hotel',
  'level-7': 'water',
  'level-9': 'street',
  'level-11': 'street',
  'level-13': 'hallway',
  'level-37': 'water',
  'level-c-1272': 'mall',
};

function chooseDynamicArchetype(text = '') {
  for (const rule of DYNAMIC_ARCHETYPE_RULES) {
    if (rule.pattern.test(text)) {
      return rule.key;
    }
  }

  const counts = countVisualTagHits(text).sort((left, right) => right.count - left.count);
  const top = counts[0];
  if (!top || top.count < 2) {
    return 'default';
  }

  if (top.tag === 'water') {
    return 'water';
  }
  if (top.tag === 'street') {
    return 'street';
  }
  if (top.tag === 'mall') {
    return 'mall';
  }
  if (top.tag === 'hotel') {
    return 'hotel';
  }
  if (['hallway', 'door', 'stair'].includes(top.tag)) {
    return 'hallway';
  }
  if (['room', 'window'].includes(top.tag)) {
    return 'room';
  }
  return 'default';
}

function inferSemanticDomain(level = {}, sourceText = '') {
  const slug = normalizeSpace(level.slug).toLowerCase();
  if (FIXED_LEVEL_DOMAIN_BY_SLUG[slug]) {
    return {
      domain: FIXED_LEVEL_DOMAIN_BY_SLUG[slug],
      confidence: 99,
      evidence: [`fixed:${slug}`],
    };
  }

  const text = normalizeSpace(
    sourceText ||
      [
        level.label,
        level.alias,
        level.difficulty,
        level.visualPrompt,
        ...(level.summary ?? []),
        ...(level.blocks ?? []).slice(0, 10),
        ...(level.hazards ?? []),
      ].join(' '),
  );

  const ruleHits = DYNAMIC_ARCHETYPE_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.key);
  const visualCounts = countVisualTagHits(text).sort((left, right) => right.count - left.count);
  const topVisual = visualCounts[0] ?? { tag: 'default', count: 0 };
  let domain = ruleHits[0] ?? chooseDynamicArchetype(text);
  if (domain === 'default' && topVisual.tag === 'mall') {
    domain = 'mall';
  }
  if (!SEMANTIC_DOMAIN_CONFIG[domain]) {
    domain = 'default';
  }

  const confidence = Math.max(
    40,
    Math.min(98, 44 + ruleHits.length * 22 + Math.min(26, topVisual.count * 6) + (domain !== 'default' ? 10 : 0)),
  );
  const evidence = [
    ...ruleHits.map((key) => `rule:${key}`),
    topVisual.count > 0 ? `visual:${topVisual.tag}:${topVisual.count}` : '',
  ].filter(Boolean);

  return { domain, confidence, evidence };
}

function extractContractAnchorLines(level = {}, domain = 'default') {
  const lines = uniqueBy(
    [...(level.summary ?? []), ...(level.blocks ?? []).slice(0, 14)]
      .map((line) => compactBlock(line, 210))
      .filter(Boolean)
      .filter((line) => !isNoiseBlock(line)),
    (line) => line,
  );
  if (lines.length === 0) {
    return [];
  }

  const domainPatterns = {
    meadow: /(草原|草坪|草地|草丛|花朵|河流|羊群|天空|季节)/u,
    water: /(水|池|波纹|潮湿|深浅|落脚)/u,
    hallway: /(走廊|门|拐角|重复|长廊)/u,
    room: /(房间|室内|窗口|家具|出口)/u,
    street: /(街道|路口|路灯|住宅|暴露)/u,
    hotel: /(酒店|旅馆|前台|吊灯|地毯|门牌)/u,
    mall: /(商场|商城|中庭|店铺|门店|柜台|导视|商业)/u,
    garden: /(花园|真菌|植被|浓雾|幽光)/u,
    winter: /(冰雪|降雪|低温|脚印|小屋)/u,
    onsen: /(温泉|重力|倒置|梯子|厨房|壁橱)/u,
    fall: /(下坠|坠落|冲击|抓附|气层|云海)/u,
    monolith: /(方碑|长方体|唯一出口|地标|龙语)/u,
    default: /(异常|风险|路径|退路|参照)/u,
  };
  const pattern = domainPatterns[domain] ?? domainPatterns.default;
  const anchors = lines.filter((line) => pattern.test(line)).slice(0, 4);
  if (anchors.length >= 2) {
    return anchors;
  }
  return lines.slice(0, 4);
}

function normalizeCueText(value = '', maxLength = 16) {
  const text = normalizeSpace(value);
  if (!text) {
    return '';
  }
  const stripped = text.replace(/[“”"'《》「」【】\[\]（）()]/g, '').trim();
  if (stripped.length <= maxLength) {
    return stripped;
  }
  return truncateText(stripped, maxLength).replace(/……$/, '');
}

function pickContractCues(level = {}, domain = 'default') {
  return uniqueBy(
    [
      ...(level.hazards ?? []).slice(0, 3),
      ...(level.finds ?? []).slice(0, 3),
      ...(level.entities ?? []).slice(0, 2),
      ...(level.groups ?? []).slice(0, 2),
      ...(level.sourceContract?.visualCues ?? []).slice(0, 4),
    ]
      .map((cue) => normalizeCueText(cue))
      .filter(Boolean),
    (cue) => cue,
  ).slice(0, 8);
}

function buildLevelSemanticContract(level = {}) {
  const selected = selectSceneSource(level);
  level = { ...level, summary: selected.summary, blocks: selected.blocks };
  const wikiSourceText = normalizeSpace(
    [...(level.summary ?? []), ...(level.blocks ?? []).slice(0, 12)].join(' '),
  );
  const sourceText = normalizeSpace(
    [
      level.label,
      level.alias,
      level.difficulty,
      level.visualPrompt,
      ...(level.summary ?? []),
      ...(level.blocks ?? []).slice(0, 12),
      ...(level.hazards ?? []),
      ...(level.openingActions ?? []),
    ].join(' '),
  );
  const inferred = inferSemanticDomain(level, sourceText);
  const domainConfig = SEMANTIC_DOMAIN_CONFIG[inferred.domain] ?? SEMANTIC_DOMAIN_CONFIG.default;
  const anchorLines = extractContractAnchorLines(level, inferred.domain);
  const mustIncludeCues = pickContractCues(level, inferred.domain);
  const forbiddenCues = uniqueBy(
    (domainConfig.forbiddenCues ?? []).map((cue) => normalizeCueText(cue)).filter(Boolean),
    (cue) => cue,
  ).slice(0, 10);
  const groundedDomainCues = uniqueBy(
    (domainConfig.requiredCues ?? [])
      .map((cue) => normalizeCueText(cue))
      .filter((cue) => cue && wikiSourceText.includes(cue)),
    (cue) => cue,
  ).slice(0, 4);
  const imageKeywords = uniqueBy(
    [
      ...(level.sourceContract?.visualCues ?? []),
      ...extractVisualTags(wikiSourceText),
    ]
      .map((keyword) => normalizeSpace(keyword))
      .filter(Boolean),
    (keyword) => keyword,
  ).slice(0, 8);

  return {
    version: SEMANTIC_CONTRACT_VERSION,
    domain: inferred.domain,
    domainLabel: domainConfig.label,
    confidence: inferred.confidence,
    evidence: inferred.evidence,
    anchorLines,
    domainRequiredCues: groundedDomainCues,
    mustIncludeCues,
    forbiddenCues,
    imageKeywords,
    preferredActions: (level.openingActions ?? []).slice(0, 3),
    survivalDifficulty: level.survivalDifficulty || '',
  };
}

function attachLevelSemanticContract(level = {}) {
  return {
    ...level,
    semanticContract: buildLevelSemanticContract(level),
  };
}

function extractNamedWorldReferences(text = '', type) {
  return uniqueBy(
    worldReferenceSeeds
      .filter((entry) => (!type || entry.type === type) && text.includes(entry.name))
      .map((entry) => entry.name),
    (entry) => entry,
  ).slice(0, 3);
}

export function deriveDynamicLevelTraits(seed, context = {}) {
  const sourceText = normalizeSpace(
    [context.label, context.alias, ...(context.summary ?? []), ...(context.blocks ?? []).slice(0, 6)].filter(Boolean).join(' '),
  );
  const archetypeKey = chooseDynamicArchetype(sourceText);
  const archetype = DYNAMIC_LEVEL_ARCHETYPES[archetypeKey] ?? DYNAMIC_LEVEL_ARCHETYPES.default;
  const isDynamicSeed = seed.difficulty === '在线档案 / 动态解析';
  const entities = extractNamedWorldReferences(sourceText, 'entity');
  const finds = uniqueBy(
    [
      ...extractGroundedPortableItems(sourceText, 8),
      ...extractNamedWorldReferences(sourceText, 'item'),
    ],
    (entry) => entry,
  ).slice(0, 6);
  const groups = extractNamedWorldReferences(sourceText, 'organization');
  const wikiVerified = context.wikiVerified !== false && sourceText.length > 0;
  const sourceContract = wikiVerified
    ? buildSourceContract({
        summary: context.summary,
        blocks: context.blocks,
      }, { worldReferences: worldReferenceSeeds })
    : null;

  return {
    ...seed,
    difficulty: isDynamicSeed ? archetype.difficulty : seed.difficulty,
    visualPrompt: isDynamicSeed ? archetype.visualPrompt : seed.visualPrompt,
    openingActions: sourceContract?.openingActions ?? (isDynamicSeed ? archetype.openingActions : seed.openingActions),
    hazards: sourceContract?.hazards ?? (isDynamicSeed ? archetype.hazards : seed.hazards),
    entities: sourceContract?.entities ?? (entities.length > 0 ? entities : seed.entities?.length ? seed.entities : []),
    finds: sourceContract?.portableItems ?? (finds.length > 0 ? finds : isDynamicSeed ? [] : seed.finds),
    groups: sourceContract?.organizations ?? (groups.length > 0 ? groups : seed.groups?.length ? seed.groups : []),
    sourceContract,
  };
}

function isDynamicLevel(level) {
  return !OPENING_ENVIRONMENT[level?.slug] && /^在线档案/u.test(level?.difficulty ?? '');
}

function sanitizeDynamicSnippet(line = '', level = {}) {
  let value = normalizeSpace(line);
  if (!value) {
    return '';
  }

  const escapedLabel = String(level.label ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedTitle = String(level.title ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedAlias = String(level.alias ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (escapedTitle) {
    value = value.replace(new RegExp(`^${escapedTitle}\\s*[，。；:：-]*`, 'u'), '');
  }
  if (escapedLabel) {
    value = value.replace(new RegExp(`^${escapedLabel}\\s*(?:是|为)\\s*后室[^，。；]*[，。；]?\\s*`, 'u'), '');
    value = value.replace(new RegExp(`^${escapedLabel}\\s*[，。；:：-]*`, 'u'), '');
  }
  if (escapedAlias && escapedLabel) {
    value = value.replace(new RegExp(`^${escapedAlias}\\s*是\\s*${escapedLabel}\\s*的一个子层级[，。；]?\\s*`, 'u'), '');
  }

  value = value
    .replace(/^Level\s*[A-Z0-9.\-]+\s*(?:是|为)\s*后室[^，。；]*[，。；]?\s*/iu, '')
    .replace(/^Level\s*[A-Z0-9.\-]+\s*(?:是|为)\s*/iu, '')
    .replace(/^在[^。]{0,40}(拍摄|绘制|记录)[^。]*。?/u, '')
    .replace(/^由[^。]{0,50}(拍摄|绘制)[^。]*。?/u, '')
    .replace(/^«[^»]+»$/u, '')
    .replace(/^该资料属于一级机密文件.*$/u, '')
    .replace(/^暂未发现/u, '目前尚未发现')
    .replace(/^(?:是|为|的)\s*/u, '')
    .replace(/^一循环/u, '一座循环')
    .trim();

  if (!value) {
    return '';
  }

  if (/^(图像|照片|摄于|拍摄于|绘制于|Level\s*[A-Z0-9.\-]+\s*)/iu.test(value) && value.length < 30) {
    return '';
  }

  return compactBlock(value, 220);
}

const DYNAMIC_NARRATIVE_BLOCK_PATTERNS = [
  /^(?:本层级|该层级|此层级|这一层级|这个层级)/u,
  /^(?:理论上|根据记录|据记录|据统计|目前|报道称|报道|文档显示)/u,
  /^(?:一?具有|表现为|其环境|其正中|构成实质意义上的)/u,
  /^(?:我|我们|余|吾).{0,120}/u,
  /^(?:由|其|它).{0,80}(?:组成|构成)/u,
  /(?:流浪者|事故|遇难|死亡|报纸|未出生|时间线|脚注|注释|附录|机密文件)/u,
  /(?:现象|特性|定义|性质|具体表现|描述为|记录为)/u,
  /(?:根据观测|观测显示|通常会|一定量|星罗棋布|自身速度|下一站|十分钟后|击败)/u,
  /(?:通常情况下|在本层|在该层|本层遇到)/u,
  /(?:始终处于|恒定的大气条件|大气条件下)/u,
  /(?:平均直径|平均高度|宽约|边际|非欧特性|千禧年风格|时间线|子层级)/u,
  /(?:还在家的时候|我经常|我曾|我记得|我们曾|小时候)/u,
  /(?:生存难度|进入方式|离开方式|基地|前哨站|实体列表)/u,
  /(?:\d{4}\s*[~\-至]\s*\d{4}|[0-9]{2,4}\s*(?:年|月|日|次|条))/u,
];

function isNarrativeFriendlyDynamicLine(line = '') {
  const value = normalizeSpace(line);
  if (!value) {
    return false;
  }
  if (value.length < 14 || value.length > 190) {
    return false;
  }
  if (isNoiseBlock(value)) {
    return false;
  }
  if (/[我吾余]/u.test(value)) {
    return false;
  }
  if (/[:：]/u.test(value)) {
    return false;
  }
  if (/(日志|拍下|照片后|写这篇|观测|实验|记录表|报告)/u.test(value)) {
    return false;
  }
  if (DYNAMIC_NARRATIVE_BLOCK_PATTERNS.some((pattern) => pattern.test(value))) {
    return false;
  }
  return /(光|影|声|回声|空气|气味|潮|冷|热|墙|地面|门|走廊|房间|街道|雾|植被|水面|路灯|门廊|中庭|店铺|楼梯|拐角|窗)/u.test(
    value,
  );
}

function getDynamicSourceLines(level) {
  const cleaned = uniqueBy(
    [...(level.summary ?? []), ...(level.blocks ?? []).slice(0, 12)]
      .map((line) => sanitizeDynamicSnippet(line, level))
      .filter(Boolean)
      .filter((line) => !isNoiseBlock(line))
      .filter((line) => line.length >= 14),
    (line) => line,
  );

  const narrativeLines = cleaned.filter((line) => isNarrativeFriendlyDynamicLine(line));
  if (narrativeLines.length >= 3) {
    return narrativeLines.slice(0, 10);
  }

  const anchorLines = (level.semanticContract?.anchorLines ?? [])
    .map((line) => sanitizeDynamicSnippet(line, level))
    .filter((line) => isNarrativeFriendlyDynamicLine(line));

  return uniqueBy([...narrativeLines, ...anchorLines, ...cleaned], (line) => line).slice(0, 10);
}

function pickDynamicLine(lines, pattern) {
  return lines.find((line) => pattern.test(line)) ?? '';
}

function buildDynamicOpeningContext(level) {
  const lines = getDynamicSourceLines(level);
  const environment = lines[0] ?? '';
  const warning = lines[1] ?? '';
  const hook = lines[2] ?? lines[0] ?? '';
  const actions = level.openingActions?.slice(0, 4) ?? [];
  const normalizedHook = hook;

  const normalizeField = (value, maxLength, minLength = 10) => {
    const condensed = compactBlock(takeLeadingSentences(value, 1), maxLength);
    return condensed.length >= minLength ? condensed : '';
  };

  return {
    lines,
    environment: normalizeField(environment, 170, 12),
    warning: normalizeField(warning, 130, 10),
    hook: normalizeField(normalizedHook, 105, 10),
    actions,
  };
}

function trimActionLead(action = '') {
  return String(action).replace(/^先/u, '').trim() || action;
}

function ensureConcreteDynamicHook(level, hook = '') {
  const value = String(hook || '').trim();
  if (/在线档案 \/ 季节生态/u.test(level?.difficulty ?? '') && !/草|花|河流|天空|季节|风向/u.test(value)) {
    return '先用草色、花朵、河流和天空建立参照，再判断季节变化会怎样改写下一段路线。';
  }
  if (/在线档案 \/ 坠落风险/u.test(level?.difficulty ?? '') && !/抓附|姿态|下坠|缓冲|固体|结构/u.test(value)) {
    return '离你最近的可抓附结构，和任何能改变下坠姿态的东西，都是眼下最值得追的方向。';
  }
  if (/在线档案 \/ 重力错置/u.test(level?.difficulty ?? '') && !/梯子|厨房|壁橱|温泉|腰果水/u.test(value)) {
    return '优先盯住厨房、壁橱和梯子可能出现的位置，它们比任何漂亮的温泉都更像出路。';
  }
  if (/在线档案 \/ 单体地标/u.test(level?.difficulty ?? '') && !/方碑|长方体|空地|地标/u.test(value)) {
    return '那座黑色方碑和它周围留下的空地，就是你暂时唯一能反复确认的地标。';
  }
  if (/在线档案 \/ 迷失诱导/u.test(level?.difficulty ?? '') && !/光照|雾|植被|安全区域|幽光/u.test(value)) {
    return '雾更薄、光更足、植被更稀疏的地带，往往比鲜艳的幽光更值得靠近。';
  }
  if (/在线档案 \/ 商业迷宫/u.test(level?.difficulty ?? '') && !/中庭|店铺|导视|主通道|柜台/u.test(value)) {
    return '先盯住中庭导视、主通道和能回撤的边线，它们比任何华丽店铺都更像可验证参照。';
  }
  return value;
}

function buildSceneSelectorText(level, sceneKey = '', contextText = '') {
  return [level.label, level.alias, sceneKey, contextText].filter(Boolean).join(' ');
}

function isLowSignalOfficialImage(image = {}) {
  const basis = `${image?.caption ?? ''} ${image?.target ?? image?.url ?? ''}`.toLowerCase();
  return /(logo|icon|avatar|flag|banner|map|diagram|cover|thumbnail|徽标|图标|示意图|封面|导航)/iu.test(basis);
}

function scoreOfficialImage(image, selectorText, slot, seed) {
  const basis = `${image.caption ?? ''} ${image.target ?? image.url ?? ''}`;
  const sceneTags = extractVisualTags(selectorText);
  const imageTags = extractVisualTags(basis);
  let score = image.caption ? 10 : 0;

  for (const tag of sceneTags) {
    if (imageTags.includes(tag)) {
      score += 25;
    }
  }

  if (slot === 1 && imageTags.includes('detail')) {
    score += 18;
  }

  if (slot === 2 && (imageTags.includes('door') || imageTags.includes('hallway') || imageTags.includes('platform') || imageTags.includes('street') || imageTags.includes('mall'))) {
    score += 16;
  }

  if (slot === 0 && (imageTags.includes('water') || imageTags.includes('street') || imageTags.includes('hallway') || imageTags.includes('room') || imageTags.includes('mall'))) {
    score += 12;
  }

  score += hashString(`${basis}|${seed}`) % 9;
  return score;
}

function buildOfficialSceneImages(level, sceneKey = '', contextText = '') {
  const officialImagesRaw = getOfficialGalleryImages(level);
  const officialImages = officialImagesRaw.filter((image) => !isLowSignalOfficialImage(image));
  const candidates = officialImages.length > 0 ? officialImages : officialImagesRaw;
  if (candidates.length === 0) {
    return [];
  }

  const seed = hashString(`${level.slug}|${sceneKey}`);
  const selectorText = buildSceneSelectorText(level, sceneKey, contextText);
  const focuses = ['50% 50%', '24% 42%', '76% 58%'];
  const zooms = [1, 1.06, 1.12];
  const captions = ['环境总览', '档案细部', '前路参照'];
  const selected = [];
  const used = new Set();

  for (let slot = 0; slot < 3; slot += 1) {
    const ranked = [...candidates].sort((left, right) => {
      const rightScore = scoreOfficialImage(right, selectorText, slot, `${seed}:${slot}`);
      const leftScore = scoreOfficialImage(left, selectorText, slot, `${seed}:${slot}`);
      return rightScore - leftScore;
    });
    const picked = ranked.find((image) => image?.target && !used.has(image.target)) ?? null;
    if (!picked?.target) {
      continue;
    }
    used.add(picked.target);
    selected.push({
      rawUrl: picked.target,
      url: buildProxyVariantUrl(
        picked.target,
        sceneKey,
        slot,
        hashString(`${picked.target}|${sceneKey}|legacy|${slot}`).toString(36),
      ),
      caption: `${level.label} ${captions[slot]}`,
      source: 'wiki',
      focus: focuses[(seed + slot) % focuses.length],
      zoom: candidates.length >= 3 ? 1 + (slot === 1 ? 0.03 : 0) : zooms[slot],
      fallbackUrls: buildImageFallbackUrls(candidates, sceneKey, slot, picked),
    });
  }

  return selected;
}

function buildCuratedOfficialSceneImages(level, sceneKey = '', contextText = '', excludeIdentities = []) {
  const officialImagesRaw = getOfficialGalleryImages(level);
  const officialImages = officialImagesRaw.filter((image) => !isLowSignalOfficialImage(image));
  const candidates = officialImages.length > 0 ? officialImages : officialImagesRaw;
  if (candidates.length === 0) {
    return [];
  }

  const seed = hashString(`${level.slug}|${sceneKey}`);
  const selectorText = buildSceneSelectorText(level, sceneKey, contextText);
  const focuses = ['50% 50%', '24% 42%', '76% 58%'];
  const zooms = [1, 1.08, 1.14];
  const captions = ['环境总览', '异常细部', '前路线索'];
  const rankings = Array.from({ length: 3 }, (_, slot) =>
    [...candidates].sort((left, right) => {
      const rightScore = scoreOfficialImage(right, selectorText, slot, `${seed}:${slot}`);
      const leftScore = scoreOfficialImage(left, selectorText, slot, `${seed}:${slot}`);
      return rightScore - leftScore;
    }),
  );
  const used = new Set();
  const excluded = new Set((excludeIdentities ?? []).map((item) => String(item ?? '').trim()).filter(Boolean));
  const selected = [];

  for (let slot = 0; slot < 3; slot += 1) {
    const ranked = rankings[slot] ?? candidates;
    const picked =
      ranked.find((image) => image?.target && !used.has(image.target) && !excluded.has(String(image.target).trim())) ??
      ranked.find((image) => image?.target && !used.has(image.target)) ??
      null;
    if (!picked?.target) {
      continue;
    }
    used.add(picked.target);
    selected.push({ picked, slot });
  }

  const remaining = candidates.filter((image) => !used.has(image.target))
    .slice(0, 3)
    .map((picked, index) => ({ picked, slot: (selected.length + index) % 3 }));
  return [...selected, ...remaining].map(({ picked, slot }) => ({
    rawUrl: picked.target,
    url: buildProxyVariantUrl(
      picked.target,
      sceneKey,
      slot,
      hashString(`${picked.target}|${sceneKey}|${slot}`).toString(36),
    ),
    caption: `${level.label} ${captions[slot]}`,
    source: 'wiki',
    promptSlot: slot,
    focus: focuses[(seed + slot) % focuses.length],
    zoom: candidates.length >= 3 ? 1 + (slot === 1 ? 0.04 : 0) : zooms[slot],
    fallbackUrls: buildImageFallbackUrls(candidates, sceneKey, slot, picked),
  }));
}

function sceneImageIdentity(image = {}) {
  const address = String(image?.rawUrl ?? image?.url ?? '').trim();
  return address || (image?.id !== undefined ? `${image.source || 'asset'}:${image.id}` : '');
}

function dedupeSceneImages(images = []) {
  return uniqueBy(images, (image) => sceneImageIdentity(image)).filter((image) => Boolean(sceneImageIdentity(image)));
}

function normalizeGeneratedSceneImage(image, promptSpecs = [], sceneKey = '', slot = 0, officialImages = []) {
  if (!image?.url) {
    return null;
  }

  return {
    ...image,
    url: appendVariant(image.url, sceneKey, slot),
    caption: promptSpecs[slot]?.caption ?? image.caption,
    source: 'generated',
    focus: ['50% 50%', '30% 42%', '70% 58%'][slot % 3],
    zoom: 1 + (slot === 1 ? 0.03 : 0),
    // 已通过语义门的生成图加载失败时宁可让客户端重新生成，不能悄悄换成
    // 只按层级匹配、没有绑定本回合最终正文的官方旧图。
    fallbackUrls: [],
  };
}

export async function normalizeVerifiedGeneratedImages(
  images, promptSpecs, sceneKey, officialImages, slotOffset = 0, feedbackBinding = '', signal, dependencies = {},
) {
  return withImageOperationSignal(signal, workSignal => normalizeVerifiedGeneratedImagesInOperation(
    images, promptSpecs, sceneKey, officialImages, slotOffset, feedbackBinding, workSignal, dependencies,
  ));
}

const candidateQualityOptions = (visualSpec, signal) => ({ minWidth: 1024, minHeight: 932,
  checkText: true, visualSpec, semanticReview: 'joint', signal });

// Pre-run the exact same checks on the downloaded ORIGINAL. The result can
// never enter the pool. Only SHA-keyed OCR/person evidence is reusable by
// the 3-shot verifier; current holds and semantic binding are checked again.
async function primeGeneratedOriginal({ image, spec }, { signal }) {
  const asset = await readGeneratedImageAsset(image.id, { signal, localOnly: true });
  assertImageOperationActive(signal);
  if (!asset?.buffer) throw interruptedImagePipeline();
  await checkImageQuality(asset.buffer, candidateQualityOptions(spec.visualSpec, signal));
  assertImageOperationActive(signal);
}

async function normalizeVerifiedGeneratedImagesInOperation(
  images,
  promptSpecs,
  sceneKey,
  officialImages,
  slotOffset = 0,
  feedbackBinding = '',
  signal,
  { loadAsset = readGeneratedImageAsset, qualityCheck = checkImageQuality, onRejected } = {},
) {
  assertImageOperationActive(signal);
  const checked = await Promise.all((images ?? []).map(async (image, index) => {
    assertImageOperationActive(signal);
    if (!image?.id || image?.source !== 'generated') return null;
    try {
      const asset = await loadAsset(image.id, { signal, localOnly: true });
      assertImageOperationActive(signal);
      if (!asset?.buffer) throw interruptedImagePipeline();
      const promptSpec = promptSpecs[index] ?? {};
      if (!promptSpec.visualSpec?.semanticContract?.evidencePresent) throw interruptedImagePipeline();
      const quality = await qualityCheck(asset.buffer, candidateQualityOptions(promptSpec.visualSpec, signal));
      assertImageOperationActive(signal);
      if (!quality.valid || quality.score < 80) {
        recordImageRejection(feedbackBinding, promptSpec.slot, quality.issues);
        onRejected?.(promptSpec.slot, quality.issues);
        console.warn(`[images] rejected generated asset ${image.id}: ${quality.issues.join(', ')}`);
        return null;
      }
      const promptSlot = Number.isInteger(promptSpec.slot) ? promptSpec.slot : index;
      const normalized = normalizeGeneratedSceneImage(
        image,
        promptSpecs,
        sceneKey,
        index,
        officialImages,
      );
      return normalized
        ? {
          ...normalized,
          assetHash: crypto.createHash('sha256').update(asset.buffer).digest('hex'),
          focus: ['50% 50%', '30% 42%', '70% 58%'][(promptSlot + slotOffset) % 3],
          promptSlot,
          ...(Number.isInteger(promptSpec.slotAcquisitionRevision)
            ? { slotAcquisitionRevision: promptSpec.slotAcquisitionRevision } : {}),
          visualFocus: promptSpec.visualSpec?.focusObject || '',
          qualityVerified: true,
          semanticReviewRequired: true,
          qualityScore: quality.score,
          generationLabelEvidence: quality.metrics.generationLabelEvidence ?? null,
          qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
          qualityScope: quality.metrics.pixelAnalysisAvailable
            ? 'decode-resolution-overlay-pixels-duplicate-final-text-visual-facts-semantics-local-person'
            : 'decode-resolution-evidence',
          perceptualHash: quality.metrics.perceptualHash ?? '',
          semanticContractDigest: quality.metrics.semanticContractDigest ?? '',
          finalTextDigest: quality.metrics.finalTextDigest ?? '',
          finalTextFingerprint: quality.metrics.finalTextFingerprint ?? '',
          visualFactsDigest: quality.metrics.visualFactsDigest ?? '',
        }
        : null;
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      console.warn(`[images] quality check failed for ${image.id}: ${error.message}`);
      if (/^(?:IMAGE_|GENERATION_)/u.test(String(error?.code ?? ''))) throw error;
      throw interruptedImagePipeline(error);
    }
  }));

  const accepted = [];
  for (const image of checked.filter(Boolean).sort((a, b) => a.promptSlot - b.promptSlot)) {
    const isPixelDuplicate = image.perceptualHash && accepted.some(
      (existing) => hammingDistance(existing.perceptualHash, image.perceptualHash) <= 5,
    );
    if (isPixelDuplicate) {
      recordImageRejection(feedbackBinding, image.promptSlot, ['duplicate_pixels']);
      onRejected?.(image.promptSlot, ['duplicate_pixels']);
      console.warn(`[images] rejected generated asset ${image.id}: duplicate pixel hash`);
      continue;
    }
    accepted.push(image);
  }
  return dedupeSceneImages(accepted);
}

export async function loadSceneImageOriginal(image, {
  signal, ...dependencies
} = {}) {
  return withImageOperationSignal(signal, workSignal => loadSceneImageOriginalInOperation(image, {
    ...dependencies, signal: workSignal,
  }));
}

async function loadContentAddressedSceneOriginal(image, signal, loadSourceOriginal) {
  const hash = String(image?.url || '').match(/^\/api\/images\/source\/([a-f0-9]{64})$/u)?.[1];
  if (!hash || image?.assetHash !== hash) return null;
  const asset = await loadSourceOriginal(hash);
  signal?.throwIfAborted?.();
  // This proves only the local bytes delivered, never the browser's claimed
  // scene approval. New body/source/action review remains mandatory.
  return asset?.assetHash === hash && Buffer.isBuffer(asset.buffer)
    && crypto.createHash('sha256').update(asset.buffer).digest('hex') === hash
    ? { ...asset, grantsQualityApproval: false } : null;
}

async function loadSceneImageOriginalInOperation(image, {
  signal,
  loadSourceOriginal = readSourceOriginalAsset,
  loadGeneratedOriginal = readGeneratedImageAsset,
  loadRemoteOriginal = (url) => fetchRemoteImage(url, 8000, 1),
} = {}) {
  assertImageOperationActive(signal);
  if (String(image?.url || '').startsWith('/api/images/source/')) {
    return loadContentAddressedSceneOriginal(image, signal, loadSourceOriginal);
  }
  if (image?.source === 'generated') {
    const asset = await loadGeneratedOriginal(image.id, { signal });
    assertImageOperationActive(signal); return asset;
  }
  const localUrl = String(image?.url || '');
  if (localUrl.startsWith('/api/images/source/') || image?.sourceCandidateVersion) {
    const assetHash = localUrl.match(/^\/api\/images\/source\/([a-f0-9]{64})$/u)?.[1];
    // A missing/corrupt immutable original never falls back to a remote URL
    // whose refreshed pixels could differ from those that earned approval.
    if (!assetHash || image?.assetHash !== assetHash) return null;
    const asset = await loadSourceOriginal(assetHash);
    assertImageOperationActive(signal);
    return asset?.assetHash === assetHash ? asset : null;
  }
  const asset = await loadRemoteOriginal(image?.rawUrl);
  assertImageOperationActive(signal); return asset;
}

export async function reviewCompletedSceneImages(images, binding, evidence, signal, {
  jointReview = reviewVerifiedSceneImageSet,
  loadAsset = image => loadSceneImageOriginal(image, { signal }),
  reviewStore = retainedReviewStore, finalText, onRejected,
} = {}) {
  return withImageOperationSignal(signal, async workSignal => {
    assertImageOperationActive(workSignal);
    if (images.length !== 3) throw incompleteImageSet(binding, images.length);
    // Keep an approval that arrives after the action deadline out of the
    // retained verdict store as well as out of the HTTP response.
    const guardedReviewStore = { ...reviewStore, recordResult: async (...args) => {
      assertImageOperationActive(workSignal);
      return reviewStore.recordResult(...args);
    } };
    let review;
    try { review = await jointReview(images, { evidence, finalText, signal: workSignal, loadAsset, reviewStore: guardedReviewStore }); }
    catch (error) {
      if (error?.code === 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING') error.preparedCount = images.length;
      throw error;
    }
    assertImageOperationActive(workSignal);
    if (review.valid) return images.map((image) => ({ ...image, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed' }));
    await onRejected?.(review.rejected, review.rejections, review.minimumReviewForNewNear);
    assertImageOperationActive(workSignal);
    discardReviewedImages(binding, review.rejected, review.rejections);
    console.warn(`[images] joint visual review rejected ${review.rejected.length}/3: ${review.issues.join('; ').slice(0, 240)}`);
    throw incompleteImageSet(binding, Math.max(0, 3 - review.rejected.length));
  });
}

function composeSceneImageSet(officialImages, generatedImages = []) {
  const slots = [[], [], []];
  // Keep already verified generated originals ahead of newly found source
  // alternatives for the same slot. A same-slot alternative can still make
  // room for a distinct third shot; an image must never fill a different slot.
  for (const image of [...generatedImages, ...officialImages]) {
    if (image?.qualityVerified === true && Number.isInteger(image.promptSlot) && sceneImageIdentity(image)) {
      slots[image.promptSlot]?.push(image);
    }
  }
  const sharesPixels = (left, right) => sceneImageIdentity(left) === sceneImageIdentity(right)
    || (left.assetHash && left.assetHash === right.assetHash)
    || (left.perceptualHash && right.perceptualHash && hammingDistance(left.perceptualHash, right.perceptualHash) <= 5);
  let best = [];
  // At most six source candidates and three generated originals; find the
  // largest compatible set rather than greedily blocking a later exact slot.
  function select(slot, chosen) {
    if (chosen.length + slots.length - slot <= best.length) return;
    if (slot === slots.length) { best = chosen; return; }
    for (const image of slots[slot]) {
      if (!chosen.some((prior) => sharesPixels(prior, image))) select(slot + 1, [...chosen, image]);
      if (best.length === slots.length) return;
    }
    select(slot + 1, chosen);
  }
  select(0, []);
  return best;
}

function truncateText(text, maxLength = 420) {
  const value = normalizeSpace(text);
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength).trim()}...`;
}

function takeLeadingSentences(text = '', limit = 2) {
  return normalizeSpace(text)
    .split(/(?<=[。！？；])/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .slice(0, limit)
    .join('');
}

function normalizeClassNumber(raw = '') {
  const value = String(raw ?? '').trim().toUpperCase();
  const map = {
    O: '0',
    〇: '0',
    零: '0',
    一: '1',
    二: '2',
    三: '3',
    四: '4',
    五: '5',
    I: '1',
    II: '2',
    III: '3',
    IV: '4',
    V: '5',
  };

  if (/^[0-5]$/.test(value)) {
    return value;
  }

  if (map[value]) {
    return map[value];
  }

  return '';
}

function extractSurvivalDifficulty(blocks = [], summary = []) {
  const lines = [...summary, ...blocks].map((line) => normalizeSpace(line)).filter(Boolean);
  const joined = lines.join('\n');

  const classMatch =
    joined.match(/生存难度(?:等级)?\s*[:：]?\s*(?:Class|CLASS|类别)?\s*([0-5O〇零一二三四五IVX]+)/u) ||
    joined.match(/(?:Class|CLASS)\s*([0-5O〇零一二三四五IVX]+)/u);

  if (classMatch?.[1]) {
    const normalized = normalizeClassNumber(classMatch[1]);
    if (normalized) {
      return `Class ${normalized}`;
    }
  }

  if (/宜居|安全\b|实体绝迹|无实体/u.test(joined) && /极低|低风险|稳定|安全/u.test(joined)) {
    return 'Class 0';
  }

  if (/死区|极端危险|极高危|近乎必死|高度致命|无法生还/u.test(joined)) {
    return 'Class 5';
  }

  return '';
}

function estimateSurvivalDifficulty({ difficulty = '', hazards = [], summary = [], blocks = [] } = {}) {
  const extracted = extractSurvivalDifficulty(blocks, summary);
  if (extracted) {
    return extracted;
  }

  const source = normalizeSpace([difficulty, ...(hazards ?? []), ...(summary ?? []), ...(blocks ?? []).slice(0, 3)].join(' '));
  if (/坠落|冲击|切出失败|重力错置|单体地标|出口条件苛刻|致命|高温|深渊/u.test(source)) {
    return 'Class 4';
  }
  if (/迷失|低温|失温|实体|湿滑|路径误导|长廊/u.test(source)) {
    return 'Class 3';
  }
  if ((hazards ?? []).length >= 2) {
    return 'Class 2';
  }
  return 'Class 1';
}

async function fetchRandomLevelFromSite(excluded = [], options = {}) {
  const exclusionSet = new Set(excluded);
  const attempts = Math.max(1, Number(options.attempts ?? 6) || 6);
  const timeoutMs = Math.max(1500, Number(options.timeoutMs ?? Math.max(5000, Math.floor(WIKI_FETCH_TIMEOUT_MS * 0.75))) || Math.max(5000, Math.floor(WIKI_FETCH_TIMEOUT_MS * 0.75)));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await fetchWiki(`${BASE_URL}/random:random-level-cn`, {
      timeoutMs,
      retries: 1,
    });

    if (!response.ok) {
      break;
    }

    const html = await response.text();
    const entries = extractIndexEntriesFromPage(html);
    const picked = entries.find((entry) => !exclusionSet.has(entry.slug));
    if (picked) {
      onlineLevelHintMap.set(picked.slug, picked);
      return picked;
    }
  }

  return null;
}

function buildBundledOpeningLevel(seed) {
  const hazardText = (seed.hazards ?? []).join('、') || '空间结构与路径误导';
  const entityText = (seed.entities ?? []).join('、');
  const findText = (seed.finds ?? []).join('、') || '可携带的基础补给';
  const actionText = (seed.openingActions ?? []).join('、');
  const summary = [
    OPENING_ENVIRONMENT[seed.slug] || '',
    `本层已确认的主要风险包括${hazardText}。${entityText ? `记录中出现过${entityText}；这些名称只作为警戒范围，不表示它们一定就在眼前。` : '目前没有足够证据确认固定实体活动。'}`,
    `可重点核查的资源包括${findText}。可靠的初步探索策略是${actionText || '先确认参照物、退路与环境变化，再决定移动方向'}。`,
  ];
  const level = {
    ...seed,
    title: composeLevelTitle(seed.label, seed.alias),
    survivalDifficulty: estimateSurvivalDifficulty({
      difficulty: seed.difficulty,
      hazards: seed.hazards,
      summary,
      blocks: summary,
    }),
    url: `${BASE_URL}/${seed.slug}`,
    summary,
    blocks: summary,
    levelIntro: summary,
    levelIntroVersion: 'bundled-curated-v1',
    summarySource: 'bundled-curated',
    sources: {
      primary: `${BASE_URL}/${seed.slug}`,
      supplementary: [],
    },
    supplementalSources: [],
    gallery: [],
    cacheState: 'bundled-ready',
  };
  return normalizeRuntimeLevel(attachLevelSemanticContract(
    attachSourceContract(level, { worldReferences: worldReferenceSeeds }),
  ));
}

export function hasReadyLevelContent(level) {
  const contract = level?.sourceContract ?? {};
  const evidenceCount = Array.isArray(contract.evidence) ? contract.evidence.length : 0;
  const concreteSceneObjects = [
    ...(Array.isArray(contract.operableObjects) ? contract.operableObjects : []),
    ...(Array.isArray(contract.visualCues) ? contract.visualCues : []),
    ...(Array.isArray(contract.spatialAnchors) ? contract.spatialAnchors : []),
    ...(Array.isArray(contract.pathObjects) ? contract.pathObjects : []),
  ].filter(Boolean);
  // A wiki archive with a few poetic lines can yield a contract and several
  // near-identical facts, yet cannot support a 500+ character playable turn.
  // Curated bundled openings have separately authored scene material.
  const wikiArchiveReady = level?.summarySource !== 'wiki' || Boolean(
    hasCompleteLore(level)
    && Number(level.loreSource?.chars || 0) >= 400
    && (level.facts?.space?.length || 0) >= 2,
  );
  const canReassess = level?.facts?.identity?.slug
    && ['space', 'sensoryRules', 'anomalies', 'hazards', 'entities', 'resources']
      .every((key) => Array.isArray(level.facts[key]));
  const playability = canReassess
    ? getFinalPlayability(level.facts, { title: level.label || level.name })
    : level?.playability;
  return Boolean(
    level?.slug
    && level?.visualPrompt
    && playability?.playable !== false
    && wikiArchiveReady
    && Array.isArray(level.levelIntro) && level.levelIntro.some((line) => typeof line === 'string' && line.trim())
    // 网页按钮、作者提示或互动组件文字也可能被解析成“介绍”。只有同时
    // 存在来源证据和可描写的具体场景对象，才允许进入随机开场池。
    && evidenceCount > 0
    && concreteSceneObjects.length > 0,
  );
}

export function getReadyOpeningLevels() {
  const readyBySlug = new Map(
    levelSeeds
      .filter((seed) => OPENING_VISUAL_LEVELS.has(seed.slug))
      .map((seed) => [seed.slug, buildBundledOpeningLevel(seed)]),
  );

  for (const [slug, entry] of lastSuccessfulPageCache.entries()) {
    // This is a candidate catalog only. Final selection goes through
    // getLevelData; recompiling every source here made random starts take 30s.
    const normalized = entry?.level;
    if (hasReadyLevelContent(normalized)) {
      const canReassess = normalized?.facts?.identity?.slug
        && ['space', 'sensoryRules', 'anomalies', 'hazards', 'entities', 'resources']
          .every((key) => Array.isArray(normalized.facts[key]));
      const playability = canReassess
        ? getFinalPlayability(normalized.facts, { title: normalized.label || normalized.name })
        : normalized.playability;
      readyBySlug.set(slug, {
        ...normalized,
        playability,
        cacheState: 'verified-cache',
      });
    }
  }

  return [...readyBySlug.values()];
}

export async function pickRandomLevel(excluded = [], options = {}) {
  const exclusionSet = new Set(excluded);
  const fastMode = Boolean(options?.fastMode);
  const requireOnline = options?.requireOnline !== false;
  const fullIndex = options?.fullIndex !== false;
  const timeoutMs = fastMode ? FAST_INDEX_FETCH_TIMEOUT_MS : WIKI_FETCH_TIMEOUT_MS;
  const retries = fastMode ? 1 : 2;
  const requestedMaxSources = Number(options?.maxSources ?? (fastMode ? 4 : ONLINE_LEVEL_INDEX_SOURCES.length));
  const maxSources = fullIndex
    ? ONLINE_LEVEL_INDEX_SOURCES.length
    : Math.max(1, Math.min(ONLINE_LEVEL_INDEX_SOURCES.length, requestedMaxSources || ONLINE_LEVEL_INDEX_SOURCES.length));
  let onlineSelectionError = null;

  try {
    const onlineEntries = await fetchOnlineLevelIndex({
      timeoutMs,
      retries,
      maxSources,
    });
    const onlinePool = onlineEntries.filter((entry) => !exclusionSet.has(entry.slug));
    if (onlinePool.length > 0) {
      return onlinePool[Math.floor(Math.random() * onlinePool.length)];
    }
    onlineSelectionError = new Error('online_index_pool_empty');
  } catch (error) {
    onlineSelectionError = error;
  }

  try {
    const onlineRandom = await fetchRandomLevelFromSite(excluded, {
      attempts: fastMode ? 2 : 6,
      timeoutMs: fastMode ? FAST_RANDOM_LEVEL_TIMEOUT_MS : Math.max(5000, Math.floor(WIKI_FETCH_TIMEOUT_MS * 0.75)),
    });
    if (onlineRandom) {
      return onlineRandom;
    }
  } catch (error) {
    if (!onlineSelectionError) {
      onlineSelectionError = error;
    }
  }

  if (requireOnline) {
    const detail = onlineSelectionError?.message ? `: ${onlineSelectionError.message}` : '';
    throw new Error(`online_level_selection_failed${detail}`);
  }

  const preferredSeeds = levelSeeds.filter((seed) => OPENING_VISUAL_LEVELS.has(seed.slug));
  const preferredCandidates = preferredSeeds.filter((seed) => !exclusionSet.has(seed.slug));
  const fallbackCandidates = levelSeeds.filter((seed) => !exclusionSet.has(seed.slug));
  const pool = preferredCandidates.length > 0 ? preferredCandidates : fallbackCandidates.length > 0 ? fallbackCandidates : preferredSeeds;
  return pool[Math.floor(Math.random() * pool.length)];
}

export async function getLevelData(slug, options = {}) {
  const normalizedSlug = String(slug ?? '').trim().toLowerCase();
  if (!normalizedSlug) {
    throw new Error('wiki_level_slug_required');
  }

  await persistentLevelCacheReady;

  // A hot-cache eviction is not deletion of the primary article. Load only
  // the requested durable source, then run the same global normalization as
  // other cached sources; do not compile the whole archive on startup.
  if (!hasCompleteLore(lastSuccessfulPageCache.get(normalizedSlug)?.level)) {
    const archived = await levelResourceCache.get(normalizedSlug);
    if (hasCompleteLore(archived)) {
      const entry = { level: archived, fetchedAt: Date.parse(archived.loreSource?.transport?.fetchedAt || '') || 0 };
      lastSuccessfulPageCache.set(normalizedSlug, entry);
      setPageCacheEntry(normalizedSlug, entry);
    }
  }

  const fresh = pageCache.get(normalizedSlug);
  if (
    !options?.forceRefresh
    && fresh?.level
    && hasCompleteLore(fresh.level)
    && Date.now() - fresh.fetchedAt < PAGE_CACHE_TTL_MS
  ) {
    return loadLevelData(normalizedSlug, options);
  }

  const stale = lastSuccessfulPageCache.get(normalizedSlug);
  if (!options?.forceRefresh && options?.staleWhileRevalidate !== false && hasCompleteLore(stale?.level)) {
    if (needsLevelIntroUpdate(stale.level)) {
      const upgraded = normalizeCachedLevelContracts(await enhanceLevelWithFacts(stale.level, ''));
      const upgradedEntry = { level: upgraded, fetchedAt: stale.fetchedAt };
      lastSuccessfulPageCache.set(normalizedSlug, upgradedEntry);
      setPageCacheEntry(normalizedSlug, upgradedEntry);
      void levelResourceCache.set(upgraded).catch((error) => {
        console.warn(`[level-cache] upgraded cache write skipped for ${normalizedSlug}: ${error.message}`);
      });
      return {
        ...upgraded,
        stale: Date.now() - stale.fetchedAt >= PAGE_CACHE_TTL_MS,
        cacheState: 'stale-upgraded-runtime-contract',
      };
    }
    if (!levelFetchPromises.has(normalizedSlug)) {
      const refreshPromise = loadLevelData(normalizedSlug, {
        ...options,
        forceRefresh: true,
        signal: undefined,
      }).finally(() => levelFetchPromises.delete(normalizedSlug));
      levelFetchPromises.set(normalizedSlug, refreshPromise);
      void refreshPromise.catch((error) => {
        console.warn(`[backrooms] background refresh skipped for ${normalizedSlug}: ${error.message}`);
      });
    }
    return {
      ...normalizeCachedLevelContracts(stale.level),
      stale: Date.now() - stale.fetchedAt >= PAGE_CACHE_TTL_MS,
      cacheState: 'stale-while-revalidate',
    };
  }

  if (levelFetchPromises.has(normalizedSlug)) {
    return levelFetchPromises.get(normalizedSlug);
  }

  const requestPromise = loadLevelData(normalizedSlug, options)
    .finally(() => levelFetchPromises.delete(normalizedSlug));
  levelFetchPromises.set(normalizedSlug, requestPromise);
  return requestPromise;
}

async function loadLevelData(slug, options = {}) {
  options?.signal?.throwIfAborted?.();
  const forceRefresh = Boolean(options?.forceRefresh);
  const timeoutMs = Math.max(1500, Number(options?.timeoutMs ?? WIKI_FETCH_TIMEOUT_MS) || WIKI_FETCH_TIMEOUT_MS);
  const retries = Math.max(1, Number(options?.retries ?? 2) || 2);
  const fetchBranches = options?.fetchBranches !== false;
  const branchTimeoutMs = Math.max(1200, Number(options?.branchTimeoutMs ?? timeoutMs) || timeoutMs);
  const cached = pageCache.get(slug);
  const cacheTtl = PAGE_CACHE_TTL_MS;
  if (!forceRefresh && cached && hasCompleteLore(cached.level) && Date.now() - cached.fetchedAt < cacheTtl) {
    if (cached.level?.summarySource === 'unavailable') {
      pageCache.delete(slug);
      throw new Error(`wiki_level_unavailable:${slug}:cached_unavailable`);
    }
    const needsContractNormalization = cached.level?.summarySource === 'wiki'
      && (
        cached.level?.sourceContract?.version !== SOURCE_CONTRACT_VERSION
        || cached.level?.semanticContract?.version !== SEMANTIC_CONTRACT_VERSION
      );
    const sourceNormalized = needsContractNormalization
      ? normalizeCachedLevelContracts(cached.level ?? {})
      : cached.level ?? {};
    let cachedLevel = !needsContractNormalization && sourceNormalized?.semanticContract
      ? sourceNormalized
      : attachLevelSemanticContract(sourceNormalized);
    if (needsLevelIntroUpdate(cachedLevel)) {
      cachedLevel = await enhanceLevelWithFacts(cachedLevel, '');
    }
    if (cachedLevel !== cached.level) {
      setPageCacheEntry(slug, { level: cachedLevel, fetchedAt: cached.fetchedAt });
    }
    return normalizeCachedLevelContracts(cachedLevel);
  }

  const seed = getSeed(slug);

  try {
    // 中文 Fandom 完整资料独立归档；同编号不等于同一设定，不混入主叙事。
    const fandomSupplementPromise = options?.fetchSupplementary === false
      ? Promise.resolve(null)
      : fetchArchivedFandomSupplement(slug, {
        timeoutMs: Math.min(3500, timeoutMs),
        signal: options?.signal,
      }).catch((error) => {
        if (!options?.signal?.aborted) {
          console.warn(`[fandom] supplementary fetch skipped for ${slug}: ${error.message}`);
        }
        return null;
      });

    // 中文 Wikidot 是中文层级的权威主源。Miraheze/翻译只允许在非关键路径显式启用。
    let summary = '';
    let blocks = [];
    let label = seed.label;
    let alias = seed.alias;
    let summarySource = 'unavailable';
    let pageImages = [];
    let loreSource = null;
    let html = ''; // 保存原始 HTML 用于 LevelFacts 增强
    const preferWikidot = options?.preferWikidot === true || slug.startsWith('level-c-');
    const allowMiraheze = options?.allowMiraheze === true;
    let mirahezeFailed = preferWikidot || !allowMiraheze;

    if (!mirahezeFailed) try {
      console.log(`[backrooms] Trying Miraheze for ${slug}`);
      const englishData = await fetchMirahezeLevelData(slug, {
        signal: options?.signal,
        timeoutMs,
      });
      options?.signal?.throwIfAborted?.();

      const translated = await translateLevelData(englishData, {
        signal: options?.signal,
        timeoutMs,
      });
      options?.signal?.throwIfAborted?.();

      summary = normalizeLevelTextCollection(translated.summary, 3);
      blocks = normalizeLevelTextCollection(translated.blocks, 24);

      // 从标题提取 label 和 alias
      const titleMatch = englishData.title.match(/^(Level\s*(?:[A-Z]-)?\d+(?:\.\d+)?(?:-\d+)?)\s*-\s*[""「『]?(.*?)[""」』]?$/iu);
      if (titleMatch && titleMatch[2]) {
        // 有完整的 "Level X - 别名" 格式
        label = titleMatch[1] || seed.label;
        alias = titleMatch[2] || seed.alias;
      } else {
        // 只有 "Level X"，从 title 提取 label，alias 用 seed 默认值
        const simpleLabelMatch = englishData.title.match(/^(Level\s*(?:[A-Z]-)?\d+(?:\.\d+)?(?:-\d+)?)/iu);
        label = simpleLabelMatch?.[1] || seed.label;
        alias = seed.alias; // 使用 levelSeeds 里的默认别名
      }

      summarySource = 'miraheze';
      console.log(`[backrooms] Miraheze success: ${summary.length} chars, ${blocks.length} blocks`);

      // Miraheze 成功后，尝试从 Wikidot 抓取图片（文本用 Miraheze，图片用 Wikidot）
      try {
        const wikidotResponse = await fetchWiki(`${BASE_URL}/${slug}`, {
          timeoutMs: branchTimeoutMs || 15000,
          retries: 1,
          signal: options?.signal,
        });
        if (wikidotResponse.ok) {
          const wikidotHtml = await wikidotResponse.text();
          html = wikidotHtml; // 保存 HTML 用于 LevelFacts 增强
          const $ = cheerio.load(wikidotHtml);
          const root = pickRoot($);
          pageImages = extractOfficialPageGallery(root, $, slug, label);
          console.log(`[backrooms] Fetched ${pageImages.length} images from Wikidot for ${slug}`);
        }
      } catch (wikidotImageError) {
        console.warn(`[backrooms] Failed to fetch Wikidot images for ${slug}: ${wikidotImageError.message}`);
      }
    } catch (mirahezError) {
      console.warn(`[backrooms] Miraheze failed for ${slug}: ${mirahezError.message}, falling back to Wikidot`);
      mirahezeFailed = true;
    }

    // Miraheze 失败时降级到 Wikidot
    if (mirahezeFailed) {
      const response = await fetchWiki(`${BASE_URL}/${slug}`, {
        timeoutMs,
        retries,
        signal: options?.signal,
      });
      options?.signal?.throwIfAborted?.();

      if (!response.ok) {
        const stale = lastSuccessfulPageCache.get(slug);
        if (hasCompleteLore(stale?.level)) {
          return {
            ...stale.level,
            stale: true,
            errorReason: `wiki_http_${response.status}`,
          };
        }
        throw new Error(`wiki_level_unavailable:${slug}:wiki_http_${response.status}`);
      }

      html = await response.text(); // 赋值给外部作用域的 html 变量
      loreSource = extractLoreSource(html, { url: `${BASE_URL}/${slug}` });
      loreSource.transport = response.sourceTransport;
      if (!hasCompleteLore({ loreSource })) throw new Error(`wiki_archive_incomplete:${slug}`);
      options?.signal?.throwIfAborted?.();
      const $ = cheerio.load(html);
      const root = pickRoot($);
      root.find(
        'style,script,iframe,pre,code,form,textarea,.footnotes-footer,.creditRate,.code,.collapsible-block,.list-pages-box,.licensebox,.page-rate-widget-box,.toc,.options,.iframe-container,#comments,.comments,.comments-box,.forum-thread-box,.forum-thread-container,.thread-container,.discussion,.page-comments,.rate-box-with-credit',
      ).remove();
      root.find('sup.footnoteref,a.footnoteref,del,s').remove();
      root.find('[style]').filter((_, element) => {
        return /line-through/i.test($(element).attr('style') || '');
      }).remove();

      const titleText = normalizeSpace($('#page-title').text() || $('title').text());
      const titleMatch = titleText.match(/^(Level\s*(?:[A-Z]-)?\d+(?:\.\d+)?(?:-\d+)?)\s*-\s*[“”「『]?(.*?)[“”」』]?$/iu);
      label = titleMatch?.[1] ?? seed.label;
      alias = titleMatch?.[2] ?? seed.alias;

      const descriptionBlocks = extractDescriptionBlocks(root, $);
      const rawBlocks = root
        .find('h1,h2,h3,p,blockquote,li,td')
        .map((_, element) => normalizeSpace($(element).text()))
        .get();

      blocks = summarizeBlocks(rawBlocks.map(cleanArchiveDescriptionLine)).map((block) => compactBlock(block, 360));
      summary = extractObjectiveArchiveSummary(rawBlocks, descriptionBlocks).map((block) => compactBlock(block, 260));
      const hasWikiText = summary.length > 0 || blocks.length > 0;
      if (!hasWikiText) {
        throw new Error(`wiki_level_empty:${slug}`);
      }
      summarySource = 'wiki';

      // Wikidot 图片抓取
      pageImages = extractOfficialPageGallery(root, $, slug, label);
      console.log(`[images] ${slug} Wikidot main branch strict images: ${pageImages.length}`);
      if (fetchBranches && pageImages.length < 3) {
        const branchImages = await Promise.allSettled(
          OFFICIAL_BRANCH_URLS.filter((baseUrl) => baseUrl !== BASE_URL).map((baseUrl) =>
            fetchBranchGallery(baseUrl, slug, label, {
              timeoutMs: branchTimeoutMs,
              retries: 1,
            }),
          ),
        );
        options?.signal?.throwIfAborted?.();
        const merged = branchImages
          .filter((item) => item.status === 'fulfilled')
          .flatMap((item) => item.value);
        pageImages = uniqueBy([...pageImages, ...merged], (item) => item.url).slice(0, 12);
        console.log(`[images] ${slug} after Wikidot branch merge: ${pageImages.length}`);
      }
    }
    console.log(`[images] ${slug} final official images: ${pageImages.length} (source=${summarySource})`);
    const fandomSupplement = await fandomSupplementPromise;
    options?.signal?.throwIfAborted?.();

    // 统一处理（无论 Miraheze 还是 Wikidot）
    const resolvedSeed = deriveDynamicLevelTraits(seed, {
      label,
      alias,
      summary,
      blocks,
      wikiVerified: summarySource === 'wiki' || summarySource === 'miraheze',
    });

    const gallery = pageImages.map((item, index) =>
      decorateExternalImage(item.url, item.caption || `${label} 档案图像 ${index + 1}`, 'wiki'),
    );

    const level = {
      slug,
      label,
      alias,
      title: composeLevelTitle(label, alias),
      difficulty: resolvedSeed.difficulty,
      survivalDifficulty: estimateSurvivalDifficulty({
        difficulty: resolvedSeed.difficulty,
        hazards: resolvedSeed.hazards,
        summary,
        blocks,
      }),
      url: `${BASE_URL}/${slug}`,
      summary,
      summarySource,
      blocks,
      supplementalSources: fandomSupplement ? [fandomSupplement] : [],
      loreSource,
      sources: {
        primary: `${BASE_URL}/${slug}`,
        supplementary: fandomSupplement?.url ? [fandomSupplement.url] : [],
      },
      gallery,
      visualPrompt: resolvedSeed.visualPrompt,
      openingActions: resolvedSeed.openingActions,
      hazards: resolvedSeed.hazards,
      entities: resolvedSeed.entities,
      finds: resolvedSeed.finds,
      groups: resolvedSeed.groups,
    };

    const sourcedLevel = attachSourceContract(level, { worldReferences: worldReferenceSeeds });
    const levelWithContract = attachLevelSemanticContract(sourcedLevel);

    // 增强层级数据：提取 LevelFacts 并编译稳定的介绍
    let enhancedLevel = levelWithContract;
    try {
      // 只在有 HTML 内容时进行增强（Wikidot 路径）
      if (summarySource === 'wiki' && typeof html === 'string' && html.length > 0) {
        enhancedLevel = await enhanceLevelWithFacts(levelWithContract, html);
        console.log(`[level-facts] Enhanced ${slug} with facts-v${enhancedLevel.levelIntroVersion || 'none'}`);
      }
    } catch (enhanceError) {
      console.warn(`[level-facts] Failed to enhance ${slug}: ${enhanceError.message}`);
      // 失败时使用原始层级数据
    }

    enhancedLevel = normalizeCachedLevelContracts(enhancedLevel);
    setPageCacheEntry(slug, { level: enhancedLevel, fetchedAt: Date.now() });
    lastSuccessfulPageCache.set(slug, { level: enhancedLevel, fetchedAt: Date.now() });
    void levelResourceCache.set(enhancedLevel).catch((cacheError) => {
      console.warn(`[backrooms] failed to persist ${slug}: ${cacheError.message}`);
    });
    return enhancedLevel;
  } catch (error) {
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? error;
    }
    const stale = lastSuccessfulPageCache.get(slug);
    if (hasCompleteLore(stale?.level)) {
      return {
        ...normalizeCachedLevelContracts(stale.level),
        stale: true,
        errorReason: error instanceof Error ? error.message : 'wiki_fetch_failed',
      };
    }
    throw error instanceof Error ? error : new Error('wiki_fetch_failed');
  }
}

async function getReferenceSnippet(entry) {
  const page = await getLevelData(entry.slug);
  const snippet = compactBlock(page.summary[0] ?? page.blocks[0] ?? `${entry.name} 是后室中的一个重要${entry.type}。`, 180);
  return {
    type: entry.type,
    name: entry.name,
    slug: entry.slug,
    url: page.url,
    snippet,
  };
}

export async function getWorldCompendium() {
  if (!worldCompendiumPromise) {
    worldCompendiumPromise = Promise.all(worldReferenceSeeds.map(getReferenceSnippet));
  }

  return worldCompendiumPromise;
}

function buildOpeningNarrative(level, sceneKey = '') {
  const seedKey = `${level.slug}|${sceneKey || 'opening'}`;
  const pick = (list = [], fallback = '') => {
    if (!Array.isArray(list) || list.length === 0) {
      return fallback;
    }
    const index = pickRotatingIndex(list.length, seedKey, `opening:narrative:${level.slug}`);
    return list[index] || fallback;
  };

  if (isDynamicLevel(level)) {
    const context = buildDynamicOpeningContext(level);
    const environment = context.environment || '你落脚时先看见了一段还来不及理解的空间轮廓。';
    const warning = context.warning || '危险并不急着扑到你脸上，它只是在你做判断之前把参照悄悄挪走。';
    const hook = ensureConcreteDynamicHook(level, context.hook || '附近一定有更具体的地标，只是它还没把自己完整暴露出来。');
    const [firstAction, secondAction, thirdAction] = context.actions.map(trimActionLead);
    const lead = pick(
      [
        `你切进${level.alias}的第一秒，先撞上的不是抽象的恐惧，而是眼前这层空间本身的脾气：`,
        `你刚落到${level.alias}里，最先扑过来的不是某个实体，而是整片空间对你感官的挤压：`,
        `你踏入${level.alias}的瞬间，先被环境按住了节奏，随后才意识到这里连安静都带着方向性：`,
        `你撞进${level.alias}时，第一感觉不是害怕，而是这片空间在主动调整你的步频：`,
        `你切入${level.alias}后，最先起变化的是感官顺序，声音和距离感像被故意打乱：`,
        `你刚站上${level.alias}，还没看清远处，环境已经先把温度、气味和回声塞到你身上：`,
        `你来到${level.alias}的第一秒，空间先给你一记钝响般的反馈，像在宣布这里不按常识运行：`,
        `你刚踏进${level.alias}，不是你在观察环境，而是环境先把你按进它的叙事里：`,
      ],
      `你切进${level.alias}的第一秒，先撞上的不是抽象的恐惧，而是眼前这层空间本身的脾气：`,
    );
    const sensoryBridge = pick(
      [
        '温度、光线、气味和回声并不各走各的，它们会在同一秒里把你推向判断。',
        '这里的景物从来不只是背景，它们会一起挤压感官，让每一步都带着代价。',
        '你很快发现，这里最先变化的不是道路，而是你依赖道路的方式。',
        '空间不会把规则明说，它只会用细节不断修改你的“安全感”。',
      ],
      '这里的景物从来不只是背景，它们会一起挤压感官，让每一步都带着代价。',
    );
    const pressureLine = pick(
      [
        `更麻烦的是，${warning}`,
        `危险不会等你看清全貌才出现，${warning}`,
        `真正的压力来自参照失稳：${warning}`,
      ],
      `更麻烦的是，${warning}`,
    );
    const closingLine = pick(
      [
        `眼下最稳妥的次序是：先${firstAction || '确认退路'}；随后${secondAction || '辨认周围异常'}；若局面还没彻底收紧，再试着${thirdAction || '朝最明显的地标推进'}。`,
        `把节奏压短会更稳：先${firstAction || '确认退路'}，再${secondAction || '辨认周围异常'}，最后才考虑${thirdAction || '朝最明显的地标推进'}。`,
        `先把第一轮线索吃透：先${firstAction || '确认退路'}，再${secondAction || '辨认周围异常'}；只有在窗口还开着时，才值得${thirdAction || '朝最明显的地标推进'}。`,
      ],
      `眼下最稳妥的次序是：先${firstAction || '确认退路'}；随后${secondAction || '辨认周围异常'}；若局面还没彻底收紧，再试着${thirdAction || '朝最明显的地标推进'}。`,
    );
    let result = compactBlock(
      `${lead}${environment} ${sensoryBridge}${pressureLine} 但这层级并非只留下绝望的平面，${hook} ${closingLine}`,
      360,
    );

    if (result.replace(/\s+/g, '').length < 300) {
      result = compactBlock(
        `${result} 你很清楚，真正能救命的不是勇气，而是把眼前每一处景物都当成线索去读，趁它们还没在下一次错位里改口之前，先替自己找出一个能继续活下去的方向。`,
        360,
      );
    }

    return result;
  }

  const danger = (level.hazards ?? []).slice(0, 2).join('、') || '环境误导';
  const action = level.openingActions?.[0] ?? '先观察环境';
  const finds = (level.finds ?? []).slice(0, 2).join('、') || '补给';
  const environment = OPENING_ENVIRONMENT[level.slug] ?? '光线、材质、湿度和回声都在轻微错位，让空间像一截被现实遗忘的残片。';
  const warning = OPENING_WARNING_LINES[level.slug] ?? `你很快意识到，${danger}不会用夸张的方式提醒你，它只会把每一个小判断都悄悄推偏。`;
  const hook = OPENING_HOOKS[level.slug] ?? `前方较暗的区域与一处反光异常的角落都值得留意，那里也许能找到${finds}，也可能先一步撞上麻烦。`;
  const lead = pick(
    [
      `你从现实边缘跌进${level.alias}时，掌心先擦过粗糙地面，随后才听见空间自己回弹的空声。`,
      `你切入${level.alias}的那一刻，脚底先失去惯常的触感，下一秒回声才慢半拍追上来。`,
      `你刚撞进${level.alias}，鼻腔先被这层空间的气味和湿度占满，随后才分清脚下哪一块地面能站稳。`,
      `你落进${level.alias}时，先听见的是空旷里的轻响，随后才意识到那是你自己脚步被扭曲后的回声。`,
      `你刚进入${level.alias}，光线先把远近关系抹平，等你眨眼时，脚下材质已经像换过一层。`,
      `你踏进${level.alias}之后，空气先压住呼吸，再把地面和墙角的差别一点点推到你眼前。`,
      `你从切入口跌到${level.alias}，手背先碰到冷硬边缘，耳边才补上那一声延迟回来的空间回弹。`,
      `你切入${level.alias}时，第一反应是站稳，第二反应才是确认这片环境到底还讲不讲道理。`,
    ],
    `你从现实边缘跌进${level.alias}时，掌心先擦过粗糙地面，随后才听见空间自己回弹的空声。`,
  );
  const openingBridge = pick(
    [
      '站稳之后，你不会立刻想到地图，只会先想到呼吸、退路和脚下这片地方到底肯不肯让人久站。',
      '你还没来得及规划路线，身体已经先替你把退路和落脚点排了优先级。',
      '在这种空间里，先确认能回撤的路径，往往比先冲向亮处更重要。',
      '你先学会的不是勇敢，而是把每个细节都当成“是否还能活着推进”的证据。',
    ],
    '站稳之后，你不会立刻想到地图，只会先想到呼吸、退路和脚下这片地方到底肯不肯让人久站。',
  );
  let result = compactBlock(
    `${lead}${environment} ${openingBridge}${warning} ${hook} ${action}不只是选择，它更像你和这一层第一次谈判时唯一还能握住的筹码。`,
    335,
  );

  if (result.replace(/\s+/g, '').length < 300) {
    result = compactBlock(
      `${result} 这里不会主动把规则摆到你面前，所以你能依赖的只有眼前的细节、手里的物资，以及还没来得及失真的方向感。`,
      335,
    );
  }

  return result;
}

function buildOpeningSituation(level, sceneKey = '') {
  const seedKey = `${level.slug}|${sceneKey || 'opening'}|situation`;
  const pick = (list = [], fallback = '') => {
    if (!Array.isArray(list) || list.length === 0) {
      return fallback;
    }
    const index = pickRotatingIndex(list.length, seedKey, `opening:situation:${level.slug}`);
    return list[index] || fallback;
  };

  if (isDynamicLevel(level)) {
    const context = buildDynamicOpeningContext(level);
    const [first, second, third] = context.actions.map(trimActionLead);
    const concreteHook = ensureConcreteDynamicHook(level, context.hook || '更明确的地标');
    const hook = compactBlock(takeLeadingSentences(concreteHook, 1), 72);
    const hookTail = /[。！？]$/u.test(hook) ? '' : '。';
    const openingLine = pick(
      [
        '眼下别急着乱走，先把这层级给出的第一批线索吃透。',
        '你现在最该做的不是提速，而是把首轮线索的真假先分出来。',
        '先收住动作，别让第一波误导替你定路线。',
        '先压住冲动，把第一轮地标、回声和退路关系核对清楚。',
        '这一刻最重要的是校准参照，不是追着最亮或最暗的地方跑。',
        '先做低风险试探，把这层空间的反馈节奏摸到手里。',
      ],
      '眼下别急着乱走，先把这层级给出的第一批线索吃透。',
    );
    return compactBlock(
      `${openingLine}先做${first || '确认退路'}，再做${second || '观察异常'}；如果局面还稳，再试着${third || '朝地标靠近'}。${hook}${hookTail}`,
      185,
    );
  }

  const actions = (level.openingActions ?? []).slice(0, 3);
  const first = actions[0] ?? '先确认退路';
  const second = actions[1] ?? '再检查附近异样';
  const third = actions[2] ?? '最后搜索能带走的物资';
  const openingLine = pick(
    [
      '眼下最重要的不是走得多快，而是先看清这层空间怎样误导人。',
      '第一步不是冲出去，而是先把这层级的反馈逻辑摸清楚。',
      '先别急着推进，先把可控参照和误导信号分开。',
      '眼下先别赌速度，先让脚下和回声给出可验证的答案。',
      '你现在最需要的是一组能复用的参照，而不是一次冲动的突破。',
      '先把路线压缩成可回撤的试探，再考虑拉长推进距离。',
    ],
    '眼下最重要的不是走得多快，而是先看清这层空间怎样误导人。',
  );
  return compactBlock(
    `${openingLine}你可以先${first}，也可以转而${second}；如果局面还稳，再试着${third}。`,
    175,
  );
}

export function buildOpeningScene(level, options = {}) {
  const sceneKey = normalizeSpace(String(options.sceneKey ?? `opening:${level.slug}`));
  return {
    sceneTitle: `切入 ${level.label}`,
    narrative: buildOpeningNarrative(level, sceneKey),
    situation: buildOpeningSituation(level, sceneKey),
    statusText: '切入完成，状态尚可，正在识别环境规则。',
    imagePrompts: [],
    // The bootstrap has no final narrative binding yet. Gallery membership
    // alone is not permission to display unverified images in the scene.
    sceneImages: [],
    impressionQuote: pickLevelImpression(level, sceneKey),
    suggestedActions: level.openingActions,
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
    inventoryChanges: [],
    discoveries: { entities: [], organizations: [], items: [] },
    danger: 'medium',
    death: false,
    deathReason: '',
    recommendTransition: false,
    transitionHint: '',
    timeAdvanceMinutes: 0,
  };
}

export function imageSceneApprovalBinding(level, options = {}, buildSpecs = buildStableGeneratedPromptSpecs) {
  const sceneKey = String(options.sceneKey ?? `${level.slug}:scene`);
  const contract = buildSpecs(level, { ...options, action: options.actionText, sceneKey })[0]?.visualSpec?.semanticContract;
  // Scope is separate authority from visual facts: two reached places can
  // happen to have identical white walls and the same prose. The full server
  // approval must never be reusable merely because that visual digest agrees.
  // The prompt builder above rejects invalid scopes before any default-source
  // selection; keep an immutable copy of the exact validated range here.
  const sourceScope = options.sourceScope == null ? null : structuredClone(options.sourceScope);
  return { version: 'full-scene-source-action-binding-v2-source-scope', sceneKey, levelSlug: level.slug,
    imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
    semanticContractDigest: contract?.digest || '', finalTextDigest: contract?.finalTextDigest || '',
    finalTextFingerprint: contract?.finalTextFingerprint || '',
    scene: { narrative: String(options.narrative || ''), situation: String(options.situation || ''),
      statusText: String(options.statusText || ''), changed: Array.isArray(options.changed) ? [...options.changed] : [],
      sceneTitle: String(options.sceneTitle || ''), actionText: String(options.actionText || ''), sourceScope },
    source: { url: String(level.url || ''), sourceIdentity: level.sourceIdentity ?? null,
      loreSource: level.loreSource ?? null, sourceContract: level.sourceContract ?? null,
      selected: selectSceneSource(level, sourceScope == null ? {} : { turnScope: sourceScope }) } };
}

async function loadLocalRetainedImageOriginal(image, signal, {
  loadGeneratedOriginal = readGeneratedImageAsset, loadSourceOriginal = readSourceOriginalAsset,
} = {}) {
  signal?.throwIfAborted?.();
  if (String(image?.url || '').startsWith('/api/images/source/')) {
    return loadContentAddressedSceneOriginal(image, signal, loadSourceOriginal);
  }
  if (image.source === 'generated' && /^[a-f0-9]{40}$/u.test(image.id || '')) {
    return loadGeneratedOriginal(image.id, { signal, localOnly: true });
  }
  const hash = String(image.url || '').match(/^\/api\/images\/source\/([a-f0-9]{64})$/u)?.[1];
  return image.source === 'wiki' && hash && image.assetHash === hash ? loadSourceOriginal(hash) : null;
}

function retainedReviewInput(images, buffers, evidence, finalText) {
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  return { version: RETAINED_REVIEW_VERSION, model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION,
    evidence, shots: images.map(image => String(image.visualFocus || '')),
    assetHashes: buffers.map(sha), generationLabels: images.map(image => image.generationLabelEvidence ?? null), finalText };
}

async function retainCompletedImageApproval(level, options, images, {
  approvalStore = sceneImageApprovalStore, reviewStore = retainedReviewStore,
  ...originalDependencies
} = {}) {
  const budget = currentGenerationBudget();
  if (!budget || images?.length !== 3) return;
  assertImageOperationActive(options.signal);
  const binding = imageSceneApprovalBinding(level, options);
  const promptSpecs = buildStableGeneratedPromptSpecs(level, { ...options, action: options.actionText,
    sceneKey: String(options.sceneKey ?? `${level.slug}:scene`) });
  const assets = await Promise.all(images.map(image => loadLocalRetainedImageOriginal(image, options.signal, originalDependencies)));
  assertImageOperationActive(options.signal);
  if (assets.some(asset => !Buffer.isBuffer(asset?.buffer) || !asset.buffer.length)) return;
  const input = retainedReviewInput(images, assets.map(asset => asset.buffer), promptSpecs[0]?.visualSpec?.evidenceText || '',
    buildCurrentSceneFinalText(options));
  const jobId = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const job = await reviewStore.readJob(jobId);
  assertImageOperationActive(options.signal);
  // An injected structural test may not run the real retained reviewer.
  // Neither that harness nor a naked metadata pass creates durable proof.
  if (!job || JSON.stringify(job.input) !== JSON.stringify(input)) return;
  const completed = await reviewStore.readResult(job);
  const fullFinalTextHash = crypto.createHash('sha256').update(input.finalText).digest('hex');
  if (completed?.valid !== true || completed.pixelObservation?.version !== PIXEL_OBSERVATION_VERSION
    || completed.fullFinalTextHash !== fullFinalTextHash) return;
  assertImageOperationActive(options.signal);
  await approvalStore.retain({ binding, images, jobId, assetHashes: input.assetHashes, fullFinalTextHash,
    ...(options.operationId ? { operationHash: operationDigest(options.operationId) } : {}) }, {
    budget, assertActive: () => assertImageOperationActive(options.signal),
  });
  assertImageOperationActive(options.signal);
}

/** The sole closed-deadline exception: revalidate an ALREADY recorded exact
 * approval using immutable local originals. No native inference, download,
 * model, retention/migration write or new positive verdict is permitted here.
 * Client quality metadata is necessary for binding, never sufficient approval. */
export async function replayRetainedSceneImages(level, options = {}, {
  approvalStore = sceneImageApprovalStore, reviewStore = retainedReviewStore, observationStore = pixelObservationStore,
  loadGeneratedOriginal = readGeneratedImageAsset, loadSourceOriginal = readSourceOriginalAsset,
  ...reviewDependencies
} = {}) {
  const signal = options?.signal;
  signal?.throwIfAborted?.();
  const sceneKey = String(options?.sceneKey ?? `${level.slug}:scene`);
  const context = { ...options, action: options?.actionText, sceneKey };
  let promptSpecs = buildStableGeneratedPromptSpecs(level, context);
  let contract = promptSpecs[0]?.visualSpec?.semanticContract;
  if (!contract?.evidencePresent || promptSpecs.length !== 3) return null;
  let approval = await approvalStore.read(imageSceneApprovalBinding(level, options));
  signal?.throwIfAborted?.();
  // Old review jobs contain a visual projection, not the complete story and
  // source. Browser digests must never backfill that missing server evidence.
  const budget = currentGenerationBudget();
  // Prior pixels are not reapproved under a newer camera projection. Recover
  // a previously completed result only from this exact original operation,
  // using its own persisted review + immutable originals and original clock.
  if (!approval && options.operationId && budget && promptSpecs[0].visualSpec.evidenceText.startsWith(WATER_SURFACE_VANTAGE_MARKER)) {
    const previous=buildRetainedCameraV1Specs(level,context);
    const priorContract=previous[0]?.visualSpec?.semanticContract;
    if(priorContract?.evidencePresent && priorContract.digest!==contract.digest) {
      const record=await approvalStore.read(imageSceneApprovalBinding(level,options,()=>previous));
      signal?.throwIfAborted?.();
      if(record?.operationHash===operationDigest(options.operationId) && record.originalStartedAt===budget.startedAt) {
        approval=record; contract=priorContract; promptSpecs=previous;
      }
    }
  }
  if (!approval && options.operationId && budget) {
    for (const frozen of [buildRetainedDrawingV6Specs, buildRetainedDrawingV5Specs, buildRetainedDrawingV4Specs]) {
      const previous = frozen(level, context);
      const priorContract = previous[0]?.visualSpec?.semanticContract;
      if (previous.length === 3 && priorContract?.evidencePresent
        && stableImageApprovalJson(previous) !== stableImageApprovalJson(promptSpecs)) {
        const record = await approvalStore.read(imageSceneApprovalBinding(level, options, () => previous));
        signal?.throwIfAborted?.();
        if (record?.operationHash === operationDigest(options.operationId) && record.originalStartedAt === budget.startedAt) {
          approval=record; contract=priorContract; promptSpecs=previous;
          break;
        }
      }
    }
  }
  const binding = `${SCENE_IMAGE_CACHE_VERSION}|${sceneKey}|binding-${contract.digest}`;
  if (!approval || budget && approval.originalStartedAt !== budget.startedAt
    || approval.operationHash && (!options.operationId || approval.operationHash !== operationDigest(options.operationId))) return null;
  const images = approval.images;
  if (Array.isArray(options.retainedSceneImages) && options.retainedSceneImages.length
    && (options.retainedSceneImages.length !== 3 || images.some((image, index) =>
      sceneImageIdentity(image) !== sceneImageIdentity(options.retainedSceneImages[index])))) return null;
  if (images.length !== 3 || images.some(image => image?.qualityVerified !== true
    || image.qualityVersion !== SCENE_IMAGE_QUALITY_VERSION || !Number.isFinite(image.qualityScore) || image.qualityScore < 80
    || image.semanticContractDigest !== contract.digest || image.finalTextDigest !== contract.finalTextDigest
    || image.finalTextFingerprint !== contract.finalTextFingerprint
    || image.mode === 'source-itinerary' || image.visualReviewMode === 'source-itinerary'
    || rejectedReviewedImageIdentities.get(binding)?.has(sceneImageIdentity(image)))) return null;
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  // The approved job already binds each original SHA to its exact slot.
  // Do not require disposable CogView metadata/blob files before consulting
  // these immutable originals. No new ID, source or approval is inferred.
  const input = { ...retainedReviewInput(images, [], promptSpecs[0].visualSpec.evidenceText,
    buildCurrentSceneFinalText(options)), assetHashes: [...approval.assetHashes] };
  if (approval.fullFinalTextHash !== sha(input.finalText)
    || sha(JSON.stringify(input)) !== approval.jobId) return null;
  const job = await reviewStore.readJob(approval.jobId);
  signal?.throwIfAborted?.();
  if (!job || JSON.stringify(job.input) !== JSON.stringify(input) || (await reviewStore.readResult(job))?.valid !== true) return null;
  let buffers;
  try { buffers = await reviewStore.loadBuffers(job); }
  catch (error) { if (signal?.aborted) throw signal.reason ?? error; return null; }
  signal?.throwIfAborted?.();
  if (!Array.isArray(buffers) || buffers.length !== 3 || buffers.some((buffer, index) => !Buffer.isBuffer(buffer)
    || !buffer.length || sha(buffer) !== approval.assetHashes[index])) return null;
  if (JSON.stringify(buffers.map(sha)) !== JSON.stringify(approval.assetHashes)
    || approval.fullFinalTextHash !== sha(input.finalText)
    || sha(JSON.stringify(input)) !== approval.jobId) return null;
  const assets = buffers.map(buffer => ({ buffer }));
  signal?.throwIfAborted?.();
  const readOnlyStore = { ...reviewStore,
    retain: async received => {
      const expected = { ...input, evidence: received.evidence, finalText: received.finalText,
        shots: received.buffers.map((_, index) => String(received.shots[index] || '')),
        assetHashes: received.buffers.map(sha), generationLabels: received.buffers.map((_, index) => received.generationLabels[index] ?? null),
        model: received.model, reviewVersion: received.reviewVersion };
      if (JSON.stringify(expected) !== JSON.stringify(input)) throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', retryable: false });
      return job;
    },
    readResult: async () => {
      signal?.throwIfAborted?.();
      const previous = await reviewStore.readResult(job);
      if (!previous || typeof previous.valid !== 'boolean') throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', retryable: false });
      return previous;
    },
    // Frozen observations remain readable, but recovery cannot migrate or
    // write an approval/diagnostic while pretending to be a read-only replay.
    recordResult: async () => { throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', retryable: false }); },
    recordProtocolFailure: async () => {},
  };
  const readOnlyObservations = { ...observationStore, read: input => observationStore.read(input), record: async () => {} };
  const byImage = new Map(images.map((image, index) => [image, assets[index]]));
  const reviewed = await reviewVerifiedSceneImageSet(images, { ...reviewDependencies,
    evidence: input.evidence, finalText: input.finalText, signal, loadAsset: async image => byImage.get(image),
    reviewStore: readOnlyStore, observationStore: readOnlyObservations,
    onlyReplay: true, retainedJob: job,
  });
  signal?.throwIfAborted?.();
  return reviewed.valid ? images.map((image, index) => ({ ...image,
    // An old generated-id cache may already have been evicted before durable
    // aliases existed. These exact job originals are already in the SHA
    // store: deliver that URL without migration, reapproval or regeneration.
    // Keep the frozen identity used by saved/rejected-image comparisons.
    assetHash: approval.assetHashes[index],
    ...(image.source === 'generated' ? { url: `/api/images/source/${approval.assetHashes[index]}`,
      rawUrl: image.rawUrl ?? image.url ?? '' } : {}),
    semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed' })) : null;
}

export async function buildSceneImages(level, options = {}, dependencies = {}) {
  const operation = createImageOperationSignal(options?.signal);
  if (operation.expiredAtStart) {
    try {
      const replayed = await (dependencies.replayRetainedImages ?? replayRetainedSceneImages)(level, options);
      options?.signal?.throwIfAborted?.();
      if (replayed?.length === 3) return replayed;
      operation.assertActive();
    } finally { operation.dispose(); }
  }
  return operation.run(async workSignal => {
    const workOptions = { ...options, signal: workSignal };
    const work = async () => {
      operation.assertActive();
      if (options.operationId && currentGenerationBudget()) {
        // The previous response may have been lost. Try the immutable
        // approved result before revisiting any raw acquisition or detector.
        const completed = await (dependencies.replayRetainedImages ?? replayRetainedSceneImages)(level, workOptions);
        operation.assertActive();
        if (completed?.length === 3) return completed;
      }
      const images = await buildSceneImagesInOperation(level, workOptions, dependencies);
      operation.assertActive();
      await retainCompletedImageApproval(level, workOptions, images, dependencies);
      operation.assertActive();
      return images;
    };
    try {
      if (!options.operationId || !currentGenerationBudget()) return await work();
      // Serialize one operation through acquisition, rejection and approval.
      // A later reconnect cannot select yesterday's slot while an earlier
      // caller is still committing a rejection. Other turns stay separate.
      const key = options.operationId;
      const task = (ownedImageBuilds.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
      ownedImageBuilds.set(key, task);
      try { return await task; }
      finally { if (ownedImageBuilds.get(key) === task) ownedImageBuilds.delete(key); }
    } catch (error) {
      if (workSignal?.aborted) throw workSignal.reason ?? error;
      if (/^(?:IMAGE_|GENERATION_|SCENE_IMAGES_)/u.test(String(error?.code ?? ''))) throw error;
      throw interruptedImagePipeline(error);
    }
  });
}

async function buildSceneImagesInOperation(level, options = {}, {
  sourceCandidates = prepareSourceSceneCandidates,
  verifyCandidates = verifyImageCandidates,
  ensureDetector = ensurePersonDetectorReady,
  generateImages = generateCogViewImageSet,
  readOwnedSlots = readOwnedGeneratedSlots,
  primeGenerated = primeGeneratedOriginal,
  normalizeGenerated = normalizeVerifiedGeneratedImages,
  slotStore = sceneImageSlotStore,
  completedReview = reviewCompletedSceneImages,
} = {}) {
  assertImageOperationActive(options?.signal);
  const sceneKey = String(options?.sceneKey ?? `${level.slug}:scene`);
  const recentImageIdentities = [...new Set((options?.recentImageIdentities ?? []).map((item) => String(item ?? '').trim()).filter(Boolean))];
  const recentIdentitySet = new Set(recentImageIdentities);
  const contextText = [options?.sceneTitle, options?.narrative, options?.situation, ...(options?.prompts ?? [])]
    .filter(Boolean)
    .join(' ');
  const drawingContext = { ...options, action: options.actionText, sceneKey };
  let promptSpecs = buildStableGeneratedPromptSpecs(level, drawingContext);
  const budget = currentGenerationBudget();
  let owner = null, slots = null;
  if (options.operationId && budget && options.runId && promptSpecs.length === 3) {
    // Same persisted owner format as before. Only the actual server projection
    // (all three prompts), exact scene/source/action and original clock count.
    const ownerFor = specs => ({ operationHash: operationDigest(options.operationId),
      sceneHash: crypto.createHash('sha256').update(stableImageApprovalJson({
        approvedInput: imageSceneApprovalBinding(level, options, () => specs),
        requests: specs.map(({ slot, prompt }) => ({ slot, prompt })),
      })).digest('hex'), startedAt: budget.startedAt });
    owner = ownerFor(promptSpecs);
    try {
      slots = await slotStore.open(owner, { signal: options.signal,
        previouslyCharged: () => budget.used.imageHttp > 0 || budget.used.visionHttp > 0 });
    } catch (conflict) {
      if (conflict?.code !== 'IMAGE_SLOT_INPUT_CONFLICT') throw conflict;
      assertImageOperationActive(options.signal);
      // Drawings can change; the review must still concern the same exact
      // source, action, full text, subjects and evidence for every slot.
      const evidenceOf = ({slot,visualSpec}) => {
        const {promptDigest,localSurfaceFrame,...review} = visualSpec;
        return {slot,review};
      };
      const currentEvidence = stableImageApprovalJson(promptSpecs.map(evidenceOf));
      const tried = new Set([owner.sceneHash]);
      const recentProjections = [buildRetainedDrawingV6Specs, buildRetainedDrawingV5Specs, buildRetainedDrawingV4Specs];
      for (const buildFrozen of [...recentProjections, buildRetainedDrawingV3Specs, buildRetainedDrawingV2Specs]) {
        assertImageOperationActive(options.signal);
        const frozen = buildFrozen(level, drawingContext);
        // The latest retired projection deliberately kept a different shot
        // focus. Only a byte-identical persisted owner can authorize it; no
        // new operation may fall back across that boundary.
        if(frozen.length !== 3 || (!recentProjections.includes(buildFrozen)
          && stableImageApprovalJson(frozen.map(evidenceOf)) !== currentEvidence))continue;
        const previous = ownerFor(frozen);
        if(tried.has(previous.sceneHash))continue;
        tried.add(previous.sceneHash);
        try {
          // Existing-only. A different persisted owner may match an older
          // projection; a disappeared/expired checkpoint must never be minted.
          slots = await slotStore.open(previous, { signal: options.signal, previouslyCharged: () => true });
        } catch (error) {
          if(error?.code === 'IMAGE_SLOT_INPUT_CONFLICT')continue;
          if(error?.code === 'IMAGE_SLOT_LEGACY_HOLD')throw conflict;
          throw error;
        }
        owner = previous;
        promptSpecs = frozen;
        break;
      }
      if(!slots)throw conflict;
    }
  }
  const semanticContract = promptSpecs[0]?.visualSpec?.semanticContract;
  const sceneContentDigest = semanticContract?.finalTextDigest || 'missing-text';
  const visualFactsDigest = semanticContract?.visualFactsDigest || 'missing-facts';
  const semanticBindingDigest = semanticContract?.digest || 'missing-binding';
  const scenePoolKey = `${SCENE_IMAGE_CACHE_VERSION}|${sceneKey}|binding-${semanticBindingDigest}`;
  const finalText = buildCurrentSceneFinalText(options);
  const verifiedPoolKey = owner ? `${scenePoolKey}|operation-${owner.operationHash}` : scenePoolKey;
  assertImageOperationActive(options.signal);
  const rejection = (slot, issues, minimumReview) => ({ slot, revision: slots[slot].revision, feedback: imageRejectionCodes(issues),
    ...(minimumReview ? { minimumReview } : {}) });
  const commitRejections = async values => {
    if (owner && values.length) await slotStore.reject(owner, values, { signal: options.signal });
    assertImageOperationActive(options.signal);
  };
  if (options.previousLevelSlug === level.slug && options.previousScene && promptSpecs.length === 3) {
    const reused = await rebindPreviousSceneImages(options.previousScene, {
      visualSpecs: promptSpecs.map((spec) => spec.visualSpec), evidence: promptSpecs[0].visualSpec.evidenceText, finalText,
      signal: options.signal,
      retainCandidates: true,
      onRejected: (_image, slot, issues) => recordImageRejection(verifiedPoolKey, slot, issues),
      // Never fetch a URL supplied by the browser. These are server-owned
      // originals only; remote gallery acquisition follows the normal path.
      loadAsset: (image) => {
        if (String(image?.url || '').startsWith('/api/images/source/')) {
          return loadContentAddressedSceneOriginal(image, options.signal, readSourceOriginalAsset);
        }
        if (image.source === 'generated' && /^[a-f0-9]{40}$/u.test(image.id || '')) return readGeneratedImageAsset(image.id, { signal: options.signal, localOnly: true });
        const hash = String(image.url || '').match(/^\/api\/images\/source\/([a-f0-9]{64})$/u)?.[1];
        return hash ? readSourceOriginalAsset(hash) : Promise.resolve(null);
      },
    });
    assertImageOperationActive(options.signal);
    if (reused.length === 3) { console.log(`[images] scene ${level.slug}: rebound previous originals=3`); return reused; }
    // Local passes are candidates, not partial display approvals. Keep their
    // original slots and earn a new full joint review after missing-shot repair.
    mergeVerifiedGeneratedScenePool(verifiedPoolKey, reused.filter((image) => image.source === 'generated')
      .map(({ slotAcquisitionRevision, ...image }) => image), semanticBindingDigest);
  }
  // Complete CURRENT source identity binds offline metadata and native bytes.
  // This does not select a different level, open source HTTP or grant quality.
  const retainedSource = await sourceCandidates(level, { signal: options?.signal,
    limit: 6, excludeIdentities: recentImageIdentities });
  assertImageOperationActive(options.signal);
  const heldSourceIdentities = new Set(retainedSource.heldIdentities || []);
  const observe=await sourceShotHints(retainedSource.candidates,readRetainedSourceFraming);
  assertImageOperationActive(options.signal);
  const officialCandidates = selectStationarySourceShots(retainedSource.candidates,
    buildCuratedOfficialSceneImages(level, sceneKey, contextText, recentImageIdentities), {
      currentText: extractCurrentVisualEvidence(options.narrative).map(item=>item.text).join('；'), specs: promptSpecs, observe,
      excluded: [...recentIdentitySet, ...(rejectedReviewedImageIdentities.get(verifiedPoolKey) ?? [])],
      // A held wiki derivative can corroborate a separately proven publisher
      // original, but isn't itself an alternative with its own permission.
      blockedCurated: heldSourceIdentities,
    });
  const specsBySlot = new Map(promptSpecs.map((spec) => [spec.slot, spec.visualSpec]));
  const loadCurrentSceneOriginal = (image) => image?.sourceCandidateVersion === SOURCE_SCENE_CANDIDATE_VERSION
    ? retainedSource.loadAsset(image) : loadSceneImageOriginal(image, { signal: options.signal,
      loadGeneratedOriginal: (id, request) => readGeneratedImageAsset(id, { ...request, localOnly: true }) });
  if (officialCandidates.length > 0 || options?.runId) await ensureDetector();
  assertImageOperationActive(options.signal);
  const officialPool = await verifyCandidates(officialCandidates, {
    loadAsset: loadCurrentSceneOriginal,
    // Assign before a quality failure can shift the filtered array's indexes.
    visualSpecs: officialCandidates.map((image) => specsBySlot.get(image.promptSlot)), signal: options?.signal,
    limit: 6,
  });
  assertImageOperationActive(options.signal);
  const reviewEvidence = promptSpecs[0]?.visualSpec?.evidenceText || contextText;
  const officialReady = composeSceneImageSet(officialPool);
  console.log(`[images] scene ${level.slug}: officialImages=${officialPool.length} occupiedSlots=${officialReady.length}`);

  if (!options?.runId) {
    return officialReady.length === 3
      ? completedReview(officialReady, verifiedPoolKey, reviewEvidence, options?.signal, { loadAsset: loadCurrentSceneOriginal, finalText })
      : [];
  }

  let ready = officialReady;
  try {
    if (promptSpecs.length === 0) {
      throw incompleteImageSet(verifiedPoolKey, 0);
    }
    const existingVerifiedPool = mergeVerifiedGeneratedScenePool(
      verifiedPoolKey,
      [],
      semanticBindingDigest,
    ).filter((image) => !recentIdentitySet.has(sceneImageIdentity(image)));
    ready = composeSceneImageSet(officialPool, existingVerifiedPool);
    const completedSlots = new Set(ready.map((image) => image.promptSlot));
    const pendingPromptSpecs = promptSpecs.filter((spec) => !completedSlots.has(spec.slot))
      .map((spec) => {
        const slot = slots?.[spec.slot];
        const revised = applyImageRetryFeedback(spec, verifiedPoolKey, slot?.feedback);
        return { ...revised, visualSpec: { ...revised.visualSpec, promptDigest: hashString(revised.prompt).toString(36) },
          ...(slot ? { slotAcquisitionRevision: slot.revision,
            assetCacheKey: `owned-shot-v1|${owner.operationHash}|${owner.sceneHash}|${owner.startedAt}|${slot.revision}` } : {}) };
      });
    const stableImageKey =
      `${SCENE_IMAGE_CACHE_VERSION}|${level.slug}|text-${sceneContentDigest}|facts-${visualFactsDigest}|binding-${semanticBindingDigest}|retry-${Number(options?.generationAttempt ?? 0) || 0}|`
      + `${hashString(pendingPromptSpecs.map((spec) => spec.prompt).join('|')).toString(36)}`;
    const rejectedGenerated = new Map();
    const verifyGenerated = (images, specs) => normalizeGenerated(images, specs, sceneKey, officialPool, 0,
      verifiedPoolKey, options.signal, { onRejected: (slot, issues) => rejectedGenerated.set(slot, issues) });
    const retained = owner && pendingPromptSpecs.length
      ? await readOwnedSlots(pendingPromptSpecs, { signal: options.signal }) : [];
    assertImageOperationActive(options.signal);
    // Finish checking every already-downloaded original before any new
    // generation. A busy detector cannot force regeneration of retained
    // originals, nor consume quota on still-missing slots in that request.
    const verifiedRetained = retained.some(Boolean) ? await verifyGenerated(retained, pendingPromptSpecs) : [];
    assertImageOperationActive(options.signal);
    const missingSpecs = pendingPromptSpecs.filter((_, index) => !retained[index]);
    let generatedImages = [];
    if (missingSpecs.length) {
      const overlap = createGeneratedInspectionOverlap({ signal: options.signal, inspect: primeGenerated });
      try {
        generatedImages = await generateImages({ cacheKey: stableImageKey, promptSpecs: missingSpecs,
          ...(owner ? { beforeNewPixels: (slot,planned=[slot])=>{
            // Only check before a new POST. Original recovery, including a GET
            // on an already issued receipt, must still work with no allowance.
            const fresh=[...new Set([...planned,slot])];
            if(fresh.some(s=>slots[s]?.revision>0))assertVisualStageCapacity(
              Math.max(newSceneSetReviewFloor(fresh),...fresh.map(s=>slots[s].minimumReview??0)),'before-replacement-generation',budget);
          }}:{}),
          userId: `backrooms-${level.slug}`.slice(0, 36), signal: options.signal, onAssetReady: overlap.onAssetReady });
        await overlap.finish();
      } finally { await overlap.cancel(); }
    }
    assertImageOperationActive(options.signal);
    const verifiedThisAttempt = [...verifiedRetained, ...(generatedImages.length
      ? await verifyGenerated(generatedImages, missingSpecs) : [])];
    const generatedPool = mergeVerifiedGeneratedScenePool(
      verifiedPoolKey,
      verifiedThisAttempt,
      semanticBindingDigest,
    ).filter((image) => !recentIdentitySet.has(sceneImageIdentity(image)));
    for (const image of generatedPool) clearImageRejection(verifiedPoolKey, image.promptSlot);
    ready = composeSceneImageSet(officialPool, generatedPool);
    for (const image of verifiedThisAttempt) {
      if (!generatedPool.some((accepted) => accepted.promptSlot === image.promptSlot)
        || !ready.some((accepted) => accepted.promptSlot === image.promptSlot)) {
        recordImageRejection(verifiedPoolKey, image.promptSlot, ['duplicate_pixels']);
        rejectedGenerated.set(image.promptSlot, ['duplicate_pixels']);
      }
    }
    if (owner && rejectedGenerated.size) {
      await commitRejections([...rejectedGenerated].map(([slot, issues]) => rejection(slot, issues)));
      // A generated original rejected as a cross-source duplicate must not
      // remain in memory and block the next revision of that missing shot.
      for (const image of verifiedThisAttempt) {
        if (rejectedGenerated.has(image.promptSlot) && !ready.includes(image)) {
          const slot = verifiedGeneratedScenePools.get(verifiedPoolKey)?.get(image.promptSlot);
          if (slot?.id === image.id) verifiedGeneratedScenePools.get(verifiedPoolKey).delete(image.promptSlot);
        }
      }
    }
    if (ready.length < 3) {
      console.warn(
        `[images] scene ${level.slug}: verified distinct slots ${ready.length}/3 `
        + `(accepted this attempt ${verifiedThisAttempt.length}); retry fills missing slots`,
      );
      throw incompleteImageSet(verifiedPoolKey, ready.length);
    }

    return await completedReview(ready, verifiedPoolKey, reviewEvidence, options?.signal, { loadAsset: loadCurrentSceneOriginal, finalText,
      onRejected: owner ? async (images, details = [], minimumReviewForNewNear) => {
        return commitRejections(images.filter(image => image.source === 'generated'
          && Number.isInteger(image.slotAcquisitionRevision) && image.slotAcquisitionRevision === slots[image.promptSlot]?.revision)
          .map(image => rejection(image.promptSlot, ['joint_review_mismatch', ...(details.find(item => item.image === image)?.issues ?? [])],
            image.promptSlot===2 ? minimumReviewForNewNear : undefined)));
      } : undefined });
  } catch (error) {
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? error;
    }
    if (error?.code === 'SCENE_IMAGES_INCOMPLETE') throw error;
    if (/^(?:IMAGE_|GENERATION_)/u.test(String(error?.code ?? ''))) throw error;
    throw interruptedImagePipeline(error);
  }
}

function normalizeVisualEvidence(value) {
  return normalizeSpace(
    String(typeof value === 'string' ? value : value?.content ?? '')
      .replace(/<[^>]+>/gu, ' '),
  );
}

function takeVisualSceneSentences(value = '', limit = 4) {
  const sentences = String(value || '')
    .split(/(?<=[。！？；])/u)
    .map(normalizeVisualEvidence)
    .filter(Boolean);
  if (sentences.length <= limit) return sentences;
  const visualPattern =
    /墙|门|窗|走廊|通道|楼梯|地面|天花板|灯|光|影|水|草|建筑|房间|机器|物件|裂口|颜色|材质|位置|方向|远处|近处|前方|身后/u;
  const selected = [
    sentences[0],
    ...sentences.filter((sentence) => visualPattern.test(sentence)),
    sentences[Math.floor(sentences.length / 2)],
    sentences.at(-1),
  ].filter(Boolean);
  return uniqueBy(selected, (sentence) => sentence).slice(0, limit);
}

function normalizeFinalVisualChange(value = '') {
  const change = normalizeVisualEvidence(value);
  if (!change) return '';
  return change
    .replace(/^(.{1,24}?)由.{1,30}?变为(.+)$/u, '$1当前为$2')
    .replace(/^(.{1,24}?)从.{1,30}?变(?:成|为)(.+)$/u, '$1当前为$2');
}

function subjectTermVariants(subject = '') {
  const value = normalizeVisualEvidence(subject).replace(/^(?:门框|走廊|房间|墙面|地面)/u, '');
  return [...new Set([
    normalizeVisualEvidence(subject),
    value,
    value.length > 2 ? value.slice(-2) : '',
    value.length > 3 ? value.slice(-3) : '',
  ].filter((term) => term.length >= 2))];
}

function deriveFinalVisualState(changes = []) {
  const directives = [];
  const suppressedTerms = [];
  for (const rawChange of Array.isArray(changes) ? changes : []) {
    const normalized = normalizeFinalVisualChange(rawChange);
    const match = normalized.match(/^(.{1,24}?)当前为(.+)$/u);
    if (!match) {
      if (normalized) directives.push(normalized);
      continue;
    }
    const [, subject, finalState] = match;
    if (/遮挡|隐藏|不可见|看不见/u.test(finalState)) {
      suppressedTerms.push(...subjectTermVariants(subject));
      directives.push('后方空间不可见');
    } else if (/熄灭|无光|断电/u.test(finalState)) {
      suppressedTerms.push(...subjectTermVariants(subject));
      directives.push('场景处于昏暗低照度，照明只来自画面外，画面内不出现发光体');
    } else if (/关闭|闭合|封闭/u.test(finalState)) {
      directives.push(`${subject}完全闭合并遮住后方开口`);
    } else {
      directives.push(`${subject}当前为${finalState}`);
    }
  }
  return {
    directives: uniqueBy(directives, (item) => item),
    suppressedTerms: [...new Set(suppressedTerms)],
  };
}

function excludesSuppressedVisual(value = '', suppressedTerms = []) {
  const text = normalizeVisualEvidence(value);
  return text && !suppressedTerms.some((term) => term && text.includes(term));
}

function occupiedVisualRoom(evidence, room, { roomSetting = false } = {}) {
  // The shared current-world projection already removed memories, plans,
  // comparisons and reports. A room merely seen down a corridor still is
  // not the room occupied by the player. Keep the authored sentence because
  // the photographic projection removes “我站在” from its drawing text.
  if (!evidence.text.includes(room)) return false;
  const sentence = evidence.originalText || evidence.text;
  const name = room.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const interior = '(?:里面|之中|中央|角落|一角|内|里|中|[，,。；！？]|$)';
  // Do not match a nested claim after “资料说，...” as the player's position.
  const prefix = '^\\s*';
  const descriptor = '(?:(?:(?!不|没|未)[\\p{Script=Han}]){1,12}的)?';
  return new RegExp(`${prefix}(?:我|你)(?:正|仍|还|已经|现在|此刻)?(?:站|坐|蹲|躺|停|置身|身处)?(?:着)?(?:在|于)(?:这(?:一)?(?:间|座|条)|一(?:间|座|条))?${descriptor}${name}${interior}`, 'u').test(sentence)
    || new RegExp(`${prefix}(?:这里|这|此处|眼前)(?:正|仍|还)?(?:是|为)(?:一(?:间|座|条))?${descriptor}${name}${interior}`, 'u').test(sentence)
    || roomSetting && new RegExp(`${prefix}${name}(?:里面|内|里|中)(?:有|是|摆着|放着|设有|铺着)`, 'u').test(sentence);
}

function buildGroundedVisualEvidence(level, context = {}, legacyCamera = false, strictLocalVariants = false, terrainAnchors = false) {
  const hasTurnScope = context.sourceScope != null;
  if (hasTurnScope && !validateSourceScope(level, context.sourceScope)) {
    // projectSourceTurn otherwise substitutes a new initial scope for an
    // invalid one. That is safe for creating a NEW story, not authority to
    // redraw an existing story in another room after an archive update.
    throw Object.assign(new Error('当前图片的位置范围已失效，需先核对原来源和已到位置；不会退回全源猜测场景。'),
      { code: 'IMAGE_SOURCE_SCOPE_INVALID', retryable: false });
  }
  const selectedSource = selectSceneSource(level, hasTurnScope ? { turnScope: context.sourceScope, strictLocalVariants } : {});
  const occupiedPlace = hasTurnScope ? String(context.sourceScope.location || context.sourceScope.region || '') : '';
  const hasBoundScope = hasTurnScope && Boolean(occupiedPlace);
  const sourceContract = level.sourceContract ?? buildSourceContract(level);
  const sourceEnvironment = buildKnowledgeFrame(selectWritingEvidence([
    ...(hasTurnScope ? selectedSource.observationEntries.map(({ text }) => text)
      : [...selectedSource.summary, ...selectedSource.blocks]),
  ], {}, { maxFacts: 100 }).facts).environment;
  const surfaceFacts = sourceEnvironment.filter((fact) =>
    /(?:墙面|墙壁|地板|地面|天花板).{0,10}(?:均|都|全部|始终|通体)/u.test(fact)
    && /瓷砖|方砖|地毯|混凝土|水泥|木板|金属/u.test(fact)
    && !/部分|某些|有些|其中|其他|隔壁|附近|地下|上层|下层/u.test(fact));
  const roomNames = [...new Set(surfaceFacts.map(fact =>
    fact.match(/^([^，。；]{1,32})的(?:墙面|墙壁|地板|地面|天花板)/u)?.[1]).filter(Boolean))];
  const visualTerms = [...(sourceContract.visualCues ?? []), ...(sourceContract.operableObjects ?? []), ...roomNames,
    ...(terrainAnchors ? ['小丘', '丘顶', '石碑', '青青的草', '青草', '草坡', '土层', '木质小屋', '草屋顶'] : [])];
  const finalState = deriveFinalVisualState(context.changed);
  const finalStateEvidence = finalState.directives
    .filter((line) => !/主人公|玩家|结果必须|这次动作|疲劳/u.test(line))
    .flatMap((line) => extractCurrentVisualEvidence(line).map(({ text }) => text)).slice(0, 4);
  // 无论 changed 是否存在，都从正文提取视觉句子，让每回合正文影响图片。
  const fullNarrativeVisuals = extractCurrentVisualEvidence(context.narrative, { visualTerms, photographicOnly: true, retainOriginal: true });
  if (!hasBoundScope && !fullNarrativeVisuals.length && !finalStateEvidence.length) {
    const suppliedMaterial = [context.narrative, context.situation, context.statusText,
      context.primaryAnomaly, context.temporaryAnchor, ...(Array.isArray(context.prompts) ? context.prompts : []),
      ...(Array.isArray(context.changed) ? context.changed : [])].some(value => String(value || '').trim());
    if (suppliedMaterial) {
      throw Object.assign(new Error('当前正文没有可绑定的现场视觉事实，且没有已核对的已到位置；不会从全层简介或白名单猜测画面。'),
        { code: 'IMAGE_CURRENT_SCENE_EVIDENCE_MISSING', retryable: false });
    }
    return { sourceText: '', currentText: '', whitelistText: '', evidenceText: '', finalStateText: '' };
  }
  // Background invariants from the SAME selected source are not discarded
  // when the writer omits a wall material. Only universal surface assertions
  // in a current named room qualify; optional rooms, cupboards, time phases
  // and operations remain out of the image. Preserve exact source wording.
  const explicitRooms = hasTurnScope ? [] : roomNames.filter(name =>
    fullNarrativeVisuals.some(evidence => occupiedVisualRoom(evidence, name)));
  const currentRooms = roomNames
    .filter((name) => hasTurnScope
      ? new RegExp(`^(?:这(?:一)?(?:间|座|条)|一(?:间|座|条))?${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:里面|之中|中央|角落|一角|内|里|中|$)`, 'u').test(occupiedPlace)
      : explicitRooms.length ? explicitRooms.includes(name)
        : fullNarrativeVisuals.some((evidence) => occupiedVisualRoom(evidence, name, { roomSetting: true })));
  const scopeAliases = { 街道: ['道路'], 道路: ['街道'], 走廊: ['长廊', '廊道'], 长廊: ['走廊', '廊道'], 廊道: ['走廊', '长廊'] };
  const placeSubjects = hasBoundScope ? [occupiedPlace, ...(scopeAliases[occupiedPlace] || [])]
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')) : [];
  const material = '(?:瓷砖|方砖|地毯|混凝土|水泥|木板|金属|铜板|砖石|岩石|沙砾|沙粒|砂石|玻璃)';
  // A verified visit also permits an explicit material of that very place
  // (“道路铺有铜板”), without importing every object in a level archive.
  // Candidates are current-observation units; conditions/reports/distant
  // places were excluded by the source projection before clause selection.
  const placeMaterial = placeSubjects.length ? new RegExp(`^(?:${placeSubjects.join('|')})(?:的(?:路面|地面|地板|墙面|墙壁|天花板))?(?:均|都|全部|始终|通体|皆)?(?:`
    + `(?:铺有|铺着|铺满|覆盖着|覆盖了)[^，。；]{0,12}${material}`
    + `|(?:为|是)[^，。；]{0,6}${material}(?:[。；]|$|制|材质|表面)`
    + `|由[^，。；]{0,12}${material}[^，。；]{0,8}(?:构成|组成|铺成|制成))`, 'u') : null;
  const scopedMaterialFacts = placeMaterial ? sourceEnvironment.flatMap(fact => fact.split(/[，,]/u))
    .map(fact => fact.trim()).filter(fact => placeMaterial.test(fact)).slice(0, 3) : [];
  const background = uniqueBy([
    ...surfaceFacts.filter(fact => currentRooms.some(name => fact.startsWith(`${name}的`))).slice(0, 2),
    ...scopedMaterialFacts,
  ], fact => fact);
  // An intro/gallery caption is level-wide, not proof that this visit reached
  // its region. Legacy prompt hints carry no source/location permission.
  // A trusted initial scope can still supply real material before prose exists.
  const sourceEvidence = (hasBoundScope ? selectedSource.observationEntries.map(({ text }) => text) : background)
    .map(normalizeVisualEvidence)
    .filter((item) => !isNoiseBlock(item) && !isNarrativeArchiveLine(item))
    .filter((item) => excludesSuppressedVisual(item, finalState.suppressedTerms));
  const narrativeVisuals = selectPhotographicEvidence(fullNarrativeVisuals).map((item) => item.text);
  const visualPropertyEvidence = fullNarrativeVisuals.filter(({ text }) =>
    /唯一(?:的)?(?:植物|树木)|只有一[棵颗株]/u.test(text) || isFlatWaterEvidence(text))
    .slice(0, 3).map(({ text }) => text);
  const scopedFallback = hasBoundScope && !fullNarrativeVisuals.length
    ? extractCurrentVisualEvidence(sourceEvidence.join('。'), { photographicOnly: true }).map(({ text }) => text) : [];
  const rawCurrentEvidence = [
    ...finalStateEvidence,
    ...background,
    ...visualPropertyEvidence,
    ...narrativeVisuals,
    ...scopedFallback,
    // situation/status/anchors/continuity are auxiliary summaries, not a
    // second authority that can reintroduce a different room or old state.
  ];
  const currentEvidence = rawCurrentEvidence
    .map(normalizeVisualEvidence)
    .filter((item) => excludesSuppressedVisual(item, finalState.suppressedTerms));
  const sourceText = truncateText(uniqueBy(sourceEvidence, (item) => item).join('；'), 180);
  const currentText = truncateText(
    uniqueBy(currentEvidence, (item) => item).join('；'),
    520,
  );
  const whitelistText = '';
  // 像素质量证书绑定本回合正文，而不是绑定长期不变的层级白名单。
  const evidenceText = currentText || whitelistText || sourceText;
  // The drawing prompt stays compact, but the reviewer must see all observed
  // final-text facts. A six-line sample cannot stand for complete consistency.
  const camera = findAboveWaterVantage(context.narrative, context.actionText || context.action, currentText,{footPlacement:!legacyCamera});
  const reviewEvidence = truncateText(uniqueBy([
    ...(camera ? [`${WATER_SURFACE_VANTAGE_MARKER}，站位是${camera.support}`] : []),
    ...finalStateEvidence, ...background, ...fullNarrativeVisuals.map(({ text }) => text),
    ...scopedFallback,
  ], (item) => item).join('；'), 2600) || evidenceText;
  const finalStateText = truncateText(uniqueBy(finalStateEvidence, (item) => item).join('；'), 120);
  return { sourceText, currentText, whitelistText, evidenceText: reviewEvidence, finalStateText, camera };
}

function buildVisualSpec(evidenceText, shot, prompt, semanticContract) {
  return {
    evidenceText,
    evidenceDigest: hashString(evidenceText).toString(36),
    promptDigest: hashString(prompt).toString(36),
    shot,
    semanticContract,
  };
}

function focusPhotographicEvidence(text, focus, { surfaceOnly = false } = {}) {
  if (!focus) return text;
  // The reviewer retains ALL final facts. The close-up generator receives only
  // its actual subject and shared room/material/light facts, not a competing
  // list of every large fixture. No invented shape or position is supplied.
  const light = /灯光|白光|天光|阳光|光线|照明|灯中|灯管|灯泡|灯带/u;
  const common = /关闭|闭合|遮挡|不可见|熄灭|屏幕空白|卫生间|浴室|房间|大厅|走廊|商店|仓库|教堂|瓷砖|方砖|地毯|混凝土|水泥|木板|金属|水面|玻璃/u;
  return text.split(/[；，]/u).filter((clause) => clause.includes(focus) || light.test(clause)
    || /关闭|闭合|遮挡|不可见|熄灭|屏幕空白/u.test(clause) || isSceneSettingEvidence(clause)
    || !surfaceOnly && common.test(clause))
    .map((clause) => clause.includes(focus)
      ? clause.replace(new RegExp(`(?:${focus}(?:和|与|、)(?:浴缸|洗手台)|(?:浴缸|洗手台)(?:和|与|、)${focus})`, 'gu'), focus)
      : clause).join('；');
}

function concisePhotographicText(text = '') {
  // Drawing input describes surfaces and objects, not the literary speaker
  // or the rule's addressee. Validation still uses the untouched FULL body.
  return text.split(/[；。]/u).map((clause) => clause.trim())
    .filter((clause) => clause && !/死死|充塞|吞没|(?:让人|令人).{0,12}(?:发慌|发闷|窒息|恐惧)|^(?:说是房间|把房间每|那光芒)/u.test(clause))
    .map((clause) => clause.replace(/，无法打破$/u, '')
      .replace(/^其实就是这间/u, '')
      .replace(/的边缘总能让人找到/u, '边缘有'))
    .join('；');
}

// A water-side crop is not a shorter copy of the wide view. Scope attributes
// to the photographed surface, the water itself or a shared light source.
// In particular, a clause about an object *on* the water does not describe
// the water, and an object lit by daylight does not supply the local palette.
function projectWaterSideDrawing(evidence, camera) {
  const support = /^(?:砖石|石砖)路$/u.test(camera.support) ? '(?:砖石路|石砖路)' : camera.support;
  const material = '石块|石板|石砖|砖石|方砖|瓷砖|木板|木材|混凝土|水泥|金属|青石|岩石|沙砾|沙粒|砂石';
  const color = '(?:浅|深|淡|暗|灰)?(?:红|橙|黄|绿|蓝|青|紫|棕|褐|黑|白|灰)色?';
  const surface = new RegExp(`^(?:${support}|(?:脚下|脚底下)(?:的?(?:${material}))?)(?:的?(?:表面|路面|桥面|边缘))?(?:(?:是|为|铺着|铺有|由)(?:${color}的?)?(?:${material})(?:铺成|构成)?|(?:呈(?:现)?|泛着)${color}|(?:略微|有些|很|格外)?(?:平整|光滑|粗糙|潮湿|湿润|干燥))$`, 'u');
  const waterHead = '(?:水面|海面|海水|湖面|湖水|河面|河水|池水|海平面)';
  const water = new RegExp(`^(?:(?:眼前|近处|四周|两侧)的?)?${waterHead}(?:的?颜色)?(?:(?:呈(?:现)?|泛着|是|为)?${color}|(?:平整|平静|平展|静止|无波|没有起伏|没有波浪|完全平整)|(?:泛起|漾开|荡起|有)了?(?:轻微的|细小的)?(?:波纹|涟漪|水花))$`, 'u');
  const edgeFromWater = new RegExp(`^(?:那道|一道|一圈)?(?:${waterHead}|水痕|海浪|水流|波纹|涟漪)(?:正|缓缓|慢慢|轻轻)?(?:沿着|擦着|拍打着?|挨着|贴着|紧贴)${support}(?:的?(?:一侧|两侧|边缘|边沿|旁边))?(?:流过|流动|掠过|而过|延伸)?$`, 'u');
  const edgeFromSupport = new RegExp(`^${support}(?:的?(?:一侧|两侧|边缘|边沿|旁边))?(?:都|各)?(?:就是|紧邻|毗邻|贴着|挨着|紧贴|连着|是|临)${waterHead}$`, 'u');
  const daylight = /^(?:(?:这里|四周|头顶|此处)的?)?((?:(?:柔和|微弱|明亮|充足|昏暗|暖|冷)的?)?(?:阳光|日光|天光|月光))(?=$|落|照|洒|透|映|投)/u;
  const ambient = /^(?:(?:这里|四周|周围|头顶|此处)的?)?((?:白光|暖光|冷光|灯光|光线|光照|照明)(?:(?:很|偏|较|稍|呈|均匀地)?(?:均匀|柔和|微弱|明亮|充足|昏暗|昏黄|偏暖|偏冷|暖|冷|中性白|暖白))?)$/u;
  const clauses = uniqueBy(evidence.evidenceText.split(/[，,；。！？]/u)
    .map(text => text.trim()).filter(Boolean), text => text);
  const surfaces = clauses.filter(clause => surface.test(clause)).slice(0, 3);
  const waterFacts = clauses.filter(clause => water.test(clause)).slice(0, 3);
  const edges = clauses.filter(clause => edgeFromWater.test(clause) || edgeFromSupport.test(clause)).slice(0, 2);
  if (/砖|石板|木板/u.test(camera.support)) {
    const finish = /木板/u.test(camera.support) ? '木板|板缝' : '砖块|砖面|砖缝|石板|石缝';
    const seam = new RegExp('^(?:[浅深灰白褐色的]{0,6})(?:'+finish+')(?:间|缝里|之间|的接缝|的边缘).{1,30}(?:水泥缝|接缝|木纹|磨得发钝)$','u');
    surfaces.push(...clauses.filter(c=>seam.test(c)).slice(0,1));
    // Water visible in seams or immediately supporting a fragment is local
    // contact evidence. Distant water alone must not create a shoreline.
    const fragment = /木板/u.test(camera.support) ? '(?:木板|断板)' : '(?:碎砖|砖块|石板|碎石板)';
    const localContact = new RegExp('^(?:(?:几块|一块|有几块|几片)?'+fragment+'(?:半浮|浮|漂浮|漂)在(?:海面|水面|湖面|河面)上|(?:砖缝|板缝|石缝|缝里).{0,16}(?:透出|露出|透亮的)(?:海水|湖水|池水))$','u');
    edges.push(...clauses.filter(c=>localContact.test(c)).slice(0,2));
  }
  const lighting = uniqueBy(clauses.map(clause => clause.match(daylight)?.[1] || clause.match(ambient)?.[1])
    .filter(Boolean), text => text).slice(0, 2);
  const materials = uniqueBy(surfaces.flatMap(clause => clause.match(new RegExp(material, 'gu')) || []), text => text);
  return { material: camera.material || (materials.length === 1 ? materials[0] : ''),
    adjacent: edges.length > 0 || /临水平台|岸边|岸上/u.test(camera.support),
    surface: [...surfaces, ...lighting].join('；'),
    edge: [...surfaces, ...edges, ...waterFacts, ...lighting].join('；') };
}

function makeGroundedPromptSpecs(level, context = {}, { emergency = false, legacyCamera = false, legacyDrawing = false,
  bindWideFooting = true, bindDistinctSubjects = true, terrainAnchors = true, terrainComposition = true } = {}) {
  const evidence = buildGroundedVisualEvidence(level, context, legacyCamera, bindDistinctSubjects, terrainAnchors);
  if (!evidence.evidenceText) return [];
  const semanticContract = buildImageSemanticContract({
    levelSlug: level.slug,
    narrative: context.narrative,
    situation: context.situation,
    statusText: context.statusText,
    changed: context.changed,
    currentEvidence: evidence.evidenceText,
    sourceEvidence: evidence.sourceText,
    whitelistEvidence: evidence.whitelistText,
    visibleEntityEvidence: String(context.narrative || '').trim() ? evidence.evidenceText
      : extractCurrentVisualEvidence([context.primaryAnomaly, context.entityBehavior?.mode, context.entityBehavior?.trigger].filter(Boolean).join('。')).map(({ text }) => text).join('；'),
  });

  const redInscription = bindDistinctSubjects && /红[^；。！？]{0,8}(?:字迹|文字|涂鸦|标语|题字)|(?:字迹|文字|涂鸦|标语|题字)(?:[^；。！？]{0,8}(?:鲜红|红色)|[^；。！？]{0,16}[；。]那(?:一?[抹点片])?红)/u.test(evidence.evidenceText);
  const redLight = /(?:深红|暗红|鲜红|猩红|红色|红)(?:的)?(?:灯光|光线|光芒|照明|环境光|反光|光晕|光束|灯|光)|(?:灯光|光线|照明|环境光)(?:呈现?|是|泛着)(?:鲜|暗|深)?红/u.test(evidence.currentText);
  const grassHasLocalColor = terrainAnchors && /青草/u.test(evidence.currentText) && !/青(?:色的?)?(?:光|烟|雾|灯)/u.test(evidence.currentText);
  const drawingColors = semanticContract.colors.filter(color => !(redInscription && !redLight && color === '红')
    && !(grassHasLocalColor && color === '青'));
  const colorRule = drawingColors.length > 0
    ? `主色：${drawingColors.join('、')}。`
    : '';
  const materialRule = semanticContract.materials.length > 0
    ? `可见材质：${describeVisualMaterials(semanticContract)}。`
    : '';
  const propertyConstraints = describeObservedVisualConstraints(evidence.currentText);
  const quantityConstraints = Object.entries(extractVisualCountLimits(evidence.evidenceText))
    .map(([name, count]) => `${name}全场最多${count}个`).join('；');
  // The image model receives a photograph description, not a game-state
  // instruction manual. Keep all observed facts but remove repeated policy
  // boilerplate and ungrounded aliases/seeds. Validation keeps the full contract.
  const localRed = redInscription && !redLight ? '红色只属于原文描述的标记，不是照明，不染红周围。' : '';
  const safetyRule = `写实电影摄影。场景空置，物件表面无字。只呈现所述环境。${/闭合|遮挡|不可见/u.test(evidence.finalStateText) ? '遮挡处不得展示其后方内容。' : ''}`;
  const ungroundedDecorRule = /沐浴露|洗发水|洗浴用品/u.test(evidence.evidenceText) ? '洗浴用品是无字的素色瓶。' : '';
  const whiteLighting = /白光|白色的?(?:灯光|光线|照明)/u.test(evidence.currentText)
    && !/(?:橘|橙|红|蓝|黄)[^。；]{0,6}(?:光|灯)/u.test(evidence.finalStateText || evidence.currentText)
    ? '均匀中性白光。' : '';
  const clauses = evidence.currentText.split(/[；。，]/u);
  const presentTerm = terms => clauses.some(clause => {
    const match = terms.exec(clause);
    return match && !/(?:没有|不见|未见|不含|难以确认|看不到|看不见|疑似|并无)[^，。；]{0,8}$/u.test(clause.slice(0, match.index));
  });
  const naturalGround = terrainAnchors && presentTerm(/草坡|草丘|小丘|丘顶|土层|山坡/u)
    && presentTerm(/青草|草地|草坡|草丘|草叶/u);
  const stele = terrainAnchors && presentTerm(/石碑/u);
  const camera = evidence.camera;
  const uprightSteleFrame = Boolean(terrainComposition && stele && naturalGround && !camera
    && /(?:石碑[^；。]{0,14}(?:矗立|立着|竖立|立在|竖在|立于)|(?:矗立|立着|竖立|立在|竖在|立于)[^；。]{0,14}石碑)/u.test(evidence.evidenceText));
  const steleShape = '同一块独立直立的石板，从接触草面的底边到顶部轮廓都可见；只呈现这块石碑及明确的周围环境。';
  const timberCabin = terrainAnchors && presentTerm(/木屋|木质小屋|木头小屋/u);
  const cabinFenestraNotInText = timberCabin && !presentTerm(/窗(?:户|框|台|玻璃)?|玻璃门|木门|门框/u);
  const coreObjects = [...new Set([...currentSceneCoreObjects(evidence.currentText), ...(stele ? ['石碑'] : [])])].slice(0, 4);
  // A sea mentioned in the first sentence must not win over the only tree or
  // fixture merely because it occurred earlier in the prose. Prefer concrete
  // subjects and materials; fall back to the broad terrain only when needed.
  const waterDrawing = camera ? projectWaterSideDrawing(evidence, camera) : null;
  const wideDrawing = camera ? establishingWaterFrame(evidence.evidenceText,camera.support) : '';
  const wildlife=swimmingLandmark(wideDrawing);
  const detailMaterial = waterDrawing ? waterDrawing.material : ['瓷砖', '方砖', '地毯', '混凝土', '水泥', '木板', '金属', '沙砾', '沙粒', '沙面', '玻璃', '水面', '海面']
    .find((term) => evidence.currentText.includes(term));
  const detailObjects = ['洗手台', '浴缸', '窗户', '门框', '铁门', '楼梯', '台阶', '柱子', '支柱', '立柱', '木柱', '管道', '机器', '扫描器', '水池', '棕榈', '岛屿', '海面'];
  const primaryDetailObject = camera?.support || detailObjects.find((term) => evidence.currentText.includes(term));
  // Glass texture and window geometry often yield the same near image.
  // Keep the material close-up, and use a different currently visible
  // object for the second angle when the story actually supplies one.
  const alternateObject = bindDistinctSubjects && !camera && detailMaterial === '玻璃' && primaryDetailObject === '窗户'
    ? [...detailObjects, '货架', '板条箱'].find(term => term !== '窗户' && evidence.currentText.includes(term)) : '';
  const outdoorSurface = naturalGround && !camera && !detailMaterial ? '草地' : '';
  const outdoorNear = !camera && !primaryDetailObject ? stele ? '石碑' : timberCabin ? '小屋' : '' : '';
  const detailObject = alternateObject || primaryDetailObject || outdoorNear;
  const shots = [
    {
      caption: `${level.label} 当前场景`,
      // The wide role establishes the scene class/layout. Binding it to the
      // close-up's detail object falsely rejects another valid camera angle.
      // The third shot still must visibly establish the named core object.
      reviewFocus: '',
      instruction: uprightSteleFrame ? `地面视角的草丘全景，丘顶的石碑在中景占足够画幅，立面与顶缘清晰可辨，不缩成地平线上的一点。${steleShape}`
        : camera ? `广角全景，同时交代${camera.support}与周边水面，给远方留出画幅；地表纹理不占满取景框。`
        : `广角全景，镜头拉远${coreObjects.length ? `，同时展示${coreObjects.join('、')}及其所在环境，主要设施均入镜` : ''}，保持所述空间结构、方位和遮挡。${photographicSceneCoreHint(coreObjects)}${cabinFenestraNotInText ? '只取已描述的屋顶与侧墙轮廓，避开正立面。' : ''}`,
    },
    {
      caption: `${level.label} 场景细节`,
      focusObject: detailMaterial || camera?.support || outdoorSurface,
      instruction: detailMaterial
        ? `${detailMaterial}表面特写，局部占满画面，保留所述光照。`
        : camera ? `${camera.support}脚下表面特写，局部占满画面。`
        : outdoorSurface ? (terrainComposition ? '俯拍同一草坡的近处草叶和地表，取景止于草面；画面的四条边均为草叶或表土，地平线和天空不入镜。'
          : '俯拍当前山坡的草地表面，草叶与表土占满画面，只拍低处表面。')
          : '单一已出现特征的特写，占满画面，不增添或改造对象。',
    },
    {
      caption: `${level.label} 连续视角`,
      focusObject: detailObject,
      instruction: uprightSteleFrame && detailObject === '石碑'
        ? `从原观察侧面平视取石碑近景，让石碑竖向主体填满画面中央但不截断。${steleShape}背景只留连着底边的草坡。`
        : camera ? waterDrawing.adjacent ? `${camera.support}临水一侧的近景，同时保留水面，边界清楚。`
        : `${camera.support}的近景，水面按正文所述位置留在画面中。`
        : detailObject
        ? `${detailObject}局部近景，主体轮廓清晰可辨，保持所述光照。${alternateObject ? '以此物为主体，背景不主导构图。' : ''}${outdoorNear === '石碑' ? '以丘顶同一块石碑及底部草地为主体。' : ''}${outdoorNear === '小屋' && cabinFenestraNotInText ? '拍侧墙与已描述的屋顶，不拍正立面。' : ''}${photographicFocusHint(detailObject, evidence.evidenceText)}`
        : '平视连续镜头，仍是同一地点和同一时刻；只复用相同的已证实特征。',
    },
  ];

  return shots.map((shot, slot) => {
    const tightWaterFrame = waterDrawing && slot !== 0;
    const finalStateForShot = tightWaterFrame ? ''
      : focusPhotographicEvidence(evidence.finalStateText, shot.focusObject, { surfaceOnly: slot === 1 });
    const focusedText = focusPhotographicEvidence(evidence.currentText, shot.focusObject, { surfaceOnly: slot === 1 });
    const framedDetail = outdoorSurface && slot === 1
      ? clauses.filter(part => /青草|草地|草丘|草坡|草叶|土层|表土|地表/u.test(part)
        && !(terrainComposition ? /小屋|石碑|蒸汽|白汽|气团|屋顶|天际|森林|天空|远方|地平线/u
          : /小屋|石碑|蒸汽|白汽|气团|屋顶|天际/u).test(part)).slice(0, 4).join('；')
      : alternateObject && slot === 2 ? focusedText.split('；').filter(part => part.includes(alternateObject)
        || !/窗|玻璃/u.test(part)).join('；') : focusedText;
    const drawingText = tightWaterFrame ? (slot === 1 ? waterDrawing.surface : waterDrawing.edge)
      : slot === 0 && wideDrawing ? wideDrawing
      : photographicObjectNames(concisePhotographicText(framedDetail));
    const drawingProperties = tightWaterFrame
      ? (slot === 2 && isFlatWaterEvidence(evidence.evidenceText) ? '所述水面静止平整，不画波浪或起伏的波纹' : '')
      : propertyConstraints;
    const tiledWashstand = slot === 2 && /洗手台|洗手盆/u.test(shot.focusObject || '')
      && /墙面.{0,30}(?:均|都).{0,15}瓷砖/u.test(evidence.currentText)
      && !/镜子|镜面|镜柜/u.test(evidence.evidenceText)
      ? '洗手台后方也是连续瓷砖墙面，没有任何反射房间影像的表面。' : '';
    const surfaceDetail=slot===1 ? neutralSurfaceDetail(shot.focusObject,drawingText,evidence.evidenceText) : null;
    // Location and full-scene colours stay in visualSpec for review. Putting
    // them into a texture photograph made a stone surface into a city street.
    const localSurface = !legacyDrawing && slot === 1
      ? tightWaterFrame ? surfaceOnlyPhotograph(detailMaterial, waterDrawing.surface, camera.support)
        : definiteFootSurface(detailMaterial, evidence.evidenceText, context.actionText || context.action, evidence.finalStateText)
      : null;
    const outline = !legacyDrawing && slot === 0 && wildlife
      ? observedSwimmingOutline(evidence.evidenceText, swimmingLandmark, wildlife) : '';
    const footingColour = bindWideFooting && slot === 0
      ? wideFootingColour({camera,narrative:context.narrative,evidence:evidence.evidenceText,
        action:context.actionText || context.action,finalStateText:evidence.finalStateText}) : '';
    const framedOverview = outline ? [
      `广角全景，同时交代${camera.support}与周边水面。机位固定于${camera.support}的水上站位。`,
      footingColour, wideDrawing + '。', outline + '。',
      `水面上露出的${wildlife}外形清楚可辨，和所述环境同框。`,
      finalStateForShot, drawingProperties, quantityConstraints, whiteLighting,
      '写实环境摄影，画面无人、无字。',
    ].filter(Boolean).join(' ') : '';
    const rawPrompt = localSurface || framedOverview || truncateText(
      [
        shot.instruction,
        footingColour,
        slot===0 && wildlife ? `让水面上露出的${wildlife}占足够画幅，从躯体外形能认出它；保持文中所述颜色和光泽。` : '',
        surfaceDetail ? `镜头里铺满${surfaceDetail.color}的${surfaceDetail.material}，只拍原有铺装的表面纹理和边缘。` : '',
        tightWaterFrame && slot === 1 ? `镜头垂直俯拍脚下的${camera.support}表面，画面边缘仍是同一平面。` : '',
        camera ? `机位固定于${camera.support}的水上站位，${slot===1 ? '镜头朝下。' : '平视或从上往下取景'+(tightWaterFrame ? '。' : '，不用水下或跨水线剖面。')}` : '',
        finalStateForShot ? `本镜头当前状态：${finalStateForShot}。` : '',
        drawingText ? `画面：${drawingText}。` : '',
        !tightWaterFrame ? localRed : '',
        tightWaterFrame || footingColour ? '' : colorRule,
        slot === 1 && detailMaterial ? `可见材质：${detailMaterial}。` : tightWaterFrame ? '' : materialRule,
        drawingProperties ? `所述状态：${drawingProperties}。` : '',
        !tightWaterFrame && quantityConstraints ? `数量：${quantityConstraints}。` : '',
        slot===0 && wildlife ? '写实环境摄影；保留所述生物。画面无人，无文字。'
          : uprightSteleFrame ? '自然光纪实摄影，保持同一场景的光照，不加戏剧化色光。场景无人，物件表面无可读文字。' : safetyRule,
        tightWaterFrame ? '' : whiteLighting,
        tiledWashstand,
        slot === 1 || tightWaterFrame ? '' : ungroundedDecorRule,
        !evidence.currentText && evidence.whitelistText ? `视觉白名单：${evidence.whitelistText}。` : '',
        !evidence.currentText && evidence.sourceText ? `已清洗的层级背景：${evidence.sourceText}。` : '',
      ].filter(Boolean).join(' '),
      emergency ? 760 : 940,
    );
    return {
      slot,
      caption: emergency ? `${shot.caption}（备用生成）` : shot.caption,
      prompt: rawPrompt,
      visualSpec: { ...buildVisualSpec(evidence.evidenceText, slot, rawPrompt, semanticContract), focusObject: shot.reviewFocus || shot.focusObject || '', requiredSceneObjects: coreObjects, ...(slot===0 && wildlife ? { swimmingLandmark:wildlife } : {}), ...(surfaceDetail ? {surfaceDetail} : {}),
        ...(localSurface ? {localSurfaceFrame: true} : {}) },
    };
  });
}

export function buildEmergencyGeneratedPromptSpecs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, { emergency: true });
}

export function buildStableGeneratedPromptSpecs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context);
}

export function buildRetainedDrawingV6Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, { terrainComposition: false });
}

export function buildRetainedDrawingV5Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, { terrainAnchors: false });
}

// Previous composition with identical source/operation identity, used only
// to locate an existing slot owner or an already certified set.
export function buildRetainedDrawingV4Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, {bindDistinctSubjects:false,terrainAnchors:false});
}

// Byte-identical drawing input for an existing operation with a matching
// pre-change slot checkpoint. It is not an alternative writing/image model.
export function buildRetainedDrawingV2Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, {legacyDrawing:true,bindWideFooting:false,bindDistinctSubjects:false,terrainAnchors:false});
}

// Rebuild the original local-surface/animal-outline drawing exactly; never
// choose a former projection for a fresh operation or for a different scope.
export function buildRetainedDrawingV3Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, {bindWideFooting:false,bindDistinctSubjects:false,terrainAnchors:false});
}

// Only for frozen review bindings: never used to generate or repair images.
export function buildRetainedCameraV1Specs(level, context = {}) {
  return makeGroundedPromptSpecs(level, context, {legacyCamera:true,legacyDrawing:true,bindWideFooting:false,bindDistinctSubjects:false,terrainAnchors:false});
}
