import {
  buildOpeningScene,
  buildSceneImages,
  getLevelData,
  ensureLevelCacheReady,
  getReadyOpeningLevels,
  hasReadyLevelContent,
  pickLevelImpression,
  pickRandomLevel,
  stripNoiseText,
} from './backrooms.js';
import { completeJson } from './glm.js';
import { SCENE_SYSTEM_PROMPT } from './scene-prompt.js';
import { applySceneCardAuthority, deriveTemporaryAnchor, generateSceneWithSceneCard } from './narrative/scene-generator.js';
import { validateSourceSemanticReviewReceipt } from './narrative/source-semantic-review.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';
import { ENTRY_OBSERVATION_ACTION, isEntryObservation } from './domain/entry-scene.js';
import { LEVEL_SLUG_PATTERN } from './level-identity.js';
import { mergeProvidedMaterialHistory } from './narrative/provided-material.js';
import { normalizeCharacterMemories } from '../src/character-memory.js';
import {
  formatStoryQualityErrors,
  validateStoryQuality,
} from './story-quality.js';
import { getStableLevelIntro } from './level-enhancer.js';
import { buildSourceLevelIntro } from './source-level-intro.js';
import { sceneImageRequestKey } from './images/semantic-gate.js';
import { hasCompleteLore } from './lore-source.js';
import { LEVEL_INTRO_VERSION, SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION } from '../src/content-contract.js';
import {
  inferSceneType,
  validateNarrativeLength,
  meetsMinimumLength
} from './flexible-quality.js';
import {
  advanceNarrativeState,
  narrativeStateToConstraints
} from './narrative-state.js';
import {
  applyNarrativeStateIfEnabled,
  getNarrativeConstraints,
  ensureNarrativeState
} from './narrative-state-wrapper.js';
import {
  INITIAL_METERS,
  advanceHooks,
  advanceMeters,
  eventsToConstraint,
  extractHookFromScene,
  normalizeMeters,
  rollTurnEvents,
} from './events.js';
import { levelSeeds, startingInventory, startingPlayer } from './levelSeeds.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MEMORY_PATH = path.join(__dirname, '..', '.cache', 'story-memory.json');
const STORY_MEMORY_VERSION = 2;

const NARRATIVE_MIN = 500;
const TEXT_CONTRACT_VERSION = SCENE_TEXT_CONTRACT_VERSION;
const RECENT_LEVEL_LIMIT = 36;
const RECENT_OPENING_LIMIT = 240;
const RECENT_SENTENCE_LIMIT = 480;
const SCENE_GENERATION_TIMEOUT_MS = Math.max(5000, Number(process.env.SCENE_GENERATION_TIMEOUT_MS) || 75000);
const SCENE_QUALITY_HARD_LIMIT = Math.max(2, Number(process.env.SCENE_QUALITY_HARD_LIMIT) || 8);
const SCENE_SOFT_QUALITY_ATTEMPTS = Math.max(1, Number(process.env.SCENE_SOFT_QUALITY_ATTEMPTS) || 2);
const STREAM_IMAGE_TIMEOUT_MS = Math.max(1000, Number(process.env.STREAM_IMAGE_TIMEOUT_MS) || 65000);
const OPENING_LEVEL_QUEUE_LIMIT = 3;
export const TEXT_QUALITY_STANDARD = {
  minimumScore: 80,
  minimumNarrativeLength: 500,  // 保留作为回退值
  minimumSituationLength: 120,
  useFlexibleQuality: process.env.USE_FLEXIBLE_QUALITY !== 'false',  // 默认启用
};

const PLAYABILITY_BLOCKING_QUALITY_CODES = new Set([
  'narrative_missing',
  'narrative_too_incomplete',
  'narrative_chinese_too_long',
  'actions_missing',
  'actions_count',
  'action_not_executed',
  'position_not_advanced',
  'v3_effects_incomplete',
  'effects_out_of_range',
  'inventory_change_invalid_type',
  'inventory_remove_exceeds_available',
  'ungrounded_item',
  'ungrounded_entity',
  'entity_not_allowed',
  'ungrounded_action_object',
  'semantic_contract_mismatch',
  'scene_cross_domain',
  'level_cross_domain',
  'level_signal_missing',
  'meta_narration',
  'field_label_narration',
]);

function normalizeString(value, fallback = '') {
  const cleaned = typeof value === 'string' ? stripNoiseText(value).trim() : '';
  if (cleaned) return cleaned;
  return typeof fallback === 'string' ? stripNoiseText(fallback).trim() : '';
}

function clamp(value, min = 0, max = 100) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, Math.round(number)));
}

async function withTimeout(promise, timeoutMs, label = 'operation_timeout') {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), Math.max(1000, Number(timeoutMs) || 1000));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function hashString(value = '') {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 33 + value.charCodeAt(index)) >>> 0;
  }
  return hash >>> 0;
}

function pickVariant(list = [], seed = '') {
  if (!Array.isArray(list) || list.length === 0) return '';
  const index = Math.abs(hashString(seed || crypto.randomUUID())) % list.length;
  return list[index];
}

function rotateDistinct(list = [], count = 3, seed = '') {
  const source = [...new Set((list ?? []).filter(Boolean))];
  if (source.length === 0) return [];
  const start = Math.abs(hashString(seed || crypto.randomUUID())) % source.length;
  const ordered = [...source.slice(start), ...source.slice(0, start)];
  return ordered.slice(0, Math.max(1, count));
}

function loadMemory() {
  try {
    if (!fs.existsSync(MEMORY_PATH)) {
      return { recentLevels: [], recentOpenings: [], recentSentences: [], recentVariantSlots: {} };
    }
    const raw = fs.readFileSync(MEMORY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (Number(parsed?.version ?? 0) !== STORY_MEMORY_VERSION) {
      return {
        recentLevels: Array.isArray(parsed?.recentLevels) ? parsed.recentLevels : [],
        recentOpenings: [],
        recentSentences: [],
        recentVariantSlots: {},
      };
    }
    return {
      recentLevels: Array.isArray(parsed?.recentLevels) ? parsed.recentLevels : [],
      recentOpenings: Array.isArray(parsed?.recentOpenings) ? parsed.recentOpenings : [],
      recentSentences: Array.isArray(parsed?.recentSentences) ? parsed.recentSentences : [],
      recentVariantSlots:
        parsed?.recentVariantSlots && typeof parsed.recentVariantSlots === 'object'
          ? parsed.recentVariantSlots
          : {},
    };
  } catch {
    return { recentLevels: [], recentOpenings: [], recentSentences: [], recentVariantSlots: {} };
  }
}

const memory = loadMemory();
const preparedOpeningLevels = [];
let openingLevelWarmPromise = null;
let openingShuffleBag = [];
let lastOpeningSlug = '';

let memoryWriteQueue = Promise.resolve();
let pendingMemoryWrite = false;

function saveMemory() {
  const snapshot = JSON.stringify(
    {
      version: STORY_MEMORY_VERSION,
      recentLevels: memory.recentLevels.slice(-RECENT_LEVEL_LIMIT),
      recentOpenings: memory.recentOpenings.slice(-RECENT_OPENING_LIMIT),
      recentSentences: memory.recentSentences.slice(-RECENT_SENTENCE_LIMIT),
      recentVariantSlots: memory.recentVariantSlots,
    },
    null,
    2,
  );

  if (pendingMemoryWrite) {
    pendingMemoryWrite = snapshot;
    return memoryWriteQueue;
  }
  pendingMemoryWrite = snapshot;

  memoryWriteQueue = memoryWriteQueue.then(async () => {
    while (pendingMemoryWrite) {
      const payload = pendingMemoryWrite;
      pendingMemoryWrite = false;
      try {
        await fsPromises.mkdir(path.dirname(MEMORY_PATH), { recursive: true });
        await fsPromises.writeFile(MEMORY_PATH, payload, 'utf8');
      } catch (error) {
        console.warn('[memory] save failed:', error instanceof Error ? error.message : error);
      }
    }
  });

  return memoryWriteQueue;
}

function rememberLevel(slug = '') {
  const key = normalizeString(slug).toLowerCase();
  if (!key) return;
  memory.recentLevels = memory.recentLevels.filter((item) => String(item).toLowerCase() !== key);
  memory.recentLevels.push(key);
  saveMemory();
}

function firstSentence(text = '') {
  return normalizeString(text).split(/[。！？]/u)[0] || '';
}

function rememberOpening(text = '') {
  const first = firstSentence(text);
  if (!first) return;
  memory.recentOpenings = memory.recentOpenings.filter((line) => normalizeString(line) !== first);
  memory.recentOpenings.push(first);
  saveMemory();
}

function sentenceKey(text = '') {
  return normalizeString(text).replace(/[，。！？；、“”‘’、\s]/g, '');
}

function rememberSentences(text = '') {
  const keys = sentenceKeys(text).slice(-18);
  if (keys.length === 0) return;
  for (const key of keys) {
    memory.recentSentences.push(key);
  }
  memory.recentSentences = memory.recentSentences.slice(-RECENT_SENTENCE_LIMIT);
  saveMemory();
}

function rememberVariantSlot(slot = '', text = '') {
  const slotKey = normalizeString(slot);
  const key = sentenceKey(text);
  if (!slotKey || !key) return;
  const current = Array.isArray(memory.recentVariantSlots?.[slotKey]) ? memory.recentVariantSlots[slotKey] : [];
  current.push(key);
  memory.recentVariantSlots[slotKey] = current.slice(-8);
  saveMemory();
}

function pickFreshVariant(list = [], seed = '', recent = [], localUsed = new Set(), slot = '') {
  const source = [...new Set((list ?? []).filter(Boolean))];
  if (source.length === 0) return '';
  const recentKeys = new Set((recent ?? []).filter(Boolean));
  const slotKeys = new Set(
    slot && Array.isArray(memory.recentVariantSlots?.[slot]) ? memory.recentVariantSlots[slot] : [],
  );
  const ordered = rotateDistinct(source, source.length, seed || crypto.randomUUID());
  const fresh = ordered.find((item) => {
    const key = sentenceKey(item);
    return key && !recentKeys.has(key) && !slotKeys.has(key) && !localUsed.has(key);
  });
  const fallback = ordered.find((item) => {
    const key = sentenceKey(item);
    return key && !slotKeys.has(key) && !localUsed.has(key);
  }) || ordered[0];
  const picked = fresh || fallback;
  const pickedKey = sentenceKey(picked);
  if (pickedKey) localUsed.add(pickedKey);
  return picked;
}

function similarOpening(a = '', b = '') {
  const x = normalizeString(a).replace(/[，。！？；\s]/g, '');
  const y = normalizeString(b).replace(/[，。！？；\s]/g, '');
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = x.length <= y.length ? y : x;
  return short.length > 12 && long.includes(short.slice(0, Math.min(short.length, 16)));
}

function ensureLength(text = '', minLength = NARRATIVE_MIN, filler = '') {
  let value = normalizeString(text);
  while (value.length < minLength) {
    value = `${value}\n\n${normalizeString(filler)}`.trim();
  }
  return value;
}

function normalizeList(list = [], limit = 4) {
  if (!Array.isArray(list)) return [];
  const result = [];
  const seen = new Set();
  for (const item of list) {
    const val = normalizeString(item);
    if (!val) continue;
    const key = val.replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(val);
    if (result.length >= limit) break;
  }
  return result;
}

function isLevelIntroNoise(text = '') {
  return /(?:后室英文维基开始使用层级等级|全面替代此组件|component:level-class|component:old-level-class|环境危害分级|请译者自行甄别|本文|本条目|本页面|更好[地得]描述层级|我看到|我所见|内容可能引起不安|请读者自行决定|对于那些想要逃离此处的人来说|这种过度的困惑与震惊|一直盯着自己的倒影而不知所措|建议流浪者|务必时刻记住|^fig\s*\*?\d+|^图\s*\d+|^图片\s*\d+|^图注[:：]|各式各样的拟植物和它们的幼体|^Level\s+[A-Z0-9.\-]+\s*是后室[^。]{0,30}第[^。]{0,20}层|^Level\s+[A-Z0-9.\-]+\s*于\d{4}年\d{1,2}月\d{1,2}日被首次确认|(?:从|在)Level\s+[A-Z0-9.\-]+[^。]{0,50}(?:入眠|睡着|醒来|切入|切出|抵达)|(?:即可|可以|能够|走入|进入|闭上双眼).{0,36}(?:切入|切出)Level)/iu.test(
    normalizeString(text),
  );
}

function cleanLevelIntroSentence(text = '') {
  return normalizeString(text)
    .replace(/^(?:根据报告|报告显示|记录显示|资料显示|如上文所述|如前文所述)[，,:：\s]*/u, '')
    .replace(/^当前记录在案的/u, '')
    .trim();
}

function isSubstantiveLevelIntroSentence(text = '') {
  return /(?:层级|空间|区域|房间|走廊|停车场|街道|道路|城市|郊区|岛屿|海洋|建筑|楼层|地面|地板|墙面|墙壁|承重柱|天花板|门|窗|镜面|镜壁|瓷砖|方砖|混凝土|汽车|手推车|帐篷|棚屋|光源|灯光|天空|海水|温度|重力|时间|回声|涟漪|裂缝|血痕|坍塌|垮塌|失去稳定性|无限延伸)/u.test(
    normalizeString(text),
  );
}

function normalizeStringMap(value, keys = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const result = {};
  for (const key of keys) {
    const item = normalizeString(value[key]);
    if (item) result[key] = item;
  }
  return result;
}

function normalizeImpressionQuote(value) {
  return normalizeString(value)
    .replace(/^[\\\s"'“”「」『』]+/u, '')
    .replace(/[\\\s"'“”「」『』]+$/u, '')
    .trim();
}

function normalizeInventoryChanges(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const type = item?.type === 'remove' ? 'remove' : item?.type === 'add' ? 'add' : '';
      const name = normalizeString(item?.name);
      if (!type || !name) return null;
      return {
        type,
        name,
        qty: Number(item?.qty ?? 1),
        detail: normalizeString(item?.detail),
      };
    })
    .filter(Boolean)
    .slice(0, 4);
}

function normalizeDiscoveryGroup(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const name = normalizeString(item?.name);
      if (!name) return null;
      return { name, detail: normalizeString(item?.detail) };
    })
    .filter(Boolean)
    .slice(0, 4);
}

function normalizeDiscoveries(value) {
  return {
    entities: normalizeDiscoveryGroup(value?.entities),
    organizations: normalizeDiscoveryGroup(value?.organizations),
    items: normalizeDiscoveryGroup(value?.items),
  };
}

function splitLongSentenceForRhythm(sentence = '', maxLength = 62) {
  const value = normalizeString(sentence);
  if (!value || value.length <= maxLength) {
    return value ? [value] : [];
  }

  const terminal = value.match(/[。！？!?]$/u)?.[0] || '。';
  const body = value.replace(/[。！？!?]$/u, '');
  const clauses = body.match(/[^，；：]+[，；：]?/gu) ?? [body];
  const sentences = [];
  let current = '';
  const subjectLead = /^(?:你|他|她|它|那|这|液滴|脚印|光线|光斑|声音|空气|地面|墙面|门框|门板|远处|头顶|身后|左侧|右侧|指尖|鞋底|手电|背包|水珠|回声|雾气|水面|影子)/u;

  for (const clause of clauses) {
    const next = `${current}${clause}`;
    const hasDependentEnding = /(?:时|后|前|时候|瞬间|同时|之际)[，；：]$/u.test(current);
    const canBreak =
      !hasDependentEnding &&
      (/[；：]$/u.test(current) || subjectLead.test(clause.trim()));
    if (current && next.length > maxLength && current.length >= 24 && canBreak) {
      sentences.push(`${current.replace(/[，；：]+$/u, '')}。`);
      current = clause;
    } else {
      current = next;
    }
  }

  if (current) {
    sentences.push(`${current.replace(/[，；：]+$/u, '')}${terminal}`);
  }
  return sentences;
}

export function formatNarrativeProse(text = '') {
  const source = typeof text === 'string' ? text.trim() : '';
  if (!source) return '';

  const paragraphs = source
    .split(/\n+/u)
    .map((paragraph) => normalizeString(paragraph))
    .filter(Boolean)
    .map((paragraph) => {
      const sentences = paragraph.match(/[^。！？!?]+[。！？!?]?/gu) ?? [paragraph];
      return sentences
        .flatMap((sentence) => splitLongSentenceForRhythm(sentence))
        .map((sentence) => sentence.trim())
        .filter(Boolean)
        .join('');
    })
    .filter(Boolean);

  return paragraphs.join('\n\n');
}

function stripNarrativeFieldLabels(text = '') {
  return String(text ?? '').replace(
    /(^|\n)\s*(?:fact|sensation|inference|actionSpace|changed|stateDelta|primaryAnomaly|secondaryAnomaly|temporaryAnchor|suggestedActions|事实|感受|推测|行动空间)\s*[：:]\s*/gimu,
    '$1',
  );
}

export function buildLevelIntro(level = {}) {
  const lines = normalizeList([...(level.summary ?? []), ...(level.blocks ?? [])], 18)
    .filter((line) => line.length >= 24);
  const sentences = normalizeList(
    lines.flatMap((line) => line.match(/[^。！？]+[。！？]?/gu) ?? [line]),
    48,
  )
    .map(cleanLevelIntroSentence)
    .filter((line) => line.length >= 24 && !isLevelIntroNoise(line));
  const categories = [
    /(?:(?:(?:该|此|本)?(?:层级|空间|区域)|Level\s+[A-Z0-9.\-]+)[^。！？]{0,36}由.{0,60}(?:构成|组成|相连而成)|(?:是|为|呈现为|表现为).{0,60}(?:空间|区域|房间|走廊|阳台|岛屿|海洋|建筑体|节点)|狭小的?立方体房间|六个面[^。！？]{0,30}镜子|铺满镜面的房间|构成了?.{0,24}主体|(?:占地)?面积.{0,16}(?:平方米|无限)|层高约?\d|无限延伸)/u,
    /(?:材质|瓷砖|方砖|填缝|墙面|地面|地板|扶手|栏杆|承重柱|天花板|停车场|汽车|手推车|帐篷|棚屋|日光灯|荧光灯|光源|颜色|海水|乌云|天幕)/u,
    /(?:(?:涟漪|回声|声音|几何|方向|方位|重力|时间流逝|光线|温度|路径|空间|镜面|镜壁|倒影|墙壁|承重柱|天花板|地板)[^。！？]{0,50}(?:异常|失真|错位|改变|失效|不规则|不可预测|没有明显|不再|重复|并非固态|液体表面|行为不一致|失去稳定性|坍塌|垮塌)|无法找到[^。！？]{0,20}原因|坚不可摧)/u,
  ];
  const selected = [];
  for (const pattern of categories) {
    const line = sentences.find((candidate) => !selected.includes(candidate) && pattern.test(candidate));
    if (line) selected.push(line);
  }
  for (const line of sentences.filter(isSubstantiveLevelIntroSentence)) {
    if (selected.length >= 3) break;
    if (!selected.includes(line)) selected.push(line);
  }
  return selected.slice(0, 3);
}

function clipForPrompt(text = '', maxLength = 220) {
  const value = normalizeString(text).replace(/\s+/g, ' ');
  if (!value || value.length <= maxLength) return value;
  const clipped = value.slice(0, maxLength);
  const cut = Math.max(
    clipped.lastIndexOf('。'),
    clipped.lastIndexOf('；'),
    clipped.lastIndexOf('，'),
    clipped.lastIndexOf(','),
  );
  return `${(cut >= 80 ? clipped.slice(0, cut) : clipped).replace(/[，、；：,.，;:\s]+$/u, '')}。`;
}

function passesConcreteFragmentGate(text = '') {
  const value = normalizeString(text);
  if (!value) return false;
  if (value.includes('?') || value.includes('?')) return false;
  if (/Level/iu.test(value)) return false;
  if (/\d/.test(value)) return false;
  if (value.length > 14) return false;
  if (/^(?:\u800c\u662f|\u53ea\u662f|\u4ee5\u53ca|\u6216\u8005|\u5982\u679c|\u5e76\u4e14)/u.test(value)) return false;
  return true;
}

function looksLikeConcreteSceneObject(text = '') {
  const value = normalizeString(text);
  if (!value) return false;
  return /(?:门|门缝|木门|门牌|走廊|栈道|墙|墙角|墙纸|墙面|地面|地砖|地板|反光|阴影|回声|脚印|擦痕|灰|灰尘|灯|灯光|路灯|灯影|楼梯|栏杆|窗|窗帘|树|树干|枫树|叶|枝|雾|雪|草|草坪|水|水面|水纹|池|平台|柱|柜|桌|箱|轨道|电梯|砖|台阶|门廊|街口|街道|天花板|扶手|电线|招牌|长椅|橱窗|铁门|铁轨|碎玻璃|脚边|地缝|裂缝|玻璃|泥地|山坡|灌木|木桩|海|海水|海面|岛|岛屿|崖|崖壁|悬崖|沙地|船|船屋|码头|木船|厨房|厨房柜|餐桌|罐头|沙丁鱼|杏仁水|温泉|实体|乌云|天幕|礁石|盐霜|雨水|木桨|鱼竿|鱼饵|渔网)/u.test(
    value,
  );
}

function looksLikeNarrativeClause(text = '') {
  const value = normalizeString(text);
  if (!value) return true;
  return /(?:之后|以后|然后|即可|可以|能够|需要|打开|来到|发现|发现了|沿着|通向|拥有着|相隔|欢迎|焦虑|不需要|只要|会有|有时却|看上去|意味着|说明|入口|出口|生存|流浪者|概率|分钟|本层|层级|区域|现象|作用|功能|记录|档案|照片|图像|图注)/u.test(
    value,
  );
}

function reduceToSceneNoun(text = '') {
  const value = normalizeString(text);
  if (!value) return '';

  const canonical = [
    ['瀑布', /瀑布/u],
    ['温泉', /温泉/u],
    ['黑墨色海水', /黑墨色.*海水|海水|海洋|海面/u],
    ['崖壁', /崖壁|悬崖/u],
    ['岛屿陆地', /岛屿|陆地/u],
    ['船屋', /船屋/u],
    ['码头', /码头/u],
    ['老式木船', /木船|老式木船/u],
    ['厨房柜', /厨房柜|柜里/u],
    ['餐桌', /餐桌/u],
    ['沙丁鱼罐头', /沙丁鱼|罐头/u],
    ['杏仁水', /杏仁水/u],
    ['乌云天幕', /乌云|天幕/u],
    ['沙地', /沙地/u],
    ['实体群', /实体|聚集/u],
    ['河面', /河流|河面|河内/u],
    ['雨林', /雨林/u],
    ['直升机', /直升机/u],
    ['重机枪', /重机枪/u],
    ['弹箱', /弹箱/u],
    ['顶棚', /顶棚/u],
    ['岩石', /岩石/u],
    ['浮木', /浮木/u],
    ['门缝', /门缝/u],
    ['木门', /木门/u],
    ['铁门', /铁门/u],
    ['门牌', /门牌/u],
    ['栈道', /栈道/u],
    ['围栏', /围栏/u],
    ['枫树', /枫树/u],
    ['枫叶', /枫叶|叶片/u],
    ['树干', /树干/u],
    ['枝条', /枝条/u],
    ['巢穴', /巢穴/u],
    ['街道', /街道/u],
    ['街口', /街口/u],
    ['路灯', /路灯/u],
    ['窗帘', /窗帘/u],
    ['窗子', /窗子|窗户|窗/u],
    ['门廊', /门廊/u],
    ['草坪', /草坪/u],
    ['拖痕', /拖痕|擦痕/u],
    ['山坡', /山坡/u],
    ['泥地', /泥地/u],
    ['灌木', /灌木/u],
    ['木桩', /木桩/u],
    ['走廊', /走廊/u],
    ['墙角', /墙角/u],
    ['墙纸', /墙纸/u],
    ['墙面', /墙面|墙/u],
    ['地面', /地面|地砖|地板/u],
    ['反光边界', /反光边界/u],
    ['反光', /反光/u],
    ['回声', /回声/u],
    ['阴影', /阴影/u],
    ['楼梯', /楼梯/u],
    ['栏杆', /栏杆/u],
    ['平台', /平台/u],
    ['柱子', /柱|立柱/u],
    ['柜门', /柜门/u],
    ['桌角', /桌角|桌/u],
    ['箱体', /箱|箱体/u],
    ['铁轨', /铁轨|轨道/u],
    ['台阶', /台阶/u],
    ['天花板', /天花板/u],
    ['裂缝', /裂缝|地缝/u],
    ['碎玻璃', /碎玻璃|玻璃/u],
    ['灰尘', /灰尘|积灰/u],
    ['脚印', /脚印/u],
    ['水面', /水面/u],
    ['水纹', /水纹/u],
    ['战区废墟', /战区|废墟/u],
  ];

  for (const [label, pattern] of canonical) {
    if (pattern.test(value)) return label;
  }
  return '';
}

function deriveThreatCandidates(level) {
  const text = normalizeString([...(level.summary ?? []), ...(level.blocks ?? [])].join(' '));
  const candidates = [];
  const push = (value = '') => {
    const item = normalizeString(value);
    if (!item || candidates.includes(item)) return;
    candidates.push(item);
  };

  if (/重机枪|开火|扫射/u.test(text)) push('重机枪火力');
  if (/敌人|木偶|迷彩作战服/u.test(text)) push('木偶士兵');
  if (/温泉/u.test(text) && /实体|聚集/u.test(text)) push('温泉边实体群');
  if (/黑墨色|海水|海洋|海面/u.test(text)) push('黑墨色海水');
  if (/崖壁|悬崖/u.test(text)) push('崖壁坠落风险');
  if (/船屋/u.test(text) && /腐烂/u.test(text)) push('腐烂船屋结构');
  if (/瀑布|河流|20米|跳下/u.test(text)) push('坠落冲击');
  if (/水位.*上涨|淹没/u.test(text)) push('涨水淹没');
  if (/腐烂|消失/u.test(text)) push(/船屋/u.test(text) ? '腐烂船屋结构' : '腐坏结构');
  if (/换弹/u.test(text)) push('换弹窗口');

  return candidates;
}

function deriveFindCandidates(level) {
  const text = normalizeString([...(level.summary ?? []), ...(level.blocks ?? [])].join(' '));
  const candidates = [];
  const push = (value = '') => {
    const item = normalizeString(value);
    if (!item || candidates.includes(item)) return;
    candidates.push(item);
  };

  if (/换弹/u.test(text)) push('换弹空档');
  if (/河流|河面|跳下/u.test(text)) push('河面落点');
  if (/岩石/u.test(text)) push('岩石缺口');
  if (/浮木/u.test(text)) push('浮木带');
  if (/顶棚/u.test(text)) push('顶棚支架');
  if (/防御措施|工事/u.test(text)) push('掩体边缘');
  if (/直升机/u.test(text)) push('高处航迹');
  if (/杏仁水/u.test(text)) push('杏仁水');
  if (/沙丁鱼|罐头/u.test(text)) push('沙丁鱼罐头');
  if (/皇家口粮/u.test(text)) push('皇家口粮');
  if (/船屋/u.test(text)) push('船屋厨房柜');
  if (/木船|渔网|鱼竿|鱼饵/u.test(text)) push('老式木船物资');

  return candidates;
}

function buildSceneTexture(level, seed = '') {
  const text = normalizeString([...(level.summary ?? []), ...(level.blocks ?? [])].join(' '));
  const aliasText = normalizeString(level.alias);
  const lines = [];
  const push = (value = '') => {
    const item = normalizeString(value);
    if (!item || lines.includes(item)) return;
    lines.push(item);
  };

  if (/瀑布|河流|河面/u.test(text)) {
    push('水声整面砸下来，像一堵不断坍塌的墙；细密水雾贴在眉骨和睫毛上，连呼吸都带着发凉的湿意。');
    push('河面在视野里被切成无数白亮的小裂口，每一道裂口都像是某种东西刚潜下去之前留的余迹。');
  }
  if (/金属制楼梯|台阶|楼梯|平台/u.test(text)) {
    push('脚下的金属台阶又硬又滑，鞋底一压就把震动送进膝盖；每到转角平台，回响都会先撞上钢架，再折回来敲你的耳膜。');
    push('栏杆冷得像刚从水里捞出来，握上去那一秒甚至比看见这层级更让人确定：这不是你熟悉的那种钢。');
  }
  if (/重机枪|开火|扫射|弹箱/u.test(text)) {
    push('更远处断续传来金属撞击和机枪点射的闷吼，声音沿着潮湿钢构滚动，像有人在上方慢慢拉动一把会发火的锯。');
    push('每一阵点射之后，空气里都会塞进一小片真空，那片真空比枪声本身还危险，因为它代表对方在听。');
  }
  if (/河流|岩石|浮木/u.test(text)) {
    push('下方河面被白浪砸成碎片，岩石边缘泛着湿亮的冷光，几截浮木在激流里时隐时现，像专给失足的人准备的第二道险关。');
  }
  if (/雨林|丛林/u.test(text)) {
    push('瀑布下方那片雨林绿得发黑，热气像一层潮闷的布贴在远处树冠上，和你脚边冰冷的金属形成一种不讲道理的反差。');
    push('叶面上的水珠掉得没节奏，密的时候像有人在头顶踱步，疏的时候反而更让你心慌——像这片绿色在替谁数着你的呼吸。');
  }
  if (/走廊|墙纸|吊灯|地毯/u.test(text) || /旅馆|酒店|hotel/iu.test(`${text} ${aliasText}`)) {
    push('空气里压着旧灰、潮气和陈年织物的闷味，灯光落在墙面上发黄发钝，像一层迟迟不肯剥落的旧蜡。');
    push('每一扇门都安静得过分，像它们彼此在配合一种你听不见的默契；你越靠近，越能感觉到那种默契把你也算了进去。');
    push('地毯吃掉了你一半的脚步，剩下的那一半被走廊的尽头完整收下，连一点回声都不肯还。');
  }
  if (/管道|蒸汽|阀门|电缆/u.test(text)) {
    push('热气和机油味纠缠在一起，管壁时不时传来胀缩的轻响，像有什么东西顺着金属深处慢慢醒过来。');
    push('某根管道在你身后远处发出一声很轻的"叮"，那种轻盈的金属声在这种潮湿空间里听起来反而更像凶兆。');
  }
  if (/森林|树|冻土|枝条/u.test(text)) {
    push('冷气贴着地面爬，树皮发硬，枯枝在风里轻轻摩擦，发出的声音细得像刀背刮纸。');
    push('风从树丛里钻出来时带着一种延迟，像它先在更远的地方酝酿过一次才被允许吹到你这边。');
  }
  if (/街道|路灯|草坪|住宅|郊区/u.test(text) || /郊区|城市|street|city/iu.test(`${text} ${aliasText}`)) {
    push('路灯把街面照成失温的橙色，草叶上的湿气反着冷光，远处窗子一扇扇黑着，黑得像里面把呼吸都省掉了。');
    push('街区太工整，连阴影都剪得像复制的；这种整齐让人很难指认出"哪里不对"，但越看越确定整体就是不对。');
    push('一辆没人开过的旧车停在路边，车窗里反着的不是天空，而是一段你刚才没经过的街道。');
  }
  if (/水面|泳池|瓷砖|poolroom/iu.test(`${text} ${aliasText}`)) {
    push('水面把光切成碎亮的片，瓷砖缝里返着凉意，脚步一靠近，回声就沿着潮湿墙面慢慢摊开。');
    push('某一池水里飘着几片几乎不动的反光，那种安静让你忍不住想确认水底——又立刻意识到不该确认。');
    push('瓷砖的接缝排得过分精细，精细到像是这层级在用整齐替自己作伪证。');
  }
  if (/深水|海|溺|淹|flooded/iu.test(`${text} ${aliasText}`)) {
    push('远处的水面像盖了一层薄黑漆，看不见底，也看不见动；你能感觉到下面有东西在听你的脚步声。');
    push('每隔几秒，水面下传来一次很沉的"咚"，那不是节拍，更像是一种不耐烦——像某物在替你倒数。');
  }
  if (/黑墨色|岛屿|崖壁|悬崖|船屋|温泉|石沉海/iu.test(`${text} ${aliasText}`)) {
    push('黑墨色海水围在岛外，浪声被厚云压得很低；崖壁从岸边直竖起来，石面潮冷，连一点太阳方向都不给。');
    push('腐烂船屋贴着陆地边缘立着，门框被盐霜咬白，厨房柜和餐桌都像被人临走前仓促翻过。');
    push('温泉白汽从低处往上卷，蒸汽里有几段不连贯的实体轮廓；它们没有散开，只在热水边缓慢挪动。');
  }
  if (/公寓|宿舍|卧室|相同|重复|loop/iu.test(`${text} ${aliasText}`)) {
    push('房门、门牌、墙面砖缝都重得过分一致，重复到你开始怀疑自己刚才有没有真的走动过。');
    push('每一扇门后面都像在重复同一种呼吸节奏，区别小到只能被身体感觉到，被语言说出来时就会丢失。');
  }
  if (/仓库|工厂|废弃|abandoned|warehouse/iu.test(`${text} ${aliasText}`)) {
    push('空气里浮着金属屑、机油和某种久未流通的纸味，吊灯光线打在地上像被擦旧的银。');
    push('某个角落传来设备未完全断电的微响，规律得让人不放心——这种规律说明有什么还在维持着这里的运转。');
  }

  const picked = rotateDistinct(lines, 3, `${level.slug}|texture|${seed}`);
  return picked;
}

function isArchiveLikeText(text = '') {
  const value = normalizeString(text);
  if (!value) return true;
  return [
    /^Level\s*[A-Z0-9\-_.]+/iu,
    /(?:面积约|首次被发现于|入口被封闭|重新出现入口|稳定入口|固定位置|资料极少|无法整理出|一幅照片|欢迎所有流浪者|首次发现|档案库|该层级|本层级)/u,
    /(?:\d{4}年|\d+(?:\.\d+)?×10\d+km2|km2|人口|政体|首都|照片|图像|图注)/u,
    /(?:不需要任何条件|你就是我们的一员|只要你来|没有可怖的实体|没有异常的空间|公民|欢迎加入|欢迎你|属于我们)/u,
  ].some((pattern) => pattern.test(value));
}

function isBadInteractiveNoun(text = '') {
  const value = normalizeString(text);
  if (!value) return true;
  return [
    /^(?:Level|level|层级|本层|该层|这里|此地|玻利缇亚|流浪者|档案库|照片|图像)$/iu,
    /(?:欢迎所有流浪者|一幅照片|固定位置|稳定入口|首次被发现|入口被封闭)/u,
    /(?:不需要任何条件|你就是我们的一员|只要你来|没有可怖的实体|没有异常的空间|公民|欢迎加入|欢迎你|属于我们)/u,
    /(?:我们|你|公民|欢迎).{0,12}(?:我们|你|公民|欢迎)/u,
  ].some((pattern) => pattern.test(value));
}

function containsSymbolicSlogan(text = '') {
  const value = normalizeString(text);
  if (!value) return false;
  return /(?:公民|庇护所|欢迎所有流浪者|欢迎加入|欢迎你|你就是我们的一员|属于我们|焦虑吗|永不熄灭)/u.test(
    value,
  );
}

function containsSymbolCarrier(text = '') {
  const value = normalizeString(text);
  if (!value) return false;
  return /(?:标语|海报|告示|告示牌|牌子|横幅|广播|录音|喇叭|扩音器|墙字|涂鸦|字幕)/u.test(value);
}

function splitIntoFragments(text = '') {
  return normalizeString(text)
    .split(/[，。；：、]/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function extractConcreteFragments(list = [], limit = 6) {
  const result = [];
  const seen = new Set();
  for (const item of list) {
    if (isArchiveLikeText(item)) continue;
    for (const fragment of splitIntoFragments(item)) {
      const compact = compactDescriptor(fragment, 22);
      const reduced = reduceToSceneNoun(compact);
      if (
        !compact ||
        isBadInteractiveNoun(compact) ||
        (containsSymbolicSlogan(compact) && !containsSymbolCarrier(compact)) ||
        !passesConcreteFragmentGate(compact) ||
        !looksLikeConcreteSceneObject(compact) ||
        !reduced ||
        looksLikeNarrativeClause(compact)
      ) {
        continue;
      }
      const key = reduced.replace(/\s+/g, '').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(reduced);
      if (result.length >= limit) return result;
    }
  }
  return result;
}

function extractSymbolicTrace(list = [], seed = '') {
  const matches = [];
  for (const item of list) {
    const value = normalizeString(item);
    if (!value || !containsSymbolicSlogan(value) || !containsSymbolCarrier(value)) continue;
    matches.push(value);
  }

  const picked = pickVariant(matches, `${seed}|symbolic-source`);
  if (!picked) return '';

  const carrier = /广播|录音|喇叭|扩音器/u.test(picked)
    ? '喇叭里'
    : /海报|横幅/u.test(picked)
      ? '褪色海报上'
      : /涂鸦|墙字/u.test(picked)
        ? '墙上的字迹里'
        : '一块旧告示牌上';

  const content = pickVariant(
    normalizeList(
      [
        /欢迎所有流浪者/u.test(picked) ? '“欢迎所有流浪者”' : '',
        /公民/u.test(picked) ? '“公民”' : '',
        /庇护所/u.test(picked) ? '“庇护所”' : '',
        /你就是我们的一员/u.test(picked) ? '“你就是我们的一员”' : '',
        /欢迎加入/u.test(picked) ? '“欢迎加入”' : '',
        /焦虑吗/u.test(picked) ? '“焦虑吗”' : '',
        /永不熄灭/u.test(picked) ? '“永不熄灭”' : '',
      ],
      3,
    ),
    `${seed}|symbolic-content`,
  );

  if (!content) return '';

  return pickVariant(
    [
      `${carrier}还留着${content}的字样，像是给活人看的安慰，却更像给死人准备的口供。`,
      `${carrier}残着${content}几个字，墨迹旧得发灰，反而比周围的死寂更让人警觉。`,
      `${carrier}还能辨出${content}，可越是这种像劝慰的话，越让这地方显得不肯说实话。`,
    ],
    `${seed}|symbolic-line`,
  );
}

function buildSensorySummary(level, seed = '') {
  const source = extractConcreteFragments([...(level.summary ?? []), ...(level.blocks ?? [])], 10);
  const symbolic = extractSymbolicTrace([...(level.summary ?? []), ...(level.blocks ?? [])], seed);
  const localUsed = new Set();
  const pickSensory = (list, slot) => {
    const value = pickFreshVariant(list, `${level.slug}|${slot}|${seed}`, memory.recentSentences, localUsed, slot);
    rememberVariantSlot(slot, value);
    return value;
  };
  if (source.length === 0) {
    return {
      lineA: pickSensory(
        [
          `${level.alias}的结构看似稳定，细节却会在你停留时改口。`,
          `从外面看，${level.alias}像还能按常理理解；真等你站稳了，才发现它专挑停顿的时候篡改细节。`,
          `${level.alias}没有立刻把危险掀到明面上，它先把表层秩序摆平，等你依赖它，再慢慢抽走依据。`,
          `你眼前这一层暂时还维持着像样的轮廓，可那种稳定感更像借来的，随时会被收回去。`,
        ],
        'sensory-fallback-a',
      ),
      lineB:
        symbolic ||
        pickSensory(
          [
            `${level.alias}最危险的地方，在于熟悉感会替空间作伪证。`,
            `这地方真正要命的，是你太容易把眼前这点秩序当真。`,
            `在${level.alias}里，那种“这里还讲道理”的错觉最会害死人。`,
            `你现在最该防的，是熟悉感把判断一点点磨钝。`,
          ],
          'sensory-fallback-b',
        ),
    };
  }

  const picked = rotateDistinct(source, 3, `${level.slug}|sensory|${seed}`);
  const [a, b, c] = [picked[0], picked[1] || picked[0], picked[2] || picked[1] || picked[0]];

  return {
    lineA: pickSensory(
      [
        `你先注意到${a}，再发现${b}和它并不合拍，连${c}都像在逼你重新校准判断。`,
        `${a}和${b}先占住了视线，等你把呼吸压稳，才意识到${c}一直在悄悄改写这片空间的语气。`,
        `眼前最先成立的，是${a}、${b}和${c}之间那点说不通的关系。`,
        `${a}先把你的视线钉在原地，${b}随后暴露出不对，等你意识到${c}也掺了进来，判断已经被迫重来了一次。`,
        `你原本只想看清${a}，可${b}和${c}偏偏同时冒出来，把这里从一幅场景拧成了一道题。`,
      ],
      'sensory-a',
    ),
    lineB: pickSensory(
      [
        `这地方真正危险的地方，在于${a}看上去太像可依赖的参照。`,
        `你很难立刻判断哪里算安全，因为${b}和${c}都像是故意摆给人看的答案。`,
        `如果这里有陷阱，它多半藏在${a}与${c}不该同时成立这一点上。`,
        `这里最阴毒的做法，是让${a}和${b}各自都像能说通，直到${c}把它们一起推翻。`,
        `你知道麻烦不在黑暗本身，而在${a}居然能和${c}并排成立，这种顺手的合理感最会要命。`,
      ],
      'sensory-b',
    ) + (symbolic ? ` ${symbolic}` : ''),
  };
}

function compactDescriptor(value = '', maxLength = 18) {
  const raw = normalizeString(value);
  if (!raw) return '';
  const head = raw
    .split(/[，。；：、\s]/u)
    .map((item) => item.trim())
    .find(Boolean) || raw;
  const cleaned = head
    .replace(/^(该层|此层|本层|这里|其|这个|这座|这一片|Level\s*[A-Z0-9\-_.]+)\s*/iu, '')
    .replace(/[()（）\[\]【】]/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length <= maxLength ? cleaned : `${cleaned.slice(0, maxLength - 1)}…`;
}

function inferAnchor(level) {
  const source = extractConcreteFragments([...(level.summary ?? []), ...(level.blocks ?? [])], 10);
  const seeded = rotateDistinct(source, 1, `${level.slug}|anchor`);
  return compactDescriptor(seeded[0], 16) || '当前落脚处';
}

function inferThreat(level) {
  const contextual = deriveThreatCandidates(level);
  if (contextual.length > 0) {
    return compactDescriptor(contextual[0], 14) || '未知异常';
  }
  const hazards = normalizeList(level.hazards ?? [], 6);
  const entities = normalizeList(level.entities ?? [], 6);
  return compactDescriptor(hazards[0] || entities[0], 14) || '未知异常';
}

function inferFind(level) {
  const contextual = deriveFindCandidates(level);
  if (contextual.length > 0) {
    return compactDescriptor(contextual[0], 12) || '可回收补给';
  }
  const finds = normalizeList(level.finds ?? [], 6);
  return compactDescriptor(finds[0], 12) || '可回收补给';
}

function inferDetailSet(level, seed = '') {
  const summary = extractConcreteFragments([...(level.summary ?? []), ...(level.blocks ?? [])], 8);
  const source = summary;
  const ordered = rotateDistinct(source, 3, `${level.slug}|details|${seed}`);
  const compacted = ordered.map((item) => compactDescriptor(item, 20)).filter(Boolean);
  const contextual = [];
  for (const item of [...(level.summary ?? []), ...(level.blocks ?? [])]) {
    for (const fragment of splitIntoFragments(item)) {
      const reduced = reduceToSceneNoun(fragment);
      if (reduced && !contextual.includes(reduced)) contextual.push(reduced);
    }
  }
  const merged = normalizeList([...contextual, ...compacted], 6);
  return merged.slice(0, 3);
}

function inferRuleGuess(level, threat, anchor, seed = '') {
  const value = pickFreshVariant(
    [
      `这层更像会先篡改${anchor}的可靠度，再放大你后续每一次犹豫。`,
      `这里的危险不急着扑上来，它先让${anchor}变得像是可靠的，再把代价塞进下一步。`,
      `你暂时只能保守判断：${threat}未必直接袭击，但它会借${anchor}附近的反馈误导路线。`,
      `这地方像在考你会不会把一次有效反馈当成永久规则，而真正的惩罚就埋在这种误信里。`,
      `你目前只能先记下这一条：${anchor}越顺手越该怀疑，${threat}多半就在等这种偷懒。`,
      `线索还不够闭环，但有一点已经成立了：${threat}并不急着现身，它更像在拿${anchor}训练你的误判。`,
      `这层级的逻辑不写在墙上，写在你愿意相信哪一种"看起来正常"里——${threat}专门挑你最不设防的那一种。`,
      `你能保住的判断只有一句：每一次${anchor}比预期"更稳"的时候，账其实已经在别处偷偷记上了。`,
      `这里像在用${anchor}做诱饵：让你以为找到了支点，再借这个支点替${threat}把你撬起来。`,
      `先承认这一点：你不是在被追，而是在被"安排"。${anchor}就是这层级摆给你的第一道台阶，它要看你怎么踩。`,
    ],
    `${level.slug}|rule-guess|${seed}`,
    memory.recentSentences,
    new Set(),
    'rule-guess',
  );
  rememberVariantSlot('rule-guess', value);
  return value;
}

function inferObjectPlay(level, find, seed = '') {
  const value = pickFreshVariant(
    [
      `那件与${find}有关的东西本身也许不值钱，值钱的是它为什么会出现在这里。`,
      `你盯上的，更多是${find}周围那一圈不合常理的摆放关系。`,
      `在后室里，${find}从来不止是资源；它同时还是证据，说明有人在这里做过取舍。`,
      `你想拿的是${find}，但真正能救命的往往是它旁边那一点多出来的秩序。`,
      `${find}真正诱人的地方，不在它能补什么，而在它把这里原本藏着的规矩露出了一角。`,
      `你看中的，是${find}为什么偏偏被留在这个位置，像有人故意把答案折起一半塞在这里。`,
      `${find}对你的吸引力一半来自它有用，一半来自它"还在这儿"这件事——前一半救命，后一半救心。`,
      `${find}更像是一段没被收走的话；你拿走它的同时，也是在替留下它的那个人接最后一句。`,
      `${find}在这里太干净了，干净得不像被遗弃，倒像被陈列；你伸手之前先要决定，自己愿不愿意做下一个观众。`,
    ],
    `${level.slug}|object-play|${seed}`,
    memory.recentSentences,
    new Set(),
    'object-play',
  );
  rememberVariantSlot('object-play', value);
  return value;
}

function classifyAction(action = '') {
  const raw = normalizeString(action).toLowerCase();
  const movement = /(?:进入|钻入|钻进|爬入|爬进|穿过|通过|沿着|顺着|前进|推进|走向|靠近|退回|返回|离开|绕过|跨过|跳过|攀上|攀爬|下到|上到|走出|冲入|跑向|移动)/u.test(raw);
  return {
    risky: /(冲|跑|撞|追|闯|攻击|硬闯|近身|翻越|扑)/u.test(raw),
    avoid: /(避开|绕开|绕行|远离|躲开|避让|贴边|背风)/u.test(raw),
    scout: /(观察|听|记|确认|侦查|比对|标记|校准|扫描)/u.test(raw),
    search: /(搜索|搜|翻找|摸索|检查|取|拾|整理|收集)/u.test(raw),
    rest: /(停|躲|休息|等待|缓|喘|喝|包扎)/u.test(raw),
    movement,
  };
}

const ACTION_MOVEMENT_PATTERN = /(?:进入|钻入|钻进|爬入|爬进|穿过|通过|沿着|顺着|前进|推进|走向|靠近|退回|返回|离开|绕过|跨过|跳过|攀上|攀爬|下到|上到|走出|冲入|跑向|移动)/u;
const ACTION_TRAVERSE_PATTERN = /(?:进入|钻入|钻进|爬入|爬进|穿过|通过|沿着|顺着|前进|推进|走向|退回|返回|离开|绕过|跨过|跳过|攀上|攀爬|下到|上到|走出|冲入|跑向)/u;
const ACTION_USE_PATTERN = /(?:使用|喝下|饮用|抿|点燃|打开|关闭|按下|拧开|启动|装入|取出|拿起|捡起|收集|捞取|放置|替换|固定|标记|记录)/u;
const ACTION_SEARCH_PATTERN = /(?:搜索|搜寻|翻找|摸索|检查|查看|探查|寻找|寻找|取|拾|采集)/u;
const ACTION_OBSERVE_PATTERN = /(?:观察|听|倾听|监听|确认|核对|比对|比较|测量|辨认|审视|盯住|扫描)/u;
const ACTION_REST_PATTERN = /(?:停下|停留|休息|等待|喘息|喝水|包扎|躲藏|原地)/u;

function findActionTarget(action = '', allowedObjects = []) {
  const source = normalizeString(action);
  const candidates = normalizeList(allowedObjects, 24)
    .filter((item) => item.length >= 2)
    .sort((left, right) => right.length - left.length);
  return candidates.find((item) => source.includes(item)) || '';
}

export function buildActionExecutionContract(actionText = '', options = {}) {
  const action = normalizeString(actionText, '谨慎观察周围环境');
  const target = findActionTarget(action, options?.allowedObjects ?? []);
  const mode = ACTION_MOVEMENT_PATTERN.test(action)
    ? 'move'
    : ACTION_USE_PATTERN.test(action)
      ? 'operate'
      : ACTION_SEARCH_PATTERN.test(action)
        ? 'search'
        : ACTION_OBSERVE_PATTERN.test(action)
          ? 'observe'
          : ACTION_REST_PATTERN.test(action)
            ? 'rest'
            : 'interact';

  const movementKind = mode === 'move'
    ? (ACTION_TRAVERSE_PATTERN.test(action) ? 'traverse' : 'approach')
    : 'none';
  const requirements = {
    move: movementKind === 'traverse'
      ? '离开原位置，完成位移或穿越，到达新的空间位置，并在新位置出现一个新的可观察对象、阻碍或线索。'
      : '离开原位置并明显缩短与目标的距离，到达目标附近的新位置，同时完成动作附带的观察或操作并得到新证据。',
    operate: '完成对目标的操作，并写出目标的状态变化或操作带来的即时后果。',
    search: '完成搜索或取用过程，并写出找到、排除或改变的具体对象。',
    observe: '完成观察或核对，并写出一条改变判断的具体新证据。',
    rest: '完成停留或恢复，并写出时间、身体、资源或环境反馈的实际变化。',
    interact: '完成玩家指令的核心动作，并写出动作造成的具体现场反馈。',
  };

  return {
    action,
    mode,
    movementKind,
    target,
    requiresPositionChange: mode === 'move',
    requirement: requirements[mode],
  };
}

function buildOpening(level, seed) {
  const aliasOrLabel = normalizeString(level.alias) || level.label;
  const openers = [
    `你从现实边缘坠进${level.label}时，先听见鞋底在陌生材质上的闷响，回声却慢半拍才追上来。`,
    `你切入${level.label}的瞬间，掌心先擦过粗糙边角，呼吸随后被潮冷压短。`,
    `你跌进${level.label}时，耳边先空了一拍，接着才有延迟回弹沿墙滚回来。`,
    `你闯入${level.label}那一刻，脚下触感先换轨，方向感随后被轻轻拨偏。`,
    `你落入${level.label}的第一秒，灯影和阴影没有对上拍，像空间刚重排过参数。`,
    `你从上一层滑入${level.label}时，站位还没稳，周围回声已经把你的步频拆成了两段。`,
    `${level.label}先用一阵不属于你身体的安静接住你，然后才把空气一点点交还过来。`,
    `你眼前先暗了一下，再亮起来时，已经站在${aliasOrLabel}里——没有过门，没有声响，只有一种被悄悄换掉的失重感。`,
    `${aliasOrLabel}对你的接纳是滞后的：你已经踩在它上面，但它要再过半秒，才肯把分量压回你脚底。`,
    `进入${level.label}没有仪式。你只是发现自己已经在这里了，呼吸、心跳和墙后的某种低频还在彼此校对。`,
    `你抬头时，${aliasOrLabel}的天光不是从一个方向来的，那种均匀让人立刻明白：这里的物理已经不归你认识的那套规矩管。`,
    `身后的入口比你预想中合得更安静，等你回头确认，${level.label}已经把"来路"从这一段记忆里折掉一半。`,
    `${aliasOrLabel}的第一口空气里带着些不该共存的味道——干灰、电、还有某种像是别人留下的呼吸。`,
    `你听见自己鞋底在${aliasOrLabel}地面上抠出一声轻响，然后是更长的一段沉默，沉默的形状本身就是这层级的第一条线索。`,
    `没有掉落感，没有撞击。${level.label}只是接管了你的视野，像有人替你把眼前的世界换了张图层，却忘了通知你的身体。`,
    `你刚还在另一处，下一秒就贴着${aliasOrLabel}的边线站着；中间那段时间被剪掉了，但留下了一种说不清的疲意。`,
    `等你意识到方位已经错了，${aliasOrLabel}已经替你重写了上下与左右；你只能先认这套坐标，再决定要不要质疑它。`,
    `${aliasOrLabel}没有立刻吓你。它先让光线、温度和距离一项项就位，等你信了它的样子，再决定哪一项要先撕给你看。`,
    `你被推进${level.label}的过程像翻页：一面是熟悉的现实，下一面是这里——中间没有过渡，连惊呼都被这层之间的空白吞掉了。`,
    `${level.label}对你的第一次招呼，是脚底那块本该硬的地面，给了一点不该有的弹性；这点弹性比任何叫声都更先告诉你：不对劲。`,
  ];

  for (let i = 0; i < 24; i += 1) {
    const candidate = pickVariant(openers, `${seed}|opening|${i}|${crypto.randomUUID()}`);
    const duplicated = memory.recentOpenings.slice(-96).some((line) => similarOpening(line, candidate));
    if (!duplicated) {
      return candidate;
    }
  }
  return pickVariant(openers, `${seed}|opening|fallback`);
}

function buildContinuationLead(level, context = {}, seed = '') {
  const previousAction = normalizeString(context?.previousAction, '刚才那一步');
  const previousOutcome = normalizeString(context?.previousOutcome, '环境已经给出了新的反应');
  const previousAnchor = normalizeString(context?.previousAnchor, inferAnchor(level));
  const flags = classifyAction(previousAction);

  const generic = [
    `你刚做完”${previousAction}”，${previousOutcome}还留在耳边，没有哪一处细节肯真的回到原位。`,
    `上一轮动作的余波还没散干净，${previousAnchor}附近的反馈已经改了口，逼着你承认局势正在往前走。`,
    `你没有重新来到这里；上一轮选择已经把你推到了更靠前的位置，${previousOutcome}说明这层空间记住了你的动作。`,
    `刚才那一步没有白费，也没有结束。${previousAnchor}仍在眼前，但它现在更像一张会继续变动的账单。`,
    `你还站在同一层里，时间却已经往前滑了一截；${previousOutcome}把旧判断切开，逼你带着后果往前走。`,
    `上一轮动作没有消失，它沉进了眼前这些细节里。${previousAnchor}还在，可它已经开始收利息了。`,
    `空气没换，光线没动，但你能觉出一种细微的位移——${previousAnchor}刚才还是参照，现在更像一道悬而未决的提问。`,
    `这层级处理你上一步动作的方式很安静：没有立刻反应，而是把回音留到此刻才递回来，比当时听见还更刺耳一点。`,
    `你把”${previousAction}”做完之后，${previousAnchor}没有变化，可你看它的目光已经不一样了——这种不一样，本身就是这一轮的开局。`,
  ];

  const riskyLines = [
    `你刚把”${previousAction}”硬推到底，肌肉里还残着那股冲劲，可${previousAnchor}周围的空气已经悄悄收紧，像是有人在背后默默替你结账。`,
    `上一步你抢了节奏，环境也没让你抢得太爽——${previousOutcome}是它给你的回执，写得比你预想的更细。`,
    `刚才那一冲并不是没收获，但代价比你愿意承认的更早摆在了眼前；${previousAnchor}的方位已经不再是你说了算。`,
  ];

  const scoutLines = [
    `你把”${previousAction}”留下的那点判断按在心里，${previousAnchor}的反馈才慢悠悠地接着上一步开始展开，像是它故意等你听清。`,
    `刚才那次观察并没有白看：${previousOutcome}比一开始更明确了，但更明确的同时，也更像在引你做下一个选择。`,
    `你压低呼吸结束上一步之后，这层级的细节才肯一项项排队过来，${previousAnchor}附近的几处不对开始彼此对齐。`,
  ];

  const searchLines = [
    `上一回合”${previousAction}”翻动过的那点东西已经合不回原样了，${previousAnchor}周边的秩序被你撬开一道口，正在用自己的方式找平衡。`,
    `你从${previousAnchor}附近抬起手时，这层级也跟着动了一下；${previousOutcome}更像是它对被打扰的回应，而不是单纯的反馈。`,
    `刚才搜过的地方没有立刻收回它的安静，反而变得更专注地盯着你——这种被反盯的感觉，是这一轮要先消化的东西。`,
  ];

  const restLines = [
    `你停顿过的几秒并不是白白让出去的，${previousAnchor}也用这段时间重新摆了一次姿态；现在轮到你接着读它。`,
    `上一轮”${previousAction}”换来的安静比你预期的短，${previousOutcome}已经在边缘浮出来，提醒你休整不是免费的。`,
    `你压住的那股急没有消失，它沉到这一轮里继续起作用；${previousAnchor}也没真正安静过，只是改成了更慢的节奏。`,
  ];

  const pool = flags.risky
    ? [...riskyLines, ...generic.slice(0, 4)]
    : flags.scout
      ? [...scoutLines, ...generic.slice(2, 6)]
      : flags.search
        ? [...searchLines, ...generic.slice(3, 7)]
        : flags.rest
          ? [...restLines, ...generic.slice(4, 8)]
          : generic;

  const value = pickFreshVariant(
    pool,
    `${seed}|continuation-lead`,
    memory.recentSentences,
    new Set(),
    'continuation-lead',
  );
  rememberVariantSlot('continuation-lead', value);
  return value;
}

function buildSuggestedActions(level, actionText = '', seed = '') {
  const anchor = inferAnchor(level);
  const threat = inferThreat(level);
  const find = inferFind(level);
  const details = inferDetailSet(level, seed);
  const flags = classifyAction(actionText);
  const choices = [
    `沿${anchor}核对可回撤参照`,
    '原地轻敲一次听回声',
    `贴近${find}位置伸手确认`,
    `退到${details[0]}旁重整路线`,
    `绕过${threat}活动边缘`,
    `压低脚步穿过${details[1]}`,
    `检查${details[0]}下方痕迹`,
    `比较${details[1]}与${details[2]}变化`,
    `盯住${threat}方位再移动`,
    `从安全距离观察${details[2]}边缘`,
    `停在${anchor}旁听${threat}节奏`,
    `确认固定参照再靠近${find}`,
    `朝远离${threat}处退一格`,
    `短暂停步看${anchor}是否变位`,
  ];

  let result = rotateDistinct(choices, 4, `${seed}|suggested|${actionText}|${crypto.randomUUID()}`);
  if (flags.risky) {
    result = [`先稳住退路再评估${threat}方位`, ...result].slice(0, 4);
  } else if (flags.avoid) {
    result = [`贴${anchor}外侧绕开${threat}`, ...result].slice(0, 4);
  } else if (flags.rest) {
    result = [`停在${anchor}旁听${threat}节奏`, ...result].slice(0, 4);
  } else if (flags.search) {
    result = [`先摸清${anchor}旁脚印`, ...result].slice(0, 4);
  } else if (flags.scout) {
    result = [`比较${details[0]}前后的变化`, ...result].slice(0, 4);
  }
  return normalizeList(
    result.slice(0, 4).map((item) => cleanSuggestedAction(item)),
    4,
  );
}

function cleanSuggestedAction(action = '') {
  return normalizeString(action)
    .replace(/[。！？!?；;]+$/u, '')
    .replace(/^(?:你(?:可以|可|要|应当|最好)?(?:选择|尝试|先|继续|去)?|可以|可直接|可|选择|尝试|先|继续|去)\s*/u, '')
    .replace(/…/g, '')
    .replace(/周围|附近区域/gu, '')
    .trim();
}

function isWeakSuggestedAction(action = '') {
  const value = cleanSuggestedAction(action);
  if (value.length < 8 || value.length > 20) return true;
  if (/^(?:你|玩家|可|可以|选择|尝试)/u.test(value)) return true;
  if (/(?:继续探索|寻找线索|观察|查看|看看|前进|后退|离开这里|随便|等待一下)$/u.test(value)) return true;
  if (/(?:观察周围|探索周围|四处看看|继续前进|向前走|往前走)/u.test(value)) return true;
  if (!/(?:观察|检查|查看|探查|审视|辨认|核对|确认|测量|比较|比对|标记|擦拭|擦去|抹去|刮取|嗅闻|绕开|绕行|避开|退到|退回|退至|守住|贴近|贴着|靠近|敲击|按下|拧动|旋转|倾听|监听|照向|照亮|照射|按亮|拉开|拉出|推动|推开|撬开|翻找|捡起|拾起|取出|取下|取走|收起|收集|采集|捞取|抓住|握住|拔出|喝下|丢下|停在|沿着|沿|进入|穿过|跨过|钻过|探入|攀上|试探|记录|对比|摸索|盯住|刻下|打开|关闭|遮住|盖住|盖上|绑住|固定|替换|挪动|移动|搬动|拆下|拆卸|使用|包扎|躲进|横穿|倒在|倒向|接取|放置|抵住|踩住)/u.test(value)) {
    return true;
  }
  return false;
}

function buildActionFeedback(flags, threat = '', seed = '', meters = INITIAL_METERS, { entryObservation = false } = {}) {
  const normalizedMeters = normalizeMeters(meters);
  const noise = normalizedMeters.noiseLevel;
  const exposure = normalizedMeters.exposure;
  const gain = flags.search ? 68 : flags.scout ? 58 : flags.avoid ? 52 : 46;
  const time = entryObservation ? 0 : flags.rest ? 48 : flags.risky ? 68 : flags.avoid ? 58 : 56;
  const line = entryObservation ? '切入刚刚结束，等待玩家选择行动。' : threat
    ? `本轮动作已结算；${threat}的活动由本回合事件确认。`
    : '本轮动作已结算；目前没有已确认的实体活动。';

  return {
    summary: line,
    noise: {
      label: '噪声',
      value: noise,
      state: noise >= 60 ? '偏高' : '可控',
      detail: entryObservation ? '保留进入时的已有声音暴露，不结算新行动。'
        : noise > 0 ? '本轮已产生可累计的声音暴露。' : '本轮没有形成可累计的声音暴露。',
    },
    exposure: {
      label: '暴露',
      value: exposure,
      state: exposure >= 60 ? '升高' : '中等',
      detail: threat
        ? `${threat}已由本回合事件确认，并受到当前暴露影响。`
        : '当前没有实体活动证据；此值只记录环境可见性。',
    },
    gain: {
      label: '收效',
      value: gain,
      state: gain >= 60 ? '可兑现' : '有限',
      detail: gain >= 60 ? '本轮取得了明确的现场信息。' : '本轮只取得有限的现场信息。',
    },
    time: {
      label: '时间',
      value: time,
      state: entryObservation ? '尚未行动' : time >= 60 ? '紧迫' : '尚可',
      detail: entryObservation ? '尚未结算探索行动。' : '时间继续推进，但不预设环境一定发生变化。',
    },
  };
}

function buildEntityStatus(turnEvents = [], danger = 'medium') {
  const event = (Array.isArray(turnEvents) ? turnEvents : []).find((entry) => entry?.entityName);
  if (!event) {
    return {
      entity: '',
      mode: 'none',
      modeLabel: '无已确认实体活动',
      threat: 0,
      distance: 'none',
      event: '',
      cue: '',
    };
  }
  const modeByType = {
    ENTITY_PATROL: ['patrol', '远处巡逻', 'far', 34],
    ENTITY_TRACK: ['track', '追踪', 'mid', 62],
    ENTITY_AMBUSH: ['ambush', '近处伏击', 'near', 86],
    ENTITY_MIMIC: ['mimic', '模仿', 'mid', 58],
    ENTITY_LURE: ['lure', '诱导', 'far', 48],
  };
  const [mode, modeLabel, distance, threat] = modeByType[event.type]
    || [danger === 'high' ? 'pressure' : 'probe', '已确认活动', 'mid', danger === 'high' ? 74 : 52];
  const cue = `${event.entityName}的活动已由本回合事件确认。`;
  return { entity: event.entityName, mode, modeLabel, threat, distance, event: cue, cue };
}

function buildNarrative(level, actionText, context = {}, turnSeed = '') {
  let opening =
    !context?.isContinuation
      ? buildOpening(level, turnSeed)
      : buildContinuationLead(level, context, turnSeed);
  const anchor = inferAnchor(level);
  const threat = inferThreat(level);
  const find = inferFind(level);
  const [detailA, detailB, detailC] = inferDetailSet(level, turnSeed);
  const sensory = buildSensorySummary(level, turnSeed);
  const texture = buildSceneTexture(level, turnSeed);
  const environment = sensory.lineA;
  const environment2 = sensory.lineB;
  const actionLead = normalizeString(actionText, '停步核对眼前可见结构');
  const ruleGuess = inferRuleGuess(level, threat, anchor, turnSeed);
  const objectPlay = inferObjectPlay(level, find, turnSeed);
  const localUsed = new Set();
  const pickNarrative = (list, slot) => {
    const value = pickFreshVariant(list, `${turnSeed}|${slot}`, memory.recentSentences, localUsed, slot);
    rememberVariantSlot(slot, value);
    return value;
  };

  if (context?.isContinuation) {
    const carry = normalizeString(context?.previousAnchor || anchor, anchor);
    opening = `${carry}${pickNarrative(
      [
        '还在原位，但意义已经变了。',
        '没有消失，却先一步改了口。',
        '仍然挂在你的判断前面，逼你接着往下做决定。',
        '看上去没动，真正挪开的却是你刚才倚靠的那点把握。',
        '还停在那里，可它已经不再站在你这边。',
        '还留在眼前，只是它给你的那点稳当感先退了一步。',
        '表面上一动没动，真正松开的却是你刚才用来站稳的依据。',
        '还守着原来的位置，可你已经不能再像上一秒那样使用它。',
        '仍在那儿压着视线，可它的分量已经从凭据变成了负担。',
        '没有离开你的视野，倒是先把你对它的信心抽走了一截。',
      ],
      'carry',
    )} ${opening}`;
  }

  const psyche = pickNarrative(
    [
      '你先压住呼吸，掌心贴着最近的参照，直到心跳与脚下回弹重新错开。',
      '你不急着解释眼前的一切，只先把退路、落脚点和下一次转身的代价排好顺序。',
      '恐惧没有离开，它暂时被你压成一条更慢、更谨慎的步频。',
      '你把肩背放低一点，让视线先贴着近处走；人在这种地方先要保住的，首先是次序。',
      '你没有让慌乱替你做决定，只先把呼吸压稳，把脚底、掌心和耳边那一点回弹重新拢成一条线。',
      '你给自己定了一条很低的纪律：先不要相信任何让你松一口气的东西。',
      '你把注意力从”这是哪里”切到”这一步该怎么落”，让自己暂时只负责能负责的那一段。',
      '你试着不把这层空间当作敌人，而是当作一份读不全的合同——重点是先看清自己签了什么。',
      '你听见自己心跳在耳后压着节拍，索性顺着它走，先让身体节奏比意识快半步。',
      '你不去想退出的事，只把眼前每一格当成可拆解的小问题；越大的恐慌，越要从能动的小事里往回抓。',
    ],
    'psyche',
  );

  const actionBeat = pickNarrative(
    [
      `你按”${actionLead}”拆开动作执行，先锁退路，再压低身形做短距试探。`,
      `你把”${actionLead}”当作本轮顺序：先听、再看、最后才把重心往前挪。`,
      `你照”${actionLead}”推进，鞋底每次落地都先等半拍，确认回声没有提前改口。`,
      `你没把动作一口气做完，转而把”${actionLead}”拆成几个能随时中断的小步骤，给自己留回头的余地。`,
      `你照着”${actionLead}”去做，先把身体停住，再让视线和耳朵往前探，最后才肯交出真正那一步。`,
      `你把”${actionLead}”压成最小动作单位：眨眼、半步、一次贴墙的指尖触感；这层级越静，越要让自己显得没在动。`,
      `你让”${actionLead}”先在脑子里走一遍，再让身体执行——这点延迟就是这一轮你给自己留的保险。`,
      `你刻意把”${actionLead}”做得不漂亮：脚步生硬，呼吸碎，节奏不连贯，让任何在听你的东西都不容易跟上。`,
      `你把”${actionLead}”当成两条平行线在走：一条是动作本身，另一条是随时可以掉头的预案。`,
    ],
    'action-beat',
  );

  const anomaly = pickNarrative(
    [
      `这一步之后，${anchor}先给出错拍反馈：声线变位先于光线改口，旧参照开始失去稳定意义。`,
      `动作刚落地，${anchor}附近的反馈发生分离：你听到的回声与看到的反光不再同拍。`,
      `你第二次落脚时，${anchor}的返回节奏被压短半拍，说明这层空间正在重写判断通道。`,
      `你刚把重心压过去，${anchor}就先漏出破绽：该同时回来的东西错开了，这意味着旧办法已经开始失效。`,
      `变化没有一下子砸下来；它先从${anchor}那里撬开一道缝，让回声和光线各说各的话。`,
      `这一步落定之后，${anchor}的反馈像被分成两份：一份给你看，一份藏在它自己那边——而你只能用看得见的那份做判断。`,
      `异常以一种很客气的方式出现：${anchor}没有失真，它只是比上一秒”更对”了一点点，对得让你心里发凉。`,
      `你刚把动作收回来，${anchor}附近的几处细节就悄悄换了顺序，像有人趁你眨眼时替你重新摆了一遍。`,
      `不对劲不是从声音来的，而是从”应该有声音的地方没声音”那里来的；${anchor}用一段沉默替自己作了证。`,
      `${anchor}没有崩坏，它在用一种过分整齐的方式继续运转，这种整齐本身就是这层级今天给你的第一个错拍信号。`,
    ],
    'anomaly',
  );

  const progress = pickNarrative(
    [
      `你在${detailA}附近看见与${find}相关的痕迹，但它并不像馈赠，更像有人来不及带走的代价。`,
      `你摸到一段与${find}有关的线索，手感是真实的，可它偏偏出现在${detailB}旁边，位置明显违反常规。`,
      `你拿到关于${find}的短窗口情报，同时也发现${detailC}没有跟着环境一起变化，这比资源本身更值得记。`,
      `你本以为只会摸到一点${find}的边角，却顺带看见${detailA}和${detailB}之间多了一层说不清的秩序，那往往比补给本身更值钱。`,
      `线索没有直接摆到你手里。你先在${detailB}边上碰见${find}的痕迹，随后才意识到${detailC}为什么偏偏停在原地不动。`,
      `${find}的位置太”顺手”了，顺手到像是有人替你布置好的；你拿走它之前，先把${detailA}和${detailC}各看了一遍。`,
      `你没有立刻去碰${find}。你先盯着它和${detailB}之间的距离，确认那段距离没有在你眨眼时偷偷变过。`,
      `这层级愿意给你一点和${find}相关的东西，但它要你先承认${detailA}的存在；这种交换它做得很安静，几乎让人忘了那是交换。`,
      `你最终拿到的，与其说是${find}，不如说是一段关于${detailC}为什么会这样摆放的解释，而这段解释比物件本身重得多。`,
    ],
    'progress',
  );

  const concreteEnvironment = pickNarrative(
    [
      `你先看见的是${detailA}，再看见${detailB}，最后才意识到${detailC}一直在原地等你犯错。`,
      `这层空间并不空，它用${detailA}、${detailB}和${detailC}把路线拆成了一道道小题。`,
      `眼前最有分量的，是${detailA}、${detailB}与${detailC}之间那点说不通的关系。`,
      `${detailA}先把你的注意力勾过去，${detailB}随后露出一点不对，而${detailC}像压轴一样，把这点不对坐实了。`,
      `你还没往更深处走，${detailA}、${detailB}和${detailC}已经先把局面摆开，逼你承认这里没有哪一处细节会甘心只做背景。`,
      `这一段空间的安排很像一句没说完的话：${detailA}起头，${detailB}转折，${detailC}停在该有句号的地方。`,
      `你扫过${detailA}和${detailB}时还在收集信息，等目光落到${detailC}，这些细节就主动连成了一句对你不太友善的话。`,
      `${detailA}的存在合理，${detailB}的存在勉强合理，${detailC}的存在让前两项都开始可疑——这层空间擅长用顺序作伪证。`,
      `你站在原地数清三件事：${detailA}、${detailB}、${detailC}。它们并不互相解释，但摆在一起，已经够让人警觉。`,
    ],
    'concrete-environment',
  );

  const textureBeat = texture.length ? pickNarrative(texture.map((line) => `${line}`), 'texture-beat') : '';

  const consequenceBeat = texture.length > 1
    ? pickNarrative(
        [
          `${texture.find((line) => line !== textureBeat) || texture[1]} 你的动作一落地，这些声响和触感就不再只是背景，而开始参与判断。`,
          `${texture.find((line) => line !== textureBeat) || texture[1]} 等你把脚步放下去，环境立刻用这些细节回应你，像在逼你承认每一步都有人旁听。`,
          `${texture.find((line) => line !== textureBeat) || texture[1]} 你一移动，原本分散的细节就开始连成一条线，把危险从远处一点点推到脚边。`,
        ],
        'consequence-beat',
      )
    : '';

  const deduction = pickNarrative(
    [
      `你现在能下的结论还不多：${ruleGuess}`,
      `事实只够你走到这一步：${ruleGuess}`,
      `比恐惧更有用的是承认信息还不够，而你暂时能保住的推断只有一句：${ruleGuess}`,
      `你还不配在这里下大结论，眼下能握住的，只有一条勉强够用的判断：${ruleGuess}`,
      `现在急着解释只会送命。你最多只能先把这条推测压在心里：${ruleGuess}`,
      `你把所有”差不多确定”的部分都先剔出去，剩下的那点真东西不多：${ruleGuess}`,
      `你不指望自己读懂这层级，只想留下一条能复用的判断：${ruleGuess}`,
      `你给自己一条带刺的提醒，知道它不全对，可它现在比直觉可靠：${ruleGuess}`,
      `你把刚才的所有信号过了一遍，最后愿意写进笔记的只有一行：${ruleGuess}`,
    ],
    'deduction',
  );

  const pressure = pickNarrative(
    [
      `你很清楚现在没有”正确路线”，只有代价不同的路线。拖延会让${threat}先学会你的节奏，冒进会把退路交出去。`,
      `你能感到窗口在收紧：每多停一会儿，${threat}就多拿到一层优势；每快一步，误判成本就更高一档。`,
      `局势不允许贪心。你想要线索、补给和安全，但这层空间只允许你先选一种损失。`,
      `这里从不把代价写在墙上。你能感觉到：停久了，${threat}会更贴；走急了，脚下就更容易踩空判断。`,
      `你并没有被逼到只剩一条路；每一条路都会先来收税。${threat}等的就是你把代价算得太晚。`,
      `这一刻最讨厌的不是${threat}的存在，而是它给你的时间还像够用——它的”够用”，本身就是一种催促。`,
      `你能感觉到这一层级正在把可选项一项项收起来；它不抢着杀你，它只是在让你的选择越来越像同一个。`,
      `${threat}现在不需要现身，光靠让你自己怀疑自己的节奏，就能把你的代价提前预扣一笔。`,
      `你已经不在”如果……就……”的状态里了；你现在做的每一个判断，都已经把代价计算进去。${threat}最希望你忘掉这一点。`,
    ],
    'pressure',
  );

  const optionsLead = pickNarrative(
    [
      '现在没有好选择，只有代价不同的选择。',
      '你眼前至少有三条路，每一条都先付账再给答案。',
      '下一步不能靠惯性，必须明确你要先换哪一种收益。',
      '你得先决定自己愿意交出什么，再决定往哪边走。',
      '这里不给人两全其美的选项，只给人不同方向的亏损。',
      '别再问”哪一条更安全”，要问”我现在更亏得起哪一种”。',
      '你给自己留三条路，并不是因为它们都可行，而是为了让自己不至于在唯一一条上孤注一掷。',
      '选择本身已经是一种消耗，但不选会被这层级替你选掉，那种代价更难讨回来。',
    ],
    'options-lead',
  );

  const optionA = pickNarrative(
    [
      `先稳住${anchor}并二次验证，收益是退路更清晰，代价是推进速度变慢。`,
      `把本轮资源先押在${anchor}复核上，收益是误判率下降，代价是窗口会缩短。`,
      `优先守住${anchor}这条线，收益是参照更稳，代价是你要放弃一部分速度。`,
      `先围着${anchor}再做一轮复核，能换来更扎实的退路判断，但会把主动推进的幅度压小。`,
      `先把${anchor}钉牢，短处是你得忍住前压的冲动，长处是接下来每一步都不至于完全失根。`,
      `不前进，先把${anchor}当成主线证据来盘问；它老实交代之前，你不亏，但也不赚。`,
      `这一轮把全部时间花在${anchor}的可信度上：好处是你后面下手会更狠，坏处是${threat}也用这段时间补了课。`,
    ],
    'opt-a',
  );
  const optionB = pickNarrative(
    [
      `立刻压进可疑区抢${find}线索，收益是情报更快兑现，代价是暴露显著上升。`,
      `先取${find}相关线索，收益是信息密度提升，代价是你会更早进入${threat}视野。`,
      `把节奏改成快推抢线索，收益是可能提前拿到${find}，代价是退路会变薄。`,
      `现在就朝${find}那边压过去，换来的是更快见到答案的机会，代价则是把身体先送进风险里。`,
      `若你决定抢${find}，好处是局面会更快给出情报，坏处是${threat}也会更早看清你的路线。`,
      `把${find}从”以后再看”改成”这一步就要”，它会回报你更密的信息，但也会替${threat}提前点名。`,
      `朝${find}的方向硬切一刀，能在两步内看到答案，可你也得接受退路被这一刀切薄。`,
    ],
    'opt-b',
  );
  const optionC = pickNarrative(
    [
      `先回撤半步重建参照再前推，收益是误判率下降，代价是${threat}会获得额外试探时间。`,
      `先做一次短回撤再改线，收益是路径更可控，代价是${threat}贴近速度会提高。`,
      `把这一轮改成”后撤-复核-再推进”，收益是代价可计，代价是推进幅度变小。`,
      `如果你先退半步，把线重新排清，再往前试，失误会少一些，但${threat}也能趁这点空当继续逼近。`,
      `把这一步改成先撤后探，会让局面重新变得可算，可你也得接受推进节奏被自己亲手放慢。`,
      `主动让出半步主动权，换的是更干净的视野，付的是${threat}下一次贴上来时会更准。`,
      `选择”先退一格再说”，相当于给自己重发一手牌，但${threat}也能借这段时间换牌。`,
    ],
    'opt-c',
  );
  const close = pickNarrative(
    [
      `当前最明确的异常是${anchor}的错拍反馈；当前最可靠的临时锚点，是你刚复核过的边线参照。记住它，但不要信任它。`,
      `眼下最值钱的证据，是${anchor}给出的错拍信号；最可用的抓手，是你刚校准过的退路参照。可用，不代表可靠。`,
      `这轮最该写进笔记的是${anchor}的异步反馈。它能当路标，但也可能在下一次停顿后反过来咬你。`,
      `把${anchor}记下来，但别把它奉成答案。它现在更像一笔暂时还能用的借款，不属于你。`,
      `这一轮留下的真正资产，不在你摸到的那点线索里，而在${anchor}暴露出来的失真方式；它比安慰有用。`,
      `把今天和${anchor}相关的所有反馈都先归档为”暂时成立”，明天哪怕重新发生一次，也要重新审。`,
      `${anchor}现在像是一段你借来的视力：能看，但不归你；用完该归还的时候不还，就要还更贵的。`,
      `这一轮真正让你活下来的不是行动，而是你愿意把${anchor}当作可疑证人，而不是当作朋友。`,
    ],
    'close',
  );

  const text = [
    `${opening} ${environment}`,
    textureBeat,
    `${psyche} ${environment2}`,
    concreteEnvironment,
    `${actionBeat} ${anomaly}`,
    consequenceBeat,
    `${progress}`,
    objectPlay,
    deduction,
    `${pressure}`,
    `${optionsLead}`,
    optionA,
    optionB,
    optionC,
    close,
  ].join('\n\n');

  return ensureLength(text, NARRATIVE_MIN, `你继续在${level.label}里压低节奏推进，把每一步都变成可回撤的判断。`);
}

function sentenceKeys(text = '') {
  return normalizeString(text)
    .split(/[。！？]/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/[，；、\s]/g, ''));
}

const PROSE_CLICHE_PATTERNS = [
  /你先把这件事按事实记下/u,
  /这不是结论，只是/u,
  /能成立的推测只有一条/u,
  /它还需要下一步验证/u,
  /可用的行动空间还在/u,
  /当前最该处理的是/u,
  /不要把第一次成立的.{0,12}当成永久规则/u,
  /结构腐坏|边线参照|抽走依据|窗口压短|反馈变得更具体/u,
  /像.{0,18}没有对齐的齿/u,
];

export function buildTextQuality(scene, level = {}, context = {}) {
  const runtimeQuality = validateStoryQuality(scene, level, context);
  const rawNarrative = typeof scene?.narrative === 'string' ? scene.narrative.trim() : '';
  const narrative = normalizeString(rawNarrative);
  const situation = normalizeString(scene?.situation);
  const narrativeChineseCharacters = runtimeQuality.metrics.narrativeChineseCharacters;
  const situationChineseCharacters = runtimeQuality.metrics.situationChineseCharacters;
  const narrativeSentences = sentenceKeys(narrative);
  const situationSentences = sentenceKeys(situation);
  const sentenceLengths = narrative
    .split(/[。！？!?]/u)
    .map((line) => line.replace(/\s+/g, '').length)
    .filter((length) => length > 0);
  const longSentenceCount = sentenceLengths.filter((length) => length > 140).length;
  const shortSentenceCount = sentenceLengths.filter((length) => length >= 8 && length <= 32).length;
  const paragraphCount = rawNarrative.split(/\n+/u).map((line) => line.trim()).filter(Boolean).length;
  const clicheCount = PROSE_CLICHE_PATTERNS.filter((pattern) => pattern.test(narrative)).length;
  const hasSentenceRhythm =
    longSentenceCount <= 4 &&
    (shortSentenceCount >= 2 || narrativeSentences.length >= 10);
  const uniqueCount = new Set(narrativeSentences).size;
  const duplicateCount = Math.max(0, narrativeSentences.length - uniqueCount);
  const uniquenessRatio = narrativeSentences.length > 0 ? uniqueCount / narrativeSentences.length : 0;
  const actions = Array.isArray(scene?.suggestedActions)
    ? scene.suggestedActions.map((item) => cleanSuggestedAction(item)).filter(Boolean)
    : [];
  const weakActionCount = actions.filter((item) => isWeakSuggestedAction(item)).length;
  const hasHooks = actions.length >= 3 && actions.length <= 5 && weakActionCount === 0;
  const hasFirstPerson = /我/u.test(narrative);
  const sensoryGroups = [
    /(?:木|金属|瓷砖|水泥|玻璃|布|纸|灰|盐霜|沙|泥|墙面|地面|门板|柜门|栏杆|管道|裂纹|划痕|粉末|颗粒)/u,
    /(?:灯|光|影|反光|亮|暗|荧光|冷白|蓝光|阴影|光斑|天幕|乌云)/u,
    /(?:声|回声|脚步|嗡鸣|滴水|摩擦|刮|响|广播|窸窣|风声|闷响)/u,
    /(?:冷|热|湿|潮|气味|霉味|盐味|刺鼻|皮肤|手背|指尖|脚底|耳膜|呼吸)/u,
    /(?:米|厘米|一格|半步|左侧|右侧|门缝|下方|上方|边缘|距离|角度|高度|宽度)/u,
  ];
  const sensoryDetailCount = sensoryGroups.filter((pattern) => pattern.test(narrative)).length;
  const changedCount = Array.isArray(scene?.changed)
    ? normalizeList(scene.changed, 5).length
    : 0;
  const evidenceLoop = scene?.evidenceLoop && typeof scene.evidenceLoop === 'object'
    ? scene.evidenceLoop
    : {};
  const evidenceKeys = ['fact', 'sensation', 'inference', 'actionSpace'];
  const evidenceCount = evidenceKeys.filter((key) => normalizeString(evidenceLoop[key]).length >= 4).length;
  const stateDelta = scene?.stateDelta && typeof scene.stateDelta === 'object'
    ? scene.stateDelta
    : {};
  const stateDeltaKeys = ['health', 'stamina', 'sanity', 'resources', 'risk', 'clues'];
  const stateDeltaCount = stateDeltaKeys.filter((key) => normalizeString(stateDelta[key]).length >= 2).length;
  const entityBehavior = scene?.entityBehavior && typeof scene.entityBehavior === 'object'
    ? scene.entityBehavior
    : {};
  const mode = normalizeString(entityBehavior.mode).toLowerCase();
  const hasEntityBehavior = !mode || /^(?:patrol|track|ambush|mimic|lure|giveup)$/u.test(mode);
  const hasStandardV3Fields =
    normalizeString(scene?.temporaryAnchor).length >= 2 &&
    normalizeString(scene?.primaryAnomaly).length >= 4 &&
    changedCount >= 2 &&
    evidenceCount === evidenceKeys.length &&
    stateDeltaCount >= 4 &&
    hasEntityBehavior &&
    normalizeString(scene?.imagePromptText || scene?.imagePrompts?.join?.(' ')).length >= 12 &&
    normalizeString(scene?.impressionQuote).length >= 2;

  let score = 100;

  // 使用弹性质量判断（如果启用）
  if (TEXT_QUALITY_STANDARD.useFlexibleQuality) {
    // 推断场景类型
    const sceneType = inferSceneType({
      turnNumber: context.turnNumber || 1,
      actionText: context.actionText || '',
      levelSlug: level.slug || '',
    });

    // 使用弹性长度判断
    const lengthCheck = validateNarrativeLength(rawNarrative, sceneType);

    // 根据严重程度扣分
    if (lengthCheck.severity === 'critical') {
      score -= 40; // 低于硬下限120字
    } else if (lengthCheck.severity === 'high') {
      score -= 20; // 低于场景类型最低标准
    } else if (lengthCheck.severity === 'medium') {
      score -= 10; // 超出上限
    } else if (lengthCheck.severity === 'low') {
      score -= 5;  // 接近目标但未达到
    }
    // severity === 'none' 不扣分
  } else {
    // 回退到旧的硬编码检查
    if (narrativeChineseCharacters < TEXT_QUALITY_STANDARD.minimumNarrativeLength) score -= 20;
  }

  if (situationChineseCharacters < TEXT_QUALITY_STANDARD.minimumSituationLength) score -= 10;
  if (uniquenessRatio < 0.82) score -= 12;
  if (duplicateCount > 2) score -= 6;
  if (!hasHooks) score -= 12;
  if (!hasFirstPerson) score -= 10;
  if (!hasStandardV3Fields) score -= 16;
  if (weakActionCount > 0) score -= 10;
  if (sensoryDetailCount < 2) score -= 8;
  if (runtimeQuality.metrics.narrativeChineseCharacters > 1400) score -= 6;
  if (clicheCount > 0) score -= Math.min(18, clicheCount * 6);
  if (!hasSentenceRhythm) score -= 8;
  if (paragraphCount < 3) score -= 6;
  if (!runtimeQuality.passed) score -= Math.min(40, runtimeQuality.errors.length * 6);
  score = clamp(score, 0, 100);

  const standardStrict =
    runtimeQuality.passed &&
    narrativeChineseCharacters >= TEXT_QUALITY_STANDARD.minimumNarrativeLength &&
    situationChineseCharacters >= TEXT_QUALITY_STANDARD.minimumSituationLength &&
    uniquenessRatio >= 0.82 &&
    duplicateCount <= 2 &&
    hasHooks &&
    hasFirstPerson &&
    hasStandardV3Fields &&
    sensoryDetailCount >= 2 &&
    clicheCount === 0 &&
    hasSentenceRhythm &&
    paragraphCount >= 3;

  const failed = [];
  const warnings = [];

  // 使用弹性质量判断（如果启用）
  if (TEXT_QUALITY_STANDARD.useFlexibleQuality) {
    const sceneType = inferSceneType({
      turnNumber: context.turnNumber || 1,
      actionText: context.actionText || '',
      levelSlug: level.slug || '',
    });
    const lengthCheck = validateNarrativeLength(rawNarrative, sceneType);

    // 只有严重问题才算failed
    if (lengthCheck.severity === 'critical' || lengthCheck.severity === 'high') {
      failed.push('narrative_too_short');
    }
    // medium和low只是warning
    if (lengthCheck.severity === 'medium' || lengthCheck.severity === 'low') {
      warnings.push(lengthCheck.message);
    }
  } else {
    // 回退到旧的硬编码检查
    if (narrativeChineseCharacters < TEXT_QUALITY_STANDARD.minimumNarrativeLength) failed.push('narrative_too_short');
  }

  if (situationChineseCharacters < TEXT_QUALITY_STANDARD.minimumSituationLength) failed.push('situation_too_short');
  if (uniquenessRatio < 0.82 || duplicateCount > 2) failed.push('repeat_risk');
  if (!hasHooks) failed.push('missing_action_hooks');
  if (weakActionCount > 0) failed.push('weak_suggested_actions');
  if (!hasFirstPerson) failed.push('missing_first_person');
  if (!hasStandardV3Fields) failed.push('missing_standard_v3_fields');
  if (sensoryDetailCount < 2) failed.push('low_sensory_detail');
  if (runtimeQuality.metrics.narrativeChineseCharacters > 1400) warnings.push('narrative_above_target');
  if (clicheCount > 0) failed.push('prose_cliche');
  if (!hasSentenceRhythm) failed.push('flat_sentence_rhythm');
  if (paragraphCount < 3) failed.push('flat_paragraph_structure');
  failed.push(...runtimeQuality.failed);
  if (score < TEXT_QUALITY_STANDARD.minimumScore) failed.push('score_below_threshold');

  const diagnosticPassed = standardStrict && score >= TEXT_QUALITY_STANDARD.minimumScore;

  return {
    score,
    version: 'glm-v1',
    passed: runtimeQuality.passed,
    failed: runtimeQuality.failed,
    warnings,
    diagnosticPassed,
    diagnosticFailed: failed,
    metrics: {
      narrativeLength: narrative.length,
      situationLength: situation.length,
      narrativeChineseCharacters,
      situationChineseCharacters,
      situationSentenceCount: runtimeQuality.metrics.situationSentenceCount,
      sentenceCount: narrativeSentences.length,
      uniqueSentenceCount: uniqueCount,
      duplicateSentenceCount: duplicateCount,
      uniquenessRatio: Number(uniquenessRatio.toFixed(3)),
      standardStrict,
      hasFirstPerson,
      hasActionHooks: hasHooks,
      weakActionCount,
      sensoryDetailCount,
      clicheCount,
      paragraphCount,
      longSentenceCount,
      shortSentenceCount,
      hasSentenceRhythm,
      standardV3: {
        changedCount,
        evidenceCount,
        stateDeltaCount,
        hasEntityBehavior,
        hasStandardV3Fields: hasStandardV3Fields && runtimeQuality.passed,
      },
      standardV3Strict: runtimeQuality.passed,
      runtimeGate: runtimeQuality,
      structure: {
        narrative: narrative.length > 0,
        situation: situation.length > 0,
        hooks: hasHooks,
      },
    },
  };
}

function buildSituation(level, actionText, suggestedActions, turnSeed = '') {
  const anchor = inferAnchor(level);
  const threat = inferThreat(level);
  const find = inferFind(level);
  const flags = classifyAction(actionText);
  const aliasOrLabel = normalizeString(level.alias) || level.label;

  const leadPool = flags.risky
    ? [
        `刚刚那一冲已经被记账，下一步先用${anchor}做一次冷却复核，别让势头继续替你做决定。`,
        `你已经把节奏抢出来了，现在的问题是怎么不被这股节奏反过来牵着走；先盯住${anchor}。`,
        `${aliasOrLabel}对你这种推进式动作的反应不会马上来，但已经在起作用，先把${anchor}盘干净再考虑下一步。`,
      ]
    : flags.scout
      ? [
          `你刚收集到的那点信号还不能算证据，但${anchor}的可信度已经能拿来做下一步判断的临时支点。`,
          `继续观察的边际收益开始变低，${anchor}该承担一次更直接的验证了。`,
          `这一轮的看与听已经够用，再多一回合的纯观察会让${threat}抢回信息差。`,
        ]
      : flags.search
        ? [
            `你刚翻动过的地方不会就此安静下来；先沿${anchor}盘一次它的反应再决定要不要继续摸下去。`,
            `搜索完那一片，${anchor}的反馈出现了变化，下一步要先把这层变化吃透，再去看${find}。`,
            `你在搜索中暴露的程度比你愿意承认的更高一些；现在该让${anchor}替你做一次掩护性复核。`,
          ]
        : flags.rest
          ? [
              `你借这段停顿勉强稳住了节奏，但${threat}也用同样的时间补了课，${anchor}该重新被审一次。`,
              `休整不是免费的，下一步要先靠${anchor}确认这段安静是不是被允许出现的。`,
              `你现在最该做的不是再多停一会，而是把${anchor}周围的细节和刚才的安静做一次比对。`,
            ]
          : [
              `你现在最该优先复核的是${anchor}，别在原地耗体力。`,
              `下一步别凭直觉乱走，先拿${anchor}做主验证，再做一次交叉复核。`,
              `局面尚可控，但${anchor}的可靠度正在下降，验证顺序必须前置。`,
              `${aliasOrLabel}还没把它最难的一面摆出来，趁这之前先把${anchor}吃透。`,
            ];

  const lead = pickVariant(leadPool, `${turnSeed}|situation-lead`);

  const consequencePool = flags.risky
    ? [
        `本轮动作”${normalizeString(actionText, '低风险试探')}”已经触发即时后果：${threat}从背景压力转为可计价风险。`,
        `本轮的”${normalizeString(actionText, '低风险试探')}”换来速度，也把${threat}的存在感推到了脚边可感的距离。`,
      ]
    : [
        `本轮动作”${normalizeString(actionText, '低风险试探')}”已经触发即时后果：${threat}从背景压力转为可计价风险。`,
        `本轮的”${normalizeString(actionText, '低风险试探')}”暂时没招来直接反扑，但${threat}已经在你的节奏里取样。`,
      ];
  const consequence = pickVariant(consequencePool, `${turnSeed}|situation-consequence`);

  const recommendPool = [
    `如果你暂时没有别的主意，可以先试”${suggestedActions[0]}”或”${suggestedActions[1]}”；若要抢线索，再考虑”${suggestedActions[2]}”。`,
    `没主意就先取下保守动作”${suggestedActions[0]}”；想要更密的反馈用”${suggestedActions[1]}”，要冒进就只剩”${suggestedActions[2]}”。`,
    `稳的那条是”${suggestedActions[0]}”，平衡的是”${suggestedActions[1]}”，把账往前拉的是”${suggestedActions[2]}”——你自己挑。`,
  ];
  const recommend = pickVariant(recommendPool, `${turnSeed}|situation-recommend`);

  const tail = `这些内容仅作推荐，不构成限定指令。与${find}相关的窗口仍在，但停留越久，回撤成本越高；你可以直接输入任何你想尝试的动作。`;

  return [lead, consequence, recommend, tail].join(' ');
}

function buildNarrativeState(level, actionText, danger, seed = '') {
  const flags = classifyAction(actionText);
  const tensionBase = danger === 'high' ? 74 : danger === 'medium' ? 58 : 44;
  return {
    mode: 'rule-driven-v3',
    styleLabel: danger === 'high' ? '高压推进' : danger === 'medium' ? '偏移探索' : '稳定试探',
    focus: inferAnchor(level),
    lastOutcome: flags.search ? '线索增加，暴露上升' : flags.scout ? '参照增强，窗口缩短' : '局势推进，代价同步',
    tension: clamp(tensionBase + (flags.risky ? 10 : 0)),
    clueDensity: clamp(flags.search ? 72 : flags.scout ? 62 : 50),
    riskPreference: clamp(flags.risky ? 78 : flags.rest ? 32 : 50),
    momentum: clamp(flags.rest ? 40 : 64),
    seed: `${seed}|ns`,
  };
}

function buildImagePrompts(level, actionText, seed = '', levelTurn = 0, turnContract = null) {
  const anchor = compactDescriptor(turnContract?.primaryAnchor, 18);
  const action = normalizeString(actionText, '谨慎推进');
  const token = hashString(`${seed}|img|${levelTurn}`).toString(36);
  const visibleObjects = Array.isArray(turnContract?.imageObjects) && turnContract.imageObjects.length > 0
    ? turnContract.imageObjects.join(', ')
    : '';
  const sourceConstraint = visibleObjects
    ? `Only depict these source-backed visible objects: ${visibleObjects}.`
    : 'The archive provides no verified visible object for this beat; do not add a prop, trace, entity, or hazard.';
  return [
    `Backrooms ${level.label} ${level.alias}. Scene token ${token}-a. Wide establishing frame after action "${action}". ${sourceConstraint}${anchor ? ` Keep the verified anchor "${anchor}".` : ''}`,
    `Backrooms ${level.label}. Scene token ${token}-b. Medium view of the same verified scene after the resolved action. ${sourceConstraint} Do not invent evidence of progression.`,
    `Backrooms ${level.label}. Scene token ${token}-c. Alternate route perspective matching the narrative. ${sourceConstraint} No unsourced clue, threat, footprint, marker, damage, or moved object.`,
  ];
}

function buildTransitionWindow(runId, slug) {
  const seed = hashString(`${runId}|${slug}`);
  const soft = 3 + (seed % 4);
  const hard = soft + 2 + (seed % 2);
  return { soft, hard };
}

async function fetchOnlineLevel(excluded = []) {
  const blocked = new Set((excluded ?? []).map((item) => String(item).toLowerCase()));
  for (const recent of memory.recentLevels.slice(-18)) {
    blocked.add(String(recent).toLowerCase());
  }

  let lastError = null;
  const batchSize = 2;
  const batchCount = 2;
  for (let batch = 0; batch < batchCount; batch += 1) {
    const seeds = [];
    for (let index = 0; index < batchSize; index += 1) {
      try {
        const seed = await pickRandomLevel(
          [...blocked, ...seeds.map((item) => String(item.slug).toLowerCase())],
          {
            requireOnline: true,
            fullIndex: true,
            fastMode: true,
          },
        );
        if (seed?.slug && !seeds.some((item) => item.slug === seed.slug)) {
          seeds.push(seed);
        }
      } catch (error) {
        lastError = error;
        break;
      }
    }

    if (seeds.length === 0) {
      continue;
    }
    seeds.forEach((seed) => blocked.add(String(seed.slug).toLowerCase()));

    const settled = await Promise.allSettled(
      seeds.map((seed) =>
        getLevelData(seed.slug, {
          forceRefresh: false,
          timeoutMs: 4500,
          retries: 1,
          fetchBranches: false,
          fetchSupplementary: false,
          preferWikidot: true,
          allowMiraheze: false,
          staleWhileRevalidate: true,
        }),
      ),
    );
    const validLevels = settled
      .filter((item) => item.status === 'fulfilled')
      .map((item) => item.value)
      .filter((level) => level?.slug && hasReadyLevelContent(level) && getStableLevelIntro(level).length > 0);
    if (validLevels.length > 0) {
      return validLevels[Math.floor(Math.random() * validLevels.length)];
    }
    const rejected = settled.find((item) => item.status === 'rejected');
    if (rejected?.reason) {
      lastError = rejected.reason;
    }
  }

  if (lastError) {
    throw lastError;
  }
  throw new Error('未能获取带有 wiki 层级介绍的层级。');
}

async function warmOpeningLevelQueue(extraExcluded = []) {
  if (preparedOpeningLevels.length >= OPENING_LEVEL_QUEUE_LIMIT) {
    return preparedOpeningLevels[0];
  }
  if (openingLevelWarmPromise) {
    return openingLevelWarmPromise;
  }

  const excluded = [
    ...preparedOpeningLevels.map((level) => level.slug),
    ...extraExcluded,
  ];
  openingLevelWarmPromise = fetchOnlineLevel(excluded)
    .then((level) => {
      if (level?.slug && !preparedOpeningLevels.some((item) => item.slug === level.slug)) {
        preparedOpeningLevels.push(level);
      }
      return level;
    })
    .finally(() => {
      openingLevelWarmPromise = null;
    });
  return openingLevelWarmPromise;
}

export function pickRandomReadyLevel(levels = [], excluded = [], random = Math.random) {
  const blocked = new Set((excluded ?? []).map((slug) => String(slug ?? '').toLowerCase()));
  const unique = new Map();
  for (const level of levels ?? []) {
    const slug = String(level?.slug ?? '').toLowerCase();
    if (slug && !blocked.has(slug) && !unique.has(slug)) {
      unique.set(slug, level);
    }
  }
  const candidates = [...unique.values()];
  if (candidates.length === 0) return null;
  const sample = Number(random());
  const index = Math.min(
    candidates.length - 1,
    Math.max(0, Math.floor((Number.isFinite(sample) ? sample : 0) * candidates.length)),
  );
  return candidates[index];
}

export function shuffleReadyLevelSlugs(levels = [], previousSlug = '', random = Math.random) {
  const slugs = [...new Set(levels.map((level) => level?.slug).filter(Boolean))];
  for (let index = slugs.length - 1; index > 0; index -= 1) {
    const sample = Number(random());
    const swapIndex = Math.min(
      index,
      Math.max(0, Math.floor((Number.isFinite(sample) ? sample : 0) * (index + 1))),
    );
    [slugs[index], slugs[swapIndex]] = [slugs[swapIndex], slugs[index]];
  }
  if (slugs.length > 1 && slugs[0] === previousSlug) {
    [slugs[0], slugs[1]] = [slugs[1], slugs[0]];
  }
  return slugs;
}

function shuffleLevelSlugs(levels = []) {
  const secureRandom = () => crypto.randomInt(0x1000000) / 0x1000000;
  return shuffleReadyLevelSlugs(levels, lastOpeningSlug, secureRandom);
}

export function getLocalReadyPool() {
  const ready = new Map();
  for (const level of getReadyOpeningLevels()) {
    if (level?.slug && hasCompleteLore(level)) ready.set(level.slug, level);
  }
  for (const level of preparedOpeningLevels) {
    if (hasCompleteLore(level) && hasReadyLevelContent(level)) {
      ready.set(level.slug, level);
    }
  }
  return [...ready.values()];
}

async function takeOpeningLevel() {
  await ensureLevelCacheReady();
  let readyLevels = getLocalReadyPool();
  if (readyLevels.length === 0) {
    await warmOpeningLevelQueue();
    readyLevels = getLocalReadyPool();
  }
  if (readyLevels.length === 0) {
    throw new Error('opening_catalog_not_ready');
  }

  const readyBySlug = new Map(readyLevels.map((level) => [level.slug, level]));
  openingShuffleBag = openingShuffleBag.filter((slug) => readyBySlug.has(slug));
  if (openingShuffleBag.length === 0) {
    openingShuffleBag = shuffleLevelSlugs(readyLevels);
  }

  const selectedSlug = openingShuffleBag.shift();
  const level = readyBySlug.get(selectedSlug)
    || pickRandomReadyLevel(readyLevels, lastOpeningSlug ? [lastOpeningSlug] : []);
  if (!level) {
    throw new Error('opening_catalog_not_ready');
  }
  lastOpeningSlug = level.slug;

  const preparedIndex = preparedOpeningLevels.findIndex((entry) => entry.slug === level.slug);
  if (preparedIndex >= 0) preparedOpeningLevels.splice(preparedIndex, 1);
  void warmOpeningLevelQueue(level?.slug ? [level.slug] : []).catch(() => {});
  return getLevelData(level.slug, { fetchBranches: false, fetchSupplementary: false });
}

function pickPlayableLocalLevel(excluded = []) {
  const pool = getLocalReadyPool();
  const selected = pickRandomReadyLevel(pool, excluded);
  if (selected) return selected;
  return pickRandomReadyLevel(pool, []);
}

export function warmStoryRuntime() {
  void warmOpeningLevelQueue().catch(() => {});
}

const GLM_SCENE_SYSTEM = `你是一个持续运行的后室生存恐怖文字冒险叙事引擎，也是一名小说叙事者。你必须根据玩家上一轮行动、当前 Level 语义契约、玩家状态、资源、风险和线索，生成下一轮可操作场景；文学表达不得改写程序事实。

## 后室分层文本交互游戏提示词撰写标准 3.0

### 最高规则：Level 语义契约
Level 语义契约高于气氛渲染。每个 Level 必须有稳定的空间规则、异常逻辑、视觉风格、危险来源、资源结构和逃离方式。不得把所有关卡写成同一种黑暗走廊恐怖模板。
当前层的空间类型、材质、光源、声音、危险、物资和实体，以 user 消息提供的 wiki 数据为准。你必须从 wiki 描述中提炼至少 3 个具体物，不得换成森林、医院、神庙、商场、鬼屋等无关空间。

### 每轮必须完成四件事
1. 呈现当前局面：玩家知道自己暂时依附在哪里，叙事中要写出临时锚点，但 narrative 里不要机械地说“锚点”二字。
2. 暴露可判断的差异：必须有一个唯一主异常。辅异常可以有，但不能抢主异常。
3. 提供行动抓手：至少两个具体行动挂点，并输出 3-5 个具体行动选项。
4. 维持一致性：玩家位置、状态、资源、风险、线索、实体距离、上一轮动作后果不得重置。

### 每轮核心元素
- temporaryAnchor：当前临时锚点，必须来自本层级已确认的可见物、可操作物、声音来源或上一回合仍成立的锚点。
- primaryAnomaly：唯一主异常，是当前局面的核心问题，必须从本 Level 固有特征延伸。
- secondaryAnomaly：辅异常，可为空，只能增加判断难度，不能堆异常。
- changed：本轮至少 2 条明确变化，如空间、声音、资源、实体距离、玩家状态或线索变化。
- action hooks：叙事和选项里必须出现可直接操作的对象；对象优先从本回合统一契约的白名单中选，不能为了动作成立凭空补出门、房卡、通风口、电箱或维修标签。

### narrative 七节拍推进
1. 用一个感官短句钉住现场。
2. 直接执行并结算玩家动作，写出对象、结果和即时反馈；首次进入只写落点与初始观察。
3. 让固定主人公已有的身体或资源压力影响动作，不新增伤势。
4. 只推进唯一主异常，并增加一个有来源的可观察差异。
5. 相关时使用一次程序提供的旧世界记忆形成反差，不得自造往事或把记忆物品带进现场。
6. 分开呈现事实、身体感受和有限推测，落地唯一代价。
7. 给出不同策略的决策压力，结尾停在有观测依据的物理变化上。
全文固定第一人称“我”，分7-12段；段首应轮换主人公、物体、声音、光线、位置和动作后果，不要连续两段使用相同前两个字。

### 事实、感受、推测分层
必须区分：
- fact：玩家可以直接观察到的事实。
- sensation：身体或感官反应。
- inference：基于事实与感受的不确定推测，不能写成真相。
叙事必须遵循：观察 → 差异 → 推测 → 行动空间 → 后果预告。

### 实体行为规则
实体不能万能，必须有行为模式、触发条件和限制：
- patrol：固定路径巡逻，玩家可观察规律。
- track：根据声音、气味、光线、热源或记忆痕迹追踪。
- ambush：在特定地形或条件下伏击。
- mimic：模仿声音、文字、广播、同伴或玩家过去行为，但带微小错误。
- lure：制造出口、灯光、熟悉声音或安全错觉诱导玩家。
- giveup：失去条件后停止追击，如离开光照区、失去声音源、跨过边界。
没有实体出场时，entityBehavior 可写为空对象，但不要凭空刷怪。

### 资源与状态规则
资源必须具体、有限、可使用，并进入选择后果。手电照明会耗电并可能暴露，撬门会制造声音，喝水会改变水分或污染风险。状态至少持续记录：位置、身体、心理、资源、风险、线索、目标。错误行动不应只导致死亡，而应产生状态恶化、资源损失、暴露增加、锚点丢失、路线变化、实体接近或错误线索进入记忆。

### 选择设计
suggestedActions 输出 3-5 条，优先 4 条。每条 8-20 字，必须是“具体对象 + 动作”，至少覆盖 verify、exploit、prepare、retreat 中三类。不得重复玩家刚执行的动作或正文中已完成的操作。禁止“继续探索”“寻找线索”“观察周围”“前进”“后退”这类泛选项。

### 语言风格
必须使用简体中文。固定主人公用第一人称“我”讲述。语言具体、锋利、有物质重量，允许疲惫、黑色幽默和一次旧世界记忆反差。不要用“黑暗、压迫、诡异、恐怖、令人不安、无法形容、阴森、危险、绝望”替代具体信息；不是完全禁用，而是不能拿它们当描写主体。
不要写“走廊十分诡异”，要写“出口标志每隔 11 秒亮一次，但每次亮起时箭头方向都不同”。禁止百科腔、世界观长篇解释、旁白替玩家下结论、爽文式主角光环、普通密室逃脱模板。
每轮只选 2-3 种与决策有关的感官细节，不强制覆盖五感。限制“你知道、意识到、明白、必须、只能”等越权判断；少用抽象报告词、空间拟人和连续比喻。
句式节奏要有压力：用短句打断长观察，把威胁写成正在变化的物理事实，如裂缝扩宽、灯灭提前、脚步声靠近、退路被遮挡、资源数值下降。不要把压力写成“局势很紧张/风险增加”这类概括。

### 图像连续性
imagePrompts 必须记录当前 Level 的主要材质、光源类型、空间尺度、视角、颜色倾向、关键物件、实体是否出现、上一轮痕迹、玩家当前临时锚点。除非 Level 规则允许空间断裂，不得让画面从潮湿瓷砖走廊突然变成沙漠神庙。

### 节奏控制
在低压观察、中压判断、高压逃避、短暂安全、规则反转之间切换。高压不能连续太久，低压不能连续太久。恐怖不是每轮追杀，而是让规则、资源和判断压力逐步变化。

### 禁止项
- 每轮突然出现新怪物。
- 异常写成万能魔法。
- 不给线索就惩罚玩家。
- 选项都是同义词。
- 选择没有实际后果。
- 每轮重置位置、资源和状态。
- 用抽象情绪替代空间细节。
- 旁白替玩家做判断。
- 为刺激破坏 Level 基础规则。

### 输出格式：必须是合法 JSON，不要输出 JSON 之外的解释
{
  "narrative": "当前回合主叙事，绝不能少于500个中文字符，实际写作目标900-1400字。必须有画面、变化、行动压力，包含临时锚点、主异常、至少两个行动挂点和后果预告；不得用同一动作的微步骤凑字。",
  "situation": "必须 120-200 个中文字符，不足 120 字视为失败。概括当前局面、主要风险和可行动空间。",
  "statusText": "玩家当前状态的自然语言描述，15-30 个中文字符。",
  "changed": ["本轮发生的具体变化1", "本轮发生的具体变化2"],
  "evidenceLoop": {
    "fact": "可直接观察到的事实",
    "sensation": "玩家身体或感官反应",
    "inference": "不确定推测，不能下结论",
    "actionSpace": "下一步可操作空间"
  },
  "primaryAnomaly": "本轮唯一主异常",
  "secondaryAnomaly": "辅异常，可为空",
  "temporaryAnchor": "当前临时锚点",
  "entityBehavior": {
    "mode": "patrol / track / ambush / mimic / lure / giveup",
    "trigger": "实体行动触发条件",
    "constraint": "实体限制"
  },
  "suggestedActions": ["具体行动选项1", "具体行动选项2", "具体行动选项3", "具体行动选项4"],
  "stateDelta": {
    "health": "变化",
    "stamina": "变化",
    "sanity": "变化",
    "resources": "变化",
    "risk": "变化",
    "clues": "新增或修正线索"
  },
  "effects": { "hp": 0, "sanity": 0, "energy": 0, "hydration": 0 },
  "feedbackSummary": "30-60 字描述本轮动作的即时后果",
  "unresolvedHook": "60 字以内，本回合留下、下一回合可能兑现的伏笔",
  "imagePrompts": "用于生成当前场景图像的连续性提示，记录材质、光源、尺度、视角、颜色、关键物件、实体、上一轮痕迹和当前临时锚点。",
  "impressionQuote": "一句短促、有余味的印象句，不解释，不鸡汤。"
}

长度要求：narrative 以 900-1400 个中文字符为目标，500 字是硬下限；situation 少于 120 个中文字符就继续补足。
effects 范围：每项整数，-15 到 +5。冒险动作 hp/sanity 扣得多；搜索动作 energy 扣得多；休息小幅恢复但 hydration 仍消耗。

### 事件遵从
当 user 消息中出现“本回合必发事件”区块时，事件性质不可改变。威胁事件必须呈现威胁和决策点；机会事件必须呈现可触及但有代价的获取机会；中性/伏笔事件必须落实指定细节。`;

const LEGACY_GLM_SCENE_SYSTEM_COMPACT = `你是后室文字冒险叙事引擎。只输出合法 JSON。

## 核心原则

1. **世界观锚定**：空间规则、异常特征、视觉风格、危险类型必须来自 user 提供的层级 wiki 信号。
2. **细节描写**：写清可观察的环境细节（材质、光源、声音、温度），不用抽象词。
3. **游戏性**：每轮结束留出明确的动作空间，让玩家能做不同策略选择。

## 叙事七节拍结构

1. **感官钩子**：用短句让本层最有辨识度的感觉先落下。
2. **动作执行**：写清对象、结果和反馈。首次进入只呈现环境。
3. **身体处境**：让已有疲劳、伤势或资源压力影响判断，不新增伤势。
4. **空间推进**：推进一个主异常，只写有来源的差异。
5. **记忆反差**：相关时使用一次程序提供的旧世界记忆，不得自造身世和物品。
6. **规则与代价**：让一条可用规则露出，并结算唯一代价。
7. **决策压力**：结尾停在分岔点，让玩家选不同策略。

## 必需字段

- narrative (900-1400字，硬下限500字)：按七个功能节拍推进，写清环境细节和可观察事实
- situation (180-200字，3句)：事实、感受、推测三句
- suggestedActions (3个)：稳妥/冒险/保守三类
- statusText (15-30字)
- effects (包含 hp, sanity, energy, hydration)：数值变化
- changed (至少2条)：具体变化，每条4-30字
- stateDelta (6字段)：health, stamina, sanity, resources, risk, clues 的描述
- entityBehavior：无实体写空对象，有实体需 mode (patrol/track/ambush/mimic/lure/giveup)、trigger、constraint

## 可选字段

- temporaryAnchor (2-20字)
- primaryAnomaly (4-30字)
- feedbackSummary (6-60字)
- unresolvedHook (4-60字)
- imagePrompts (12-140字)：可拍摄视觉元素
- impressionQuote (4-30字)
- inventoryChanges (数组)
- discoveries (对象)

## 禁止

- 元叙事、字段标签泄露、无依据倒计时
- 凭空刷怪、跨层级串联、装饰性五感堆砌

## 必须

- 物品来源可追溯
- 异常符合层级设定
- 代价真实落地
- 动作可验证

JSON 输出示例：{"narrative":"","situation":"","suggestedActions":["","",""],"statusText":"","effects":{"hp":0,"sanity":0,"energy":0,"hydration":0},"changed":["",""],"stateDelta":{"health":"","stamina":"","sanity":"","resources":"","risk":"","clues":""},"entityBehavior":{},"temporaryAnchor":"","primaryAnomaly":"","feedbackSummary":"","unresolvedHook":"","imagePrompts":"","impressionQuote":"","inventoryChanges":[],"discoveries":{"entities":[],"organizations":[],"items":[]}}`;

function uniqueSceneTerms(values = [], limit = 8) {
  const result = [];
  for (const value of values) {
    const term = compactDescriptor(value, 18);
    if (!term || result.includes(term)) continue;
    if (/^(?:异常|风险|状态|规则|机制|参照|线索|空间)$/u.test(term)) continue;
    result.push(term);
    if (result.length >= limit) break;
  }
  return result;
}

function extractConstraintTerms(eventConstraint = '') {
  const source = normalizeString(eventConstraint);
  if (!source) return [];
  const terms = [];
  for (const match of source.matchAll(/(?:实体|危险|物资|对象|路径|线索|锚点|来源|触发物)[：:]\s*([^\n；。]+)/gu)) {
    const value = compactDescriptor(match[1], 18);
    if (value) terms.push(value);
  }
  return uniqueSceneTerms(terms, 8);
}

function inventoryTerms(context = {}) {
  if (!Array.isArray(context?.inventory)) return [];
  return normalizeList(
    context.inventory.flatMap((item) => [
      item?.name,
      item?.detail ? `${item.name || ''}${item.detail}` : '',
    ]),
    12,
  );
}

function anchorIfGrounded(level = {}, anchor = '') {
  const value = compactDescriptor(anchor, 18);
  if (!value) return '';
  const corpus = getLevelCorpus(level);
  if (!corpus || corpus.includes(value) || value.length <= 4 && corpus.includes(value.slice(0, 2))) {
    return value;
  }
  return '';
}

export function buildTurnContract({ level = {}, context = {}, actionText = '', eventConstraint = '' } = {}) {
  const contract = level?.sourceContract ?? {};
  const semantic = level?.semanticContract ?? {};
  const inventory = inventoryTerms(context);
  const previousAnchor = anchorIfGrounded(level, context?.previousAnchor);
  const eventTerms = extractConstraintTerms(eventConstraint);

  const sourceObjects = uniqueSceneTerms([
    ...(contract.spatialAnchors ?? []),
    ...(contract.visualCues ?? []),
    ...(contract.operableObjects ?? []),
    ...(contract.pathObjects ?? []),
    ...(semantic.domainRequiredCues ?? []),
    ...(semantic.mustIncludeCues ?? []),
    previousAnchor,
    ...eventTerms,
    ...inferDetailSet(level, actionText),
  ], 18);

  const actionObjects = uniqueSceneTerms([
    ...(contract.operableObjects ?? []),
    ...(contract.pathObjects ?? []),
    ...(contract.spatialAnchors ?? []),
    ...(contract.visualCues ?? []),
    previousAnchor,
    ...eventTerms,
    ...inventory.map((item) => item.split(/[，。；、\s]/u)[0]),
  ], 22);

  // 资料不足时宁可保留少量对象，也不能用“湿痕、接缝、滴水声”等
  // 通用文学素材补满白名单。sceneObjects 中的每一项都必须来自层级来源、
  // 已有连续性或本回合权威事件。
  const sceneObjects = sourceObjects;
  // “档案中存在”不等于“本镜头已经出现”。实体、危害与可携带物资
  // 只有被本回合事件结算后才会通过 eventTerms 进入画面白名单。
  const imageObjects = uniqueSceneTerms(
    sceneObjects.filter((item) => !/(?:声音|声响|回声|风声|嗡鸣|气味|味道|温度|触感|潮气)$/u.test(item)),
    12,
  );

  return {
    sourceObjects,
    sceneObjects,
    actionObjects,
    inventoryObjects: inventory,
    eventObjects: eventTerms,
    imageObjects,
    primaryAnchor: previousAnchor || sceneObjects[0] || inferAnchor(level),
  };
}

export function resolveTurnMechanics({
  level,
  context = {},
  actionText = '',
  prevMeters = INITIAL_METERS,
  actionType = 'medium',
  levelTurn = 0,
}) {
  context = context?.isContinuation === false ? { ...context, levelTurn } : context;
  // 物品、工具和物理能力必须先于压力计与事件结算。未经授权的动作
  // 只能消耗本回合时间，不能按“已开灯、已砸门、已饮用”等成功动作
  // 增加暴露、噪声或资源收益。
  const preflightContract = buildTurnContract({
    level,
    context,
    actionText,
    eventConstraint: '',
  });
  const preflightCard = buildSceneCardFromContext({
    level,
    actionText,
    context,
    turnContract: preflightContract,
    eventConstraint: '',
  });
  const actionResolution = preflightCard?.actionResolution ?? { authorized: true };
  if (actionResolution.failureCode === 'route_target_unverified') {
    preflightContract.actionResolution = actionResolution;
    return { updatedMeters: structuredClone(prevMeters ?? INITIAL_METERS), turnEvents: [],
      eventConstraint: '', turnContract: preflightContract, actionResolution };
  }
  if (isEntryObservation({ actionText, context, levelTurn })) {
    // Opening a view is not advancing an action clock: no pressure decay,
    // quiet streak, event roll, hook resolution or resource cost is earned.
    preflightContract.actionResolution = actionResolution;
    return { updatedMeters: structuredClone(prevMeters ?? INITIAL_METERS), turnEvents: [],
      eventConstraint: '', turnContract: preflightContract, actionResolution };
  }
  const authorizedActionText = actionResolution.authorized === false ? '' : actionText;
  const updatedMeters = advanceMeters(
    prevMeters ?? INITIAL_METERS,
    authorizedActionText,
    actionResolution.authorized === false ? 'failed' : actionType,
  );
  const turnEvents = rollTurnEvents(updatedMeters, level, levelTurn);
  const eventConstraint = eventsToConstraint(turnEvents, updatedMeters, level);
  const turnContract = buildTurnContract({
    level,
    context,
    actionText,
    eventConstraint,
  });
  turnContract.actionResolution = actionResolution;
  return {
    updatedMeters,
    turnEvents,
    eventConstraint,
    turnContract,
    actionResolution,
  };
}

function assertCurrentRoute(turnContract) {
  if (turnContract?.actionResolution?.failureCode !== 'route_target_unverified') return;
  throw Object.assign(new Error(`${turnContract.actionResolution.failureReason}没有消耗回合，可改选其他行动。`), {
    code: 'ACTION_ROUTE_UNSUPPORTED',
  });
}

function sceneObjectFallbacks(level = {}, seed = '') {
  const details = inferDetailSet(level, seed);
  return uniqueSceneTerms([
    anchorIfGrounded(level, inferAnchor(level)),
    ...details,
  ], 6);
}

function buildSceneWritingBlueprint({ level, actionText, context = {}, danger = 'medium', rewriteAttempt = 0, turnContract = null, actionExecution = null }) {
  const contract = level?.sourceContract ?? {};
  const semantic = level?.semanticContract ?? {};
  const contractObjects = Array.isArray(turnContract?.sceneObjects) && turnContract.sceneObjects.length > 0
    ? turnContract.sceneObjects
    : uniqueSceneTerms([
    ...(contract.spatialAnchors ?? []),
    ...(contract.visualCues ?? []),
    ...(contract.operableObjects ?? []),
    ...(semantic.domainRequiredCues ?? []),
    ...(semantic.mustIncludeCues ?? []),
    ...inferDetailSet(level, `${actionText}|${rewriteAttempt}`),
  ], 10);
  const objects = contractObjects;
  const pickObject = (index, fallback) => objects[index % Math.max(objects.length, 1)] || fallback;

  const anchor = compactDescriptor(context?.previousAnchor, 18) || compactDescriptor(inferAnchor(level), 18) || pickObject(0, '当前落脚处');
  const objectA = pickObject(0, anchor);
  const objectB = pickObject(1, objectA);
  const objectC = pickObject(2, objectB);
  const objectD = pickObject(3, objectC);
  const action = normalizeString(actionText, '谨慎观察周围环境').replace(/["“”]/g, '');
  const openingLead = context?.isContinuation ? '动作余波' : `${anchor}旁`;
  const pressureLead = `${objectD}边缘`;
  const execution = actionExecution ?? buildActionExecutionContract(action, { allowedObjects: turnContract?.actionObjects });
  const executionTarget = execution.target ? `，目标是${execution.target}` : '';
  const movementKind = execution.mode === 'move' ? `，${execution.movementKind === 'approach' ? '接近型' : '穿越型'}` : '';

  return [
    `场景物：${objects.join('、') || anchor}；动作对象只能用白名单或背包物品。`,
    `七节拍顺序：感官钩子 → 动作结果 → 身体处境 → 锚点变化 → 一次可选的旧世界记忆 → 规则/代价 → 仍在发生的物理变化。`,
    `全文固定第一人称“我”。段首变化：优先用${openingLead}、${objectA}、${objectB}、${objectC}、${pressureLead}轮换起句，避免机械重复“我”。`,
    `必须写三处变化：${objectA}的表面/位置，${objectB}的声音/距离，${objectC}与${objectD}的可达关系。`,
    `动作结算契约（${execution.mode}${movementKind}${executionTarget}）：${execution.requirement}首段必须开始兑现，前两段内展示结果；只写抓住边缘、伸手、靠近或准备而未完成，视为动作失败。`,
    `动作“${action}”要写执行过程；结尾停在${objectD}旁${objectC}正在发生的变化，不写总结或格言。`,
    rewriteAttempt > 0 ? `重写第${rewriteAttempt + 1}版：更换句首和物理变化，避免重复上一版。` : '',
  ].filter(Boolean).join('\n');
}

async function generateSceneWithLLM({ level, actionText, context, danger, flags, eventConstraint = '', signal, rewriteAttempt = 0, turnContract: providedTurnContract = null }) {
  throwIfAborted(signal);
  const aliasOrLabel = normalizeString(level.alias) || level.label;

  // 过滤 wiki 元描述废话（"本文展示…""请理解…不代表立场""卡拉格灵协会"等条款式开头）
  const wikiNoisePatterns = [
    /本文展示了?来自/u,
    /请理解.{0,20}不代表/u,
    /卡拉格灵协会|协会(?:后室)?分部/u,
    /档案管理员|档案员/u,
    /^.{0,8}(?:报告|视角|立场|观点|解读)/u,
    /以下内容(?:摘录|来自|改编)/u,
    /^本(?:层级)?(?:文章|条目|页面)/u,
    /(?:许可证|cc[\s-]*by|attribution|knowyourmeme)/iu,
    /^[—-]+\s*[^，。]{1,30}\s*$/u, // 单纯署名行 "— XXX"
  ];

  function passesContentGate(text) {
    const v = normalizeString(text);
    if (!v || v.length < 24) return false;
    return !wikiNoisePatterns.some((re) => re.test(v));
  }

  // 把 wiki 描述当成"高保真信号源"，提炼出场景应该有的具体物
  const cleanedSummary = (level.summary ?? []).map(normalizeString).filter(passesContentGate);
  const cleanedBlocks = (level.blocks ?? []).map(normalizeString).filter(passesContentGate);
  const wikiSignals = [...cleanedSummary, ...cleanedBlocks]
    .map((item) => clipForPrompt(item, 140))
    .filter(Boolean)
    .slice(0, 3);
  const wikiText = wikiSignals.length > 0
    ? wikiSignals.map((s, i) => `[${i + 1}] ${s}`).join('\n')
    : '（wiki 无可用描述，请基于层级名与基调克制创作，不要写成森林/医院/中世纪等无关空间）';
  // Independent source archives are research material, not additional facts
  // about an equal-numbered Wikidot level. Only the selected primary source
  // above may provide scene facts, including in this legacy prompt path.

  const hazards = normalizeList(level.hazards ?? [], 4).join('、');
  const entities = normalizeList(level.entities ?? [], 4).join('、');
  const finds = normalizeList(level.finds ?? [], 4).join('、');
  const semanticContract = level?.semanticContract ?? {};
  const requiredLevelSignals = normalizeList(
    [
      ...(semanticContract.domainRequiredCues ?? []),
      ...(semanticContract.mustIncludeCues ?? []),
    ],
    8,
  ).join('、');
  const forbiddenLevelSignals = normalizeList(semanticContract.forbiddenCues ?? [], 8).join('、');

  const isContinuation = Boolean(context?.isContinuation);
  const previousAction = normalizeString(context?.previousAction, '');
  const previousOutcome = normalizeString(context?.previousOutcome, '');
  const previousAnomaly = normalizeString(context?.previousAnomaly, '');
  const previousAnchor = normalizeString(context?.previousAnchor, '');
  const previousPosition = normalizeString(context?.previousPosition, previousAnchor);
  const previousEvidence = context?.previousEvidence && typeof context.previousEvidence === 'object'
    ? context.previousEvidence
    : {};
  const previousChanged = normalizeList(context?.previousChanged ?? [], 5);
  const previousStateDelta = context?.previousStateDelta && typeof context.previousStateDelta === 'object'
    ? context.previousStateDelta
    : {};
  const previousEntityBehavior = context?.previousEntityBehavior && typeof context.previousEntityBehavior === 'object'
    ? context.previousEntityBehavior
    : {};
  const entityAwareness = normalizeString(context?.entityAwareness, '未知');

  const actionType = flags.risky ? '冒险型' : flags.movement ? '移动型' : flags.scout ? '观察型' : flags.search ? '搜索型' : flags.rest ? '休息型' : '常规';

  const player = context?.player ?? {};
  const hp = Number(player.hp ?? 100);
  const sanity = Number(player.sanity ?? 100);
  const energy = Number(player.energy ?? 100);
  const hydration = Number(player.hydration ?? 100);
  const pressureHint = hp <= 35 || sanity <= 35 || energy <= 25
    ? '偏向选择压缩与后果落地'
    : hp <= 60 || sanity <= 60
      ? '可以让风险逼近'
      : '可以多给观察空间';

  const inventoryList = Array.isArray(context?.inventory) && context.inventory.length > 0
    ? context.inventory.map((item) => `${item.name}×${item.qty ?? 1}`).join('、')
    : '无';

  const levelTone = normalizeString(level.difficulty) || '未知基调';
  const turnContract = providedTurnContract ?? buildTurnContract({
    level,
    context,
    actionText,
    eventConstraint,
  });
  const actionExecution = buildActionExecutionContract(actionText, {
    allowedObjects: turnContract.actionObjects,
  });
  const writingBlueprint = buildSceneWritingBlueprint({
    level,
    actionText,
    context,
    danger,
    rewriteAttempt,
    turnContract,
    actionExecution,
  });
  const actionObjectWhitelist = turnContract.actionObjects.join('、') || '仅限 wiki 正文可见对象和当前背包物品';
  const sceneObjectWhitelist = turnContract.sceneObjects.join('、') || '当前层级可见结构';
  const imageContinuityObjects = turnContract.imageObjects.join('、') || sceneObjectWhitelist;

  // 保留旧提示词片段仅供迁移对照；运行时不再构造，模型只接收下面的场景契约。
  if (false) {
  const verboseUserPrompt = [
    `## 当前层级（wiki 数据是世界观最高约束）`,
    `名称：${level.label}（${aliasOrLabel}）`,
    `层级基调：${levelTone}`,
    `生存难度：${normalizeString(level.survivalDifficulty) || '未标注'}`,
    semanticContract.domainLabel ? `空间域：${semanticContract.domainLabel}` : '',
    requiredLevelSignals ? `必须落实的层级信号：${requiredLevelSignals}` : '',
    forbiddenLevelSignals ? `明显跨域信号（除非 wiki 原文明确出现，否则禁止）：${forbiddenLevelSignals}` : '',
    ``,
    `### wiki 高信号描述（必须提炼具体物，不可换无关空间）`,
    wikiText,
    ``,
    hazards ? `### 已知危险（必须在场景中以可观察的具体物呈现至少一项）：${hazards}` : '',
    entities
      ? `### 可能存在的实体（若本回合事件含实体，名字必须从这里选）：${entities}`
      : `### 已确认实体：无。不得描写实体、怪物、生物、人影、巨影或异常个体；即使场景有骨骼/残骸，也只能写成骨块、肋骨残片、骨层，不得写“未知生物”。entityBehavior 必须为 {}，discoveries.entities 必须为空。`,
    finds
      ? `### 可能找到的物资（若本回合事件含物资，物品必须从这里选）：${finds}`
      : `### 可发现物资：wiki 未确认任何可携带物资，本回合不得新增物品。`,
    ``,
    `### 本回合统一契约（故事、动作、图片共用）`,
    `场景必须围绕这些本层对象展开：${sceneObjectWhitelist}`,
    `动作选项只能操作这些对象或当前背包物品：${actionObjectWhitelist}`,
    `图片提示必须延续这些可拍摄元素：${imageContinuityObjects}`,
    `三支柱优先级：故事性第一，图片第二，世界观第三。含义是：先保证 narrative 是可玩的连续故事；图片只服务当前故事画面；世界观只作为边界和素材来源，不能压过玩家行动。`,
    ``,
    writingBlueprint,
    ``,
    `### 本轮硬要求`,
    `1. narrative 至少出现 3 个直接源自 wiki 的具体物；不要添加 wiki 未暗示的环境类型。`,
    `2. 只能有一个主异常，必须从该层独有特征延伸；辅异常只增加判断难度。`,
    `3. 必须输出 temporaryAnchor、changed、evidenceLoop、entityBehavior、stateDelta、imagePrompts。`,
    `4. suggestedActions 3-5 条，优先 4 条；每条是具体对象+动作，至少覆盖 verify/exploit/prepare/retreat 中三类，且不得重复玩家动作或正文已完成动作。`,
    `4.a suggestedActions 的名词宾语必须来自“动作选项只能操作这些对象”白名单或当前背包；如果白名单没有门，就不能写门框、门缝、房门、维修门；如果白名单没有房卡，就不能写房卡。`,
    `4.0 suggestedActions 必须显式分配策略：1条验证（检查/比对），1条利用（拉开/推动/进入/沿着推进），1条准备（整理线索/调整位置/取出库存中已有物品），1条撤退或避险（退回/绕开/避开/守住/躲进）。任何需要工具的动作都必须由库存、事件或层级事实明确授权。不要四条都写成检查或观察。`,
    `4.1 fact、sensation、inference 必须表达不同信息；inference 必须带“可能/也许/尚不能确认”等不确定措辞，不能写成结论。primaryAnomaly 与 secondaryAnomaly 不能重复改写同一异常。`,
    `5. 正文只选择 2-3 种与判断直接相关的感官细节；每个细节必须影响证据、风险、资源或动作，不要为凑齐五感添加气味、温度或身体反应。`,
    `6. 玩家动作必须有过程：写清手、脚、视线或呼吸如何改变场景反馈；异常要呈现变化轨迹，而不是一句话宣布结果。`,
    `7. 正文分 7-12 段，依次承担感官钩子、动作结算、身体处境、空间变化、一次可选的旧世界记忆、规则与代价、决策压力。允许短句独立成段，最多允许 4 句超过 140 字。`,
    `8. 禁止“你先把这件事按事实记下、这不是结论只是、能成立的推测只有一条、它还需要下一步验证、可用的行动空间还在”等固定补字句。不要使用“结构腐坏、边线参照、抽走依据、窗口压短”等脱离当前 Level 的抽象套话。`,
    `9. situation 必须写成 3 个完整句子，总长 180-200 个中文字符；少于 180 字必须继续补充风险、资源变化和行动时限。`,
    `10. narrative 绝不能少于 500 个中文字符，实际目标 900-1400 字。动作在开头一次结算，后续每段必须增加新的空间、因果、资源或路线信息；不得用工具磨损、手部动作或同义痕迹凑字。`,
    `11. 新出现的可携带物品只能来自“可能找到的物资”或本回合必发事件；列表为空时，narrative、discoveries、inventoryChanges 和 suggestedActions 都不得新增物品。`,
    `12. 结算玩家动作时只使用动作原文明确提到的工具和当前背包物品；不得为了让动作成立擅自补出当前背包之外的硬币、刀具、尺子或维修工具。`,
    `13. narrative 不得提及 wiki、维基、提示词、系统规则、用户提供、JSON、原文或资料来源；只能写场景内事实与感受。`,
    ``,
    `## 玩家当前状态（叙事必须延续，不要凭空恢复或忽略）`,
    `HP=${hp} / 理智=${sanity} / 体力=${energy} / 水分=${hydration}`,
    `携带物品：${inventoryList}`,
    `背包外物品不能凭空出现；已消耗品不要写成仍在。`,
    ``,
    `## 玩家动作`,
    `动作：${normalizeString(actionText, '谨慎观察周围环境')}`,
    `动作类型：${actionType}`,
    `危险等级：${danger}`,
    ``,
    isContinuation ? `## 上下文（续写）` : `## 上下文（新层级首次进入）`,
    isContinuation ? `玩家压力指示：${pressureHint}` : '玩家刚刚进入这个层级。',
    isContinuation ? `上一步动作：${previousAction || '无'}` : '',
    isContinuation && previousOutcome ? `上一步留下的环境反应：${previousOutcome}` : '',
    isContinuation && previousAnchor ? `上一回合临时依附物：${previousAnchor}（若失效，必须写出失效原因）` : '',
    isContinuation && previousAnomaly ? `上一回合主异常焦点：${previousAnomaly}（可继承推进，不要整体换掉）` : '',
    isContinuation && Object.keys(previousEvidence).length > 0
      ? `上一回合证据链：${JSON.stringify(previousEvidence)}`
      : '',
    isContinuation && previousChanged.length > 0
      ? `上一回合已发生变化：${previousChanged.join('；')}`
      : '',
    isContinuation && Object.keys(previousStateDelta).length > 0
      ? `上一回合状态变化：${JSON.stringify(previousStateDelta)}`
      : '',
    isContinuation && Object.keys(previousEntityBehavior).length > 0
      ? `上一回合实体规则：${JSON.stringify(previousEntityBehavior)}（无明确新证据不得改写触发条件和限制）`
      : '',
    isContinuation ? `实体警觉度：${entityAwareness}` : '',
    `回合数：第${context?.levelTurn ?? 0}回合`,
    ``,
    eventConstraint || '',
    eventConstraint ? '' : '',
    `### 当前叙事风格驱动`,
    `本回合 narrativeState.styleLabel = "${danger === 'high' ? '高压推进' : danger === 'medium' ? '偏移探索' : '稳定试探'}"`,
    ``,
    `- "高压推进"（danger=high）：`,
    `  · narrative 多用 8-15 字短句营造紧迫；长句（>50字）不超过 2 句。`,
    `  · suggestedActions 倾向高风险·高收益，每条 12-18 字，强调决策紧迫。`,
    `  · 必须有明确的"即时威胁"信号。`,
    `- "稳定试探"（danger=low）：`,
    `  · narrative 可用 40-60 字长句深入观察细节，比例 40-50%。`,
    `  · 短句用于反馈与抉择，比例 50-60%。`,
    `  · suggestedActions 偏安全探索，覆盖搜索/观察/避险类。`,
    `  · 保留时间与资源充足的"思考空间"。`,
    `- "偏移探索"（danger=medium）：`,
    `  · 短长句混合，各 40-60%。`,
    `  · 先展示异常，再预告代价。`,
    `  · suggestedActions 覆盖 3 类：稳妥搜索、中等冒险、保守撤退。`,
    ``,
    `注意：500 个中文字符是硬下限，实际目标900-1400字；不要通过重复观察、五感清单或无依据倒计时补字。`,
    ``,
    `请按系统规则、硬要求与本回合事件生成 JSON。事件性质不可改，具体细节必须扎根于 wiki 描述；优先使用可拍摄的名词和可验证的动作反馈。`,
    `长度复核：narrative 绝不能少于 500 个中文字符，实际目标 900-1400 字；动作只结算一次，后续段落必须产生新信息。situation 必须 180-200 个中文字符并恰好 3 句。`,
  ].filter(Boolean).join('\n');
  }

  const userPrompt = [
    `层级：${level.label}（${aliasOrLabel}）；基调：${levelTone}；回合：${context?.levelTurn ?? 0}；模式：${isContinuation ? '续写' : '首次进入'}。`,
    `资料摘要（只作世界边界）：${wikiText}`,
    `本层对象：${sceneObjectWhitelist}`,
    `可操作对象：${actionObjectWhitelist}`,
    `画面对象：${imageContinuityObjects}`,
    hazards ? `危险：${hazards}` : '',
    entities ? `实体白名单：${entities}` : '实体白名单为空，本回合不得出现实体。',
    finds ? `可发现物资：${finds}` : '可发现物资为空，不得新增物品。',
    `玩家：HP${hp} 理智${sanity} 体力${energy} 水分${hydration}；背包：${inventoryList}。`,
    `本轮行动：${normalizeString(actionText, '谨慎观察周围环境')}；类型：${actionType}；压力：${danger}。`,
    `动作执行契约：${actionExecution.mode}；${actionExecution.target ? `目标=${actionExecution.target}；` : ''}${actionExecution.requirement}上一位置=${previousPosition || '初始落点'}。`,
    writingBlueprint,
    isContinuation ? `上一动作：${previousAction || '无'}；上一锚点：${previousAnchor || '无'}；上一异常：${previousAnomaly || '无'}。` : '玩家刚进入本层，不要伪造上一动作。',
    isContinuation && previousOutcome ? `上一动作结果：${clipForPrompt(previousOutcome, 180)}` : '',
    isContinuation && Object.keys(previousEvidence).length > 0 ? `上一证据：${clipForPrompt(JSON.stringify(previousEvidence), 180)}` : '',
    isContinuation && previousChanged.length > 0 ? `已发生变化：${previousChanged.join('；')}` : '',
    isContinuation && Object.keys(previousStateDelta).length > 0 ? `上一状态变化：${clipForPrompt(JSON.stringify(previousStateDelta), 120)}` : '',
    eventConstraint ? `本回合事件硬约束：${clipForPrompt(eventConstraint, 600)}` : '',
    `写作任务：固定主人公用第一人称“我”讲述，先结算玩家动作，再推进唯一主异常；正文按蓝图写成7-12段并用空行分隔，目标900-1400字、硬下限500字，写具体物理变化，不写抽象报告腔。situation 3句；动作3-5条，至少覆盖验证/推进/准备/撤退三类。`,
    `连续性：锚点、主异常和 effects 承接当前状态；imagePrompts 只描述正文已出现的画面。`,
    `边界：不得写资料外的物品、实体或空间；不得提及资料来源或系统；只输出 JSON。`,
  ].filter(Boolean).join('\n');

  const result = await completeJson({
    system: SCENE_SYSTEM_PROMPT,
    user: userPrompt,
    maxTokens: 4200,
    temperature: rewriteAttempt >= 3 ? 0.28 : rewriteAttempt > 0 ? 0.42 : 0.68,
    signal,
  });
  throwIfAborted(signal);

  let narrative = typeof result?.narrative === 'string' ? result.narrative.trim() : '';
  let situation = normalizeString(result?.situation);
  const suggestedActions = normalizeList(
    Array.isArray(result?.suggestedActions) ? result.suggestedActions : [],
    5,
  ).map((item) => cleanSuggestedAction(item));
  const statusText = normalizeString(result?.statusText);
  const feedbackSummary = normalizeString(result?.feedbackSummary);
  const primaryAnomaly = normalizeString(result?.primaryAnomaly);
  const changed = normalizeList(Array.isArray(result?.changed) ? result.changed : [], 5);
  const evidenceLoop = normalizeStringMap(result?.evidenceLoop, ['fact', 'sensation', 'inference', 'actionSpace']);
  const secondaryAnomaly = normalizeString(result?.secondaryAnomaly);
  const temporaryAnchor = normalizeString(result?.temporaryAnchor);
  const entityBehavior = normalizeStringMap(result?.entityBehavior, ['mode', 'trigger', 'constraint']);
  const stateDelta = normalizeStringMap(result?.stateDelta, ['health', 'stamina', 'sanity', 'resources', 'risk', 'clues']);
  const imagePromptText = normalizeString(result?.imagePrompts);
  const impressionQuote = normalizeImpressionQuote(result?.impressionQuote);
  const inventoryChanges = normalizeInventoryChanges(result?.inventoryChanges);
  const discoveries = normalizeDiscoveries(result?.discoveries);

  narrative = formatNarrativeProse(stripNarrativeFieldLabels(narrative));

  const effectValue = (key) => {
    const value = result?.effects?.[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
  };
  const effects = {
    hp: Number.isFinite(effectValue('hp')) ? effectValue('hp') : flags.risky ? -2 : 0,
    sanity: Number.isFinite(effectValue('sanity')) ? effectValue('sanity') : flags.risky ? -2 : 0,
    energy: Number.isFinite(effectValue('energy')) ? effectValue('energy') : flags.rest ? -1 : -2,
    hydration: Number.isFinite(effectValue('hydration')) ? effectValue('hydration') : -1,
  };

  const compiledAnchor = temporaryAnchor || compactDescriptor(previousAnchor, 18) || turnContract.primaryAnchor || inferAnchor(level);
  const compiledAnomaly = primaryAnomaly || previousAnomaly || inferThreat(level) || '当前环境反馈';
  const compiledChanged = normalizeList(changed.length >= 2
    ? changed
    : [
        `动作“${clipForPrompt(actionText, 20)}”已在现场留下反馈`,
        `${compiledAnchor}附近出现新的可复核差异`,
      ], 5);
  const compiledEvidenceLoop = {
    fact: evidenceLoop.fact || `${compiledAnchor}附近出现可直接复核的变化。`,
    sensation: evidenceLoop.sensation || '呼吸和耳膜随现场反馈短暂改变。',
    inference: evidenceLoop.inference || `${compiledAnomaly}可能仍在继续变化。`,
    actionSpace: evidenceLoop.actionSpace || `可从${suggestedActions.slice(0, 2).join('、') || '当前对象'}中选择下一步。`,
  };
  const compiledStateDelta = {
    health: stateDelta.health || `体力与伤势按本轮动作结算`,
    stamina: stateDelta.stamina || `体力${effects.energy < 0 ? `下降${Math.abs(effects.energy)}` : '暂稳'}`,
    sanity: stateDelta.sanity || `理智${effects.sanity < 0 ? `下降${Math.abs(effects.sanity)}` : '暂稳'}`,
    resources: stateDelta.resources || `水分${effects.hydration < 0 ? `下降${Math.abs(effects.hydration)}` : '暂稳'}`,
    risk: stateDelta.risk || (danger === 'high' ? '暴露上升' : '风险继续观察'),
    clues: stateDelta.clues || '新增一条待复核线索',
  };

  const generated = {
    narrative,
    situation,
    suggestedActions,
    statusText: statusText || `${compiledAnchor}仍可作为临时落脚点`,
    feedbackSummary: feedbackSummary || `本轮动作已结算，${compiledAnchor}附近出现新的现场反馈。`,
    effects,
    primaryAnomaly: compiledAnomaly,
    changed: compiledChanged,
    evidenceLoop: compiledEvidenceLoop,
    secondaryAnomaly,
    temporaryAnchor: compiledAnchor,
    entityBehavior,
    stateDelta: compiledStateDelta,
    imagePromptText: imagePromptText || `${level.label}，${compiledAnchor}，${compiledAnomaly}，延续当前材质、光源和视角。`,
    impressionQuote: impressionQuote || `${compiledAnchor}没有保持原样。`,
    inventoryChanges,
    discoveries,
    unresolvedHook: normalizeString(result?.unresolvedHook),
  };
  const qualityContext = {
    inventory: context?.inventory,
    eventConstraint,
    allowedActionObjects: turnContract.actionObjects,
    allowedEntities: context?.allowedEntities,
    discoveredEntities: context?.discoveredEntities,
    previousAction: normalizeString(actionText),
    previousAnchor: normalizeString(context?.previousAnchor),
    previousPosition: normalizeString(context?.previousPosition, context?.previousAnchor),
    actionExecution,
  };
  const quality = validateStoryQuality(generated, level, qualityContext);
  const literaryQuality = buildTextQuality(generated, level, qualityContext);
  if (!quality.passed) {
    const error = new Error(`scene_quality_failed: ${formatStoryQualityErrors(quality)}`);
    error.code = 'SCENE_QUALITY_FAILED';
    error.quality = quality;
    error.generated = { ...generated, textQuality: literaryQuality };
    throw error;
  }

  return { ...generated, textQuality: literaryQuality };
}

function getLevelCorpus(level) {
  return normalizeString(
    [
      level?.slug,
      level?.label,
      level?.title,
      level?.alias,
      ...(level?.summary ?? []),
      ...(level?.blocks ?? []),
      ...(level?.hazards ?? []),
      ...(level?.entities ?? []),
      ...(level?.finds ?? []),
    ].filter(Boolean).join(' '),
  );
}

function buildSceneRewriteGuidance(error, args = {}) {
  const quality = error?.quality;
  const codes = new Set(
    Array.isArray(quality?.errors)
      ? quality.errors.map((entry) => entry?.code).filter(Boolean)
      : [],
  );
  const lines = [];
  const rewriteContract = buildTurnContract({
    level: args?.level,
    context: args?.context,
    actionText: args?.actionText,
    eventConstraint: args?.eventConstraint,
  });

  if (codes.has('narrative_chinese_too_short') || codes.has('narrative_too_incomplete')) {
    lines.push(
      'narrative 上次字数不足。重写时必须写满 5 个自然段，每段至少 90 个中文字符，总长度目标 560-760 个中文字符；不要贴着 500 字下限收尾。',
    );
  }
  if (codes.has('situation_chinese_length') || codes.has('situation_sentence_count')) {
    lines.push('situation 必须恰好 3 个完整句子，写到 180-200 个中文字符；不要用短句凑数。');
  }
  if (codes.has('action_not_concrete') || codes.has('action_length') || codes.has('actions_not_differentiated')) {
    lines.push(
      'suggestedActions 必须重写为 4 条，每条 8-20 个中文字符：第1条验证（检查/比对），第2条利用（拉开/推动/进入/沿着推进），第3条准备（整理已知信息/调整位置/取出库存中已有物品），第4条撤退或避险（退回/绕开/避开/守住/躲进）。需要工具的动作必须有库存、事件或层级事实授权。不要四条都写成检查或观察，不要写“关联、情况、线索、方向”这类抽象宾语。',
    );
  }
  if (codes.has('action_repeats_completed_action')) {
    lines.push('suggestedActions 不得重复玩家刚执行的动作，也不得重复 narrative 已经完成的操作；改成尚未执行的下一步。');
  }
  if (codes.has('action_not_executed')) {
    lines.push('必须兑现玩家本轮动作。移动类动作首段开始写出离开原位置和位移，前两段内写出抵达位置及新对象或阻碍；操作/搜索/观察类要写出具体结果。禁止只写抓住边缘、伸手、靠近、准备或想要做。');
  }
  if (codes.has('position_not_advanced')) {
    lines.push('本轮动作要求推进，但 temporaryAnchor 仍与上一位置相同；更新位置到目标内部、另一侧、下一段、下层或其他有证据的新位置，并让正文展现抵达后的新视野。');
  }
  if (codes.has('narrator_judgment')) {
    lines.push('narrative 不得出现“你知道、你意识到、你明白、你必须、你只能”；改成可观察事实、身体感受或带不确定词的推测。');
  }
  if (codes.has('paragraph_lead_monotony') || codes.has('paragraph_lead_repeated')) {
    lines.push('重写 narrative 的7-12个段首：保持第一人称“我”，同时让物体、声音、光线、位置、时间压力或动作后果轮换进入句首；不要连续两段使用相同前两个字。');
  }
  if (codes.has('you_sentence_overuse') || codes.has('you_sentence_repeated') || codes.has('weak_perception_lead')) {
    lines.push('删除把主人公写成“你”的句子，全文保持第一人称“我”；不要反复写“我看见/听见/发现/感觉”，让物体、声音、光线和动作后果轮换做句子主语。');
  }
  if (codes.has('paragraph_not_concrete')) {
    lines.push('每个自然段都必须加入具体材质、位置、声音、光线、数字或身体触感，优先写“物体如何变化”，不要只写判断和情绪。');
  }
  if (codes.has('low_sensory_detail')) {
    lines.push('正文至少保留两类与判断有关的具体感官细节：材质/光线/声音/温度触感/距离数字中任选两类，每一类都要影响证据或下一步行动。');
  }
  if (codes.has('flat_sentence_rhythm') || codes.has('flat_paragraph_structure')) {
    lines.push('重写句式节奏：七个功能节拍必须清楚；至少有两个短句作为落点，只拆超过140字的失控长句。');
  }
  if (codes.has('physical_change_sparse') || codes.has('ending_not_physical')) {
    lines.push('补足可观察物理变化：至少 3 处写清物体/声音/光线/距离/资源如何变化，例如裂缝扩大、灯牌提前熄灭、脚步声靠近、手电电量下降；最后一句必须停在一个仍在发生的物理变化上。');
  }
  if (codes.has('meta_narration') || codes.has('prose_cliche') || codes.has('abstract_report_dense')) {
    lines.push('删掉 wiki/资料来源/报告腔/抽象套话，只写场景内物体、位置、声音、光线、触感和可测变化。');
  }
  if (codes.has('field_label_narration')) {
    lines.push('narrative 中禁止出现 fact/sensation/inference/actionSpace 或“事实：/感受：/推测：”标签；把这些内容自然改写进动作、观察、身体反应和有限推测。');
  }
  if (codes.has('portable_item_ungrounded') || codes.has('action_object_ungrounded')) {
    lines.push('不得新增当前 Wiki、事件或背包之外的物品；动作对象只能来自已确认对象列表。');
  }
  if (codes.has('entity_not_allowed')) {
    lines.push('当前层级没有实体来源：narrative、discoveries.entities 和 entityBehavior 都不得出现实体、怪物、生物、人影、巨影、异常个体或“未知生物”。如果场景存在骨骼/残骸，只写骨块、骨层、肋骨残片等物质，不要写成生物来源。entityBehavior 必须为 {}。');
  }
  if (codes.has('semantic_contract_mismatch') || codes.has('scene_cross_domain')) {
    lines.push('回到当前 Level 语义契约，至少写入 3 个来自本层级 Wiki 的具体信号，不要套用其他层级场景。');
  }
  if (codes.has('v3_field_missing') || codes.has('v3_state_delta_incomplete') || codes.has('v3_changed_incomplete')) {
    lines.push('补齐所有 V3 字段：changed 至少 2 条，stateDelta 六项全填，feedbackSummary、unresolvedHook、imagePrompts 都不能为空。');
  }
  if (codes.has('missing_standard_v3_fields')) {
    lines.push('V3 标准字段必须完整：temporaryAnchor、primaryAnomaly、changed、evidenceLoop、stateDelta、imagePrompts、impressionQuote 都要具体，不得空泛或复述正文。');
  }
  if (codes.has('score_below_threshold')) {
    lines.push('本版文本诊断分低于80。重写时优先提高可执行性：固定第一人称主人公、更具体的动作对象、更清楚的七节拍推进、至少三处物理变化、四条策略不同的动作选项。');
  }

  const allowedObjects = normalizeList([
    ...(args?.context?.allowedActionObjects ?? []),
    ...(args?.turnContract?.actionObjects ?? []),
    ...(rewriteContract.actionObjects ?? []),
    ...(args?.level?.sourceContract?.operableObjects ?? []),
    ...(args?.level?.sourceContract?.pathObjects ?? []),
    ...(args?.level?.sourceContract?.spatialAnchors ?? []),
    ...(args?.level?.sourceContract?.visualCues ?? []),
    ...(args?.context?.inventory ?? []).map((item) => item?.name),
  ], 24);

  lines.push(
          `下一版动作只能使用这些已确认对象：${allowedObjects.join('、') || '当前 Wiki 正文中的可见对象'}。`,
    '不要续写、解释失败或复用不合格字段。重新输出完整 JSON；narrative 写到900-1400个中文字符，硬下限500字；固定主人公用第一人称“我”讲述。situation 写到180-200个中文字符且恰好3句。无实体来源时 entityBehavior 必须是字面量空对象 {}，不得写 none、无或未出现。',
  );

  return lines.join('\n');
}

function buildSoftQualityRewriteError(generated = {}, attempt = 1, softLimit = 1) {
  const textQuality = generated?.textQuality ?? {};
  const diagnosticFailed = Array.isArray(textQuality.diagnosticFailed)
    ? [...new Set(textQuality.diagnosticFailed.filter(Boolean))]
    : [];
  const softCodes = diagnosticFailed.filter((code) =>
    /^(?:narrative_too_short|situation_too_short|missing_action_hooks|weak_suggested_actions|missing_standard_v3_fields|low_sensory_detail|flat_sentence_rhythm|flat_paragraph_structure|score_below_threshold)$/u.test(code),
  );

  if (softCodes.length === 0 || textQuality.diagnosticPassed === true || attempt >= softLimit) {
    return null;
  }

  const errors = softCodes.map((code) => ({
    code,
    message: `文本软目标未达标：${code}。`,
  }));
  const error = new Error(`scene_quality_failed: ${errors.map((entry) => `${entry.code}: ${entry.message}`).join('；')}`);
  error.code = 'SCENE_QUALITY_FAILED';
  error.quality = {
    passed: false,
    failed: softCodes,
    errors,
    warnings: textQuality.warnings ?? [],
    metrics: {
      textQualityScore: textQuality.score,
      ...(textQuality.metrics ?? {}),
    },
  };
  error.generated = generated;
  error.softQuality = true;
  return error;
}

function qualityErrorCodes(error = {}) {
  return Array.isArray(error?.quality?.errors)
    ? [...new Set(error.quality.errors.map((entry) => entry?.code).filter(Boolean))]
    : [];
}

function isDisplayableQualityFailure(error = {}) {
  if (error?.code !== 'SCENE_QUALITY_FAILED' || !error?.generated) {
    return false;
  }
  const generated = error.generated;
  const hasPlayableSurface =
    normalizeString(generated.narrative).length >= 120 &&
    Array.isArray(generated.suggestedActions) &&
    generated.suggestedActions.filter(Boolean).length >= 3 &&
    generated.effects &&
    ['hp', 'sanity', 'energy', 'hydration'].every((key) => Number.isFinite(generated.effects[key]));
  if (!hasPlayableSurface) {
    return false;
  }
  return !qualityErrorCodes(error).some((code) => PLAYABILITY_BLOCKING_QUALITY_CODES.has(code));
}

function generatedSceneExtras(generated = {}) {
  return {
    changed: normalizeList(Array.isArray(generated.changed) ? generated.changed : [], 5),
    evidenceLoop: normalizeStringMap(generated.evidenceLoop, ['fact', 'sensation', 'inference', 'actionSpace']),
    secondaryAnomaly: normalizeString(generated.secondaryAnomaly),
    temporaryAnchor: normalizeString(generated.temporaryAnchor),
    entityBehavior: normalizeStringMap(generated.entityBehavior, ['mode', 'trigger', 'constraint']),
    stateDelta: normalizeStringMap(generated.stateDelta, ['health', 'stamina', 'sanity', 'resources', 'risk', 'clues']),
    imagePromptText: normalizeString(generated.imagePromptText),
    impressionQuote: normalizeImpressionQuote(generated.impressionQuote),
    inventoryChanges: normalizeInventoryChanges(generated.inventoryChanges),
    discoveries: normalizeDiscoveries(generated.discoveries),
    providedSourceMaterial: generated.providedSourceMaterial,
    sourceMaterialHistory: generated.sourceMaterialHistory,
    characterMemoryProposal: generated.characterMemoryProposal,
    sourceScope: generated.sourceScope,
  };
}

export function buildLevelTransitionHint({ fromLevel = {}, toLevel = {}, fromScene = {}, toScene = {} } = {}) {
  const fromLabel = normalizeString(fromLevel.label || fromLevel.title || '上一层');
  const toLabel = normalizeString(toLevel.label || toLevel.title || '下一层');
  const fromAnchor = normalizeString(
    fromScene.temporaryAnchor ||
    fromScene?.visualContinuity?.anchor ||
    fromScene.primaryAnomaly ||
    '刚才的参照',
  );
  const fromAnomaly = normalizeString(
    fromScene.primaryAnomaly ||
    fromScene?.visualContinuity?.mainEvent ||
    '上一层的异常',
  );
  const toAnchor = normalizeString(
    toScene.temporaryAnchor ||
    toScene?.visualContinuity?.anchor ||
    toScene.primaryAnomaly ||
    '新的落脚点',
  );
  const toAnomaly = normalizeString(
    toScene.primaryAnomaly ||
    toScene?.visualContinuity?.mainEvent ||
    '新的规则',
  );

  return [
    `${fromLabel}里的${fromAnchor}先松了一下；不是消失，而是把声音、光线和脚下回弹依次撤走，像有人从场景里抽掉三枚固定钉。`,
    `上一轮${fromAnomaly}留下的错拍没有结束，它被拉成一条很窄的缝。缝的另一侧，${toLabel}的空气先压到脸上，${toAnchor}随后才补进视野。`,
    `等重量重新落回鞋底，旧层级已经退到身后。${toAnomaly}接管了第一条可复核规则，接下来所有判断都要从这里重新起算。`,
  ].join('\n\n');
}

function throwIfAborted(signal) {
  signal?.throwIfAborted?.();
}

function waitForRetry(ms, signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', abort);
    };
    const abort = () => {
      cleanup();
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, Number(ms) || 0));
    signal?.addEventListener?.('abort', abort, { once: true });
  });
}

function emitStream(emit, signal, event, data) {
  throwIfAborted(signal);
  emit(event, data);
}

// A budget-selected paragraph is display material only. All machine-facing
// outputs are compiled again from the preflight authority, never from the
// rejected draft, its review annotations or a model-produced scene object.
async function generateTurnText(sceneGenerator, params, { allowPlayableText, generationOperationId, kind }) {
  try { return await sceneGenerator({ ...params, allowPlayableText: allowPlayableText === true }); }
  catch (error) {
    throwIfAborted(params.signal);
    const operationId = generationOperationId;
    const levelSlug = params.level?.slug;
    const reading = error?.storyReading;
    if (!allowPlayableText || !['start', 'continue', 'transition'].includes(kind)
      || typeof operationId !== 'string' || !operationId || operationId.length > 128
      || !LEVEL_SLUG_PATTERN.test(String(levelSlug || '')) || reading?.level?.slug !== levelSlug) throw error;
    // Production's shelf supplies the best 500+ Han candidate separately
    // from legacy reading. Missing, malformed and short responses are not scenes.
    const narrative = reading.playableNarrative;
    if (typeof narrative !== 'string' || narrative.length > 12000 || narrative !== narrative.trim()
      || (narrative.match(/\p{Script=Han}/gu)?.length ?? 0) < NARRATIVE_MIN) throw error;
    const card = buildSceneCardFromContext({ level: params.level, actionText: params.actionText,
      context: params.context, turnContract: params.turnContract, eventConstraint: params.eventConstraint });
    const temporaryAnchor = deriveTemporaryAnchor(card, params.context);
    const programText = [card.result, card.cost, card.newPressure].filter(Boolean);
    const inventoryChanges = (card.actionResolution?.inventoryChanges ?? []).map(change => ({ ...change }));
    return {
      ...applySceneCardAuthority({ narrative, situation: temporaryAnchor }, card),
      statusText: card.result,
      temporaryAnchor,
      sourceScope: card.sourceScope,
      feedbackSummary: programText.join('；'),
      changed: programText,
      inventoryChanges,
      discoveries: { entities: [], organizations: [], items: inventoryChanges
        .filter(change => change?.type === 'add' && change?.name)
        .map(change => ({ name: change.name, detail: change.detail || '' })) },
      playableText: { version: 1, mode: 'budget-best', kind, operationId, levelSlug,
        narrativeSha256: crypto.createHash('sha256').update(narrative).digest('hex') },
      textQuality: { passed: false, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION },
    };
  }
}

function playableImageContext(scene, level, runId, state) {
  return scene?.playableText ? { imageContext: { currentLevel: toClientLevel(level), runId,
    turnCount: Number(state?.turnCount ?? 0) + 1, levelTurn: Number(state?.levelTurn ?? 0) + 1 } } : {};
}

function buildStreamingScene({
  level,
  meta,
  generated,
  extras,
  actionFeedback,
  sceneImages = [],
  gameMeters,
  turnEvents,
  showLevelIntro = true,
}) {
  return {
    sceneTitle: meta.sceneTitle,
    actionText: meta.actionText || '',
    textContractVersion: TEXT_CONTRACT_VERSION,
    ...(generated.playableText ? { playableText: generated.playableText,
      generationOperationId: generated.playableText.operationId, imageGenerationOperationId: generated.playableText.operationId } : {}),
    levelIntro: showLevelIntro ? getStableLevelIntro(level) : [],
    levelIntroVersion: LEVEL_INTRO_VERSION,
    narrative: generated.narrative,
    situation: generated.situation,
    statusText: generated.statusText,
    primaryAnomaly: generated.primaryAnomaly,
    secondaryAnomaly: extras.secondaryAnomaly,
    temporaryAnchor: extras.temporaryAnchor,
    changed: extras.changed,
    evidenceLoop: extras.evidenceLoop,
    entityBehavior: extras.entityBehavior,
    stateDelta: extras.stateDelta,
    imagePromptText: extras.imagePromptText,
    imagePrompts: meta.imagePrompts,
    sceneImages,
    suggestedActions: generated.suggestedActions,
    effects: generated.effects,
    feedbackSummary: generated.feedbackSummary,
    providedSourceMaterial: extras.providedSourceMaterial,
    sourceMaterialHistory: extras.sourceMaterialHistory,
    characterMemoryProposal: extras.characterMemoryProposal,
    sourceScope: extras.sourceScope,
    unresolvedHook: generated.unresolvedHook,
    inventoryChanges: extras.inventoryChanges,
    discoveries: extras.discoveries,
    danger: meta.danger,
    death: false,
    deathReason: '',
    recommendTransition: false,
    transitionHint: '',
    timeAdvanceMinutes: meta.timeAdvanceMinutes,
    impressionQuote: extras.impressionQuote,
    entityStatus: meta.entityStatus,
    actionFeedback,
    narrativeState: meta.narrativeState,
    visualContinuity: {
      ...meta.visualContinuity,
      anchor: extras.temporaryAnchor || meta.visualContinuity?.anchor,
      position: extras.temporaryAnchor || meta.visualContinuity?.position || meta.visualContinuity?.anchor,
      lastAction: meta.actionText || '',
      mainEvent: generated.primaryAnomaly || meta.visualContinuity?.mainEvent,
    },
    difficultyCurve: meta.difficultyCurve,
    textQuality: buildReportedTextQuality(generated),
    gameMeters,
    turnEvents,
  };
}

function serializeTurnEvents(events = []) {
  return (Array.isArray(events) ? events : []).map((event) => ({
    type: event.type,
    entityName: event.entityName,
    hazardName: event.hazardName,
    itemName: event.itemName,
    objectName: event.objectName,
    sourceRef: event.sourceRef,
  }));
}

function buildReportedTextQuality(generated = {}) {
  if (generated.textQuality && typeof generated.textQuality === 'object') {
    return generated.textQuality;
  }
  const result = generated._qualityResult;
  const errors = Array.isArray(result?.errors) ? result.errors : [];
  const blocking = errors.filter((issue) => issue?.severity === 'critical' || issue?.severity === 'high');
  const review = generated._sourceSemanticReview;
  const receipt = generated._sourceSemanticReceipt;
  const reviewed = Boolean(review?.publicationReady && generated._sceneCard
    && validateSourceSemanticReviewReceipt(receipt, generated._sceneCard, generated.narrative).valid);
  return {
    score: Number.isFinite(Number(result?.score)) ? Number(result.score) : null,
    passed: Boolean(result) && result.valid !== false && blocking.length === 0 && (!review || reviewed),
    validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
    errors: errors.map((issue) => issue?.code || issue?.message).filter(Boolean),
    warnings: (result?.warnings ?? []).map((issue) => issue?.code || issue?.message).filter(Boolean),
    ...(review ? { sourceReview: { version: receipt?.version, completed: reviewed,
      status: review.status, narrativeSha256: receipt?.binding?.narrativeSha256,
      sourceSha256: receipt?.binding?.sourceSha256, sourceCoverage: receipt?.sourceCoverage,
      reviewCalls: review.reviewCalls, repairCalls: review.repairCalls,
      progressReviewCalls: review.progressReviewCalls, sourceReviewCalls: review.sourceReviewCalls,
      progressReviewCompleted: review.progressReview?.receipt?.reviewCompleted === true,
      progressPostRepairStatus: review.progressReview?.postRepairStatus,
      literaryAcceptance: false, factualProof: false } } : {}),
  };
}

async function makeScene({
  level,
  runId,
  turnCount,
  levelTurn,
  actionText,
  baseDanger = 'medium',
  context = {},
  prevMeters = null,
  signal = null,
  onProgress = null,
  sceneGenerator = generateSceneWithSceneCard,
  writingTaskMode = 'standard',
  generationOperationId = '',
  recordMemory = true,
  allowPlayableText = false,
  storyKind = '',
}) {
  context = context?.isContinuation === false ? { ...context, levelTurn } : context;
  const entryObservation = isEntryObservation({ actionText, context, levelTurn });
  const seed = `${runId}|${level.slug}|${turnCount}|${levelTurn}|${hashString(actionText)}|${crypto.randomUUID()}`;
  const flags = classifyAction(actionText);
  const danger = flags.risky ? 'high' : flags.rest ? 'low' : baseDanger;

  const {
    updatedMeters,
    turnEvents,
    eventConstraint,
    turnContract,
  } = resolveTurnMechanics({
    level,
    context,
    actionText,
    prevMeters: prevMeters ?? INITIAL_METERS,
    actionType: danger,
    levelTurn,
  });
  assertCurrentRoute(turnContract);

  // SceneCard 驱动，模型不结算状态。
  const generated = await generateTurnText(sceneGenerator, {
    writingTaskMode,
    singleDraft: process.env.TEXT_DRAFTING_MODE !== 'blocks',
    chapterDrafting: process.env.TEXT_DRAFTING_MODE === 'chapters',
    level,
    actionText,
    context,
    turnContract,
    eventConstraint,
    signal,
    onProgress,
  }, { allowPlayableText, generationOperationId, kind: storyKind });
  throwIfAborted(signal);
  const extras = generatedSceneExtras(generated);

  const narrative = generated.narrative;
  const situation = generated.situation;
  const suggestedActions = generated.suggestedActions;
  const statusText = generated.statusText;
  const imagePrompts = buildImagePrompts(level, actionText, seed, levelTurn, turnContract);

  const effects = generated.effects;

  const feedbackSummary = generated.feedbackSummary;
  const entityStatus = buildEntityStatus(turnEvents, danger);
  const actionFeedback = buildActionFeedback(flags, entityStatus.entity, seed, updatedMeters, { entryObservation });
  if (feedbackSummary) {
    actionFeedback.summary = feedbackSummary;
  }

  const scene = {
    // 保留 SceneCard 供三镜头图片系统使用（仅新系统生成时存在）
    _sceneCard: generated._sceneCard,
    textContractVersion: TEXT_CONTRACT_VERSION,
    ...(generated.playableText ? { playableText: generated.playableText } : {}),
    actionText,
    ...(generationOperationId ? { generationOperationId, imageGenerationOperationId: generationOperationId } : {}),
    sceneTitle: normalizeString(level.alias, level.title),
    levelIntro: context?.isContinuation ? [] : getStableLevelIntro(level),
    levelIntroVersion: LEVEL_INTRO_VERSION,
    narrative,
    situation,
    statusText,
    primaryAnomaly: normalizeString(generated.primaryAnomaly) || '',
    secondaryAnomaly: extras.secondaryAnomaly,
    temporaryAnchor: extras.temporaryAnchor,
    changed: extras.changed,
    evidenceLoop: extras.evidenceLoop,
    entityBehavior: extras.entityBehavior,
    stateDelta: extras.stateDelta,
    imagePromptText: extras.imagePromptText,
    imagePrompts,
    sceneImages: [],
    suggestedActions,
    effects,
    feedbackSummary,
    providedSourceMaterial: extras.providedSourceMaterial,
    sourceMaterialHistory: extras.sourceMaterialHistory,
    characterMemoryProposal: extras.characterMemoryProposal,
    sourceScope: extras.sourceScope,
    unresolvedHook: generated.unresolvedHook,
    inventoryChanges: extras.inventoryChanges,
    discoveries: extras.discoveries,
    danger,
    death: false,
    deathReason: '',
    recommendTransition: false,
    transitionHint: '',
    timeAdvanceMinutes: entryObservation ? 0 : flags.rest ? 14 : flags.risky ? 26 : 20,
    impressionQuote: extras.impressionQuote,
    entityStatus,
    actionFeedback,
    narrativeState: buildNarrativeState(level, actionText, danger, seed),
    visualContinuity: {
      anchor: extras.temporaryAnchor || inferAnchor(level),
      position: extras.temporaryAnchor || inferAnchor(level),
      lastAction: actionText,
      mainEvent: normalizeString(generated.primaryAnomaly) || '尚未确认主异常',
      camera: 'eye-level',
      lightSource: 'ambient practical lights',
      orientation: 'keep previous retreat line',
    },
    difficultyCurve: {
      stage: danger,
      stageLabel: danger === 'high' ? '对抗层' : danger === 'medium' ? '污染层' : '偏移层',
      deathRisk: clamp(danger === 'high' ? 38 : danger === 'medium' ? 24 : 14),
    },
    textQuality: buildReportedTextQuality(generated),
  };

  // 附上事件机制的产出，供调用方写回 state
  const newHook = entryObservation ? null : extractHookFromScene({ unresolvedHook: generated.unresolvedHook }, turnEvents);
  scene.gameMeters = entryObservation ? updatedMeters
    : { ...updatedMeters, unresolvedHooks: advanceHooks(updatedMeters.unresolvedHooks, newHook) };
  scene.turnEvents = serializeTurnEvents(turnEvents);

  // 应用程序结算系统（如果启用）
  if (!entryObservation && context && context.narrativeState !== undefined) {
    const narrativeResult = applyNarrativeStateIfEnabled(scene, context, actionText);
    scene._narrativeStateUpdate = narrativeResult.narrativeState;
    scene._narrativeConstraints = narrativeResult.constraints;
  }

  if (recordMemory && !generated.playableText) {
    rememberOpening(scene.narrative);
    rememberSentences(scene.narrative);
    rememberSentences(scene.situation);
  }
  return scene;
}

// 剥离仅供服务器内部使用、不应返回给前端的字段
function stripInternalSceneFields(scene) {
  if (!scene || typeof scene !== 'object') return scene;
  const { _sceneCard, _qualityResult, ...clean } = scene;
  return clean;
}

function toClientLevel(level = {}) {
  const { facts, supplementalSources, ...clientLevel } = level;
  return {
    ...clientLevel,
    ...buildSourceLevelIntro(level),
    summary: Array.isArray(level.summary) ? level.summary.slice(0, 3) : [],
    blocks: Array.isArray(level.blocks) ? level.blocks.slice(0, 8) : [],
    levelIntro: getStableLevelIntro(level).slice(0, 4),
    sourceContract: level.sourceContract
      ? {
        ...level.sourceContract,
        evidence: (level.sourceContract.evidence ?? []).slice(0, 12),
      }
      : level.sourceContract,
  };
}

function toPublicSceneMeta(meta = {}) {
  const {
    level,
    context,
    turnContract,
    runId,
    turnCount,
    levelTurn,
    actionText,
    ...publicMeta
  } = meta;
  return publicMeta;
}

export async function attachImages(level, scene, runId, turnCount, levelTurn, actionText, buildImages = buildSceneImages) {
  try {
    const sceneImages = await buildImages(toClientLevel(level), {
      runId,
      sceneKey: sceneImageRequestKey(runId, level.slug, turnCount, levelTurn, scene),
      operationId: scene.generationOperationId,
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
      visualContinuity: scene.visualContinuity,
      prompts: [scene.imagePromptText, ...(scene.imagePrompts ?? [])].filter(Boolean),
      actionText: scene.actionText || actionText,
      turnCount,
      levelTurn,
    });
    return stripInternalSceneFields({ ...scene, sceneImages });
  } catch (error) {
    console.warn('[images] synchronous scene images pending:', error?.code || error?.message);
    return stripInternalSceneFields({ ...scene, sceneImages: [] });
  }
}

async function attachFastImages(level, scene, runId, turnCount, levelTurn, actionText) {
  // 快速流式路径：先返回文字，图片由前端异步补充
  return stripInternalSceneFields({ ...scene, sceneImages: [] });
}

function touchVisited(visited = [], level) {
  const map = new Map((visited ?? []).map((entry) => [entry.slug, { ...entry }]));
  const current = map.get(level.slug) || { slug: level.slug, title: level.title, visits: 0 };
  current.visits += 1;
  map.set(level.slug, current);
  return [...map.values()];
}

function makeSceneMeta({ level, runId, turnCount, levelTurn, actionText, baseDanger = 'medium', context = {} }) {
  context = context?.isContinuation === false ? { ...context, levelTurn } : context;
  const entryObservation = isEntryObservation({ actionText, context, levelTurn });
  const seed = `${runId}|${level.slug}|${turnCount}|${levelTurn}|${hashString(actionText)}|${crypto.randomUUID()}`;
  const flags = classifyAction(actionText);
  const danger = flags.risky ? 'high' : flags.rest ? 'low' : baseDanger;
  const turnContract = buildTurnContract({ level, context, actionText });
  const imagePrompts = buildImagePrompts(level, actionText, seed, levelTurn, turnContract);
  const actionFeedback = buildActionFeedback(flags, '', seed, INITIAL_METERS, { entryObservation });
  const narrativeState = buildNarrativeState(level, actionText, danger, seed);
  const anchor = turnContract.primaryAnchor || inferAnchor(level);

  return {
    seed,
    flags,
    danger,
    imagePrompts,
    actionFeedback,
    narrativeState,
    sceneTitle: normalizeString(level.alias, level.title),
    statusText: '',
    entityStatus: buildEntityStatus([], danger),
    visualContinuity: {
      anchor,
      position: anchor,
      lastAction: actionText,
      mainEvent: '尚未确认主异常',
      camera: 'eye-level',
      lightSource: 'ambient practical lights',
      orientation: 'keep previous retreat line',
    },
    difficultyCurve: {
      stage: danger,
      stageLabel: danger === 'high' ? '对抗层' : danger === 'medium' ? '污染层' : '偏移层',
      deathRisk: clamp(danger === 'high' ? 38 : danger === 'medium' ? 24 : 14),
    },
    impressionQuote: '',
    timeAdvanceMinutes: entryObservation ? 0 : flags.rest ? 14 : flags.risky ? 26 : 20,
    turnContract,
    level,
    runId,
    turnCount,
    levelTurn,
    actionText,
    context,
  };
}

export function __debugMakeScene(args) {
  return makeScene(args);
}

async function selectRunOpeningLevel(options = {}) {
  throwIfAborted(options.signal);
  const requested = normalizeString(options.levelSlug).toLowerCase();
  if (requested && !LEVEL_SLUG_PATTERN.test(requested)) throw new Error('opening_level_identity_invalid');
  const level = requested
    ? await (options.levelLoader ?? getLevelData)(requested, {
      forceRefresh: false, timeoutMs: 4500, retries: 1, fetchBranches: false,
      fetchSupplementary: false, preferWikidot: true, allowMiraheze: false,
      staleWhileRevalidate: true, signal: options.signal,
    })
    : await (options.openingLevelProvider ?? takeOpeningLevel)();
  throwIfAborted(options.signal);
  if (!LEVEL_SLUG_PATTERN.test(String(level?.slug || '')) || (requested && level.slug !== requested)) {
    throw new Error('opening_level_identity_mismatch');
  }
  // The durable operation coordinator must pin a random opening before the
  // first provider call. A reconnect uses that pin, never draws another level.
  await options.onLevelSelected?.(level);
  throwIfAborted(options.signal);
  return level;
}

export async function startRun(options = {}) {
  const runId = crypto.randomUUID();
  const level = await selectRunOpeningLevel(options);
  if (options.recordMemory !== false) rememberLevel(level.slug);

  const openingAction = ENTRY_OBSERVATION_ACTION;
  let scene = await makeScene({
    level,
    runId,
    turnCount: 0,
    levelTurn: 0,
    actionText: openingAction,
    baseDanger: 'medium',
    context: {
      previousAction: '',
      previousOutcome: '',
      previousAnchor: '',
      previousPosition: '',
      previousAnomaly: '',
      entityAwareness: '未知',
      player: { ...startingPlayer },
      inventory: [...startingInventory],
      isContinuation: false,
      levelTurn: 0,
    },
    signal: options?.signal,
    onProgress: options?.onProgress,
    sceneGenerator: options.sceneGenerator ?? generateSceneWithSceneCard,
    writingTaskMode: options.writingTaskMode ?? 'standard',
    generationOperationId: options.generationOperationId ?? '',
    recordMemory: options.recordMemory !== false,
    allowPlayableText: options.allowPlayableText,
    storyKind: 'start',
  });
  scene = options?.skipImages || scene.playableText
    ? await attachFastImages(level, scene, runId, 0, 0, openingAction)
    : await attachImages(level, scene, runId, 0, 0, openingAction);

  return {
    runId,
    player: { ...startingPlayer },
    inventory: [...startingInventory],
    currentLevel: toClientLevel(level),
    currentScene: scene,
    turnCount: 0,
    levelTurn: 0,
    elapsedMinutes: 0,
    transitionWindow: buildTransitionWindow(runId, level.slug),
    visitedLevels: [{ slug: level.slug, title: level.title, visits: 1 }],
    discovered: { entities: [], organizations: [], items: [] },
    narrativeState: scene.narrativeState,
    visualContinuity: scene.visualContinuity,
    difficultyCurve: scene.difficultyCurve,
    entityDirector: scene.entityStatus,
    levelObjectives: level.objectives ?? [],
    history: [],
    logs: [],
    gameMeters: scene.gameMeters ?? INITIAL_METERS,
    turnEvents: scene.turnEvents ?? [],
  };
}

function completedPreviousAction(state = {}, previousScene = {}) {
  // Entry has not completed any action in this visit, including a revisit to
  // a layer found earlier in history. state.action is the action submitted
  // now, never evidence that it already happened.
  const completedLevelTurns = Number(state?.levelTurn ?? 0);
  if (!Number.isInteger(completedLevelTurns) || completedLevelTurns <= 0) return '';
  const previousHistoryEntry = Array.isArray(state?.history) ? state.history.at(-1) : null;
  const historySlug = normalizeString(previousHistoryEntry?.levelSlug).toLowerCase();
  const currentSlug = normalizeString(state?.currentLevel?.slug).toLowerCase();
  if (historySlug) {
    return currentSlug && historySlug === currentSlug
      ? normalizeString(previousHistoryEntry?.action) : '';
  }
  // Legacy records did not always label their history with a layer. The
  // current completed scene is narrower evidence than an unscoped old action.
  // Do not turn a program-owned entrance view into a completed player action.
  const sceneAction = normalizeString(previousScene?.actionText);
  return sceneAction && sceneAction !== ENTRY_OBSERVATION_ACTION ? sceneAction : '';
}

export function buildContinuationContext(state = {}, previousScene = state?.currentScene ?? {}) {
  const entityDir = state?.entityDirector ?? previousScene?.entityStatus ?? {};
  const entityThreatRaw = Number(entityDir?.threat ?? entityDir?.awareness ?? 0);
  const entityAwareness = entityThreatRaw >= 70
    ? '高（近距离）'
    : entityThreatRaw >= 40
      ? '中（接近）'
      : '低（远）';
  const meterHook = Array.isArray(state?.gameMeters?.unresolvedHooks)
    ? state.gameMeters.unresolvedHooks.find((hook) => Number(hook?.ttl ?? 0) > 0)
    : null;
  const activeHook = normalizeString(previousScene?.unresolvedHook) || normalizeString(meterHook?.summary);

  return {
    previousAction: completedPreviousAction(state, previousScene),
    previousOutcome:
      previousScene?.statusText ||
      previousScene?.narrativeState?.lastOutcome ||
      previousScene?.visualContinuity?.mainEvent ||
      '',
    previousAnchor:
      previousScene?.temporaryAnchor ||
      previousScene?.visualContinuity?.anchor ||
      state?.visualContinuity?.anchor ||
      '',
    previousPosition:
      previousScene?.visualContinuity?.position ||
      previousScene?.temporaryAnchor ||
      previousScene?.visualContinuity?.anchor ||
      state?.visualContinuity?.position ||
      state?.visualContinuity?.anchor ||
      '',
    previousAnomaly:
      normalizeString(previousScene?.primaryAnomaly) ||
      normalizeString(previousScene?.visualContinuity?.mainEvent) ||
      '',
    previousEvidence: previousScene?.evidenceLoop ?? {},
    previousChanged: previousScene?.changed ?? [],
    previousStateDelta: previousScene?.stateDelta ?? {},
    previousEntityBehavior: previousScene?.entityBehavior ?? {},
    activeHook,
    previousHook: activeHook,
    previousNarrative: previousScene?.playableText ? '' : String(previousScene?.narrative ?? '').trim(),
    entityAwareness,
    player: state?.player ?? startingPlayer,
    inventory: state?.inventory ?? startingInventory,
    isContinuation: true,
    characterMemories: normalizeCharacterMemories(state?.characterMemories ?? []),
    // The state counts completed actions. This is the next scene, not entry
    // turn zero; do not assign a fresh opening memory to its first action.
    levelTurn: Math.max(0, Number(state?.levelTurn ?? 0) || 0) + 1,
    sourceMaterialHistory: mergeProvidedMaterialHistory(state.currentLevel,
      previousScene.sourceMaterialHistory, previousScene.providedSourceMaterial),
    sourceScope: previousScene.sourceScope ?? null,
    discoveredEntities: state?.discovered?.entities ?? [],
  };
}

function hasUsableLevelSnapshot(level, expectedSlug) {
  return level?.slug === expectedSlug
    && getStableLevelIntro(level).length > 0
    && Boolean(level.sourceContract || level.semanticContract);
}

function awaitingLevelTransition(state, level, runId, options = {}) {
  const excluded = [
    level.slug,
    ...((state?.visitedLevels ?? []).slice(-8).map((entry) => entry.slug)),
    ...memory.recentLevels.slice(-18),
  ];
  const nextLevel = (options.levelPicker ?? pickPlayableLocalLevel)(excluded);
  // Selecting a future destination must never undo a completed current turn.
  if (!nextLevel || nextLevel.slug === level.slug) return null;
  const nextTransitionWindow = buildTransitionWindow(runId, nextLevel.slug);
  return {
    level: toClientLevel(nextLevel),
    awaitingEntry: true,
    transitionHint: `可进入${normalizeString(nextLevel.label, nextLevel.slug)}。点击“进入下一层”后生成开场；当前行动已结算。`,
    nextTransitionWindow,
  };
}

export async function continueStory(state, options = {}) {
  const levelLoader = options.levelLoader ?? getLevelData;
  const runId = normalizeString(state?.runId) || crypto.randomUUID();
  const currentSlug = normalizeString(state?.currentLevel?.slug, levelSeeds[0]?.slug || 'level-0');
  const level = hasUsableLevelSnapshot(state?.currentLevel, currentSlug)
    ? state.currentLevel
    : await levelLoader(currentSlug, {
      forceRefresh: false,
      timeoutMs: 4500,
      retries: 1,
      fetchBranches: false,
      fetchSupplementary: false,
      preferWikidot: true,
      allowMiraheze: false,
      staleWhileRevalidate: true,
    });
  const actionText = normalizeString(state?.action);
  if (!actionText) {
    throw new Error('action_required');
  }

  const previousScene = state?.currentScene ?? {};
  let scene = await makeScene({
    level,
    runId,
    turnCount: Number(state?.turnCount ?? 0),
    levelTurn: Number(state?.levelTurn ?? 0),
    actionText,
    baseDanger: 'medium',
    prevMeters: state?.gameMeters ?? null,
    context: buildContinuationContext(state, previousScene),
    signal: options?.signal,
    onProgress: options?.onProgress,
    sceneGenerator: options.sceneGenerator ?? generateSceneWithSceneCard,
    writingTaskMode: options.writingTaskMode ?? 'standard',
    generationOperationId: options.generationOperationId ?? '',
    recordMemory: options.recordMemory !== false,
    allowPlayableText: options.allowPlayableText,
    storyKind: 'continue',
  });

  const projectedHp = clamp((state?.player?.hp ?? 100) + (scene.effects?.hp ?? 0));
  const projectedSanity = clamp((state?.player?.sanity ?? 100) + (scene.effects?.sanity ?? 0));
  const projectedHydration = clamp((state?.player?.hydration ?? 100) + (scene.effects?.hydration ?? 0));

  if (projectedHp <= 0 || projectedSanity <= 0 || projectedHydration <= 0) {
    scene.death = true;
    scene.danger = 'fatal';
    scene.deathReason =
      projectedHp <= 0
        ? `你在${level.label}中因重伤倒下。`
        : projectedSanity <= 0
          ? `你在${level.label}中因理智崩溃失去行动能力。`
          : `你在${level.label}中因严重脱水死亡。`;
    scene.statusText = '本轮探索结束。';
  }

  scene = options?.skipImages || scene.playableText
    ? await attachFastImages(level, scene, runId, Number(state?.turnCount ?? 0) + 1, Number(state?.levelTurn ?? 0) + 1, actionText)
    : await attachImages(level, scene, runId, Number(state?.turnCount ?? 0) + 1, Number(state?.levelTurn ?? 0) + 1, actionText);

  const transitionWindow = state?.transitionWindow ?? buildTransitionWindow(runId, level.slug);
  const reachedSoft = Number(state?.levelTurn ?? 0) + 1 >= Number(transitionWindow.soft ?? 4);
  const reachedHard = Number(state?.levelTurn ?? 0) + 1 >= Number(transitionWindow.hard ?? 6);
  const shouldTransition = !scene.death && (reachedHard || (reachedSoft && scene.danger !== 'low'));

  if (!shouldTransition) {
    return {
      scene,
      ...playableImageContext(scene, level, runId, state),
      rawModelScene: null,
      nextLevel: null,
      nextTransitionWindow: transitionWindow,
      narrativeState: scene.narrativeState,
      visualContinuity: scene.visualContinuity,
      difficultyCurve: scene.difficultyCurve,
      entityDirector: scene.entityStatus,
      levelObjectives: state?.levelObjectives ?? [],
      gameMeters: scene.gameMeters,
      turnEvents: scene.turnEvents,
    };
  }

  const nextLevel = awaitingLevelTransition(state, level, runId, options);

  return {
    scene,
    ...playableImageContext(scene, level, runId, state),
    rawModelScene: null,
    nextLevel,
    ...(!nextLevel ? { transitionUnavailable: true } : {}),
    nextTransitionWindow: nextLevel?.nextTransitionWindow ?? transitionWindow,
    narrativeState: scene.narrativeState,
    visualContinuity: scene.visualContinuity,
    difficultyCurve: scene.difficultyCurve,
    entityDirector: scene.entityStatus,
    levelObjectives: state?.levelObjectives ?? [],
    gameMeters: scene.gameMeters,
    turnEvents: scene.turnEvents,
  };
}

export async function startRunStreaming(emit, options = {}) {
  const signal = options?.signal;
  throwIfAborted(signal);
  const runId = crypto.randomUUID();
  const turnId = crypto.randomUUID();
  const level = await selectRunOpeningLevel(options);
  if (options.recordMemory !== false) rememberLevel(level.slug);

  const openingAction = ENTRY_OBSERVATION_ACTION;
  const meta = makeSceneMeta({
    level,
    runId,
    turnCount: 0,
    levelTurn: 0,
    actionText: openingAction,
    baseDanger: 'medium',
    context: {
      previousAction: '',
      previousOutcome: '',
      previousAnchor: '',
      previousAnomaly: '',
      entityAwareness: '未知',
      player: { ...startingPlayer },
      inventory: [...startingInventory],
      isContinuation: false,
      levelTurn: 0,
    },
  });

  const basePayload = {
    runId,
    player: { ...startingPlayer },
    inventory: [...startingInventory],
    currentLevel: toClientLevel(level),
    turnCount: 0,
    levelTurn: 0,
    elapsedMinutes: 0,
    transitionWindow: buildTransitionWindow(runId, level.slug),
    visitedLevels: [{ slug: level.slug, title: level.title, visits: 1 }],
    discovered: { entities: [], organizations: [], items: [] },
    narrativeState: meta.narrativeState,
    visualContinuity: meta.visualContinuity,
    difficultyCurve: meta.difficultyCurve,
    entityDirector: meta.entityStatus,
    levelObjectives: level.objectives ?? [],
    history: [],
    logs: [],
    gameMeters: INITIAL_METERS,
  };

  // 开局动作也遵守同一套“先授权、后状态、再事件”的结算顺序。
  const {
    updatedMeters: openingMeters,
    turnEvents: openingEvents,
    eventConstraint: openingConstraint,
    turnContract: openingTurnContract,
  } = resolveTurnMechanics({
    level,
    context: meta.context,
    actionText: openingAction,
    prevMeters: INITIAL_METERS,
    actionType: meta.danger,
    levelTurn: 0,
  });
  meta.turnContract = openingTurnContract;
  meta.imagePrompts = buildImagePrompts(level, openingAction, meta.seed, 0, openingTurnContract);
  const openingSceneImages = (await attachFastImages(level, meta, runId, 0, 0, openingAction)).sceneImages;
  throwIfAborted(signal);

  emitStream(emit, signal, 'meta', {
    turnId,
    ...basePayload,
    currentScene: {
      ...toPublicSceneMeta(meta),
      textContractVersion: TEXT_CONTRACT_VERSION,
      statusText: '',
      impressionQuote: '',
      levelIntro: getStableLevelIntro(level),
      levelIntroVersion: LEVEL_INTRO_VERSION,
      sceneImages: openingSceneImages,
      narrative: '',
      situation: '',
      suggestedActions: [],
      effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
    },
  });

  const emitGenerationProgress = (data) => emitStream(emit, signal, 'progress', {
    turnId,
    levelSlug: level.slug,
    levelLabel: level.label,
    ...data,
  });

  // 使用新系统生成开场
  const generated = await generateTurnText(options.sceneGenerator ?? generateSceneWithSceneCard, {
    writingTaskMode: options.writingTaskMode ?? 'standard',
    singleDraft: process.env.TEXT_DRAFTING_MODE !== 'blocks',
    chapterDrafting: process.env.TEXT_DRAFTING_MODE === 'chapters',
    level,
    actionText: openingAction,
    context: meta.context,
    turnContract: openingTurnContract,
    eventConstraint: openingConstraint,
    signal,
    onProgress: emitGenerationProgress,
  }, { ...options, kind: 'start' });
  throwIfAborted(signal);
  const extras = generatedSceneExtras(generated);

  const actionFeedback = { ...meta.actionFeedback };
  if (generated.feedbackSummary) actionFeedback.summary = generated.feedbackSummary;
  // No player action has elapsed yet, including hook TTL and quiet streaks.
  const finalMeters = openingMeters;
  const openingTurnEvents = serializeTurnEvents(openingEvents);
  let fullScene = buildStreamingScene({
    level,
    meta,
    generated,
    extras,
    actionFeedback,
    sceneImages: openingSceneImages,
    gameMeters: finalMeters,
    turnEvents: openingTurnEvents,
  });
  emitStream(emit, signal, 'narrative', { turnId, scene: fullScene, ...fullScene });

  // 正文先到达；开场图片暂不生成（新系统会在后续回合带 SceneCard 时用三镜头）
  const renderedOpeningImages = [];
  fullScene = { ...fullScene, sceneImages: renderedOpeningImages };
  emitStream(emit, signal, 'images', { turnId, sceneImages: renderedOpeningImages });

  if (options.recordMemory !== false && !generated.playableText) {
    rememberOpening(fullScene.narrative);
    rememberSentences(fullScene.narrative);
    rememberSentences(fullScene.situation);
  }

  emitStream(emit, signal, 'complete', { turnId, ...basePayload, currentScene: fullScene, narrativeState: meta.narrativeState, visualContinuity: generated.playableText ? fullScene.visualContinuity : meta.visualContinuity, difficultyCurve: meta.difficultyCurve, entityDirector: meta.entityStatus, gameMeters: finalMeters, turnEvents: openingTurnEvents });
}

export async function continueStoryStreaming(state, emit, options = {}) {
  const signal = options?.signal;
  const levelLoader = options.levelLoader ?? getLevelData;
  throwIfAborted(signal);
  const runId = normalizeString(state?.runId) || crypto.randomUUID();
  const turnId = crypto.randomUUID();
  const currentSlug = normalizeString(state?.currentLevel?.slug, levelSeeds[0]?.slug || 'level-0');
  const savedLevel = state?.currentLevel;
  const savedLevelIsUsable = hasUsableLevelSnapshot(savedLevel, currentSlug);
  const level = savedLevelIsUsable
    ? savedLevel
    : await levelLoader(currentSlug, {
      forceRefresh: false,
      timeoutMs: 4500,
      retries: 1,
      fetchBranches: false,
      fetchSupplementary: false,
      preferWikidot: true,
      allowMiraheze: false,
      staleWhileRevalidate: true,
      signal,
    });
  throwIfAborted(signal);
  const actionText = normalizeString(state?.action);
  if (!actionText) {
    throw new Error('action_required');
  }

  const previousScene = state?.currentScene ?? {};
  const context = buildContinuationContext(state, previousScene);

  const meta = makeSceneMeta({
    level,
    runId,
    turnCount: Number(state?.turnCount ?? 0),
    levelTurn: Number(state?.levelTurn ?? 0),
    actionText,
    baseDanger: 'medium',
    context,
  });
  const {
    updatedMeters,
    turnEvents,
    eventConstraint,
    turnContract,
  } = resolveTurnMechanics({
    level,
    context,
    actionText,
    prevMeters: state?.gameMeters ?? INITIAL_METERS,
    actionType: meta.danger,
    levelTurn: Number(state?.levelTurn ?? 0),
  });
  assertCurrentRoute(turnContract);
  if (savedLevelIsUsable && options.refreshLevel !== false) {
    void levelLoader(currentSlug, {
      forceRefresh: true,
      timeoutMs: 4500,
      retries: 1,
      fetchBranches: false,
      fetchSupplementary: false,
      preferWikidot: true,
      allowMiraheze: false,
      staleWhileRevalidate: false,
    }).catch(() => {});
  }
  meta.turnContract = turnContract;
  meta.imagePrompts = buildImagePrompts(level, actionText, meta.seed, Number(state?.levelTurn ?? 0), turnContract);

  emitStream(emit, signal, 'meta', { turnId, actionFeedback: meta.actionFeedback, narrativeState: meta.narrativeState, entityStatus: meta.entityStatus, visualContinuity: meta.visualContinuity, difficultyCurve: meta.difficultyCurve, danger: meta.danger, statusText: meta.statusText, sceneTitle: meta.sceneTitle, impressionQuote: meta.impressionQuote });

  const emitGenerationProgress = (data) => emitStream(emit, signal, 'progress', {
    turnId,
    levelSlug: level.slug,
    levelLabel: level.label,
    ...data,
  });
  const sceneKey = `${runId}:${level.slug}:${Number(state?.turnCount ?? 0)}:${Number(state?.levelTurn ?? 0)}:${hashString(actionText)}`;

  // 使用新系统生成场景
  const generated = await generateTurnText(options.sceneGenerator ?? generateSceneWithSceneCard, {
    writingTaskMode: options.writingTaskMode ?? 'standard',
    singleDraft: process.env.TEXT_DRAFTING_MODE !== 'blocks',
    chapterDrafting: process.env.TEXT_DRAFTING_MODE === 'chapters',
    level,
    actionText,
    context,
    turnContract,
    eventConstraint,
    signal,
    onProgress: emitGenerationProgress,
  }, { ...options, kind: 'continue' });
  throwIfAborted(signal);
  const extras = generatedSceneExtras(generated);
  const currentHook = extractHookFromScene(generated, turnEvents);
  const finalMeters = {
    ...updatedMeters,
    unresolvedHooks: advanceHooks(updatedMeters.unresolvedHooks, currentHook),
  };
  const serializedEvents = serializeTurnEvents(turnEvents);

  const actionFeedback = { ...meta.actionFeedback };
  if (generated.feedbackSummary) actionFeedback.summary = generated.feedbackSummary;
  const fastSceneImages = buildOpeningScene(level, { sceneKey: `fast:${sceneKey}` }).sceneImages;
  let fullScene = buildStreamingScene({
    level,
    meta,
    generated,
    extras,
    actionFeedback,
    sceneImages: fastSceneImages,
    gameMeters: finalMeters,
    turnEvents: serializedEvents,
    showLevelIntro: false,
  });
  fullScene.actionText = actionText;
  if (options.generationOperationId) {
    fullScene.generationOperationId = options.generationOperationId;
    fullScene.imageGenerationOperationId = options.generationOperationId;
  }
  emitStream(emit, signal, 'narrative', { turnId, scene: fullScene, ...fullScene });

  // 图片由 attachImages 处理（三镜头系统），流式路径暂不生成
  const renderedSceneImages = [];
  fullScene = { ...fullScene, sceneImages: renderedSceneImages };
  emitStream(emit, signal, 'images', { turnId, sceneImages: renderedSceneImages });

  const projectedHp = clamp((state?.player?.hp ?? 100) + (generated.effects.hp ?? 0));
  const projectedSanity = clamp((state?.player?.sanity ?? 100) + (generated.effects.sanity ?? 0));
  const projectedHydration = clamp((state?.player?.hydration ?? 100) + (generated.effects.hydration ?? 0));

  if (projectedHp <= 0 || projectedSanity <= 0 || projectedHydration <= 0) {
    fullScene.death = true;
    fullScene.danger = 'fatal';
    fullScene.deathReason = projectedHp <= 0
      ? `你在${level.label}中因重伤倒下。`
      : projectedSanity <= 0
        ? `你在${level.label}中因理智崩溃失去行动能力。`
        : `你在${level.label}中因严重脱水死亡。`;
    fullScene.statusText = '本轮探索结束。';
  }

  if (options.recordMemory !== false && !generated.playableText) {
    rememberOpening(fullScene.narrative);
    rememberSentences(fullScene.narrative);
    rememberSentences(fullScene.situation);
  }

  const transitionWindow = state?.transitionWindow ?? buildTransitionWindow(runId, level.slug);
  const reachedSoft = Number(state?.levelTurn ?? 0) + 1 >= Number(transitionWindow.soft ?? 4);
  const reachedHard = Number(state?.levelTurn ?? 0) + 1 >= Number(transitionWindow.hard ?? 6);
  const shouldTransition = !fullScene.death && (reachedHard || (reachedSoft && fullScene.danger !== 'low'));

  if (!shouldTransition) {
    emitStream(emit, signal, 'complete', {
      turnId,
      scene: fullScene,
      ...playableImageContext(fullScene, level, runId, state),
      rawModelScene: null,
      nextLevel: null,
      nextTransitionWindow: transitionWindow,
      narrativeState: meta.narrativeState,
      visualContinuity: generated.playableText ? fullScene.visualContinuity : meta.visualContinuity,
      difficultyCurve: meta.difficultyCurve,
      entityDirector: meta.entityStatus,
      levelObjectives: state?.levelObjectives ?? [],
      gameMeters: finalMeters,
      turnEvents: serializedEvents,
    });
    return;
  }

  const nextLevel = awaitingLevelTransition(state, level, runId, options);

  emitStream(emit, signal, 'complete', {
    turnId,
    scene: fullScene,
    ...playableImageContext(fullScene, level, runId, state),
    rawModelScene: null,
    nextLevel,
    ...(!nextLevel ? { transitionUnavailable: true } : {}),
    nextTransitionWindow: nextLevel?.nextTransitionWindow ?? transitionWindow,
    narrativeState: meta.narrativeState,
    visualContinuity: generated.playableText ? fullScene.visualContinuity : meta.visualContinuity,
    difficultyCurve: meta.difficultyCurve,
    entityDirector: meta.entityStatus,
    levelObjectives: state?.levelObjectives ?? [],
    gameMeters: finalMeters,
    turnEvents: serializedEvents,
  });
}

function pendingTransitionTarget(state = {}) {
  const pending = state.pendingTransition;
  const fromSlug = normalizeString(pending?.fromLevel?.slug).toLowerCase();
  const targetSlug = normalizeString(pending?.toLevel?.slug).toLowerCase();
  const currentSlug = normalizeString(state.currentLevel?.slug).toLowerCase();
  const waiting = Number(pending?.version) === 2 && pending?.awaitingEntry === true;
  // Old complete pending saves can be regenerated under an explicit entry
  // operation. Their stored prose/source snapshots are never current proof.
  const legacyComplete = pending?.nextScene && typeof pending.nextScene === 'object';
  if (!normalizeString(state.runId) || !state.currentScene || state.currentScene.death
    || !Number.isInteger(Number(state.turnCount)) || Number(state.turnCount) < 0
    || !LEVEL_SLUG_PATTERN.test(currentSlug) || fromSlug !== currentSlug
    || !LEVEL_SLUG_PATTERN.test(targetSlug) || targetSlug === currentSlug
    || (!waiting && !legacyComplete)) {
    throw Object.assign(new Error('pending_transition_invalid'), { code: 'TRANSITION_PENDING_INVALID', retryable: false });
  }
  return targetSlug;
}

async function loadPendingTransitionLevel(state, options = {}) {
  const slug = pendingTransitionTarget(state);
  throwIfAborted(options.signal);
  // Only the server's source loader supplies target facts. A pending client
  // descriptor selects an identity, not the lore or an already-written scene.
  const level = await (options.levelLoader ?? getLevelData)(slug, {
    forceRefresh: false,
    timeoutMs: 4500,
    retries: 1,
    fetchBranches: false,
    fetchSupplementary: false,
    preferWikidot: true,
    allowMiraheze: false,
    staleWhileRevalidate: true,
    signal: options.signal,
  });
  throwIfAborted(options.signal);
  if (!hasUsableLevelSnapshot(level, slug) || !hasCompleteLore(level)) {
    throw Object.assign(new Error('pending_transition_source_unavailable'), { code: 'TRANSITION_SOURCE_UNAVAILABLE', retryable: false });
  }
  return level;
}

function buildPendingEntryContext(state = {}) {
  return {
    // Prior room-local results are history, not the destination's current
    // state. In particular protagonist continuity also reads these fields
    // when isContinuation is false, so do not send the old action/outcome.
    previousAction: '',
    previousOutcome: '',
    previousAnchor: '',
    previousPosition: '',
    previousAnomaly: '',
    entityAwareness: '未知',
    player: { ...(state.player ?? {}) },
    inventory: (state.inventory ?? []).map((item) => ({ ...item })),
    characterMemories: normalizeCharacterMemories(state.characterMemories ?? []),
    isContinuation: false,
    levelTurn: 0,
  };
}

function pendingEntrySave(state, level, scene) {
  return {
    ...state,
    currentLevel: toClientLevel(level),
    currentScene: scene,
    // Entry is not a new run or a second exploration action. The current
    // turn was already settled, including its items, status and memories.
    runId: state.runId,
    player: state.player,
    inventory: state.inventory,
    characterMemories: normalizeCharacterMemories(state.characterMemories ?? []),
    turnCount: state.turnCount,
    levelTurn: 0,
    pendingTransition: null,
    transitionWindow: buildTransitionWindow(state.runId, level.slug),
    visitedLevels: touchVisited(state.visitedLevels ?? [], level),
    narrativeState: scene.narrativeState,
    visualContinuity: scene.visualContinuity,
    difficultyCurve: scene.difficultyCurve,
    entityDirector: scene.entityStatus,
    levelObjectives: level.objectives ?? [],
    gameMeters: scene.gameMeters,
    turnEvents: scene.turnEvents,
    history: state.history ?? [],
    logs: state.logs ?? [],
  };
}

async function generatePendingEntryScene(state, level, options = {}) {
  const actionText = ENTRY_OBSERVATION_ACTION;
  const scene = await makeScene({
    level,
    runId: state.runId,
    turnCount: Number(state.turnCount),
    levelTurn: 0,
    actionText,
    baseDanger: 'medium',
    context: buildPendingEntryContext(state),
    prevMeters: INITIAL_METERS,
    signal: options.signal,
    onProgress: options.onProgress,
    sceneGenerator: options.sceneGenerator ?? generateSceneWithSceneCard,
    writingTaskMode: options.writingTaskMode ?? 'standard',
    generationOperationId: options.generationOperationId ?? '',
    recordMemory: options.recordMemory !== false,
    allowPlayableText: options.allowPlayableText,
    storyKind: 'transition',
  });
  throwIfAborted(options.signal);
  if (options.recordMemory !== false) rememberLevel(level.slug);
  return options.skipImages || scene.playableText
    ? attachFastImages(level, scene, state.runId, state.turnCount, 0, actionText)
    : attachImages(level, scene, state.runId, state.turnCount, 0, actionText);
}

export async function enterPendingTransition(state, options = {}) {
  const level = await loadPendingTransitionLevel(state, options);
  const scene = await generatePendingEntryScene(state, level, options);
  throwIfAborted(options.signal);
  return pendingEntrySave(state, level, scene);
}

export async function enterPendingTransitionStreaming(state, emit, options = {}) {
  const signal = options.signal;
  const level = await loadPendingTransitionLevel(state, options);
  const turnId = crypto.randomUUID();
  const openingContext = buildPendingEntryContext(state);
  const meta = makeSceneMeta({ level, runId: state.runId, turnCount: Number(state.turnCount),
    levelTurn: 0, actionText: ENTRY_OBSERVATION_ACTION, context: openingContext });
  emitStream(emit, signal, 'meta', {
    turnId,
    ...pendingEntrySave(state, level, {
      ...toPublicSceneMeta(meta),
      textContractVersion: TEXT_CONTRACT_VERSION,
      actionText: ENTRY_OBSERVATION_ACTION,
      ...(options.generationOperationId ? { generationOperationId: options.generationOperationId,
        imageGenerationOperationId: options.generationOperationId } : {}),
      levelIntro: getStableLevelIntro(level),
      levelIntroVersion: LEVEL_INTRO_VERSION,
      narrative: '', situation: '', suggestedActions: [], sceneImages: [],
      effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
    }),
  });
  const scene = await generatePendingEntryScene(state, level, {
    ...options,
    skipImages: true,
    onProgress: (data) => {
      options.onProgress?.(data);
      emitStream(emit, signal, 'progress', { turnId, levelSlug: level.slug, levelLabel: level.label, ...data });
    },
  });
  emitStream(emit, signal, 'narrative', { turnId, scene, ...scene });
  emitStream(emit, signal, 'images', { turnId, sceneImages: scene.sceneImages });
  const save = pendingEntrySave(state, level, scene);
  emitStream(emit, signal, 'complete', { turnId, ...save });
  return save;
}
