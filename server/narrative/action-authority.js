import { currentNarrativeText } from './memory-marker.js';
import { collectPortableItemMentions } from '../item-grounding.js';
import { findDeniedCapabilityComplementRanges, isWithinDeniedCapabilityComplement } from './assertion-scope.js';
import { activeJourneyWindow, isValidJourneyActionWindow, journeyNodeMention,
  journeyEndpointAlreadyNarrated } from './journey-writing.js';

/** What can happen this turn is distinct from what the player owns. */
export function buildNarrativeActionAuthority(resolution = {}, { inventory, sceneObjects, journeyWindow } = {}) {
  const authorized = resolution.authorized === true;
  if (journeyWindow !== undefined && (!authorized || !['approach', 'traverse', 'search'].includes(resolution.actionKind)
    || !isValidJourneyActionWindow(journeyWindow))) throw Object.assign(new Error('NARRATIVE_JOURNEY_AUTHORITY_INVALID'),
    { code: 'NARRATIVE_JOURNEY_AUTHORITY_INVALID', retryable: false });
  return {
    actionKind: authorized ? resolution.actionKind || '' : '',
    canRelocate: authorized && ['approach', 'traverse', 'search'].includes(resolution.actionKind),
    capabilityIds: authorized ? [...(resolution.capabilityIds ?? [])] : [],
    activeItems: authorized ? [...new Set(Object.values(resolution.resolvedItems ?? {}).filter(Boolean))] : [],
    ...(authorized && Array.isArray(resolution.inventoryChanges) ? {
      receivedItems: [...new Set(resolution.inventoryChanges.filter((change) => change?.type === 'add'
        && typeof change.name === 'string' && change.name.trim() && Number(change.qty ?? 1) > 0)
        .map(({ name }) => name.trim()))],
    } : {}),
    ...(journeyWindow ? { journeyWindow: structuredClone(journeyWindow) } : {}),
    ...(Array.isArray(inventory) ? { inventoryItems: inventory } : {}),
    ...(Array.isArray(sceneObjects) || Array.isArray(inventory) ? { sceneObjects: sceneObjects ?? [] } : {}),
  };
}

// Keep the full inventory on the server for validation, persistence and
// choices. The writer only needs items involved in the selected operation;
// exposing every carried pencil/bottle creates unchosen micro-actions.
export function activeNarrativeItems(card = {}) {
  const authority = card.narrativeActionAuthority;
  if (!authority || !authority.actionKind || !Array.isArray(authority.inventoryItems)) return null;
  return [...new Set((authority.activeItems ?? []).filter((item) => typeof item === 'string' && item.trim()))];
}

export function describeNarrativeActionAuthority(authority) {
  if (!authority) return '';
  const journey = activeJourneyWindow(authority);
  if (journey) return `只叙述本轮已结算的行程：${journey.positions.map(({ aliases }) => aliases[0]).join('→')}；终点以后仍留给玩家选择。`;
  if (authority.actionKind === 'observe') return '开头让视线落到目标；人物身体与位置沿用前情，后文沿视线展开事实与人物理解。';
  const use = ['observe', 'search', 'wait'].includes(authority.actionKind)
    ? authority.actionKind === 'search'
        ? '在当前可达范围搜索，可查看或轻触已有物件；不开关设备、洗浴、清洗或取用库存'
        : '只完成本轮观察'
    : authority.actionKind === 'retrieve'
      ? '只取出已授权库存物品，不开启、不饮用、不消耗，也不操作现场设备'
      : '只完成本次行动涉及的操作';
  return authority.canRelocate ? `${use}；移动只随这一个已发生动作。` : `${use}；只写这一个已发生动作。`;
}

const AMBIENT_TRAVEL = /(?:步入|走入)[^。，！？；]{1,24}|(?:每一次|每次)落步|(?:仍在|正在|继续)(?:行走|前行|走动)/u;
// Chinese aspect/reduplication can assert completed travel without a named
// destination: "一步一步挪着脚" and "走着走着" are movement, not
// ornamental posture. The actor/negation projection below still applies.
const ONGOING_GAIT = /(?:[一二两三四五六七八九十半几\d]+(?:小|大)?步){2}(?:地)?(?:走|跑|挪|迈|踏)|(?:一步步|一小步一小步)(?:地)?(?:走|跑|挪|迈|踏)|(?:走|跑|挪|迈)(?:着)(?:走|跑|挪|迈)(?:着)|(?:挪|迈|拖)(?:着|动)(?:自己的?|我的?)?(?:脚|双脚|步子)|(?:我)?(?:继续|仍|还在|正在)(?:走|跑|挪|迈)(?:着|动|下去)|(?:我)?(?:只|慢慢|缓缓|小心)(?:地)?(?:走|跑|挪|迈)(?:着|动|下去)/u;

// These are action claims, not banned nouns. Existing marks, negations,
// intentions, memories and the movement of light are not player actions.
// Attempting an action is an actual action even when it fails. “试图拉拽”
// must not gain the same exemption as a wish or a counterfactual.
const NON_ACTUAL = /(?:没有|并未|未曾|不曾|没|不会|不能|不敢|不再|无需|不必|不要|别|不(?=退回|退到|走|移动|迈步|前进|推进|靠近|凑|进入|穿过|探脚|扶|撑|贴|搭)|想要|想(?=把|将|拿|取|掏|摸|碰|走|退|靠近|凑|扶|撑|贴|搭|倚|攀)|打算|准备|盼望|只盼|希望|渴望|愿意|恨不得|如果|假如|只要|要是|可以|能够|随时能|还能|差点|险些|曾经|那时|当年|回忆|记得|在心里|默记)/u;
const SIMPLE_DENIAL = /^(?:没有|并未|未曾|不曾|没|不)$/u;
// A bare conditional prediction does not assert contact occurred. This only
// projects occurrence; invented properties/mechanisms remain source-checked.
const PROSPECTIVE_CONTACT = /^(?:摸上去|碰上去|踩上去|踏上去|扶上去|按上去)(?:的(?:触感|脚感|手感|感觉))?(?:也)?(?:能(?:够)?想象|可以想象|会|可能|或许|也许|估计|应该|大概|想必|多半)/u;
// A denial governs the following predicate, not arbitrary later activity or
// an absence inside a noun phrase ("没有窗户的房间"). Preserve the range of
// a few grammatical movement modifiers; no source/level names live here.
const DIRECT_DENIAL_PREFIX = /(?:没有|并未|未曾|不曾|没|不)(?:(?:再|又|继续|曾|能|真的|实际|完全|再次|慢慢|缓缓|轻轻|小心|稍稍|擅自|试着|试图|尝试)(?:地)?|(?:向|往)(?:前|后|左|右))*$/u;
// A hand/body-part can be the grammatical subject of a completed player
// operation, and manner/aspect can follow it. Neither requires an explicit
// “我”. Parse the contact predicate before its object so “了一下” cannot
// backtrack into a fake object. This grammar contains no level/object names.
const CONTACT_LIMB = '(?:双手|手心|手掌|掌心|指尖|指腹|指节|手指|手背|指甲|鞋尖|鞋底|手)';
const CONTACT_MODIFIERS = '(?:(?:下意识|不由自主|不自觉|忍不住|习惯性|本能|轻轻|慢慢|缓缓|小心|试图|试着|尝试|顺手|随手|忽然|忽地|突然|刚刚?|已经|正在|仍在|伸手|探手|抬手|俯身|重新|再次|只是|就|才|又|便|只|也|还|再|正|已|轻)(?:地)?){0,6}';
const CONTACT_PREFIX = `(?:我(?:的)?|自己(?:的)?)?${CONTACT_MODIFIERS}(?:(?:用|以)?${CONTACT_LIMB}${CONTACT_MODIFIERS})?`;
const CONTACT_COUNT = '(?:[一二两三四五六七八九十半几数\\d]+)?下';
const CONTACT_VERB = `(?:[抠撬](?!棍)(?:了(?:[抠撬]|${CONTACT_COUNT})?|一[抠撬]|${CONTACT_COUNT}|着|紧|住|进|出|掉|开|下(?:来|去)?|松|动)?|按(?:了(?:按|${CONTACT_COUNT})?|一按|${CONTACT_COUNT}|压|住|在|着|上(?:去|来)?|下)(?:了)?)`;
const MANUAL_DIRECT = new RegExp(`^${CONTACT_PREFIX}(${CONTACT_VERB})`, 'u');
const MANUAL_HELD_STILL = new RegExp(`^${CONTACT_PREFIX}按住不动$`, 'u');
const MANUAL_LIMB_PLACEMENT = new RegExp(`^${CONTACT_PREFIX}(?:把|将)(?:我的|自己(?:的)?)?${CONTACT_LIMB}${CONTACT_MODIFIERS}(按在|按到|按住)`, 'u');
const MANUAL_DISPOSAL = new RegExp(`^${CONTACT_PREFIX}(?:把|将)([^，。！？；]{1,30}?)${CONTACT_MODIFIERS}(${CONTACT_VERB})(?=$|了$|才|就|然后|随后|接着|而|再|又|没有|没)`, 'u');
const MANUAL_LIMB_SUBJECT = new RegExp(`^(?:我的|我|自己(?:的)?)?${CONTACT_LIMB}${CONTACT_MODIFIERS}${CONTACT_VERB}`, 'u');
const MANUAL_HYPOTHETICAL_FRAME = /^(?:我)?(?:也|便|只|只是|原本|本来|下意识|又)*(?:如果|假如|假设|倘若|要是|只要|设想|想象|假想|幻想|仿佛)/u;
const MANUAL_PREDICTION = new RegExp(`^${CONTACT_PREFIX}(?:[抠撬](?!棍)(?:${CONTACT_COUNT}|进|开|下来)?|按(?:${CONTACT_COUNT}|上(?:去|来)?|下|在|住|压)?)(?!了|着)[^，。！？；]{0,24}?(?:也许|或许|可能|应该|大概|想必|多半|会(?!了)|能否|能不能)`, 'u');
const ACTIVITY_START = `(?:${CONTACT_PREFIX}${CONTACT_VERB}|(?:我)?(?:(?:又|再|便|下意识|伸手|探手|抬手|试着|试图|尝试|轻轻|慢慢|缓缓)(?:地)?)*(?:向前|往前|向后|往后)?(?:走|跑|挪|迈|踏|退|移|进入|穿过|靠近|凑近|拿起|捡起|取出|拿出|掏出|摸|碰|触摸|触碰|按下|按住|打开|推开|拉开|合上|关上|启动|开启|拧开|扶|撑|拍|敲|写|划|把|将|扔|丢|抛|投|放下|蹲下|站起|弯腰|捧起|掬起|舀起|捞起|(?:伸手|探手|抬手)去(?:捧|掬|舀|捞|接|抓|拿)))`;
const ASSERTED_DOUBLE_DENIAL = new RegExp(`^(我)?(?:也|其实|本来|原本)?(?:(?:并不是|不是|并非)(?:没有|未曾|不曾|没)|(?:并没有|没有)(?:不|没(?:有)?))(?=${ACTIVITY_START})`, 'u');
const NOMINAL_DOUBLE_DENIAL = /^(?:我)?(?:也|其实|本来|原本)?(?:并不是|不是|并非)(?:没有|未曾|不曾|没)[^，。！？；]{1,40}的(?:可能|打算|念头|意愿|想法|余地|勇气)$/u;
const OTHER_SUBJECT = /^(?:灯光|光柱|光线|光斑|视线|目光|声音|风声|(?:夜|冷|寒|暖|热|阵)?风|雨水|雨滴|水滴|雪花|影子|条形码|空气|水流|凉意|寒意|暖意|冷意|热意|冷气|热气|室内温度|室外温度|环境温度|气温|室温|温度|云絮|云层|云朵|他|她|它|他们|她们|它们|那人|对方|怪物|实体|店员|守卫)/u;
const QUALIFIED_AMBIENT_SUBJECT = /^[\p{Script=Han}\d.℃°+\-]{1,14}(?:的|上的|下的)(?:影子|树影|阴影|光线|光斑|白光|叶子|树叶|枝条|水滴|雨滴|雪花|凉意|寒意|暖意|冷意|热意|室内温度|室外温度|环境温度|气温|室温|温度|凉)(?:[^，。！？；]{0,12})/u;
// Inverted perception has an explicit non-player subject after “的是”.
// Match the whole clause so an appended actual action cannot hide behind it.
const INVERTED_SOUND_SUBJECT = /^(?:最先|首先)?(?:钻进|传进|传入|进入)(?:我的|我)?(?:耳朵|耳中|耳里|耳内)的是(?:(?:持续|细微|低沉|尖锐|嘈杂|机械|阵阵|一种|一阵|一丝|的))*(?:声音|声响|蜂鸣|嗡鸣|蜂鸣声|嗡鸣声)$/u;
const AMBIENT_WATER_SUBJECT = /^(?:河|海|溪|湖|池)水(?=沿|贴|从|向|流|涌|漫|穿|绕|钻|进入|走|轻|缓|静|仍|依旧)/u;
const NAMED_SOUND_STATE = /^(?:(?:这|那)(?:阵|股|种)?|一阵)?(?:嗡鸣(?:声)?|蜂鸣(?:声)?|声响)(?:很|非常|仍然|仍|依旧|并不|不|有些|格外|稍稍|显得|听起来)*(?:轻|低|低沉|刺耳|细弱|清晰|绵长|响亮)$/u;
const EAR_SOUND_CONTINUATION = /^(?:(?:又|仍|还|慢慢|轻轻|稳稳|缓缓|渐渐)(?:地)?)*(?:钻进|传进|传入|进入|落进)(?:了)?(?:我的|我)?(?:耳朵|耳中|耳里|耳内)(?:了)?$/u;
function presentsAmbientSound(clause) {
  const match = clause.match(/^(?:耳畔|耳边|耳中)(?:先|又|正|忽然|突然|渐渐|慢慢|依旧|仍然|仍)?(?:响起|响着|传来|有|尽是)([^，。！？；]{1,28}(?:声音|声响|嗡鸣|蜂鸣|鸣声|响声))/u);
  // A sound presentation owns its following comma clauses, not an embedded
  // completed player action or an actual operation after a conjunction.
  return Boolean(match && match[0] === clause && !/我|自己|走进|走到|按下|拿起|摸到/u.test(match[1]));
}
const WRITING = /(?:在|往)[^，。！？；]{0,16}(?:笔记本|纸面|纸上|本子|墙面|墙上|地面)[^，。！？；]{0,8}(?:写|画|划|刻)|(?:用|拿|握着)[^，。！？；]{0,12}(?:笔|粉笔|炭条)[^，。！？；]{0,12}(?:写|画|划)|(?:写下|画下|刻下|做了?记号|留下标记)[^，。！？；]{1,24}|划出(?:一道|一条|几道|几条)?(?:线|痕|划痕|记号|标记)/u;
const IMPLIED_WRITING = /(?:划过|滑过|划动|摩擦)[^，。！？；]{0,4}(?:纸面|纸上|纸页|本子|笔记本)/u;
function isImpliedWriting(clause) {
  return /笔尖|笔锋|笔头|铅笔|钢笔|粉笔/u.test(clause) && IMPLIED_WRITING.test(clause);
}
const PICKUP = /^(?:我)?(?:(?:伸手|弯腰|顺手|重新|又|便|试着|试图|尝试)|从[^，。！？；]{1,12})*(?:拿起|捡起|拾起|拾取|取出|拿出|掏出|抽出)[^，。！？；]{1,32}|^(?:我)?(?:伸手|抬手)?把[^，。！？；]{1,18}(?:摘下|拿下|拿起|取下|拿在手里|拿在手中|握在手里|握在手中)/u;
const PLACEMENT = /^(?:我)?(?:又|便|只是|只)?(?:把|将)[^，。！？；]{1,24}(?:放在|放到|搁在|摆在|并排放|摊在)|^(?:我)?(?:又|便)?(?:放下|搁下|摆出)[^，。！？；]{1,24}/u;
const THROW = /^(?:我)?(?:即便我|刚才我|又|便|试着|试图|重新)?(?:往[^，。！？；]{0,8})?(?:丢|扔|抛|投)[^，。！？；]{1,24}|(?:往|朝|向)[^，。！？；]{1,14}(?:丢|扔|抛|投)(?:出|进|入|去|了)?(?:[。！？；]|$)/u;
const OBSERVATION_OR_MOVEMENT = new Set(['observe', 'search', 'wait', 'approach', 'traverse', 'retrieve']);
// An owned portable light still needs authorization to be turned on. An
// ambient/sensor light, an already-lit beam or a hypothetical test does not.
const PORTABLE_LIGHT_ON = /^(?:(?:我手里|我手中|手里|手中|我)(?:的)?)?(?:手电(?:筒)?|电筒|头灯|提灯)(?:(?:射出|发出)的|的)?(?:光束|光柱|光线)?(?:突然|忽然|随即|终于|这才|刚刚|刚|又|才|便|就){0,5}(?:亮起|亮了(?:起来)?|被我(?:打开|点亮)|(?:打开|点亮)了)/u;
const DIRECT_LIGHT_USE = /^(?:我)?(?:试着|试图|尝试|又|便|重新){0,4}(?:(?:打开|点亮|开)(?:了)?(?:手电(?:筒)?|电筒|头灯|提灯)|(?:把|将)(?:手电(?:筒)?|电筒|头灯|提灯)(?:又|重新)?(?:打开|点亮))/u;
const DIRECT_NETWORK_USE = /^(?:我)?(?:又|便|试着|试图|尝试|已经|终于|成功|重新){0,4}(?:(?:在|用)(?:手机|平板|终端|设备)(?:上)?)?(?:连(?:接|上|了?(?:一|两|几)?下)|接入|测试)(?:了)?(?:网络|无线网|Wi-?Fi|无线信号)/iu;
const IMAGINED_NETWORK_ATTEMPT = /(?:试着|试图|尝试)在(?:意识|脑海|心)里(?:连了?(?:一|两|几)?下|连接)(?:网络|无线网|Wi-?Fi)[，,]$/iu;
const ASSERTED_NETWORK_RESULT = /^(?:(?:无线|网路|网络|Wi-?Fi)(?:的)?)?信号(?:依旧|还是|又|这才)?(?:微弱|弱得|断续|断断续续|突然中断|时有时无|只剩(?:一|两|三|几)格)/iu;
const OPEN_CLOSE = /^(?:我)?(?:又|便|随后|于是|重新|伸手|抬手|顺手|慢慢)*(?:推开|拉开|打开|合上|关上|关闭)[^，。！？；]{0,18}(?:门|窗|箱|柜|盖|瓶)[^，。！？；]{0,18}/u;
const DEVICE_OPERATION = /^(?:我)?(?:又|便|只是|只|伸手|抬手|试着|试过|重新)*(?:点开|点击|按下|按了|启动|开启|操作|拨动|拨弄)[^，。！？；]{1,20}|^(?:我)?(?:又|便|只是|只|试着|重新)*(?:(?:把|将)[^，。！？；]{0,12})?(?:扫描器|扫描口|扫描枪)(?:转向|对准)|^(?:我)?(?:又|便|试着|重新)*扫(?:向|了)[^，。！？；]{1,18}/u;
const DEVICE_CONTACT = /^(?:我)?(?:又|便|只|伸手|抬手|试着|重新|用[^，。！？；]{1,8})*(?:触摸|触碰|摸|敲击|敲了敲|敲敲|拍了拍|拍打)[^，。！？；]{1,24}/u;
const DELIBERATE_CONTACT = /^(?:我)?(?:又|便|只|伸手|抬手|俯身|试着|重新)*(?:用[^，。！？；]{1,10})?(?:指尖|指腹|指节|手指|手掌|掌心|手背|鞋尖|鞋底)?(?:轻轻?|虚虚)?(?:(?:向下|往下)?(?:触摸|触碰|摸|摸到|抚|抚过|敲|敲击|敲了敲|敲敲|扣|拍了拍|拍打|按|按压|蹭|摩擦|碾|探进|伸进|搭着|搭在|贴在))[^，。！？；]{1,30}|^(?:我)?(?:把|将)(?:手|手掌|掌心|指尖|脚|鞋底|鞋尖)[^，。！？；]{0,8}(?:贴在|按在|搭在)[^，。！？；]{1,24}|^(?:我)?(?:沿|顺着)[^，。！？；]{1,14}(?:抚|摸|摩擦)[^，。！？；]{0,20}|^(?:我)?(?:抬手|伸手|用手)[^，。！？；]{0,12}(?:试(?:了下|一试)?间距|比量|比划)[^，。！？；]{0,18}/u;
// Orientation in the same place is state-neutral. It grants no new source
// facts or viewpoints; crouching/leaning/reaching still changes access, and
// walking around/behind an object is checked separately as relocation.
const UNCHOSEN_POSTURE = /^(?:随后|于是)?(?:我)?(?:又|便|只|偏|须|得|需要|重新|慢慢)?(?:站起身|起身|蹲下|蹲低|蹲在|跪下|跪在|弯腰|俯下身|俯身贴近|探出身|探出头|伏下|趴下|贴着[^，。！？；]{0,12}(?:边缘|地面|墙面)|靠在|靠住)[^，。！？；]{0,30}/u;
const IMPLIED_APPROACH = /^(?:我)?(?:又|便|慢慢)?贴近(?:这些|那些|眼前的|近旁的)?(?:空间|房间|墙面|水池|走道|通道|边缘)/u;
// A proximal complement already changes access even when no destination or
// number of steps is named. Keep it in the actor/modal projection as well,
// so a later 不敢 cannot erase an already completed approach.
const CLOSE_APPROACH = /^(?:我)?(?:(?:又|便|随后|于是|慢慢|缓缓|小心)(?:地)?)*(?:凑近|凑上前)(?!的)[^，。！？；]{0,24}/u;
const OBJECT_MANIPULATION = /^(?:我)?(?:又|便|伸手|抬手|重新)*(?:把|将)[^，。！？；]{1,24}(?:翻到|翻过|翻转|倒转|转动|拆开|翻开)/u;
const MECHANICAL_ADJUSTMENT = /^(?:我)?(?:甚至|我|又|便|还|试着|试图|尝试|顺手|去|用[^，。！？；]{1,8})*(?:卸下|拆下|拆卸|拆开|撬开|撬下|拧开|旋开|拧松|拧紧|旋动|扭开|扭动)[^，。！？；]{1,30}|^(?:水龙头|阀门|旋钮|扳手|手柄)(?:被我)?(?:松了|转了|旋了|拧了)[^，。！？；]{0,12}圈/u;
const PERSONAL_HYGIENE = /^(?:我)?(?:又|便|随后|于是|顺手|重新)*(?:洗了?澡|开始洗澡|开始沐浴|开始洗浴|换了?衣服|清洗了?衣物)[^，。！？；]{0,24}/u;
const ATTEMPTED_CONTACT = /^(?:我)?(?:又|便|伸手|抬手|试图|试着|尝试|重新)*(?:拉拽|拉扯|推着|推了|推一推|拖动|踢了|拽住)[^，。！？；]{1,24}/u;
// A failed reach to cup/grab an object is still an actual operation, unlike
// thinking about reaching. Require an explicit purpose or completed grasp,
// not a generic hand gesture, a source rule or a new per-level noun list.
const TARGETED_REACH = /^(?:我)?(?:(?:又|便|只|试着|试图|尝试|顺手|重新|下意识|轻轻)(?:地)?){0,5}(?:(?:伸手|探手|抬手)(?:过去|去|想|要)?(?:捧|掬|舀|捞|接|抓|托|拿)(?![起住了到]?(?:我的|自己(?:的)?)?(?:脸颊?|下巴)$)(?:起|住|了|到)?|(?:捧|掬|舀|捞)(?:起|住|了))(?!着|下来|过往|回忆|念头)[^，。！？；]{1,32}/u;
const DIRECT_HAND_CONTACT = /^(?:我)?(?:又|便|试图|试着|尝试|伸手|抬手|重新)*(?:拨了?拨|拨了(?:两|几|一)?下|拨动|搅动)[^，。！？；]{1,24}|^(?:我的|我)?(?:手|双手|手心|手掌|掌心|手指|指尖|指腹)(?:刚|刚刚|已|已经|又)?(?:碰上|碰到|触到|按住|按在|按上(?:去|来|了)?|搭上(?:去|来|了)?|摸到|贴在|贴着|贴上(?:去|来|了)?|抠紧|抠着|抠住)[^，。！？；]{0,24}/u;
const SUPPORT_CONTACT = /^(?:我)?(?:又|便|只|只是|伸手|抬手|试着|试图|尝试|重新)*(?:用[^，。！？；]{1,8})?(?:扶(?:着|住|了|上)|撑(?:着|住|在)|倚(?:着|在)|攀(?:住|着))[^，。！？；]{1,30}/u;
const SELF_BODY_SUBJECT = /^(?:我的|我|自己(?:的)?)?(?:双手|手心|手掌|掌心|手指|指尖|指腹|手)(?:刚|刚刚|已|已经|又)?(?:扶|撑|贴|按|搭|碰|触|摸|抠)/u;
const PRIVATE_BODY_PART = '(?:膝盖|膝头|胸口|肩膀|手腕|手背|手心|掌心|胳膊|手臂|小臂|额头|胃(?:部)?|腹部|肚子|肚皮|鼻尖|脸颊|下巴|太阳穴|脚踝|脚趾|小腿|衣角|衣服|衣领|口袋|衣袋)';
const OWN_BODY_TARGET = `(?:我的|自己(?:的)?)?${PRIVATE_BODY_PART}(?:上|处)?`;
const SETTLE_BREATH = '(?:(?:缓(?:了缓|一缓)|平复(?:了)?|放缓(?:了)?|稳住(?:了)?|调匀(?:了)?)(?:自己(?:的)?|我的)?(?:起伏的|急促的|紊乱的)?(?:呼吸|气息)|喘(?:了|一)口气)?';
// An explicitly stationary, momentary suffix is still a private gesture;
// don't grant the same exception to walking, leaning on scenery, or to a
// subsequent action joined without punctuation.
const SETTLE_IN_PLACE = '(?:(?:在原地|就地)(?:站(?:立)?了|停(?:留)?了|顿了)(?:一下|一小会儿|一会儿|片刻|几秒(?:钟)?|[一二两三四五六七八九十0-9]{1,2}秒(?:钟)?))?';
const BODY_GESTURE_END = '(?=$|然后|随后|接着|于是|而是|而|又|再|并且|同时|已经|才|就|便)';
const OWN_BODY_GESTURE = new RegExp(`^${CONTACT_PREFIX}(?:(?:把|将)(?:我的?|自己(?:的)?)?${CONTACT_LIMB})?(?:扶(?:了扶|着|住|了|上)|撑(?:了撑|着|住|在)|贴(?:在|上)|按(?:了按|了|在|着|住|上|下|压)?|摸(?:了摸|了|着)?|揉(?:了揉|了|着)?|拂(?:过|了拂)|划(?:过|了)|搭(?:在|着|上)|倚(?:着|在))${OWN_BODY_TARGET}${SETTLE_BREATH}${SETTLE_IN_PLACE}${BODY_GESTURE_END}`, 'u');
const MANUAL_OWN_BODY_TARGET = new RegExp(`^${OWN_BODY_TARGET}${SETTLE_BREATH}${SETTLE_IN_PLACE}${BODY_GESTURE_END}`, 'u');
const PROBING_LIMB = /^(?:我)?(?:又|便|只|只是|试着|重新)*(?:(?:把|将)(?:手|双手|手指|脚|双脚)[^，。！？；]{0,6}(?:探出|探入|伸进|伸入|探进)|(?:探脚|伸脚)[^，。！？；]{0,24})/u;
// Disposal (把/将) changes Chinese word order, not action authority. Match
// the completed tactile predicate instead of requiring a named body part.
// “把路线摸清” is understanding, not contact; “想把…摸一下” stays a wish.
const DISPOSAL_CONTACT = /^(?:我)?(?:又|便|只|只是|试着|重新|伸手|抬手)*(?:把|将)(?!(?:目光|视线|注意力|念头|问题|麻烦))[^，。！？；]{1,24}(?:触摸|触碰|摸(?:了|一|过|到)|碰(?:了|一|过|到)|敲(?:了|一)|拍(?:了|一)|擦(?:了|一))[^，。！？；]{0,18}/u;
const RELOCATION = /(?:走到|走回|走进|走出|跑进|跑到|退回|退到|来到|抵达|踏入|踏上|登上|进入|钻进|穿过|越过|绕到)[^，。！？；]{0,18}(?:走廊|过道|通道|门|楼梯|台阶|桥面|栈桥|街|道路|房间|区域|空间|内部|侧面|另一侧|尽头|拐角|出口|入口|原处|来处)|(?:踩上去|踏上去)|(?:挪了|走了|迈了|退后|后退|前移)\s*(?:了)?[一二两三四五六七八九十几\d]+\s*步/u;
const HELD_REFERENCE = /(?:手里|手中|手心|掌心|掌中)(?:(?:的)?(?:这|那)[一二两\d]?(?:台|把|只|个|件|支)|的|握着|攥着)/u;
const NPC = '(?:收银员|店员|守卫|居民|路人|流浪者|游客|旅客|同行者|同伴|工人|队员|那人|对方|男人|女人|孩子|怪物|实体|他们|她们|它们|他|她|它)';
const NPC_SUBJECT = new RegExp(`^(?:那个|一名|一个)?${NPC}`, 'u');
const LOCATED_NPC_SUBJECT = new RegExp(`^(?!我)[^，。！？；]{1,16}(?:前|后|旁|边)(?:的)?${NPC}`, 'u');
const NPC_HOLDER = new RegExp(`${NPC}(?:的)?$`, 'u');
const OBSERVED_NPC = new RegExp(`(?:看见|看到|望见|目送|注意到)(?:(?:这|那|一|某)(?:名|位|个))?${NPC}`, 'u');
const REPORTED_SUBJECT = /^(?:旧例|旧案例|旧记录|传闻|据说|据称|有人|某(?:个)?流浪者|数名流浪者|两名流浪者|另一人)/u;
const CURRENT_TIME_PREFIX = /^(?:(?:现在|如今|此刻|眼下|目前|当前|这时|这会儿)(?!的)[\s，,]*)+/u;
const CURRENT_TIME_AFTER_SELF = /^(我)(?:(?:现在|如今|此刻|眼下|目前|当前|这时|这会儿)(?:正在|已经|正|就|才|也|已)?\s*)+/u;
const CURRENT_TIME_AFTER_LIMB = /^((?:我的|我|自己(?:的)?)?(?:双手|手心|手掌|掌心|手指|指尖|指腹|手))(?:(?:现在|如今|此刻|眼下|目前|当前)(?:正在|已经|正|就|才|也|已)?\s*)+/u;

// These forms omit their object or embed the limb subject in a resultative
// clause. They need an actual, same-paragraph carrier below; an arbitrary
// “上面” is never resolved to a wall merely because a wall exists in the lore.
const CONTEXTUAL_CONTACT = /^(?:我(?:的)?)?(?:(?:又|便|只|只是|随后|伸手|抬手|试图|试着|尝试|重新|用)(?:地)?)*(?:指尖|指腹|手指|手掌|掌心|手背|手)?(?:轻轻(?:地)?)?(?:(?:往|朝|向)(?:那|这)?(?:上面|上边|那里|这里|它|表面|其上)(?:轻轻(?:地)?)?)?(?:按(?:了按|了一下|上去|上面)|拂(?:过|了拂)|划(?:过去|过来|过))[^，。！？；]{0,30}$/u;
const EMBEDDED_LIMB_CONTACT = /^(?!我|他|她|它)[^，。！？；]{1,16}?(?:得|到)((?:我的|我)?(?:指尖|指腹|手指|手掌|掌心|手背|手)(?:刚刚|刚|已经|已)(?:碰上(?:去)?|碰到|触到|贴上(?:去)?|按上(?:去)?)[^，。！？；]{0,24})/u;
const PRIVATE_BODY_TARGET = /(?:膝盖|膝头|胸口|肩膀|手腕|手背|胳膊|手臂|小臂|额头|胃部|腹部|肚子|肚皮|鼻尖|脸颊|太阳穴|衣角|衣服|衣领|口袋|衣袋)/gu;
function manualContact(clause) {
  const direct = clause.match(MANUAL_DIRECT) || clause.match(MANUAL_LIMB_PLACEMENT);
  const disposal = direct ? null : clause.match(MANUAL_DISPOSAL);
  const match = direct || disposal;
  if (!match) return null;
  const predicate = match[direct ? 1 : 2];
  const target = (direct ? clause.slice(match[0].length) : match[1]).trim();
  // Word-picking and a bare hand movement are not physical object contact.
  if (!target || /^(?:不动|上去|下来|了)$|字眼$/u.test(target)) return null;
  const forceful = /^撬|^抠(?:出|开|下|掉|松|动)/u.test(predicate);
  const actuation = /^按(?!在|到|住|着|上)/u.test(predicate)
    && /(?:开关|按钮|按键|键位|键盘|门铃|控制键|操纵杆|拨杆|触控屏|触摸屏|阀门|旋钮)(?:了|上|处)?$/u.test(target);
  return { match, target, direct: Boolean(direct), forceful, actuation };
}
function ownBodyContactMatch(clause) {
  const legacy = clause.match(OWN_BODY_GESTURE)?.[0];
  if (legacy) return legacy;
  const contact = manualContact(clause);
  if (!contact || contact.forceful) return null;
  const target = contact.target.match(MANUAL_OWN_BODY_TARGET)?.[0];
  if (!target) return null;
  return contact.direct ? contact.match[0] + target : contact.target === target ? contact.match[0] : null;
}
function documentedManualTarget(target, context, sceneObjects) {
  if (/^(?:它|那里|这里|上面|其上)(?:了)?$/u.test(target)) return Boolean(contactCarrier(context, sceneObjects));
  // Match the object head, not an unrelated documented landmark in its
  // modifier: 瓷砖上的陌生暗扣 is not the documented 瓷砖 itself.
  const objectHead = target.replace(/(?:表面|边缘|一侧|缝隙|上|处){0,2}(?:了)?$/u, '');
  return (sceneObjects ?? []).some(name => typeof name === 'string' && name.length >= 2
    && (target.endsWith(name) || objectHead.endsWith(name)));
}
function prospectiveContact(clause) {
  // Only a prediction without completed aspect is non-actual: a later
  // fear or guess cannot erase an earlier press/pick in the same clause.
  const matched = clause.match(MANUAL_PREDICTION)?.[0];
  return PROSPECTIVE_CONTACT.test(clause) || Boolean(matched
    && !/已经|刚刚?|正在|亲手|试(?:了|过)|[抠撬按](?:了|着)|按压了/u.test(matched));
}
function contextualContactMatch(clause) {
  const direct = clause.match(CONTEXTUAL_CONTACT);
  if (direct) return direct;
  const embedded = clause.match(EMBEDDED_LIMB_CONTACT);
  if (!embedded) return null;
  if (/(?:如果|假如|假设|仿佛|也许|或许|可能|想象|假想)/u.test(embedded[0].slice(0, embedded[0].indexOf(embedded[1])))) return null;
  // Modal/denial scope applies at the actual limb predicate, not at the
  // beginning of “材质…得/到…”. This is a projection, not a prose edit.
  return Object.assign([embedded[1]], { index: embedded.index + embedded[0].indexOf(embedded[1]) });
}
function contactCarrier(context, sceneObjects) {
  let nearest = null;
  for (const name of sceneObjects ?? []) {
    if (typeof name !== 'string' || name.length < 2 || /^(?:房间|空间|环境|周围)$/u.test(name)) continue;
    const index = context.lastIndexOf(name);
    if (index >= 0 && (!nearest || index > nearest.index)) nearest = { kind: 'scene', name, index };
  }
  // A nearer private body/clothing referent prevents a previous wall mention
  // from claiming an ambiguous subsequent gesture. It grants no scene fact.
  for (const match of context.matchAll(PRIVATE_BODY_TARGET)) {
    if (!nearest || match.index > nearest.index) nearest = { kind: 'body', index: match.index };
  }
  return nearest?.kind === 'scene' ? nearest : null;
}
function contextualContactCarrier(clause, context, sceneObjects) {
  const contact = contextualContactMatch(clause);
  if (!contact) return null;
  const predicate = contact[0].match(/(?:按了按|按了一下|按上去|按上面|拂了拂|拂过|划过去|划过来|划过|碰上去|碰上|碰到|触到|贴上去|贴上|按上)([^，。！？；]*)$/u);
  if (!predicate) return null;
  const object = predicate[1].trim();
  // An explicit current object wins over the old paragraph context. In
  // particular, wiping air or one's own forehead is not touching the wall.
  // Unknown explicit objects remain unknown; the source gate still owns
  // their existence. This helper does not invent an identity for them.
  if (object && !/^(?:它|那里|这里|上面|其上)(?=$|便|就|只|时|后)|^(?:只|便|就)(?=留|传|缩|散|感)/u.test(object)) {
    return contactCarrier(object, sceneObjects);
  }
  // Only an omitted/deictic object can inherit the prior carrier. Do not
  // inspect the current limb subject as though it were a body-part object:
  // "手背刚碰上去" has hand-back as actor, not the contact destination.
  return contactCarrier(context, sceneObjects);
}

// Time adverbs change neither actor nor authority. Normalize only this
// grammatical prefix for matching, then restore the literal authored clause
// in reported errors. Negations, intentions and other actors stay intact.
export function normalizeNarrativeActionClause(value = '') {
  const clause = String(value).replace(CURRENT_TIME_PREFIX, '')
    .replace(/^(?:而|随后|于是)(?=我)/u, '')
    .replace(new RegExp(`^(?:然后|随后|接着|于是)(?=${ACTIVITY_START})`, 'u'), '')
    .replace(/^(?:现在|如今|此刻|眼下)的我/u, '我')
    .replace(CURRENT_TIME_AFTER_SELF, '$1').replace(CURRENT_TIME_AFTER_LIMB, '$1');
    // This is a predicate projection for checks, never an edit to the story.
    // "不是没走" asserts walking; "不是没想走" still only discusses intent.
  return NOMINAL_DOUBLE_DENIAL.test(clause) ? clause : clause.replace(ASSERTED_DOUBLE_DENIAL, '$1');
}

function directlyDeniedAt(clause, index) {
  const prefix = clause.slice(0, index);
  const denial = prefix.match(DIRECT_DENIAL_PREFIX);
  if (!denial) return false;
  return !/(?:并不是|不是|并非)(?:真的|实际)?$/u.test(prefix.slice(0, denial.index));
}

function actionMatches(clause, patterns) {
  return patterns.flatMap(pattern => [...clause.matchAll(new RegExp(pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))]);
}

// A habitual verb directly modifying a noun (「平时下班穿过的街区」)
// describes the referent, not movement in this turn. Mask only that modifier,
// preserving indices and preventing a greedy travel match from hiding a later
// actual verb in the same clause. The head noun can still be the destination
// of an independent verb: 「我穿过平时下班穿过的街区」.
const HABITUAL_TRAVEL_MODIFIER = /(?:平时|平日里?|往日里?|往常|以往|以前|平素|日常|每天|每次)(?:下班|上班|通勤|放学|回家|出门|散步|早晨|傍晚)?(?:时|后)?也?(?:都会|总会|会|都|常常|经常|惯常|总是|常)?(?:穿过|经过|走过|路过|走进|走到|走向|去过|越过|踏过|绕过|进入|来到)的(?=\p{Script=Han})/gu;

function firstActualMovement(clause, patterns) {
  const current = clause.replace(HABITUAL_TRAVEL_MODIFIER, modifier => ' '.repeat(modifier.length));
  const matches = actionMatches(current, patterns);
  if (current !== clause) {
    for (const match of matches) match[0] = clause.slice(match.index, match.index + match[0].length);
  }
  return matches.find(match => !directlyDeniedAt(clause, match.index)
    // "物件并未跟着我来到这里" denies its arrival, not another move
    // by the narrator. Limit the exception to this arrival complement.
    && !(/(?:没有|并未|未曾|不曾|没(?:有)?(?:一(?:件|样|个)|任何东西)?)\s*(?:跟着|随着|随同|随)我$/u.test(clause.slice(0, match.index))
      && /^来到(?:这里|这儿|此处)$/u.test(clause.slice(match.index)))
    // “山丘的走向蜿蜒” predicates an orientation, not travel. A real
    // “我走向蜿蜒的河流” or “沿着走向前进” remains an occurrence.
    && !(/的$/u.test(clause.slice(0, match.index))
      && (/^走向(?:与|和|大致|总体|基本|依旧|仍|蜿蜒|弯曲|曲折|笔直|一致|相同|不同|是|为)/u.test(match[0])
        || /^走向(?:算不上|说不上|不算)(?:诡异|怪异|奇怪|反常)$/u.test(clause.slice(match.index))))
    && !isWithinDeniedCapabilityComplement(clause, match.index, match.index + match[0].length)) || null;
}

// 没走几步就… limits the distance of an asserted event; it is not the
// complete denial 一步也没走. Demand a local consequence, not a speculative
// result or a bare “没走几步”. Match from the quantifier's 没, leaving the
// ordinary predicate-denial logic untouched for other actions.
const SHORT_TRAVEL_HEAD = /^(?:我)?(?:又|才|只|刚刚?|便)?没(?:有)?(?:(?:向|往)(?:前|后|左|右))?(?:走|迈|挪|动|跑|退)(?:了)?(?:(?:几|两三|三两|[二两三四五六七八九十]+|[2-9]\d?)(?:小|大)?步|多远)(?=$|就|便)/u;
const SHORT_TRAVEL_NON_ACTUAL_RESULT = /如果|假如|要是|设想|想象|也许|或许|可能|大概|未必|应该|预计|想必/u;
const SHORT_TRAVEL_NON_ACTUAL_FRAME = /^(?:我)?(?:只是|原本|本来|下意识)?(?:如果|假如|假设|要是|只要|设想|想象|假想|幻想|以为|仿佛|也许|或许|可能|猜想|猜测)/u;
const SHORT_TRAVEL_QUOTE_PAIRS = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"']]);
const SHORT_TRAVEL_COMPLETED_RESULT = /^([\p{Script=Han}]{1,12}?)(?:就|便)?(?:沾了|沾上|洇出|洇湿|弄湿|磨破|湿了|蹭上|挂上)[^，。！？；]{0,28}$/u;
function advanceShortTravelQuoteScope(text, stack) {
  let escaped = false;
  for (const char of text) {
    if (escaped) { escaped = false; continue; }
    if (char === '\\') { escaped = true; continue; }
    if (stack.length && char === stack.at(-1)) stack.pop();
    else if (SHORT_TRAVEL_QUOTE_PAIRS.has(char)) stack.push(SHORT_TRAVEL_QUOTE_PAIRS.get(char));
  }
}
function completedShortTravel(clause, literalClause, following) {
  const travel = clause.match(SHORT_TRAVEL_HEAD);
  if (!travel || !literalClause.startsWith(travel[0])) return null;
  const result = literalClause.slice(travel[0].length).trim() || following.trim();
  if (!result || SHORT_TRAVEL_NON_ACTUAL_RESULT.test(result)) return null;
  if (/^(?:就|便)(?!(?:又|也|再|还|仍|都|已经|已)*(?:会|能|可以|要|将|得|该|不会|不能))[^，。！？；]+$/u.test(result)) return travel;
  // A completed physical result can also follow a comma without 就, as in
  // “没走几步，鞋侧沾了泥”. The subject and its actual outcome must remain
  // local; a merely possible, future, or denied result does not settle travel.
  const completion = result.match(SHORT_TRAVEL_COMPLETED_RESULT);
  return completion && !/(?:没(?:有)?|未|不|将|会|能|可|要)(?:再|就|又|还)?$/u.test(completion[1]) ? travel : null;
}

function scopedActionContinuations(clause) {
  const ownBodyHead = Boolean(ownBodyContactMatch(clause));
  if (!/(?:没有|并未|未曾|不曾|没)/u.test(clause) && !prospectiveContact(clause) && !ownBodyHead
    && !findDeniedCapabilityComplementRanges(clause).length) return [clause];
  // A hope/plan can cover a sequence of future acts. Do not split its later
  // verb into an occurrence merely because it contains an absent object.
  if (NOMINAL_DOUBLE_DENIAL.test(clause)
    || /^(?:我)?(?:本来|原本|还|只|一直)?(?:想|希望|盼望|打算|准备|如果|假如|要是)/u.test(clause)
    || /^(?:我)?(?:没有|并未|未曾|不曾|没)(?:想|打算|准备|希望)/u.test(clause)) return [clause];
  const continuation = '(?:就|才|便|然后|随后|接着|于是|而是|而|又|再|并且|同时|已经)';
  const next = ownBodyHead ? `(?:${ACTIVITY_START}|(?:我)?(?:想要|想|打算|准备|希望|如果|假如|要是))` : ACTIVITY_START;
  const boundary = new RegExp(`${continuation}(?=${next})`, 'gu');
  const starts = [...clause.matchAll(boundary)].filter(match => !directlyDeniedAt(clause, match.index)
    && !isWithinDeniedCapabilityComplement(clause, match.index, match.index + match[0].length)).map(match => match.index);
  if (!starts.length) return [clause];
  const result = []; let start = 0;
  for (const index of starts) { result.push(clause.slice(start, index)); start = index; }
  result.push(clause.slice(start));
  return result.map(part => part.trim().replace(new RegExp(`^${continuation}`, 'u'), '')).filter(Boolean);
}

function currentPossessionObject(clause = '') {
  if (/(?:想象|幻想|假装|我以为|我觉得|但愿|希望|仿佛|如同|好似|宛如)/u.test(clause)) return '';
  const inverted = clause.match(/^([^，。！？；]{1,30}?)(?:(?:现在|如今|此刻|眼下|目前|当前)(?:也|仍|还)?)?(?:就|正|仍|还|已经|已)*(?:在|握在|攥在|拿在)(?:我的|我|自己(?:的)?)(?:手里|手中|手心|掌心|掌中|口袋里|衣袋里|背包里)/u);
  if (inverted) {
    if (/没有|并未|未曾|不在|并不|并无|没在|未在|不曾/u.test(inverted[1])) return '';
    return inverted[1].replace(/(?:现在|如今|此刻|眼下|目前|当前)(?:也|仍|还)?$/u, '').trim();
  }
  const holder = clause.match(/^(?:我的|我|自己(?:的)?)(?:手里|手中|手心|掌心|掌中|口袋里|衣袋里|背包里)(?:(?:现在|如今|此刻|眼下|目前|当前))?(?:就|正|仍|还|已经|已)*(?:有|是|装着|放着|握着|攥着|拿着|藏着|留着)([^，。！？；]{1,36})/u);
  if (holder) return holder[1].trim();
  return clause.match(/^我(?:一直|正|仍|还|紧紧|下意识)?(?:握着|攥着|拿着|持着|抓着|提着)([^，。！？；]{1,36})/u)?.[1]?.trim() || '';
}

function unownedPossessionReference(claimed, knownPortable, availablePortable, availableText, sceneObjects) {
  const bare = claimed.replace(/^(?:这|那)?(?:[一二两三四五六七八九十几\d]+)?(?:把|支|张|瓶|只|个|件|本|卷|块)?(?:的)?/u, '').trim();
  const named = collectPortableItemMentions(claimed);
  // Resolve a demonstrative's identity from a real full noun elsewhere, not
  // its ownership: a remembered object still needs PRESENT inventory proof.
  const referenced = named.length ? named : knownPortable.filter(({ matched }) => bare && matched.endsWith(bare));
  const families = [...new Set(referenced.map(({ canonical }) => canonical))];
  const ownedNames = availableText.map((item) => typeof item === 'string' ? item : item?.name || '');
  if (families.length === 1) return !availablePortable.has(families[0]) && !ownedNames.includes(families[0]);
  if (families.length > 1) return false; // Ambiguous identity is not guessed.
  const object = sceneObjects.find((name) => typeof name === 'string' && bare
    && (bare === name || bare.length >= 2 && name.endsWith(bare)));
  return Boolean(object) && !ownedNames.includes(object);
}

// Resolve the actor before counting or checking actions. In particular,
// clauses following a reported experiment belong to its subject until an
// explicit “我” changes it back. Commas must not turn an old witness into me.
function protagonistActionClauseRecords(narrative = '', { includeNonActual = false, sceneObjects = [] } = {}) {
  const clauses = [];
  for (const paragraph of String(narrative).split(/\n+/u)) {
    let context = '';
    let contactActor = 'self';
    const shortTravelQuotes = [];
    for (const sentence of paragraph.split(/[。！？；]+/u)) {
    for (const segment of sentence.split(/(?:但(?:是)?|然而|却|不过)/u)) {
      const parts = segment.split(/[，,]/u);
      const localClauses = parts.flatMap((part, index) => {
        const quoted = shortTravelQuotes.length > 0;
        advanceShortTravelQuoteScope(part, shortTravelQuotes);
        return scopedActionContinuations(part).map((rawClause, piece) => ({ rawClause, quoted,
          literalClause: piece === 0 ? part : rawClause, following: parts[index + 1] || '' }));
      });
      if (/^(?:我)?(?:如果|假如|只要|要是|打算|准备|想要)/u.test(segment.trim())) { context += `${segment}，`; continue; }
      let otherSubject = false, shortTravelNonActual = false, earSoundTopic = false, manualHypothetical = false;
      for (const { rawClause, literalClause, following, quoted } of localClauses) {
        const clause = rawClause.trim().replace(/^[“”「」"\s]+/u, '');
        const normalized = normalizeNarrativeActionClause(clause);
        shortTravelNonActual ||= SHORT_TRAVEL_NON_ACTUAL_FRAME.test(normalized);
        manualHypothetical ||= MANUAL_HYPOTHETICAL_FRAME.test(normalized);
        // Context is only for the new ellipses. A previous NPC may remain
        // the subject across a full stop; an unnamed hand cannot steal its
        // carrier merely because the camera/narrator saw that person.
        if (NPC_SUBJECT.test(normalized) || LOCATED_NPC_SUBJECT.test(normalized)
          || REPORTED_SUBJECT.test(normalized) || OBSERVED_NPC.test(normalized)) contactActor = 'other';
        else if (/^(?:我|而我|随后我|于是我)/u.test(normalized)) contactActor = 'self';
        if (/^(?:我|而我|随后我|于是我)/u.test(normalized) || SELF_BODY_SUBJECT.test(normalized)
          || MANUAL_LIMB_SUBJECT.test(normalized) || currentPossessionObject(normalized)) otherSubject = false;
        else if (OTHER_SUBJECT.test(normalized) || QUALIFIED_AMBIENT_SUBJECT.test(normalized) || INVERTED_SOUND_SUBJECT.test(normalized) || AMBIENT_WATER_SUBJECT.test(normalized) || presentsAmbientSound(normalized) || NPC_SUBJECT.test(normalized) || LOCATED_NPC_SUBJECT.test(normalized) || REPORTED_SUBJECT.test(normalized)
          || includeNonActual && Array.isArray(sceneObjects) && sceneObjects.some(name => typeof name === 'string' && name.length >= 2 && normalized.startsWith(name))
          || /^(?:再|然后|随后)?由(?:另一|其他|某一|另一个|另外一)(?:个)?人/u.test(normalized)) otherSubject = true;
        // A named sound-state can donate only its local ear-bound predicate,
        // not general actor immunity to later unqualified player actions.
        if (!quoted && NAMED_SOUND_STATE.test(normalized)) earSoundTopic = true;
        else if (quoted || otherSubject || /^(?:我|而我|随后我|于是我)/u.test(normalized)) earSoundTopic = false;
        const shortTravel = !otherSubject && contactActor === 'self' && !quoted && !shortTravelNonActual
          ? completedShortTravel(normalized, normalizeNarrativeActionClause(literalClause), following) : null;
        const inQuote = quoted || /^\s*[“"「『]/u.test(rawClause);
        const nonPlayerManual = (contactActor === 'other' || manualHypothetical || inQuote)
          && (manualContact(normalized) || MANUAL_LIMB_SUBJECT.test(normalized));
        if (clause && !(earSoundTopic && EAR_SOUND_CONTINUATION.test(normalized))
          && (includeNonActual || !nonPlayerManual && !isNonActualActionClause(normalized, shortTravel))
          && (!otherSubject || /我(?:仍在|正在|继续)(?:行走|前行|走动)/u.test(normalized))) clauses.push({ clause, context, contactActor, shortTravel,
            quoted: inQuote });
        context += `${clause}，`;
      }
    }
    context += '。';
    }
  }
  return clauses;
}
export function protagonistActionClauses(narrative = '', options = {}) {
  // Report counting needs real declarations of NOT acting as well. Reuse
  // the actor projection, not the occurrence filter; default callers retain
  // the stricter actual-action behaviour used by permissions and movement.
  return protagonistActionClauseRecords(narrative, options).map(({ clause }) => clause);
}
// Directional complements encode completed travel independently of the name
// of the destination. Do not maintain a growing list of particular plazas.
// A bare direction can imply travel only when it completes the predicate;
// when followed by 望/看 etc. it modifies that action instead.
const DIRECTED_TRAVEL = /(?:走到|走向|走近|走回|走进|走出|跑到|跑进|退回|退到|退进|退入|退至|移到|挪进|挪到|来到|抵达|踏入|踏上|登上|钻进|绕到|快步靠近|抬步走向)[^，。！？；]{1,24}|(?:一步步|一步一步)(?:向前|往前|往后)?(?:走|踏|挪|迈)|(?:向|往)(?:前|后|左|右)(?:走|退|挪|迈|移动|前进|后退)|(?:走|挪|迈|退|退开|退后|后退|前移|前进|上前|靠近)(?:近|出|过|回|了)?(?:约|大约|将近)?[一二两三四五六七八九十半几\d]+步|(?:绕着|沿着)[^，。！？；]{1,18}(?:小心|慢慢)?走了?(?:一段|一圈)|^(?:我)?(?:从[^，。！？；]{1,16})?(?:退开|退后|后退)(?:了)?$|(?:走|跑|踏)(?:了)?上去|(?:我)?(?:缓步|慢慢|快步)?走在[^，。！？；]{1,20}|(?:我)?贴着[^，。！？；]{1,18}(?:走|前行|移动)|(?:我)?沿着?[^，。！？；]{1,18}(?:行走|前行|移动|站定)|^(?:我)?(?:只得|继续|随后|于是)?(?:顺着|沿着|依据)[^，。！？；]{1,24}(?:推进|前进|(?:向前|往前)(?:了|去|(?:一段|一程|几步)(?:路)?)?$)|(?:越是|逐渐|渐渐)?靠近(?:尽头|出口|入口|桥头|门口|边缘)|(?:拨开|掀开)[^，。！？；]{0,8}门帘[^，。！？；]{0,8}(?:探头|进去)/u;
const EDGE_ADVANCE = /^(?:我)?贴着[^，。！？；]{0,12}(?:墙|边|走廊|通道|过道|街道|人行道)[^，。！？；]{0,10}(?:推进|前进)/u;
const ADVANCE_POTENTIAL = /(?:能够?|可以)(?:随时|立刻|马上|立即|及时|轻易)(?=退回|退到|走回|离开)/gu;

function isNonActualActionClause(clause = '', shortTravel = null) {
  if (NOMINAL_DOUBLE_DENIAL.test(clause)) return true;
  // Nominalized hypothetical contact can put its modal AFTER the verb:
  // “踩上去的脚感也能想象…” is not “我踩上去，才想到…”. Keep the
  // exemption local, with no completed aspect or earlier actual action.
  if (prospectiveContact(clause)) return true;
  const markers = [...clause.matchAll(new RegExp(NON_ACTUAL.source, 'gu')), ...clause.matchAll(ADVANCE_POTENTIAL)];
  const candidates = actionMatches(clause, [WRITING, PICKUP, PLACEMENT, THROW, OPEN_CLOSE, DEVICE_OPERATION, DEVICE_CONTACT,
    DELIBERATE_CONTACT, DIRECT_HAND_CONTACT, SUPPORT_CONTACT, PROBING_LIMB, DISPOSAL_CONTACT,
    ATTEMPTED_CONTACT, TARGETED_REACH, OBJECT_MANIPULATION, MECHANICAL_ADJUSTMENT, PERSONAL_HYGIENE, UNCHOSEN_POSTURE, RELOCATION, DIRECTED_TRAVEL, EDGE_ADVANCE, CLOSE_APPROACH, AMBIENT_TRAVEL, ONGOING_GAIT]);
  if (shortTravel) candidates.push(shortTravel);
  if (isImpliedWriting(clause)) candidates.push(clause.match(IMPLIED_WRITING));
  const contextual = contextualContactMatch(clause);
  if (contextual) candidates.push(contextual);
  const manual = manualContact(clause);
  if (manual) candidates.push(manual.match);
  const actual = candidates.filter(match => !isWithinDeniedCapabilityComplement(clause, match.index, match.index + match[0].length));
  if (findDeniedCapabilityComplementRanges(clause).length && !actual.length) return true;
  if (!markers.length) return false;
  // A later fear/intent/negation must not erase a completed earlier act:
  // "我扶着台阶不敢前进" has real contact but no further walking.
  return !actual.length || actual.every(match => markers.some(marker => marker.index <= match.index
    && (!SIMPLE_DENIAL.test(marker[0]) || directlyDeniedAt(clause, match.index))));
}

export function findNarrativeActionViolations(narrative = '', authority) {
  if (!authority) return [];
  const journey = activeJourneyWindow(authority);
  const presentNarrative = currentNarrativeText(narrative);
  const violations = [];
  const originals = new Map();
  const clauses = protagonistActionClauseRecords(presentNarrative).map(({ clause: raw, context, contactActor, shortTravel, quoted }) => {
    const normalized = normalizeNarrativeActionClause(raw).replace(/^(我)?(?:下意识(?:地)?|不由自主(?:地)?|本能地|忍不住|习惯性地|缓缓|轻轻|慢慢)/u, '$1');
    originals.set(normalized, [...new Set([...(originals.get(normalized) || []), raw])]);
    return { clause: normalized, context, contactActor, shortTravel, quoted };
  });
  const knownPortable = collectPortableItemMentions(narrative);
  const availableText = [...(authority.inventoryItems ?? []), ...(authority.activeItems ?? []), ...(authority.receivedItems ?? [])];
  const availablePortable = new Set(collectPortableItemMentions(availableText).map(({ canonical }) => canonical));
  for (const { clause, context: contactContext, contactActor, shortTravel, quoted } of clauses) {
        // Only an entire, explicit self-body predicate is a private gesture.
        // "胃部的开关" has a device object; a following true operation is
        // inspected separately by scopedActionContinuations, never waived
        // merely because the same sentence contains a body-part noun.
        const ownBodyGesture = ownBodyContactMatch(clause) === clause;
        if (Array.isArray(authority.inventoryItems)) {
          const claimed = currentPossessionObject(clause);
          const unowned = claimed && unownedPossessionReference(claimed, knownPortable, availablePortable,
            availableText, authority.sceneObjects ?? []);
          if (unowned) violations.push({ code: 'unowned_held_item', severity: 'high',
            message: '正文声明当前持有物品，但库存及本轮已授权取物并未提供它；往事提到不等于现在拥有', details: [clause] });
        }
        if (OBSERVATION_OR_MOVEMENT.has(authority.actionKind)
          && OPEN_CLOSE.test(clause)) {
          violations.push({ code: 'unchosen_device_operation', message: '观察或移动不能顺带执行未选择的开关门窗或容器操作', severity: 'high', details: [clause] });
        }
        if (clause && !authority.canRelocate && /我/u.test(clause) && firstActualMovement(clause, [AMBIENT_TRAVEL])) {
          violations.push({ code: 'unauthorized_relocation', message: '非移动行动的正文擅自改变玩家位置', severity: 'high', details: [clause] });
        }
        // “按住不动”表示保持身体不动，没有宾语，也没有发生按压物体。
        // DELIBERATE_CONTACT 中的宽泛“按”只用于捕捉“按着瓷面”等真实接触。
        const stationaryPhrase = MANUAL_HELD_STILL.test(clause)
          || /^按照|^按道理/u.test(clause);
        if (Array.isArray(authority.inventoryItems) && HELD_REFERENCE.test(clause)) {
          const reference = clause.match(HELD_REFERENCE);
          const holderPrefix = clause.slice(0, reference.index);
          const heldText = clause.split(HELD_REFERENCE)[1] || '';
          const inventory = [...authority.inventoryItems, ...authority.activeItems, ...(authority.receivedItems ?? [])].join(' ');
          if (/^(?:用电|电子|通讯)?(?:设备|终端|仪器|屏幕)/u.test(heldText)
            && !/手电|手机|无线电|相机|电脑|仪器|设备|电筒|终端/u.test(inventory)
            && !NPC_HOLDER.test(holderPrefix)) {
            violations.push({ code: 'unowned_held_item', message: '设备的层级规则不等于人物已经持有设备', severity: 'high', details: [clause] });
          }
          const unowned = (authority.sceneObjects ?? []).find((name) => {
            const alias = name.replace(/^(?:手持|便携|自动)/u, '');
            return alias.length >= 2 && (heldText.startsWith(alias) || heldText.startsWith(name)) && !inventory.includes(alias);
          });
          if (unowned && !NPC_HOLDER.test(holderPrefix)) violations.push({ code: 'unowned_held_item', message: `正文把现场的${unowned}写成手中持有物，但本轮未获得它`, severity: 'high', details: [clause] });
        }
        if (!authority.capabilityIds.includes('write-or-mark') && (WRITING.test(clause) || isImpliedWriting(clause))) {
          violations.push({ code: 'unchosen_tool_action', message: '正文执行了本回合未授权的书写或标记', severity: 'high', details: [clause] });
        }
        const retrievesAuthorizedItem = authority.capabilityIds.includes('retrieve-item')
          && authority.activeItems.some((item) => clause.endsWith(item));
        const narrativePickup = PICKUP.test(clause)
          || /^(?:我|只隔着|隔着)[^，。！？；]{0,24}(?:取出|拿出|掏出|抽出)[^，。！？；]{1,24}/u.test(clause);
        if (!authority.capabilityIds.includes('pickup-item') && !retrievesAuthorizedItem && narrativePickup) {
          violations.push({ code: 'unchosen_pickup_action', message: '正文执行了本回合未授权的拾取或拿取', severity: 'high', details: [clause] });
        }
        if (OBSERVATION_OR_MOVEMENT.has(authority.actionKind) && (THROW.test(clause)
          || /^(?:我)?(?:把|将)(?!(?:目光|视线))[^，。！？；]{1,24}(?:丢|扔|抛|投)[^，。！？；]{0,18}/u.test(clause))) {
          violations.push({ code: 'unchosen_tool_action', message: '移动或观察回合擅自投掷物体验证环境', severity: 'high', details: [clause] });
        }
        if (OBSERVATION_OR_MOVEMENT.has(authority.actionKind) && PLACEMENT.test(clause)
          && !/(?:把|将)(?:我的|自己(?:的)?)?(?:手|手臂|手掌|脚|目光|视线)/u.test(clause)) {
          violations.push({ code: 'unchosen_placement_action', message: '本轮未选择取用或摆放物品，删除新增摆放及其结果', severity: 'high', details: [clause] });
        }
        const manual = !quoted && contactActor === 'self' && manualContact(clause);
        const manualOperationUnchosen = (OBSERVATION_OR_MOVEMENT.has(authority.actionKind) || authority.actionKind === 'touch')
          && (manual?.actuation || manual?.forceful && !authority.capabilityIds.includes('cut-or-pry'));
        const implicitDeviceUse = !quoted && contactActor === 'self' && OBSERVATION_OR_MOVEMENT.has(authority.actionKind)
          && ((!authority.capabilityIds.includes('portable-light') && (PORTABLE_LIGHT_ON.test(clause) || DIRECT_LIGHT_USE.test(clause)))
            || DIRECT_NETWORK_USE.test(clause) || IMAGINED_NETWORK_ATTEMPT.test(contactContext) && ASSERTED_NETWORK_RESULT.test(clause));
        if (implicitDeviceUse || manualOperationUnchosen || (OBSERVATION_OR_MOVEMENT.has(authority.actionKind) && authority.capabilityIds.length === 0
          || authority.actionKind === 'retrieve') && (DEVICE_OPERATION.test(clause) && !ownBodyGesture || OBJECT_MANIPULATION.test(clause)
            || MECHANICAL_ADJUSTMENT.test(clause) || PERSONAL_HYGIENE.test(clause)
            || /^(?:我)?再(?:按下|启动|开启)[^，。！？；]{1,18}/u.test(clause)
            || /^(?:我)?(?:拍照|拍摄|拍了?一张照片|拍了?张照片|拨通|打电话|发起视频通话)/u.test(clause)
            || /^(?:我)?(?:把|将)[^，。！？；]{0,12}(?:插头|插线|电线|电源线|电池)[^，。！？；]{0,10}(?:按进|插进|插入|接入|接上|装入)|^(?:我)?(?:插入|接上|接通)(?:了)?(?:插头|电源|电源线|设备)/u.test(clause)
            || DEVICE_CONTACT.test(clause) && (authority.sceneObjects ?? []).some((name) => /器|机|仪|终端|开关|阀门|控制台|设备/u.test(name) && clause.includes(name)))) {
          violations.push({ code: 'unchosen_device_operation', message: '正文擅自执行未选择的设备操作、拆卸或洗浴', severity: 'high', details: [clause] });
        }
        const contextualContact = contactActor === 'self'
          && contextualContactCarrier(clause, contactContext, authority.sceneObjects);
        const intrinsicSearchContact = authority.actionKind === 'search'
          && (manual ? !manual.forceful && !manual.actuation && documentedManualTarget(manual.target, contactContext, authority.sceneObjects)
            : ((authority.sceneObjects ?? []).some((name) => typeof name === 'string' && name.length >= 2 && clause.includes(name)) || contextualContact)
              && (DELIBERATE_CONTACT.test(clause) || DIRECT_HAND_CONTACT.test(clause) || DISPOSAL_CONTACT.test(clause) || SUPPORT_CONTACT.test(clause) || contextualContact))
          && !ATTEMPTED_CONTACT.test(clause) && !MECHANICAL_ADJUSTMENT.test(clause);
        if (OBSERVATION_OR_MOVEMENT.has(authority.actionKind) && !authority.capabilityIds.includes('touch-object') && !intrinsicSearchContact
          && !WRITING.test(clause) && !PICKUP.test(clause) && !DEVICE_OPERATION.test(clause) && !manualOperationUnchosen
          && !OBJECT_MANIPULATION.test(clause)
          && !ownBodyGesture
          && !stationaryPhrase && (manual || DELIBERATE_CONTACT.test(clause) || ATTEMPTED_CONTACT.test(clause) || DIRECT_HAND_CONTACT.test(clause) || SUPPORT_CONTACT.test(clause) || DISPOSAL_CONTACT.test(clause) || PROBING_LIMB.test(clause) || contextualContact
            || !quoted && TARGETED_REACH.test(clause)
            || /^(?:我)?(?:伸手|抬手)[^，。！？；]{0,12}(?:一摸|摸了|一碰|碰了)/u.test(clause)
            || /^(?:我)?(?:试过|试着)?(?:掰|折断|撕|剪)[^，。！？；]{1,20}/u.test(clause)
            || /(?:折断|断|碎|裂)在(?:我的|我)(?:手里|手中|掌心)/u.test(clause))) {
          violations.push({ code: 'unchosen_contact_action', message: '纯观察回合擅自触摸、敲击或试探现场物体', severity: 'high', details: [clause] });
        }
        const relativePlaceDescription = /^(?:贴着|靠在|挨着)[^，。！？；]{1,12}的[^，。！？；]{1,12}(?:里|中|上|下|旁|处)(?:依旧|仍然|仍|同样|也)?(?:有|是|没有|不见|干净|洁净|覆|积|挂|放|摆)/u.test(clause);
        if (authority.actionKind === 'observe' && !authority.capabilityIds.includes('change-posture') && !relativePlaceDescription
          && (UNCHOSEN_POSTURE.test(clause)
            || UNCHOSEN_POSTURE.test(clause.replace(/^(我)?(?:又|便|偏|慢慢)?(?:转身|回身)(?:以后|之后|后)?/u, '$1'))
            || IMPLIED_APPROACH.test(clause))) {
          violations.push({ code: 'unchosen_posture_action', message: '纯观察回合擅自改变姿态或贴近物体，从而扩大可见范围', severity: 'high', details: [clause] });
        }
        // A hovering/retracted hand is not proof of prior contact. Actual
        // contact, probing, inventory use and informative posture changes
        // remain checked above; neutral gestures are an editorial question.
        const approach = clause.match(/^我(?:又|便|随后|于是|慢慢|缓缓)?靠近(?:了)?[^，。！？；]{1,24}/u);
        const namedApproach = approach && (authority.sceneObjects ?? []).some(name =>
          typeof name === 'string' && name.length >= 2 && approach[0].includes(name)) ? approach : null;
        const movement = shortTravel || firstActualMovement(clause, [RELOCATION, DIRECTED_TRAVEL, EDGE_ADVANCE, AMBIENT_TRAVEL])
          || namedApproach || firstActualMovement(clause, [CLOSE_APPROACH, ONGOING_GAIT,
            /^(?:我)?(?:又|便|随后|于是)?走近$/u,
            /绕了[一二两三四五六七八九十几\d]+步|凑到[^，。！？；]{1,24}/u,
            /(?:转身|回身)[^，。！？；]{0,6}(?:出(?:了|去|门)|进(?:了|去))[^，。！？；]{0,16}/u]);
        const movementSubject = movement ? clause.slice(0, movement.index) : '';
        const movementTail = movement ? clause.slice(movement.index + movement[0].length) : '';
        const explicitTravelSelf = /我(?:正|又|已|已经|刚|刚刚|随后|慢慢|径直|快步|转身)*$/u.test(movementSubject);
        const perceivedMovement = !explicitTravelSelf && (/(?:目光|视线|光柱|光线|光斑|声音|影子)[^，。！？；]*$/u.test(movementSubject)
          || /^的(?:目光|视线|光柱|光线|光斑|声音|影子|怪物|实体|店员)/u.test(movementTail)
          || OBSERVED_NPC.test(movementSubject)
          || new RegExp(`的${NPC}`, 'u').test(movement?.[0] || '')
          || new RegExp(`^的${NPC}`, 'u').test(movementTail));
        if (!authority.canRelocate && movement && !perceivedMovement) {
          violations.push({ code: 'unauthorized_relocation', message: '非移动行动的正文擅自改变玩家位置', severity: 'high', details: [clause] });
        }
        if (journey && movement && !perceivedMovement) {
          const origin = originals.get(clause)?.[0] || clause;
          const index = presentNarrative.indexOf(origin);
          const prefix = index >= 0 ? presentNarrative.slice(0, index) : '';
          const namedDestination = /(?:走到|走向|走进|走出|走回|跑到|跑进|进入|穿过|来到|抵达|到达|退到|退回|绕到|移到|挪到)[^，。！？；]{1,24}/u.test(movement[0]);
          if (journeyEndpointAlreadyNarrated(prefix, journey)
            || namedDestination && !journeyNodeMention(movement[0], journey)) {
            violations.push({ code: 'unauthorized_relocation', message: '正文走出了本轮已结算的行程或在终点后继续移动', severity: 'high', details: [clause] });
          }
        }
  }
  // Keep every occurrence for local editing; deduplicating by code alone
  // used to repair the first unauthorized act and leave later ones untouched.
  const grouped = new Map();
  for (const issue of violations) {
    issue.details = issue.details.flatMap((clause) => originals.get(clause) || [clause]);
    const prior = grouped.get(issue.code);
    if (prior) prior.details = [...new Set([...prior.details, ...issue.details])];
    else grouped.set(issue.code, { ...issue });
  }
  return [...grouped.values()];
}
