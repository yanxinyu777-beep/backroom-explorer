/**
 * 简化的场景质量检查 - 只验证模型应该返回的字段
 *
 * 根据新的输出契约，模型只负责：
 * - narrative: 正文（硬下限500字，当前展示线620字，目标1000-1400字）
 * - situation: 3句摘要
 * - suggestedActions: 3-5个行动
 * - effects: 服务器权威生成的4个数值（hp/sanity/energy/hydration）
 *
 * 其他字段由服务器生成，不在此检查
 */

import {
  countChineseCharacters,
  splitCompleteSentences,
  areSemanticallyRepeated,
} from '../story-quality.js';
import { buildNarrativeActionAuthority, findNarrativeActionViolations, protagonistActionClauses } from './action-authority.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { RETIRED_STYLE_EXAMPLES } from './scene-intention.js';
import { findDevelopmentIssues } from './development-quality.js';
import { inspectCharacterMemories } from './character-memory.js';
import { findTextIntegrityIssues } from './text-integrity.js';
import { unsupportedMeasurements } from './measurement-evidence.js';
import { findViewpointEvidenceIssues } from './viewpoint-evidence.js';
import { separateEditorialSignals } from './editorial-policy.js';
import { selectWritingEvidence } from './writing-evidence.js';
import { atomizeDevelopmentFacts } from './development-plan.js';
import { isPrescribedMemoryParagraph, currentNarrativeClauses, projectNarrativeMemorySpans } from './memory-marker.js';
import { ORIGINAL_PROSE_VOICE } from './prose-voice.js';
import { ENTRY_OBSERVATION_ACTION } from '../domain/entry-scene.js';
import { activeJourneyWindow, journeyNodeMention, isInternalJourneyDecision } from './journey-writing.js';
import { findSourcePropositionRestatements } from './source-propositions.js';
import { findThermalGroundingIssues } from './thermal-evidence.js';
import { findSettledOutcomeRestatements } from './outcome-development.js';

const NARRATIVE_MIN_LENGTH = 500;
const NARRATIVE_DISPLAY_MIN_LENGTH = 620;
const NARRATIVE_TARGET_MIN_LENGTH = 1000;
const NARRATIVE_TARGET_MAX_LENGTH = 1400;
const NARRATIVE_HARD_MAX_LENGTH = 1800;
const SITUATION_MIN_LENGTH = 120;
const SITUATION_MAX_LENGTH = 200;
const ACTIONS_MIN_COUNT = 3;
const ACTIONS_MAX_COUNT = 5;
const cueTerms = (value = '') => [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(String(value))]
  .filter(({ isWordLike, segment }) => isWordLike && segment.length >= 2
    && !/^(?:记忆底稿|记忆|底稿|只取|只用|这些|其中|一个|细节|自行|成句|成段|可以|放心|平常)$/u.test(segment))
  .map(({ segment }) => segment);
const ACTION_MIN_LENGTH = 8;
const ACTION_MAX_LENGTH = 30;
const FIRST_PERSON_PATTERN = /我/u;
const SECOND_PERSON_ACTION_PATTERN =
  /你(?:正|从|把|向|朝|沿|走|跑|看|听|摸|拿|抬|低|转|站|坐|蹲|继续|停|发现|感觉|意识|反应|能|可以|已经|此刻|之前|收回)/gu;
const ARCHIVE_IDENTITY_PATTERN =
  /(?:Level|层级)\s*[A-Z]?(?:\s*[-–—]?\s*)?\d+|[A-Z]层群(?:的)?第\s*\d+\s*层|(?:这里|此处|当前)?(?:是|属于|位于)?后室[^。！？]{0,24}第\s*\d+\s*层|(?:该|本|此)层级/iu;
const ARCHIVE_SOURCE_VOICE_PATTERN =
  /(?:这段|本段|该段).{0,16}(?:摘自|出自)|(?:摘自|出自).{0,40}(?:《[^》]+》|调查记录|协会|档案)|(?:协会|组织).{0,30}(?:调查记录|档案编号)|(?:公开档案|备案条目|调查记录|文献记载|科研人员|研究人员|维度迁移|建造于|建成数年)/u;
const COMPLIANCE_REPORT_PATTERN =
  /(?:库存|随身物品|背包里的东西).{0,36}(?:没有|未见).{0,12}(?:增减|损耗|损伤)|所有能观测到的环境状态.{0,20}(?:稳定|保持)|所有状态.{0,12}(?:稳定|正常)/u;
// Permission/ability is not an offered player action: “水可以喝” and
// “可以参照的支点” must not force a whole chapter rewrite. Keep only
// explicit prospective action lists, with complete excerpts for the editor.
const EMBEDDED_CHOICE_PATTERN = /(?:你|我)?(?:也|还|仍|甚至)?可以(?:再|先|继续)?(?:往|向|沿|顺着|退回|走|去|留在|拿|摸|取|掏|打开|关闭|使用|低头|观察|检查|尝试|选择)[^。！？；，,\n]{0,55}|(?:或是|或者)(?:再|先|继续)?(?:往|向|沿|顺着|退回|走|去|留在|拿|摸|取|掏|打开|关闭|使用|低头|观察|检查|尝试|选择)[^。！？；，,\n]{0,55}|每一种选择/gu;
const PAIRED_ROUTE_CHOICE_PATTERN = /(?:顺着|沿着|往|向)[^。！？\n]{2,80}(?:意味着|至少|可以)[^。！？\n]{0,140}(?:往|向|退回|留在)[^。！？\n]{2,80}(?:意味着|至少|可以)/u;
const ABSTRACT_REPORT_PATTERN = /(?:结构|依据|反馈|机制|参照|状态|逻辑|系统|数据|结论|判定|布局|章法|设计理念|作用|辨识|标识|认知)/gu;
const REPORT_VOICE_PATTERNS = Object.freeze([
  /(?:设定背后|既定背景|特殊设定|现阶段而言|尚缺乏确凿证据|下一步的明确行动)/gu,
  /完成了?对[^。！？\n]{0,40}(?:核对|检查|观察)/gu,
  /(?:可观察|可观测|可验证)(?:的)?(?:状态|反馈|变化|信息)/gu,
  /固定参照/gu,
  /(?:没有|未见)(?:新的|任何)?(?:异动|额外标记|新变化)/gu,
  /(?:看清|确认|查实)[^。！？\n]{0,30}(?:连接|绑定|状态|走向|位置)/gu,
  /(?:连接|绑定|物件|结构)[^。！？\n]{0,20}(?:状态|已被看清|已经清楚)/gu,
  /(?:桥面|物件|结构|缝隙|现场)[^。！？\n]{0,24}(?:尽在眼前|一目了然)/gu,
  /所有[^。！？\n]{0,24}状态[^。！？\n]{0,16}(?:稳定|正常|保持)/gu,
  /动作(?:只|仅限于?|没有超出)[^。！？\n]{0,30}|(?:理智|判断)提醒我[^。！？\n]{0,30}(?:到此为止|别再|不要)|(?:不打算|不会)(?:给它|为它|自作主张)[^。！？\n]{0,30}(?:添|走|做|碰)/gu,
  /所有[^。！？\n]{0,28}尝试[^。！？\n]{0,20}(?:证明|表明)|以现有(?:的)?技术[^。！？\n]{0,30}(?:不可能|无法)|(?:情形|现象)[^。！？\n]{0,12}(?:并未|没有|尚未)发生/gu,
  /(?:我)?(?:逐渐)?(?:明白|意识到|看出)[^。！？\n]{0,18}(?:结构|机制|状态|逻辑|认知|验证|判定)|原本认定|推翻(?:刚才|先前)?(?:的)?(?:看法|理解|认知)/gu,
  /(?:我失去的(?:是|不过是)|这(?:等于|意味着)|这让我(?:意识到|明白|看出)|无法验证)/gu,
  /(?:这|那|这一眼|这个发现)[^。！？\n]{0,12}(?:改变|推翻)了?我[^。！？\n]{0,18}(?:看法|理解|判断)|让(?:我)?(?:意识到|明白|看出)/gu,
  /(?:我)?(?:心里)?(?:也|更加|更)?清楚[^。！？\n]{0,18}(?:该|应该|如何)(?:行动|选择|处理)/gu,
  /(?:确认|判断|量了?一遍)[^。！？\n]{0,28}(?:没有路径|方位|方向|亮度)|(?:只适合|适合)(?:看|观察)[^。！？\n]{0,18}|只凭[^。！？\n]{0,18}(?:理解|判断)/gu,
  /(?:我)?(?:不动脚|只靠眼(?:睛)?[^。！？\n]{0,18}|确保[^。！？\n]{0,18}记住|手里没有[^。！？\n]{0,18}手段|每次[^。！？\n]{0,18}重新校准|把[^。！？\n]{0,18}当作第[一二三四五六七八九十\d]+段路)/gu,
  /(?:显露出|呈现出)[^。！？\n]{0,20}(?:异样|不安|复杂)|(?:复杂的空间结构|撑出了复杂的层次|统一(?:死寂)?的基调)/gu,
  /(?:这里的材料[^。！？]{0,16}|这样的位置关系[^。！？]{0,24}|景色就是景色[^。！？]{0,24}|不需要给它加上来历|不需要给它加来历|这片[^。！？]{0,12}的关系)/gu,
  /(?:心里)?只把[^。！？]{0,18}记住|我没有改动[^。！？]{0,30}|它们在该在的地方|其余的?先留在原地/gu,
]);
const BODY_REASSURANCE_PATTERN = /(?:体力尚在|远不到虚脱|不是虚脱|没有受伤|并未受伤|不算疲惫|并不疲惫|谈不上疲惫|没有体力问题)/gu;
const RESTRAINT_REPORT_PATTERN = /(?:只(?:看|记录|观察|确认|承认|肯承认|依靠视线|以目光|凭视线|用余光|将(?:能看|所见)[^。！？]{0,12}(?:记下|看清)|把[^。！？]{0,24}(?:记下|看清|当作|看作))|如实(?:记下|记录)|不(?:再|去|再去)?(?:猜|猜想)|不愿瞎猜|无意去碰|不替它|不把[^。！？]{0,24}(?:说成|当成|探进)|不(?:必|用|去)?伸手|用不着再伸手|不敢[^。！？]{0,18}(?:把|将)?(?:双手|手|脚)[^。！？]{0,10}(?:探入|伸入|踏入|放进)|(?:我)?没(?:有)?(?:凑近|伸手|触碰|移动|走动|试探)|手(?:没有|没(?:有)?去|并未)(?:伸|抽出)|(?:指尖|指腹|手掌)[^。！？]{0,12}静止在身后|手(?:没有|没(?:有)?去)(?:碰|摸|触)|手[^。！？]{0,10}(?:收|藏)在身侧|位置没有动|不(?:再|去|再去)?(?:看|碰|触碰|凑近|走动|移动|试探|揣度|惊动|相信|信|衡量|寻找|找|指望|退回|退到|迈步|前进|推进|探脚)|不为[^。！？]{0,18}(?:找|补|添)|未做试探|(?:收住脚步|止住试探|暂停推进|暂停前进)|(?:视线|目光)[^。！？]{0,16}(?:到此|便|就|停住|收回)|探查[^。！？]{0,12}(?:到此|有了?一点底)|(?:绳|环|物件)[^。！？]{0,12}保持原状|并未上前[^。！？]{0,8}(?:动|碰)|不冒险[^。！？]{0,12}|(?:心绪|心里|情绪)[^。！？]{0,22}(?:安稳|踏实|安定|确认|收束|没有起伏)|(?:细节|发现)[^。！？]{0,18}(?:逐一归位|慢慢落定)|呼吸[^。！？]{0,10}(?:放缓|平稳|压低)|不急(?:着|于)?[^。！？]{0,18}|动作(?:只|仅限)|不会自作主张|没有新的?(?:现象|线索|变化)|所见仅止于此)/u;
const NEGATIVE_ACTION_REPORT_PATTERN = /(?:既)?(?:没有|并未|不|不会|不必|不能|不愿|不敢|没法|无法|不打算)(?:向[^。！？]{0,8}|用(?:手|脚|身体)[^。！？]{0,6}|亲自|贸然)?(?:触水|下水|触碰|试探|探路|绕开|退回|退到|探脚|伸脚|落脚|踏入|深入|进入|移动|前进|推进|靠近|走到|扑过去|空等|打扰)|保持(?:现有|原有|当前)?位置|(?:目光|视线)只敢[^。！？]{0,24}|(?:脚步|脚下)[^。！？]{0,12}收住/gu;
// A standing predicate must belong to the narrator's clause. Searching for
// 立在 anywhere in the full prose counted an object's placement as a second
// player report, even when that object was the explicit grammatical subject.
const NEGATIVE_POSITION_REPORT_PATTERN = /^(?:我)?(?:仍旧|仍然|依旧|依然|还|继续|一直|只|就|便|又|仍)?(?:留|站|立|停)在(?:池边|边缘|原地|明暗(?:交界|相交处))[^。！？]{0,18}/gu;
const STATIONARY_REPORT_PATTERN = /(?:我)?(?:停下|站定|驻足|仍站|站着|站在|停在|留在)(?:[^。！？\n]{0,18})/gu;
const AWKWARD_PROSE_PATTERN = /(?:在|仍在|还在)存在|(?:水面|水体|光线|声音|空气|四周|环境)(?:没有|并未)静止/gu;
const BODY_CHANNELS = Object.freeze([
  { name: '手部', pattern: /(?:指尖|指腹|指节|指缝|手指|手背|手掌|掌心|手腕)/u },
  { name: '头颈', pattern: /(?:后颈|脖颈|额头|太阳穴|头皮|眼睫|眼球|耳尖)/u },
  { name: '胸腔呼吸', pattern: /(?:胸腔|胸口|肋骨|心脏|呼吸|喘息)/u },
  { name: '口腔咽喉', pattern: /(?:口腔|舌根|舌头|喉管|喉咙|嗓子眼|吞咽)/u },
  { name: '腹部', pattern: /(?:胃里|胃部|腹部|肚子)/u },
  { name: '腿脚', pattern: /(?:膝盖|小腿|脚踝|脚趾|脚掌|腿脚)/u },
  { name: '肩背', pattern: /(?:肩膀|肩背|后背|脊背|脊柱)/u },
]);
const LITERARY_IMAGE_PATTERN = /(?:像|仿佛|如同|宛如|好似|仿若|俨然|似的)/u;
const EMBODIED_STAKES_PATTERN = /(?:呼吸|喉咙|舌根|胃里|胸口|肋骨|肩背|手臂|手掌|手背|手指|指尖|膝盖|小腿|脚踝|肌肉|皮肤|伤口|疼痛|酸痛|饥饿|口渴|疲惫|体温|冷汗|杏仁水|食物|口粮|手电|电量|照明|资源)/u;
const META_CONTRACT_PATTERN = /(?:物理授权|未获授权|程序(?:已)?结算|程序提供|程序禁止|事件约束|来源事实|场景卡|硬规则|官方提示|系统提示|提示词|提示的字句|行动未执行|界面(?:显示|解释|选择)|(?:这|本|当前)回合只(?:观察|执行|行动)|本轮(?:观察|所见|结论)|本次所见|(?:对应|符合)着?设定(?:里|中)?的?描述|与(?:这个|本次|当前)?动作(?:直接)?匹配的(?:新)?事实)/u;
const ACTION_EXECUTION_REPORT_PATTERN = /(?:必须|需要|先要)(?:兑现|执行|完成)[^。！？；]{0,40}(?:行动|动作)|兑现[^。！？；]{0,32}(?:行动|动作)/u;
const META_STYLE_INSTRUCTION_PATTERN = /(?:感官|身体).{0,12}(?:锚定|焦点|通道|落点)|编辑标记|出现[一二两三四五六七八九十\d]+(?:至|到|-)[一二两三四五六七八九十\d]+次/u;
const INSTRUCTION_LEAK_PATTERNS = Object.freeze([
  /(?:这一轮|本轮|本回合|这回合)[^。！？；\n]{0,16}(?:不取用|不使用|只允许|禁止|不得|不能(?:移动|触碰|使用)|动作(?:范围|边界)|原地观察)/u,
  /程序(?:给出|提供|禁止|要求|允许|指定|结算|输入|生成)/u,
  /(?:程序|系统).{0,18}(?:才允许|不允许|不能|不得|只准|只可)/u,
  /(?:提示词|系统提示|开发者消息|用户提示|内部指令|隐藏指令)/u,
  /系统(?:提示|指令|要求|字段|输入|输出|规则|约束)/u,
  /编辑(?:提示|标记|要求|指令|规则|意见|批注|修改)/u,
  /(?:写作|叙事|生成|输出)(?:要求|提示|规则|指令|约束|格式)/u,
  /(?:正文|摘要|situation|narrative).{0,12}(?:必须|要求|目标|字数|字段|JSON)/iu,
  /(?:JSON|字段名|键名|schema).{0,16}(?:输出|返回|填写|缺少|完整)/iu,
  /(?:只输出|返回).{0,16}(?:JSON|字段|正文|摘要)/iu,
  /(?:候选行动|选项).{0,12}(?:界面|单独显示|不得|禁止)/u,
  /(?:清理|修正|改写)了?(?:原稿|文稿)|原稿(?:中的|的)?(?:矛盾|重复)|保留了?(?:已知|正确)(?:事实|内容)|(?:七|7)段(?:落)?(?:回到|落回|改成)/u,
  /界面.{0,18}(?:提示|给出|选择)|(?:提示|选项)的缺席|后续选择|形势是[：:]|已经完成对[^。！？]{0,30}(?:观察|检查|搜索)/u,
  /(?:不得|禁止|只准|只允许).{0,18}(?:新增|擅造|照抄|写入正文|进入正文)/u,
  /(?:可用现场事实|物理边界|事件约束|禁用内容|固定主人公)[：:]/u,
  /记忆底稿/u,
  /(?:视线|目光|叙述|正文)[^。！？]{0,10}(?:按要求|按照要求)/u,
]);
const LOW_TASTE_INTERNET_SLANG_PATTERN = /(?:纯纯|打工人|社畜|CPU(?:我|你|他)|栓Q|绝绝子|老铁|家人们)/iu;
const PAST_CONSUMPTION_PATTERN = /(?:(?:刚|方才|先前|此前|上一回合).{0,16}(?:喝|饮|灌|吃|吞|咽)|(?:喝下|饮下|灌下|吃下|吞下|咽下).{0,8})(?:[^。！？]{0,12})(?:水|饮料|食物|口粮|饼干|杏仁水|凉白开|瓶)/u;
const CONSUMPTION_CONTEXT_PATTERN = /(?:喝|饮|灌|吃|吞|咽|杏仁水|瓶装水|矿泉水|凉白开|白开水|饮用水|食物|口粮)/u;
const FOCUS_TERMS = [
  '指尖', '指腹', '掌心', '手心', '呼吸', '腿脚', '鞋底', '方砖', '瓷砖', '填缝', '缝隙', '墙面', '墙壁', '门框', '门缝',
  '走廊', '通道', '台阶', '扶手', '草芽', '草丛', '花朵', '光线', '回声', '温度', '变化',
  '位置', '退路', '地面', '水面', '风声', '脚步声', '纸片', '硬纸片', '折痕', '浅痕',
  '划痕', '刻痕', '毛边', '砖石', '接缝', '标记',
];

// “神像/图像/影像”等名词不是比喻。只统计关系词本身，避免带有雕塑、
// 图像等层级对象的场景被误判为比喻超量。
const SIMILE_PATTERN = /(?:(?<![图画影神雕塑肖摄录])像|仿佛|如同|宛如|好似|仿若|俨然|似的)/gu;

// Overlapping detectors may name the SAME negative reaction twice. Count
// occurrences, not detector votes; a single refusal is not a repeated loop.
function distinctSignalOccurrences(value, patterns) {
  const spans = patterns.flatMap((pattern) => [...String(value).matchAll(
    new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))]
    .map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] })))
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const selected = [];
  for (const span of spans) {
    if (selected.at(-1)?.end > span.start) continue;
    selected.push(span);
  }
  return selected;
}

function deniedFutureIntent(narrative, match) {
  if (!/^(?:我)?(?:打算|准备|决定)/u.test(match[0])) return false;
  const prefix = narrative.slice(0, match.index);
  const denial = prefix.match(/(?:没有|并未|未曾|不曾|没|不可能|不)(?:(?:再|还|曾|已经|暂时|目前|眼下|现在|真的|实际|明确)(?:地)?)*$/u);
  if (!denial) return false;
  // "不是没打算" and "没有不打算" affirm a plan. The local
  // grammatical negation must not turn those into a denied intention.
  return !/(?:并不是|不是|并非|并没有|没有|未曾|不曾|不可能|没)$/u.test(prefix.slice(0, denial.index));
}

export function detectNarrativeInstructionLeak(value = '') {
  const text = String(value || '');
  return INSTRUCTION_LEAK_PATTERNS
    .map((pattern) => text.match(pattern)?.[0] || '')
    .filter(Boolean);
}

export function isSafeNarrativeExcerpt(value = '') {
  const text = String(value || '').trim();
  if (!text || detectNarrativeInstructionLeak(text).length > 0) return false;
  return !META_CONTRACT_PATTERN.test(text)
    && !ACTION_EXECUTION_REPORT_PATTERN.test(text)
    && !META_STYLE_INSTRUCTION_PATTERN.test(text)
    && !ARCHIVE_IDENTITY_PATTERN.test(text)
    && !ARCHIVE_SOURCE_VOICE_PATTERN.test(text)
    && !/(?:当前场景|异常细节|探索方向|补充视角|体力条|生命值|理智值)/u.test(text);
}

/**
 * 删除整句泄漏的幕后指令。只做删句，不替换为新内容，因此不会引入事实。
 * 最终字数和授权边界仍由质量门验证，不足时不会放行。
 */
export function stripNarrativeInstructionLeaks(value = '') {
  const cleaned = String(value || '').replace(
    /(?:切入(?:刚刚?|已经?)?结束[，,])?我(?:必须|需要|先要)(?:兑现|执行|完成)[^，。！？；]{1,48}(?:行动|动作)[，,](?:于是)?/gu,
    '',
  );
  const paragraphs = cleaned
    .split(/\n\s*\n+/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  return paragraphs
    .map((paragraph) => {
      const sentences = paragraph.match(/[^。！？!?；;]+[。！？!?；;]?/gu) ?? [paragraph];
      return sentences
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence && isSafeNarrativeExcerpt(sentence))
        .join('');
    })
    .filter(Boolean)
    .join('\n\n');
}

function sourceVerbatimCopies(narrative = '', sceneCard = {}) {
  const normalizeHan = (value) => (String(value ?? '').match(/[\p{Script=Han}]/gu) ?? []).join('');
  const narrativeHan = normalizeHan(narrative);
  if (narrativeHan.length < 24) return [];
  const facts = sceneCard?.levelFacts?.allowedFacts ?? [];
  const copies = [];
  for (const fact of facts) {
    const factHan = normalizeHan(fact);
    if (factHan.length < 24) continue;
    for (let index = 0; index <= factHan.length - 24; index += 8) {
      const fragment = factHan.slice(index, index + 24);
      if (narrativeHan.includes(fragment)) {
        copies.push(fragment);
      }
    }
  }
  return [...new Set(copies)].slice(0, 6);
}

/**
 * Preserve the first few authored comparisons and remove later comparison
 * clauses as decorative overflow. Removing a clause cannot invent a fact and
 * gives a weak model a deterministic path to the global metaphor budget.
 */
export function pruneExcessSimiles(value = '', maxCount = 4) {
  let used = 0;
  const sentences = String(value ?? '').match(/[^。！？]+[。！？]?/gu) ?? [];
  return sentences.map((sentence) => {
    const ending = sentence.match(/[。！？]$/u)?.[0] || '';
    const body = sentence.replace(/[。！？]$/u, '');
    const clauses = body.match(/[^，；]+[，；]?/gu) ?? [body];
    const kept = clauses.filter((clause) => {
      const count = clause.match(SIMILE_PATTERN)?.length ?? 0;
      if (count === 0) return true;
      if (used + count > maxCount) return false;
      used += count;
      return true;
    });
    if (kept.length === 0) return '';
    return `${kept.join('').replace(/[，；]+$/u, '')}${ending || '。'}`;
  }).filter(Boolean).join('');
}

/**
 * Keep bodily stakes, but stop a weak model from circling the same anatomical
 * channel.  Only overflowing clauses are removed; no replacement detail or
 * unsourced event is invented.
 */
export function pruneExcessBodyClauses(value = '', options = {}) {
  const maxPerChannel = Math.max(1, Number(options.maxPerChannel ?? 5));
  const maxTotal = Math.max(maxPerChannel, Number(options.maxTotal ?? 14));
  const channelCounts = new Map(BODY_CHANNELS.map((channel) => [channel.name, 0]));
  let total = 0;
  const paragraphs = String(value ?? '').split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);

  return paragraphs.map((paragraph) => {
    const sentences = paragraph.match(/[^。！？]+[。！？]?/gu) ?? [paragraph];
    return sentences.map((sentence) => {
      const ending = sentence.match(/[。！？]$/u)?.[0] || '';
      const body = sentence.replace(/[。！？]$/u, '');
      const clauses = body.match(/[^，；]+[，；]?/gu) ?? [body];
      const kept = clauses.filter((clause) => {
        const hits = BODY_CHANNELS.map((channel) => ({
          name: channel.name,
          count: clause.match(new RegExp(channel.pattern.source, 'gu'))?.length ?? 0,
        })).filter((entry) => entry.count > 0);
        if (hits.length === 0) return true;
        const clauseTotal = hits.reduce((sum, entry) => sum + entry.count, 0);
        const overChannel = hits.some((entry) => (
          (channelCounts.get(entry.name) ?? 0) + entry.count > maxPerChannel
        ));
        if (overChannel || total + clauseTotal > maxTotal) return false;
        for (const entry of hits) {
          channelCounts.set(entry.name, (channelCounts.get(entry.name) ?? 0) + entry.count);
        }
        total += clauseTotal;
        return true;
      });
      if (kept.length === 0) return '';
      return `${kept.join('').replace(/[，；]+$/u, '')}${ending || '。'}`;
    }).filter(Boolean).join('');
  }).filter(Boolean).join('\n\n');
}

const MICRO_ACTION_FAMILIES = [
  {
    name: '刻划标记',
    action: /轻划|划过|划下|划出|刻下|刻出|磨出|磨毛|换边|换.{0,5}侧边|留下.{0,8}(?:痕|记号|标记)|检查.{0,8}(?:痕|记号|标记)/u,
    terms: ['硬纸片', '纸片', '纸板', '卡片', '粉笔', '炭笔', '折痕', '浅痕', '划痕', '刻痕', '白痕', '毛边', '标记', '记号', '轻划', '划过', '划下', '磨出', '磨毛', '换边', '切面'],
  },
  {
    name: '触摸检查',
    action: /抚过|蹭过|摸过|触碰|按住|压下|碾过|碾了|撑下|撑着|碰到|(?:用|把).{0,10}(?:指|掌|腕|鞋).{0,10}(?:试|摸|按|碾|蹭)/u,
    terms: [
      '指尖', '指腹', '指节', '掌心', '手掌', '掌根', '腕骨', '手腕',
      '鞋底', '鞋尖', '抚过', '蹭过', '摸过', '触碰', '按住', '压下',
      '碾过', '碾了', '撑下', '撑着', '触感',
    ],
  },
  {
    name: '步伐测量',
    action: /挪步|停步|数步|走了|每走|数着.{0,6}(?:脚步|步子)/u,
    terms: ['鞋底', '脚尖', '脚步', '步子', '挪步', '停步', '停顿', '数步', '走了', '每走'],
  },
  {
    name: '工具操作',
    action: /取出|拿出|摸出|掏出|伸手|握住|攥住|按住|放下|翻面|换边|换手|调整角度|再次操作|继续操作|反复确认/u,
    terms: ['取出', '拿出', '摸出', '掏出', '伸手', '握住', '攥住', '按住', '放下', '翻面', '换边', '换手', '调整角度', '再次操作', '继续操作', '反复确认'],
  },
];

const DYNAMIC_REPEAT_STOP_PATTERN =
  /^(?:你|你的|自己|这里|这个|一个|一种|那些|这些|没有|已经|仍然|仍旧|可以|不是|只是|周围|前方|身后|开始|继续|正在|出现|发生|能够|需要|随着|保持|进行|位置|变化|方向|动作|结果|信息|空间|当前|本回合|玩家)$/u;

function repeatedFocusTerms(value = '') {
  return FOCUS_TERMS
    .map((term) => ({ term, count: String(value).split(term).length - 1 }))
    .filter((entry) => entry.count >= 5)
    .sort((left, right) => right.count - left.count);
}

function countOccurrences(value, term) {
  return term ? String(value).split(term).length - 1 : 0;
}

export function detectMicroActionLoops(value = '', actionText = '') {
  const text = String(value);
  const paragraphs = text.split(/\n\n+/u).map((part) => part.trim()).filter(Boolean);
  return MICRO_ACTION_FAMILIES.map((family) => {
    const actionParagraphs = paragraphs.map((paragraph, index) => ({ index, paragraph,
      // A body noun or an object's material is not an action. Require an
      // affirmative action clause; negated/hypothetical touches do not count.
      clauses: (paragraph.match(/[^。！？；，,]+/gu) ?? []).filter((clause) => family.action.test(clause)
        && !/(?:没有|并未|不再|未曾|不会|不能|不必|别|如果|假如|若是|打算|想要).{0,20}(?:摸|碰|按|压|蹭|划|拿|握|放|走|步|试|操作)/u.test(clause)),
    })).filter((entry) => entry.clauses.length > 0);
    const actionTextOnly = actionParagraphs.map((entry) => entry.clauses.join('；')).join('；');
    const hits = family.terms
      .map((term) => ({ term, count: countOccurrences(actionTextOnly, term) }))
      .filter((entry) => entry.count > 0);
    const total = hits.reduce((sum, entry) => sum + entry.count, 0);
    const paragraphCount = actionParagraphs.length;
    const actionAnchored = family.terms.some((term) => String(actionText).includes(term))
      || (family.name === '刻划标记' && /标记|记号|刻|划/u.test(actionText));
    return {
      family: family.name,
      total,
      paragraphCount,
      distinct: hits.length,
      actionAnchored,
      paragraphIndices: actionParagraphs.map((entry) => entry.index),
      actionClauses: actionParagraphs.flatMap((entry) => entry.clauses).slice(0, 16),
      hits: hits.sort((left, right) => right.count - left.count).slice(0, 8),
    };
  }).filter((entry) =>
    (entry.total >= 8 && entry.paragraphCount >= 3 && entry.distinct >= 4)
    || (entry.actionAnchored && entry.total >= 6 && entry.paragraphCount >= 3 && entry.distinct >= 3));
}

function detectDynamicPhraseRepetition(value = '') {
  const paragraphs = String(value).split(/\n\n+/u).map((part) => part.trim()).filter(Boolean);
  const stats = new Map();
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const chunks = paragraph.match(/[\p{Script=Han}]{2,}/gu) ?? [];
    for (const chunk of chunks) {
      const words = [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(chunk)];
      const starts = new Set(words.map((word) => word.index));
      const ends = new Set(words.map((word) => word.index + word.segment.length));
      for (const size of [4, 3, 2]) {
        if (chunk.length < size) continue;
        for (let index = 0; index <= chunk.length - size; index += 1) {
          const phrase = chunk.slice(index, index + size);
          // “收银员/收银机/收银区” are distinct subjects. Their shared
          // substring “收银” must not be merged into one repetitive action.
          if (!starts.has(index) || !ends.has(index + size)) continue;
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
    .map((entry) => ({ phrase: entry.phrase, count: entry.count, paragraphCount: entry.paragraphs.size,
      repeatedContexts: [...entry.paragraphs].filter((index) => /再次|反复|重复|重新|又|仍|继续/u.test(paragraphs[index])
        && /确认|检查|握|触|摸|观察|判断|变化|先前|原位/u.test(paragraphs[index])).length,
    }))
    .filter((entry) => {
      if (entry.phrase.length === 4) return entry.count >= 5 && entry.paragraphCount >= 3;
      if (entry.phrase.length === 3) return entry.count >= 6 && entry.paragraphCount >= 3;
      return entry.count >= 8 && entry.paragraphCount >= 4;
    })
    .sort((left, right) => right.count - left.count || right.phrase.length - left.phrase.length)
    .slice(0, 8);
}

/**
 * 验证简化场景质量
 * @param {Object} scene - 模型返回的场景对象
 * @param {Object} context - 上下文（用于验证行动执行）
 * @returns {Object} { valid: boolean, errors: [], warnings: [] }
 */
export function validateSimplifiedSceneQuality(scene, context = {}) {
  const errors = [];
  const warnings = [];

  // 1. 验证 narrative（正文）
  validateNarrative(scene.narrative, errors, warnings, context);

  // 2. 验证 situation（摘要）
  validateSituation(scene.situation, errors, warnings);

  // 3. 验证 suggestedActions（行动选项）
  validateSuggestedActions(scene.suggestedActions, errors, warnings, context);

  // 4. 验证 effects（数值效果）
  validateEffects(scene.effects, errors, warnings);
  separateEditorialSignals(errors, warnings);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    score: calculateQualityScore(errors, warnings),
  };
}

/**
 * 验证正文
 */
function validateNarrative(narrative, errors, warnings, context) {
  const text = String(narrative || '').trim();
  const chineseCount = countChineseCharacters(text);

  // 必须有正文
  if (chineseCount === 0) {
    errors.push({
      code: 'narrative_missing',
      message: 'narrative 缺失',
      severity: 'critical',
    });
    return;
  }

  const memoryCue = String(context?.sceneCard?.protagonist?.memoryCue || '');
  const protagonist = context?.sceneCard?.protagonist;
  const liveMemories = inspectCharacterMemories(text, protagonist);
  errors.push(...liveMemories.errors.map(issue => issue.code === 'character_memory_scope'
    && issue.details?.length && issue.details.every(detail => /(?:想起|记起|记得)(?:这一轮|本轮|本回合|这回合)/u.test(detail)
      && detectNarrativeInstructionLeak(detail).length > 0)
    ? { ...issue, code: 'instruction_leak',
      message: '操作规则进入了人物意识，不是现实往事；删除幕后指令，保留实际场景和人物反应。' } : issue));
  if (!liveMemories.enabled && protagonist && Object.hasOwn(protagonist, 'memoryCue')) {
    // A general city-worker background permits a disposition, not a newly
    // invented dated episode, home or family history. Recognize explicit
    // lived events independently of the optional supplied-cue matcher.
    const unauthorizedEpisodes = text.split(/\n\s*\n+/u).filter((paragraph) => {
      if (memoryCue && isPrescribedMemoryParagraph(paragraph, memoryCue)) return false;
      const event = paragraph.match(/我(?:从前|以前|曾经|小时候|当年)[^。！？；，]{0,14}(?:住过|住在|去过|见过|吃过|失去|救过|杀过)|(?:切入前|那年|童年)[^。！？；]{0,30}(?:母亲|父亲|妈妈|爸爸|妻子|丈夫)[^。！？；]{0,20}(?:死去|去世|离开|葬礼)/u);
      return event && !isSpeculativeNarrativeMention(paragraph, event[0], event.index);
    });
    if (unauthorizedEpisodes.length) errors.push({ code: 'memory_repetition', severity: 'high',
      message: '正文新增了人物资料未提供的具体往事；普通上班者背景不授权新住所、亲属遭遇或冒险史。',
      details: unauthorizedEpisodes });
  }
  const memoryTerms = cueTerms(memoryCue);
  const memoryParagraphs = text.split(/\n\s*\n+/u).filter((paragraph) =>
    isPrescribedMemoryParagraph(paragraph, memoryCue));
  const memoryParagraph = memoryParagraphs[0];
  // A supplied cue permits a recollection; it is not a compulsory paragraph
  // slot. Only an explicitly authored scene requirement can demand contrast.
  if (context?.sceneCard?.requiresMemoryContrast === true && memoryTerms.length && !memoryParagraph) {
    errors.push({
      code: 'memory_contrast_missing', severity: 'high',
      message: '本场面明确要求的现实记忆对照尚未写出；只使用给定细节，不新增过去经历',
      details: [memoryCue],
    });
  } else if (memoryParagraph) {
    if (memoryParagraphs.length > 1 || countChineseCharacters(memoryParagraph) > 120) {
      errors.push({
        code: 'memory_repetition', severity: 'high',
        message: '现实记忆铺陈过长或分散到多段；只用给定的小场景写一段，不超过120个汉字。',
        details: [memoryParagraph],
      });
    }
    const settingTerms = memoryParagraph.match(/(?:出租屋|合租屋|办公室|办公楼|写字楼|茶水间|保洁间|厨房|玄关|楼道|室内|房间|公交站|公交|地铁|车站|便利店|商店|面馆|酒店|旅馆|小区|花坛|街道|学校|医院)/gu) ?? [];
    const inventedSettings = settingTerms.filter((term) => !memoryCue.includes(term));
    const reversesSafeCue = /(?:无人需要提防|无需再逃|可以放心|安全)/u.test(memoryCue)
      && /(?:憋闷|压迫|恐惧|不安|危险|威胁|提防)/u.test(memoryParagraph.replace(/无人需要提防|无需再逃|可以放心|安全/gu, ''));
    const inventedBodyContact = /(?:指尖|指腹|手指|掌心|手掌|皮肤|嘴唇|舌头|喉咙)/u.test(memoryParagraph)
      && !/(?:指尖|指腹|手指|掌心|手掌|皮肤|嘴唇|舌头|喉咙)/u.test(memoryCue);
    const inventedSensation = /(?:黏|粘|贴得|烫手|冰凉|温热|湿润|粗糙|光滑|刺痛|发痒|触感|温度|冷光)/u.test(memoryParagraph)
      && !/(?:黏|粘|贴|烫|冰|凉|温|热|湿|粗糙|光滑|刺痛|发痒|触感|温度|冷光)/u.test(memoryCue);
    const inventedMotion = /(?:滑下|滴下|流下|聚拢|滚落|坠下|散去)/u.test(memoryParagraph)
      && !/(?:滑下|滴下|流下|聚拢|滚落|坠下|散去)/u.test(memoryCue);
    if ((inventedSettings.length || reversesSafeCue || inventedBodyContact || inventedSensation || inventedMotion)
      && !errors.some((issue) => issue.code === 'memory_repetition')) {
      errors.push({
        code: 'memory_repetition', severity: 'high',
        message: '现实记忆新增了提示中没有的地点、经历或相反情绪；只写给定细节，不另编过去。',
        details: [memoryParagraph],
      });
    }
  }

  const instructionLeaks = detectNarrativeInstructionLeak(text);
  if (instructionLeaks.length > 0) {
    errors.push({
      code: 'instruction_leak',
      message: '正文泄漏了系统或编辑指令',
      severity: 'critical',
      details: instructionLeaks.slice(0, 6),
    });
  }

  // 用户硬要求：不得少于500字；1000-1400是完整章节的目标，不作为硬失败。
  if (chineseCount < NARRATIVE_MIN_LENGTH) {
    errors.push({
      code: 'narrative_too_short',
      message: `narrative 只有 ${chineseCount} 个中文字符，必须至少 ${NARRATIVE_MIN_LENGTH} 字`,
      severity: 'high',
    });
  }

  if (chineseCount >= NARRATIVE_MIN_LENGTH && chineseCount < NARRATIVE_DISPLAY_MIN_LENGTH) {
    errors.push({
      code: 'narrative_under_literary_floor',
      message: `narrative 有 ${chineseCount} 字，虽过最低字数但不足完整场面的展示线 ${NARRATIVE_DISPLAY_MIN_LENGTH} 字`,
      severity: 'high',
    });
  } else if (chineseCount >= NARRATIVE_DISPLAY_MIN_LENGTH && chineseCount < NARRATIVE_TARGET_MIN_LENGTH) {
    warnings.push({
      code: 'narrative_below_target',
      message: `narrative 有 ${chineseCount} 字，已过硬下限但低于目标 ${NARRATIVE_TARGET_MIN_LENGTH} 字`,
      severity: 'medium',
      category: 'editorial',
    });
  }

  // 目标上限：1400字；最多允许到1800字
  if (chineseCount > NARRATIVE_TARGET_MAX_LENGTH && chineseCount <= NARRATIVE_HARD_MAX_LENGTH) {
    warnings.push({
      code: 'narrative_over_target',
      message: `narrative 有 ${chineseCount} 字，超过目标上限 ${NARRATIVE_TARGET_MAX_LENGTH} 字`,
      severity: 'low',
    });
  }

  // 硬上限：1800字
  if (chineseCount > NARRATIVE_HARD_MAX_LENGTH) {
    errors.push({
      code: 'narrative_too_long',
      message: `narrative 有 ${chineseCount} 字，超过硬上限 ${NARRATIVE_HARD_MAX_LENGTH} 字`,
      severity: 'high',
    });
  }

  // 检查是否包含玩家行动的回应
  if (context.actionText) {
    const actionExecuted = checkActionExecution(text, context.actionText);
    if (!actionExecuted) {
      errors.push({
        code: 'action_not_executed',
        message: '正文未兑现玩家行动',
        severity: 'high',
      });
    }
  }

  validateTurnArc(text, context, errors, warnings);
  validateLiteraryMechanics(text, errors, warnings, context);

  // 检查是否分段
  const paragraphs = text.split(/\n\n+/).filter(Boolean);
  if (paragraphs.length < 6) {
    warnings.push({
      code: 'insufficient_paragraphs',
      message: `正文有 ${paragraphs.length} 段；可按场面转折自然分段，通常6至9段较易阅读。段数本身不是质量证明`,
      severity: 'low', category: 'editorial',
    });
  } else if (paragraphs.length > 9) {
    warnings.push({
      code: 'insufficient_paragraphs',
      message: `正文有 ${paragraphs.length} 段；检查是否过度拆分，可按场面衔接合并。段数本身不拒绝完整正文`,
      severity: 'low', category: 'editorial',
    });
  }

  if (context?.sceneCard?.isFirstEntry && paragraphs.length > 0) {
    const opening = paragraphs[0].trim();
    const openingLength = countChineseCharacters(opening);
    if (openingLength < 1 || openingLength > 40 || /检查|观察|核对|确认|完成/u.test(opening)) {
      warnings.push({
        code: 'opening_report_hook',
        message: '检查开篇是否只是行动概括；首段长短或个别观察动词本身不能判定小说质量。',
        severity: 'low', category: 'editorial',
        details: [opening.slice(0, 60)],
      });
    }
    if (openingLength > 50) {
      warnings.push({
        code: 'opening_length',
        message: '首段较长，可编辑为更紧凑的开场；首段字数本身不能证明报告式叙述。',
        severity: 'low', category: 'editorial',
        details: [opening.slice(0, 80)],
      });
    }
    // Ordinary "观察灯影" / "完成切入" is not a task report. A
    // first-paragraph verb cannot certify poor prose or force every writer
    // into a 40-Han sensory opening. Reject only explicit task-delivery
    // language or the resolver's leaked observation-result template here;
    // whole-body instruction/repetition/source/action gates remain separate.
    const taskDelivery = /^(?:我)?(?:(?:已(?:经)?|终于|刚刚?|开始)\s*)?(?:完成了?|执行了?)[^。！？]{0,24}(?:检查|观察|核对|确认)[^。！？]{0,16}任务/u.test(opening)
      || /^(?:我)?(?:已(?:经)?|开始)?按(?:照)?[^。！？]{0,20}(?:指令|本轮要求)[^。！？]{0,20}(?:检查|观察|核对|确认)/u.test(opening);
    const resolverReport = /^(?:(?:我的)?(?:视线|目光)[^。！？]{0,24})?(?:我)?(?:已(?:经)?|终于|刚刚?)?看清[^。！？]{0,36}(?:当前显露|此刻显现|此刻显露)的样貌/u.test(opening);
    if (taskDelivery || resolverReport) {
      errors.push({
        code: 'opening_report_hook',
        message: '开篇复述任务交付或动作结算模板；改掉这些幕后措辞，保留真实所见与人物感受，不强制首段长度。',
        severity: 'high',
        details: [opening.slice(0, 60)],
      });
    }
  }

  // 检查套话密度
  const cliches = detectClicheDensity(text);
  if (cliches.density > 0.15) {
    warnings.push({
      code: 'high_cliche_density',
      message: `套话密度 ${(cliches.density * 100).toFixed(1)}%，建议降低`,
      severity: 'medium',
      details: cliches.phrases,
    });
  }
}

function hookKeywords(value = '') {
  const source = String(value || '').replace(/[？?！!。，、；：]/gu, ' ');
  const stopTerms = new Set([
    '本回合', '上一回合', '什么', '如何', '是否', '一个', '问题', '哪里', '为何',
    '为什么', '怎么', '来自', '源于', '来源', '原因', '前方', '远处', '附近',
  ]);
  const terms = [];
  try {
    const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    for (const part of segmenter.segment(source)) {
      const term = String(part.segment || '').trim();
      if (
        part.isWordLike
        && /[\p{Script=Han}]/u.test(term)
        && term.length >= 2
        && !stopTerms.has(term)
      ) {
        terms.push(term);
      }
    }
  } catch {
    terms.push(...(source.match(/[\p{Script=Han}]{2,4}/gu) ?? []));
  }
  return [...new Set(terms)];
}

/** Resolve the proposition that contains this occurrence, not the whole
 * paragraph. A question/desire is not object presence; an actual earlier or
 * later "I picked up the key" must still fail its own occurrence. */
export function isSpeculativeNarrativeMention(narrative = '', term = '', index = -1) {
  if (!term || index < 0 || String(narrative).slice(index, index + term.length) !== term) return false;
  const value = String(narrative);
  const preceding = value.slice(0, index);
  const boundary = Math.max(...[...preceding.matchAll(/[。！？；，,:：\n]/gu)].map((match) => match.index), -1);
  const before = value.slice(boundary + 1, index);
  const after = value.slice(index + term.length).split(/[。！？；，,\n]/u)[0];
  return /(?:会不会|有没有|是否|莫非|难道|或许|也许|可能|如果|假如|倘若|要是|希望|盼望|想要|想(?:找到|找出|得到))[^。！？；]{0,55}$/u.test(before)
    || /^(?:到底|究竟)?(?:在哪(?:里|儿)?|在哪里|在何处|会不会|有没有)/u.test(after)
      && /^[^。！？；]*[？?]/u.test(value.slice(index + term.length));
}

function validateTurnArc(narrative, context, errors, warnings) {
  const card = context?.sceneCard ?? {};
  // A short writing packet does not narrow the world's immutable contract.
  // Validate against the complete scoped source even when the writer received
  // six facts; otherwise unselected noise/time/material rules silently vanish.
  const evidenceFacts = card.validationFacts?.length ? card.validationFacts
    : card.levelFacts?.validationFacts?.length ? card.levelFacts.validationFacts
    : card.levelFacts?.allowedFacts?.length ? card.levelFacts.allowedFacts
      : card.developmentFacts ?? [];
  const currentFacts = selectWritingEvidence(evidenceFacts, card, { maxFacts: Infinity }).facts;
  for (const fact of selectWritingEvidence(card.newFact ? [card.newFact] : [], card).facts) {
    if (!currentFacts.includes(fact)) currentFacts.push(fact);
  }
  const actionTarget = String(card.actionResolution?.target || '').trim();
  const evidenceCard = { ...card, levelFacts: { ...(card.levelFacts ?? {}), allowedFacts: currentFacts,
    documentedObjects: actionTarget ? [actionTarget] : [] } };
  const unsupported = findUnsupportedSceneAssertions(narrative, evidenceCard);
  errors.push(...findThermalGroundingIssues(narrative, evidenceCard));
  errors.push(...findSettledOutcomeRestatements(narrative, evidenceCard));
  if (unsupported.length) {
    errors.push({ code: 'unsupported_scene_assertion', severity: 'high',
      message: `正文新增未获来源或结算支持的细节：${[...new Set(unsupported.map((item) => item.identity))].join('、')}`,
      details: unsupported.map((item) => item.evidence),
      unsupportedDetails: unsupported });
  }
  const oldHook = String(card.oldHook || context.activeHook || context.previousHook || '').trim();
  if (oldHook) {
    const opening = narrative.slice(0, Math.max(180, Math.ceil(narrative.length / 3)));
    const mentioned = hookKeywords(oldHook).some((term) => opening.includes(term));
    const answered = /(?:原来|来自|源于|出自|缘于|因为|说明|表明|证实|结果是|并不是|并非|不是|只是|所致|引起|造成|对应|证据指向|可以确认|可判断)/u.test(opening);
    if (!mentioned || !answered) {
      errors.push({ code: 'old_hook_unanswered', message: '正文前三分之一没有明确回答上一回合的问题', severity: 'high' });
    }
    if (/更远处.{0,20}(?:又|再次|重新).{0,20}(?:声音|声响|脚步)|新的.{0,12}(?:声音|声响|脚步).{0,20}(?:靠近|传来)/u.test(narrative)) {
      errors.push({ code: 'old_hook_displaced', message: '正文把旧声音悬念搬到更远处，没有真正结算', severity: 'high' });
    }
  }

  const newFact = String(card.newFact || '').trim();
  if (newFact) {
    const factTerms = hookKeywords(newFact);
    if (factTerms.length > 0 && !factTerms.some((term) => narrative.includes(term))) {
      warnings.push({ code: 'new_fact_weakly_grounded', message: '正文与本回合允许展开的来源事实关联较弱', severity: 'medium' });
    }
  }

  const forbidden = Array.isArray(card.forbiddenTerms) ? card.forbiddenTerms : [];
  const liveEpisodes = inspectCharacterMemories(narrative, card.protagonist).episodes;
  const ordinaryComparisons = projectNarrativeMemorySpans(narrative, card.protagonist?.memoryCue).comparisons;
  const isFigurativeOccurrence = (term, index) => {
    const before = narrative.slice(Math.max(0, index - 12), index);
    const after = narrative.slice(index + term.length, index + term.length + 8);
    return /(?:像|如同|仿佛|好似|宛如|仿若)[^。！？\n]{0,10}$/u.test(before)
      || /^[^。！？\n]{0,6}似的/u.test(after);
  };
  const hasConcreteUse = (term) => {
    if (!term || !narrative.includes(term)) return false;
    let index = narrative.indexOf(term);
    while (index >= 0) {
      const before = narrative.slice(Math.max(0, index - 20), index);
      const after = narrative.slice(index + term.length);
      const denied = /(?:没有|未见|看不到|听不到|不存在|不见|未发现|没有发现|没有看到|没有听到|不是)(?:任何|新的|更多|别的|所谓的)?$/u.test(before)
        || /^(?:绝迹|不存在|并不存在|没有出现|未曾出现|(?:都|也)(?:没|没有)(?:留下|留在|出现))/u.test(after);
      const physicalEntity = term === '实体'
        && (/^(?:墙|结构|模型|材料|表面|上)/u.test(narrative.slice(index + term.length))
          || /^的?(?:轮廓|外形|边界|质感)/u.test(after)
            && /(?:不透明|透光|光线|物体|几何|门框|模型|结构)/u.test(before)
            && !/^的?[^。！？]{0,18}(?:钻|扑|追|袭击|爬|伸手)/u.test(after));
      const paragraphStart = narrative.lastIndexOf('\n\n', index) + 2;
      const paragraphEnd = narrative.indexOf('\n\n', index);
      const paragraph = narrative.slice(Math.max(0, paragraphStart), paragraphEnd < 0 ? narrative.length : paragraphEnd);
      const prefix = narrative.slice(Math.max(0, paragraphStart), index);
      const memoryStart = [...prefix.matchAll(/想起|记忆里|回忆起|那时|从前/gu)].at(-1)?.index ?? -1;
      const presentStart = [...prefix.matchAll(/眼前|现在|如今|此刻|回到现场/gu)].at(-1)?.index ?? -1;
      // Author-provided memories do not add an item to the current inventory.
      // Authorization is scoped to the remembered clause, never to the noun
      // globally: returning to the present still requires real item evidence.
      const liveEpisode = liveEpisodes.some(({ start, end }) => index >= start && index + term.length <= end);
      const inAuthorizedMemory = liveEpisode || String(card.protagonist?.memoryCue || '').includes(term)
        && (memoryStart >= 0 && memoryStart > presentStart
          || presentStart < 0 && isPrescribedMemoryParagraph(paragraph, card.protagonist?.memoryCue));
      const inOrdinaryComparison = ordinaryComparisons.some(span => index >= span.start && index + term.length <= span.end);
      const conceptualKey = term === '钥匙'
        && /(?:解开|打开|破解|解读)[^。！？\n]{0,8}(?:谜题|谜团|机制|秘密|规则)的$/u.test(before);
      if (!denied && !physicalEntity && !inAuthorizedMemory && !inOrdinaryComparison && !conceptualKey
        && !isSpeculativeNarrativeMention(narrative, term, index) && !isFigurativeOccurrence(term, index)) return true;
      index = narrative.indexOf(term, index + term.length);
    }
    return false;
  };
  const hits = forbidden.filter(hasConcreteUse);
  if (hits.length > 0) {
    errors.push({ code: 'unauthorized_term', message: `正文出现程序禁止的内容：${hits.slice(0, 6).join('、')}`, severity: 'high', details: hits });
  }

  if (META_CONTRACT_PATTERN.test(narrative)) {
    errors.push({ code: 'meta_contract_leak', message: '程序结算或授权措辞混入小说正文', severity: 'high' });
  }

  if (ACTION_EXECUTION_REPORT_PATTERN.test(narrative)) {
    errors.push({ code: 'action_execution_report', message: '正文用“兑现/执行动作”汇报写作任务，没有直接叙事', severity: 'high' });
  }

  const verbatimCopies = sourceVerbatimCopies(narrative, evidenceCard);
  const styleCopies = sourceVerbatimCopies(narrative, { levelFacts: { allowedFacts: [...RETIRED_STYLE_EXAMPLES, ORIGINAL_PROSE_VOICE] } });
  const developmentFacts = atomizeDevelopmentFacts(currentFacts).map(({ text }) => text);
  errors.push(...findDevelopmentIssues(narrative, developmentFacts.length ? developmentFacts : currentFacts,
    { appearanceFacts: currentFacts }));
  if (!errors.some(({ code }) => code === 'semantic_fact_restatement')) {
    errors.push(...findSourcePropositionRestatements(narrative,
      developmentFacts.length ? developmentFacts : currentFacts));
  }
  errors.push(...findTextIntegrityIssues(narrative, [...currentFacts, card.previousContext || ''].join('\n')));
  errors.push(...findViewpointEvidenceIssues(narrative, evidenceCard));
  if (styleCopies.length) {
    errors.push({ code: 'style_example_copy', severity: 'high', message: '正文照搬语气示范，需围绕本回合重新表达而不是套用固定感慨', details: styleCopies });
  }
  if (verbatimCopies.length >= 2) {
    errors.push({
      code: 'source_verbatim_copy',
      message: '正文连续照抄层级材料，尚未转化为主人公现场叙事',
      severity: 'high',
      details: verbatimCopies,
    });
  } else if (verbatimCopies.length === 1) {
    warnings.push({ code: 'source_verbatim_copy', category: 'editorial', severity: 'medium',
      message: '有一处沿用了资料的原句；事实准确，但编辑时应换成主人公自己的表达', details: verbatimCopies });
  }

  if (META_STYLE_INSTRUCTION_PATTERN.test(narrative)) {
    errors.push({ code: 'meta_style_instruction_leak', message: '写作提示中的身体或感官编辑指令混入正文', severity: 'high' });
  }

  const actionAndHistory = `${card.action || ''} ${card.previousContext || ''}`;
  if (PAST_CONSUMPTION_PATTERN.test(narrative) && !CONSUMPTION_CONTEXT_PATTERN.test(actionAndHistory)) {
    errors.push({
      code: 'unauthorized_consumption_memory',
      message: '正文凭空补写了未发生的饮食经历或随身容器',
      severity: 'high',
    });
  }

  const threatMentions = narrative.match(/实体|怪物|追逐|被注视|有什么东西.{0,10}靠近/gu) ?? [];
  if (card.levelFacts?.entityPolicy === 'none-documented' && threatMentions.some(hasConcreteUse)) {
    errors.push({ code: 'safe_level_forced_threat', message: '无实体层级被强行写入实体威胁', severity: 'high' });
  }
}

function validateLiteraryMechanics(narrative, errors, warnings, context = {}) {
  const permittedLanguage = [context?.sceneCard?.protagonist?.memoryCue,
    ...(context?.sceneCard?.levelFacts?.allowedFacts ?? [])].filter(Boolean).join('；');
  const unexpectedScript = [...String(narrative).matchAll(/[\p{Script=Hangul}\p{Script=Cyrillic}]+/gu)]
    .map((match) => match[0]).filter((fragment) => !permittedLanguage.includes(fragment));
  const codeFragments = [...String(narrative).matchAll(/\b(?:boolean|undefined|null|NaN|true|false|JSON)\b/gu)]
    .map((match) => match[0]).filter((fragment) => !permittedLanguage.includes(fragment));
  if (unexpectedScript.length || codeFragments.length) errors.push({ code: 'unsupported_text_fragment', severity: 'high',
    message: '中文正文混入了材料未提供的异文字或程序片段，不能直接展示。', details: [...new Set([...unexpectedScript, ...codeFragments])] });
  const gameLeak = narrative.match(/(?:未|已)结算的?(?:动作|行程|试探|行动|后果)|(?:本轮|本回合)(?:的)?(?:终点|结算|结果|预算)|行动预算/gu) ?? [];
  if (gameLeak.length) errors.push({ code: 'instruction_leak', severity: 'high',
    message: '正文把游戏任务或后台结算用语写进了人物叙述。', details: gameLeak });
  if (!FIRST_PERSON_PATTERN.test(narrative)) {
    errors.push({ code: 'first_person_missing', message: '正文没有使用固定主人公的第一人称“我”', severity: 'high' });
  }

  const secondPersonActions = narrative.match(SECOND_PERSON_ACTION_PATTERN) ?? [];
  if (secondPersonActions.length >= 2) {
    errors.push({
      code: 'viewpoint_drift',
      message: '正文多次把主人公改写成第二人称“你”',
      severity: 'high',
      details: secondPersonActions.slice(0, 5),
    });
  }

  if (ARCHIVE_IDENTITY_PATTERN.test(narrative)) {
    errors.push({ code: 'archive_identity_in_narrative', message: '层级编号或档案身份混入小说正文', severity: 'high' });
  }

  if (ARCHIVE_SOURCE_VOICE_PATTERN.test(narrative)) {
    errors.push({ code: 'archive_source_voice', message: '资料出处、协会档号或调查记录混入小说正文', severity: 'high' });
  }

  if (COMPLIANCE_REPORT_PATTERN.test(narrative)) {
    errors.push({ code: 'compliance_report_leak', message: '正文用库存或状态合规汇报代替了叙事', severity: 'high' });
  }

  const reportTerms = narrative.match(ABSTRACT_REPORT_PATTERN) ?? [];
  const reportLimit = Math.max(8, Math.ceil(countChineseCharacters(narrative) / 85));
  if (reportTerms.length > reportLimit) {
    errors.push({
      code: 'abstract_report_dense',
      message: `抽象报告词过密（${reportTerms.length}处），正文缺少小说现场感`,
      severity: 'high',
      details: reportTerms.slice(0, 10),
    });
  }

  const reportVoiceHits = REPORT_VOICE_PATTERNS.flatMap((pattern) => narrative.match(pattern) ?? []);
  // Managerial survival advice can evade individual phrase counters. Locate
  // the whole padded sentence by its structure, not a blacklist of objects.
  const strategicReports = (String(narrative).match(/[^。！？]+[。！？]?/gu) || []).filter((sentence) =>
    countChineseCharacters(sentence) >= 65
    && /(?:必须|需要|确保|以免|尽可能|别无选择|迫切想要)/u.test(sentence)
    && (sentence.match(/(?:局面|条件|风险|潜在|可能|法则|运作规律|路线|处境|戒备|生机|变故|意识|指导意义|判断)/gu)?.length || 0) >= 3);
  reportVoiceHits.unshift(...strategicReports);
  if (strategicReports.length || reportVoiceHits.length >= 2 || reportVoiceHits.some((hit) => /(?:该|应该|如何)(?:行动|选择|处理)/u.test(hit))) {
    errors.push({
      code: 'narrative_report_voice',
      message: `正文仍像勘察或合规报告（${reportVoiceHits.length}处）`,
      severity: 'high',
      details: reportVoiceHits.slice(0, 8),
    });
  }

  const inspectionVocabulary = narrative.match(/(?:看清|确认|查实|分明|清晰|一目了然|定下(?:结构|结论)|无需再|不必再|没有再需|该看的?[^。！？]{0,8}(?:看清|看完))/gu) ?? [];
  const inspectionParagraphs = narrative.split(/\n\n+/u).filter((paragraph) =>
    /(?:看清|确认|查实|分明|清晰|一目了然|定下(?:结构|结论)|无需再|没有再需)/u.test(paragraph));
  if (inspectionVocabulary.length >= 4 && inspectionParagraphs.length >= 3
    && !errors.some((issue) => issue.code === 'narrative_report_voice')) {
    errors.push({ code: 'narrative_report_voice', severity: 'high',
      message: '多个段落反复汇报“看清/确认/分明/清晰”，叙事退化为勘察记录；只保留一次认识，其余改写人物与现场的实际关系。',
      details: inspectionVocabulary.slice(0, 10) });
  }

  const bodyReassurance = narrative.match(BODY_REASSURANCE_PATTERN) ?? [];
  if (bodyReassurance.length >= 2) {
    errors.push({ code: 'body_reassurance_report', severity: 'high',
      message: '正文反复汇报身体正常或没有虚脱；正常状态无需证明。', details: bodyReassurance });
  }

  const reportParagraphs = narrative.split(/\n\n+/u).map(paragraph => protagonistActionClauses(
    currentNarrativeClauses(paragraph, context?.sceneCard?.protagonist?.memoryCue).join('，'), {
      includeNonActual: true, sceneObjects: context?.sceneCard?.narrativeActionAuthority?.sceneObjects ?? [],
    }));
  const restraintParagraphs = reportParagraphs.filter(clauses => clauses.some(clause => RESTRAINT_REPORT_PATTERN.test(clause)));
  const restraintHits = reportParagraphs.flatMap(clauses => clauses.flatMap(clause => distinctSignalOccurrences(clause,
    [RESTRAINT_REPORT_PATTERN, NEGATIVE_ACTION_REPORT_PATTERN, NEGATIVE_POSITION_REPORT_PATTERN]).map(({ text }) => text)));
  if (restraintParagraphs.length >= 2 || restraintHits.length >= 2) {
    errors.push({ code: 'restraint_report_loop', severity: 'high',
      message: '正文反复声明只看、不猜、不碰或没有行动；省略未发生的动作，让段落承载现场与人物。',
      details: [...new Set(restraintHits)].slice(0, 8) });
  } else if (restraintHits.length === 1) {
    warnings.push({ code: 'single_negative_reaction', severity: 'low', category: 'editorial',
      message: '有一次退避或否定反应；它本身不是循环，仅检查是否服务此刻处境。' });
  }

  const presentNarrative = currentNarrativeClauses(narrative, context?.sceneCard?.protagonist?.memoryCue).join('，');
  const actorNarrative = protagonistActionClauses(presentNarrative).join('\n');
  // Resolve the grammatical subject before counting a position report.
  // “时间停在下午三点” is a world rule, not a stationary protagonist.
  const stationaryReports = actorNarrative.split('\n').flatMap((clause) =>
    /^(?:我)?(?:仍|依然|还|继续|一直|只|就|便|又)?(?:停下|站定|驻足|仍站|站着|站在|停在|留在)/u.test(clause)
      ? clause.match(STATIONARY_REPORT_PATTERN) ?? [] : []);
  const protagonistStationaryReports = actorNarrative.match(/我(?:停下|站定|驻足|仍站|站着|站在|停在|留在)(?:[^。！？\n]{0,18})/gu) ?? [];
  const journey = activeJourneyWindow(context?.sceneCard?.narrativeActionAuthority);
  const overloadedAtOneNode = (reports, maximum) => {
    const groups = new Map();
    for (const report of reports) {
      const nodeId = journeyNodeMention(report, journey)?.nodeId || 'unlocated-current-scene';
      groups.set(nodeId, (groups.get(nodeId) || 0) + 1);
    }
    return [...groups.values()].some((amount) => amount >= maximum);
  };
  const stationaryLoop = journey
    ? overloadedAtOneNode(protagonistStationaryReports, 2) || overloadedAtOneNode(stationaryReports, 3)
    : protagonistStationaryReports.length >= 2 || stationaryReports.length >= 3;
  if (stationaryLoop) {
    errors.push({ code: 'stationary_report_loop', severity: 'high',
      message: '正文反复交代主人公停着或站着，观察场面退化为位置汇报。只在开头交代一次站位，其余段落推进环境、感受与处境。',
      details: (protagonistStationaryReports.length >= 2 ? protagonistStationaryReports : stationaryReports).slice(0, 8) });
  }

  const awkwardProse = narrative.match(AWKWARD_PROSE_PATTERN) ?? [];
  if (awkwardProse.length) {
    errors.push({ code: 'awkward_prose', severity: 'high',
      message: '正文存在主谓搭配生硬的病句；改成具体事物正在发生的动作，不用抽象存在句。',
      details: [...new Set(awkwardProse)].slice(0, 6) });
  }

  const thirdPersonSelfReferences = narrative.match(/(?:这个人|此人|叙述者)(?:[^。！？\n]{0,24})/gu) ?? [];
  if (thirdPersonSelfReferences.length) {
    errors.push({ code: 'third_person_self_reference', severity: 'high',
      message: '第一人称正文突然用“这个人、此人、叙述者”评价主人公，视角已经断裂。',
      details: thirdPersonSelfReferences.slice(0, 6) });
  }

  const closingParagraphs = narrative.split(/\n\n+/u).filter(Boolean).slice(-2).join('\n');
  const closingSummaryHits = closingParagraphs.match(/(?:看清|确认|查实|清晰|直观|状态|尽在眼前|一目了然|未现|没有模糊|无模糊|收尾|到此为止|不再纠结|不再深究|观察结束|本轮观察|没有动身|只守着)/gu) ?? [];
  if (closingSummaryHits.length >= 3) {
    errors.push({ code: 'narrative_summary_closure', severity: 'high',
      message: '结尾用多个“看清/确认/清晰/不再纠结”重复摘要全文，像检查报告；改成一个具体画面和一次人物判断。',
      details: closingSummaryHits.slice(0, 10) });
  }

  const nonActionReports = narrative.match(/(?:我)?(?:没有|并未|未曾|未)(?:拿取|触碰|移动|迈步|伸手|靠近)|(?:仍|一直|继续)?(?:留|站|停)在原(?:处|地)/gu) ?? [];
  const pointedReassurance = narrative.match(/(?:暂时|此刻)?不去(?:碰触|触碰|摸|试探)[^。！？]{0,24}|不敢[^。！？]{0,18}(?:把|将)?(?:双手|手|脚)[^。！？]{0,10}(?:探入|伸入|踏入|放进)|(?:被困|受伤|危险|威胁|异常|变化)[^。！？]{0,14}(?:并未|没有|尚未)发生|(?:并未|没有|尚未)发生[^。！？]{0,14}(?:被困|受伤|危险|威胁|异常|变化)/gu) ?? [];
  const nonActionOccurrences = distinctSignalOccurrences(narrative, [
    /(?:我)?(?:没有|并未|未曾|未)(?:拿取|触碰|移动|迈步|伸手|靠近)|(?:仍|一直|继续)?(?:留|站|停)在原(?:处|地)/gu,
    /(?:暂时|此刻)?不去(?:碰触|触碰|摸|试探)[^。！？]{0,24}|不敢[^。！？]{0,18}(?:把|将)?(?:双手|手|脚)[^。！？]{0,10}(?:探入|伸入|踏入|放进)|(?:被困|受伤|危险|威胁|异常|变化)[^。！？]{0,14}(?:并未|没有|尚未)发生|(?:并未|没有|尚未)发生[^。！？]{0,14}(?:被困|受伤|危险|威胁|异常|变化)/gu,
  ]);
  if (nonActionOccurrences.length >= 2) {
    errors.push({ code: 'non_action_reassurance_loop', severity: 'high',
      message: '正文声明没有行动或没有出事，代替了情节与人物判断的推进', details: [...new Set([...nonActionReports, ...pointedReassurance])] });
  }

  // A desire/question (“需要下一步的去处”) is not an executed decision.
  // The prose prompt explicitly permits unfulfilled wants; enforcing the
  // opposite here made every edit alternate between desire and a dry report.
  const decisionPatterns = [/(?:下一步|接下来)[，,：:\s]*(?:我(?:要|将|会)|要(?:走|往|向|沿|取|拿|使用)|(?:先|继续|再|就|便)(?!(?:别|不|缓缓|慢慢)?急)|去(?!处)|走|沿|向|往|取|拿|打开|使用)[^，,。！？；\n]{0,50}|(?:我)?(?:打算|准备|决定)[^，,。！？；\n]{0,36}(?:走|前进|进入|穿过|去(?!掉|除|想|世|处)|取出|拿|使用|触碰|验证|试|迈|落脚|重心|按下|开启|拧开|点击|拨动|关闭)|那就[^，,。！？；\n]{0,20}(?:走|进|取|拿|摸|碰|开|试)/gu,
    /(?:丧失|失去|没有)[^。！？]{0,12}(?:继续探索|前进|深入)[^。！？]{0,8}(?:余地|可能)|(?:放弃|打消)[^。！？]{0,12}(?:继续|前进|深入|探索|靠近|触水|探路)[^。！？]{0,8}(?:念头|打算)?/gu];
  const futureDecisions = [];
  for (const pattern of decisionPatterns) {
    for (let match = pattern.exec(narrative); match; match = pattern.exec(narrative)) {
      if (deniedFutureIntent(narrative, match)) {
        // Resume inside a rejected span: a later explicit positive decision
        // in this same clause cannot be swallowed by the earlier negation.
        pattern.lastIndex = match.index + 1;
        continue;
      }
      if (!isInternalJourneyDecision(match[0], narrative.slice(0, match.index), journey)) futureDecisions.push(match[0]);
    }
  }
  if (futureDecisions.length >= 1) {
    errors.push({ code: 'future_choice_takeover', severity: 'high',
      message: '正文替玩家安排了下一步行动，侵占界面选择并拖长结尾', details: futureDecisions.slice(0, 6) });
  }

  const overExplanations = narrative.match(/(?:说明|意味着|证明)[^。！？]{0,60}(?:支撑|承重|机制|空间规则|层级规则|职责)|(?:各自|分别)(?:承担|摆在)[^。！？]{0,30}(?:职责|位置)|(?:柱子|木桩|铁环|绳子|桥面)[^。！？]{0,20}(?:就|才|全靠)[^。！？]{0,30}(?:不会|能|撑|稳)|连接[^。！？]{0,12}自我修补|(?:因为这里是后室|由这片空间的规则)/gu) ?? [];
  if (overExplanations.length >= 2) {
    errors.push({ code: 'explanatory_overreach', severity: 'high',
      message: '正文用无依据的机制或职责解释代替现场推进', details: overExplanations.slice(0, 6) });
  } else if (overExplanations.length === 1) {
    warnings.push({ code: 'explanatory_overreach', severity: 'medium',
      message: '有一处机制性解释可能超出现场证据', details: overExplanations });
  }

  const bodyChannels = BODY_CHANNELS
    .map((channel) => ({
      ...channel,
      count: narrative.match(new RegExp(channel.pattern.source, 'gu'))?.length ?? 0,
    }))
    .filter((channel) => channel.count > 0);
  const bodyMentionCount = bodyChannels.reduce((sum, channel) => sum + channel.count, 0);
  if (bodyChannels.length >= 4 && bodyMentionCount >= 7) {
    errors.push({
      code: 'body_anatomy_scatter',
      message: `身体描写在过多部位间轮换：${bodyChannels.map((channel) => channel.name).join('、')}`,
      severity: 'high',
      details: bodyChannels.map((channel) => `${channel.name}${channel.count}次`),
      channels: bodyChannels.map(({ name, count }) => ({ name, count })),
    });
  }
  const overloadedBodyChannel = bodyChannels.find((channel) => channel.count > 5);
  if (bodyMentionCount > 14 || overloadedBodyChannel) {
    errors.push({
      code: 'body_channel_overuse',
      message: `身体描写超过全篇预算（共${bodyMentionCount}处${overloadedBodyChannel ? `，${overloadedBodyChannel.name}${overloadedBodyChannel.count}次` : ''}）`,
      severity: 'high',
      details: bodyChannels.map((channel) => `${channel.name}${channel.count}次`),
      channels: bodyChannels.map(({ name, count }) => ({ name, count })),
    });
  }

  const similes = narrative.match(SIMILE_PATTERN) ?? [];
  if (similes.length > 4) {
    errors.push({
      code: 'simile_overuse',
      message: `比喻词出现${similes.length}次；检查是否重复或不准确，次数本身不判定文学质量`,
      severity: 'high',
      details: similes.slice(0, 10),
    });
  }

  if (countChineseCharacters(narrative) >= NARRATIVE_MIN_LENGTH && !LITERARY_IMAGE_PATTERN.test(narrative)) {
    warnings.push({
      code: 'literary_image_missing',
      message: '未检测到显式比喻；准确的直写同样可以成立，不为通过检查强加比喻',
      severity: 'low',
    });
  }

  // A healthy observer need not acquire a symptom to pass a prose checker.
  // Preserve the stakes requirement: an explicit change of intention can
  // carry it in a calm scene; injury/resource-pressure scenes still need it.
  const healthyObservation = context.sceneCard?.protagonist?.embodiedAnchor?.startsWith('无显著身体负担');
  const judgementStakes = /(?:原本|本来|起初|曾想|打算)[^。！？]{0,100}(?:但|却|不再|现在)|(?:放弃|打消|改变|推翻|收回)[^。！？]{0,30}(?:打算|念头|判断|希望|想法)/u.test(narrative);
  if (countChineseCharacters(narrative) >= NARRATIVE_MIN_LENGTH && !EMBODIED_STAKES_PATTERN.test(narrative)
    && !(healthyObservation && judgementStakes)) {
    warnings.push({
      code: 'embodied_stakes_missing',
      message: '未检测到身体或资源描写；不得为通过检查添加症状或盘点物品',
      severity: 'low',
    });
  }

  const embeddedChoices = narrative.match(EMBEDDED_CHOICE_PATTERN) ?? [];
  if (embeddedChoices.length >= 3 || PAIRED_ROUTE_CHOICE_PATTERN.test(narrative)) {
    errors.push({
      code: 'embedded_choices_in_narrative',
      message: `正文罗列了下一步选项（${embeddedChoices.length}处），选项应由界面单独显示`,
      severity: 'high',
      details: embeddedChoices.slice(0, 6),
    });
  }

  if (LOW_TASTE_INTERNET_SLANG_PATTERN.test(narrative)) {
    errors.push({ code: 'internet_slang_voice', message: '正文混入短视频或网络热梗口吻，破坏小说声线', severity: 'high' });
  }

  const focusEchoes = repeatedFocusTerms(narrative);
  const echoOverflow = focusEchoes.reduce((sum, entry) => sum + Math.max(0, entry.count - 4), 0);
  if (echoOverflow >= 4) {
    errors.push({
      code: 'focal_word_repetition',
      message: `核心名词反复回响：${focusEchoes.slice(0, 4).map((entry) => `${entry.term}${entry.count}次`).join('、')}`,
      severity: 'high',
      details: focusEchoes.slice(0, 6),
    });
  }

  const microLoops = detectMicroActionLoops(narrative, context.actionText);
  if (microLoops.length > 0) {
    errors.push({
      code: 'action_microloop',
      message: `同一微动作被拆到多个段落反复描写：${microLoops.map((entry) => `${entry.family}${entry.total}次/${entry.paragraphCount}段`).join('、')}`,
      severity: 'high',
      details: microLoops,
    });
  }

  const lexicalRepeats = detectDynamicPhraseRepetition(narrative);
  const repeatedPhrases = lexicalRepeats.filter((entry) => entry.repeatedContexts >= 3);
  const lexicalOnly = lexicalRepeats.filter((entry) => entry.repeatedContexts < 3);
  if (lexicalOnly.length) warnings.push({ code: 'lexical_repetition', severity: 'low', category: 'editorial',
    message: '对象名称出现较多，检查是否重复解释；单凭名词次数不能判定动作或内容复读。', details: lexicalOnly });
  if (repeatedPhrases.length > 0) {
    errors.push({
      code: 'dynamic_phrase_repetition',
      message: `正文存在跨段高频短语，说明同一对象或动作未被真正推进：${repeatedPhrases.slice(0, 5).map((entry) => `${entry.phrase}${entry.count}次/${entry.paragraphCount}段`).join('、')}`,
      severity: 'high',
      details: repeatedPhrases,
    });
  }

  if (/Level\s*[^\n]{0,30}(?:当前场景|异常细节|探索方向)|(?:当前场景|异常细节|探索方向|补充视角)\s*$/imu.test(narrative)) {
    errors.push({ code: 'report_heading_in_narrative', message: '百科/报告栏目标题混入小说正文', severity: 'high' });
  }

  if (/(?:体力条|血条|生命值|理智值|耐力值|饱食度)|(?:掉|减|扣|降)了?[\d一二三四五六七八九十]+点/u.test(narrative)) {
    errors.push({ code: 'system_language', message: '系统数值语言混入小说正文', severity: 'high' });
  }

  const measurementCard = context.sceneCard ?? {};
  const measurementFacts = selectWritingEvidence(measurementCard.levelFacts?.allowedFacts ?? [], measurementCard).facts;
  const measurements = unsupportedMeasurements(narrative, measurementFacts);
  if (measurements.length > 4) {
    errors.push({ code: 'over_measurement', message: `无依据的精确测量过多（${measurements.length}处）`, severity: 'high', details: measurements.slice(0, 6) });
  }

  const pseudoMeasurements = narrative.match(
    /重合度|偏差.{0,8}(?:忽略|极小)|错位概率|占比.{0,8}(?:低|高)|轨迹贴合|节点贴合|小半度|精确到|分毫不差/gu,
  ) ?? [];
  if (pseudoMeasurements.length >= 2) {
    errors.push({
      code: 'pseudo_scientific_precision',
      message: `正文用没有仪器依据的伪精密表达代替观察（${pseudoMeasurements.length}处）`,
      severity: 'high',
      details: pseudoMeasurements.slice(0, 8),
    });
  }

  const resolution = context?.sceneCard?.actionResolution;
  const authority = context?.sceneCard?.narrativeActionAuthority
    ?? (resolution ? buildNarrativeActionAuthority(resolution) : null);
  errors.push(...findNarrativeActionViolations(narrative, authority));

  const sentences = narrative.split(/[。！？；\n]+/u).map((sentence) => sentence.trim()).filter(Boolean);
  const longSentences = sentences.filter((sentence) => countChineseCharacters(sentence) > 110);
  if (longSentences.length >= 2) {
    errors.push({ code: 'run_on_sentences', message: `超过110个汉字的失控长句有${longSentences.length}句；拆开因果和观察，不用逗号串成说明书`, severity: 'high', details: longSentences.slice(0, 4) });
  } else if (longSentences.length === 1) {
    warnings.push({ code: 'run_on_sentences', message: '有一处超过110个汉字的长句，建议拆分以恢复阅读节奏', severity: 'medium', details: longSentences });
  }

  const paragraphs = narrative.split(/\n\n+/u).map((paragraph) => paragraph.trim()).filter(Boolean);
  const firstPersonLeads = paragraphs.filter((paragraph) => paragraph.startsWith('我')).length;
  if (paragraphs.length >= 7 && firstPersonLeads > Math.floor(paragraphs.length * 0.4)) {
    errors.push({ code: 'paragraph_first_person_overuse', message: `有${firstPersonLeads}/${paragraphs.length}段机械地以“我”开头`, severity: 'high' });
  }
  const repeatedLeadCount = paragraphs.slice(1).reduce((count, paragraph, index) => {
    const lead = paragraph.replace(/^[“"'（(\s]+/u, '').slice(0, 2);
    const previousLead = paragraphs[index].replace(/^[“"'（(\s]+/u, '').slice(0, 2);
    return count + (lead.length === 2 && lead === previousLead ? 1 : 0);
  }, 0);
  if (repeatedLeadCount >= 2) {
    errors.push({ code: 'paragraph_lead_repetition', message: '多个相邻段落使用相同段首', severity: 'high' });
  }

  const firstPersonCount = narrative.match(/我/gu)?.length ?? 0;
  const firstPersonBudget = Math.max(14, Math.ceil(countChineseCharacters(narrative) / 80));
  if (firstPersonCount > firstPersonBudget) {
    errors.push({
      code: 'first_person_pronoun_overuse',
      message: `第一人称代词出现${firstPersonCount}次，超过${firstPersonBudget}次预算`,
      severity: 'high',
    });
  }

  const hedges = narrative.match(/似乎|仿佛/gu) ?? [];
  if (hedges.length > 2) {
    warnings.push({ code: 'hedge_overuse', message: '“似乎/仿佛”合计超过两次，注意避免模板化', severity: 'low' });
  }
}

/**
 * 验证摘要
 */
function validateSituation(situation, errors, warnings) {
  const text = String(situation || '').trim();
  const chineseCount = countChineseCharacters(text);

  if (META_CONTRACT_PATTERN.test(text)) {
    errors.push({ code: 'situation_meta_leak', message: '摘要混入界面或回合措辞', severity: 'high' });
  }
  if ((text.match(BODY_REASSURANCE_PATTERN) ?? []).length > 0) {
    errors.push({ code: 'situation_body_reassurance', message: '摘要汇报没有伤势或体力负担，正常状态无需证明', severity: 'high' });
  }

  const instructionLeaks = detectNarrativeInstructionLeak(text);
  if (instructionLeaks.length > 0) {
    errors.push({
      code: 'situation_instruction_leak',
      message: '摘要泄漏了系统或编辑指令',
      severity: 'critical',
      details: instructionLeaks.slice(0, 6),
    });
  }

  // 长度检查
  if (chineseCount < SITUATION_MIN_LENGTH) {
    errors.push({
      code: 'situation_too_short',
      message: `situation 只有 ${chineseCount} 字，必须至少 ${SITUATION_MIN_LENGTH} 字`,
      severity: 'medium',
    });
  }

  if (chineseCount > SITUATION_MAX_LENGTH) {
    warnings.push({
      code: 'situation_too_long',
      message: `situation 有 ${chineseCount} 字，建议不超过 ${SITUATION_MAX_LENGTH} 字`,
      severity: 'low',
    });
  }

  // 句子数量检查
  const sentences = splitCompleteSentences(text);
  if (!sentences.complete || sentences.sentences.length !== 3) {
    errors.push({
      code: 'situation_sentence_count',
      message: `situation 必须由恰好 3 个完整句子组成，当前有 ${sentences.sentences.length} 句`,
      severity: 'medium',
    });
  }
}

/**
 * 验证行动选项
 */
function actionFingerprint(value = '') {
  const source = String(value || '')
    .replace(/再次|重新|继续|进一步|刚才|当前|已经|确认|结论|结果|变化|细节|情况/gu, '');
  const strategy = /检查|观察|查看|核对|比对|辨认|测量|验证/u.test(source)
    ? 'observe'
    : /搜索|翻找|搜寻/u.test(source)
      ? 'search'
      : /靠近|接近|走向|前往|移动到/u.test(source)
        ? 'approach'
        : /穿过|进入|前进|沿着?|返回|退回/u.test(source)
          ? 'move'
          : /喝|饮用|吃|食用|治疗|包扎|服用/u.test(source)
            ? 'consume'
            : 'other';
  const target = source
    .replace(/检查|观察|查看|核对|比对|辨认|测量|验证|搜索|翻找|搜寻|靠近|接近|走向|前往|移动到|穿过|进入|前进|沿着?|返回|退回|喝|饮用|吃|食用|治疗|包扎|服用/gu, '')
    .replace(/[的了与和、，,。；：\s]/gu, '');
  return { strategy, target };
}

function repeatsPlayerAction(candidate, playerAction) {
  if (!String(playerAction || '').trim()) return false;
  if (areSemanticallyRepeated(candidate, playerAction)) return true;
  const left = actionFingerprint(candidate);
  const right = actionFingerprint(playerAction);
  if (left.strategy === 'other' || left.strategy !== right.strategy) return false;
  return Boolean(
    left.target.length >= 2
    && right.target.length >= 2
    && (left.target.includes(right.target) || right.target.includes(left.target)),
  );
}

function validateSuggestedActions(actions, errors, warnings, context = {}) {
  if (!Array.isArray(actions)) {
    errors.push({
      code: 'actions_not_array',
      message: 'suggestedActions 必须是数组',
      severity: 'critical',
    });
    return;
  }

  const validActions = actions.filter((a) => String(a || '').trim().length > 0);

  const leakedActions = validActions.filter((action) => detectNarrativeInstructionLeak(action).length > 0);
  if (leakedActions.length > 0) {
    errors.push({
      code: 'action_instruction_leak',
      message: '行动选项泄漏了系统或编辑指令',
      severity: 'critical',
      details: leakedActions.slice(0, 3),
    });
  }

  // 数量检查
  if (validActions.length < ACTIONS_MIN_COUNT) {
    errors.push({
      code: 'actions_too_few',
      message: `suggestedActions 只有 ${validActions.length} 个，必须至少 ${ACTIONS_MIN_COUNT} 个`,
      severity: 'high',
    });
  }

  if (validActions.length > ACTIONS_MAX_COUNT) {
    warnings.push({
      code: 'actions_too_many',
      message: `suggestedActions 有 ${validActions.length} 个，建议不超过 ${ACTIONS_MAX_COUNT} 个`,
      severity: 'low',
    });
  }

  // 检查每个行动的长度
  validActions.forEach((action, index) => {
    const text = String(action).trim();
    const chineseCount = countChineseCharacters(text);

    if (chineseCount < ACTION_MIN_LENGTH) {
      warnings.push({
        code: 'action_too_short',
        message: `行动 ${index + 1} 只有 ${chineseCount} 字，建议至少 ${ACTION_MIN_LENGTH} 字`,
        severity: 'low',
      });
    }

    if (chineseCount > ACTION_MAX_LENGTH) {
      warnings.push({
        code: 'action_too_long',
        message: `行动 ${index + 1} 有 ${chineseCount} 字，建议不超过 ${ACTION_MAX_LENGTH} 字`,
        severity: 'low',
      });
    }
  });

  // 检查行动是否重复
  for (let i = 0; i < validActions.length; i++) {
    for (let j = i + 1; j < validActions.length; j++) {
      if (areSemanticallyRepeated(validActions[i], validActions[j])) {
        errors.push({
          code: 'actions_repeated',
          message: `行动 ${i + 1} 和行动 ${j + 1} 语义重复`,
          severity: 'medium',
        });
      }
    }
  }

  const playerAction = context.actionText || context.sceneCard?.action || '';
  validActions.forEach((action, index) => {
    if (repeatsPlayerAction(action, playerAction)) {
      errors.push({
        code: 'action_repeats_completed',
        message: `行动 ${index + 1} 重复了刚完成的玩家行动`,
        severity: 'medium',
      });
    }
  });
}

/**
 * 验证数值效果
 */
function validateEffects(effects, errors, warnings) {
  if (!effects || typeof effects !== 'object') {
    errors.push({
      code: 'effects_missing',
      message: 'effects 缺失或格式错误',
      severity: 'high',
    });
    return;
  }

  const requiredFields = ['hp', 'sanity', 'energy', 'hydration'];
  const missingFields = [];

  for (const field of requiredFields) {
    if (!(field in effects)) {
      missingFields.push(field);
    } else {
      const value = Number(effects[field]);
      if (!Number.isFinite(value)) {
        errors.push({
          code: 'effect_invalid_value',
          message: `effects.${field} 必须是数字`,
          severity: 'medium',
        });
      } else if (value < -50 || value > 50) {
        warnings.push({
          code: 'effect_out_of_range',
          message: `effects.${field} 为 ${value}，超出合理范围 [-50, 50]`,
          severity: 'low',
        });
      }
    }
  }

  if (missingFields.length > 0) {
    errors.push({
      code: 'effects_incomplete',
      message: `effects 缺少字段：${missingFields.join(', ')}`,
      severity: 'high',
    });
  }
}

/**
 * 检查行动执行（简化版）
 */
function checkActionExecution(narrative, actionText) {
  if (actionText === ENTRY_OBSERVATION_ACTION) {
    const present = currentNarrativeClauses(narrative).join('。');
    return /看见|看清|望向|望着|映入|眼前|视野|视线/u.test(present);
  }
  const narrativeLower = narrative.toLowerCase();
  const actionLower = actionText.toLowerCase();

  // 提取行动中的关键动词和目标
  const verbs = ['检查', '观察', '进入', '穿过', '搜索', '打开', '关闭', '接近', '离开'];
  const targets = ['门', '墙', '地面', '走廊', '房间', '水', '平台', '楼梯', '窗'];

  // 检查是否包含关键动词
  for (const verb of verbs) {
    if (actionLower.includes(verb.toLowerCase()) && narrativeLower.includes(verb.toLowerCase())) {
      return true;
    }
  }

  // 检查是否包含目标物
  for (const target of targets) {
    if (actionLower.includes(target) && narrativeLower.includes(target)) {
      return true;
    }
  }

  // 如果行动和正文有30%以上的字符重叠，认为已执行
  const actionChars = new Set(actionText.split(''));
  const narrativeChars = new Set(narrative.split(''));
  let overlap = 0;
  for (const char of actionChars) {
    if (narrativeChars.has(char)) {
      overlap++;
    }
  }

  return overlap / actionChars.size > 0.3;
}

/**
 * 检测套话密度
 */
function detectClicheDensity(text) {
  const cliches = [
    '不寒而栗',
    '毛骨悚然',
    '空气仿佛凝固',
    '心跳不由自主',
    '一种莫名的恐惧',
    '黑暗中似乎有什么',
    '令人窒息的压迫感',
    '不由自主',
    '莫名',
    '似乎有什么',
  ];

  const foundPhrases = [];
  let totalClicheChars = 0;

  for (const cliche of cliches) {
    const regex = new RegExp(cliche, 'g');
    const matches = text.match(regex);
    if (matches) {
      foundPhrases.push({ phrase: cliche, count: matches.length });
      totalClicheChars += cliche.length * matches.length;
    }
  }

  const totalChars = countChineseCharacters(text);
  const density = totalChars > 0 ? totalClicheChars / totalChars : 0;

  return { density, phrases: foundPhrases };
}

/**
 * 计算质量分数
 */
function calculateQualityScore(errors, warnings) {
  let score = 100;

  for (const error of errors) {
    if (error.severity === 'critical') {
      score -= 30;
    } else if (error.severity === 'high') {
      score -= 20;
    } else if (error.severity === 'medium') {
      score -= 10;
    }
  }

  for (const warning of warnings) {
    if (warning.severity === 'medium') {
      score -= 5;
    } else if (warning.severity === 'low') {
      score -= 2;
    }
  }

  return Math.max(0, score);
}

/**
 * 格式化质量检查结果为可读文本
 */
export function formatSimplifiedQualityReport(result) {
  const lines = [];

  lines.push(`质量分数：${result.score}/100`);

  if (result.errors.length > 0) {
    lines.push('\n错误：');
    result.errors.forEach((err, i) => {
      lines.push(`  ${i + 1}. [${err.code}] ${err.message}`);
    });
  }

  if (result.warnings.length > 0) {
    lines.push('\n警告：');
    result.warnings.forEach((warn, i) => {
      lines.push(`  ${i + 1}. [${warn.code}] ${warn.message}`);
    });
  }

  if (result.valid) {
    lines.push('\n✓ 质量检查通过');
  } else {
    lines.push('\n✗ 质量检查未通过，需要修正');
  }

  return lines.join('\n');
}
