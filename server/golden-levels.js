/**
 * 金标层级测试集
 *
 * 20个精选层级，用于验证 LevelFacts 系统的准确性
 * 每个层级包含：
 * - 基本信息（slug, title）
 * - 预期的关键事实（space, materials, hazards, playability）
 * - 预期的介绍内容（keywords）
 */

export const GOLDEN_LEVELS = [
  {
    slug: 'level-0',
    title: 'The Lobby',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['单色黄色墙纸', '潮湿的地毯', '荧光灯', '随机分段的空房间'],
      materials: ['墙纸', '地毯'],
      sensoryRules: ['潮湿', '荧光灯嗡鸣声', '约6亿平方英里'],
      anomalies: ['无限延伸'],
      hazards: [],
      entities: [],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['黄色', '墙纸', '地毯', '荧光灯', '房间'],
    notes: '后室最经典的起始层级，应该准确识别为可探索',
  },

  {
    slug: 'level-828',
    title: '枕头堡',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['封闭的建筑综合体', '由寝具构成'],
      materials: ['枕头', '毛毯', '羽毛', '棉花'],
      sensoryRules: ['温度为8至12摄氏度', '近乎没有背景噪音', '空气干燥'],
      anomalies: ['寝具之间存在神秘吸引力', '钢琴声'],
      hazards: [],
      entities: [],
      playability: {
        category: 'safe-haven',
      },
    },
    expectedIntroKeywords: ['建筑', '寝具', '枕头', '温度', '摄氏度', '安静', '吸引力'],
    notes: '安全层级的典型代表，应该识别为 safe-haven',
  },

  {
    slug: 'level-11',
    title: '无尽之城',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['废弃的城市', '街道', '建筑'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['城市', '街道', '建筑'],
    notes: '常见的可探索城市层级',
  },

  {
    slug: 'level-1',
    title: '工厂',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['混凝土走廊', '工业管道', '仓库'],
      materials: ['混凝土'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['工厂', '混凝土', '管道'],
    notes: '工业主题层级',
  },

  {
    slug: 'level-5',
    title: '恐怖酒店',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['酒店走廊', '房间'],
      hazards: ['昏暗', '不稳定'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['酒店', '走廊', '房间'],
    notes: '有一定危险但可探索',
  },

  {
    slug: 'level-6',
    title: '灯火通明的大厅',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['明亮的走廊', '金属墙壁'],
      materials: ['金属'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['大厅', '明亮', '金属'],
    notes: '相对安全的金属走廊',
  },

  {
    slug: 'level-13',
    title: '无尽公寓',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['公寓楼', '走廊', '房间'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['公寓', '走廊', '房间'],
    notes: '居住主题层级',
  },

  {
    slug: 'level-37',
    title: '泳池房间',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['室内泳池', '瓷砖'],
      materials: ['瓷砖'],
      sensoryRules: ['潮湿', '氯气味'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['泳池', '瓷砖', '潮湿'],
    notes: '泳池主题，有独特的感官特征',
  },

  {
    slug: 'level-52',
    title: '学校走廊',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['学校', '走廊', '教室'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['学校', '走廊', '教室'],
    notes: '教育主题层级',
  },

  {
    slug: 'level-188',
    title: '充满窗户的房子',
    canon: 'wikidot-en',
    expectedFacts: {
      space: ['住宅', '大量窗户'],
      materials: ['玻璃'],
      anomalies: ['窗户外的异常景象'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['房子', '窗户', '玻璃'],
    notes: '窗户是核心元素',
  },

  {
    slug: 'level-201',
    title: '失落之梦',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['梦境空间'],
      anomalies: ['现实与梦境交织'],
      playability: {
        // 可能是 observatory 或 narrative
        category: ['observatory', 'narrative'],
      },
    },
    expectedIntroKeywords: ['梦', '梦境'],
    notes: '抽象概念层级，边缘情况',
  },

  {
    slug: 'level-283',
    title: '平静海域',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['海洋', '岛屿'],
      sensoryRules: ['温暖', '海风'],
      playability: {
        category: 'safe-haven',
      },
    },
    expectedIntroKeywords: ['海洋', '海域', '岛屿'],
    notes: '自然主题的安全层级',
  },

  {
    slug: 'level-350',
    title: '废弃地铁',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['地铁隧道', '站台'],
      materials: ['混凝土', '金属'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['地铁', '隧道', '站台'],
    notes: '地下交通主题',
  },

  {
    slug: 'level-404',
    title: '电子迷宫',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['数字空间', '代码'],
      anomalies: ['虚拟现实', '程序故障'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['电子', '数字', '代码'],
    notes: '虚拟主题层级',
  },

  {
    slug: 'level-500',
    title: '图书馆',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['无限图书馆', '书架'],
      materials: ['木材', '纸张'],
      resources: ['书籍', '知识'],
      playability: {
        category: 'safe-haven',
      },
    },
    expectedIntroKeywords: ['图书馆', '书架', '书籍'],
    notes: '知识主题的安全层级',
  },

  {
    slug: 'level-666',
    title: '地狱',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['炽热空间'],
      hazards: ['高温', '火焰', '极度危险'],
      playability: {
        category: 'lethal',
      },
    },
    expectedIntroKeywords: ['地狱', '炽热', '火焰', '高温'],
    notes: '致死层级的代表',
  },

  {
    slug: 'level-777',
    title: '天堂',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['云朵', '光芒'],
      sensoryRules: ['温暖', '宁静'],
      playability: {
        category: 'safe-haven',
      },
    },
    expectedIntroKeywords: ['天堂', '云', '光'],
    notes: '安全舒适的层级',
  },

  {
    slug: 'level-906',
    title: '公路休息站',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['休息站', '停车场', '便利店'],
      resources: ['食物', '水'],
      playability: {
        category: 'safe-haven',
      },
    },
    expectedIntroKeywords: ['休息站', '停车场', '便利店'],
    notes: '现代设施的安全层级',
  },

  {
    slug: 'level-998',
    title: '边缘',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['空间边界'],
      anomalies: ['现实撕裂', '空间扭曲'],
      hazards: ['不稳定', '危险'],
      playability: {
        category: 'explorable',
      },
    },
    expectedIntroKeywords: ['边缘', '边界', '扭曲'],
    notes: '高风险可探索层级',
  },

  {
    slug: 'level-999',
    title: '终点',
    canon: 'wikidot-cn',
    expectedFacts: {
      space: ['虚无', '终点'],
      anomalies: ['时间停止', '空间消失'],
      playability: {
        category: 'observatory',
      },
    },
    expectedIntroKeywords: ['终点', '虚无'],
    notes: '概念性层级，不可真正探索',
  },
];

/**
 * 验证层级事实是否符合预期
 */
export function validateGoldenLevel(slug, actualFacts, expectedData) {
  const errors = [];
  const warnings = [];

  // 验证基本信息
  if (actualFacts.identity.slug !== slug) {
    errors.push(`Slug 不匹配: ${actualFacts.identity.slug} !== ${slug}`);
  }

  // 验证空间描述
  if (expectedData.expectedFacts.space) {
    for (const keyword of expectedData.expectedFacts.space.slice(0, 2)) {
      const found = actualFacts.space.some(s => s.includes(keyword));
      if (!found) {
        warnings.push(`空间描述缺少关键词: ${keyword}`);
      }
    }
  }

  // 验证材质
  if (expectedData.expectedFacts.materials) {
    for (const material of expectedData.expectedFacts.materials) {
      if (!actualFacts.materials.includes(material)) {
        warnings.push(`材质缺少: ${material}`);
      }
    }
  }

  // 验证可游戏性
  if (expectedData.expectedFacts.playability) {
    const expectedCategory = expectedData.expectedFacts.playability.category;
    const actualCategory = actualFacts.playability.category;

    if (Array.isArray(expectedCategory)) {
      if (!expectedCategory.includes(actualCategory)) {
        warnings.push(`可游戏性分类不在预期范围: ${actualCategory} not in [${expectedCategory.join(', ')}]`);
      }
    } else if (actualCategory !== expectedCategory) {
      warnings.push(`可游戏性分类不匹配: ${actualCategory} !== ${expectedCategory}`);
    }
  }

  // 验证介绍关键词
  const intro = actualFacts.levelIntro || '';
  const introText = Array.isArray(intro) ? intro.join(' ') : intro;

  let missingKeywords = 0;
  for (const keyword of expectedData.expectedIntroKeywords) {
    if (!introText.includes(keyword)) {
      missingKeywords++;
    }
  }

  if (missingKeywords > expectedData.expectedIntroKeywords.length / 2) {
    warnings.push(`介绍缺少过多关键词: ${missingKeywords}/${expectedData.expectedIntroKeywords.length}`);
  }

  return {
    slug,
    title: expectedData.title,
    passed: errors.length === 0,
    errors,
    warnings,
    notes: expectedData.notes,
  };
}

/**
 * 运行金标测试集
 */
export function runGoldenLevelTests(levelsWithFacts) {
  const results = [];
  const levelMap = new Map(levelsWithFacts.map(l => [l.slug, l]));

  for (const goldenLevel of GOLDEN_LEVELS) {
    const actual = levelMap.get(goldenLevel.slug);

    if (!actual) {
      results.push({
        slug: goldenLevel.slug,
        title: goldenLevel.title,
        passed: false,
        errors: ['层级未找到'],
        warnings: [],
        notes: goldenLevel.notes,
      });
      continue;
    }

    const validation = validateGoldenLevel(goldenLevel.slug, actual.facts, goldenLevel);
    results.push(validation);
  }

  return results;
}

/**
 * 生成测试报告
 */
export function generateGoldenTestReport(results) {
  const passed = results.filter(r => r.passed && r.warnings.length === 0);
  const passedWithWarnings = results.filter(r => r.passed && r.warnings.length > 0);
  const failed = results.filter(r => !r.passed);

  return {
    total: results.length,
    passed: passed.length,
    passedWithWarnings: passedWithWarnings.length,
    failed: failed.length,
    passRate: ((passed.length / results.length) * 100).toFixed(1),
    results,
  };
}
