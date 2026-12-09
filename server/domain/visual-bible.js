/**
 * Visual Bible - 层级视觉圣经
 *
 * 为每个层级定义统一的视觉规范，确保同一层级的所有图片具有连续性。
 */

export const VISUAL_BIBLE = {
  'level-0': {
    palette: ['脏黄', '灰绿', '褪色棕'],
    materials: ['潮湿地毯', '旧墙纸', '塑料灯罩'],
    lighting: '低照度荧光灯，局部闪烁',
    lens: '28mm纪实摄影，正常人眼高度',
    quality: '轻微颗粒、略欠曝、真实建筑摄影',
    spatial: '房间重复，但不得出现超现实悬浮结构',
    forbidden: ['无依据的实体', '人物', '文字', '水印', '科幻设备'],
  },

  'level-1': {
    palette: ['混凝土灰', '昏黄灯光', '阴影黑'],
    materials: ['混凝土地面', '裸露立柱', '旧车道标线'],
    lighting: '昏暗荧光灯，部分区域几乎全黑',
    lens: '35mm纪实摄影，略低机位',
    quality: '高对比度、深阴影、真实地下停车场',
    spatial: '空旷停车区域，立柱排列整齐但延伸无限',
    forbidden: ['车辆', '人物', '文字', '水印', '明亮光源'],
  },

  'level-2': {
    palette: ['铁锈红', '工业橙', '管道灰'],
    materials: ['裸露管道', '金属阀门', '锈蚀表面'],
    lighting: '偏橙工业灯，蒸汽散射光线',
    lens: '28mm纪实，狭窄空间感',
    quality: '高温感、潮湿质感、工业摄影',
    spatial: '管道密集交错，空间狭窄压抑',
    forbidden: ['人物', '文字', '水印', '现代设备'],
  },

  'level-5': {
    palette: ['发黄墙纸', '暗红地毯', '浑浊灯光'],
    materials: ['厚地毯', '旧墙纸', '木质门框'],
    lighting: '发黄吊灯，光线浑浊不清',
    lens: '35mm室内摄影，走廊透视',
    quality: '潮湿氛围、轻微模糊、废弃酒店摄影',
    spatial: '酒店走廊重复，门牌模糊',
    forbidden: ['人物', '清晰文字', '水印', '现代装修'],
  },

  'level-7': {
    palette: ['深黑水面', '微弱反光', '灰蓝雾气'],
    materials: ['黑色水体', '混凝土平台', '锈蚀扶手'],
    lighting: '极弱光源，水面反射',
    lens: '50mm低光摄影，水平线构图',
    quality: '低饱和度、高对比、地下水域摄影',
    spatial: '平台紧贴水面，深度不明',
    forbidden: ['人物', '文字', '水印', '明亮光源', '天空'],
  },

  'level-9': {
    palette: ['夜色蓝', '失温橙光', '草坪暗绿'],
    materials: ['沥青路面', '木质门廊', '整齐草坪'],
    lighting: '路灯橙光，窗户全黑',
    lens: '35mm夜景摄影，街道透视',
    quality: '夜间长曝光、安静氛围、郊区摄影',
    spatial: '整齐郊区住宅，但无生活迹象',
    forbidden: ['人物', '窗内灯光', '文字', '水印', '车辆'],
  },

  'level-11': {
    palette: ['玻璃冷蓝', '混凝土灰白', '天光冷色'],
    materials: ['玻璃幕墙', '混凝土地面', '金属边框'],
    lighting: '自然天光，冷色调',
    lens: '24mm广角，城市建筑摄影',
    quality: '高清晰度、冷色调、空旷城市摄影',
    spatial: '现代城市街区，完全无人',
    forbidden: ['人物', '车辆', '文字', '水印', '生活痕迹'],
  },

  'level-13': {
    palette: ['米白墙面', '发黄灯罩', '阴影灰'],
    materials: ['米白墙漆', '旧门牌', '塑料灯罩'],
    lighting: '泛黄顶灯，门缝透光',
    lens: '35mm走廊透视，重复结构',
    quality: '轻微失焦、重复感、公寓楼摄影',
    spatial: '公寓走廊无限重复，门牌模糊',
    forbidden: ['人物', '清晰文字', '水印', '窗外景色'],
  },

  'level-37': {
    palette: ['白瓷砖', '温水蓝', '过亮反光'],
    materials: ['白色瓷砖', '透明水体', '金属扶手'],
    lighting: '过亮顶灯，水面反射',
    lens: '35mm泳池摄影，水平构图',
    quality: '高曝光、湿润质感、室内泳池摄影',
    spatial: '温泉或泳池区域，深浅不明',
    forbidden: ['人物', '文字', '水印', '泳衣泳具'],
  },
};

/**
 * 获取层级视觉圣经
 * @param {string} levelSlug
 * @returns {Object}
 */
export function getVisualBible(levelSlug) {
  const bible = VISUAL_BIBLE[levelSlug];

  if (!bible) {
    // 返回默认视觉规范
    return {
      palette: ['中性灰', '暗色调'],
      materials: ['混凝土', '金属', '陈旧表面'],
      lighting: '昏暗光线',
      lens: '35mm纪实摄影',
      quality: '真实建筑摄影',
      spatial: '空间异常但符合物理规则',
      forbidden: ['人物', '文字', '水印'],
    };
  }

  return bible;
}

/**
 * 检查图片是否符合视觉圣经规范
 * @param {Buffer} imageBuffer
 * @param {Object} visualBible
 * @returns {Promise<Object>} 检查结果
 */
export async function validateImageAgainstBible(imageBuffer, visualBible) {
  const issues = [];

  // TODO: 实现图片质量检查
  // 1. OCR检测文字
  // 2. 人脸/人物检测
  // 3. 色彩分析
  // 4. 分辨率检查

  return {
    valid: issues.length === 0,
    issues,
  };
}

/**
 * 为层级构建基础图片提示词列表（用于批量生成基础图库）
 * @param {string} levelSlug
 * @returns {Array<Object>}
 */
export function buildLevelBaseImagePrompts(levelSlug) {
  const bible = getVisualBible(levelSlug);
  const base = `${bible.palette.join('、')}，${bible.materials.join('、')}`;
  const prompts = [];

  // 空间镜头（4-6张）
  for (let i = 0; i < 6; i++) {
    prompts.push({
      type: 'space',
      slot: i,
      prompt: `${base}，广角远景，${bible.spatial}，${bible.lighting}，无人，无文字，无水印，16:9`,
    });
  }

  // 细节镜头（6-10张）
  const details = [
    '墙面纹理和材质细节',
    '地面材质和接缝',
    '门框和门缝细节',
    '光源和灯具',
    '管道或设施细节',
    '标记或痕迹',
    '材质老化和损坏',
    '阴影和光线变化',
    '空间连接处',
    '异常结构细节',
  ];

  for (let i = 0; i < 10; i++) {
    prompts.push({
      type: 'detail',
      slot: i,
      prompt: `${base}，特写镜头，${details[i]}，${bible.quality}，无人，无文字，16:9`,
    });
  }

  // 压力镜头（4-6张）
  const pressures = [
    '逐渐熄灭的光源',
    '远处模糊的轮廓',
    '阴影中的异常',
    '空间深处的变化',
    '环境的威胁征兆',
    '退路的不确定性',
  ];

  for (let i = 0; i < 6; i++) {
    prompts.push({
      type: 'pressure',
      slot: i,
      prompt: `${base}，中景镜头，${pressures[i]}，${bible.lighting}，无人，无文字，16:9`,
    });
  }

  // 出口镜头（2-4张）
  for (let i = 0; i < 4; i++) {
    prompts.push({
      type: 'exit',
      slot: i,
      prompt: `${base}，中景，通道或出口，${bible.lighting}，无人，无文字，16:9`,
    });
  }

  return prompts;
}
