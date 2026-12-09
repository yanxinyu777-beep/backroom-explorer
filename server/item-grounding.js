const PORTABLE_ITEM_FAMILIES = Object.freeze([
  { canonical: '房卡', aliases: ['门禁房卡', '房卡', '门禁卡', '门卡'] },
  { canonical: '钥匙', aliases: ['钥匙串', '钥匙'] },
  { canonical: '地图', aliases: ['纸质地图', '折叠地图', '地图'] },
  { canonical: '杏仁水', aliases: ['杏仁水'] },
  { canonical: '腰果水', aliases: ['腰果水'] },
  { canonical: '驱笑剂', aliases: ['驱笑剂'] },
  { canonical: '火盐', aliases: ['火盐'] },
  { canonical: '手电筒', aliases: ['防水手电筒', '防水手电', '手电筒', '电筒'] },
  { canonical: '电池', aliases: ['手电电池', '备用电池', '干电池', '电池'] },
  { canonical: '绳索', aliases: ['尼龙绳', '绳索', '绳子'] },
  { canonical: '绷带', aliases: ['医用绷带', '绷带'] },
  { canonical: '医疗包', aliases: ['简易医疗包', '急救包', '医疗包', '医疗用品'] },
  { canonical: '口罩', aliases: ['防护口罩', '简易口罩', '口罩'] },
  { canonical: '防护服', aliases: ['防护服'] },
  { canonical: '撬棍', aliases: ['撬棍'] },
  { canonical: '打火机', aliases: ['打火机'] },
  { canonical: '火柴', aliases: ['火柴盒', '火柴'] },
  { canonical: '罐头', aliases: ['罐头食品', '罐头'] },
  { canonical: '压缩饼干', aliases: ['压缩饼干'] },
  { canonical: '瓶装水', aliases: ['瓶装饮用水', '瓶装水'] },
  { canonical: '收音机', aliases: ['便携收音机', '收音机'] },
  { canonical: '对讲机', aliases: ['对讲机'] },
  { canonical: '指南针', aliases: ['指南针'] },
  { canonical: '硬币', aliases: ['硬币', '钱币', '代币'] },
  { canonical: '书写工具', aliases: ['自动铅笔', '圆珠笔', '记号笔', '马克笔', '铅笔', '钢笔', '粉笔'] },
  { canonical: '刀具', aliases: ['美工刀', '折叠刀', '折刀', '小刀', '剪刀', '匕首'] },
  { canonical: '测量工具', aliases: ['激光测距仪', '测距仪', '卷尺', '直尺', '尺子'] },
  { canonical: '维修工具', aliases: ['螺丝刀', '扳手', '锤子', '钳子'] },
  { canonical: '胶带', aliases: ['绝缘胶带', '透明胶带', '胶带'] },
  { canonical: '笔记本', aliases: ['旧笔记本', '笔记本'] },
]);

function sourceText(value = '') {
  if (Array.isArray(value)) {
    return value.map(sourceText).filter(Boolean).join(' ');
  }
  if (value && typeof value === 'object') {
    return Object.values(value).map(sourceText).filter(Boolean).join(' ');
  }
  return String(value ?? '').trim();
}

function isNegatedMention(source, index, alias) {
  const prefix = source.slice(Math.max(0, index - 24), index);
  const suffix = source.slice(index + alias.length, index + alias.length + 42);
  return (
    /(?:没有|并无|未(?:发现|见到|找到|提供|携带|出现)|不存在|不可用|已失效|已经失效|无法(?:正常)?(?:工作|使用)?|不能(?:正常)?(?:工作|使用)?|不(?:能|可)(?:正常)?(?:工作|使用)?)[^。！？；，]{0,10}$/u.test(prefix) ||
    /^(?:[^。！？；，]{0,28})?(?:已经|已)?(?:无法|不能|不可|不再)(?:在[^。！？；，]{0,12})?(?:正常)?(?:工作|使用|运行)|^(?:[^。！？；，]{0,20})?(?:已经|已)?(?:失效|损坏|报废)/u.test(suffix)
  );
}

export function collectPortableItemMentions(value = '') {
  const source = sourceText(value);
  if (!source) {
    return [];
  }

  const mentions = [];
  for (const family of PORTABLE_ITEM_FAMILIES) {
    const aliases = family.aliases.slice().sort((left, right) => right.length - left.length);
    let positiveMatch = '';
    for (const alias of aliases) {
      let index = source.indexOf(alias);
      while (index >= 0) {
        if (!isNegatedMention(source, index, alias)) {
          positiveMatch = alias;
          break;
        }
        index = source.indexOf(alias, index + alias.length);
      }
      if (positiveMatch) break;
    }
    if (positiveMatch) {
      mentions.push({ canonical: family.canonical, matched: positiveMatch });
    }
  }
  return mentions;
}

export function extractGroundedPortableItems(value = '', limit = 8) {
  return collectPortableItemMentions(value)
    .slice(0, Math.max(0, limit))
    .map((mention) => mention.matched);
}

export function portableItemFamilyNames(value = '') {
  return new Set(collectPortableItemMentions(value).map((mention) => mention.canonical));
}
