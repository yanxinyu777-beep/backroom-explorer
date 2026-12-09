import crypto from 'node:crypto';
import { selectSceneSource } from './scene-source.js';
import { extractLoreEntityNames } from './lore-source.js';

import {
  collectPortableItemMentions,
} from './item-grounding.js';

export const SOURCE_CONTRACT_VERSION = '2026-10-13.source.v17-physical-occurrence-evidence';

const HAZARD_RULES = Object.freeze([
  { canonical: '方向失真', pattern: /(?:方向|方位|朝向)[^。！？；]{0,24}(?:失真|错乱|混乱|改变|偏移|颠倒|随机|不再可靠)/u },
  { canonical: '回声失真', pattern: /(?:回声|声音)[^。！？；]{0,24}(?:失真|延迟|错位|偏移|异常|改变|不规则|不可预测)/u },
  { canonical: '空间重复', pattern: /(?:空间|房间|走廊|节点|路径)[^。！？；]{0,18}(?:重复|循环|重叠|无限延伸)/u },
  { canonical: '重力异常', pattern: /(?:重力|上下|落脚面)[^。！？；]{0,24}(?:异常|颠倒|错置|改变|失效|无法感知)/u },
  { canonical: '低温失温', pattern: /(?:低温|寒冷|失温|气温[^。！？；]{0,8}(?:偏低|降低))/u },
  { canonical: '高温伤害', pattern: /(?:高温|灼热|蒸汽|烫伤)/u },
  { canonical: '深水风险', pattern: /(?:深水|溺水|溺亡|水深[^。！？；]{0,8}(?:无法|不能|难以)判断)/u },
  { canonical: '长期消耗', pattern: /(?:长期[^。！？；]{0,12}(?:消耗|滞留)|饥渴|体力消耗)/u },
  { canonical: '脱水风险', pattern: /(?:脱水|无法供人类饮用|不能被安全地饮用)/u },
  { canonical: '路径误导', pattern: /(?:路径|道路|通道|出口|入口)[^。！？；]{0,18}(?:误导|改变|错位|不可靠|随机)/u },
  { canonical: '时间停滞', pattern: /(?:没有|不存在|缺少)[^。！？；]{0,10}时间流逝|时间[^。！？；]{0,12}(?:停滞|静止|不流逝)/u },
]);

const OBJECT_RULES = Object.freeze([
  // 保留原文对象的具体名称。不能把“房屋由青瓷砖构成”泛化成“脚下铺着方砖”。
  { canonical: '草地', pattern: /草原|草坪|草地/u, path: true },
  { canonical: '草丛', pattern: /草丛/u },
  { canonical: '花朵', pattern: /花朵|花卉/u },
  { canonical: '河流', pattern: /河流|水系/u, path: true },
  { canonical: '房屋', pattern: /房屋/u, path: true },
  { canonical: '方砖', pattern: /(?:白色)?方砖/u },
  { canonical: '瓷砖', pattern: /(?:青|白)?瓷砖/u },
  { canonical: '填缝', pattern: /填缝|砖缝|接缝/u },
  { canonical: '楼梯', pattern: /楼梯|阶梯|台阶/u, path: true },
  { canonical: '平台', pattern: /平台/u, path: true },
  { canonical: '扶手', pattern: /扶手|栏杆/u },
  { canonical: '日光灯', pattern: /日光灯|荧光灯|灯管/u },
  { canonical: '墙面', pattern: /墙面|墙壁|墙纸/u },
  { canonical: '地面', pattern: /(?<!占)地面(?!积)|地板/u },
  { canonical: '天花板', pattern: /天花板|顶棚/u },
  { canonical: '房间', pattern: /房间|客房/u, path: true },
  { canonical: '走廊', pattern: /走廊|长廊/u, path: true },
  { canonical: '通道', pattern: /通道|过道/u, path: true },
  { canonical: '门', pattern: /门框|门缝|房门|木门|铁门|维修门|(?<![阀油气部专热门邪])门(?![类派学诊])/u, path: true },
  { canonical: '阀门', pattern: /阀门/u },
  { canonical: '入口', pattern: /入口/u, path: true },
  { canonical: '出口', pattern: /出口/u, path: true },
  { canonical: '水池', pattern: /水池|泳池|浅池/u },
  { canonical: '洗手台', pattern: /洗手台|洗手盆|盥洗台/u },
  { canonical: '浴缸', pattern: /浴缸|浴盆/u },
  { canonical: '柜子', pattern: /柜子|衣柜|储物柜/u },
  { canonical: '沐浴露', pattern: /沐浴露/u },
  { canonical: '洗发水', pattern: /洗发水|洗发液/u },
  { canonical: '排水阀', pattern: /排水阀/u },
  { canonical: '水面', pattern: /水面|水纹|涟漪/u },
  { canonical: '海面', pattern: /海面|海水|海洋/u },
  { canonical: '岛屿', pattern: /岛屿|陆地(?!生物|动物|物种|生态)/u },
  { canonical: '崖壁', pattern: /崖壁|悬崖/u },
  { canonical: '天空', pattern: /天幕|天空|乌云/u },
  { canonical: '管道', pattern: /管道|管线/u },
  { canonical: '机器', pattern: /机器|设备|机械/u },
  { canonical: '街道', pattern: /街道|道路|路口/u, path: true },
  { canonical: '建筑', pattern: /建筑|楼房|住宅/u, path: true },
  { canonical: '树木', pattern: /树木|松树|植被|灌木/u },
  { canonical: '雾', pattern: /浓雾|雾气|薄雾/u },
  { canonical: '方碑', pattern: /方碑/u },
]);

// 固定规则只负责常见对象的同义词归一化。除此之外，来源中带有明确
// “物体/空间名词词头”的原文短语也可以进入契约，但必须保留原词和证据
// 位置。这样不需要为每个层级维护专名白名单，也不会把任意形容词或动作
// 误当成可操作对象。
const PRODUCTIVE_OBJECT_HEADS = Object.freeze([
  '轮廓',
  '塔楼',
  '塔',
  '碑',
  '龛',
  '坛',
  '像',
  '板',
  '桥',
]);

const PRODUCTIVE_PATH_HEADS = Object.freeze([
  '桥',
]);

const DANGLING_SOURCE_END = /(?:[：:]|包括|包括如下|如下|例如|分别为|分为|行动方式|行动方式包括|症状包括|表现为|以及|或者|并且|响应|拥有|连接|通向|位于|导致|造成|呈现|开始|继续|正在|将|会|可)$/u;
const ENTITY_GENERIC_PATTERN = /(?:实体|怪物|生物|人影|巨影|异常个体)/u;
const NEGATED_ENTITY_PATTERN = /(?:没有|并无|未(?:发现|见到|观察到|出现)|不存在|不(?:存在|出现)|无)[^。！？；，]{0,10}(?:实体|怪物|生物|人影|巨影|异常个体)/u;
const CORRUPTED_HUMAN_ENTITY_PATTERN =
  /(?:原生实体共计\s*\d+\s*名|实体[^。！？；]{0,36}(?:前)?(?:科学家|研究人员|安保人员|医疗人员|工作人员))[\s\S]{0,180}(?:不可逆[^。！？；]{0,8})?腐化/u;
const GENERIC_ENTITY_PRESENCE_PATTERN =
  /(?:(?:原生|敌意|友善|中立)?实体(?:共计|共有|数量|主要|包括|为|有|会|通常|往往)|(?:存在|可见|栖息着|出现)[^。！？；]{0,24}(?:实体|怪物|生物|异常个体))[^。！？；]{0,72}/u;

function normalize(value = '') {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function unique(values = []) {
  return [...new Set(values.map(normalize).filter(Boolean))];
}

export function isCompleteSourceText(value = '') {
  const text = normalize(value);
  return Boolean(text) && !DANGLING_SOURCE_END.test(text);
}

/**
 * Return only complete sentences/items. It never cuts at an arbitrary character
 * offset. A short source item without terminal punctuation is kept only when it
 * does not end in a connective or an unfinished predicate.
 */
export function truncateToCompleteSourceText(value = '', maxLength = 240) {
  const text = normalize(value);
  if (!text) return '';
  if (text.length <= maxLength && isCompleteSourceText(text)) return text;

  const completeUnits = text.match(/[^。！？；]+(?:[。！？；]+|…{2,})/gu) ?? [];
  let result = '';
  for (const unit of completeUnits) {
    const candidate = normalize(unit);
    if (!candidate || !isCompleteSourceText(candidate)) continue;
    if (result && result.length + candidate.length > maxLength) break;
    if (!result && candidate.length > maxLength) return candidate;
    result += candidate;
  }
  return normalize(result);
}

function evidenceLocation(source, pattern, startAt = 0) {
  const match = source.slice(startAt).match(pattern);
  if (!match) return null;
  const index = startAt + (match.index ?? 0);
  const prefix = source.slice(0, index);
  const boundaryMatches = [...prefix.matchAll(/[。！？；\n]/gu)];
  const start = boundaryMatches.length > 0
    ? (boundaryMatches.at(-1)?.index ?? -1) + 1
    : 0;
  const suffix = source.slice(index + match[0].length);
  const endMatch = suffix.match(/[。！？；\n]/u);
  const end = endMatch
    ? index + match[0].length + (endMatch.index ?? 0) + endMatch[0].length
    : source.length;
  const excerpt = normalize(source.slice(start, end));
  if (!isCompleteSourceText(excerpt)) return null;
  return {
    excerpt,
    charStart: start,
    charEnd: end,
  };
}

function isAbsentObjectMention(source, index) {
  const sentenceStart = Math.max(
    source.lastIndexOf('。', index - 1),
    source.lastIndexOf('！', index - 1),
    source.lastIndexOf('？', index - 1),
    source.lastIndexOf('；', index - 1),
    source.lastIndexOf('\n', index - 1),
  ) + 1;
  const prefix = source.slice(sentenceStart, index);
  return /(?:(?:没有|并无|缺少|不存在|不具备|未设|未安装)(?:任何|可用的?)?[^，。！？；]{0,10}|无)$/u.test(prefix);
}

function objectMentionSentence(source, index) {
  const previousBoundary = Math.max(
    source.lastIndexOf('。', index - 1),
    source.lastIndexOf('！', index - 1),
    source.lastIndexOf('？', index - 1),
    source.lastIndexOf('；', index - 1),
    source.lastIndexOf('\n', index - 1),
  );
  const suffix = source.slice(index);
  const nextBoundary = suffix.search(/[。！？；\n]/u);
  return normalize(source.slice(previousBoundary + 1, nextBoundary < 0 ? source.length : index + nextBoundary + 1));
}

function isHistoricalObjectMention(source, index) {
  const sentence = objectMentionSentence(source, index);
  if (!sentence) return false;
  if (/(?:失败的?纪念碑|设计者意图|历史沿革|过往事件|昔日|当年|最初建造|建成数年|维度迁移前)/u.test(sentence)) {
    return true;
  }
  const archive = /(?:曾经|曾被|曾用于|原本|那时|当时|启动之日|激活之日|工程启动|完工的组件|用以建造)/u.test(sentence);
  const present = /(?:如今|当前|现在|至今|仍(?:然)?|可见|存在|悬浮|摆放|坐落|发出|停止运转|覆盖|侵蚀)/u.test(sentence);
  return archive && !present;
}

/** A dictionary hit is not proof of a physical object. Read the occurrence,
 * not the entire paragraph: a remembered corridor must not erase a real
 * corridor described in the following sentence. This gate is also shared by
 * the domain compiler so its secondary textual path cannot restore the error. */
export function isPhysicalSourceObjectOccurrence(source, index, matched = '') {
  if (!Number.isInteger(index) || index < 0) return false;
  if (isAbsentObjectMention(source, index) || isHistoricalObjectMention(source, index)
    || isCarriedObjectRuleMention(source, index)) return false;
  const prefix = source.slice(Math.max(0, index - 70), index).split(/[。！？；\n]/u).at(-1) || '';
  const throughObject = `${prefix}${matched}`;
  if (/(?:时间|岁月|人生|心灵|意识|思绪|记忆|回忆)(?:的)?(?:长廊|走廊|河流|道路|通道|平台|桥|门)$/u.test(throughObject)) return false;
  if (/(?:思绪|回忆|记忆|想象|梦境|幻想|幻觉|幻境|追忆|构象)[^。！？；]{0,34}(?:跨越|穿过|走过|重返|浮现|构筑|徘徊|看见|看到|进入|出现)[^。！？；]{0,22}$/u.test(prefix)) return false;
  if (/(?:记忆|回忆|想象|梦境|幻想|幻觉|幻境)(?:之|的)?中(?:的)?[^，。！？；]{0,16}$/u.test(prefix)) return false;
  return true;
}

function findFirstPresentObjectIndex(source, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const matcher = new RegExp(pattern.source, flags);
  for (const match of source.matchAll(matcher)) {
    const index = match.index ?? -1;
    if (index < 0) continue;
    if (!isPhysicalSourceObjectOccurrence(source, index, match[0])) continue;
    return index;
  }
  return -1;
}

function isCarriedObjectRuleMention(source, index) {
  const prefix = source.slice(Math.max(0, index - 30), index).split(/[，。；！？]/u).at(-1);
  const sentence = objectMentionSentence(source, index);
  // A rule about objects brought by visitors is not evidence that an object
  // is installed in this room or already carried by this protagonist.
  return /(?:流浪者|访客|游客|人们|进入者).{0,8}(?:携带|随身带|自带|带入|带来的).{0,12}$/u.test(prefix)
    || /^(?:机械结构|用电|电子|电气|通讯)(?:的)?设备(?:不(?:受|受到)|将|会|能够|可以)/u.test(sentence)
    // Observers and media are categories in the explanation, not installed
    // scene fixtures. A camera in a room still needs a presence predicate.
    || /(?:观察者|观看者)[（(][^）)]{0,30}设备/u.test(sentence)
    || /^(?:对于|对)(?:观测|拍摄|录像|摄影|通讯)?设备(?:的|而言)/u.test(sentence)
    || /(?:特种材料或设备|运输任何设备|物品.{0,8}(?:被带入|带入)|材料或设备外)/u.test(sentence)
    || /(?:任何(?:录像|观测|示时)?设备|(?:时钟|示时设备).{0,8}总处于)/u.test(sentence)
      && !/(?:有|安装|摆放|放着|立着).{0,10}(?:一台|两台|三台|时钟|设备)/u.test(sentence);
}

function makeEvidence(kind, canonical, source, pattern, sourceRef, aliases = [], startAt = 0) {
  const location = evidenceLocation(source, pattern, startAt);
  if (!location) return null;
  return {
    kind,
    canonical,
    aliases: unique(aliases),
    source: 'wiki',
    sourceRef,
    excerpt: location.excerpt,
    charStart: location.charStart,
    charEnd: location.charEnd,
    polarity: 'positive',
  };
}

function escapeRegExp(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function cleanProductiveObject(raw = '') {
  let candidate = normalize(raw)
    .replace(/的轮廓$/u, '轮廓')
    .replace(/群$/u, '')
    .replace(/^(?:(?:各自)?对应的|直到|最终|再次|现有|新的|对应|各自|所有|整个|当地|附近|远处|[一二三四五六七八九十百\d]+[座片条扇块面处个])+/u, '');

  // 关系词或动作残留说明边界不可靠；宁缺毋滥。
  candidate = candidate.replace(/^.*(?:出现|拼凑出|重塑出|形成|呈现|显示|可见|看见|观察到|进入|离开|通往|连接到|跳入|架设|架起|铺设|悬挂|摆放|安装|覆盖|覆)/u, '')
    // The prefix scanner may have split before the numeral, leaving its
    // classifier behind. A classifier is not part of a structure's name.
    .replace(/^(?:座|条|扇|块|处|个)(?=[\p{Script=Han}])/u, '');
  if (candidate.length < 2 || candidate.length > 10) return '';
  if (/^(?:这个|那个|其中|一种|部分|周围|上方|下方|内部|外部)/u.test(candidate)) return '';
  if (/(?:更像|比.+像)$/u.test(candidate)) return '';
  return candidate;
}

function isPlausibleProductiveObject(candidate, head) {
  const prefix = candidate.slice(0, -head.length);
  if (!prefix) return false;
  if (/(?:不同|其它|其他|许多|多个|各类|所有|之间|建起|连接|破坏|对于|因为|导致|看起来|好像|就像|不像|更像|抵达|接近|穿过|来源|安装|使用|开始|影像)$/u.test(prefix)) {
    return false;
  }
  if (/^(?:这|那|该|其|每|各|某|一|两|数|几|多|少|另|任何)/u.test(prefix)) return false;

  if (head === '塔' || head === '塔楼') return prefix.length >= 2 || /^[高主钟斜铁石木]$/u.test(prefix);
  if (head === '碑') return prefix.length >= 2 || /^[方石墓]$/u.test(prefix);
  if (head === '龛') return /(?:神|佛|圣|石|木)$/u.test(prefix) || prefix.length >= 2;
  if (head === '坛') return /(?:经|祭|神|花|圣|讲)$/u.test(prefix) || prefix.length >= 2;
  if (head === '像') return /(?:神|雕|塑|画|影|图|人)$/u.test(prefix);
  if (head === '板') return /(?:铜|木|石|钢|铁|黑|白|方|门|床|桌|活|胶合|水泥|玻璃|塑料)$/u.test(prefix);
  if (head === '桥') return prefix.length >= 2 || /^[石木铁钢铜竹绳吊浮长短窄宽]$/u.test(prefix);
  return false;
}

function collectProductiveObjectMatches(source) {
  const matches = [];

  // A count classifier plus a concrete equipment head supplies a reliable
  // noun boundary, including names not covered by the common-object table.
  // Do not infer a device from abstract words such as 危机/动机/生机.
  for (const match of source.matchAll(/[台把座组套盏个]([\p{Script=Han}]{2,8}?(?:机|器|柜|泵|阀门|阀|灯))(?=[，。、。！？；\s]|和|与|及|上|下|旁|可|能|会|仍|正|是|用于|负责|$)/gu)) {
    const canonical = match[1];
    if (/[的一两数几某这那该其每各]|(?:危机|动机|生机|时机|转机|投机|契机)$/u.test(canonical)) continue;
    matches.push({ canonical, aliases: [], index: (match.index ?? 0) + 1,
      pattern: new RegExp(escapeRegExp(canonical), 'u'), path: false });
  }

  // “城镇的轮廓”一类属格名词在规范化后保留为“城镇轮廓”。
  for (const match of source.matchAll(/([\p{Script=Han}]{1,6})的轮廓/gu)) {
    const prefix = cleanProductiveObject(match[1]);
    const canonical = cleanProductiveObject(`${prefix}轮廓`);
    if (!canonical) continue;
    const surface = `${canonical.slice(0, -'轮廓'.length)}的轮廓`;
    matches.push({
      canonical,
      aliases: [surface],
      index: source.indexOf(surface, match.index ?? 0),
      pattern: new RegExp(escapeRegExp(surface), 'u'),
      path: false,
    });
  }

  const prefixBoundaries = /[，。！？；：、“”‘’《》\s与和及或的在于由从向将把被是有无上下内外到入出过了着便也都仅且而仍又并可会能需让使令给所曾正未不除至沿穿挖抵接近立见一两数几某这那该其每各]/u;
  for (const head of PRODUCTIVE_OBJECT_HEADS.filter((term) => term !== '轮廓')) {
    const headPattern = new RegExp(`${escapeRegExp(head)}(?:群)?`, 'gu');
    for (const match of source.matchAll(headPattern)) {
      const headIndex = match.index ?? 0;
      // 塔尖/塔顶 and 板面/板材 describe a part or material. A head hit
      // inside those words must not emit fabricated names such as 七塔塔.
      const afterHead = source.slice(headIndex + match[0].length);
      if (head === '塔' && /^(?:尖|顶|楼|体)/u.test(afterHead)
        || head === '板' && /^(?:面|材|凳)/u.test(afterHead)) continue;
      const beginsKnownObject = OBJECT_RULES.some((rule) => {
        const anchored = new RegExp(`^(?:${rule.pattern.source})`, rule.pattern.flags.replace('g', ''));
        return anchored.test(source.slice(headIndex));
      });
      if (beginsKnownObject) continue;
      const windowStart = Math.max(0, headIndex - 9);
      const prefixWindow = source.slice(windowStart, headIndex);
      let prefixStart = 0;
      for (let index = 0; index < prefixWindow.length; index += 1) {
        if (prefixBoundaries.test(prefixWindow[index])) prefixStart = index + 1;
      }
      // Do not turn an arbitrary ten-character suffix into a new proper
      // noun. If the left bound cuts through a continuous word, abstain;
      // the complete source paragraph is retained for reading and writing.
      if (prefixStart === 0 && windowStart > 0 && !prefixBoundaries.test(source[windowStart - 1])) continue;
      const raw = `${prefixWindow.slice(prefixStart)}${match[0]}`;
      const canonical = cleanProductiveObject(raw);
      if (!canonical || !canonical.endsWith(head) || !isPlausibleProductiveObject(canonical, head)) continue;
      matches.push({
        canonical,
        aliases: raw === `${canonical}群` ? [raw] : [],
        index: headIndex - raw.length + match[0].length,
        pattern: new RegExp(escapeRegExp(raw), 'u'),
        path: PRODUCTIVE_PATH_HEADS.some((term) => canonical.endsWith(term)),
      });
    }
  }

  return matches;
}

function actionForObject(object) {
  const actions = {
    草地: '检查脚下草地与草丛的差异',
    草丛: '观察草丛与花朵的分布',
    花朵: '辨认花朵颜色与气味变化',
    河流: '沿河流确认水向与退路',
    房屋: '接近房屋检查入口与外墙',
    方砖: '检查方砖与填缝的差异',
    瓷砖: '检查瓷砖表面与拼接处',
    填缝: '观察填缝材料与边缘状态',
    楼梯: '沿楼梯核对上下方向',
    平台: '检查平台边缘与连接处',
    扶手: '检查扶手连续性与松动处',
    日光灯: '比较日光灯闪烁节奏',
    墙面: '检查墙面留下的差异',
    地面: '比较地面材质与固定参照',
    天花板: '观察天花板光线变化',
    房间: '核对相邻房间结构差异',
    走廊: '核对走廊转折与固定参照',
    通道: '检查通道连接方向',
    门: '检查门框与门缝差异',
    入口: '确认入口结构与返回方向',
    出口: '观察出口周围的变化',
    水池: '沿池边试探水深变化',
    水面: '观察水面反光与波纹',
    海面: '比较海面波纹与风向',
    岛屿: '沿岛屿边缘确认地形',
    崖壁: '检查崖壁可接近位置',
    天空: '观察天空与云层的颜色变化',
    管道: '沿管道编号核对方向',
    机器: '检查机器运行反馈',
    街道: '核对路口、建筑与道路走向',
    建筑: '检查建筑入口与遮蔽处',
    树木: '比较树木与植被的变化',
    雾: '观察雾层厚度与流向',
    方碑: '检查方碑表面与周边地面',
  };
  return actions[object] ?? `检查${object}的可见差异`;
}

export function buildSourceContract(level = {}, options = {}) {
  const selectedSource = selectSceneSource(level);
  const source = [
    ...selectedSource.summary,
    ...selectedSource.blocks,
  ]
    .map((part) => truncateToCompleteSourceText(part, Number.POSITIVE_INFINITY))
    .filter(Boolean)
    .join('\n');
  const sourceRef = normalize(
    level?.sources?.primary
      ?? level?.url
      ?? level?.sourceUrl
      ?? (level?.slug ? `level:${level.slug}` : 'level:unknown'),
  );
  const references = Array.isArray(options.worldReferences) ? options.worldReferences : [];
  const positiveEntityCorpus = source.replace(
    /(?:没有|并无|未(?:发现|见到|观察到|出现)|不存在|不(?:存在|出现)|无)[^。！？；，]{0,20}(?:实体|怪物|生物|人影|巨影|异常个体|笑魇|死亡飞蛾|钝人|猎犬|无面灵|窃皮者)/gu,
    ' ',
  );

  const referencedEntities = unique(
    [...extractLoreEntityNames(level), ...references
      .filter((entry) => entry?.type === 'entity' && positiveEntityCorpus.includes(entry.name))
      .map((entry) => entry.name)],
  );
  const inferredEntityMatches = [];
  if (CORRUPTED_HUMAN_ENTITY_PATTERN.test(positiveEntityCorpus)) {
    inferredEntityMatches.push({
      canonical: '腐化人形实体',
      pattern: CORRUPTED_HUMAN_ENTITY_PATTERN,
    });
  } else if (GENERIC_ENTITY_PRESENCE_PATTERN.test(positiveEntityCorpus)) {
    inferredEntityMatches.push({
      canonical: '未分类实体',
      pattern: GENERIC_ENTITY_PRESENCE_PATTERN,
    });
  }
  const entities = unique([
    ...referencedEntities,
    ...inferredEntityMatches.map((entry) => entry.canonical),
  ]);
  const organizations = unique(
    references
      .filter((entry) => entry?.type === 'organization' && source.includes(entry.name))
      .map((entry) => entry.name),
  );
  const portableItems = unique(collectPortableItemMentions(source).map((mention) => mention.matched));
  const hazardMatches = HAZARD_RULES.filter((rule) => rule.pattern.test(source));
  // 按对象在原文中的首次出现排序，而不是按规则表顺序排序。开场应优先采用
  // 资料先定义的主体空间，不能让后文某个局部材质抢占整个场景。
  const fixedObjectMatches = OBJECT_RULES
    .map((rule) => ({ ...rule, aliases: [], index: findFirstPresentObjectIndex(source, rule.pattern) }))
    .filter((entry) => entry.index >= 0);
  const allObjectMatches = [...fixedObjectMatches, ...collectProductiveObjectMatches(source)]
    .filter((entry) => isPhysicalSourceObjectOccurrence(source, entry.index,
      source.slice(entry.index).match(entry.pattern)?.[0] || entry.canonical))
    .sort((left, right) => left.index - right.index);
  const seenObjects = new Set();
  const objectMatches = allObjectMatches.filter((entry) => {
    if (seenObjects.has(entry.canonical)) return false;
    seenObjects.add(entry.canonical);
    return true;
  });
  const operableObjects = unique(objectMatches.map((rule) => rule.canonical));
  const pathObjects = unique(objectMatches.filter((rule) => rule.path).map((rule) => rule.canonical));
  const evidence = [
    ...referencedEntities.map((name) => makeEvidence('entity', name, source, new RegExp(escapeRegExp(name), 'u'), sourceRef)),
    ...inferredEntityMatches.map((entry) => makeEvidence(
      'entity',
      entry.canonical,
      source,
      entry.pattern,
      sourceRef,
    )),
    ...portableItems.map((name) => makeEvidence('portableItem', name, source, new RegExp(escapeRegExp(name), 'u'), sourceRef)),
    ...hazardMatches.map((rule) => makeEvidence('hazard', rule.canonical, source, rule.pattern, sourceRef)),
    ...objectMatches.map((rule) => makeEvidence(
      'operableObject',
      rule.canonical,
      source,
      rule.pattern,
      sourceRef,
      rule.aliases,
      rule.index,
    )),
  ].filter(Boolean);

  if (ENTITY_GENERIC_PATTERN.test(source) && NEGATED_ENTITY_PATTERN.test(source)) {
    const location = evidenceLocation(source, NEGATED_ENTITY_PATTERN);
    if (location) {
      evidence.push({
        kind: 'entity',
        canonical: '实体',
        aliases: [],
        source: 'wiki',
        sourceRef,
        excerpt: location.excerpt,
        charStart: location.charStart,
        charEnd: location.charEnd,
        polarity: 'negated',
      });
    }
  }

  return {
    version: SOURCE_CONTRACT_VERSION,
    corpusHash: crypto.createHash('sha1').update(source).digest('hex'),
    entities,
    portableItems,
    hazards: hazardMatches.map((rule) => rule.canonical),
    organizations,
    operableObjects,
    visualCues: operableObjects.slice(0, 8),
    spatialAnchors: operableObjects.slice(0, 6),
    pathObjects,
    openingActions: unique(operableObjects.map(actionForObject)).slice(0, 4),
    evidence,
  };
}

export function attachSourceContract(level = {}, options = {}) {
  const sourceContract = buildSourceContract(level, options);
  return {
    ...level,
    sourceContract,
    hazards: sourceContract.hazards,
    entities: sourceContract.entities,
    finds: sourceContract.portableItems,
    groups: sourceContract.organizations,
    openingActions: sourceContract.openingActions,
  };
}
