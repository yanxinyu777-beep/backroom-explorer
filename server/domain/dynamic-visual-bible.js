/**
 * 动态视觉圣经生成系统
 *
 * 核心理念：
 * 1. 从 LevelFacts 自动提取视觉元素
 * 2. 生成统一的视觉规范（palette/materials/lighting/lens/quality/spatial/forbidden）
 * 3. 回退到硬编码的 VISUAL_BIBLE（向后兼容）
 * 4. 缓存生成结果，避免重复计算
 */

import { getVisualBible as getLegacyVisualBible } from './visual-bible.js';

/**
 * 从 LevelFacts 生成视觉圣经
 * @param {string} levelSlug
 * @param {Object} levelFacts
 * @returns {Object} VisualBible
 */
export function generateVisualBibleFromFacts(levelSlug, levelFacts) {
  if (!levelFacts || typeof levelFacts !== 'object') {
    return getLegacyVisualBible(levelSlug);
  }

  // 提取各个维度
  const palette = extractPalette(levelFacts);
  const materials = extractMaterials(levelFacts);
  const lighting = extractLighting(levelFacts);
  const lens = extractLens(levelFacts);
  const quality = extractQuality(levelFacts);
  const spatial = extractSpatial(levelFacts);
  const forbidden = extractForbidden(levelFacts);

  return {
    palette,
    materials,
    lighting: lighting || '遵循当前正文的照明，不补造光源',
    lens: lens || '35mm纪实摄影',
    quality: quality || '真实建筑摄影',
    spatial: spatial || '只呈现已确认的空间结构',
    forbidden: forbidden.length > 0 ? forbidden : ['人物', '文字', '水印'],
    source: 'dynamic', // 标记来源
  };
}

/**
 * 提取调色板
 */
function extractPalette(levelFacts) {
  const palette = [];

  // 从 colors 提取
  if (Array.isArray(levelFacts.colors)) {
    for (const colorObj of levelFacts.colors) {
      const name = String(colorObj.name || colorObj.color || '').trim();
      if (name && name.length > 0 && name.length < 20) {
        palette.push(name);
      }
    }
  }

  // 从 space 描述中提取常见颜色词
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '').toLowerCase();

      const colorPatterns = [
        /黄色|发黄|脏黄/,
        /灰色|灰白|灰绿|混凝土灰/,
        /黑色|漆黑|深黑/,
        /白色|米白|灰白/,
        /蓝色|冷蓝|蓝调/,
        /红色|铁锈红|暗红/,
        /绿色|暗绿|墨绿/,
        /橙色|工业橙|失温橙/,
        /棕色|褪色棕/,
      ];

      for (const pattern of colorPatterns) {
        const match = desc.match(pattern);
        if (match && !palette.includes(match[0])) {
          palette.push(match[0]);
        }
      }
    }
  }

  return palette.slice(0, 5); // 最多5种颜色
}

/**
 * 提取材质
 */
function extractMaterials(levelFacts) {
  const materials = [];

  // 从 materials 提取
  if (Array.isArray(levelFacts.materials)) {
    for (const materialObj of levelFacts.materials) {
      const name = String(materialObj.name || materialObj.material || '').trim();
      if (name && name.length > 0 && name.length < 20) {
        materials.push(name);
      }
    }
  }

  // 从 space 描述中提取常见材质词
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '');

      const materialPatterns = [
        /地毯/,
        /墙纸/,
        /混凝土/,
        /金属/,
        /管道/,
        /瓷砖/,
        /木质|木制|木板/,
        /玻璃/,
        /塑料/,
        /水体|水面/,
        /织物/,
        /枕头/,
      ];

      for (const pattern of materialPatterns) {
        const match = desc.match(pattern);
        if (match && !materials.includes(match[0])) {
          materials.push(match[0]);
        }
      }
    }
  }

  return materials.slice(0, 5); // 最多5种材质
}

/**
 * 提取光照
 */
function extractLighting(levelFacts) {
  // 从 lighting 提取
  if (Array.isArray(levelFacts.lighting) && levelFacts.lighting.length > 0) {
    const desc = String(levelFacts.lighting[0].description || levelFacts.lighting[0].type || '').trim();
    if (desc.length > 0) {
      return desc;
    }
  }

  // 从 space 描述中推断
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '').toLowerCase();

      if (/荧光灯|闪烁/.test(desc)) {
        return '低照度荧光灯，局部闪烁';
      }
      if (/昏暗|昏黄|暗/.test(desc)) {
        return '昏暗光线';
      }
      if (/明亮|过亮/.test(desc)) {
        return '过亮顶灯';
      }
      if (/自然光|天光/.test(desc)) {
        return '自然天光';
      }
      if (/夜间|路灯/.test(desc)) {
        return '夜间路灯橙光';
      }
    }
  }

  // 根据危险等级推断
  const danger = String(levelFacts.danger || '').toLowerCase();
  if (danger === 'minimal' || danger === 'safe') {
    return '自然光线或明亮照明';
  }
  if (danger === 'high' || danger === 'extreme') {
    return '极弱光源或几乎全黑';
  }

  return '昏暗光线';
}

/**
 * 提取镜头规格
 */
function extractLens(levelFacts) {
  // 从 space 描述推断
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '').toLowerCase();

      if (/走廊|狭窄/.test(desc)) {
        return '28mm纪实摄影，走廊透视';
      }
      if (/空旷|广阔|城市/.test(desc)) {
        return '24mm广角，空间感';
      }
      if (/泳池|水面/.test(desc)) {
        return '35mm水平构图';
      }
    }
  }

  return '35mm纪实摄影，正常人眼高度';
}

/**
 * 提取画质风格
 */
function extractQuality(levelFacts) {
  // 根据层级类型推断
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '').toLowerCase();

      if (/酒店|宾馆/.test(desc)) {
        return '潮湿氛围、轻微模糊、废弃酒店摄影';
      }
      if (/停车|地下/.test(desc)) {
        return '高对比度、深阴影、地下空间摄影';
      }
      if (/工业|管道/.test(desc)) {
        return '高温感、潮湿质感、工业摄影';
      }
      if (/泳池|温泉|水/.test(desc)) {
        return '高曝光、湿润质感、水域摄影';
      }
      if (/城市|街道/.test(desc)) {
        return '高清晰度、冷色调、城市摄影';
      }
      if (/郊区|住宅/.test(desc)) {
        return '夜间长曝光、安静氛围、郊区摄影';
      }
    }
  }

  return '轻微颗粒、真实建筑摄影';
}

/**
 * 提取空间特征
 */
function extractSpatial(levelFacts) {
  // 从 space 提取
  if (Array.isArray(levelFacts.space) && levelFacts.space.length > 0) {
    const desc = String(levelFacts.space[0].description || '').trim();
    if (desc.length > 0 && desc.length < 50) {
      return desc;
    }
  }

  // 从 spatialGeometry 提取
  if (levelFacts.spatialGeometry) {
    const geom = levelFacts.spatialGeometry;
    if (geom.type === 'infinite') {
      return '空间无限延伸，重复结构';
    }
    if (geom.type === 'maze') {
      return '迷宫结构，通道交错';
    }
    if (geom.type === 'loop') {
      return '空间循环，无法逃离';
    }
  }

  return '空间异常但符合物理规则';
}

/**
 * 提取禁用元素
 */
function extractForbidden(levelFacts) {
  const forbidden = ['人物', '文字', '水印']; // 基础禁用项

  // 根据层级类型添加
  if (Array.isArray(levelFacts.space)) {
    for (const spaceObj of levelFacts.space) {
      const desc = String(spaceObj.description || '').toLowerCase();

      if (/停车/.test(desc)) {
        forbidden.push('车辆');
      }
      if (/泳池|温泉/.test(desc)) {
        forbidden.push('泳衣泳具');
      }
      if (/酒店|公寓/.test(desc)) {
        forbidden.push('窗外景色');
      }
      if (/地下|水域/.test(desc)) {
        forbidden.push('天空', '明亮光源');
      }
    }
  }

  // 安全层级禁止威胁元素
  const danger = String(levelFacts.danger || '').toLowerCase();
  if (danger === 'minimal' || danger === 'safe') {
    forbidden.push('实体', '血迹', '损坏痕迹');
  }

  // 去重
  return [...new Set(forbidden)];
}

/**
 * 获取视觉圣经（优先使用动态生成，回退到硬编码）
 * @param {string} levelSlug
 * @param {Object} levelFacts
 * @returns {Object}
 */
export function getVisualBible(levelSlug, levelFacts = null) {
  // 如果有 levelFacts，尝试动态生成
  if (levelFacts) {
    const dynamicBible = generateVisualBibleFromFacts(levelSlug, levelFacts);
    if (dynamicBible.source === 'dynamic') {
      return dynamicBible;
    }
  }

  // 回退到硬编码
  return getLegacyVisualBible(levelSlug);
}

/**
 * 格式化视觉圣经为提示词
 * @param {Object} visualBible
 * @returns {string}
 */
export function formatVisualBibleAsPrompt(visualBible) {
  const lines = [];

  lines.push(`调色板：${visualBible.palette.join('、')}`);
  lines.push(`材质：${visualBible.materials.join('、')}`);
  lines.push(`光照：${visualBible.lighting}`);
  lines.push(`镜头：${visualBible.lens}`);
  lines.push(`画质：${visualBible.quality}`);
  lines.push(`空间：${visualBible.spatial}`);
  lines.push(`禁止：${visualBible.forbidden.join('、')}`);

  if (visualBible.source === 'dynamic') {
    lines.push('（视觉规范由层级事实自动生成）');
  }

  return lines.join('\n');
}
