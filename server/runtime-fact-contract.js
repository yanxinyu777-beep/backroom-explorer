/**
 * Global runtime fact contract.
 *
 * Wiki pages are useful source material, but their article chrome, captions,
 * histories and route instructions are not things the player can perceive in
 * the current scene.  This module is the single gate shared by level intros,
 * narrative facts and image prompts.
 */

import { levelIdentifierKey, LEVEL_REFERENCE_PATTERN_SOURCE } from './level-identity.js';

const ARCHIVE_OR_HISTORY_PATTERN =
  /(?:本文|本条目|本页面|本档案|文档|档案|资料显示|报告(?:显示|称|指出|中|内)|记录(?:显示|称|指出|中|内|在案)|据记载|发现于|被发现|首次发现|首次确认|建造于|建成于|最初|曾经|历史沿革|调查记录|探索日志|采访记录|通讯记录|收容记录|编者注|作者注|译者注|请读者|上文|前文|下文|维度迁移|设计者意图|科研人员|研究人员|科学家|安保人员|医疗人员|工程启动|完工的组件|激活(?:之|那)日|过往事件|昔日|当年|原生实体共计)/iu;
const CAPTION_PATTERN =
  /(?:^|[\s。；])(?:fig(?:ure)?\.?\s*\d+|图\s*\d+|图片\s*\d+|图注|插图|照片|图像|拍摄|镜头|画面中|如图所示|视频截帧)/iu;
const ORGANIZATION_OR_PERSON_HISTORY_PATTERN =
  /(?:(?:组织|协会|帝国|公司|机构|基地|前哨站|定居点|M\.?E\.?G\.?|B\.?N\.?T\.?G\.?).{0,32}(?:成立|创立|建立|隶属|成员|领导|历史|记录|拥有|控制)|(?:成立者|创立者|创始人|先锋|成员|领导者|研究员|科研人员|探险队|流浪者曾|某人|他曾|她曾)|(?:名为|名叫|叫做|一位叫)[^，。！？；]{1,28}(?:的人|人士|爵士|博士|先生|女士)|(?:自称|独自一人).{0,28}(?:拥有|居住|管理)|(?:爵士|博士|先生|女士).{0,28}(?:私人拥有|拥有|居住|款待|要求))/iu;
const ROUTE_INSTRUCTION_PATTERN =
  /(?:(?:通过|只要|若|当|从|在|沿着|走进|踏入|睡在|入眠|醒来).{0,48}(?:进入|离开|切入|切出|抵达|前往|返回)|(?:入口|出口|进入方式|离开方式).{0,50}(?:通往|前往|返回|Level|层级)|(?:进入|离开|切入|切出|抵达|前往|返回).{0,42}(?:Level|层级)|(?:其他|其它|别的)层级.{0,36}(?:获取|获得|找到|进入|离开|抵达))/iu;
const IDENTITY_PATTERN =
  /后室[^。！？]{0,36}第\s*[\d一二三四五六七八九十百千万零〇两]+\s*(?:个)?层/u;
const INDIRECT_ROUTE_PATTERN = /(?:通往.{0,36}(?:层级|Level)|(?:不能|可以|可|无法)由此抵达|(?:其他|其它|别的)层级.{0,36}(?:到达|抵达))/iu;
const ARTICLE_VOICE_PATTERN =
  /(?:我看到|我们看到|我们将|下文将|这里需要说明|值得一提|需要注意的是|建议流浪者|读者|玩家|流浪者(?:可以|可|应|需|必须|建议|最好|不要)|你(?:进入|越深入|走进|看见|看到|听见|听到|可以|应该|需要|必须))/u;
const SPECULATIVE_PATTERN = /(?:据说|据称|推测|据猜测|可能是|似乎是|貌似|或许|也许|传闻|假定为|推定为|根据(?:调查|记录))/u;
const DANGLING_PATTERN = /(?:包括|如下|分为|表现为|方式为|有以下|主要有)[：:]?$/u;
const WIKI_CHROME_PATTERN =
  /(?:\[\[include|component:|@import|module css|wikidot|上一篇|下一篇|评分|标签|页面信息|许可证)/iu;
const HISTORICAL_SUBJECT_PATTERN =
  /(?:他们|彼等|研究者|工作人员|居民).{0,48}(?:曾|原本|当时|启动|建造|设计|遭受|丧失|执行|操控)|(?:曾|原本|当时|那时).{0,48}(?:用于|供能|安装|处理|监看|称为|重要|成为)/u;
const COUNT_OR_QUOTE_FRAGMENT_PATTERN =
  /(?:共计\s*\d+\s*名|^[”」』]|[“「『][^”」』]*$|^[^“「『]*[”」』])/u;
const ABSTRACT_ARCHIVE_ANOMALY_PATTERN =
  /(?:失败的?纪念碑|不会遗忘|记得一切|宿命之日|报复性操控|机器的影响力|设计意图|象征着|寓意为)/u;
const CONTEXT_DEPENDENT_PATTERN =
  /(?:基于同样的情况|上述情况|前述情况|特别列出|位列于下|成员名单如下|如下所述)/u;
const PERSONAL_ARCHIVE_VOICE_PATTERN = /(?:我们|(?:^|[，。；])我|你(?:的|靠近|走|被|能|会|在|是)|驯化你|他妈|去你|^它们|^他们|^一句|目前的实验表明|该宇宙|所有的这些迹象)/u;
const RATING_FRAGMENT_PATTERN = /(?:实体|實體|危险|危險|环境|環境)[：:]\s*\d\s*\/\s*\d/u;
const READER_ADVICE_PATTERN = /(?:请(?:尽可能|尽量|勿|不要|注意|保持|避开)|您(?:的|会|陷入|可以|应该)|^这类区域)/u;
// Article greetings are not evidence of a sign or an audible announcement.
// Keep greetings only when their physical carrier is explicitly documented.
const GREETING_PATTERN = /(?:欢迎(?:光临|来到|查阅|阅读|访问)|您好|尊敬的(?:顾客|读者|访客))/u;
const GREETING_CARRIER_PATTERN = /(?:广播|扬声器|喇叭|录音|招牌|标牌|牌子|屏幕|标语|告示|墙上).{0,24}(?:响|播|传|说|写|印|显示|标着)/u;

const VISIBLE_SPACE_PATTERN =
  /(?:空间|区域|房间|大厅|实验室|走廊|通道|过道|阳台|停车场|街道|道路|城市|村落|郊区|森林|草地|草坪|草原|沙漠|雪原|岛屿|孤岛|庄园|海洋|水域|水池|泳池|水底|建筑|楼层|屋顶|地面|地板|墙面|墙壁|承重柱|天花板|门|窗|楼梯|平台|桥|管道|岩壁|洞穴|天空|天幕|地毯|瓷砖|混凝土|砖石|玻璃|镜面|金属|木材|积雪|水面)/u;
const SENSORY_PATTERN =
  /(?:光线|灯光|光源|亮度|明亮|昏暗|颜色|声音|回声|嗡鸣|安静|温度|寒冷|冰冷|低温|炎热|温热|湿度|潮湿|干燥|气味|空气|风声|水流|薄雾|浓雾|重力)/u;
const ANOMALY_PATTERN =
  /(?:异常|变化|重复|循环|错位|扭曲|失效|失败|消失|出现|无限|无法|不会|不再|并非|不符|不同|规律|周期|固定|逆向|悬浮|涟漪|坍塌|裂缝|不稳定|实体|吸引力|无法定位|听到)/u;
const RISK_PATTERN =
  /(?:危险|危害|威胁|致命|伤害|攻击|袭击|捕食|毒|腐蚀|污染|失温|缺氧|溺水|坠落|坍塌|迷失|理智)/u;

function runtimeMetadataRejectionReason(text = '') {
  if (GREETING_PATTERN.test(text) && !GREETING_CARRIER_PATTERN.test(text)) return 'article_greeting';
  const checks = [
    ['wiki_chrome', WIKI_CHROME_PATTERN],
    ['caption', CAPTION_PATTERN],
    ['archive_history', ARCHIVE_OR_HISTORY_PATTERN],
    ['organization_person_history', ORGANIZATION_OR_PERSON_HISTORY_PATTERN],
    ['route_instruction', ROUTE_INSTRUCTION_PATTERN],
    ['route_instruction', INDIRECT_ROUTE_PATTERN],
    ['article_voice', ARTICLE_VOICE_PATTERN],
    ['level_identity', IDENTITY_PATTERN],
    ['speculation', SPECULATIVE_PATTERN],
    ['context_dependent', CONTEXT_DEPENDENT_PATTERN],
    ['personal_archive_voice', PERSONAL_ARCHIVE_VOICE_PATTERN],
    ['rating_fragment', RATING_FRAGMENT_PATTERN],
    ['article_voice', READER_ADVICE_PATTERN],
    ['historical_subject', HISTORICAL_SUBJECT_PATTERN],
    ['broken_quote_or_archive_count', COUNT_OR_QUOTE_FRAGMENT_PATTERN],
  ];
  return checks.find(([, pattern]) => pattern.test(text))?.[0] || '';
}

export function explainRuntimeFactRejection(value = '', options = {}) {
  const text = String(value ?? '').normalize('NFKC').replace(/,/gu, '，');
  if (hasCrossLevelReference(text, options.currentSlug || '')) return 'cross_level';
  return runtimeMetadataRejectionReason(text);
}

export function splitRuntimeFactSentences(value = '') {
  const normalized = String(value ?? '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!normalized) return [];
  return (normalized.match(/[^。！？；]+[。！？；]?/gu) ?? [normalized])
    .map((part) => part.trim())
    .filter(Boolean);
}

function normalizeSlug(value = '') {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[–—_\s]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-|-$/gu, '');
}

function levelReferences(value = '') {
  return (String(value).match(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu')) ?? [])
    .map(levelIdentifierKey);
}

function hasCrossLevelReference(value, currentSlug) {
  const references = levelReferences(value);
  if (references.length === 0) return false;
  const current = levelIdentifierKey(currentSlug);
  return references.some((reference) => !current || reference !== current);
}

function stripCurrentLevelShell(value = '', currentSlug = '') {
  const current = levelIdentifierKey(currentSlug);
  return String(value).replace(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'), (mention) =>
    levelIdentifierKey(mention) === current ? '这里' : mention)
    .replace(/^这里\s+(?=(?:由|在|是一|为|呈现|表现))/u, '这里')
    // Preserve the source quantifier: inserting “一处” breaks “许多…组合体”.
    .replace(/^这里\s*(?:是|为|表现为|呈现为)/u, '这里是')
    .replace(/^这里是(?:一片|一处|一个)(?=许多[^。！？]*组合体)/u, '这里是');
}

/**
 * Keep only a present-tense, player-perceivable fact for the requested field.
 */
export function sanitizeRuntimeFact(value = '', options = {}) {
  const { kind = 'space', currentSlug = '' } = options;
  let text = String(value ?? '')
    .normalize('NFKC')
    .replace(/,/gu, '，')
    .replace(/;/gu, '；')
    .replace(/:/gu, '：')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const minimumLength = ['material', 'entity'].includes(kind) ? 2 : 4;
  if (!text || text.length < minimumLength) return '';
  if (hasCrossLevelReference(text, currentSlug)) return '';

  // 删除不改变现场事实的档案限定语，避免为了一个元信息短语丢掉整句空间事实。
  text = text
    .replace(/[，,]?(?:应[^，。！？；]{1,20}要求[，,]?)?下文[^。！？；]*/gu, '')
    .replace(/[，,]?目前(?:尚)?未(?:探明|确认|确定|记录|发现|查明)[^，。！？；]*/gu, '')
    .replace(/[，,]?目前(?:尚)?还?没有[^，。！？；]*/gu, '')
    .replace(/(?:已经?|现已)?被证实可以被/gu, '可以')
    .replace(/(?:已经?|现已)?被证实可以/gu, '可以')
    .replace(/(?:已经?|现已)?被证实有/gu, '具有')
    .replace(/(?<!未|没|未被|未得到)(?:已经?|现已)?(?:被)?证实(?:为|能够)?/gu, '')
    .replace(/经(?:过)?(?:观察|调查)(?:可知|发现)?[，,]?/gu, '')
    .replace(
      /当(?:流浪者|探索者|人员)走在([^，。！？；]{1,24})时[，,]?(?:经常)?会感受到([^，。！？；]{1,18})的轻微滑动/gu,
      '走在$1时，$2会轻微滑动',
    )
    .replace(/当(?:流浪者|探索者|人员)([^，。！？；]{1,32})时/gu, '$1时')
    .replace(/[，,]?(?:其中)?(?:包括|如下|分为|有以下)[：:]?$/u, '')
    .replace(/[，,]{2,}/gu, '，')
    .replace(/^[，,]|[，,]$/gu, '')
    .trim();
  if (runtimeMetadataRejectionReason(text)) return '';

  text = stripCurrentLevelShell(text, currentSlug)
    .replace(/由许多的([^。！？；]{1,48})所组成/gu, '由许多$1组成')
    .replace(/^(?:因此|所以|然而|此外|另外|除此以外)[，,]\s*/u, '')
    .replace(/^(?:该|本|此)层级中的?/u, '')
    .replace(/在(?:该|本|此)层级(?:内部|中|内)?/gu, '在这里')
    .replace(/(?:该|本|此)层级(?:内部|中|内)?/gu, '这里')
    .replace(/^(?:根据报告|报告显示|记录显示|资料显示|如上文所述|如前文所述)[，,:\s]*/u, '')
    .replace(/[。；，]+$/u, '')
    .trim();
  if (!text || DANGLING_PATTERN.test(text)) return '';

  if (kind === 'space' && (!VISIBLE_SPACE_PATTERN.test(text) || /流浪者|人员|精神状态|治愈能力/u.test(text))) return '';
  if (kind === 'sensory' && !SENSORY_PATTERN.test(text)) return '';
  if (kind === 'anomaly' && (!ANOMALY_PATTERN.test(text) || ABSTRACT_ARCHIVE_ANOMALY_PATTERN.test(text))) return '';
  if (kind === 'hazard' && !RISK_PATTERN.test(text)) return '';
  if (['anomaly', 'hazard', 'entity'].includes(kind) && /(?:他们|彼等|居民|人员|流浪者|探索者|研究者|科学家)/u.test(text)) return '';
  if (kind === 'entity' && text.length > 72) return '';
  // 只保留完整句；硬截断可能把条件、否定或主语删掉。
  return text;
}

function semanticComparable(value = '') {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/Level\s*(?:C\s*[-–—]?\s*)?\d+(?:\.\d+)?/giu, '')
    .replace(/(?:这里|该层级|本层级|此层级|该区域|此处|其中|主要|通常|普遍|可以看到|能够看到|呈现为|表现为|由|组成|构成)/gu, '')
    .replace(/[^\p{Script=Han}a-z0-9]/gu, '');
}

function bigrams(value = '') {
  const chars = [...semanticComparable(value)];
  if (chars.length < 2) return new Set(chars);
  return new Set(chars.slice(0, -1).map((char, index) => `${char}${chars[index + 1]}`));
}

/** Quantity syntax is source meaning, including Han numerals. It must not
 * disappear in lexical dedupe simply because only Arabic digits were checked. */
export function hasSourceQuantity(value = '') {
  return /\d|[零〇一二三四五六七八九十百千万亿两半]+(?:个|根|张|盏|瓶|处|座|间|条|只|头|件|把|扇|面|块|片|层|级|种|类|次|滴|支|台|束|道|包|份|人|倍|成|小时|秒|分钟|天|日|年|米|厘米|毫米|公里|尺|丈|度|克|千克|升|毫升|分之)/u.test(String(value));
}

export function areRuntimeFactsSemanticallyDuplicate(left = '', right = '') {
  const a = semanticComparable(left);
  const b = semanticComparable(right);
  if (!a || !b) return false;
  const exact = value => String(value).normalize('NFKC').replace(/[\s，,。！？!?；;：:”“"「」『』（）()]+/gu, '');
  if (exact(left) === exact(right)) return true;
  // Lexical similarity is not logical equivalence: negation, conditions and
  // quantities must survive every consumer's dedupe, not just prose retrieval.
  if (/[不未无非仅只若当须必禁否则]|之前|之后|主要|通常|普遍|一般|往往|有时|偶尔|某些|部分|一些|据称|据说|或许|可能|也许|似乎/u.test(`${left}${right}`)
    || hasSourceQuantity(left) || hasSourceQuantity(right)) return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 10 && longer.includes(shorter)) return true;
  const aBigrams = bigrams(a);
  const bBigrams = bigrams(b);
  let intersection = 0;
  for (const item of aBigrams) if (bBigrams.has(item)) intersection += 1;
  const dice = (2 * intersection) / Math.max(1, aBigrams.size + bBigrams.size);
  return Math.min(a.length, b.length) >= 14 && dice >= 0.68;
}

export function semanticDedupeRuntimeFacts(values = [], options = {}) {
  const result = [];
  for (const value of Array.isArray(values) ? values : []) {
    const cleaned = sanitizeRuntimeFact(value, options);
    if (!cleaned) continue;
    const duplicateIndex = result.findIndex((existing) =>
      areRuntimeFactsSemanticallyDuplicate(existing, cleaned));
    if (duplicateIndex < 0) {
      result.push(cleaned);
      continue;
    }
    // Preserve source order, but prefer a materially richer version of the
    // same fact so a terse caption-like fragment cannot win over a sentence.
    if (cleaned.length > result[duplicateIndex].length * 1.18) {
      result[duplicateIndex] = cleaned;
    }
  }
  return result;
}
