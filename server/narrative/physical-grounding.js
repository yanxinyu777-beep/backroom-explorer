import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { selectWritingEvidence } from './writing-evidence.js';
import { findMaterialBindingIssues, findSurfacePropertyBindingIssues, hasSupportedSurfaceProperty, hasPermanentCleanSurfaceConstraint,
  buildSurfacePropertyAuthority, parseSurfaceFilmCarrier, isCurrentFilmSourceFact, hasPositiveFilmEvent, isPostfixPropertyAbsence } from './material-evidence.js';
import { findPresenceEvidenceIssues, findInventoryEvidenceIssues, findSourcePresenceContradictions } from './presence-evidence.js';
import { currentNarrativeText, isKnowledgeRecallSentence, projectNarrativeMemorySpans } from './memory-marker.js';
import { reviewSentenceSpans } from './review-findings.js';
import { buildReferentAuthority, currentSourcePresenceFacts } from './referent-authority.js';
import { validateJourneyWritingRoute } from './journey-writing.js';
import { hasLeadingKnowledgeCondition } from './knowledge-frame.js';
import { splitAssertionClauses, findComparisonScopeRanges, isWithinComparisonScope } from './assertion-scope.js';
import { findUnsupportedNegativeClaims } from './negative-claim-authority.js';

// High-impact spatial/material identities shared across levels, not arbitrary
// decorative adjectives. Generic walls/light remain writable; replacing a
// room with mirrored walls, a pool or a carpet needs actual scene evidence.
const IDENTITIES = [
  { label: '凭空实体化的资料载体', pattern: /标签上|标牌上|牌子上|告示上|手册上|手册里/u },
  { label: '新增的散落物', pattern: /枯枝|漂流木|漂浮木/u },
  { label: '镜面结构', pattern: /镜面|镜墙|镜子|镜片|镜壁/u },
  { label: '地毯', pattern: /地毯/u },
  { label: '水池', pattern: /泳池|水池|蓄水池/u },
  { label: '楼梯', pattern: /楼梯|阶梯|台阶/u },
  { label: '管道', pattern: /管道|管线|管路/u },
  { label: '吊灯', pattern: /吊灯/u },
  { label: '新增的照明设施', pattern: /顶灯|灯管|灯泡|吸顶灯|壁灯|路灯|照明灯|灯具/u },
  { label: '沟渠结构', pattern: /暗沟|水沟|沟槽/u },
  { label: '积雪', pattern: /积雪|雪地|雪原/u },
  { label: '血迹', pattern: /血迹|血渍|血泊/u },
  { label: '无形屏障', pattern: /无形的?屏障/u },
  { label: '未经确认的局部形态', pattern: /漩涡|旋涡|浅凹|凹坑|凹穴/u },
];

// Small invented attributes are more damaging than an invented room because
// they are easy to mistake for lore: a dry board becomes wet, a loose rope
// acquires a knot, or a still object suddenly moves.  These are generic fact
// families, not level-specific banned words.  An affirmative detail needs the
// same family in current evidence or established previous context.
const ATTRIBUTE_FAMILIES = [
  { label: '新增的空间形状', pattern: /(?:房间|空间|水池|走道|大厅|通道)[^。，；]{0,10}(?:呈|是|为)(?:正)?(?:方形|圆形|长方形|椭圆形)|(?:方形|圆形|长方形|椭圆形)的?(?:房间|空间|水池|走道|大厅|通道)/u },
  { label: '风或气流', pattern: /气流|微风|冷风|热风|(?:咸湿|湿润|潮湿)的?风(?!景|格|貌)|风里|风中|风一过|风(?:一|阵阵|轻轻)?(?:从|吹|掠|扫|贴|卷|迎|起|停|扑|刮|裹)/u },
  { label: '湿润或水迹', pattern: /湿意|湿气|潮气|潮湿|湿润|水汽|水珠|水渍|水迹|积水/u },
  { label: '物体表面的湿润或水迹', pattern: /(?:铁环|木板|木柱|木桩|绳子|绳身|墙面|地面)[^。，；]{0,16}(?:受潮|湿润|潮湿|水雾|水珠|水渍)|(?:水雾|水珠|水渍)[^。，；]{0,12}(?:铁环|木板|木柱|木桩|绳子|绳身|墙面|地面)/u },
  // Opposite thermal predicates must not donate authority to one another.
  // A cool room is also not an invented jet of cold gas or a hot current.
  { label: '冷热气息', pattern: /冷气|寒气/u },
  { label: '冷热气息', pattern: /热气|暖流/u },
  { label: '冷热气息', pattern: /凉意/u },
  { label: '冷热气息', pattern: /热意/u },
  { label: '新增的阴冷环境', pattern: /阴冷的气体|阴冷气息|寒意[^,.;!?\n]{0,12}(?:弥漫|扩散|围住|裹住)/u },
  // A permanent fine film on tiles is not a hot pool emitting steam.
  // Source authority must not transfer between these different predicates.
  { label: '新增的水面蒸汽', pattern: /白气|蒸汽|热雾/u },
  { label: '未经确认的烟雾', pattern: /炊烟|烟雾|烟气|浓烟|黑烟|白烟/u },
  { label: '新增的水雾', pattern: /水雾|薄雾|雾气|雾汽|薄水膜/u },
  { label: '磨损或污痕', pattern: /磨痕|擦痕|划痕|刮痕|磨损|裂纹|缺口|锈迹|污渍|积灰|灰尘/u },
  { label: '风化或老化成因', pattern: /(?:被|经)[^。！？；，]{0,10}(?:风|潮|水汽|岁月|年头)[^。！？；，]{0,14}(?:啮|蚀|磨|泡|侵|出)[^。！？；，]{0,4}(?:坑|痕|纹|斑)|常年[^。！？；，]{0,10}(?:浸|泡|吹|淋)[^。！？；，]{0,10}(?:发暗|发乌|变色|锈)/u },
  { label: '新增的连接细节', pattern: /绳结|打结|打(?:了|着)?个?[^。，；]{0,8}结|绕了?[一二两三四五六七八九十\d]+圈|不易松开|不放滑|钉得很牢|系紧|系牢|搭在|咬合|扣稳|压实|嵌得牢固|钉口贴合|纤维.{0,4}紧/u },
  { label: '新增的无缝连接', pattern: /(?:池面|水面|池边|池沿|走道|地面)[^。，；]{0,18}(?:无缝|紧密|严丝合缝)(?:接合|衔接|连接|相连)|(?:无缝|紧密|严丝合缝)(?:接合|衔接|连接)[^。，；]{0,16}(?:池面|水面|池边|池沿|走道|地面)/u },
  { label: '新增的路径几何关系', pattern: /(?:水面|池面|水层|弧度)[^。，；]{0,22}(?:顺着|沿着)(?:走道|通道|路线)[^。，；]{0,12}(?:延伸|展开|弯曲)|(?:水面|池面)[^。，；]{0,28}(?:把|将)空间(?:切|分)/u },
  { label: '新增的连接牢固结论', pattern: /(?:绳头|绳身|绳子|铁环|环口|绑扎处|连接处|勒口|铁环与木柱)[^。，；]{0,14}(?:牢牢|牢固|缚紧|扎紧|捆得|定在|贴得紧密|不动|不滑|不会松|没有松脱|不见松脱|没有错位)|(?:牢牢|牢固)[^。，；]{0,8}(?:缚|系|绑|钉)/u },
  { label: '新增的缺损细节', pattern: /毛边|木刺|钉眼|松脱|散开的绳股/u },
  { label: '新增的严密接合结论', pattern: /(?:门|窗|门框|窗框)[^。，；]{0,16}严丝合缝/u },
  { label: '物体晃动或震动', pattern: /(?:物体|木板|铁环|木桩|柱子|立柱|绳子|绳身|绳尾|门|窗|灯|吊灯|桌|椅|平台)[^。，；]{0,14}(?:晃动|摇晃|摆动|颤动|震动|浮动|游走|晃了|摇了|颤了|(?:轻轻|微微)晃)/u },
  { label: '绳索自行运动', pattern: /(?:绳子|绳身|绳尾|绳索)[^。，；]{0,14}(?:跟着|开始|正在|轻轻|微微|只是)?(?:晃|摇|摆|颤|动)/u },
  { label: '物体发出声响', pattern: /(?:木板|铁环|木桩|绳子|门|墙面)[^。，；]{0,14}(?:闷响|声响|碰响|撞击声|吱响|嘎吱)|(?:闷响|碰响|撞击声|吱响|嘎吱)[^。，；]{0,10}(?:木板|铁环|木桩|绳子|门|墙面)/u },
  { label: '新增的人声', pattern: /人声|说话声|交谈声/u },
  { label: '新增的脚步声', pattern: /脚步声|落步声/u },
  { label: '新增的声学因果', pattern: /(?:云|雾|墙面|木板缝隙)[^。，；]{0,18}(?:压低|吞掉|吸走|削弱|放大)[^。，；]{0,8}(?:声响|声音|回声)|(?:声响|声音|回声)[^。，；]{0,12}(?:被云|被雾)[^。，；]{0,8}(?:压低|吞掉|吸走)/u },
  { label: '声音自行接近', pattern: /(?:声音|声响|水声|脚步声)[^。，；]{0,14}(?:靠近|逼近)|(?:靠近|逼近)[^。，；]{0,10}(?:声音|声响|水声|脚步声)/u },
  { label: '新增的声学成因', pattern: /(?:白色|白瓷|瓷面|瓷砖|墙面|厚实的墙面|地面)[^。，；]{0,18}(?:压低|压到(?:极)?低|吞掉|吸走|收拢|削弱|放大)[^。，；]{0,10}(?:声响|声音|回声|噪音|脚步声)|(?:声响|声音|回声|噪音|脚步声)[^。，；]{0,16}(?:被|让)(?:这里的)?(?:白|白色|白瓷|瓷面|瓷砖|墙面|厚实的墙面|地面)[^。，；]{0,8}(?:压低|压到(?:极)?低|吞掉|吸走|收拢|削弱|放大)/u },
  { label: '新增的墙面回声', pattern: /(?:水声|回声|声音|声响)[^。，；]{0,14}(?:回敲|撞上|撞回|贴着|沿着)(?:墙|墙面|瓷砖)|(?:水声|回声|声音|声响)[^。，；]{0,8}(?:在|沿)(?:墙|墙面|瓷砖)[^。，；]{0,8}(?:回敲|回荡|弹回)|(?:墙|墙面|瓷砖)[^。，；]{0,14}(?:回送|弹回|送回)[^。，；]{0,8}(?:水声|回声|声音|声响)/u },
  { label: '新增气泡', pattern: /气泡|水泡(?:冒出|浮起|破裂|破开)/u },
  { label: '新增的水下流动成因', pattern: /(?:温流|暗流|水流)[^。，；]{0,12}(?:在|从)(?:水面|水层)?下方[^。，；]{0,12}(?:推|涌|托|带动)|(?:水面|波纹|涟漪)[^。，；]{0,20}(?:因为|由于|只因)[^。，；]{0,16}(?:温流|暗流|水流)[^。，；]{0,8}(?:推|涌|托|带动)/u },
  { label: '新增的通行体验或结果', pattern: /(?:走进|进入|穿过|经过|踏上|走起来)[^。；，]{0,24}(?:脚步|身体|行动|视线)[^。；，]{0,18}(?:不会|没有|不受|免受|不拖)|(?:走进|进入|穿过|经过|踏上|走起来)[^。；，]{0,20}(?:不会|不至于|能够|可以|不拖)[^。；，]{0,16}(?:绊|滑|打断|受阻|通过|视线)/u },
  { label: '新增的不明轮廓', pattern: /(?:水底|水下|暗处)[^。，；]{0,16}(?:暗藏|藏着|伏着|浮着|出现)[^。，；]{0,10}(?:轮廓|影子|东西|形状)|(?:轮廓|影子|东西|形状)[^。，；]{0,10}(?:藏在|伏在|浮在)(?:水底|水下|暗处)/u },
  { label: '新增的切入身体症状', pattern: /(?:切入|掉入|来到这里)(?:之后|以后|后|时|之际|带来的?|引起的?|造成的?|的)[^。，；]{0,18}(?:滞钝|眩晕|晕眩|恶心|麻木|刺痛|疼痛|耳鸣|失力)/u },
  { label: '新增的水体施力', pattern: /(?:温水|水波|浪潮|水流)[^。，；]{0,18}(?:推我|拖我|拽我|压回|托住|撞我|把我)[^。，；]{0,16}/u },
  { label: '新增的气味或气息', pattern: /(?:水|水池|墙面|地面|房间)[^。，；]{0,10}(?:气味|气息)|(?:气味|气息)[^。，；]{0,10}(?:围绕|钻进|扑向|涌入)(?:鼻端|鼻腔)/u },
  { label: '新增的疏密分布', pattern: /(?:柱子|立柱|管道|门|窗|灯)[^。，；]{0,20}(?:密集成束|稀疏散落|疏密不一|分布得毫无规律)|(?:密集成束|稀疏散落)[^。，；]{0,12}(?:柱子|立柱|管道)/u },
  { label: '新增的水下延伸结论', pattern: /(?:柱子|立柱)[^。；]{0,70}(?:水下|水底)[^。；]{0,16}(?:延伸|深入|直达)[^。；]{0,8}(?:极深|深处)|(?:水下|水底)[^。；]{0,28}(?:柱子|立柱)[^。；]{0,20}(?:延伸得极深|深入深处)/u },
  // “平滑”、“光滑”和“光洁”属于同一可视表面家族。来源已写明其中
  // 任一项时，模型的自然换词不应被当成凭空发明触感。
  // Synonyms share authority; antonyms do not. A smooth sourced tile does
  // not authorize a newly invented rough patch/escape clue.
  { label: '新增的干燥表面', pattern: /干燥|干爽/u },
  { label: '新增的回潮表面', pattern: /回潮/u },
  { label: '新增的坚硬表面', pattern: /硬实/u },
  { label: '新增的松软表面', pattern: /松软/u },
  // An explicit terrain attribute must be checked in the first draft too,
  // not only after an editor changes “软土” into the word “松软”. Soil
  // does not lend its material or softness to an unrelated object.
  { label: '未确认的松软土质', pattern: /(?<!松|柔)软(?:土|泥)/u },
  { label: '新增的粗糙表面', pattern: /粗糙|粗粝/u },
  { label: '新增的光滑表面', pattern: /(?:光|平)滑|光洁|触感干净/u },
  { label: '新增的形状变化', pattern: /起伏|隆起|凹陷|弯曲|扭曲/u },
  { label: '新增的承重或稳定状态', pattern: /(?:立足|桥面|木板|地面|木桩|铁环)[^。！？；，]{0,10}(?:不稳|稳当|松动|牢固|稳固)/u },
  { label: '未验证的功能或安全结论', pattern: /(?:能|足以|可以|便于|适合)[^。！？；，]{0,18}(?:借力|承重|撑住|托住|拉住|扣住|卡住|固定|防止|避免|走路|通行|停留)|(?:够得着|伸手可及|触手可及|就在手边)|(?:解决|消除)[^。！？；，]{0,12}(?:迷路|走失|危险|风险)|(?:不必|不会)[^。！？；，]{0,12}(?:迷路|原地打转|走失)|(?:用来|为了|防备|防止)[^。！？；，]{0,18}(?:走失|滑落|坠落|脱开)|供人[^。！？；，]{0,12}(?:抓取|取用|借力)|(?:能|会)[^。！？；，]{0,8}(?:把|让)[^。！？；，]{0,10}(?:脚|手|身体)[^。！？；，]{0,8}(?:卡|夹|绊|割|伤)|(?:最|更|较)?省力[^。！？；，]{0,8}(?:路线|走法|方式)|承接住[^。！？；，]{0,16}(?:绳|桥|重量|力道|牵连)|(?:不会|不至于|不用提防)[^。！？；，]{0,20}(?:脱位|松脱|断裂|塌|掉|滑|绊|卡|夹|生变|悬空)|(?:结构|连接处|桥面|绳索)[^。！？；，]{0,16}(?:承得住|经得住|足够安全|绝对安全|恰好够用)/u },
  // Plain visibility (including "看得见的细节") is not a device's power.
  // Explicit visual effects and dark-viewing/lighting capabilities remain
  // evidence-requiring claims, separate from reachability and safe passage.
  { label: '未验证的功能或安全结论', visualFunction: true, pattern: /(?:让|使|令|帮助|帮)[^。！？；，]{0,12}(?:看得见|看得清|看清|看见|视物)|(?:增强|改善|提高|提升|恢复)[^。！？；，]{0,6}(?:视力|视觉|夜视|能见度)|(?:视力|视觉|夜视(?:能力)?|能见度)[^。！？；，]{0,6}(?:增强|改善|提高|提升|恢复)|(?:黑暗|漆黑|无光|全黑|暗处)[^。！？；，]{0,16}(?:能|仍|也|可以)[^。！？；，]{0,10}(?:看得见|看得清|看清|视物)|(?:能|可以|足以)[^。！？；，]{0,12}(?:黑暗|漆黑|无光|全黑|暗处)[^。！？；，]{0,10}(?:看得见|看得清|看清|视物)|(?:能|可以|足以|用来|用于|供人)[^。！？；，]{0,12}(?:照明|照亮|夜视)/u },
];

const SOURCE_CONTRADICTIONS = [
  {
    label: '把来源永久洁净的表面写成脏污或残渣',
    scopedCleanCarrier: true,
    source: /任何形式的?污秽[^。；]{0,30}永无驻足|(?:瓷砖|物品表面|墙面|台面|地面)[^。；]{0,24}(?:始终|永远|一直)[^。；]{0,12}(?:光洁如新|没有污垢|没有污渍)/u,
    assertion: /斑驳的?(?:瓷砖墙(?:面|壁)?|瓷砖|墙面|瓷墙)|(?:瓷砖|墙面|墙角|台面|洗手台|浴缸|地面|缝隙)[^。；]{0,25}(?:污垢|污渍|脏污|残渣|积灰)|(?:污垢|污渍|脏污|残渣|积灰)[^。；]{0,20}(?:贴|粘|黏|卡|堆)[^。；]{0,14}(?:瓷砖|墙|台面|浴缸|地面|缝隙)/u,
    predicate: /斑驳|污垢|污渍|脏污|残渣|积灰/u,
  },
  {
    label: '把不反射的屏障写成镜面',
    source: /屏障[^。；]{0,25}(?:不|无法|不会)(?:吸收与|吸收或|吸收及)?反射/u,
    assertion: /屏障[^。；]{0,25}(?:映出|照出|映着|映射出|反射出)[^。；]{0,15}(?:脸|面孔|人影|身影|倒影)|(?:脸|面孔|身影|倒影)[^。；]{0,20}(?:映在|出现在|浮在)(?:那道|这道)?(?:透明的?)?屏障/u,
  },
  {
    label: '把仅有人声的环境写成背景噪音',
    source: /除(?:人员自行发出|人声|人员声音)[^。；]{0,24}(?:声音|声)?外[^。；]{0,24}(?:不(?:存在|会有)|没有)[^。；]{0,20}(?:噪音|声音)|除人声以外[^。；]{0,12}无噪音/u,
    assertion: /风声|风的声音|电流[^。；]{0,12}(?:嗡鸣|嗡嗡|声响|作响)|(?:听见|听到)[^。；]{0,12}(?:鸟鸣|虫鸣|水声)/u,
  },
  {
    label: '把无波水面写成浪潮',
    source: /(?:海面|水面)[^。！？]{0,25}始终保持平静[^。！？]{0,80}无法激起任何波浪/u,
    assertion: /(?:浪花|浪潮|海浪)(?:[^。；]{0,12})(?:拍|触|涌|退|冲)|(?:海水|水面)[^。；]{0,12}(?:拍在|涌来|涌上|卷来)|涌上[^。；]{0,10}海水/u,
  },
  {
    label: '把轻微水波夸成浪潮',
    source: /(?:微波起伏|轻微[^。；]{0,8}(?:涟漪|水波)|细微[^。；]{0,8}(?:涟漪|水波))/u,
    assertion: /浪潮|巨浪|大浪/u,
  },
  {
    label: '抹去永不停歇的水面涟漪',
    source: /(?:水面|液体表面|水体表面)[^。；]{0,30}(?:永不停歇|始终|一直)[^。；]{0,12}(?:涟漪|水波)|(?:水面|液体表面|水体表面)[^。；]{0,30}(?:涟漪|水波)[^。；]{0,12}(?:永不停歇|始终|一直)/u,
    assertion: /(?:水面|池水|水体表面)[^，,。；]{0,15}(?:静止无波|没有(?:任何)?(?:波纹|涟漪|起伏)|纹丝不动|平得像[^，,。；]{0,6}玻璃)/u,
    predicate: /静止无波|没有(?:任何)?(?:波纹|涟漪|起伏)|纹丝不动|平得像[^，,。；]{0,6}玻璃/u,
  },
  {
    label: '把无声水波改写成有声水波',
    source: /(?:水波|涟漪)[^。；]{0,18}(?:不再发出|没有|无)[^。；]{0,10}(?:声|动静|响)/u,
    assertion: /(?:水波|微波|涟漪)[^。；]{0,24}(?:声响|声音|动静|响声|作响)/u,
  },
  {
    label: '抹去水体颜色例外',
    source: /(?:唯一的?例外|例外)[^。；]{0,14}水体[^。；]{0,10}蓝绿色|水体[^。；]{0,20}(?:唯一的?颜色|颜色例外)[^。；]{0,12}蓝绿色/u,
    assertion: /(?:除了|除去)[^。；]{0,8}(?:白|白色)[^。；]{0,20}(?:再也|没有|寻不到|不存在)[^。；]{0,10}(?:其他颜色|别的颜色)|(?:只有|只剩)[^。；]{0,6}(?:白|白色)[^。；]{0,12}(?:颜色|色彩)/u,
  },
  {
    label: '把蓝绿色水体写成白水',
    source: /水体[^\u3002\uff1b]{0,20}(?:蓝绿色|蓝绿色调)|(?:蓝绿色|蓝绿色调)[^\u3002\uff1b]{0,12}水体/u,
    assertion: /(?:一池|那池|这池|一片|这片)?白水|白色的?(?:水面|池水|水体)|(?:水面|池水|水体)(?:是|呈|泛着)[^\u3002\uff1b]{0,4}白/u,
  },
  {
    label: '把恒定温水夸成热水',
    source: /(?:水体的)?温度[^。；]{0,16}不冷不热|水温始终不冷不热/u,
    assertion: /(?:这|池里|池中|水面|水体)?水(?:是|很|显得)?热|水温[^。；]{0,6}(?:很热|发烫|滚烫)/u,
  },
  {
    label: '把部分小房间扩大成全部空间',
    source: /一些较小的?房间[^。；]{0,12}(?:构造简单|平滑整洁)/u,
    assertion: /(?:无数|所有|全部|这些)?[^。；]{0,10}(?:房间与走廊|房间|走廊)[^。；]{0,14}(?:表面都|全都|均)(?:像[^。；]{0,10})?(?:构造简单|平滑整洁|简单、?平滑)/u,
  },
];

/** A modal ordinary cleaning function mentions a generic patient, not an
 * observed dirt instance. Keep the exact argument role: deictic/location
 * modifiers, an accomplished cleaning event, and other clauses remain real
 * assertions. This neither verifies an item's special powers nor grants
 * player action, safety, new supplies or a clean surface as its result. */
function genericCleaningCapabilityObject({ sentence, match }) {
  const start = Math.max(sentence.lastIndexOf('，', match.index - 1), sentence.lastIndexOf(',', match.index - 1)) + 1;
  const following = sentence.slice(match.index).search(/[，,]/u);
  const end = following < 0 ? sentence.length : match.index + following;
  const clause = sentence.slice(start, end).trim();
  const capability = clause.match(/^(?:这类|这些|这种|那类|普通的?)?(?:(?:清洁|洗护|洗涤|清洗)(?:用品|工具|剂)|肥皂|香皂|沐浴露|洗发水|抹布|扫帚|扫把|除尘器)(?:通常|一般|本来|至少|也|还)?(?:能|能够|可以|可用于|可用来|用于|用来)(?:洗去|洗掉|擦去|擦掉|清除|去除|扫去|扫掉|抹去|抹掉|除去)(?<patient>灰尘|污渍|污垢|脏污|积灰)[。！？；]?$/u);
  if (!capability) return false;
  const patientStart = clause.indexOf(capability.groups.patient, capability[0].length - capability.groups.patient.length - 1);
  const relative = match.index - start - sentence.slice(start, end).indexOf(clause);
  return relative >= patientStart && relative + match[0].length <= patientStart + capability.groups.patient.length;
}

function nonMaterialLightGap({ sentence, match }) {
  if (match[0] !== '缺口') return false;
  const start = Math.max(sentence.lastIndexOf('，', match.index - 1), sentence.lastIndexOf(',', match.index - 1)) + 1;
  const prefix = sentence.slice(start, match.index);
  // This classifier only distinguishes a photometric/time interval from a
  // damaged material. It grants no new lighting event. A physical carrier
  // in this same clause (light falling on a wall's gap) must stay inspected.
  return /忽明忽暗|明暗交替|光线|灯光|照明|光亮/u.test(prefix)
    && !/墙|地面|天花|房顶|砖|板|门|窗|台|柜|缸|管|壳|罩|瓶|物件|玻璃/u.test(prefix);
}

function assertedOccurrences(text, pattern, predicate = null, { exclude, includePosition = false } = {}) {
  const matches = [];
  const globalPattern = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  for (const paragraph of currentNarrativeText(text).split(/\n\s*\n/u)) for (const sentence of paragraph.split(/[。！？；\n]+/u)) {
    if (isKnowledgeRecallSentence(sentence)) continue;
    const comparisons = findComparisonScopeRanges(sentence);
    for (const match of sentence.matchAll(globalPattern)) {
      if (isWithinComparisonScope(comparisons, match.index, match.index + match[0].length)) continue;
      if (exclude?.({ sentence, match })) continue;
      // Negation must govern the asserted predicate, not a different clause
      // after it. “水面平得像玻璃，可下面不是空的” asserts a flat surface.
      // A denied first occurrence also cannot hide a later positive one.
      if (predicate) {
        const property = match[0].match(predicate);
        const prefix = property ? match[0].slice(0, property.index) : '';
        if (/(?:不是|并非|并不|不再|不算|谈不上|算不上|从不)(?:完全|绝对|一直|真的|那么|那样)?$/u.test(prefix)) continue;
        const denial = prefix.match(/(?:没有|未见|不见|不含)(?:任何|一点|半点)?$/u);
        if (denial && !/(?:不是|并非|并不)$/u.test(prefix.slice(0, denial.index))) continue;
      }
      // Attribute-family patterns sometimes begin at the object name rather
      // than the predicate ("绳子没有晃动"). Preserve genuine negations; a
      // generic leading-prefix check cannot see the inner negation.
      if (/(?:没有|并未|未曾|不曾|未见|不见|不会|不再)[^，；。]{0,8}(?:晃|摇|摆|颤|震|动|映出|照出|映着|映射出|反射出)/u.test(match[0])) continue;
      const before = sentence.slice(Math.max(0, match.index - 12), match.index);
      const after = sentence.slice(match.index + match[0].length);
      // “水渍都没有” is postfix negation, not water suddenly appearing.
      // “水渍都没有洗干净” still asserts residue and must remain checked.
      if (isPostfixPropertyAbsence(after)) continue;
      if (/(?:如果|假如|若是|也许|或许|可能)[^，；。]{0,12}$/u.test(before)) continue;
      if (/(?:没有|并无|未见|不见|不曾|不会|不再|不)[^，；。]{0,4}$/u.test(before)) continue;
      matches.push({ evidence: sentence.trim(), fragment: match[0],
        ...(includePosition ? { index: match.index - sentence.indexOf(sentence.trim()), paragraphContext: paragraph } : {}) });
    }
  }
  return matches;
}

// Visual capability is a relation, not one global bag of capability words.
// Keep the local predicate and its named subject; illumination by a lamp
// cannot authorize glass improving eyesight, nor another item's night view.
function visualFunctionSubject(value = '') {
  return value.replace(/(?:本来|通常|一般|始终|已经|仍然|仍|还|也|就|能|能够|可以|足以|用来|用于|供人)+$/u, '')
    .split('的').at(-1)
    .replace(/^(?:这些|那些|该|此|这|那)(?:一)?(?:片|件|个|盏|块|副|台|种|类)?/u, '')
    .replace(/^一(?:片|件|个|盏|块|副|台|种|类)/u, '').trim();
}

function singleVisualAntecedent(evidence, clauseStart) {
  if (!clauseStart) return '';
  const previous = evidence.slice(0, clauseStart - 1).trim();
  // Bind only a single, completed perceptual object in this SAME sentence.
  // Never guess from the source's only tool or a previous sentence. A
  // second noun/coordinate object or intervening clause stays ambiguous.
  if (/[，,、]|和|与|及|还有|另外|旁边|一旁/u.test(previous)) return '';
  const perception = previous.match(/^我(?:正|仍|还|刚刚|刚)?(?:看着|看向|望着|望向|注视着|注视|盯着|看到|看见)(?:了)?([^。！？；]{1,40})$/u);
  if (!perception || currentSourcePresenceFacts([previous]).length !== 1) return '';
  return visualFunctionSubject(perception[1]);
}

function visualFunctionClaim({ evidence, fragment, index = 0 }) {
  const start = Math.max(evidence.lastIndexOf('，', index - 1), evidence.lastIndexOf(',', index - 1)) + 1;
  const tail = evidence.slice(index + fragment.length)
    .split(/[，,]|但(?:是)?|然而|不过|可是|却|随后|于是|并且/u)[0];
  const prefix = evidence.slice(start, index).split(/但(?:是)?|然而|不过|可是|却|随后|于是|并且/u).at(-1).trim();
  const clause = `${prefix}${fragment}${tail}`;
  const kind = /照明|照亮/u.test(fragment) ? 'illumination'
    : /视力|视觉|能见度/u.test(fragment) ? 'sight-enhancement'
      : /黑暗|漆黑|无光|全黑|暗处|夜视/u.test(clause) ? 'dark-view' : 'optical-view';
  const nominal = visualFunctionSubject(prefix);
  // Ordinary light makes nearby surfaces visible; an abstract realization
  // is not eyesight enhancement. Neither exemption governs another claim.
  if (kind === 'optical-view' && (/^(?:白光|灯光|光线|天光|阳光|柔光)$/u.test(nominal)
      && !/(?:十|百|千|\d+)米外|极远|远处的字迹/u.test(tail)
    || /^(?:自己(?:的)?|我(?:的)?)?(?:处境|心情|念头|处事|问题|道理|打算|想法)/u.test(tail))) return null;
  const subject = /^(?:它|其)$/u.test(nominal) ? singleVisualAntecedent(evidence, start)
    : !nominal || /^(?:我|你|他|她|我们|他们|她们|它们)$/u.test(nominal) ? '' : nominal;
  // A room's lit side may be personified as "letting me see". This is a
  // spatial visibility relation, not a tool changing eyesight. Require an
  // explicit spatial head (or its same-sentence half), and separately bind
  // its light/contrast to source observations below; unnamed tools do not
  // acquire an exemption just because their subject could not be resolved.
  const space = /^(?:(?:同一|这|那)(?:一)?(?:间|座|条|段|片|个)?|一(?:间|座|条|段|片|个))?(?:大厅|水厅|厅堂|厅|房间|空间|走廊|通道|水道|过道|角落)(?:的(?:这|那)?一侧)?(?:肯|愿意)?$/u;
  const side = /^(?:明亮的?|亮着的?|被光照亮的?)?(?:这|那)?一?(?:侧|边|处)(?:肯|愿意)?$/u;
  const ordinaryTarget = !/(?:十|百|千|\d+)米外|极远|远处的字迹|透过|穿透|遮挡/u.test(tail);
  const spatialVisibility = kind === 'optical-view' && ordinaryTarget
    ? /^(?:这|那)?一半(?:肯|愿意)?$/u.test(prefix) && space.test(evidence.slice(0, start - 1).trim())
      ? 'contrast' : space.test(prefix) || side.test(prefix) ? 'lit-space' : '' : '';
  return { kind, subject, spatialVisibility };
}

const WATER_BODY_PARTS = { 脚背: 'foot', 脚踝: 'ankle', 脚脖: 'ankle', 小腿: 'lower-leg', 腿肚: 'lower-leg',
  膝盖: 'knee', 膝头: 'knee', 大腿: 'upper-leg', 腰: 'waist', 腰际: 'waist', 腰部: 'waist',
  腹部: 'abdomen', 肚子: 'abdomen', 胸口: 'chest', 胸部: 'chest', 肩膀: 'shoulder', 肩头: 'shoulder',
  脖子: 'neck', 下巴: 'chin', 头顶: 'head' };
const BODY_EXTENT_NOUNS = Object.keys(WATER_BODY_PARTS).sort((a, b) => b.length - a.length).join('|');
const WATER_BODY_EXTENT = new RegExp(`(?:温水|池水|海水|水位|水面|水深|水)(?:(?:只|仅|才|已经|一直|始终|仍然|仍|还|刚|刚刚|此刻|现在|眼下|恰好|正好|大概|大约|最多|至多|最少|至少|深)(?:是|有|在|约)?){0,3}(?<relation>没过|漫过|淹过|淹没|淹到|淹至|高过|超过|齐(?:到)?|到(?:了)?|抵到|及|达到|浸到|高至)(?:了)?(?:我的|我|自己(?:的)?)?(?<part>${BODY_EXTENT_NOUNS})|(?:温水|池水|海水|水深|水)(?:(?:只有|仅有|只|仅|才|是|有)){0,2}(?<depthPart>${BODY_EXTENT_NOUNS})(?:那么|这么|般|的)?深`, 'gu');

function waterExtentProfiles(value = '') {
  return [...String(value).matchAll(WATER_BODY_EXTENT)].map((match) => ({ fragment: match[0], index: match.index,
    part: WATER_BODY_PARTS[match.groups.part || match.groups.depthPart],
    relation: /没过|漫过|淹过|淹没|高过|超过/u.test(match.groups.relation || '') ? 'above' : 'at',
    limit: /最多|至多/u.test(match[0]) ? 'maximum' : /最少|至少/u.test(match[0]) ? 'minimum' : 'level' }));
}

/** A visible pool and a deep-water warning give no actor-relative scale.
 * It must come from current sourced observations or an explicit server
 * settlement. Neither old prose nor a class/risk rule can grant "齐膝". */
export function findWaterBodyExtentIssues(narrative = '', card = {}) {
  const referents = buildReferentAuthority(card);
  const current = referents.typed ? referents.records.filter(({ kind }) => kind !== 'inventory' && kind !== 'legacy-context').map(({ text }) => text)
    : currentSourcePresenceFacts(card.levelFacts?.observationFacts ?? card.levelFacts?.allowedFacts ?? []);
  const settled = card.actionResolution?.authorized === true
    ? [card.result, card.authorizedConsequence, card.eventConstraint].filter((value) => typeof value === 'string') : [];
  if (card.imageItinerary && card.actionResolution?.authorized === true) {
    try {
      validateJourneyWritingRoute(card.imageItinerary).steps.forEach((step) => {
        if (typeof step.programSettled?.consequenceText === 'string') settled.push(step.programSettled.consequenceText);
      });
    } catch { /* Mutated/unvalidated route statements grant no scale. */ }
  }
  const sourceProfiles = [...current, ...currentSourcePresenceFacts(settled)].flatMap(waterExtentProfiles);
  const issues = [];
  const present = extractCurrentVisualEvidence(currentNarrativeText(narrative), {
    retainOriginal: true, visualTerms: ['水位', '水深', ...Object.keys(WATER_BODY_PARTS)] });
  for (const { text, originalText } of present) {
    // Conditions govern their dependent outcomes, including actor-relative
    // depth. A quoted survival warning remains knowledge, not current water.
    if (isKnowledgeRecallSentence(text) || hasLeadingKnowledgeCondition(text)
      || /^(?:只要|要是|假设|假使|倘使)/u.test(text.trim())) continue;
    for (const profile of waterExtentProfiles(text)) {
      if (sourceProfiles.some((source) => source.part === profile.part && source.relation === profile.relation
        && source.limit === profile.limit)) continue;
      issues.push({ identity: '未经确认的水深与身体位置关系', evidence: originalText || text,
        fragment: profile.fragment, pruneMode: 'sentence' });
    }
  }
  return issues;
}

function sourcedAmbientCoolSensation(evidence, observations) {
  const ambient = /(?:室内|屋内|房内|房间|空气|气温|环境|气候)[^。！？；，,]{0,40}(?:凉爽|微凉|清凉)/u;
  if (!assertedOccurrences(observations, ambient, /凉爽|微凉|清凉/u).length) return false;
  const clauses = evidence.split(/[，,]/u).filter(clause => /凉意/u.test(clause));
  return clauses.length > 0 && clauses.every(clause => {
    // Modest ordinary coolness is grounded by CURRENT ambient coolness.
    // This grants neither contact with an object, a floor/water temperature,
    // a new airflow, an injury nor a material's physical cooling mechanism.
    if (/(?:地砖|地面|砖石|石头|石面|水面|池水|水流|墙面|墙壁|瓷砖|金属|把手|瓶子|脚底|脚掌|掌心|指尖|指腹)/u.test(clause)) return false;
    if (/风|气流|(?:喷|吹|涌|灌|扑)(?:来|出|入|进|向)|(?:从|沿着?)[^，。；]{0,16}(?:透|传|渗|冒)/u.test(clause)) return false;
    if (/摸|触碰|抚过|按住|握住|浸入|沾上|结冰|冻|刺骨|刺痛|发麻|麻木|失去知觉|颤抖|打战/u.test(clause)) return false;
    return true;
  });
}

const STATIC_FOG_TERMS = /水雾|薄雾|雾气|雾汽|薄水膜/u;

function staticFogCarrier({ evidence, index, fragment }, materialBindings = []) {
  if (!Number.isInteger(index) || !/^(?:水雾|薄雾|雾气|雾汽|薄水膜)$/u.test(fragment)) return null;
  const carrier = parseSurfaceFilmCarrier({ evidence, index, fragment }, { materialBindings });
  if (carrier) return !hasPositiveFilmEvent({ evidence, index, fragment })
    && (carrier.name || carrier.material && carrier.materialCandidateCount === 0) ? carrier : null;
  const start = Math.max(evidence.lastIndexOf('，', index - 1), evidence.lastIndexOf(',', index - 1)) + 1;
  const next = evidence.slice(index + fragment.length).search(/[，,]/u);
  const end = next < 0 ? evidence.length : index + fragment.length + next;
  const prefix = evidence.slice(start, index).trim();
  const tail = evidence.slice(index + fragment.length, end);
  // Ambient fog is distinct from an attached surface film. It retains its
  // original predicate and cannot establish a wet wall, bottle or tile.
  if (!/^[。！？；\s]*$/u.test(tail)) return null;
  const amount = '(?:(?:一层|一片|薄薄的?|稀薄的?|细薄的?)\\s*)*';
  const steady = '(?:(?:始终|一直|仍然|依旧|都|均|全|总是)\\s*)*';
  const ambient = new RegExp(`^(?:(?:眼前|现在|此刻|这里)的?|这(?:个|间)的?)?(?:空气|房间|室内|屋内|房内|大厅|走廊|通道|这里|四周)(?:里|中|内)?${steady}(?:有|弥漫着?|笼罩着?|充满着?|布满着?)${amount}$`, 'u');
  // A static surface film may be naturally renamed. Ambient fog keeps the
  // actual sourced predicate; generic mist is not evidence of liquid film.
  if (ambient.test(prefix) && fragment !== '薄水膜') return {
    kind: 'ambient', name: 'current-environment', predicate: fragment === '雾汽' ? '雾气' : fragment,
  };
  return null;
}

function staticFogSourceSupport(observations, propertyAuthority, card) {
  const materialBindings = propertyAuthority.materialBindings;
  const currentFogFact = isCurrentFilmSourceFact;
  const carrierKey = (claim) => {
    if (!claim) return null;
    return claim.kind === 'surface' && !claim.name
      && !(claim.material && claim.materialCandidateCount === 0) ? null : claim;
  };
  const claims = [];
  const referents = buildReferentAuthority(card);
  // Typed production evidence still needs its valid current source role and
  // lineage; a copied observationFacts array cannot establish that authority.
  const currentFacts = referents.typed ? referents.records.flatMap(record => {
    if (record.kind === 'source-observation') {
      const units = (card.levelFacts?.writingUnits || []).filter(unit => unit.id === record.unitId && unit.sourceRef === record.sourceRef);
      return units.length === 1 ? [units[0].text] : [];
    }
    if (record.kind === 'source-image-observation') {
      const step = card.imageItinerary?.steps?.find(step => step.nodeId === record.regionId && step.assetHash === record.imageHash);
      return (step?.localFacts || []).filter(fact => currentSourcePresenceFacts([fact.text]).includes(record.text)).map(fact => fact.text);
    }
    return [];
  }) : observations;
  for (const fact of currentFacts) {
    if (!currentFogFact(fact)) continue;
    for (const occurrence of assertedOccurrences(fact, STATIC_FOG_TERMS, null, { includePosition: true })) {
      // Keep the whole sentence's qualifier while checking its local claim;
      // splitting a past/reported/other-room frame must not promote its tail.
      if (hasLeadingKnowledgeCondition(occurrence.evidence) || isKnowledgeRecallSentence(occurrence.evidence)
        || /曾经|过去|从前|昔日|当年|原先|原本|据说|听说|另一(?:间|个|处)|别处|其他(?:房间|区域)/u.test(occurrence.evidence)) continue;
      const claim = carrierKey(staticFogCarrier(occurrence, materialBindings));
      if (claim) claims.push(claim);
    }
  }
  return (occurrence) => {
    const claim = carrierKey(staticFogCarrier(occurrence, materialBindings));
    if (!claim) return false;
    // Named objects retain their whole literal name: one product's
    // bottle never establishes another bottle, or an unspecified bottle.
    return claims.some(source => source.kind === claim.kind && source.predicate === claim.predicate
      && (claim.name ? source.name === claim.name && (!source.surfacePart || source.surfacePart === claim.surfacePart)
        // The source may name tiles without identifying wall versus floor.
        // Repeating that SAME unresolved material asserts no chosen entity.
        // Never turn a multi-carrier ambiguity into a concrete permission.
        : source.name === null && source.materialCandidateCount === 0 && claim.materialCandidateCount === 0
          && source.materialLiteral === claim.materialLiteral && source.surfacePart === claim.surfacePart))
      || claim.kind === 'surface' && propertyAuthority.bindings.some(binding => binding.predicate === 'film'
        && (binding.carrier || binding.surface) === claim.name && currentFogFact(binding.sourceText)
        && (!binding.surfacePart || binding.surfacePart === claim.surfacePart)
        && ['source-observation', 'source-image-observation',
          'program-settlement', 'legacy-source'].includes(binding.kind));
  };
}

// A symptom and its site belong to the character's settled state, not to
// the scene's source facts. Check explicit current claims, not fear, a
// neutral sensation, someone else's body, or a past/comparative passage.
const LOCATED_SYMPTOM = /^(?:我(?:的|(?:仍|还)?(?:觉得|感到|感觉到))?|自己的)?(?<site>胸[口部膛腔]|头部|胃(?:部|里)?|腹部|小腿|脚踝|手腕)(?:的)?(?:(?:依然|仍然|仍|还|忽然|突然|一阵|有些|有点|有|在|又|隐隐|略感|微微|感觉到|感到|泛起|传来)){0,4}(?<symptom>不适(?:感)?|闷痛|刺痛|疼痛|发麻|麻木)/u;
const NON_ACTUAL_SYMPTOM_FRAME = /^(?:如果|假如|假设|倘若|一旦|万一|也许|可能|(?:我)?(?:担心|想象|猜想)|[“”「」『』"])/u;

function locatedSymptomClaims(text) {
  if (!/不适|闷痛|刺痛|疼痛|发麻|麻木/u.test(text)) return [];
  const projection = projectNarrativeMemorySpans(text);
  return reviewSentenceSpans(text).flatMap(span => {
    if (isKnowledgeRecallSentence(span.original) || /[“”「」『』"]/u.test(span.original)) return [];
    const comparisons = findComparisonScopeRanges(span.original);
    let hypothetical = false;
    return splitAssertionClauses(span.original).flatMap(clause => {
      const body = clause.text.trim();
      if (/^(?:然而|但(?:是)?|不过)?(?:现在|如今|眼下|此刻|实际(?:上)?)/u.test(body)) hypothetical = false;
      if (NON_ACTUAL_SYMPTOM_FRAME.test(body)) hypothetical = true;
      if (hypothetical) return [];
      const match = body.match(LOCATED_SYMPTOM);
      if (!match) return [];
      const after = body.slice(match[0].length);
      if (/^的(?:人|流浪者|患者|例子|风险)|^(?:都|已经|也|早就)?(?:消失了|缓解了|没了)$/u.test(after)
        || isPostfixPropertyAbsence(after)) return [];
      const relative = clause.start + clause.text.indexOf(body);
      const start = span.start + relative;
      if (!projection.current.some(part => start >= part.start && start + match[0].length <= part.end)
        || isWithinComparisonScope(comparisons, relative, relative + match[0].length)) return [];
      const site = match.groups.site.replace(/^胸[口部膛腔]$/u, '胸').replace(/^胃[部里]$/u, '胃');
      const symptom = match.groups.symptom.replace(/^不适感$/u, '不适').replace(/^发麻$/u, '麻木');
      return [{ site, symptom, span, fragment: match[0] }];
    });
  });
}

function findUnsettledBodySymptoms(narrative, card) {
  const settled = [card.result, card.authorizedConsequence, card.protagonist?.condition, card.protagonist?.continuity]
    .filter(Boolean).flatMap(value => locatedSymptomClaims(String(value)));
  return locatedSymptomClaims(narrative)
    .filter(claim => !settled.some(known => known.site === claim.site && known.symptom === claim.symptom))
    .map(({ span, fragment }) => ({ identity: '未经结算的身体症状', evidence: span.original, start: span.start,
      end: span.end, originalSha256: span.originalSha256, fragment, pruneMode: 'sentence' }));
}

export function findUnsupportedSceneAssertions(narrative, card = {}) {
  const facts = card.levelFacts?.allowedFacts;
  const bodyIssues = findUnsettledBodySymptoms(String(narrative), card);
  if (!Array.isArray(facts) || !facts.length) return bodyIssues;
  // Writing selection is intentionally small. Inspection must retain every
  // currently applicable source constraint, including ones late in an article.
  const currentFacts = selectWritingEvidence(facts, card, { maxFacts: Infinity }).facts;
  const corpus = [...currentFacts, ...(card.levelFacts.documentedObjects ?? []), card.previousContext || ''].join('；');
  const observations = Array.isArray(card.levelFacts.observationFacts)
    ? selectWritingEvidence(card.levelFacts.observationFacts, card, { maxFacts: Infinity }).facts : currentFacts;
  const observedCorpus = [...observations, card.entryPosition || '', card.currentPosition || ''].join('；');
  const visible = extractCurrentVisualEvidence(narrative, { retainOriginal: true,
    // Identity assertions must not evade inspection merely because the image
    // projection's general noun list omitted a synonym such as 阶梯.
    visualTerms: IDENTITIES.flatMap(({ pattern }) => [...String(narrative).matchAll(new RegExp(pattern.source, 'gu'))]
      .map((match) => match[0])),
  });
  const issues = [...findMaterialBindingIssues(narrative, card), ...findSurfacePropertyBindingIssues(narrative, card),
    ...findPresenceEvidenceIssues(narrative, { ...card, levelFacts: { ...card.levelFacts, allowedFacts: observations } }),
    ...findInventoryEvidenceIssues(narrative, card), ...findSourcePresenceContradictions(narrative, card),
    ...findWaterBodyExtentIssues(narrative, card), ...bodyIssues];
  // A hazardous level description is not evidence that this character has
  // already suffered an injury. Only the settled turn or previous state can
  // authorize severe symptoms in first-person prose.
  const bodyState = [card.previousContext, card.result, card.authorizedConsequence,
    card.protagonist?.condition, card.protagonist?.embodiedAnchor].filter(Boolean).join('；');
  for (const symptom of ['痉挛', '抽搐', '昏厥', '昏迷', '骨折', '咳血', '吐血']) {
    const pattern = new RegExp(symptom, 'u');
    if (pattern.test(bodyState)) continue;
    for (const { evidence, fragment } of assertedOccurrences(narrative, pattern)) {
      issues.push({ identity: '未经结算的身体症状', evidence, fragment, pruneMode: 'sentence' });
    }
  }
  for (const identity of IDENTITIES) {
    if (assertedOccurrences(observedCorpus, identity.pattern).length > 0) continue;
    for (const { text, originalText } of visible) {
      const match = text.match(identity.pattern);
      if (!match) continue;
      const prefix = text.slice(0, match.index);
      if (/(?:没有|不是|未见|不见|并无|看不到|不存在)(?:任何|新的|一片|一块)?$/u.test(prefix)) continue;
      issues.push({ identity: identity.label, evidence: originalText || text, fragment: match[0], pruneMode: 'sentence' });
    }
  }
  for (const family of ATTRIBUTE_FAMILIES) {
    const assertionScope = family.label === '磨损或污痕'
      ? { exclude: occurrence => genericCleaningCapabilityObject(occurrence) || nonMaterialLightGap(occurrence) }
      : family.label === '新增的形状变化' ? { exclude: ({ sentence, match }) => match[0] === '起伏'
        && (/^的?(?:呼吸|胸膛)/u.test(sentence.slice(match.index + match[0].length))
          || /(?:呼吸|胸膛)(?:的|微微)?$/u.test(sentence.slice(0, match.index))) }
      : family.visualFunction || family.label === '新增的水雾' ? { includePosition: true } : undefined;
    const sourceOccurrences = assertedOccurrences(observedCorpus, family.pattern, null, assertionScope);
    if (!family.visualFunction && sourceOccurrences.length > 0 && family.label !== '新增的水雾') continue;
    const sourceFunctions = family.visualFunction
      ? sourceOccurrences.map(visualFunctionClaim).filter(claim => claim && !claim.spatialVisibility) : [];
    const visibleLight = family.visualFunction
      && assertedOccurrences(observedCorpus, /亮斑|光斑|明亮|亮处|白光|天光|灯光|光线|光照|阳光/u).length > 0;
    const visibleContrast = visibleLight && assertedOccurrences(observedCorpus, /亮斑|光斑|明亮|亮处/u).length > 0
      && assertedOccurrences(observedCorpus, /较暗|昏暗|阴暗|暗处|黑暗/u).length > 0;
    const supportsStaticFog = family.label === '新增的水雾'
      ? staticFogSourceSupport(observations, buildSurfacePropertyAuthority(card), card) : null;
    for (const occurrence of assertedOccurrences(narrative, family.pattern, null, assertionScope)) {
      const { evidence, fragment } = occurrence;
      if (family.visualFunction) {
        const claim = visualFunctionClaim(occurrence);
        if (claim?.spatialVisibility === 'contrast' && visibleContrast
          || claim?.spatialVisibility === 'lit-space' && visibleLight) continue;
        if (!claim || claim.subject && sourceFunctions.some(source => source.kind === claim.kind && source.subject === claim.subject)) continue;
      }
      if (family.label === '新增的切入身体症状') {
        const symptom = fragment.match(/滞钝|眩晕|晕眩|恶心|麻木|刺痛|疼痛|耳鸣|失力/u)?.[0];
        if (symptom && bodyState.includes(symptom)) continue;
      }
      if (['湿润或水迹', '物体表面的湿润或水迹', '新增的水雾'].includes(family.label)
        && hasSupportedSurfaceProperty(family.label === '新增的水雾' ? occurrence.paragraphContext || evidence : evidence, fragment, card)) continue;
      if (supportsStaticFog?.(occurrence)) continue;
      if (fragment === '凉意' && family.label === '冷热气息' && sourcedAmbientCoolSensation(evidence, observedCorpus)) continue;
      // Mental metaphors do not assert load-bearing capacity.
      if (!family.visualFunction && family.label === '未验证的功能或安全结论' && /托住(?:视线|目光|迟疑|心情|念头)/u.test(evidence)
        && !/承重|身体|体重|落脚|支点|通行/u.test(evidence)) continue;
      issues.push({ identity: family.label, evidence, fragment, pruneMode: 'sentence' });
    }
  }
  // A known water/lighting law is not permission to invent a new encroaching
  // boundary in this turn. Stable ripples, a passing glance, and player
  // movement are different from an asserted change in the world's extent.
  const extentChange = /(?:水(?:面|位|体)?|雾|黑暗|阴影|墙(?:壁|面)?)[^。！？；，]{0,18}(?:一寸一寸|一点一点|一点点|逐渐|慢慢|不断)[^。！？；，]{0,12}(?:贴近|逼近|吞没|蔓延|升高|降低|扩张|收缩|向我|向这边)/u;
  const settledChanges = [card.result, card.authorizedConsequence, card.eventConstraint].filter(Boolean).join('；');
  if (!assertedOccurrences(observedCorpus, extentChange).length && !assertedOccurrences(settledChanges, extentChange).length) {
    for (const occurrence of assertedOccurrences(narrative, extentChange)) issues.push({ identity: '未经结算的场景范围变化',
      ...occurrence, pruneMode: 'sentence' });
  }
  issues.push(...findUnsupportedNegativeClaims(narrative, card));
  for (const rule of SOURCE_CONTRADICTIONS) {
    if (!rule.source.test(corpus)) continue;
    for (const { evidence, fragment } of assertedOccurrences(narrative, rule.assertion, rule.predicate)) {
      if (rule.scopedCleanCarrier && !hasPermanentCleanSurfaceConstraint(evidence, fragment, card, { sourcePattern: rule.source })) continue;
      issues.push({ identity: rule.label, evidence, fragment, pruneMode: 'sentence' });
    }
  }
  return issues;
}
