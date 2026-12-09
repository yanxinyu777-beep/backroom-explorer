/**
 * SceneCard 适配器：程序先决定事实、连续性和代价，模型只负责表达。
 */

import { buildSceneCard, buildNarrativePrompt, buildImagePrompts } from '../domain/scene-card.js';
import { compileLevelFacts } from '../domain/level-facts.js';
import { getVisualBible } from '../domain/visual-bible.js';
import { buildProtagonistVoice } from '../narrative/protagonist-voice.js';
import { sanitizeRuntimeFact } from '../runtime-fact-contract.js';
import { selectSceneSource } from '../scene-source.js';
import { buildNarrativeActionAuthority } from '../narrative/action-authority.js';
import { chooseNarrativeFacts } from '../narrative/fact-selection.js';
import { sourceFactUnits } from '../narrative/source-fact-units.js';
import { hasCompleteLore } from '../lore-source.js';
import { isPhysicalSourceObjectOccurrence } from '../source-contract.js';
import { portableItemFamilyNames } from '../item-grounding.js';
import { selectWritingEvidence } from '../narrative/writing-evidence.js';
import { selectDevelopmentFacts } from '../narrative/development-plan.js';
import { buildSourceLevelIntro } from '../source-level-intro.js';
import { previouslyProvidedMaterial, sourceMaterialIdentity, mergeProvidedMaterialHistory } from '../narrative/provided-material.js';
import { createInitialSourceScope, mapSourceWritingUnits, selectSourceWritingUnits, matchSourceWritingUnits, validateSourceScope, settledSourceScope } from '../source-turn-scope.js';
import { buildKnowledgeFrame } from '../narrative/knowledge-frame.js';
import { levelIdentifierKey, LEVEL_REFERENCE_PATTERN_SOURCE } from '../level-identity.js';
import { isEntryObservation, ENTRY_OBSERVATION_CONSEQUENCE } from '../domain/entry-scene.js';

const PORTABLE_TERMS = [
  '求生刀', '刀', '打火机', '手电筒', '手电', '荧光棒', '杏仁水', '瓶装水',
  '矿泉水', '凉白开', '白开水', '饮用水', '水瓶', '矿泉水瓶', '塑料瓶', '空瓶',
  '饼干', '绳索', '地图', '钥匙', '门卡', '电池', '绷带', '药品', '防护服', '面具',
];
const SYSTEM_TERMS = ['体力条', '理智值', '生命值', '精神污染', '当前场景', '异常细节', '探索方向', '补充视角'];
const ACTION_VERBS = Object.freeze([
  { kind: 'observe', pattern: /精确测量|测量|测距|量出|核对|比对|检查|观察|查看|确认|辨认/u },
  { kind: 'search', pattern: /搜索|搜查|翻找|搜寻|寻找|找找|找(?:一找|一下|点|些)?/u },
  { kind: 'approach', pattern: /移动到|接近|靠近|走向|前往/u },
  { kind: 'traverse', pattern: /穿过|穿进|走(?:进|入|出)|进入|钻进|爬入|向前走|往前走|走几步|前进|推进|行进|沿着?|返回|退回/u },
  { kind: 'pickup', pattern: /拾取|捡起|拿起|收起|装进背包/u },
  { kind: 'discard', pattern: /丢弃|扔掉|抛下|放弃/u },
  { kind: 'equip', pattern: /穿上|戴上|佩戴|装备/u },
  { kind: 'retrieve', pattern: /取出|拿出|掏出/u },
  { kind: 'drink', pattern: /饮用|喝下|喝/u },
  { kind: 'eat', pattern: /食用|吃下|吃/u },
  { kind: 'heal', pattern: /包扎|治疗|止血|服药|服用|注射/u },
  { kind: 'battery', pattern: /更换电池|换电池|换上电池|装入电池|安装电池/u },
  { kind: 'unlock', pattern: /解锁|开锁/u },
  { kind: 'mark', pattern: /做记号|标记|记录|画下|写下|记下|刻下|划出|绘制|草绘/u },
  { kind: 'operate', pattern: /切开|割开|剪开|撬开|凿开|锯开|拆卸|拆下|打开|关闭|按下|拉动|推动|触摸|点燃|生火|引燃|烧掉|烧开|捆住|绑住|系住|固定住|粘住|封住/u },
  { kind: 'wait', pattern: /等待|休息/u },
]);
const OBSERVATION_DIMENSIONS = Object.freeze([
  '空间关系', '相对位置', '移动方向', '延伸方向', '走向', '方向',
  '差异', '变化', '长度', '距离', '高度', '宽度', '深度', '材质', '温度', '声音',
]);
const ACTION_CAPABILITIES = Object.freeze([
  {
    id: 'retrieve-item',
    action: /取出|拿出|掏出/u,
    tools: [],
    inventionTerms: [],
    inventoryOnly: true,
    targetItem: true,
    unavailableResult: (target) => `库存中没有${target}，取出动作未执行`,
    unavailableRule: () => '只可从现有库存中取出物品；取出不等于使用、饮用、开启或消耗',
  },
  {
    id: 'write-or-mark',
    action: /标记|做记号|记录|画下|写下|记下|刻下|划出|绘制|草绘/u,
    tools: ['自动铅笔', '圆珠笔', '记号笔', '马克笔', '铅笔', '钢笔', '粉笔', '炭笔', '喷漆', '胶带', '旧笔记本', '笔记本'],
    inventionTerms: ['硬纸片', '纸片', '折痕', '浅痕', '白痕', '毛边', '临时粉笔', '碎石刻痕'],
    unavailableResult: (target) => `未持有可用的书写、粘贴或刻划工具，不能在${target}制造实体痕迹；这次尝试没有成功`,
    unavailableRule: (target) => `缺少书写、粘贴或刻划工具：不得发明纸片、石块、粉笔等替代品，不得在${target}留下折痕、划痕或刻痕；只能依据来源中已经存在的物体辨认方向`,
  },
  {
    id: 'cut-or-pry',
    action: /切开|割开|剪开|撬开|凿开|锯开|拆卸|拆下/u,
    tools: ['美工刀', '折叠刀', '折刀', '小刀', '剪刀', '匕首', '求生刀', '撬棍', '螺丝刀', '扳手', '锤子', '钳子'],
    inventionTerms: ['临时刀片', '金属薄片', '尖锐石片', '随手找到的撬棍'],
    unavailableResult: (target) => `缺少能够切割、撬动或拆卸的工具，无法强行改变${target}；只完成对受力点、缝隙和可操作结构的检查`,
    unavailableRule: (target) => `缺少切割、撬动或维修工具：不得凭空生成刀片、撬棍、金属片或石片，不得写成${target}已经被强行打开或拆下`,
  },
  {
    id: 'bind-or-fix',
    action: /捆住|绑住|系住|固定住|粘住|封住/u,
    tools: ['尼龙绳', '绳索', '绳子', '绝缘胶带', '透明胶带', '胶带', '医用绷带', '绷带'],
    inventionTerms: ['布条', '衣料条', '临时绳索', '随手找到的胶带'],
    unavailableResult: (target) => `缺少绳索、胶带或其他固定材料，无法把${target}捆绑或封住；只确认可借力的位置与现有结构`,
    unavailableRule: (target) => `缺少固定材料：不得撕下衣物、凭空找到绳索或胶带，也不得写成${target}已经被绑定、粘贴或封闭`,
  },
  {
    id: 'ignite',
    action: /点燃|生火|引燃|烧掉|烧开/u,
    tools: ['打火机', '火柴盒', '火柴', '火盐'],
    inventionTerms: ['火种', '临时火把', '随手找到的火柴'],
    unavailableResult: (target) => `缺少可靠火源，无法点燃${target}；只确认附近温度、可燃物与通风条件`,
    unavailableRule: (target) => `缺少火源：不得凭空生成打火机、火柴、火盐或火把，不得写成${target}已经燃烧`,
  },
  {
    id: 'portable-light',
    action: /打开手电|按亮手电|用手电|开启手电|点亮荧光棒|用荧光棒|照明/u,
    tools: ['防水手电筒', '防水手电', '手电筒', '手电', '电筒', '荧光棒'],
    inventionTerms: ['备用手电', '小手电', '临时灯具', '荧光棒'],
    unavailableResult: (target) => `没有可用的便携光源，无法主动照亮${target}；只能借助现场原有光线辨认近处轮廓`,
    unavailableRule: (target) => `缺少便携光源：不得凭空生成手电、荧光棒、电池或灯具，不得写成${target}被玩家主动照亮`,
  },
  {
    id: 'precision-measure',
    action: /精确测量|测距|量出|测量长度|测量距离/u,
    tools: ['激光测距仪', '测距仪', '卷尺', '直尺', '尺子'],
    inventionTerms: ['临时刻度尺', '测距工具', '随身卷尺'],
    unavailableResult: (target) => `缺少测距或量具，无法取得${target}的精确数值；只能进行方向、相对距离和体感尺度的比较`,
    unavailableRule: (target) => `缺少测量工具：不得凭空生成尺子、卷尺或测距仪，不得给出无依据的精确尺寸`,
  },
  {
    id: 'drink-item',
    action: /饮用|喝下|喝/u,
    tools: ['杏仁水', '瓶装水', '饮用水', '水壶', '饮料'],
    inventionTerms: ['杏仁水', '瓶装水', '饮用水', '水壶', '饮料'],
    inventoryOnly: true,
    unavailableResult: (target) => `库存中没有可饮用的${target}，饮用动作未执行`,
    unavailableRule: () => '饮用品只能来自当前库存：不得因玩家在行动中提到它就生成瓶装水、杏仁水或其他饮品',
  },
  {
    id: 'eat-item',
    action: /食用|吃下|吃/u,
    tools: ['饼干', '食物', '口粮', '能量棒', '罐头'],
    inventionTerms: ['饼干', '口粮', '能量棒', '罐头', '食物'],
    inventoryOnly: true,
    unavailableResult: (target) => `库存中没有可食用的${target}，进食动作未执行`,
    unavailableRule: () => '食物只能来自当前库存：不得因行动文本提到食物就写成已经吃下',
  },
  {
    id: 'medical-item',
    action: /包扎|治疗|止血|服药|服用|注射|使用.{0,12}(?:药|绷带|急救)/u,
    tools: ['绷带', '医用绷带', '急救包', '医疗包', '药品', '药物', '止痛药', '消毒剂', '针剂'],
    inventionTerms: ['绷带', '急救包', '医疗包', '药品', '止痛药', '消毒剂', '针剂'],
    inventoryOnly: true,
    unavailableResult: () => '库存中没有与该治疗方式匹配的医疗物品，治疗动作未执行',
    unavailableRule: () => '治疗用品只能来自当前库存：不得凭空生成绷带、药品、针剂或急救包',
  },
  {
    id: 'key-or-access-card',
    action: /(?:用|使用|拿).{0,12}(?:钥匙|门卡|门禁卡).{0,12}(?:打开|解锁|开锁)|(?:解锁|开锁)/u,
    tools: ['钥匙', '门钥匙', '门卡', '门禁卡', '通行卡'],
    inventionTerms: ['钥匙', '门钥匙', '门卡', '门禁卡', '通行卡'],
    inventoryOnly: true,
    unavailableResult: (target) => `库存中没有匹配的钥匙或通行卡，无法解锁${target}`,
    unavailableRule: (target) => `缺少钥匙或通行凭证：不得写成${target}已经被解锁，也不得在锁孔、门框或口袋中临时发现钥匙`,
  },
  {
    id: 'replace-battery',
    action: /更换电池|换电池|换上电池|装入电池|安装电池/u,
    tools: ['电池', '备用电池', '干电池', '充电电池'],
    inventionTerms: ['电池', '备用电池', '干电池', '充电电池'],
    inventoryOnly: true,
    unavailableResult: (target) => `库存中没有可用电池或对应设备，无法为${target}更换电池`,
    unavailableRule: (target) => `更换电池必须同时持有电池和对应设备：不得凭空生成备用电池，也不得写成${target}已经恢复供电`,
  },
  {
    id: 'equip-item',
    action: /穿上|戴上|佩戴|装备/u,
    tools: [],
    inventionTerms: ['防护服', '面具', '头盔', '护目镜', '背包'],
    inventoryOnly: true,
    targetItem: true,
    unavailableResult: (target) => `库存中没有${target}，穿戴动作未执行`,
    unavailableRule: (target) => `只能穿戴库存中明确存在的物品：不得凭空生成${target}`,
  },
  {
    id: 'discard-item',
    action: /丢弃|扔掉|抛下|放弃/u,
    tools: [],
    inventionTerms: [],
    inventoryOnly: true,
    targetItem: true,
    unavailableResult: (target) => `库存中没有${target}，丢弃动作未执行`,
    unavailableRule: (target) => `只能丢弃库存中明确存在的物品：不得用行动文本证明${target}存在`,
  },
  {
    id: 'pickup-item',
    action: /拾取|捡起|拿起|收起|装进背包/u,
    tools: [],
    inventionTerms: [],
    sceneOnly: true,
    targetItem: true,
    unavailableResult: (target) => `现场事实中没有${target}，拾取动作未执行`,
    unavailableRule: (target) => `只能拾取现场证据明确存在的物品：不得因为行动文本提到${target}就把它加入场景或库存`,
  },
]);

function text(value = '') {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function unique(values = []) {
  return [...new Set(values.map(text).filter(Boolean))];
}

function completeSourceExcerpt(value = '', maxLength = 160) {
  const source = text(value);
  if (!source) return '';
  const isDangling = (part) =>
    /(?:包括|如下|分为|表现为|症状为|方式为|有以下|包括如下)[：:]?$/u.test(part)
    || /[：:]$/u.test(part);
  if (source.length <= maxLength) return isDangling(source) ? '' : source;

  const parts = source.match(/[^。！？；]+[。！？；]/gu) ?? [];
  let excerpt = '';
  for (const part of parts) {
    if (excerpt && excerpt.length + part.length > maxLength) break;
    if (!excerpt && part.length > maxLength) return isDangling(part) ? '' : text(part);
    excerpt += part;
  }
  const completed = text(excerpt);
  return completed && !isDangling(completed) ? completed : '';
}

function sanitizeNarrativeFact(value = '', currentSlug = '', maxLength = 160) {
  const objective = String(value).replace(/您自身/gu, '人本身').replace(/您身上的/gu, '人身上的');
  let source = sanitizeRuntimeFact(objective, { kind: 'narrative', currentSlug });
  if (!source) return '';
  if (/^\d{4}\s*年.{0,40}(?:收到|发现|信件|电子邮件|通信)/u.test(source)) return '';
  // 历史沿革、发现记录和人员去向可以供资料页展示，却不是角色此刻能够
  // 感知的现场事实。弱模型会把它们整段抄成百科旁白，因此在进入叙事前剔除。
  if (/(?:维度迁移|最初|曾经|建造于|建成|发现于|被发现|公开档案|档案|备案|调查记录|文献|资料来源|科研人员|研究人员|人员去向|数年之后|历史沿革|协会|组织报告)/u.test(source)) {
    return '';
  }
  source = source.replace(
    /^(?:该|本|此)(?:层级|区域)(?:的)?(?:主要)?(?:表现为|呈现为|是|为)?/u,
    '这里',
  );
  // 保留层级的物理谓词，删除“Level X 是……”这种档案身份外壳与无用面积数字。
  source = source.replace(
    /^(?:Level|层级)\s*[A-Z]?(?:\s*[-–—]?\s*)?\d+\s*(?:是|为)\s*(?:一个|一处)?\s*(?:面积约?[\d一二三四五六七八九十百千万零点\.]+平方公里的?)?/iu,
    '这里是一处',
  );
  // 来源署名、协会档号和章节题注属于资料元信息，不能进入角色所见。
  source = source.replace(
    /[，；。]?(?:这段|本段|该段)?[^，；。]{0,14}(?:标注着?)?(?:摘自|出自)[\s\S]*$/u,
    '',
  );
  if (/后室[^。！？]{0,30}第\s*\d+\s*层/u.test(source)) return '';
  if (/^(?:摘自|出自|调查记录|作者说明|本文|本页|文档编号|资料来源)/u.test(source)) return '';
  if (/(?:调查记录|协会档案|文档编号|资料来源)\s*[-—:：]/u.test(source)) return '';
  const ending = String(value).trim().match(/[。！？!?]$/u)?.[0];
  return completeSourceExcerpt(ending ? `${source.replace(/[。！？!?]+$/u, '')}${ending.replace('!', '！').replace('?', '？')}` : source, maxLength);
}

const LEVEL_IDENTITY_ONLY = new RegExp(`^(?:${LEVEL_REFERENCE_PATTERN_SOURCE}|本层级|该层级|此层级|这里|此处)\\s*(?:是|为)[^，,；;。！？]{0,60}第\\s*[\\d一二三四五六七八九十百千万零〇两]+\\s*层[。]?$`, 'iu');

function sourceParts(level = {}, selected = selectSceneSource(level)) {
  return [
    ...selected.summary, ...selected.blocks,
  ]
    .map(text)
    .filter(Boolean)
    // Resolve a regional paragraph's subject from its verified heading;
    // otherwise “该区域阳光充足” is discarded as a dangling fact, leaving
    // the writer only abstract rules and no sensory scene material.
    .map((part) => selected.scope?.active
      ? part.replace(/^(?:该|此|这个)(?:区域|房间|地带)/u, selected.scope.active.split(/[：:]/u)[0]) : part)
    .flatMap(sourceFactUnits)
    // Over-budget units are omitted by selection, not truncated mid-condition.
    .map((part) => hasCompleteLore(level) ? sanitizeArchivedNarrativeFact(part, level.slug) : sanitizeNarrativeFact(part, level.slug, Infinity))
    .filter((part) => part.length >= 4)
    // 档案身份由界面单独展示，不能作为“允许展开的事实”喂给正文模型，
    // 否则普通模型会把“Level X 是第 X 层”原样塞进小说叙事。
    .filter((part) => !LEVEL_IDENTITY_ONLY.test(part));
}

// Writing can use known rules and indirect knowledge. The introduction's
// "only visible now" sanitizer rejects these on purpose, so it must not
// filter complete narrative units (e.g. free checkout + replenishment).
function sanitizeArchivedNarrativeFact(value, slug) {
  const source = String(value).replace(/\s+/gu, ' ').trim();
  let foreignLevel = false;
  for (const [name] of source.matchAll(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'))) {
    const identity = levelIdentifierKey(name);
    if (identity !== levelIdentifierKey(slug)) foreignLevel = true;
  }
  if (foreignLevel || LEVEL_IDENTITY_ONLY.test(source)) return '';
  if (/^(?:我们的员工就介绍|温馨提示)|(?:包括|如下|以下行为)[：:]?$/u.test(source)) return '';
  // Facts are not finished prose. Preserve their subject and scope instead
  // of turning a whole-level rule/quantity into a local "这里" assertion.
  return source;
}

function inventoryNames(context = {}) {
  return unique((Array.isArray(context.inventory) ? context.inventory : []).map((item) => item?.name ?? item));
}

function cleanActionTarget(value = '') {
  return text(value)
    .replace(/^[，,：:；。\s]*(?:一下|一遍|一次)?/u, '')
    .replace(/(?:一下|一遍|一次|看看|看一看)$/u, '')
    .replace(/^(?:地上的?|地面的?|脚下的?|附近的?|眼前的?|前方的?|后方的?|身上的?|背包里的?)/u, '')
    .replace(/[，,：:；。]+$/u, '')
    .trim();
}

function parseAction(action, fallback = '当前位置') {
  const source = text(action);
  // The route is before the verb in “贴着走廊推进”. Do not mistake the
  // generic foothold after the verb for a named destination in the dossier.
  const along = source.match(/^(?:贴着|顺着|沿着?|绕着|跟着)([^，；。]{1,22}?)(?:继续)?(往前走|向前走|前进|推进|移动|走几步|行走|走过去|走)$/u)
    ?? source.match(/^(?:贴着|顺着|沿着?|绕着|跟着)([^，；。]{1,22}?)(?:继续)?(往前走|向前走|前进|推进|移动|走)(?:至|到)[^，；。]+$/u);
  if (along) return { kind: 'traverse', coreVerb: along[2], target: cleanActionTarget(along[1]), observationDimension: '' };
  const matches = ACTION_VERBS
    .map((definition) => {
      const match = source.match(definition.pattern);
      return match
        ? { ...definition, coreVerb: match[0], index: match.index ?? source.indexOf(match[0]) }
        : null;
    })
    .filter(Boolean)
    .sort((left, right) => left.index - right.index || right.coreVerb.length - left.coreVerb.length);
  const selected = matches[0] || { kind: 'other', coreVerb: '', index: -1 };
  const beforeVerb = selected.index >= 0 ? source.slice(0, selected.index) : '';
  let remainder = selected.index >= 0
    ? source.slice(selected.index + selected.coreVerb.length)
    : source;

  if (selected.coreVerb === '沿' || selected.coreVerb === '沿着') {
    remainder = remainder.replace(/(?:继续)?(?:前进|行走|移动|探索)$/u, '');
  }

  let observationDimension = '';
  if (selected.kind === 'observe') {
    observationDimension = OBSERVATION_DIMENSIONS.find((dimension) =>
      new RegExp(`(?:的)?${dimension}$`, 'u').test(remainder)) || '';
    if (observationDimension) {
      remainder = remainder.replace(new RegExp(`(?:的)?${observationDimension}$`, 'u'), '');
    }
  }

  if (selected.kind === 'battery' && /给/u.test(beforeVerb)) {
    remainder = beforeVerb.match(/给([^，,。；]{1,18})$/u)?.[1] || remainder;
  }
  if (selected.kind === 'mark' && /^沿着?/u.test(beforeVerb)) {
    remainder = beforeVerb.replace(/^沿着?/u, '') || remainder;
  }

  const named = cleanActionTarget(remainder);
  const target = ['墙面', '墙纸', '门', '地面', '天花板', '走廊', '房间', '通道', '水面', '平台', '楼梯', '窗户', '柜子', '箱子']
    .find((candidate) => source.includes(candidate));
  const localStep = selected.kind === 'traverse' && /^(?:一点|一小段|(?:一|两|三|几|数|十来)步|少许|片刻)?$/u.test(named)
    && /前进|往前走|向前走|推进|走几步|行进/u.test(selected.coreVerb);
  return {
    kind: selected.kind,
    coreVerb: selected.coreVerb,
    target: localStep ? '当前可见范围' : (named && named.length <= 30 ? named : target) || fallback,
    observationDimension,
    localStep,
  };
}

function extractActionTarget(action, fallback = '当前位置') {
  return parseAction(action, fallback).target;
}

function deriveActionResult(actionPlan, oldHook, capabilityViolations = [], resolvedItems = {}, levelFacts = {}, context = {}) {
  const primaryObject = actionPlan.target;
  if (capabilityViolations.length > 0) {
    return capabilityViolations[0].unavailableResult(primaryObject);
  }
  if (actionPlan.kind === 'approach') return `抵达${primaryObject}附近，并获得足以判断它的直接反馈`;
  if (actionPlan.localStep) return '只在目前所在区域移动几步；仍在原有场景，不新增通道或抵达另一处区域';
  if (actionPlan.kind === 'traverse') return `离开原位置，完成向${primaryObject}的位移`;
  if (actionPlan.kind === 'observe') {
    if (/方向|走向|连接|布局|路线/u.test(actionPlan.observationDimension || '')) {
      const evidence = (levelFacts.allowedFacts ?? []).filter((fact) => /左侧|右侧|向东|向西|向南|向北|通向|相连|连接|拐弯|交叉/u.test(fact));
      if (!evidence.length) return `已观察${primaryObject}；看见了现有区域，但它们具体怎样连接仍不明确`;
    }
    const dimension = actionPlan.observationDimension
      ? `的${actionPlan.observationDimension}`
      : '';
    const writingFacts = selectWritingEvidence(levelFacts.allowedFacts ?? [], {
      action: actionPlan.source || '',
      previousContext: buildPreviousContext(context),
      actionResolution: { target: actionPlan.target },
      narrativeActionAuthority: { canRelocate: ['approach', 'traverse'].includes(actionPlan.kind) },
    }).facts;
    const source = selectActionFact({ ...levelFacts, allowedFacts: writingFacts }, actionPlan);
    const terms = text(primaryObject).split(/[、，,与和及的\s]+/u).filter((term) => term.length >= 2);
    const discovery = (source.match(/[^。！？]+[。！？]?/gu) ?? [])
      .map((sentence, index) => ({ sentence: sentence.trim(), index,
        score: terms.reduce((sum, term) => sum + (sentence.includes(term) ? 1 : 0), 0),
      }))
      .filter(({ sentence }) => sentence)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, 2)
      .map(({ sentence }) => sentence.replace(/[。！？]+$/u, ''))
      .join('；');
    return discovery
      ? `已看清${primaryObject}${dimension}：${discovery}`
      : `已看清${primaryObject}${dimension || '当前显露的样貌'}`;
  }
  if (actionPlan.kind === 'search') {
    const currentFacts = selectWritingEvidence(levelFacts.allowedFacts ?? [], {
      action: actionPlan.source || '',
      previousContext: buildPreviousContext(context),
      actionResolution: { target: actionPlan.target },
      narrativeActionAuthority: { canRelocate: true },
    }).facts;
    const discoveries = selectDevelopmentFacts(currentFacts, actionPlan.source || '', 3)
      .map((fact) => String(fact).replace(/[。！？]+$/u, ''));
    const foodGoal = /食物|食品|食粮|口粮|吃的|吃食|吃点|吃饭/u.test(actionPlan.target);
    const shortage = currentFacts.find((fact) => /(?:食物|食品|食粮|口粮)(?:资源)?[^。；]{0,12}(?:匮乏|缺乏|缺少|稀缺)|(?:没有|无|缺乏)[^。；]{0,6}(?:食物|食品|食粮|口粮)/u.test(fact));
    if (foodGoal && shortage) {
      // A failed food search is not an empty-room verdict. Preserve the
      // explicitly present non-food supplies instead of cueing their absence.
      const toiletries = ['沐浴露', '洗发水'].filter((name) => currentFacts.some((fact) => fact.includes(name)
        && /总能|找到|放着|摆放|放有/u.test(fact)));
      return `本次搜索未取得可食用补给${toiletries.length ? `；${toiletries.join('和')}仍在原处` : ''}`;
    }
    return discoveries.length
      ? `已搜查${primaryObject}，得到这些明确发现：${discoveries.join('；')}`
      : `已搜查${primaryObject}，当前范围内没有找到可利用的新物件`;
  }
  if (actionPlan.kind === 'drink') return `已饮用库存中的${resolvedItems['drink-item'] || primaryObject}`;
  if (actionPlan.kind === 'eat') return `已食用库存中的${resolvedItems['eat-item'] || primaryObject}`;
  if (actionPlan.kind === 'heal') return `已使用库存中的${resolvedItems['medical-item'] || '医疗物品'}完成治疗`;
  if (actionPlan.kind === 'pickup') return `${primaryObject}已从现场拾取并进入库存`;
  if (actionPlan.kind === 'discard') return `${primaryObject}已从库存中移除并留在当前位置`;
  if (actionPlan.kind === 'equip') return `${primaryObject}已从库存中取出并完成穿戴`;
  if (actionPlan.kind === 'retrieve') return `${primaryObject}已从库存中取出，尚未使用或消耗`;
  if (actionPlan.kind === 'battery') return `已用库存电池为${primaryObject}完成更换`;
  if (actionPlan.kind === 'unlock') return `${primaryObject}已用库存中的钥匙或通行卡解锁`;
  if (actionPlan.kind === 'wait') return '主人公留在原处等待了一段时间';
  if (actionPlan.kind === 'operate' || actionPlan.kind === 'mark') return `主人公只对${primaryObject}操作一次，结果以现场可见变化为准`;
  if (oldHook) return '眼前证据足以回答上一回合的问题';
  return '主人公完成了这次尝试，结果必须由眼前事实直接表现';
}

function itemNameFromAction(action, actionPlan, capability) {
  const instrument = text(action).match(
    /(?:用|使用|拿出?|取出)([^，,。；]{1,18}?)(?:来)?(?:打开|解锁|开锁|治疗|包扎|止血|照明|标记|记录|切开|撬开)/u,
  )?.[1];
  if (instrument && capability.tools.some((tool) => instrument.includes(tool) || tool.includes(instrument))) {
    return instrument;
  }
  if (capability.targetItem || ['drink-item', 'eat-item'].includes(capability.id)) {
    return actionPlan.target;
  }
  return capability.tools.find((tool) => text(action).includes(tool)) || '';
}

function corpusItemMatch(candidate, corpus = []) {
  const expected = cleanActionTarget(candidate)
    .replace(/^(?:一|这|那)(?:个|把|瓶|包|件|张|块|节|枚|支)/u, '')
    .replace(/^(?:可用的|匹配的)/u, '');
  if (!expected) return '';
  return corpus.find((entry) => {
    const actual = text(entry);
    return actual === expected
      || actual.includes(expected)
      || expected.includes(actual)
      || (expected.length >= 2 && actual.includes(expected.replace(/的$/u, '')));
  }) || '';
}

function resolveCapabilityAuthorization(capability, action, actionPlan, inventory, sceneCorpus) {
  const requestedItem = itemNameFromAction(action, actionPlan, capability);
  if (capability.id === 'replace-battery') {
    const battery = inventory.find((item) => /电池/u.test(item));
    const namedDevice = action.match(/(?:给|为)([^，,。；]{1,16})(?:更换电池|换电池|换上电池|装入电池|安装电池)/u)?.[1]
      || actionPlan.target;
    const device = inventory.find((item) =>
      item !== battery && namedDevice && (item.includes(namedDevice) || namedDevice.includes(item)));
    return { authorized: Boolean(battery && device), item: battery || requestedItem, device: device || '' };
  }
  if (capability.sceneOnly) {
    const item = corpusItemMatch(requestedItem, sceneCorpus);
    return { authorized: Boolean(item), item };
  }
  if (capability.inventoryOnly) {
    const item = capability.targetItem || requestedItem
      ? corpusItemMatch(requestedItem, inventory)
      : capability.tools.find((tool) => inventory.some((itemName) => itemName.includes(tool)));
    return { authorized: Boolean(item), item: item || '' };
  }
  const corpus = [...inventory, ...sceneCorpus];
  const item = capability.tools.find((tool) => corpus.some((entry) => entry.includes(tool)));
  return { authorized: Boolean(item), item: item || '' };
}

function capabilityRequested(capability, action, actionPlan) {
  const expression = new RegExp(capability.action.source, 'gu');
  const primaryIndex = action.indexOf(actionPlan.coreVerb);
  return [...action.matchAll(expression)].some((match) => {
    const before = action.slice(0, match.index);
    const after = action.slice(match.index + match[0].length);
    if (/^(?:的|用的)/u.test(after) || /(?:不要|不能|不会|无需|避免|不再|没(?:有)?)$/u.test(before)) return false;
    // “找吃的/找可食用物/寻找开锁工具” asks for an object; it is not
    // eating/using/unlocking. Explicit subsequent predicates retain their
    // own capability checks, as do instruments named before the search verb.
    if (actionPlan.kind === 'search' && match.index > primaryIndex) {
      const between = action.slice(primaryIndex + actionPlan.coreVerb.length, match.index);
      if (!/[，,；;]|然后|接着|并且|并|再|随后/u.test(between)) return false;
    }
    return true;
  });
}

function derivePhysicalContract(action, actionPlan, inventory, levelFacts, eventConstraint = '', turnContract = {}) {
  const sceneCorpus = unique([
    ...(levelFacts?.allowedFacts ?? []),
    ...(turnContract?.actionObjects ?? []),
    turnContract?.primaryAnchor,
    eventConstraint,
  ]);
  const relevantCapabilities = ACTION_CAPABILITIES.filter((capability) => capabilityRequested(capability, action, actionPlan));
  const resolutions = relevantCapabilities.map((capability) => ({
    capability,
    ...resolveCapabilityAuthorization(capability, action, actionPlan, inventory, sceneCorpus),
  }));
  const violations = resolutions.filter((resolution) => !resolution.authorized).map((resolution) => resolution.capability);
  const resolvedItems = Object.fromEntries(
    resolutions.filter((resolution) => resolution.authorized && resolution.item)
      .map((resolution) => [resolution.capability.id, resolution.item]),
  );
  const rules = [
    '不得凭空增加玩家持有物、现场小道具或可以留下永久痕迹的材料',
    '一个动作只结算一次；不得把拿取、接触、摩擦、磨损、换边、再操作拆成多段主线',
  ];
  rules.push(...violations.map((capability) => capability.unavailableRule(actionPlan.target)));
  return {
    rules,
    violations,
    resolvedItems,
    capabilityIds: relevantCapabilities.map((capability) => capability.id),
    authorizedCorpus: unique([...inventory, ...sceneCorpus]),
  };
}

function deriveAuthorizedConsequence(actionPlan, eventConstraint = '', authorized = true) {
  if (!authorized) return '尝试失败，只耗去一些时间；主人公仍在原处，未使用物品，也没有因这次尝试制造声响';
  if (/资源消耗加剧/u.test(eventConstraint)) return '资源压力加重，但只能写已经持有的资源';
  if (/环境危害恶化/u.test(eventConstraint)) return '已确认的环境危害因本次暴露而加重';
  if (/奔跑|冲刺|快速|猛跑/u.test(actionPlan.source)) return '呼吸和腿脚负担加重，噪声随奔跑上升';
  if (/破坏|砸|撬/u.test(actionPlan.source)) return '操作制造明显噪声，但不得擅自损坏未使用的物品';
  if (actionPlan.kind === 'search') return '在当前场景完成搜索并有轻微体力消耗';
  if (['wait', 'observe'].includes(actionPlan.kind)) return '花费了这段时间；未确认新的伤势或身体不适';
  if (['approach', 'traverse'].includes(actionPlan.kind)) return '位置发生改变并有轻微体力消耗';
  return '这次动作带来轻微疲劳';
}

function deriveAuthorizedEffects(actionPlan, eventConstraint = '', authorized = true, capabilityIds = []) {
  if (!authorized) return { hp: 0, sanity: 0, energy: 0, hydration: 0 };
  if (capabilityIds.includes('drink-item')) return { hp: 0, sanity: 0, energy: 0, hydration: 15 };
  if (capabilityIds.includes('eat-item')) return { hp: 0, sanity: 0, energy: 10, hydration: 0 };
  if (capabilityIds.includes('medical-item')) return { hp: 10, sanity: 0, energy: -1, hydration: 0 };
  if (/资源消耗加剧/u.test(eventConstraint)) return { hp: 0, sanity: 0, energy: -6, hydration: -3 };
  if (/环境危害恶化/u.test(eventConstraint)) return { hp: -3, sanity: 0, energy: -2, hydration: 0 };
  if (/奔跑|冲刺|快速|猛跑/u.test(actionPlan.source)) return { hp: 0, sanity: 0, energy: -6, hydration: -2 };
  if (['approach', 'traverse'].includes(actionPlan.kind)) return { hp: 0, sanity: 0, energy: -2, hydration: -1 };
  if (actionPlan.kind === 'wait') return { hp: 0, sanity: 1, energy: 2, hydration: -1 };
  return { hp: 0, sanity: 0, energy: -1, hydration: 0 };
}

function deriveInventoryChanges(authorized, capabilityIds, resolvedItems, actionPlan) {
  if (!authorized) return [];
  const changes = [];
  const removeFor = [
    'drink-item',
    'eat-item',
    'medical-item',
    'replace-battery',
    'discard-item',
  ];
  for (const capabilityId of removeFor) {
    if (!capabilityIds.includes(capabilityId)) continue;
    const item = text(resolvedItems[capabilityId] || actionPlan.target);
    if (item) changes.push({ type: 'remove', name: item, qty: 1, detail: capabilityId });
  }
  if (capabilityIds.includes('pickup-item')) {
    changes.push({
      type: 'add',
      name: actionPlan.target,
      qty: 1,
      detail: 'pickup-item',
    });
  }
  return changes;
}

function extractEventQuestion(eventConstraint = '') {
  const source = text(eventConstraint);
  if (!source || /上一回合伏笔的兑现/u.test(source)) return '';
  const entity = source.match(/实体[：:]\s*([^\s；\n]+)/u)?.[1];
  if (entity) return `${text(entity)}的行动规律将如何影响下一条路线`;
  const hazard = source.match(/危害[：:]\s*([^\s；\n]+)/u)?.[1];
  if (hazard) return `${text(hazard)}是否还会继续变化`;
  const object = source.match(/(?:对象|路径对象|物品)[：:]\s*([^\s；\n]+)/u)?.[1];
  if (object) return `${text(object)}还能提供什么现场信息`;
  if (/资源消耗加剧/u.test(source)) return '现有资源还能支持哪一种路线';
  return '';
}

function selectActionFact(levelFacts, actionPlan, { allowFallback = false } = {}) {
  const candidates = Array.isArray(levelFacts?.allowedFacts)
    ? levelFacts.allowedFacts.filter(Boolean).filter(fact => !levelFacts.writingUnits
      || matchSourceWritingUnits(fact, levelFacts.writingUnits).eligible)
    : [];
  const terms = unique(
    text(actionPlan?.target)
      .split(/[、，,与和及\s]+/u)
      .map((term) => term.trim())
      .filter((term) => term.length >= 2),
  );
  let best = '';
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = terms.reduce((sum, term) => sum + (candidate.includes(term) ? 1 : 0), 0);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : (allowFallback ? candidates[0] || '' : '');
}

function factText(entry) {
  return sanitizeNarrativeFact(entry?.evidence?.[0]?.excerpt)
    || sanitizeNarrativeFact(entry?.name);
}

function buildPromptLevelFacts(level, action = '', context = {}) {
  const compiled = compileLevelFacts(level);
  // An unqualified visit does not expose a named local variant elsewhere
  // in the same article section. Keep those rows as writer knowledge only.
  const selected = hasCompleteLore(level)
    ? selectSceneSource(level, { turnScope: context.sourceScope, strictLocalVariants: true }) : selectSceneSource(level);
  const writingUnits = selected.writingUnits ? mapSourceWritingUnits(selected.writingUnits,
    (value) => sourceParts(level, { ...selected, summary: [], blocks: [value] })) : null;
  const sourced = [
    ...compiled.internals,
    ...compiled.paths,
    ...compiled.visibleObjects,
    ...compiled.hazards,
    ...compiled.entities,
  ].map(factText);
  // Compiled noun excerpts split sentences again. For complete archives,
  // they are object identifiers only, never a backdoor around bound facts.
  const candidates = unique([...(writingUnits ? writingUnits.map(({ text }) => text) : sourceParts(level, selected)),
    ...(hasCompleteLore(level) ? [] : sourced)]).filter((line) => line.length >= 4);
  const observationFacts = writingUnits ? writingUnits.filter(({ role }) => role === 'observation').map(({ text }) => text)
    : selectWritingEvidence(candidates, { action, previousContext: buildPreviousContext(context) }, { maxFacts: Infinity }).facts
      .filter((fact) => !buildKnowledgeFrame([fact]).reported.length
        && !/^(?:若|如果|假如|当|倘若|只有|仅当)|口述|不允许|仅能通过/u.test(fact));
  // Recompile current-object evidence without the old catalog contract. A
  // noun in a hallucination/example/rule is not a nearby machine or route.
  const observed = compileLevelFacts({ ...level, loreSource: undefined, sourceContract: null,
    summary: observationFacts, blocks: [], facts: undefined, entities: [], hazards: [], finds: [] });
  const observedText = observationFacts.join('；');
  const aliases = { 楼梯: ['阶梯', '台阶'], 街道: ['道路', '小路'], 走廊: ['长廊', '廊道'], 自动售货机: ['售货机'] };
  const literalObject = (name) => observedText.includes(name) || (aliases[name] ?? []).some((term) => observedText.includes(term));
  const literalNames = [...observedText.matchAll(/荧光灯|灯管|灯具|地毯|墙纸|墙壁|墙面|瓷砖|水面|柱子|岛屿|棕榈|沙砾|(?:自动)?售货机|扫描器|收银机|控制台|洗手台|洗手盆|浴缸|浴盆|柜子|衣柜|沐浴露|洗发水|排水阀/gu)].map((match) => match[0]);
  // Knowledge (including indirect/uncertain material) remains available in
  // the card. Discovery selection and the writer separately enforce roles;
  // do not delete the full prerequisite paragraph to improve its ranking.
  const selection = chooseNarrativeFacts(candidates, action, undefined, {
    isPreviouslyProvided: previouslyProvidedMaterial(level, context.sourceMaterialHistory),
  });
  const allowedFacts = selection.facts;
  return {
    allowedFacts,
    // Inspection retains source constraints omitted from the small writer card.
    validationFacts: candidates,
    // Full source/parent constraints are retained independently of which
    // local material is presently eligible for prose. Never a page-prefix cap.
    validationSourceRecords: selected.validationEntries ?? [],
    validationSourceView: selected.validationView ?? null,
    writingUnits,
    writingSourceFacts: writingUnits ? selectSourceWritingUnits(writingUnits).map(({ text }) => text) : null,
    observationFacts,
    routeSourceBound: hasCompleteLore(level),
    knowledgeFacts: writingUnits ? writingUnits.filter(({ role }) => role !== 'observation') : [],
    sourceScope: selected.turnScope,
    sourceScopeAudit: selected.audit,
    selectionAudit: selection.audit,
    spaceDescription: buildSourceLevelIntro(level).levelIntroSections.find((section) => section.id === 'space')?.items[0]?.text || allowedFacts[0] || '',
    entityPolicy: compiled.entityPolicy,
    documentedEntities: compiled.entities.map((entry) => entry.name),
    documentedHazards: compiled.hazards.map((entry) => entry.name),
    documentedObjects: unique([...observed.visibleObjects.map((entry) => entry.name).filter(literalObject), ...literalNames]),
    documentedPaths: observed.paths.map((entry) => entry.name).filter(literalObject),
  };
}

function deriveMotif(actionPlan, levelFacts, authorized = true) {
  if (!authorized) return `一次未成功的尝试与眼前不肯让步的${actionPlan.target}`;
  if (actionPlan.kind === 'observe') {
    return actionPlan.observationDimension
      ? `${actionPlan.target}的${actionPlan.observationDimension}`
      : `${actionPlan.target}给出的可验证反馈`;
  }
  if (['approach', 'traverse'].includes(actionPlan.kind)) return `位置改变后显露的直接反馈`;
  if (['drink', 'eat', 'heal', 'battery', 'equip', 'retrieve', 'discard', 'pickup'].includes(actionPlan.kind)) {
    return `物品结算后立即可见的状态`;
  }
  if (actionPlan.target) return `${actionPlan.target}在行动后的可观察状态`;
  return levelFacts.spaceDescription || '当前位置的一处可验证差异';
}

function buildPreviousContext(context = {}) {
  if (!context.isContinuation) return '切入刚刚结束';
  return unique([
    context.previousAction && `上一步：${context.previousAction}`,
    context.previousOutcome && `已有结果：${context.previousOutcome}`,
    context.previousAnchor && `当前位置：${context.previousAnchor}`,
    context.previousAnomaly && `持续异常：${context.previousAnomaly}`,
  ]).join('。') || '继续探索中';
}

function buildForbiddenTerms({
  levelFacts,
  inventory,
  eventConstraint,
  consequence,
  capabilityViolations = [],
  authorizedCorpus = [],
}) {
  const terms = [...SYSTEM_TERMS];
  const inventoryCorpus = unique([...inventory, ...authorizedCorpus]).join(' ');
  const mentionedFamilies = portableItemFamilyNames(inventoryCorpus);
  for (const term of PORTABLE_TERMS) {
    const familyPresent = [...portableItemFamilyNames(term)].some((family) => mentionedFamilies.has(family));
    if (!familyPresent && !inventoryCorpus.includes(term) && !eventConstraint.includes(term)) terms.push(term);
  }
  if (levelFacts.entityPolicy === 'none-documented') {
    terms.push('实体逼近', '怪物', '追逐', '被注视', '脚步声正在靠近');
  }
  if (!/危害|伏击|伤|流血|损坏/u.test(`${eventConstraint}${consequence}`)) {
    terms.push('流血', '骨折', '物品损坏');
  }
  terms.push(...capabilityViolations.flatMap((capability) => [
    ...capability.tools,
    ...capability.inventionTerms,
  ]));
  return unique(terms);
}

function deriveResolvedHook(oldHook, levelFacts) {
  if (!oldHook) return '本回合没有旧问题需要结算，不得伪造前情';
  if (levelFacts.entityPolicy === 'none-documented' && /声|脚步|敲击|拖动/u.test(oldHook)) {
    return `必须在正文前三分之一确认“${oldHook}”来自空间结构对既有声响的回送或变形，并写出验证过程；不得改写成实体或把声音搬到更远处`;
  }
  return `必须在正文前三分之一用可观察证据明确回答“${oldHook}”；不能让它消失后在更远处原样重现`;
}

function actionTargetsOverlap(left, right) {
  const a = cleanActionTarget(left);
  const b = cleanActionTarget(right);
  return Boolean(a && b && (a.includes(b) || b.includes(a)));
}

function repeatsCompletedAction(label, actionPlan) {
  const candidate = parseAction(label, '');
  if (!candidate.coreVerb || !actionPlan.coreVerb) return text(label) === text(actionPlan.source);
  // A search is a broader gameplay action than a visual observation: it can
  // inspect the surrounding route/resource set without replaying the same
  // microscopic look. Only the same action family counts as repetition.
  const sameFamily = candidate.kind === actionPlan.kind;
  if (sameFamily && candidate.kind === 'observe' && candidate.observationDimension
    && candidate.observationDimension !== actionPlan.observationDimension) return false;
  return sameFamily && actionTargetsOverlap(candidate.target, actionPlan.target);
}

const CHOICE_OBJECT_PATTERN = /(?:橙红|棕灰|暗红|灰绿|脏黄|白色|黑色|透明|锈蚀|封堵|狭窄|宽阔|重复|倾斜|倒置)?(?:长廊|走廊|通道|街道|人行道|路口|楼梯|台阶|扶梯|栈桥|窄桥|吊桥|入口|出口|铁门|房门|门框|窗户|窗框|地毯|墙纸|墙面|方砖|瓷砖|水池|水面|水底|平台|护栏|管道|阀门|神像|铜板|花朵|草地|天空|建筑|中庭|店铺|导视牌|检修盖)/u;

// A visible noun is not automatically a route or a place to retreat to.
// In particular, the character 门 in equipment names must not authorize travel.
const CHOICE_PATH_PATTERN = /(?:走廊|长廊|通道|街道|人行道|道路|小路|路口|楼梯|台阶|扶梯|栈桥|窄桥|吊桥|入口|出口|铁门|房门|大门|木门)$/u;
const CHOICE_ANCHOR_PATTERN = /(?:走廊|长廊|通道|街道|人行道|道路|路口|楼梯|台阶|入口|出口|墙面|墙壁|平台|护栏|建筑|中庭|店铺|落脚点)$/u;

const ROUTE_FAMILIES = [
  /人行道|走道/u, /走廊|长廊|廊道|回廊|楼道/u, /通道|过道/u, /街道|道路|小路|路口/u,
  /楼梯|阶梯|台阶|扶梯/u, /栈桥|窄桥|吊桥|天桥|桥/u,
  /入口/u, /出口|逃生口/u, /铁门|木门|房门|大门|防火门|(?<![阀球闸泵])门(?![框缝把锁铃])/u,
  /隧道/u, /房间|客房/u, /大厅/u,
];
const DOOR_OR_EXIT = /门|出口|逃生口|入口/u;
const LOCAL_STEP_SPACE = /房间|卫生间|大厅|楼梯|街道|道路|走廊|通道|草地|草坪|地面|平台|岸边|沙滩|地板/u;

function affirmsLocalRoute(fact, family, { transit = false } = {}) {
  const matches = [...fact.matchAll(new RegExp(family.source, 'gu'))];
  return matches.some((match) => {
    const raw = match[0];
    const at = match.index;
    const clause = (fact.slice(0, at).split(/[，。！？；]/u).at(-1) || '')
      + raw + fact.slice(at + raw.length).split(/[，。！？；]/u)[0];
    if (!isPhysicalSourceObjectOccurrence(fact, at, raw)
      || /(?:远处|远方|远端|未到达|未走到|曾经|据称|口述|似乎|仿佛).{0,18}(?:走廊|长廊|通道|过道|楼梯|阶梯|门|道路|出口|入口|桥|隧道)/u.test(clause)
      || /(?:^|，)(?:没有|并无|不存在|看不到|未发现|尚未确认|不能通过|无法通过)[^，。；]{0,24}/u.test(clause)
      || new RegExp(`(?:${family.source})[^，。；]{0,8}(?:封闭着|封死|封堵|锁着|上锁|中断|无法通行)|(?:被封堵|锁住的|封死的|不能穿过的)(?:${family.source})`, 'u').test(clause)) return false;
    if (!transit || !DOOR_OR_EXIT.test(raw)) return true;
    return /可(?:进入|通过|穿过|出入)|连接|通往|通向|敞开|常开|打开的|从.{1,16}(?:进去|出去|进出)/u.test(clause);
  });
}

function verifyCurrentRoute(plan, levelFacts) {
  if (!levelFacts.routeSourceBound || !['approach', 'traverse'].includes(plan.kind)) return '';
  const facts = levelFacts.observationFacts || [];
  if (plan.localStep) {
    return facts.some((fact) => affirmsLocalRoute(fact, LOCAL_STEP_SPACE))
      ? '' : '当前位置尚没有可确认的行进范围。';
  }
  const requested = ROUTE_FAMILIES.filter((family) => family.test(plan.target));
  // Do not commandeer “靠近洗手台/树干” into a through-route check; those
  // remain the distinct object-approach intent. Check every named path when
  // an input does ask us to move through one (e.g. 门前的走廊).
  if (!requested.length) {
    if (!/穿过|穿进|进入|走进|走入|走出|钻进|爬入/u.test(plan.coreVerb)) return '';
    const destination = plan.target.replace(/^(?:一片|一座|一个|一间|一处|那个|这个)/u, '')
      .replace(/(?:看看|确认|寻找|观察|查看).*$/u, '');
    return destination.length >= 2 && facts.some((fact) => {
      const at = fact.indexOf(destination);
      return at >= 0 && isPhysicalSourceObjectOccurrence(fact, at, destination);
    }) ? '' : '当前场景没有确认这条路线可走。';
  }
  return requested.every((family) => facts.some((fact) => affirmsLocalRoute(fact, family, { transit: plan.kind === 'traverse' })))
    ? '' : '当前场景没有确认这条路线可走。';
}

function isChoicePath(value) {
  return !/阀门|管道|封堵|封闭|锁住|关闭/u.test(value)
    && (value === '门' || CHOICE_PATH_PATTERN.test(value));
}

function compactChoiceObject(value = '') {
  const source = text(value).split(/[，。；：]/u)[0];
  if (/^[\p{Script=Han}]{2,10}(?:机|器|柜|泵|阀门|阀)$/u.test(source)) return source;
  const matched = source.match(CHOICE_OBJECT_PATTERN)?.[0];
  return (matched || source).slice(0, 10);
}

function choiceVariant(values, signature, offset = 0) {
  const source = `${signature}|${offset}`;
  let hash = 0;
  for (const character of source) hash = ((hash * 31) + character.codePointAt(0)) >>> 0;
  return values[hash % values.length];
}

function buildChoiceSeeds({ actionPlan, primaryObject, result, turnContract, inventory, anchor, authorized, levelFacts }) {
  const anchored = compactChoiceObject(anchor);
  const provenAnchor = anchored && (levelFacts?.observationFacts ?? []).some((fact) => {
    const index = fact.indexOf(anchored);
    return index >= 0 && isPhysicalSourceObjectOccurrence(fact, index, anchored);
  }) ? anchored : '';
  const factObjects = (levelFacts?.observationFacts ?? levelFacts?.allowedFacts ?? [])
    .map(compactChoiceObject)
    .filter((item) => CHOICE_OBJECT_PATTERN.test(item));
  const objects = unique([
    ...(levelFacts?.documentedObjects ?? []).map(compactChoiceObject),
    ...(turnContract?.sourceObjects ?? turnContract?.actionObjects ?? []).map(compactChoiceObject)
      .filter((object) => (levelFacts?.documentedObjects ?? []).some((name) => actionTargetsOverlap(name, object))),
    ...(turnContract?.eventObjects ?? []).map(compactChoiceObject),
    ...factObjects,
    provenAnchor,
  ]).filter(Boolean);
  const usableObjects = objects.filter((item) => !/^(?:当前位置|上一处位置|现场|方向|线索)$/u.test(item));
  const pool = usableObjects.length > 0 ? usableObjects : [compactChoiceObject(primaryObject) || '落脚点'];
  const unused = pool.filter((item) => !actionTargetsOverlap(item, primaryObject));
  const equipment = unused.filter((item) => /(?:机|器|柜|泵|阀门|阀)$/u.test(item));
  const ordered = unique([...equipment, ...unused, ...pool]);
  const [verifyObject, exploitObject, retreatObject] = [
    ordered[0] || pool[0],
    ordered[1] || ordered[0] || pool[0],
    ordered[2] || ordered.at(-1) || pool[0],
  ];
  const documentedPaths = unique((levelFacts?.documentedPaths ?? []).map(compactChoiceObject)).filter((item) => {
    const family = ROUTE_FAMILIES.find((name) => name.test(item));
    return isChoicePath(item) && family && (levelFacts?.observationFacts ?? [])
      .some((fact) => affirmsLocalRoute(fact, family, { transit: true }));
  });
  const path = ordered.find((item) => documentedPaths.includes(item) && isChoicePath(item));
  // Only the established current anchor can support a return; another visible
  // object does not prove the player has ever occupied that position.
  const retreatAnchor = CHOICE_ANCHOR_PATTERN.test(provenAnchor) ? provenAnchor : '';
  const item = compactChoiceObject(inventory[0]);
  const resultSummary = text(result).replace(/[；。].*$/u, '').slice(0, 28);
  const signature = `${ordered.join('|')}|${primaryObject}`;
  const verifyLabel = choiceVariant([
    `搜索${verifyObject}周边已有的路线与物件`,
    `搜查${verifyObject}附近可利用的条件`,
    `搜查${verifyObject}周围还有哪些可用信息`,
  ], signature, 1);
  const exploitLabel = path
    ? DOOR_OR_EXIT.test(path) ? `穿过${path}查看相连空间` : `沿${path}走几步`
    : choiceVariant([
      `从原地观察整片场景与${exploitObject}的空间关系`,
      `从原地辨认${exploitObject}与周围物件的方位`,
      `从原地看看${exploitObject}周围还有什么`,
    ], signature, 2);
  const retreatLabel = choiceVariant([
    `绕开${retreatObject}退至${retreatAnchor}`,
    `从${retreatObject}退到${retreatAnchor}旁`,
    `返回${retreatAnchor}暂缓深入`,
  ], signature, 3);
  const candidates = [
    {
      type: 'verify',
      label: verifyLabel,
      benefit: authorized ? `为“${resultSummary}”补充独立现场依据` : '确认失败动作以外仍可利用的现场条件',
      cost: '时间流逝',
    },
    {
      type: 'exploit',
      label: exploitLabel,
      benefit: path ? `探索${path}的连接关系` : '补充另一项现场物件的外观信息',
      cost: path ? '消耗体力并改变当前站位' : '时间流逝',
    },
    item
      ? {
        type: 'prepare',
        label: `取出${item}，留在原地`,
        benefit: '为下一步保留可用资源',
        cost: '暴露库存并让时间流逝',
      }
      : null,
    retreatAnchor && !actionTargetsOverlap(retreatAnchor, retreatObject) ? {
      type: 'retreat',
      label: retreatLabel,
      benefit: `利用${retreatAnchor}保存回撤条件`,
      cost: `暂时放弃${retreatObject}附近的线索`,
    } : null,
  ];
  const groundedChoices = candidates
    .filter(Boolean)
    .filter((choice) => !repeatsCompletedAction(choice.label, actionPlan));
  if (groundedChoices.length < 3) {
    const replacementObject = ordered.find((item) => !actionTargetsOverlap(item, primaryObject)) || pool[0];
    groundedChoices.splice(1, 0, {
      type: 'wait',
      label: `原地等待，留意${replacementObject}是否变化`,
      benefit: `确认${replacementObject}在无人干预时是否改变`,
      cost: '时间流逝',
    });
  }
  return groundedChoices.slice(0, 4);
}

const HOOK_ACTION_PATTERN = /调查|检查|观察|查看|核对|比对|辨认|确认|验证|追踪|追查|寻找|搜索|靠近|接近|倾听|听|触碰|测试/u;
const HOOK_STOP_TERMS = new Set([
  '哪里', '什么', '为何', '为什么', '怎么', '如何', '是否', '来自', '源于', '来源',
  '原因', '前方', '远处', '附近', '本回合', '上一回合', '这个', '那个',
]);

function hookSemanticTerms(value = '') {
  const source = text(value).replace(/[？?！!。，、；：]/gu, ' ');
  if (!source) return [];
  const terms = [];
  try {
    const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    for (const part of segmenter.segment(source)) {
      const term = text(part.segment);
      if (
        part.isWordLike
        && /[\p{Script=Han}]/u.test(term)
        && term.length >= 2
        && !HOOK_STOP_TERMS.has(term)
      ) {
        terms.push(term);
      }
    }
  } catch {
    terms.push(...(source.match(/[\p{Script=Han}]{2,4}/gu) ?? []));
  }
  return unique(terms);
}

function shouldResolveHookThisTurn(action, oldHook, eventConstraint = '') {
  if (!oldHook) return false;
  if (/上一回合伏笔的兑现|HOOK_RESOLVE/u.test(eventConstraint)) return true;
  if (!HOOK_ACTION_PATTERN.test(action)) return false;
  const actionTerms = hookSemanticTerms(action);
  const hookTerms = hookSemanticTerms(oldHook);
  return actionTerms.some((actionTerm) =>
    hookTerms.some((hookTerm) =>
      actionTerm.includes(hookTerm) || hookTerm.includes(actionTerm)));
}

export function buildSceneCardFromContext({ level, actionText, context = {}, turnContract = {}, eventConstraint = '' }) {
  const action = text(actionText);
  const entryObservation = isEntryObservation({ actionText: action, context });
  const sourceScope = hasCompleteLore(level) && validateSourceScope(level, context.sourceScope)
    ? context.sourceScope : hasCompleteLore(level) ? createInitialSourceScope(level) : null;
  const levelFacts = buildPromptLevelFacts(level, action, { ...context, sourceScope });
  const sourceMaterialHistory = mergeProvidedMaterialHistory(level, context.sourceMaterialHistory);
  const isPreviouslyProvided = previouslyProvidedMaterial(level, sourceMaterialHistory);
  const pendingHook = text(context.activeHook || context.previousHook || '');
  // 旧伏笔只在本回合明确掷中兑现事件，或玩家主动调查同一对象时进入硬契约。
  // 伏笔本身仍由 gameMeters 保存，未在本回合处理并不等于丢失。
  const oldHook = shouldResolveHookThisTurn(action, pendingHook, eventConstraint)
    ? pendingHook
    : '';
  const fallbackObject = text(turnContract.primaryAnchor || levelFacts.allowedFacts[0] || '当前位置')
    .split(/[，。；]/u)[0]
    .slice(0, 14) || '当前位置';
  const actionPlan = { ...parseAction(action, fallbackObject), source: action };
  const primaryObject = actionPlan.target;
  const routeFailure = verifyCurrentRoute(actionPlan, levelFacts);
  const inventory = inventoryNames(context);
  let physicalContract = derivePhysicalContract(
    action,
    actionPlan,
    inventory,
    levelFacts,
    eventConstraint,
    turnContract,
  );
  const preResolved = turnContract?.actionResolution;
  if (typeof preResolved?.authorized === 'boolean') {
    const capabilityIds = Array.isArray(preResolved.capabilityIds)
      ? unique(preResolved.capabilityIds)
      : physicalContract.capabilityIds;
    const failedCapabilityIds = Array.isArray(preResolved.failedCapabilityIds)
      ? unique(preResolved.failedCapabilityIds)
      : [];
    physicalContract = {
      ...physicalContract,
      capabilityIds,
      violations: ACTION_CAPABILITIES.filter((capability) => failedCapabilityIds.includes(capability.id)),
      failedCapabilityIds,
      resolvedItems: preResolved.resolvedItems && typeof preResolved.resolvedItems === 'object'
        ? { ...preResolved.resolvedItems }
        : physicalContract.resolvedItems,
    };
    physicalContract.rules = unique([
      ...physicalContract.rules,
      ...physicalContract.violations.map((capability) => capability.unavailableRule(primaryObject)),
    ]);
  }
  const authorized = typeof preResolved?.authorized === 'boolean'
    ? preResolved.authorized
    : !routeFailure && physicalContract.violations.length === 0;
  const derivedResult = deriveActionResult(
    actionPlan,
    oldHook,
    physicalContract.violations,
    physicalContract.resolvedItems,
    levelFacts,
    context,
  );
  const result = !authorized && text(preResolved?.failureReason)
    ? text(preResolved.failureReason)
    : !authorized && routeFailure ? routeFailure
    : !authorized && physicalContract.violations.length === 0
      ? `缺少完成动作所需的条件，无法操作${primaryObject}`
      : derivedResult;
  const authorizedConsequence = entryObservation ? ENTRY_OBSERVATION_CONSEQUENCE
    : deriveAuthorizedConsequence(actionPlan, eventConstraint, authorized);
  const newQuestion = extractEventQuestion(eventConstraint);
  const actionWritingFacts = selectWritingEvidence(levelFacts.allowedFacts ?? [], {
    action,
    previousContext: buildPreviousContext(context),
    actionResolution: { target: actionPlan.target },
    narrativeActionAuthority: { canRelocate: ['approach', 'traverse', 'search'].includes(actionPlan.kind) },
  }).facts;
  const developmentFacts = selectDevelopmentFacts(
    actionWritingFacts,
    action,
    8,
    { isPreviouslyProvided },
  );
  const newFact = entryObservation ? ''
    : oldHook && levelFacts.entityPolicy === 'none-documented' && /声|脚步|敲击|拖动/u.test(oldHook)
      ? '声音反馈可以用来比较路线、距离或空间是否回环'
      : selectActionFact({ ...levelFacts, allowedFacts: actionWritingFacts }, actionPlan, { allowFallback: !context.isContinuation });
  const resolvedHook = deriveResolvedHook(oldHook, levelFacts);
  const consumedItems = new Set(Object.values(physicalContract.resolvedItems));
  const choiceInventory = physicalContract.capabilityIds.some((id) =>
    ['drink-item', 'eat-item', 'medical-item', 'replace-battery', 'discard-item'].includes(id))
    ? inventory.filter((item) => !consumedItems.has(item))
    : inventory;
  const choiceSeeds = buildChoiceSeeds({
    actionPlan,
    primaryObject,
    result,
    turnContract,
    inventory: choiceInventory,
    // A catalog's suggested primary object is not an established player
    // position. Keep legacy synthetic/fallback packs compatible until they
    // have their own verified position evidence.
    anchor: context.previousAnchor || (!levelFacts.routeSourceBound ? turnContract?.primaryAnchor : ''),
    authorized,
    levelFacts,
  });
  const forbiddenTerms = buildForbiddenTerms({
    levelFacts,
    inventory,
    eventConstraint,
    consequence: authorizedConsequence,
    capabilityViolations: physicalContract.violations,
    authorizedCorpus: physicalContract.authorizedCorpus,
  });

  const authorizedEffects = entryObservation ? { hp: 0, sanity: 0, energy: 0, hydration: 0 } : deriveAuthorizedEffects(
    actionPlan,
    eventConstraint,
    authorized,
    physicalContract.capabilityIds,
  );
  const card = buildSceneCard({
    levelSlug: level.slug,
    action,
    result,
    cost: authorizedConsequence,
    newPressure: newQuestion,
    previousContext: buildPreviousContext(context),
    motif: deriveMotif(actionPlan, levelFacts, authorized),
    levelFacts,
    oldHook,
    resolvedHook,
    newFact,
    authorizedConsequence,
    newQuestion,
    forbiddenTerms,
    authorizedEffects,
    choiceSeeds,
    eventConstraint: text(eventConstraint),
    physicalConstraints: physicalContract.rules,
    developmentFacts,
  });
  const protagonist = buildProtagonistVoice({
    level,
    action,
    context,
    allowedFacts: levelFacts.allowedFacts,
    inventory: Array.isArray(context.inventory) ? context.inventory : inventory,
    authorizedEffects,
  });
  const inventoryChanges = Array.isArray(preResolved?.inventoryChanges)
    ? preResolved.inventoryChanges.map((change) => ({ ...change }))
    : deriveInventoryChanges(
      authorized,
      physicalContract.capabilityIds,
      physicalContract.resolvedItems,
      actionPlan,
    );
  const actionResolution = {
    authorized,
    ...(!authorized && (preResolved?.failureCode || routeFailure) ? {
      failureCode: preResolved?.failureCode || 'route_target_unverified',
    } : {}),
    capabilityIds: physicalContract.capabilityIds,
    failedCapabilityIds: physicalContract.failedCapabilityIds
      || physicalContract.violations.map((capability) => capability.id),
    failureReason: authorized ? '' : result,
    coreVerb: actionPlan.coreVerb,
    actionKind: actionPlan.kind,
    target: actionPlan.target,
    observationDimension: actionPlan.observationDimension,
    resolvedItems: physicalContract.resolvedItems,
    inventoryChanges,
  };
  const authority = buildNarrativeActionAuthority(actionResolution, { inventory, sceneObjects: levelFacts.documentedObjects });
  const nextScope = sourceScope ? settledSourceScope(level, sourceScope, actionResolution, authority.canRelocate) : null;
  const movedToScope = nextScope && (nextScope.region !== sourceScope.region || nextScope.location !== sourceScope.location);
  const settledFacts = movedToScope ? buildPromptLevelFacts(level, action, { ...context, sourceScope: nextScope }) : levelFacts;
  return {
    ...card,
    levelFacts: settledFacts,
    developmentFacts: movedToScope ? selectDevelopmentFacts(settledFacts.allowedFacts, action, 8, { isPreviouslyProvided }) : card.developmentFacts,
    sourceScope: nextScope,
    entryPosition: sourceScope?.location || '',
    isFirstEntry: !context.isContinuation,
    isEntryObservation: entryObservation,
    previousPosition: text(context.previousPosition || context.previousAnchor),
    materialSourceIdentity: sourceMaterialIdentity(level),
    sourceMaterialHistory,
    protagonist,
    actionResolution,
    narrativeActionAuthority: buildNarrativeActionAuthority(actionResolution, { inventory, sceneObjects: levelFacts.documentedObjects }),
  };
}

export function buildLLMPromptFromSceneCard(sceneCard, level) {
  return buildNarrativePrompt(sceneCard, sceneCard.levelFacts || buildPromptLevelFacts(level, sceneCard.action));
}

export function buildImagePromptsFromSceneCard(sceneCard) {
  return buildImagePrompts(sceneCard, getVisualBible(sceneCard.levelSlug));
}
