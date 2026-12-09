import {
  collectPortableItemMentions,
  portableItemFamilyNames,
} from './item-grounding.js';
import { worldReferenceSeeds } from './levelSeeds.js';

const HAN_PATTERN = /\p{Script=Han}/gu;
const TERMINAL_PATTERN = /[。！？!?]+/gu;
const UNCERTAINTY_PATTERN =
  /(?:可能|也许|或许|似乎|疑似|未必|不排除|推测|尚不能|还不能|无法确定|不能确认|更像|仿佛|大概|恐怕|不确定|如果|若是)/u;
const CERTAINTY_PATTERN =
  /(?:事实证明|已经证明|可以确定|能够确定|必然是|肯定是|无疑是|真相是|结论是|这说明|这证明|就是因为)/u;
const ENTITY_MODES = new Set(['patrol', 'track', 'ambush', 'mimic', 'lure', 'giveup']);
const GENERIC_ENTITY_PATTERN = /(?:实体|怪物|生物|人影|巨影|异常个体)/gu;
const NEGATED_ENTITY_PHRASE_PATTERN =
  /(?:没有|并无|未(?:发现|见到|观察到|出现)|不存在|不(?:存在|出现)|无)[^。！？；，]{0,12}(?:实体|怪物|生物|人影|巨影|异常个体)|(?:实体|怪物|生物|人影|巨影|异常个体)[：:\s]*(?:无|未出现|没有出现|不出现|不存在|未入镜)/gu;
const NARRATOR_JUDGMENT_PATTERN =
  /你(?:已经|现在|目前|此刻|眼下|暂时|立刻|很快|终于|忽然|突然|这才|才)?(?:知道|意识到|明白|反应过来|认定|确信|必须|只能)/gu;
const ARCHIVE_IDENTITY_PATTERN =
  /(?:这里|此处|当前)?(?:是|属于|位于)?后室[^。！？]{0,24}第\s*\d+\s*层|(?:Level|层级)\s*[A-Z]?(?:\s*[-–—]?\s*)?\d+[^。！？]{0,28}(?:是后室|为后室|第\s*\d+\s*层)/iu;
const EMBEDDED_CHOICE_PATTERN = /(?:你)?(?:也|还|仍)?可以|或是|甚至可以|每一种选择/gu;
const FOCUS_TERMS = [
  '指尖', '掌心', '鞋底', '方砖', '瓷砖', '填缝', '缝隙', '墙面', '墙壁', '门框', '门缝',
  '走廊', '通道', '台阶', '扶手', '草芽', '草丛', '花朵', '光线', '回声', '温度', '变化',
  '位置', '退路', '地面', '水面', '风声', '脚步声', '纸片', '硬纸片', '折痕', '浅痕',
  '划痕', '刻痕', '毛边', '砖石', '接缝', '标记',
];
const DYNAMIC_REPEAT_STOP_PATTERN =
  /^(?:你|你的|自己|这里|这个|一个|一种|那些|这些|没有|已经|仍然|仍旧|可以|不是|只是|周围|前方|身后|开始|继续|正在|出现|发生|能够|需要|随着|保持|进行|位置|变化|方向|动作|结果|信息|空间|当前|本回合|玩家)$/u;
const ABSTRACT_REPORT_PATTERN =
  /(?:结构|依据|反馈|窗口|机制|秩序|参照|风险|状态|代价|逻辑|系统)/gu;
const METAPHOR_PATTERN =
  /(?:仿佛|如同|好似|宛如|犹如|像(?:是|一|被|有|在|把|条|块|枚|张|个|只|道|层|根|面|团|场|扇|台|架))/gu;
const APHORISTIC_ENDING_PATTERN =
  /(?:记住[^。！？]{0,36}|不要把[^。！？]{1,28}当成[^。！？]{1,28}|真正的[^。！？]{1,24}不是[^。！？]{1,24}而是[^。！？]{1,24}|路从来[^。！？]{1,32}|答案从来[^。！？]{1,32})[。！？]?$/u;
const PROSE_CLICHE_PATTERN =
  /(?:你先把这件事按事实记下|这不是结论，只是|能成立的推测只有一条|它还需要下一步验证|可用的行动空间还在|当前最该处理的是|结构腐坏|边线参照|抽走依据|窗口压短|反馈变得更具体)/u;
const META_NARRATION_PATTERN =
  /(?:wiki|维基|提示词|系统规则|用户提供|JSON|上述描述|原文中|条目中|资料中提到)/iu;
const FIELD_LABEL_NARRATION_PATTERN =
  /(?:^|\n)\s*(?:fact|sensation|inference|actionSpace|changed|stateDelta|primaryAnomaly|secondaryAnomaly|temporaryAnchor|suggestedActions|事实|感受|推测|行动空间)\s*[：:]/imu;
const YOU_LEAD_PATTERN = /^你/u;
const YOU_SENTENCE_LEAD_PATTERN = /^你/u;
const WEAK_PERCEPTION_LEAD_PATTERN = /^你(?:看见|看到|听见|发现|感觉|感到|注意到|意识到|能感觉到|能看到|能听见)/u;
const CONCRETE_DETAIL_PATTERN =
  /(?:\d|[一二三四五六七八九十]秒|厘米|毫米|分钟|百分之|%|墙|门|地面|地砖|卵石|瓷砖|灯|光|影|回声|脚步|风|雾|水|粉尘|裂缝|编号|标签|扶手|栏杆|钢|铁|木|石|玻璃|金属|管道|电箱|机器|指尖|掌心|鞋底|手电|电量|温度|气味|盐|铜)/u;
const PHYSICAL_CHANGE_PATTERN =
  /(?:裂缝|裂痕|缝隙|门缝|灯|光|光束|影|回声|脚步|声音|水声|敲击声|摩擦声|风|雾|雾层|水|水纹|波纹|海面|海水|乌云|天幕|崖壁|岩壁|石块|骨块|骨层|骨群|骨缝|浅槽|粉尘|灰尘|砂砾|沙粒|距离|温度|电量|地面|路面|街道|步道|草坪|建筑|车辙|标记点|痕迹|白痕|划痕|纹路|轮廓|墙面|表面|边缘|编号|标签|箭头|扶梯|台阶|梯段|长廊|走廊|门|窗|玻璃|座椅|扶手|退路|路径|通道|出口|入口|管道|水位|光斑|鞋印|血迹|油墨|锈纹|湿痕|碎石|卵石|金属|锁舌|护栏|接缝|检修盖|导视牌|楼层数字|卷帘门|设施)[^。！？]{0,36}(?:扩大|拓宽|缩短|提前|延后|熄灭|亮起|靠近|远离|下降|降至|上升|错位|偏移|停止|断开|变窄|变宽|裂开|滑动|移动|挪动|平移|抬起|弹出|沉下|消失|出现|多出|少掉|加快|减慢|变冷|升温|变低|变高|变亮|变暗|变浅|变深|变厚|变薄|扩散|收缩|翻起|翘起|露出|覆住|覆盖|推开|推向|折回|改向|反转|渗出|渗开|滴下|漫过|缩回|拉长|拉伸|压低|倾斜|偏斜|摆动|晃动|震动|加重|减弱|断掉|接上|重排|重合|剥落|脱落|褪色|漂移|旋转|滚动|掉落|弹开|聚拢|分散|凝结)/u;
const ABSTRACT_PHYSICAL_FALSE_POSITIVE_PATTERN =
  /(?:局面|风险|代价|压力|状态|判断|选择|信息|参照|异常|规则)[^。！？]{0,24}(?:增加|变高|变低|减少|收紧|扩大|缩短)/u;
const ACTION_PROGRESS_PATTERN = /(?:进入|钻入|钻进|爬入|爬进|穿过|通过|沿着|顺着|前进|推进|走向|靠近|退回|返回|离开|绕过|跨过|跳过|攀上|攀爬|下到|上到|走出|冲入|跑向|移动|抵达|到达|来到|深入|越过|拐过|翻过)/u;
const ACTION_NEW_LOCATION_PATTERN = /(?:内部|里面|管内|其中|另一侧|新的一段|深处|拐角后|尽头|支路|下层|上层|门后|通道内|前方|身后|原地之外|离开.{0,12}(?:入口|起点|锚点|位置)|距离.{0,12}(?:增加|缩短|拉开|变远|变近))/u;
const ACTION_APPROACH_LOCATION_PATTERN = /(?:脚下|门前|门旁|窗边|入口处|平台上|台阶上|目标旁|目标前|目标外侧|目标内侧|靠近|接近|旁边|近处|外侧|内侧|距离.{0,12}(?:缩短|拉开|变近|变远))/u;
const ACTION_NEW_EVIDENCE_PATTERN = /(?:发现|找到|露出|出现|传来|听见|看见|辨出|确认|显示|摆着|堆着|悬着|堵住|亮着|刻着|渗出|通向|多出|少掉|留下|碰到|撞上|遇到|映出|贴着)/u;
const ACTION_RESULT_PATTERNS = Object.freeze({
  operate: /(?:打开|关闭|按下|拧开|启动|装入|取出|拿起|捡起|收集|捞取|放置|替换|固定|标记|记录|改变|移动|弹开|亮起|熄灭|断开|接上|落下|脱落|卡住|滑开)/u,
  search: /(?:发现|找到|未找到|没有找到|排除|确认没有|翻出|取出|露出|藏着|留下|辨认)/u,
  observe: /(?:看见|看到|听见|听到|观察到|确认|核对|比对|测得|辨出|显示|记录|读出|分辨)/u,
  rest: /(?:呼吸|体力|水分|时间|恢复|缓下来|停留|等待|消耗|下降|上升|变冷|变热)/u,
  interact: ACTION_NEW_EVIDENCE_PATTERN,
});

const ACTION_VERB_PATTERN =
  /(?:观察|检查|查看|探查|审视|辨认|核对|确认|测量|比较|比对|标记|擦拭|擦去|抹去|涂抹|刮取|嗅闻|绕开|绕行|避开|退到|退回|退至|守住|贴近|贴着|靠近|凑近|触摸|贴住|敲击|按下|旋转|倾听|监听|照向|照亮|拉开|拉出|推动|推开|撬开|翻找|捡起|拾起|拾取|拿起|拿取|拿走|取出|取下|取走|收起|收集|采集|采摘|捞取|抓住|握住|割下|剪下|拔出|喝下|丢下|停在|沿着|沿|进入|穿过|跨过|钻过|探入|攀上|攀爬|跳向|试探|记录|对比|摸索|盯住|刻下|打开|关闭|遮住|盖住|盖上|绑住|固定|替换|挪动|移动|搬动|拆下|拆卸|使用|包扎|躲进|横穿)/u;
const ACTION_VERB_GLOBAL_PATTERN =
  /(?:观察|检查|查看|探查|审视|辨认|核对|确认|测量|比较|比对|标记|擦拭|擦去|抹去|涂抹|刮取|嗅闻|绕开|绕行|避开|退到|退回|退至|守住|贴近|贴着|靠近|凑近|触摸|贴住|敲击|按下|旋转|倾听|监听|照向|照亮|拉开|拉出|推动|推开|撬开|翻找|捡起|拾起|拾取|拿起|拿取|拿走|取出|取下|取走|收起|收集|采集|采摘|捞取|抓住|握住|割下|剪下|拔出|喝下|丢下|停在|沿着|沿|进入|穿过|跨过|钻过|探入|攀上|攀爬|跳向|试探|记录|对比|摸索|盯住|刻下|打开|关闭|遮住|盖住|盖上|绑住|固定|替换|挪动|移动|搬动|拆下|拆卸|使用|包扎|躲进|横穿)/gu;
const EXTENDED_ACTION_VERB_PATTERN = /(?:扫净|扫开|倒在|倒向|刮出|拧动|拧开|接取|抿取|抿一口|塞进|塞入|装入|掏出|按亮|照射|对准|开启|启动|放置|放在|抵住|踩住|踏上|跨入|贴靠|展开|折叠|搅动|泼向|校准|压住|贴上|铺开|浸湿|补记|补充)/u;
const EXTENDED_ACTION_VERB_GLOBAL_PATTERN = /(?:扫净|扫开|倒在|倒向|刮出|拧动|拧开|接取|抿取|抿一口|塞进|塞入|装入|掏出|按亮|照射|对准|开启|启动|放置|放在|抵住|踩住|踏上|跨入|贴靠|展开|折叠|搅动|泼向|校准|压住|贴上|铺开|浸湿|补记|补充)/gu;
const WEAK_ACTION_PATTERN =
  /^(?:继续探索|寻找线索|观察周围|查看周围|四处看看|继续前进|向前走|往前走|前进|后退|离开这里|等待一下|原地等待|随便看看)$/u;

const ACTION_STRATEGIES = [
  ['retreat', /(?:退到|退回|退至|绕开|绕行|避开|守住|躲进|关闭|遮住)/u],
  ['prepare', /(?:标记|记录|补记|刻下|遮住|盖住|盖上|绑住|固定|替换|放置|放在|压住|贴上|铺开|浸湿|使用|包扎|取出|掏出|按亮|开启|启动|补充|喝下|抿取|抿一口)/u],
  ['verify', /(?:观察|检查|查看|探查|审视|辨认|核对|确认|测量|比较|比对|刮取|嗅闻|倾听|监听|照向|照亮|照射|试探|对比|盯住)/u],
  ['exploit', /(?:擦拭|擦去|抹去|涂抹|敲击|按下|旋转|拧动|拧开|拉开|拉出|推动|推开|撬开|翻找|捡起|拾起|拾取|拿起|拿取|拿走|取下|取走|收起|抓住|握住|割下|剪下|拔出|摸索|打开|挪动|移动|搬动|拆下|拆卸|扫净|扫开|倒在|倒向|刮出|接取|塞进|塞入|装入|抵住|踩住|踏上|跨入|搅动|泼向|校准|贴近|贴着|靠近|进入|穿过|跨过|钻过|攀上|攀爬|跳向|横穿|收集|采集|采摘|捞取)/u],
];

const DOMAIN_CUES = {
  water: ['水面', '水池', '泳池', '深水', '波纹', '潮水', '落脚点', '湿滑', '池壁'],
  hallway: ['走廊', '长廊', '门框', '门牌', '拐角', '转角', '重复结构'],
  room: ['房间', '室内', '家具', '窗口', '出口', '死角'],
  street: ['街道', '路口', '路灯', '住宅', '车道', '人行道', '掩体'],
  hotel: ['酒店', '旅馆', '前台', '地毯', '吊灯', '客房', '门牌'],
  mall: ['商场', '商城', '中庭', '店铺', '柜台', '收银台', '扶梯', '导视'],
  garden: ['花园', '植被', '真菌', '菇林', '浓雾', '花卉'],
  meadow: ['草原', '草坪', '草地', '草丛', '花朵', '河流', '羊群', '天空'],
  winter: ['风雪', '冰雪', '低温', '脚印', '冻土', '雪林', '小屋'],
  onsen: ['温泉', '重力', '倒置', '落脚面', '梯子', '壁橱'],
  fall: ['下坠', '坠落', '抓附', '冲击', '云海', '失重'],
  monolith: ['方碑', '长方体', '唯一参照', '出口条件', '空旷区域'],
  default: ['参照物', '异常', '退路'],
};

const STRONG_CROSS_DOMAIN_CUES = new Set([
  '泳池',
  '收银台',
  '商场中庭',
  '温泉',
  '雪林',
  '方碑',
  '下坠',
  '坠落',
  '深水',
]);
const ACTION_OBJECT_RULES = Object.freeze([
  ['门', /门框|门缝|房门|木门|铁门|侧门|维修门|门/u],
  ['通风口', /通风口|风道/u],
  ['脚印', /脚印|鞋印/u],
  ['留言', /留言|纸条|便签/u],
  ['广播', /广播|扬声器|喇叭/u],
  ['货架', /货架/u],
  ['柜台', /柜台|服务台|(?<!当)前台/u],
  ['楼梯', /楼梯|阶梯|台阶/u],
  ['平台', /平台/u],
  ['扶手', /扶手|栏杆/u],
  ['瓷砖', /瓷砖|方砖|地砖/u],
  ['管道', /管道|管线/u],
  ['水池', /水池|泳池|浅池/u],
  ['温泉', /温泉/u],
  ['窗', /窗户|窗框|橱窗|窗/u],
  ['机器', /机器|设备|机械/u],
  ['饮水机', /饮水机|水龙头|龙头/u],
  ['方碑', /方碑|长方体/u],
]);

export const STORY_QUALITY_LIMITS = Object.freeze({
  narrativeChineseCharacters: 500,
  narrativeTargetMaxChineseCharacters: 1400,
  narrativeHardMaxChineseCharacters: 1800,
  situationMinChineseCharacters: 120,
  situationMaxChineseCharacters: 200,
  situationSentences: 3,
  suggestedActionsMin: 3,
  suggestedActionsMax: 5,
  actionMinChineseCharacters: 8,
  actionMaxChineseCharacters: 20,
});

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedComparable(value) {
  return text(value)
    .toLowerCase()
    .replace(/(?:正在|当前|本轮|已经|发生|出现|其中|这个|一种|的)/gu, '')
    .replace(/[事实感受推测判断结论观察身体玩家你当前本轮可见说明表明]/gu, '')
    .replace(/[^\p{Script=Han}a-z0-9]/gu, '');
}

function bigrams(value) {
  const source = [...value];
  const result = [];
  for (let index = 0; index < source.length - 1; index += 1) {
    result.push(`${source[index]}${source[index + 1]}`);
  }
  return result;
}

export function countChineseCharacters(value = '') {
  return (String(value).match(HAN_PATTERN) ?? []).length;
}

export function splitCompleteSentences(value = '') {
  const source = text(value);
  if (!source) return { sentences: [], complete: false };

  const sentences = source
    .split(TERMINAL_PATTERN)
    .map((item) => item.trim())
    .filter(Boolean);
  const terminalGroups = source.match(TERMINAL_PATTERN) ?? [];
  const lastTerminal = Math.max(
    source.lastIndexOf('。'),
    source.lastIndexOf('！'),
    source.lastIndexOf('？'),
    source.lastIndexOf('!'),
    source.lastIndexOf('?'),
  );
  const trailing = lastTerminal >= 0
    ? source.slice(lastTerminal + 1).replace(/[\s"'”’）】》]+/gu, '')
    : source;

  return {
    sentences,
    complete: terminalGroups.length === sentences.length && trailing.length === 0,
  };
}

export function areSemanticallyRepeated(left = '', right = '') {
  const a = normalizedComparable(left);
  const b = normalizedComparable(right);
  if (!a || !b) return false;
  if (a === b) return true;

  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length >= 6 && longer.includes(shorter) && shorter.length / longer.length >= 0.68) {
    return true;
  }

  const leftPairs = bigrams(a);
  const rightPairs = bigrams(b);
  if (leftPairs.length === 0 || rightPairs.length === 0) return false;
  const remaining = [...rightPairs];
  let overlap = 0;
  for (const pair of leftPairs) {
    const index = remaining.indexOf(pair);
    if (index < 0) continue;
    overlap += 1;
    remaining.splice(index, 1);
  }
  const dice = (2 * overlap) / (leftPairs.length + rightPairs.length);
  return dice >= 0.78;
}

function actionStrategy(value) {
  return ACTION_STRATEGIES.find(([, pattern]) => pattern.test(value))?.[0] ?? 'other';
}

function actionRepeatedInNarrative(action, narrative) {
  const actionKey = normalizedComparable(action);
  if (actionKey.length < 6) return false;

  const sentences = splitCompleteSentences(narrative).sentences;
  return sentences.some((sentence) => {
    if (/(?:可以|可选择|若|如果|打算|准备|尚未|还没|没有)/u.test(sentence)) {
      return false;
    }
    const sentenceKey = normalizedComparable(sentence);
    return (
      sentenceKey.includes(actionKey) &&
      /你(?:已|刚|随即|立刻|伸|抬|按|拧|拉|推|撬|检查|观察|核对|标记|照|退|沿|进入|穿过|使用|把|用)/u.test(sentence)
    );
  });
}

function validateActions(actions, addError, scene = {}, context = {}) {
  if (!Array.isArray(actions)) {
    addError('actions_missing', 'suggestedActions 必须是数组。');
    return { count: 0, strategyCount: 0 };
  }

  const normalized = actions.map(text).filter(Boolean);
  if (
    normalized.length < STORY_QUALITY_LIMITS.suggestedActionsMin ||
    normalized.length > STORY_QUALITY_LIMITS.suggestedActionsMax
  ) {
    addError('actions_count', 'suggestedActions 必须包含 3-5 条模型生成动作。');
  }

  normalized.forEach((action, index) => {
    const chineseLength = countChineseCharacters(action);
    const residue = action
      .replace(ACTION_VERB_GLOBAL_PATTERN, '')
      .replace(EXTENDED_ACTION_VERB_GLOBAL_PATTERN, '')
      .replace(/(?:先|再|立即|谨慎|缓慢|快速|周围|附近|这里|那里|方向|位置)/gu, '');
    if (
      chineseLength < STORY_QUALITY_LIMITS.actionMinChineseCharacters ||
      chineseLength > STORY_QUALITY_LIMITS.actionMaxChineseCharacters
    ) {
      addError('action_length', `第 ${index + 1} 条动作必须为 8-20 个中文字符。`);
    }
    if (
      WEAK_ACTION_PATTERN.test(action) ||
      (!ACTION_VERB_PATTERN.test(action) && !EXTENDED_ACTION_VERB_PATTERN.test(action)) ||
      countChineseCharacters(residue) < 2
    ) {
      addError('action_not_concrete', `第 ${index + 1} 条动作“${action}”缺少具体对象或可执行动作。`);
    }
  });

  for (let left = 0; left < normalized.length; left += 1) {
    for (let right = left + 1; right < normalized.length; right += 1) {
      if (areSemanticallyRepeated(normalized[left], normalized[right])) {
        addError('actions_repeated', `第 ${left + 1}、${right + 1} 条动作过于相似。`);
      }
    }
  }

  const previousAction = text(context?.previousAction);
  normalized.forEach((action, index) => {
    if (
      (previousAction && areSemanticallyRepeated(action, previousAction)) ||
      actionRepeatedInNarrative(action, scene?.narrative)
    ) {
      addError(
        'action_repeats_completed_action',
        `第 ${index + 1} 条动作“${action}”重复了玩家本轮动作或正文中已经完成的操作。`,
      );
    }
  });

  const strategies = new Set(normalized.map(actionStrategy));
  strategies.delete('other');
  if (normalized.length >= 3 && strategies.size < 3) {
    addError(
      'actions_not_differentiated',
      'suggestedActions 至少需要覆盖 verify、exploit、prepare、retreat 中三种策略。',
    );
  }

  return { count: normalized.length, strategyCount: strategies.size };
}

function splitNarrativeParagraphs(value = '') {
  return text(value)
    .split(/\n\s*\n/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

function repeatedPairCount(items = [], minimumChineseCharacters = 12) {
  let count = 0;
  for (let left = 0; left < items.length; left += 1) {
    if (countChineseCharacters(items[left]) < minimumChineseCharacters) continue;
    for (let right = left + 1; right < items.length; right += 1) {
      if (countChineseCharacters(items[right]) < minimumChineseCharacters) continue;
      if (areSemanticallyRepeated(items[left], items[right])) count += 1;
    }
  }
  return count;
}

function dynamicPhraseRepetitions(value = '') {
  const paragraphs = splitNarrativeParagraphs(value);
  const stats = new Map();
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const chunks = paragraph.match(/[\p{Script=Han}]{2,}/gu) ?? [];
    for (const chunk of chunks) {
      for (const size of [4, 3, 2]) {
        if (chunk.length < size) continue;
        for (let index = 0; index <= chunk.length - size; index += 1) {
          const phrase = chunk.slice(index, index + size);
          if (DYNAMIC_REPEAT_STOP_PATTERN.test(phrase)) continue;
          const entry = stats.get(phrase) ?? { phrase, count: 0, paragraphs: new Set() };
          entry.count += 1;
          entry.paragraphs.add(paragraphIndex);
          stats.set(phrase, entry);
        }
      }
    }
  });
  return [...stats.values()]
    .map((entry) => ({ phrase: entry.phrase, count: entry.count, paragraphCount: entry.paragraphs.size }))
    .filter((entry) => {
      if (entry.phrase.length === 4) return entry.count >= 5 && entry.paragraphCount >= 3;
      if (entry.phrase.length === 3) return entry.count >= 6 && entry.paragraphCount >= 3;
      return entry.count >= 8 && entry.paragraphCount >= 4;
    })
    .sort((left, right) => right.count - left.count || right.phrase.length - left.phrase.length)
    .slice(0, 8);
}

function validateNarrativeProse(narrative, addError) {
  const source = text(narrative);
  const chineseCharacters = countChineseCharacters(source);
  const paragraphs = splitNarrativeParagraphs(source);
  const sentences = splitCompleteSentences(source).sentences;
  const narratorJudgmentCount = (source.match(NARRATOR_JUDGMENT_PATTERN) ?? []).length;
  const abstractReportCount = (source.match(ABSTRACT_REPORT_PATTERN) ?? []).length;
  const metaphorCount = (source.match(METAPHOR_PATTERN) ?? []).length;
  const repeatedParagraphPairs = repeatedPairCount(paragraphs, 40);
  const repeatedSentencePairs = repeatedPairCount(sentences, 14);
  const youLeadCount = paragraphs.filter((paragraph) => YOU_LEAD_PATTERN.test(paragraph)).length;
  const youSentenceLeadCount = sentences.filter((sentence) => YOU_SENTENCE_LEAD_PATTERN.test(sentence)).length;
  const weakPerceptionLeadCount = sentences.filter((sentence) => WEAK_PERCEPTION_LEAD_PATTERN.test(sentence)).length;
  const consecutiveYouSentenceLeadCount = sentences.reduce((count, sentence, index, list) => {
    if (index === 0) return count;
    return YOU_SENTENCE_LEAD_PATTERN.test(sentence) && YOU_SENTENCE_LEAD_PATTERN.test(list[index - 1])
      ? count + 1
      : count;
  }, 0);
  const repeatedLeadCount = paragraphs.reduce((count, paragraph, index, list) => {
    if (index === 0) return count;
    const currentLead = paragraph.replace(/[^\p{Script=Han}a-z0-9]/giu, '').slice(0, 2);
    const previousLead = list[index - 1].replace(/[^\p{Script=Han}a-z0-9]/giu, '').slice(0, 2);
    return currentLead && currentLead === previousLead ? count + 1 : count;
  }, 0);
  const concreteParagraphCount = paragraphs.filter((paragraph) => CONCRETE_DETAIL_PATTERN.test(paragraph)).length;
  const physicalChangeCount = sentences.filter(
    (sentence) => PHYSICAL_CHANGE_PATTERN.test(sentence) && !ABSTRACT_PHYSICAL_FALSE_POSITIVE_PATTERN.test(sentence),
  ).length;
  const lastSentence = sentences.at(-1) ?? '';
  const abstractReportLimit = Math.max(8, Math.ceil(chineseCharacters / 90));
  // 小说化叙事需要少量持续意象；只拦截密集连环比喻，不再误伤正常文学表达。
  const metaphorLimit = Math.max(5, Math.ceil(chineseCharacters / 140));
  const embeddedChoiceCount = (source.match(EMBEDDED_CHOICE_PATTERN) ?? []).length;
  const focusEchoes = FOCUS_TERMS
    .map((term) => ({ term, count: source.split(term).length - 1 }))
    .filter((entry) => entry.count >= 5)
    .sort((left, right) => right.count - left.count);
  const focusEchoOverflow = focusEchoes.reduce((sum, entry) => sum + Math.max(0, entry.count - 4), 0);
  const dynamicRepeats = dynamicPhraseRepetitions(source);

  if (narratorJudgmentCount > 0) {
    addError(
      'narrator_judgment',
      'narrative 不得用“你知道、意识到、明白、必须、只能”等措辞替玩家下判断。',
    );
  }
  if (ARCHIVE_IDENTITY_PATTERN.test(source)) {
    addError('archive_identity_in_narrative', 'narrative 不得直报 Level 编号、层群归属或档案身份。');
  }
  if (embeddedChoiceCount >= 3) {
    addError('embedded_choices_in_narrative', 'narrative 不得罗列下一步选择；候选行动由界面单独显示。');
  }
  if (focusEchoOverflow >= 4) {
    addError(
      'focal_word_repetition',
      `narrative 核心名词重复过密：${focusEchoes.slice(0, 4).map((entry) => `${entry.term}${entry.count}次`).join('、')}。`,
    );
  }
  if (dynamicRepeats.length > 0) {
    addError(
      'dynamic_phrase_repetition',
      `narrative 存在跨段高频短语：${dynamicRepeats.slice(0, 5).map((entry) => `${entry.phrase}${entry.count}次/${entry.paragraphCount}段`).join('、')}。`,
    );
  }
  if (abstractReportCount > abstractReportLimit) {
    addError(
      'abstract_report_dense',
      `narrative 抽象报告词出现 ${abstractReportCount} 次，超过当前长度允许的 ${abstractReportLimit} 次。`,
    );
  }
  if (metaphorCount > metaphorLimit) {
    addError(
      'metaphor_dense',
      `narrative 明确比喻出现 ${metaphorCount} 次，超过当前长度允许的 ${metaphorLimit} 次。`,
    );
  }
  if (APHORISTIC_ENDING_PATTERN.test(source)) {
    addError('aphoristic_ending', 'narrative 结尾不得写成格言、作者评语或鸡汤式总结。');
  }
  if (PROSE_CLICHE_PATTERN.test(source)) {
    addError('prose_cliche', 'narrative 出现脱离当前 Level 的固定报告腔或抽象套话。');
  }
  if (META_NARRATION_PATTERN.test(source)) {
    addError('meta_narration', 'narrative 不得提及 wiki、提示词、系统规则或资料来源。');
  }
  if (FIELD_LABEL_NARRATION_PATTERN.test(source)) {
    addError('field_label_narration', 'narrative 不得把 fact、sensation、inference 或“事实/感受/推测”等字段标签写进正文。');
  }
  if (repeatedParagraphPairs > 0) {
    addError('narrative_paragraph_repeated', 'narrative 存在高度重复的自然段。');
  }
  if (repeatedSentencePairs >= 2) {
    addError('narrative_sentence_repeated', 'narrative 存在多组高度重复的句子。');
  }
  if (paragraphs.length >= 3 && youLeadCount > 2) {
    addError('paragraph_lead_monotony', 'narrative 至多允许 2 个自然段以“你”开头，段首必须有物体、声音、光线、位置或动作后果的变化。');
  }
  if (sentences.length >= 8 && youSentenceLeadCount > 6) {
    addError('you_sentence_overuse', 'narrative 中以“你”开头的完整句过多，第二人称不能变成机械主语重复。');
  }
  if (consecutiveYouSentenceLeadCount >= 2) {
    addError('you_sentence_repeated', 'narrative 不得连续多句以“你”开头。');
  }
  if (weakPerceptionLeadCount > 2) {
    addError('weak_perception_lead', 'narrative 不得反复用“你看见/听见/发现/感觉”开句，要让物体和变化主动进入句首。');
  }
  if (repeatedLeadCount > 0) {
    addError('paragraph_lead_repeated', 'narrative 存在连续自然段使用相同段首，节奏过于机械。');
  }
  if (paragraphs.length >= 4 && concreteParagraphCount < paragraphs.length - 1) {
    addError('paragraph_not_concrete', 'narrative 大多数自然段必须包含材质、位置、声音、光线、数字或身体触感等具体细节。');
  }
  if (paragraphs.length >= 4 && physicalChangeCount < 3) {
    addError('physical_change_sparse', 'narrative 至少需要 3 处物体、声音、光线、距离或资源的可观察变化。');
  }
  if (lastSentence && !PHYSICAL_CHANGE_PATTERN.test(lastSentence)) {
    addError('ending_not_physical', 'narrative 最后一句必须停在正在发生的物理变化上，而不是判断、格言或风险总结。');
  }

  return {
    paragraphCount: paragraphs.length,
    sentenceCount: sentences.length,
    narratorJudgmentCount,
    abstractReportCount,
    abstractReportLimit,
    metaphorCount,
    metaphorLimit,
    repeatedParagraphPairs,
    repeatedSentencePairs,
    youLeadCount,
    youSentenceLeadCount,
    weakPerceptionLeadCount,
    consecutiveYouSentenceLeadCount,
    repeatedLeadCount,
    concreteParagraphCount,
    physicalChangeCount,
  };
}

function hasPositiveActionCue(narrative, pattern) {
  return splitCompleteSentences(narrative).sentences.some((sentence) => {
    const lead = sentence.slice(0, 18);
    if (/(?:没有|未|无法|不能|尚未|只差|没能)/u.test(lead)) return false;
    const matchIndex = sentence.search(pattern);
    if (matchIndex < 0) return false;
    const beforeMatch = sentence.slice(Math.max(0, matchIndex - 12), matchIndex);
    return !/(?:没有|未|无法|不能|尚未|只差|没能|只是|仅仅)[^，。！？；]{0,8}$/u.test(beforeMatch);
  });
}

function validateActionExecution(scene = {}, context = {}, addError = () => {}) {
  const contract = context?.actionExecution;
  if (!contract?.mode) return;

  const narrative = text(scene?.narrative);
  const narrativeParagraphs = splitNarrativeParagraphs(narrative);
  const actionParagraph = narrativeParagraphs[0] || narrative;
  const actionWindow = narrativeParagraphs.slice(0, 2).join(' ') || narrative;
  const mode = text(contract.mode).toLowerCase();
  const target = text(contract.target);
  if (mode === 'move') {
    const moved = hasPositiveActionCue(actionParagraph, ACTION_PROGRESS_PATTERN);
    const locationPattern = contract.movementKind === 'approach'
      ? ACTION_APPROACH_LOCATION_PATTERN
      : ACTION_NEW_LOCATION_PATTERN;
    const newLocation = hasPositiveActionCue(actionWindow, locationPattern);
    const newEvidence = hasPositiveActionCue(actionWindow, ACTION_NEW_EVIDENCE_PATTERN);
    const targetPresent = !target || actionWindow.includes(target);
    if (!moved || !newLocation || !newEvidence || !targetPresent) {
      addError(
        'action_not_executed',
        `移动动作“${text(contract.action) || '未命名动作'}”没有兑现：正文必须写出离开原位置、抵达新位置以及新位置中的对象或阻碍。`,
      );
    }

    const previousPosition = text(context?.previousPosition || context?.previousAnchor);
    const currentPosition = text(scene?.temporaryAnchor || scene?.visualContinuity?.position);
    if (
      previousPosition &&
      currentPosition &&
      areSemanticallyRepeated(previousPosition, currentPosition)
    ) {
      addError(
        'position_not_advanced',
        `移动动作完成后位置仍是“${currentPosition}”，必须更新临时锚点或位置记录。`,
      );
    }
    return;
  }

  const resultPattern = ACTION_RESULT_PATTERNS[mode] || ACTION_NEW_EVIDENCE_PATTERN;
  if (!hasPositiveActionCue(actionParagraph, resultPattern)) {
    addError(
      'action_not_executed',
      `动作“${text(contract.action) || '未命名动作'}”只有准备或姿态描写，没有写出具体结果。`,
    );
  }
}

function normalizeSignal(value) {
  return text(value)
    .replace(/[“”"'《》「」【】\[\]（）()]/gu, '')
    .replace(/\s+/gu, '');
}

function collectLevelSignals(level = {}) {
  const contract = level?.semanticContract ?? {};
  const candidates = [
    ...(contract.domainRequiredCues ?? []),
    ...(contract.mustIncludeCues ?? []),
    ...(level?.hazards ?? []),
    ...(level?.finds ?? []),
    ...(level?.entities ?? []),
  ]
    .map(normalizeSignal)
    .filter((item) => countChineseCharacters(item) >= 2 && item.length <= 24);
  return [...new Set(candidates)].slice(0, 24);
}

function sceneSemanticText(scene = {}) {
  return [
    scene.narrative,
    scene.situation,
    scene.primaryAnomaly,
    scene.secondaryAnomaly,
    scene.temporaryAnchor,
    ...(Array.isArray(scene.changed) ? scene.changed : []),
    ...Object.values(scene.evidenceLoop ?? {}),
    ...(Array.isArray(scene.suggestedActions) ? scene.suggestedActions : []),
    scene.imagePromptText,
    ...(Array.isArray(scene.imagePrompts) ? scene.imagePrompts : []),
  ]
    .map(text)
    .filter(Boolean)
    .join(' ');
}

function discoveryGroupText(group = []) {
  return (Array.isArray(group) ? group : [])
    .map((entry) => {
      if (typeof entry === 'string') {
        return entry;
      }
      return [entry?.name, entry?.detail].filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join(' ');
}

function collectAllowedEntityNames(level = {}, context = {}) {
  const eventText = text(context?.eventConstraint);
  return [...new Set([
    ...(level?.entities ?? []),
    ...(context?.allowedEntities ?? []),
    ...(Array.isArray(context?.discoveredEntities)
      ? context.discoveredEntities.map((entry) => typeof entry === 'string' ? entry : entry?.name)
      : []),
    ...worldReferenceSeeds
      .filter((entry) => entry.type === 'entity' && eventText.includes(entry.name))
      .map((entry) => entry.name),
  ].map(text).filter(Boolean))];
}

function entitySceneCorpus(scene = {}) {
  return [
    sceneSemanticText(scene),
    scene.statusText,
    scene.feedbackSummary,
    scene.unresolvedHook,
    ...Object.values(scene.entityBehavior ?? {}),
    discoveryGroupText(scene?.discoveries?.entities),
  ].map(text).filter(Boolean).join(' ');
}

export function validateEntityGrounding(scene = {}, level = {}, context = {}) {
  const errors = [];
  const allowedEntities = collectAllowedEntityNames(level, context);
  const allowed = new Set(allowedEntities);
  const corpus = entitySceneCorpus(scene);
  const knownMentions = worldReferenceSeeds
    .filter((entry) => entry.type === 'entity' && corpus.includes(entry.name))
    .map((entry) => entry.name);
  const discoveredNames = (Array.isArray(scene?.discoveries?.entities)
    ? scene.discoveries.entities
    : [])
    .map((entry) => text(typeof entry === 'string' ? entry : entry?.name))
    .filter(Boolean);
  const ungroundedNames = [...new Set(
    [...knownMentions, ...discoveredNames].filter((name) => !allowed.has(name)),
  )];
  if (ungroundedNames.length > 0) {
    errors.push({
      code: 'ungrounded_entity',
      message: `场景出现没有 Wiki、事件或持续状态来源的实体：${ungroundedNames.join('、')}。`,
    });
  }

  const entityBehavior = scene?.entityBehavior && typeof scene.entityBehavior === 'object'
    ? scene.entityBehavior
    : {};
  const hasEntityBehavior = ['mode', 'trigger', 'constraint'].some((key) => text(entityBehavior[key]));
  const positiveGenericCorpus = corpus.replace(NEGATED_ENTITY_PHRASE_PATTERN, ' ');
  const genericMentions = positiveGenericCorpus.match(GENERIC_ENTITY_PATTERN) ?? [];
  if (allowedEntities.length === 0 && (hasEntityBehavior || discoveredNames.length > 0 || genericMentions.length > 0)) {
    errors.push({
      code: 'entity_not_allowed',
      message: '当前层级及持续状态没有实体来源，entityBehavior、实体发现和实体描写必须为空。',
    });
  }

  return {
    passed: errors.length === 0,
    errors,
    metrics: {
      allowedEntities,
      mentionedEntities: [...new Set([...knownMentions, ...discoveredNames])],
      genericEntityMentions: genericMentions.length,
    },
  };
}

function inventoryFamilyKey(name = '') {
  const mentions = collectPortableItemMentions(name);
  return mentions[0]?.canonical || text(name);
}

export function validateInventoryChanges(scene = {}, context = {}) {
  const errors = [];
  const inventoryCounts = new Map();
  for (const item of Array.isArray(context?.inventory) ? context.inventory : []) {
    const key = inventoryFamilyKey(item?.name);
    if (!key) continue;
    inventoryCounts.set(key, (inventoryCounts.get(key) ?? 0) + Math.max(0, Number(item?.qty ?? 0) || 0));
  }

  for (const change of Array.isArray(scene?.inventoryChanges) ? scene.inventoryChanges : []) {
    const qty = Number(change?.qty);
    if (!Number.isInteger(qty) || qty <= 0) {
      errors.push({
        code: 'inventory_change_invalid_qty',
        message: `物品“${text(change?.name) || '未命名'}”的变更数量必须是正整数。`,
      });
      continue;
    }
    if (change?.type === 'remove') {
      const key = inventoryFamilyKey(change?.name);
      const available = inventoryCounts.get(key) ?? 0;
      if (qty > available) {
        errors.push({
          code: 'inventory_remove_exceeds_available',
          message: `物品“${text(change?.name)}”移除 ${qty} 件，但当前仅有 ${available} 件。`,
        });
      } else {
        inventoryCounts.set(key, available - qty);
      }
    } else if (change?.type !== 'add') {
      errors.push({
        code: 'inventory_change_invalid_type',
        message: 'inventoryChanges.type 只能是 add 或 remove。',
      });
    }
  }

  return {
    passed: errors.length === 0,
    errors,
  };
}

export function validateActionObjectGrounding(scene = {}, level = {}, context = {}) {
  const allowedCorpus = [
    ...(level?.summary ?? []),
    ...(level?.blocks ?? []),
    ...(level?.sourceContract?.operableObjects ?? []),
    ...(level?.sourceContract?.pathObjects ?? []),
    ...(level?.sourceContract?.spatialAnchors ?? []),
    ...(level?.sourceContract?.visualCues ?? []),
    ...(Array.isArray(context?.allowedActionObjects) ? context.allowedActionObjects : []),
    context?.eventConstraint,
    ...(Array.isArray(context?.inventory)
      ? context.inventory.flatMap((item) => [item?.name, item?.detail])
      : []),
  ].filter(Boolean).join(' ');
  const errors = [];
  for (const action of Array.isArray(scene?.suggestedActions) ? scene.suggestedActions : []) {
    for (const [canonical, pattern] of ACTION_OBJECT_RULES) {
      if (pattern.test(action) && !pattern.test(allowedCorpus)) {
        errors.push({
          code: 'ungrounded_action_object',
          message: `动作“${action}”使用了当前 Wiki、事件和背包中不存在的对象：${canonical}。`,
        });
      }
    }
  }
  return { passed: errors.length === 0, errors };
}

export function validatePortableItemGrounding(scene = {}, level = {}, context = {}) {
  const allowedCorpus = [
    ...(level?.summary ?? []),
    ...(level?.blocks ?? []),
    ...(level?.finds ?? []),
    ...(Array.isArray(context?.inventory)
      ? context.inventory.flatMap((item) => [item?.name, item?.detail])
      : []),
    context?.eventConstraint,
    ...(context?.allowedItems ?? []),
  ]
    .filter(Boolean)
    .join(' ');
  const allowedFamilies = portableItemFamilyNames(allowedCorpus);
  const sceneCorpus = [
    sceneSemanticText(scene),
    scene.statusText,
    scene.feedbackSummary,
    scene.unresolvedHook,
    scene?.stateDelta?.resources,
    ...(Array.isArray(scene?.inventoryChanges)
      ? scene.inventoryChanges.flatMap((item) => [item?.name, item?.detail])
      : []),
    discoveryGroupText(scene?.discoveries?.items),
  ]
    .filter(Boolean)
    .join(' ');
  const mentions = collectPortableItemMentions(sceneCorpus);
  const ungrounded = mentions.filter((mention) => !allowedFamilies.has(mention.canonical));
  const uniqueUngrounded = [...new Set(ungrounded.map((mention) => mention.matched))];

  return {
    passed: uniqueUngrounded.length === 0,
    errors: uniqueUngrounded.length === 0
      ? []
      : [{
          code: 'ungrounded_item',
          message: `场景出现没有 Wiki、事件或背包来源的物品：${uniqueUngrounded.join('、')}。`,
        }],
    metrics: {
      allowedItemFamilies: [...allowedFamilies],
      mentionedItems: mentions.map((mention) => mention.matched),
      ungroundedItems: uniqueUngrounded,
    },
  };
}

export function validateLevelSemanticContract(scene = {}, level = {}) {
  const errors = [];
  const contract = level?.semanticContract ?? {};
  const domain = text(contract.domain).toLowerCase() || 'default';
  const semanticText = sceneSemanticText(scene);
  const levelCorpus = [
    ...(level?.summary ?? []),
    ...(level?.blocks ?? []),
    ...(level?.hazards ?? []),
    ...(level?.finds ?? []),
    ...(level?.entities ?? []),
  ]
    .map(text)
    .join(' ');
  const signals = collectLevelSignals(level);
  const signalHits = signals.filter((signal) => semanticText.includes(signal));
  const currentDomainCues = DOMAIN_CUES[domain] ?? DOMAIN_CUES.default;
  const currentDomainHits = currentDomainCues.filter((cue) => semanticText.includes(cue));

  if (signals.length > 0 && signalHits.length === 0 && currentDomainHits.length < 2) {
    errors.push({
      code: 'level_signal_missing',
      message: `场景没有落实 ${level?.label || level?.slug || '当前 Level'} 语料中的具体信号。`,
    });
  }

  const forbiddenCues = [...new Set((contract.forbiddenCues ?? []).map(normalizeSignal).filter(Boolean))]
    .filter((cue) => !levelCorpus.includes(cue));
  const forbiddenHits = forbiddenCues.filter((cue) => semanticText.includes(cue));
  const strongForbiddenHit = forbiddenHits.find((cue) => STRONG_CROSS_DOMAIN_CUES.has(cue));

  const foreignDomains = Object.entries(DOMAIN_CUES)
    .filter(([key]) => key !== domain && key !== 'default')
    .map(([key, cues]) => ({
      domain: key,
      hits: cues.filter((cue) => semanticText.includes(cue)),
    }))
    .sort((left, right) => right.hits.length - left.hits.length);
  const dominantForeign = foreignDomains[0] ?? { domain: '', hits: [] };
  const dominantStrongHit = dominantForeign.hits.find((cue) => STRONG_CROSS_DOMAIN_CUES.has(cue));

  if (
    forbiddenHits.length >= 2 ||
    strongForbiddenHit ||
    (dominantStrongHit && currentDomainHits.length === 0)
  ) {
    errors.push({
      code: 'level_cross_domain',
      message: `场景出现明显跨域信号：${[
        ...forbiddenHits,
        ...dominantForeign.hits,
      ].filter(Boolean).slice(0, 4).join('、')}。`,
    });
  }

  return {
    passed: errors.length === 0,
    errors,
    metrics: {
      domain,
      signalCount: signals.length,
      signalHits,
      currentDomainHits,
      forbiddenHits,
      dominantForeignDomain: dominantForeign.domain,
      dominantForeignHits: dominantForeign.hits,
    },
  };
}

export function validateStoryQuality(scene = {}, level = {}, context = {}) {
  const errors = [];
  const warnings = [];
  const seenCodes = new Set();
  const addError = (code, message) => {
    const key = `${code}:${message}`;
    if (seenCodes.has(key)) return;
    seenCodes.add(key);
    errors.push({ code, message });
  };
  const addWarning = (code, message) => {
    const key = `${code}:${message}`;
    if (seenCodes.has(key)) return;
    seenCodes.add(key);
    warnings.push({ code, message });
  };

  const narrativeChineseCharacters = countChineseCharacters(scene.narrative);
  if (narrativeChineseCharacters === 0) {
    addError('narrative_missing', 'narrative 缺失。');
  } else if (narrativeChineseCharacters < STORY_QUALITY_LIMITS.narrativeChineseCharacters) {
    addWarning(
      'narrative_chinese_below_target',
      `narrative 只有 ${narrativeChineseCharacters} 个中文字符，低于 500 字软目标。`,
    );
  }
  if (narrativeChineseCharacters > 0 && narrativeChineseCharacters < 120) {
    addError(
      'narrative_too_incomplete',
      `narrative 只有 ${narrativeChineseCharacters} 个中文字符，内容不完整。`,
    );
  }
  if (narrativeChineseCharacters > STORY_QUALITY_LIMITS.narrativeHardMaxChineseCharacters) {
    addError(
      'narrative_chinese_too_long',
      `narrative 有 ${narrativeChineseCharacters} 个中文字符，明显超过 ${STORY_QUALITY_LIMITS.narrativeHardMaxChineseCharacters} 字硬上限。`,
    );
  }
  const narrativeProse = validateNarrativeProse(scene.narrative, addError);
  validateActionExecution(scene, context, addError);

  const situationChineseCharacters = countChineseCharacters(scene.situation);
  if (
    situationChineseCharacters < STORY_QUALITY_LIMITS.situationMinChineseCharacters ||
    situationChineseCharacters > STORY_QUALITY_LIMITS.situationMaxChineseCharacters
  ) {
    addError(
      'situation_chinese_length',
      `situation 有 ${situationChineseCharacters} 个中文字符，必须为 120-200 个。`,
    );
  }
  const situationSentences = splitCompleteSentences(scene.situation);
  if (
    !situationSentences.complete ||
    situationSentences.sentences.length !== STORY_QUALITY_LIMITS.situationSentences
  ) {
    addError('situation_sentence_count', 'situation 必须由恰好 3 个完整句子组成。');
  }

  const changed = Array.isArray(scene.changed) ? scene.changed.map(text).filter(Boolean) : [];
  const evidence = scene?.evidenceLoop && typeof scene.evidenceLoop === 'object'
    ? scene.evidenceLoop
    : {};
  const stateDelta = scene?.stateDelta && typeof scene.stateDelta === 'object'
    ? scene.stateDelta
    : {};
  const entityBehavior = scene?.entityBehavior && typeof scene.entityBehavior === 'object'
    ? scene.entityBehavior
    : {};
  const imagePromptText = text(scene.imagePromptText) ||
    (Array.isArray(scene.imagePrompts) ? scene.imagePrompts.map(text).filter(Boolean).join(' ') : '');

  const requiredFields = [
    ['statusText', scene.statusText, 4],
    ['primaryAnomaly', scene.primaryAnomaly, 4],
    ['temporaryAnchor', scene.temporaryAnchor, 2],
    ['feedbackSummary', scene.feedbackSummary, 6],
    ['unresolvedHook', scene.unresolvedHook, 4],
    ['imagePrompts', imagePromptText, 12],
    ['impressionQuote', scene.impressionQuote, 4],
  ];
  requiredFields.forEach(([field, value, minimum]) => {
    if (countChineseCharacters(value) < minimum) {
      addError('v3_field_missing', `${field} 缺失或内容不足。`);
    }
  });

  if (changed.length < 2 || changed.some((item) => countChineseCharacters(item) < 4)) {
    addError('v3_changed_incomplete', 'changed 至少需要 2 条具体变化。');
  }

  const evidenceKeys = ['fact', 'sensation', 'inference', 'actionSpace'];
  if (evidenceKeys.some((key) => countChineseCharacters(evidence[key]) < 4)) {
    addError('v3_evidence_incomplete', 'evidenceLoop 的四个字段都必须完整。');
  }
  const evidenceTriplet = [evidence.fact, evidence.sensation, evidence.inference];
  for (let left = 0; left < evidenceTriplet.length; left += 1) {
    for (let right = left + 1; right < evidenceTriplet.length; right += 1) {
      if (areSemanticallyRepeated(evidenceTriplet[left], evidenceTriplet[right])) {
        addError('evidence_repeated', 'fact、sensation、inference 不得重复表达同一内容。');
      }
    }
  }

  const inference = text(evidence.inference);
  if (
    inference &&
    (!UNCERTAINTY_PATTERN.test(inference) || CERTAINTY_PATTERN.test(inference))
  ) {
    addError('inference_not_uncertain', 'inference 必须保持不确定，不能写成已确认结论。');
  }

  const stateDeltaKeys = ['health', 'stamina', 'sanity', 'resources', 'risk', 'clues'];
  if (stateDeltaKeys.some((key) => countChineseCharacters(stateDelta[key]) < 2)) {
    addError('v3_state_delta_incomplete', 'stateDelta 的六个字段都必须完整。');
  }

  const entityValues = ['mode', 'trigger', 'constraint'].map((key) => text(entityBehavior[key]));
  const hasEntityBehavior = entityValues.some(Boolean);
  if (
    hasEntityBehavior &&
    (
      !ENTITY_MODES.has(entityValues[0].toLowerCase()) ||
      countChineseCharacters(entityValues[1]) < 3 ||
      countChineseCharacters(entityValues[2]) < 3
    )
  ) {
    addError('v3_entity_behavior_incomplete', 'entityBehavior 必须为空对象，或完整提供合法 mode、trigger、constraint。');
  }

  const effectKeys = ['hp', 'sanity', 'energy', 'hydration'];
  if (
    !scene?.effects ||
    effectKeys.some((key) => !Number.isFinite(scene.effects[key]))
  ) {
    addError('v3_effects_incomplete', 'effects 的四个数值字段都必须完整。');
  } else {
    const invalidEffectKeys = effectKeys.filter((key) => {
      const value = scene.effects[key];
      return !Number.isInteger(value) || value < -15 || value > 5;
    });
    if (invalidEffectKeys.length > 0) {
      addError(
        'effects_out_of_range',
        `effects 必须为 -15 到 +5 的整数，非法字段：${invalidEffectKeys.join('、')}。`,
      );
    }
  }

  const primaryAnomaly = text(scene.primaryAnomaly);
  const secondaryAnomaly = text(scene.secondaryAnomaly);
  if (
    primaryAnomaly &&
    secondaryAnomaly &&
    areSemanticallyRepeated(primaryAnomaly, secondaryAnomaly)
  ) {
    addError('anomalies_repeated', 'primaryAnomaly 与 secondaryAnomaly 不得重复或互相改写。');
  }

  const actionMetrics = validateActions(scene.suggestedActions, addError, scene, context);
  const semantic = validateLevelSemanticContract(scene, level);
  semantic.errors.forEach((error) => addError(error.code, error.message));
  const itemGrounding = validatePortableItemGrounding(scene, level, context);
  itemGrounding.errors.forEach((error) => addError(error.code, error.message));
  const entityGrounding = validateEntityGrounding(scene, level, context);
  entityGrounding.errors.forEach((error) => addError(error.code, error.message));
  const inventoryChanges = validateInventoryChanges(scene, context);
  inventoryChanges.errors.forEach((error) => addError(error.code, error.message));
  const actionObjects = validateActionObjectGrounding(scene, level, context);
  actionObjects.errors.forEach((error) => addError(error.code, error.message));

  return {
    passed: errors.length === 0,
    failed: errors.map((error) => error.code),
    errors,
    warnings,
    metrics: {
      narrativeChineseCharacters,
      narrativeBelowTarget:
        narrativeChineseCharacters > 0 &&
        narrativeChineseCharacters < STORY_QUALITY_LIMITS.narrativeChineseCharacters,
      narrativeAboveTarget:
        narrativeChineseCharacters > STORY_QUALITY_LIMITS.narrativeTargetMaxChineseCharacters,
      narrativeHardMaxChineseCharacters: STORY_QUALITY_LIMITS.narrativeHardMaxChineseCharacters,
      narrativeProse,
      situationChineseCharacters,
      situationSentenceCount: situationSentences.sentences.length,
      situationSentencesComplete: situationSentences.complete,
      changedCount: changed.length,
      evidenceComplete: evidenceKeys.every((key) => countChineseCharacters(evidence[key]) >= 4),
      inferenceUncertain:
        Boolean(inference) &&
        UNCERTAINTY_PATTERN.test(inference) &&
        !CERTAINTY_PATTERN.test(inference),
      actionCount: actionMetrics.count,
      actionStrategyCount: actionMetrics.strategyCount,
      semantic: semantic.metrics,
      itemGrounding: itemGrounding.metrics,
      entityGrounding: entityGrounding.metrics,
    },
  };
}

export function formatStoryQualityErrors(report, limit = 8) {
  return (report?.errors ?? [])
    .slice(0, Math.max(1, limit))
    .map((error) => `${error.code}: ${error.message}`)
    .join('；');
}
