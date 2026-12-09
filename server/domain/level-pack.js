/**
 * Level Pack - 层级资产包系统
 *
 * 双层资产库架构：
 * 1. 基础图库：每个层级预生成 18-30 张图片
 * 2. 动态缓存：运行时生成的图片
 *
 * 优先从基础图库匹配，减少实时生成
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getVisualBible, buildLevelBaseImagePrompts } from '../domain/visual-bible.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LEVEL_PACKS_DIR = path.resolve(__dirname, '../../.cache/level-packs');

/**
 * LevelPack 结构
 * @typedef {Object} LevelPack
 * @property {string} slug - 层级标识
 * @property {Object} visualBible - 视觉规范
 * @property {Object} facts - 层级事实
 * @property {Object} images - 图片资产
 * @property {string} version - 版本号
 * @property {string} createdAt - 创建时间
 */

/**
 * 加载层级资产包
 * @param {string} levelSlug
 * @returns {Promise<LevelPack|null>}
 */
export async function loadLevelPack(levelSlug) {
  const packDir = path.join(LEVEL_PACKS_DIR, levelSlug);
  const manifestPath = path.join(packDir, 'manifest.json');

  try {
    const manifestContent = await fs.readFile(manifestPath, 'utf-8');
    const manifest = JSON.parse(manifestContent);

    // 验证版本
    if (!manifest.version || manifest.version < 1) {
      console.warn(`[level-pack] ${levelSlug} 版本过旧，需要重新生成`);
      return null;
    }

    return manifest;
  } catch (error) {
    // 资产包不存在
    return null;
  }
}

/**
 * 读取层级资产包中的图片文件（带路径穿越防护）
 * @param {string} levelSlug
 * @param {string} filename
 * @returns {Promise<{buffer: Buffer, contentType: string}|null>}
 */
export async function readLevelPackImage(levelSlug, filename) {
  // 严格校验：slug 和 filename 只允许安全字符，防止路径穿越
  if (!/^[a-z0-9-]+$/i.test(levelSlug)) return null;
  if (!/^[a-z0-9-]+\.(png|jpg|jpeg|webp)$/i.test(filename)) return null;

  const imagePath = path.join(LEVEL_PACKS_DIR, levelSlug, 'images', filename);

  // 确认解析后的路径仍在预期目录内
  const expectedDir = path.join(LEVEL_PACKS_DIR, levelSlug, 'images');
  if (!imagePath.startsWith(expectedDir)) return null;

  try {
    const buffer = await fs.readFile(imagePath);
    const ext = path.extname(filename).toLowerCase();
    const contentType =
      ext === '.png' ? 'image/png'
        : ext === '.webp' ? 'image/webp'
          : 'image/jpeg';
    return { buffer, contentType };
  } catch {
    return null;
  }
}

/**
 * 从层级资产包中匹配图片
 * @param {string} levelSlug
 * @param {Object} beat - 视觉节拍
 * @returns {Promise<Object|null>}
 */
export async function matchImageFromPack(levelSlug, beat) {
  const pack = await loadLevelPack(levelSlug);

  if (!pack || !pack.images) {
    return null;
  }

  // 节拍类型 → 图库类型映射
  // SceneCard 视觉节拍用 space/evidence/pressure；
  // 图库按 space/detail/pressure/exit 存储。evidence 对应 detail。
  const packType = mapBeatTypeToPackType(beat.type);

  // 根据节拍类型获取候选图片
  const candidates = pack.images[packType] || [];

  if (candidates.length === 0) {
    return null;
  }

  // 简单匹配：根据主题关键词
  const subject = beat.subject.toLowerCase();
  const keywords = extractKeywords(subject);

  // 查找包含关键词的图片
  for (const candidate of candidates) {
    const tags = (candidate.tags || []).map((t) => t.toLowerCase());

    for (const keyword of keywords) {
      if (tags.includes(keyword) || candidate.description?.toLowerCase().includes(keyword)) {
        // 找到匹配，返回图片信息
        return {
          url: `/api/images/level-pack/${levelSlug}/${candidate.filename}`,
          source: 'level_pack',
          caption: candidate.description || beat.subject,
          alt: beat.subject,
          metadata: {
            packVersion: pack.version,
            filename: candidate.filename,
          },
        };
      }
    }
  }

  // 如果没有关键词匹配，返回该类型的第一张图片
  const fallback = candidates[0];
  return {
    url: `/api/images/level-pack/${levelSlug}/${fallback.filename}`,
    source: 'level_pack',
    caption: fallback.description || beat.subject,
    alt: beat.subject,
    metadata: {
      packVersion: pack.version,
      filename: fallback.filename,
    },
  };
}

/**
 * 节拍类型 → 图库存储类型
 * space/pressure 同名；evidence 对应细节图库 detail
 */
function mapBeatTypeToPackType(beatType) {
  switch (beatType) {
    case 'evidence':
      return 'detail';
    case 'space':
    case 'pressure':
    case 'exit':
    case 'detail':
      return beatType;
    default:
      return beatType;
  }
}

/**
 * 从主题中提取关键词
 */
function extractKeywords(subject) {
  const keywords = [];

  // 常见物体关键词
  const objects = [
    '走廊', '门', '墙', '地面', '天花板', '灯', '光',
    '水', '平台', '楼梯', '窗', '房间', '通道',
    '管道', '阀门', '蒸汽', '柱子', '阴影',
  ];

  for (const obj of objects) {
    if (subject.includes(obj)) {
      keywords.push(obj);
    }
  }

  // 状态关键词
  const states = ['熄灭', '闪烁', '破损', '老旧', '潮湿', '生锈'];

  for (const state of states) {
    if (subject.includes(state)) {
      keywords.push(state);
    }
  }

  return keywords;
}

/**
 * 创建空的层级资产包
 * @param {string} levelSlug
 * @returns {Promise<LevelPack>}
 */
export async function createEmptyLevelPack(levelSlug) {
  const packDir = path.join(LEVEL_PACKS_DIR, levelSlug);
  const imagesDir = path.join(packDir, 'images');

  // 创建目录
  await fs.mkdir(packDir, { recursive: true });
  await fs.mkdir(imagesDir, { recursive: true });

  const visualBible = getVisualBible(levelSlug);

  const pack = {
    slug: levelSlug,
    version: 1,
    createdAt: new Date().toISOString(),
    visualBible,
    facts: {},
    images: {
      space: [],
      detail: [],
      pressure: [],
      exit: [],
    },
  };

  // 保存 manifest
  const manifestPath = path.join(packDir, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(pack, null, 2), 'utf-8');

  return pack;
}

/**
 * 向资产包添加图片
 * @param {string} levelSlug
 * @param {string} type - space/detail/pressure/exit
 * @param {Buffer} imageBuffer
 * @param {Object} metadata
 * @returns {Promise<void>}
 */
export async function addImageToPack(levelSlug, type, imageBuffer, metadata = {}) {
  let pack = await loadLevelPack(levelSlug);

  if (!pack) {
    pack = await createEmptyLevelPack(levelSlug);
  }

  // 生成文件名
  const imageCount = pack.images[type]?.length || 0;
  const filename = `${type}-${String(imageCount + 1).padStart(3, '0')}.png`;
  const imagePath = path.join(LEVEL_PACKS_DIR, levelSlug, 'images', filename);

  // 保存图片文件
  await fs.writeFile(imagePath, imageBuffer);

  // 更新 manifest
  if (!pack.images[type]) {
    pack.images[type] = [];
  }

  pack.images[type].push({
    filename,
    description: metadata.description || '',
    tags: metadata.tags || [],
    prompt: metadata.prompt || '',
    addedAt: new Date().toISOString(),
  });

  // 保存更新后的 manifest
  const manifestPath = path.join(LEVEL_PACKS_DIR, levelSlug, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(pack, null, 2), 'utf-8');
}

/**
 * 获取资产包统计信息
 * @param {string} levelSlug
 * @returns {Promise<Object>}
 */
export async function getLevelPackStats(levelSlug) {
  const pack = await loadLevelPack(levelSlug);

  if (!pack) {
    return {
      exists: false,
      slug: levelSlug,
      total: 0,
    };
  }

  const counts = {
    space: pack.images.space?.length || 0,
    detail: pack.images.detail?.length || 0,
    pressure: pack.images.pressure?.length || 0,
    exit: pack.images.exit?.length || 0,
  };

  return {
    exists: true,
    slug: levelSlug,
    version: pack.version,
    createdAt: pack.createdAt,
    counts,
    total: Object.values(counts).reduce((sum, n) => sum + n, 0),
  };
}

/**
 * 列出所有层级资产包
 * @returns {Promise<Array<Object>>}
 */
export async function listAllLevelPacks() {
  try {
    const entries = await fs.readdir(LEVEL_PACKS_DIR, { withFileTypes: true });
    const packs = [];

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const stats = await getLevelPackStats(entry.name);
        if (stats.exists) {
          packs.push(stats);
        }
      }
    }

    return packs;
  } catch (error) {
    return [];
  }
}

/**
 * 批量生成层级基础图库（命令行工具）
 * @param {string} levelSlug
 * @param {Function} generateImageFn - 图片生成函数
 * @returns {Promise<void>}
 */
export async function buildLevelPackImages(levelSlug, generateImageFn) {
  console.log(`[level-pack] 开始为 ${levelSlug} 生成基础图库...`);

  const pack = await loadLevelPack(levelSlug) || await createEmptyLevelPack(levelSlug);
  const prompts = buildLevelBaseImagePrompts(levelSlug);

  let generated = 0;
  let failed = 0;

  for (const promptSpec of prompts) {
    try {
      console.log(`[level-pack] 生成 ${promptSpec.type} #${promptSpec.slot + 1}...`);

      const imageBuffer = await generateImageFn(promptSpec.prompt);

      await addImageToPack(levelSlug, promptSpec.type, imageBuffer, {
        description: extractDescription(promptSpec.prompt),
        tags: extractTags(promptSpec.prompt),
        prompt: promptSpec.prompt,
      });

      generated++;
      console.log(`[level-pack] ✓ 已生成 ${generated}/${prompts.length}`);

    } catch (error) {
      failed++;
      console.error(`[level-pack] ✗ 生成失败:`, error.message);
    }
  }

  console.log(`[level-pack] 完成: 成功 ${generated}, 失败 ${failed}`);
}

/**
 * 从提示词中提取描述
 */
function extractDescription(prompt) {
  // 提取主题部分
  const match = prompt.match(/([^，。]+)/);
  return match ? match[1] : prompt.slice(0, 50);
}

/**
 * 从提示词中提取标签
 */
function extractTags(prompt) {
  const tags = [];

  const keywords = [
    '走廊', '门', '墙', '地面', '灯', '光', '水', '平台',
    '楼梯', '窗', '房间', '管道', '阴影', '细节', '全景',
  ];

  for (const keyword of keywords) {
    if (prompt.includes(keyword)) {
      tags.push(keyword);
    }
  }

  return tags;
}
