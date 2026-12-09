// A small server-authored allocation, not another model call or an outline to
// quote verbatim. Facts stay in the knowledge frame; these are references only.
import { areRuntimeFactsSemanticallyDuplicate, hasSourceQuantity } from '../runtime-fact-contract.js';
import { buildKnowledgeFrame, partitionKnowledgeUnits, partitionKnowledgeSentences } from './knowledge-frame.js';
const wordTerms = (value) => new Set([...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(String(value))]
  .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1)
  .map(({ segment }) => segment));

/** A writing slot is a subject/property focus, not a line in the archive.
 * This deliberately is NOT a truth/constraint deduplicator: original source
 * sentences, exceptions, quantities and uncertainty must survive. */
export function writingFactSignature(value = '') {
  const text = String(value || '').trim();
  const frame = buildKnowledgeFrame([text]);
  const role = Object.entries(frame).find(([, facts]) => facts.length)?.[0] || 'environment';
  const leadingScope = text.match(/^(?:(?:若|如果|假如|一旦|当|倘若|只有|仅当|仅在|只在|除非|夜间|夜晚|白天|白日|入夜|黎明|黄昏|午夜)[^，,。；]{0,100}|在(?:某些|一些|部分|少数|特定|更开阔的|较小的)[^，,。；]{0,30}(?:区域|房间|情况下))/u)?.[0] || '';
  const namedRegion = text.match(/^(?:在|位于|从)?([\p{Script=Han}]{1,8}(?:区|区域|地带|内部|底部|深处))(?:的|中|内|里|[，,])/u)?.[1] || '';
  const scope = `${leadingScope}|${namedRegion}`;
  const dimensions = [];
  const water = /海面|海水|海洋|海浪/u.test(text) ? 'sea'
    : /水面|水体|温水|液体表面|涟漪|水波|微波|水温|各处的水/u.test(text) ? 'water' : '';
  if (water) {
    // Merely naming a ripple in a SOUND assertion is not a second motion
    // fact. Keep sound and temperature as distinct predicates.
    if (/(?:起伏|荡漾|波动|荡着|平静|静止|波浪|海浪|涟漪)/u.test(text)
      && (!/无声|声音|水声|噪音|荡漾声/u.test(text) || /(?:表面|水面|海面).{0,12}(?:一直|始终|永远|起伏|荡漾|荡着|保持平静)/u.test(text))) dimensions.push(`${water}:motion`);
    if (/水温|温水|温度|不冷不热|冰冷|温热/u.test(text)) dimensions.push(`${water}:temperature`);
    if (/无声|声音|水声|噪音|荡漾声/u.test(text)) dimensions.push(`${water}:sound`);
    if (/颜色|蓝绿|色调/u.test(text)) dimensions.push(`${water}:color`);
  }
  const wall = /墙面|墙壁|墙纸|壁纸/u.test(text);
  const floor = /地面|地板|桥面|路面/u.test(text);
  // A material used on multiple subjects cannot absorb a single-subject
  // assertion and silently transfer it to the other surfaces.
  if (wall && !floor && /铺|覆盖|贴|粉刷|材质|颜色|白色|泛黄/u.test(text)) dimensions.push('wall:surface');
  if (floor && !wall && /铺|覆盖|拼接|材质|缝隙/u.test(text)) dimensions.push('floor:surface');
  // Room illumination, its distribution and continuous power are one
  // writing focus. Keeping two halves in separate slots previously displaced
  // a different, source-supported surface from the weak writer's packet.
  if (!wall && !floor && /光照|光线|灯光|白光|灿若白昼/u.test(text)
    && !/水面|水体|海面|镜面|反射|倒影/u.test(text)) dimensions.push('space:illumination');
  if (/绳子|绳索/u.test(text) && /连接|系在|穿过|另一头|垂向/u.test(text)) dimensions.push('rope:connection');
  return { role, scope, dimensions };
}

/** Consolidate the FINAL priority list before enforcing the writer limit.
 * Overlapping focuses share one slot, retaining complete source statements.
 * Never synthesize an unqualified sentence out of conditional clauses, nor
 * drop a safety/unknown/quantity attribute merely because vocabulary overlaps.
 * Validation/UI continue to use the untouched archive, not these bundles. */
export function consolidateWritingFacts(facts = [], { limit = 8, maxChars = 1300 } = {}) {
  const bundles = [];
  const exact = new Set();
  for (const value of facts) {
    const text = String(value || '').trim();
    const key = text.replace(/[\s。！？；，,]+/gu, '');
    if (!key || exact.has(key)) continue;
    exact.add(key);
    const signature = writingFactSignature(text);
    const safety = /必须|务必|禁止|不得|严禁|请勿|否则|危险|风险|致命|伤害|溺|迷失|迷路/u.test(text);
    // Safety and historical/uncertain claims never merge with scenery. A
    // conditional bundle may only share a byte-for-byte identical scope.
    const bundle = !safety && signature.dimensions.length
      ? bundles.find((prior) => !prior.safety && prior.signature.role === signature.role
        && prior.signature.scope === signature.scope
        && signature.dimensions.some((dimension) => prior.signature.dimensions.includes(dimension))) : null;
    if (bundle) {
      // Subsumption is safe only for a complete identical statement, not a
      // fuzzy similarity score (which loses negations/conditions/attributes).
      const statements = text.match(/[^。！？]+[。！？]?/gu) || [text];
      for (const statement of statements) {
        // An atomized A。B。 and the source's original A，B。 are the same
        // conjunction, not three independent discoveries. Compare complete
        // punctuation-delimited clauses only; no fuzzy overlap, word deletion
        // or removal of quantities/negations/conditions is permitted.
        const clauses = (item) => item.split(/[，,。！？；;]/u).map((part) => part.trim()).filter(Boolean);
        const hasSequence = (haystack, needle) => needle.length > 0 && haystack.some((_, start) =>
          needle.every((part, offset) => haystack[start + offset] === part));
        const next = clauses(statement);
        if (bundle.statements.some((prior) => hasSequence(clauses(prior), next))) continue;
        bundle.statements = bundle.statements.filter((prior) => !hasSequence(next, clauses(prior)));
        bundle.statements.push(statement);
      }
      bundle.signature.dimensions = [...new Set([...bundle.signature.dimensions, ...signature.dimensions])];
    } else bundles.push({ signature, safety, statements: text.match(/[^。！？]+[。！？]?/gu) || [text] });
  }
  const chosen = [];
  let chars = 0;
  for (const bundle of bundles) {
    const text = bundle.statements.map((statement) => /[。！？]$/u.test(statement) ? statement : `${statement}。`).join('');
    if (chosen.length >= limit || chars + text.length > maxChars) continue;
    chosen.push(text); chars += text.length;
  }
  return chosen;
}

/** Writer allocation only: choose an existing complete representative of a
 * repeated unqualified property. It never edits a statement or changes the
 * validation archive. Distinct conditions, rules, attribution, quantities,
 * negations and extra property dimensions remain separate candidates. */
export function selectRepresentativeWritingFacts(facts = [], { sourceRoleForFact = null } = {}) {
  const selected = [];
  const exact = new Set();
  const propertyValueKey = (text, signature) => {
    const colors = [...new Set(text.match(/白(?:色|瓷砖|砖)|黑色|灰色|暗黄|黄色|红色|蓝绿(?:色)?|蓝色|绿色|紫色/gu) || [])]
      .map((color) => /^白/u.test(color) ? '白' : color.replace(/色$/u, '')).sort();
    const materials = [...new Set(text.match(/瓷砖|瓷面|混凝土|水泥|石砖|金属|木板|木质|玻璃/gu) || [])]
      .map((material) => material === '瓷面' ? '瓷砖' : material === '木质' ? '木板' : material).sort();
    const motion = signature.dimensions.some((value) => value.endsWith(':motion'))
      ? /平静|平穩|静止|静谧/u.test(text) ? 'calm'
        : /巨浪|波浪|海浪/u.test(text) ? 'waves'
          : /涟漪|微波|轻微起伏/u.test(text) ? 'ripples' : 'other-motion' : '';
    const intensity = /强烈|剧烈|巨大/u.test(text) ? 'strong' : /轻微|微弱|微波|微小/u.test(text) ? 'slight' : '';
    return `${colors.join(',')}|${materials.join(',')}|${motion}|${intensity}`;
  };
  for (const value of facts) {
    const text = String(value || '').trim();
    const exactKey = text.replace(/[\s。！？；，,]+/gu, '');
    if (!exactKey || exact.has(exactKey)) continue;
    exact.add(exactKey);
    const signature = writingFactSignature(text);
    const role = typeof sourceRoleForFact === 'function' ? sourceRoleForFact(text) : signature.role;
    const isObservation = Array.isArray(role) ? role.length === 1 && role[0] === 'observation'
      : ['observation', 'environment'].includes(role);
    const predicate = text.replace(/不冷不热|来历不明|来源不明|原因不明/gu, '');
    const protectedStatement = !isObservation || signature.role !== 'environment' || signature.scope.replace(/\|/gu, '')
      || /必须|务必|禁止|不得|严禁|请勿|否则|危险|风险|致命|伤害|溺|迷失|迷路|只有|仅|除|例外|但是|然而|不过|但|却/u.test(text)
      || /不|未|无|非/u.test(predicate) || hasSourceQuantity(predicate);
    const key = !protectedStatement && signature.dimensions.length
      ? `${signature.role}|${signature.scope}|${[...signature.dimensions].sort().join(',')}|${propertyValueKey(text, signature)}` : '';
    const score = text.length + (/一直|始终|永远|恒定|永不停歇/u.test(text) ? 16 : 0)
      + (/来历不明|来源不明|原因不明/u.test(text) ? 8 : 0);
    const prior = key ? selected.findIndex((item) => item.key === key) : -1;
    if (prior < 0) selected.push({ text, key, score });
    else if (score > selected[prior].score) selected[prior] = { text, key, score };
  }
  return selected.map(({ text }) => text);
}

function factFamily(text) {
  if (/必须|务必|不得|禁止|不建议|危险|风险|致命|伤害|迷失|迷路|溺死|溺亡|规则|结算|扫码|扫描|免费|支付/u.test(text)) return 'rule';
  if (/实体|怪物|居民|流浪者|守卫|人影/u.test(text)) return 'entity';
  if (/资源|补给|食物|饮水|杏仁水|药品|电池/u.test(text)) return 'resource';
  if (/声音|水声|人声|回声|噪音|消音|无声/u.test(text)) return 'sound';
  if (/涟漪|水波|微波|波浪|海浪/u.test(text)) return 'motion';
  if (/蓝绿色|蓝绿|颜色|色调/u.test(text)) return 'color';
  // Classify the physical subject before incidental adjectives such as
  // “光洁” or “白色”; otherwise a tile fact steals the light/sensory slot
  // and the genuinely different risk fact is never allocated.
  if (/阶梯|台阶|深井|门洞|入口|出口/u.test(text)) return 'passage';
  if (/柱子|立柱/u.test(text)) return 'column';
  if (/铁环|绳子|绳索|木桩|门|机器|设备|长凳|亭|檐口|建筑/u.test(text)) return 'object';
  if (/(?:桥面|地面|墙面|墙壁|天花板|水面|路面|木板|瓷砖|瓷面|缝隙|材质)/u.test(text)) return 'surface';
  if (/光|明亮|黑暗|昏暗/u.test(text)) return 'light';
  if (/温度|水温|温水|冷|热/u.test(text)) return 'temperature';
  if (/颜色|气味|风|湿意|震动/u.test(text)) return 'sensory';
  if (/通向|相连|路线|入口|出口|走廊|通道|廊道|长度|距离|三十步|尽头|(?:向|往)[东南西北前后左右]/u.test(text)) return 'route';
  return 'other';
}

const SOURCE_VOICE = /(?:研究表明|研究者|本档案|档案撰写|逐字转录|收录入档案|收录.{0,8}档案|据信|理论和猜想|没有人能够说明|无人清楚|流浪者.{0,16}报告称|报告称|探索中.{0,16}报告|所有.{0,18}尝试.{0,12}证明|以现有(?:的)?技术|自有章法|某种秩序|设计理念|作用难以确认|每个区域.{0,16}尺寸与结构|建筑结构多变|标准尺寸.{0,18}普通泳池|显然.{0,24}绝非|这段文本.{0,16}广为流传|探索团体|抒发.{0,12}欲望)/u;
const DEVELOPMENT_UNSUITABLE = /(?:化合物|泻盐|放松效果|肌肉的舒张|身体疼痛|据推测|现有的理论|有可能是|可能是从|原因目前|仍在调查|可靠的结论|自圆其说|从未出现过|所谓的[“"]?作用|特殊效应|真正地折服|引人入胜|无瑕疵|无缺憾|难以言说|一位探索者|个体之间|他们也许|逐渐感到平静|^简而言之|^我|对我而言)/u;

const RESOURCE_STATE_SUBJECT = /资源|食物|饮水|水源|物资|补给|电力|照明|氧气/u;
const ADVICE_SAFETY = /必须|务必|禁止|不得|严禁|请勿|否则|危险|风险|致命|死亡|伤害|受伤|有毒|溺|迷失|失温|未经允许|避免|躲开|避开/u;
const ADVICE_LEVEL_REFERENCE = '(?:Level\\s+(?:[A-Za-z]+-)?[+-]?\\d+(?:\\.\\d+)?|层级[+-]?\\d+(?:\\.\\d+)?)';
const DEPARTURE_RECOMMENDATION = new RegExp(`^(?:(?:切入|来到|进入)(?:这里|此处|该层级|本层级|${ADVICE_LEVEL_REFERENCE})的)?(?:流浪者|您|你|访客)?(?:应当|应该|应|最好)?(?:在[^，,。；;]{1,16}后)?(?:尽早|尽快|及时|早些)?(?:离开|返回)(?:此地|这里|此处|该层级|本层级|营地|${ADVICE_LEVEL_REFERENCE})?(?:[，,](?:不要|勿)(?:做)?(?:长久|长时间|过久|长期)(?:的)?(?:逗留|停留))?[。！？]?$`, 'u');

// A narrow declarative cause, not the author's proposed next player action.
// Do not remove certainty, degree, quantity, a trigger or a safety consequence.
function resourceAdvicePremise(value = '') {
  const text = String(value).trim();
  const frame = buildKnowledgeFrame([text]);
  if (frame.reported.length || frame.conditional.length || frame.uncertain.length || ADVICE_SAFETY.test(text)) return '';
  const match = text.match(/^(?:然而|不过|因此|所以)?[，,]?\s*(?:因为?|由于)(其|这里的?|此处的?|该区域的?)?([\p{Script=Han}]{2,24}?)(?:的)?(极度|严重|十分|相对|较为|略显|非常)?(匮乏|缺乏|不足|短缺|稀少|有限)[，,]\s*(?:我们|我方)(?:建议|推荐|劝告)(.+)$/u);
  // Only a complete, non-binding departure recommendation can be omitted.
  // Unknown advice is retained, not made safe by an ever-growing word list.
  if (!match || !RESOURCE_STATE_SUBJECT.test(match[2]) || !DEPARTURE_RECOMMENDATION.test(match[5])
    || /该区域/u.test(match[1] || '')
    || /并非|不是|未必|没有|并不|不算|并未|^无|^未|^不/u.test(match[2])) return '';
  return `${match[1] === '其' ? '' : match[1] || ''}${match[2]}${match[3] || ''}${match[4]}。`;
}

function splitResourceAdviceForWriter(value) {
  const frame = buildKnowledgeFrame([value]);
  if (frame.reported.length || frame.conditional.length || frame.uncertain.length) return [value];
  const pieces = [...String(value).matchAll(/[^。！？]+[。！？]?/gu)];
  const result = []; let start = 0;
  for (const piece of pieces) {
    if (!resourceAdvicePremise(piece[0])) continue;
    if (piece.index > start) result.push(value.slice(start, piece.index));
    result.push(piece[0]); start = piece.index + piece[0].length;
  }
  if (!result.length) return [value];
  if (start < value.length) result.push(value.slice(start));
  return result;
}

export function isSourceResourceConstraint(value = '') {
  const text = String(value).trim();
  return RESOURCE_STATE_SUBJECT.test(text) && /匮乏|缺乏|不足|短缺|稀少|有限/u.test(text)
    && !/建议|推荐|劝告/u.test(text);
}

export function isOpenSourceAvailability(value = '') {
  const text = String(value).trim();
  const frame = buildKnowledgeFrame([text]);
  return factFamily(text) === 'resource' && !frame.reported.length && !frame.conditional.length && !frame.uncertain.length
    && /(?:总能|始终能|随时能)在[^。！？]{1,40}(?:边缘|表面|台面|架上|上|旁|边)找到/u.test(text)
    && !/柜内|柜中|柜子内|柜子里|抽屉|箱内|箱中|密封|上锁|打开|开启|进入|翻找|搜索|搜寻/u.test(text);
}

function prepareDevelopmentSentence(sentence = '') {
  const source = sentence.trim();
  const premise = resourceAdvicePremise(source);
  if (premise) return premise;
  if (/^(?:在(?:此|这种情况下)[，,]?.{0,15}(?:小编|我们).{0,24}(?:推荐|介绍|提醒)|好了[，,]|以上就是|更多推荐|感兴趣的(?:朋友|读者))/u.test(source)
    && !/必须|务必|禁止|不得|请勿|否则/u.test(source)) return '';
  // Credits and asset URLs describe the article's media, not this visit.
  // Check before punctuation atomization so a URL suffix cannot survive.
  if (/^(?:图片出处|图片来源|图像来源|图源|圖源|原始来源|作者|译者|著作权|许可协议)[：:]|^本(?:照片|图片|图像).{0,60}(?:拍摄|来源|来自|授权)|^这里(?:其中|某一).{0,25}的(?:照片|图片|图像)[。]?$/u.test(source)) return '';
  if (/(?:https?|ftp)[：:]\/\//iu.test(source)
    && !/(?:屏幕|告示|标牌|墙上|招牌).{0,16}(?:显示|写着|印着|刻着)/u.test(source)) return '';
  const historical = /明确的文字记录|(?:根据|基于).{0,12}(?:史料|记载)|(?:目前|现有).{0,8}(?:学者|研究者)|理论上不应该属实/u.test(source);
  if (historical) {
    // A historical paragraph can still contain a complete present-day
    // physical sentence. Keep that clause, not the origin story before it.
    const present = source.match(/[，,](如今|现在)(.+)$/u);
    if (present) return `${present[1]}${present[2]}`;
    return '';
  }
  // The content of an instruction list is the rule. Removing or splitting
  // its heading would leave an affirmative act, or an empty prohibition.
  const directive = source.match(/^(?:请勿|禁止|不得)(?:做出|进行|从事)?(?:以下|下列)(?:行为|活动|操作)[：:]\s*(.+?)[。！？!?]?$/u);
  if (directive) return `禁止${directive[1].replace(/[。！？!?]+$/u, '')}。`;
  if (/^(?:请勿|禁止|不得)(?:做出|进行|从事)?(?:以下|下列)(?:行为|活动|操作)[：:]?\s*[。！？!?]?$/u.test(source)) return '';
  // A discarded research/diary claim cannot donate its colon suffix as an
  // established fact. Preserve actual concrete rules later in the sentence.
  if (/^(?:据推测|据研究|根据化验分析|虽然.{0,40}(?:暗示|创造|由.{0,10}创作))/u.test(source)
    && !/必须|禁止|不得|请勿|离开前.{0,12}扫描/u.test(source)) return '';
  return source
    .replace(/^([^，。]{2,8})是我们(?:友善|友好|热情|好客).{0,8}[，,](?=会|能|可以)/u, '$1')
    .replace(/[，,]并欢迎[^。]{0,35}(?:光临|来到)(?:本店|这里)[。]?$/u, '。')
    .replace(/^与(?:它|其|此处|这里|这些房间)此前被确认的形式相似[，,]\s*/u, '')
    .replace(/^由于(?:这一点|这一原因)[，,]\s*以及/u, '由于')
    .replace(/^由于(?:这一点|这一原因)[，,]\s*/u, '')
    .replace(/^以至于(?=可能|顺着|沿着)/u, '')
    .replace(/^(?:如前所述|为弥补这一点|出于某种原因)[，,]\s*/u, '')
    .replace(/^我们决定(?=店内|这里|本店)/u, '')
    .replace(/^观察到(?=部分区域|某些区域|墙|水|地面)/u, '')
    .replace(/但遗憾的是[，,]\s*/gu, '');
}

export function isSourceAddressOrDocumentProse(text = '') {
  const source = String(text).trim();
  // These grammatical subjects address the reader or describe the article,
  // not the room. They remain untouched in the archive and introduction.
  // A real inscription still has a physical subject and is not filtered.
  if (/^(?:受[^。！？]{0,45}影响[，,])?(?:本|此)(?:文档|文章|页面|档案)(?:的)?(?:内容|文字|信息)?/u.test(source)) return true;
  if (/^(?:(?:我们|我方)[^，。！？]{0,10})?(?:永远)?(?:期待|恭候|欢迎)[^。！？]{0,25}(?:阁下|光临|到来|多时)|^(?:我们|我方)在此恭候/u.test(source)) return true;
  const instruction = /^(?:然后|最后|现在|接下来)[，,]?(?:重新)?开始[^。！？]{0,25}(?:你的|您的|阁下的)[^。！？]{0,25}[吧哦呀啊！!]/u.test(source);
  const reactionQuestion = /(?:感觉|感受)[^。！？]{0,25}(?:不是吗|对吗)[？?]$/u.test(source);
  return instruction || reactionQuestion || /^——[^。！？]{0,20}(?:你的|您的)/u.test(source);
}

function isIndependentDevelopmentFact(text = '') {
  if (isSourceAddressOrDocumentProse(text)) return false;
  if (/(?:后室|层群).{0,12}第\s*[\d一二三四五六七八九十百千万零〇两]+\s*层|^这里是.{0,12}第\s*\d+\s*层/u.test(text)) return false;
  // A demonstrative caption names an illustration, not an object currently
  // present. It has no assertion predicate and cannot seed scene props.
  if (/^(?:该|此|这[一种]?|上述)(?:特性|效应|现象|性质)(?:下|中|作用下)的[^，。！？]{1,30}[。]?$/u.test(text)) return false;
  // An unnamed "this little fellow" is illustration copy, not authority to
  // invent its body, identity or behaviour. Preserve the untouched archive.
  if (/^(?:这个|那个)[^，。！？]{0,8}(?:家伙|东西|玩意儿?|存在)/u.test(text)
    && !/叫作|称为|名为|名叫|名字是/u.test(text)) return false;
  // Addressed closing instructions are not completed player actions or proof
  // that the mentioned equipment is present. Concrete safety rules remain.
  if (/^(?:用|拿|把|将)[^。！？]{0,28}(?:你的|您的)(?:身子|身体|衣服|衣物)/u.test(text)
    && !/必须|禁止|不得|否则|危险|风险|死亡|伤害/u.test(text)) return false;
  // Taxonomy of an unseen depth/time is not the current visible arrangement.
  if (/目前可将|根据.{0,10}(?:深度|时间|难度|类型).{0,6}划分/u.test(text)) return false;
  // Source narration about explaining the archive has no scene predicate.
  // Do not use “我们/您” as a blanket reject: they can introduce a real rule.
  if (/^(?:您好|欢迎(?:查阅|阅读)|请允许.{0,12}介绍|(?:显然[，,])?我们.{0,12}(?:提醒|介绍)|本店刚刚开业|违规毫无必要)/u.test(text)) return false;
  if (/^(?:我们|此处|这里).{0,16}(?:场所|小店|地方).{0,16}(?:应当了解|奇特之处|特殊之处|怪异特殊)|官方文档|特此.{0,12}(?:提醒|介绍)/u.test(text)) return false;
  const concreteRule = /必须|禁止|不得|否则|结算|扫描|扫码|警告|惩罚|代价/u.test(text);
  if (!concreteRule && (/(?:是|也是)(?:我们|这里).{0,12}(?:友善|友好|热情|好客)/u.test(text)
    || /^(?:请|请您|您(?:应当|应该|需要)).{0,12}(?:友善|友好|尊重|善待).{0,12}(?:他|她|他们|职员|员工|顾客)/u.test(text))) return false;
  // A modifier/comparison without its main clause cannot identify a visible
  // object. Keep predicates with a concrete subject and complete rules.
  if (/^(?:与(?:它|其|此|这).{0,30}(?:相似|相同|一致)|(?:因为|由于|为弥补|以便|以至于)(?:这|此|上述|这一|该))[^，。]*[。]$/u.test(text)) return false;
  if (/^(?:这些|这类|那些|该|此)(?:区域|物品|东西|现象|行为|情况|特征|存在).{0,55}[。]$/u.test(text)) return false;
  if (/^(?:他|她|它|他们|她们|它们)(?:是|为|会|始终|可能|已经|并|也|既)/u.test(text)) return false;
  if (/(?:人员报告.{0,25}接触|被报告发现.{0,25}(?:假定|假设))/u.test(text)) return false;
  return true;
}

function sceneDetailPriority(text) {
  if (/离开(?:前|之前).{0,35}(?:必须|务必|扫描|扫码|结算)|(?:必须|务必).{0,25}(?:扫描|扫码|结算)|所有.{0,18}(?:商品|物品).{0,12}免费/u.test(text)) return 5;
  // A rare, visible shape or color gives the writer a scene. Generic room
  // adjectives and two formulations of the same silence do not.
  if (/柱子|立柱|阶梯|台阶|深井/u.test(text)) return 4;
  if (/迷路|溺亡|溺死|致命|危险|风险|蓝绿色|蓝绿/u.test(text)) return 3;
  if (/完全黑暗|突然熄灭|忽明忽暗/u.test(text)) return 2;
  if (/铁环|木桩|长凳|相框|门洞|标识|白瓷砖/u.test(text)) return 1;
  return 0;
}

function splitFactSentence(sentence = '') {
  const terminal = /[。！？!?]$/u.test(sentence) ? sentence.at(-1) : '。';
  const body = sentence.replace(/[。！？!?]+$/u, '').trim();
  // A sign's text (or a speaker's statement) is evidence of that message,
  // not authority for its contents. Keep its carrier and attribution.
  if (/(?:写着|印着|刻着|标着|显示|播放|记载|声称|宣称|说道|说)[：:]/u.test(body)) return [`${body}${terminal}`];
  // One leading condition governs everything that follows. Atomizing the
  // water/light clauses must not quietly turn a conditional into a fact
  // about the current visit.
  if (/^(?:若|如果|假如|一旦|当|倘若|只有|仅在|尽管|虽然|即使|即便|夜间|白天|白日|入夜|在(?:少数|某些|部分|特定).{0,10}(?:区域|报告|情况下))/u.test(body)) {
    return [`${body}${terminal}`];
  }
  const semicolonParts = [];
  for (const part of body.split(/[；;]/u).map((item) => item.trim()).filter(Boolean)) {
    // An exception is part of the preceding claim. Splitting it off taught
    // the writer the false absolute (“only white”) while dropping the
    // blue-green water exception.
    if (/^(?:唯一的?例外|例外(?:是|为)|但(?:唯一)?例外)/u.test(part) && semicolonParts.length) {
      semicolonParts[semicolonParts.length - 1] += `；${part}`;
    } else semicolonParts.push(part);
  }
  return semicolonParts.flatMap((part) => {
    const colonParts = part.split(/[：:]/u).map((item) => item.trim()).filter(Boolean);
    const clauses = colonParts.length > 1 && colonParts.every((item) => item.length >= 8) ? colonParts : [part];
    return clauses.flatMap((clause) => {
      if (clause.length < 25) return [clause];
      // Contrast clauses qualify the same fact. Splitting before 而/但/却
      // strands the exception and can turn a conditional rule into an
      // invented absolute.
      const commaParts = clause.split(/，(?=(?:整个|这里|其中|一些|另一些|其他|墙|水|光|柱|阶梯))/u)
        .map((item) => item.trim()).filter(Boolean);
      // The comma closes a qualifier, not a standalone fact. Splitting
      // “除人声以外，这里无噪音” silently loses the exception and its predicate.
      const dependentPrefix = commaParts.some((item, index) => index < commaParts.length - 1
        && /^(?:除|除了)|(?:据报告|据记录|据调查|经检测|经估测)$/u.test(item));
      return !dependentPrefix && commaParts.length > 1 && commaParts.every((item) => item.length >= 8) ? commaParts : [clause];
    });
  }).map((part) => `${part.replace(/[。！？!?]+$/u, '')}${terminal}`);
}

function normalizeDevelopmentText(value = '') {
  return String(value)
    // This is a source anchor, not the novel. Do not paraphrase away global
    // scope, numbers, partial distributions, prohibitions or uncertainty to
    // make it sound literary. The realtime writer supplies the prose voice.
    .replace(/^(?:有趣的是|值得注意的是)[，,:：]?\s*/u, '')
    .replace(/这里(?:内部|内)的/gu, '这里的')
    .replace(/这里(?:内部|内)/gu, '这里')
    .replace(/这里中/gu, '这里')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function atomizeDevelopmentFacts(facts = []) {
  let namedSubject = '';
  return facts.flatMap(partitionKnowledgeUnits).flatMap((value, sourceIndex) => {
    let source = String(value || '').trim();
    if (!source) return [];
    // A possible perception-list keeps its parent qualification; do not let
    // colon/comma atomization donate its example as today's physical event.
    if (/(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(source)) return [];
    // A source's history can end in an explicit independent present clause.
    // A witness account cannot donate that clause as direct observation.
    const present = /史料|当年|昔日/u.test(source)
      && !/(?:流浪者|探索者|人员|有人).{0,12}(?:报告|声称|称|宣称)/u.test(source)
      ? source.match(/[，,](如今|现在)(.+)$/u) : null;
    if (present) source = `${present[1]}${present[2]}`;
    if (buildKnowledgeFrame([source]).reported.length) {
      // Keep concrete past demonstrations intact; broad evaluative reports
      // remain excluded by SOURCE_VOICE instead of stealing scene slots.
      const reported = /曾|某流浪者|数名流浪者|随后|最终|此后/u.test(source);
      return [{ text: normalizeDevelopmentText(source), sourceIndex, atomIndex: 0, reported }];
    }
    const sentences = partitionKnowledgeSentences(source).flatMap(splitResourceAdviceForWriter);
    return sentences.flatMap((sentence, sentenceIndex) => {
      let prepared = prepareDevelopmentSentence(sentence);
      const explicitSubject = prepared.match(/^([^，。:：]{2,8})是(?:一个|一名|一种|一位|人形|人类)/u);
      if (explicitSubject) namedSubject = explicitSubject[1];
      if (namedSubject && /^他(?:是|会|始终|已经|并|也)/u.test(prepared)) prepared = prepared.replace(/^他/u, namedSubject);
      else if (!explicitSubject) namedSubject = '';
      return splitFactSentence(prepared)
        .map((text, atomIndex) => ({ text: normalizeDevelopmentText(text), sourceIndex, atomIndex: sentenceIndex * 10 + atomIndex }));
    });
  }).filter(({ text, reported }) => (text.length >= 8 || isSourceResourceConstraint(text) || /^(?:禁止|必须|不得|请勿).{3,}/u.test(text))
    && !/^(?:资源|資源|生存难度|生存難度|笔记复原)[：:]/u.test(text)
    && (reported || !SOURCE_VOICE.test(text))
    && !DEVELOPMENT_UNSUITABLE.test(text)
    && isIndependentDevelopmentFact(text));
}

export function selectDevelopmentFacts(facts = [], action = '', limit = 8, { distinctFamiliesOnly = false, isPreviouslyProvided = null } = {}) {
  const unique = [];
  for (const candidate of atomizeDevelopmentFacts(facts)) {
    const same = unique.findIndex((prior) => areRuntimeFactsSemanticallyDuplicate(prior.text, candidate.text));
    if (same < 0) unique.push(candidate);
    else if (candidate.text.length > unique[same].text.length) unique[same] = candidate;
  }
  let candidates = unique.map((candidate, index) => ({
    ...candidate, index: index + 1,
  }));
  const visualObservation = /观察|查看|端详|凝视|留意|辨认/u.test(action)
    && !/触摸|触碰|试温|测温|温度|水温|冷热|气味|闻/u.test(action);
  if (visualObservation) {
    // A sentence can state both temperature and visible surface motion.
    // Do not discard its ripples merely because it also names warm water.
    const visibleCandidates = candidates.filter(({ text }) => !/温度|水温|不冷不热|气味|气息/u.test(text)
      || /微波|涟漪|水波|表面.{0,8}(?:起伏|波动)/u.test(text));
    if (visibleCandidates.length >= Math.min(3, limit)) candidates = visibleCandidates;
  }
  const query = action.replace(/检查|观察|确认|继续|表面|连接|关系/gu, ' ');
  const semanticAliases = [
    ...(/水池|水面|水体|温水|涟漪|水波/u.test(query) ? ['水池', '水面', '水体', '温水', '水温', '水波', '涟漪'] : []),
    ...(/走道|走廊|通道|廊道|路线|相连/u.test(query) ? ['走道', '走廊', '通道', '廊道', '路线', '相连'] : []),
  ];
  const segmented = [...new Set([
    ...[...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(query)].map(({ segment }) => segment),
    ...query.split(/[\s与和、的]+/u),
    ...semanticAliases,
  ])].filter((term) => term.length > 1);
  const ranked = [...candidates].map((candidate) => ({
    ...candidate,
    family: factFamily(candidate.text),
    vocabulary: wordTerms(candidate.text),
    relevance: segmented.filter((term) => candidate.text.includes(term)).length,
    detailPriority: sceneDetailPriority(candidate.text),
    // The caller owns source/version/history identity. This is a relevance
    // preference, NOT evidence of discovery and never a rule-deletion gate.
    providedPenalty: typeof isPreviouslyProvided === 'function' && isPreviouslyProvided(candidate.text) === true ? 4 : 0,
  })).sort((a, b) => (b.relevance * 2 + b.detailPriority * 2 - b.providedPenalty)
    - (a.relevance * 2 + a.detailPriority * 2 - a.providedPenalty) || a.index - b.index);
  const chosen = [];
  const families = new Set();
  const allocatedFamilies = new Set();
  // First allocate distinct kinds of material. Four paragraphs about one rope
  // are not four facts from a prose-development perspective.
  for (const candidate of ranked) {
    // Additional slots are for a second distinctive structure, rather than
    // every remaining generic family winning merely because it is new.
    if (chosen.length >= Math.min(6, limit, ranked.length)) break;
    const allocationFamily = ['column', 'passage'].includes(candidate.family) ? 'structure' : candidate.family;
    if (allocatedFamilies.has(allocationFamily)) continue;
    chosen.push(candidate);
    families.add(candidate.family);
    allocatedFamilies.add(allocationFamily);
  }
  while (!distinctFamiliesOnly && chosen.length < Math.min(limit, ranked.length)) {
    const remaining = ranked.filter((candidate) => !chosen.includes(candidate));
    remaining.sort((left, right) => {
      const novelty = (candidate) => chosen.reduce((worst, prior) => {
        const common = [...candidate.vocabulary].filter((term) => prior.vocabulary.has(term)).length;
        return Math.max(worst, common / Math.max(1, Math.min(candidate.vocabulary.size, prior.vocabulary.size)));
      }, 0);
      const score = (candidate) => candidate.relevance * 3 + candidate.detailPriority * 3
        - candidate.providedPenalty
        - novelty(candidate) * 5
        - (families.has(candidate.family) ? 4 : 0)
        - (candidate.family === 'sound' && families.has('sound') ? 6 : 0);
      return score(right) - score(left)
        || left.index - right.index;
    });
    if (!remaining.length) break;
    chosen.push(remaining[0]);
    families.add(remaining[0].family);
  }
  return chosen.map(({ text }) => text);
}

export function buildDevelopmentPlan(facts = [], action = '', { hasMemory = false, preselected = false } = {}) {
  // buildNarrativePrompt prints this same selected list with stable numbers.
  // Never re-rank preselected facts or the beat numbers would refer to other
  // source claims.
  const chosen = preselected
    ? facts.map((fact) => String(fact || '').trim()).filter(Boolean).slice(0, 8)
    : selectDevelopmentFacts(facts, action, 8);
  if (!chosen.length) {
    return `推进建议：先兑现已选行动，再让不同现场细节牵动人物需要，最后停在具体余波。${hasMemory ? '给定现实记忆仅在贴合现场时可选对照，不必回忆。' : '不编过去经历。'}全文保持同一场面，不规定段数或逐段任务。`;
  }
  const indexed = chosen.map((fact, index) => ({ index: index + 1, family: factFamily(fact) }));
  const turns = new Set(['rule', 'entity', 'sound', 'light']);
  const order = [
    ...indexed.filter(({ family }) => !turns.has(family)),
    ...indexed.filter(({ family }) => turns.has(family)),
  ].map(({ index }) => index);
  const detailEnd = chosen.length > 6 ? 4 : 3;
  const turnEnd = detailEnd + 2;
  const ranges = [order.slice(0, 2), order.slice(2, detailEnd), order.slice(detailEnd, turnEnd), order.slice(turnEnd)];
  const mention = (indices) => indices.length ? `素材${indices.join('、')}` : '已有现场';
  return `推进建议：先兑现已选行动。${mention(ranges[0])}可显露空间，${mention(ranges[1])}可添不同细节，${mention(ranges[2])}可影响判断，${mention(ranges[3])}可留下具体余波；不是逐段任务，也不要求每项都写。${hasMemory ? '给定现实记忆仅在贴合现场时可选对照，不必回忆。' : '不编过去经历。'}每项素材只用一次，条件与区域照原文。`;
}
