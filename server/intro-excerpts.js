// Source excerpts only. Classification affects the reading order, never the
// original wording, conditions, numbers, uncertainty or gameplay authority.
const physicalQuoteCarrier = /(?:屏幕|告示|招牌|标牌|墙上|牌子|碑上|广播|扬声器).{0,24}(?:写着|印着|刻着|显示|播|传|说)[：:，,]?[“「『'‘]/u;

/** Archive prose, witness claims and sales copy are useful to a reader, but
 * do not acquire rule/observation authority merely by containing a noun. */
export function introEntryNature(entry = {}) {
  if (['testimony', 'literary', 'advertisement'].includes(entry.introGenre)) return entry.introGenre;
  const text = String(entry.text || '');
  const headings = entry.section || [];
  if (headings.some((name) => /广告|宣传|促销|招募|购票|预约|优惠|会员福利/u.test(name))
    || !physicalQuoteCarrier.test(text) && /(?:为您量身打造|本集团概不负责|现在就加入|免费(?:饮品|美食|住宿|入场)[！!]|(?:尊敬的|欢迎).{0,12}(?:顾客|旅客|游客)|当然可以[！!].{0,35}您)/u.test(text)) return 'advertisement';
  if (headings.some((name) => /个人看法|个人观点|个人感想|日志|访谈|信件|日记|回忆录|历史|^\d{4}年\d{1,2}月\d{1,2}日/u.test(name))) return 'testimony';
  if (/你(?:已经)?忘|你不记得|当你还是小孩子|你的(?:童年|过去|母亲|父亲|记忆)|从你的脑海|^你(?:不开心|终于找到)/u.test(text)) return 'literary';
  if (entry.role === 'documentary' || /(?<!自|忘|无|唯|大|小)我(?!们|方|国|行|故)/u.test(text) && !physicalQuoteCarrier.test(text)) return 'testimony';
  return 'description';
}

/** Recover document FORM without named-level exceptions. Parallel verse in
 * a run is poetry, not a set of independent location facts. An explicitly
 * promotional announcement cannot donate unqualified promises to a rule
 * card simply because its next heading says "景点" instead of "广告". */
export function projectIntroDocumentNature(entries = []) {
  const projected = entries.map((entry) => ({ ...entry }));
  const advertorial = projected.slice(0, 12).some((entry) => !physicalQuoteCarrier.test(entry.text)
    && /(?:我们|本(?:集团|公司|俱乐部)).{0,35}(?:宣布|诚邀|邀您).{0,140}(?:运营|开幕|度假|交通|福利)|开幕倒计时/u.test(entry.text));
  if (advertorial) {
    for (const entry of projected) {
      if (!entry.section?.some((name) => /^(?:描述|概述|概览|风险|实体)[：:]?$/u.test(name))) entry.introGenre = 'advertisement';
    }
  }
  const parallelLine = (text = '') => /^\p{Script=Han}{10,24}[，,]\p{Script=Han}{10,24}$/u.test(text);
  for (let index = 0; index < projected.length;) {
    if (!parallelLine(projected[index].text)) { index++; continue; }
    let end = index + 1;
    while (end < projected.length && parallelLine(projected[end].text)
      && (projected[end].section || []).join('/') === (projected[index].section || []).join('/')) end++;
    if (end - index >= 3) for (let offset = index; offset < end; offset++) projected[offset].introGenre = 'literary';
    index = end;
  }
  return projected;
}

export function introListLead(text = '') {
  return /(?:如下|表现为|分为|主要包括|包括以下[^。！？]{0,18}|(?:内容|形式|方式|情况|器械|现象|危害|声音|资料|实体|资源)(?:的)?(?:具体)?(?:清单|列表|包括)[^。！？]{0,18}|(?:清单|列表|以下几点))[：:]\s*$/u.test(text);
}

export function introNeedsAntecedent(text = '') {
  return /^(?:这(?:一|种|些)(?!里)|这(?:仅仅|只是|意味着|说明|表明)|与它|该(?:现象|物质|机制|声音|物件|物体|生物|建筑|地区|区域)|其(?:中|余|中央|内部|表面|外部|他)?(?!中[^。]{0,20}(?:有|存在))|它(?:们)?|正因如此|因此|所以|上述|以上(?:现象|情况|变化|行为)|随后|此时|此刻|但(?:是)?(?=白雾|雾|它|这|其|该)|第[一二三四五六七八九十\d]+(?:至第[一二三四五六七八九十\d]+)?(?:塔|层|区))/u.test(text)
    || /^(?:(?:对|关于|针对)(?:这些|这种|该|它们)|(?:我们)?(?:建议|提醒)[^。！？]{0,40}(?:这些|这种|该|它们)|(?:除去|除了|除开)(?:其|它|这些|这种))/u.test(text)
    || /^(?:然而|但是)[，,]?[^。！？]{0,24}(?:这样做|如此|上述|这些行为)/u.test(text)
    || /^(?:但(?:是)?(?:若(?!干)|如果|当)[^。！？]{0,24}(?:它们?|这些|该(?:生物|物体|现象))|(?:同时|并且|而且)[，,]?(?:与之|它们?|这些|该(?:生物|物体|现象)|在[^，。！？]{0,18}所处位置)|(?:若|如果|倘若|当)此时|(?:长久|继续|持续|过分)[^，。！？]{0,12}(?:于此|其中)|有如此经历的)/u.test(text)
    || /^(?:请勿|不得|严禁|禁止)(?:进入|靠近|触碰|触摸|饮用)[。！]?$/u.test(text);
}

// Real hazards and resource constraints win over incidental descriptions.
// A bare entity name or a mixed heading is not evidence of a hazard.
const resource = '(?:资源|物资|补给|食物|食品|杏仁水|饮用水|木材|钉子)';
const resourceTerm = new RegExp(resource, 'u');
const supply = new RegExp(`${resource}[^。！？]{0,80}(?:获取|取用|获得|供应|来源|食用|饮用|营养)|(?:存放|储存|供应|提供|获取|取用)[^。！？]{0,40}${resource}`, 'u');
const hazard = /危险|危害|威胁|致命|伤害|划伤|刺伤|烧伤|冻伤|死亡(?!飞蛾)|死于|致死|杀死|丧生|攻击|捕食|(?<!消|解|无|抗)毒|腐蚀|污染|失温|缺氧|溺|坠落|坍塌|塌方|落石|迷失|理智|不建议|严禁|禁止|不得(?!知|而知|不)|不(?:被)?允许|请勿|不能(?:被)?(?:安全地)?饮用|不可饮用|不要.{0,12}(?:靠近|进入|饮用)|(?:身体|人体|他人).{0,12}(?:赌注|筹码)|穿透身体|安全(?:地)?(?:自由)?(?:开采|居住|行走|进入)|(?:食物|食品|物资|补给|饮用水|杏仁水|资源).{0,30}(?:资源|匮乏|缺少|丰富|供应|找到|获取|获得|食用|饮用)|(?:匮乏|缺少|没有).{0,12}(?:食物|食品|补给|资源)|安全(?:地)?(?:饮用|食用)|(?:建议|警告)[^。！？]{0,24}(?:远离|避开)/u;
const physicalHazard = /(?:将|把|会让)(?:流浪者|人员|人体|行人|探索者|游客|幸存者)[^，。！？；]{0,16}(?:吞没|淹没)|(?:流浪者|人员|行人|探索者|游客|幸存者)[^，。！？；]{0,16}被[^，。！？；]{0,12}(?:吞没|淹没)|(?:视距|视野|能见度)[^，。！？；]{0,12}(?:严重受限|急剧下降|几乎为零)|(?:以防|以免|可能|容易)[^，。！？；]{0,16}被吹飞|(?:猛咬|咬伤|撕咬)[^，。！？；]{0,16}(?:手指|手臂|腿部|皮肤|流浪者|人员)/u;
const explicitRisk = (text) => supply.test(text) || hazard.test(text) || physicalHazard.test(text);
const unusualPhenomenon = /(?:由|以)(?:海水|水|光|雾|烟雾|影子|火焰|沙砾|金属|玻璃|瓷器)构成的(?:动物|生物|实体)|无法(?:以[^。！？]{0,12})?(?:被)?(?:打湿|下沉|摧毁|杀灭)|(?:鸣唱|鸣叫|钟声|声音|光线|出现)[^。！？；]{0,26}预示(?:着)?[^。！？；]{0,14}(?:暴雨|风暴|降雪|变化|异常)/u;

export function introCategory(text, headings = []) {
  const heading = String(headings.at(-1) || '').trim().replace(/[：:]+$/u, '');
  if (explicitRisk(text)) return 'risk';
  // Identify the actual form before a generic word such as "异常" can
  // swallow the opening geography/architecture of the whole article.
  if (/^(?:Level\s*[\w. -]+|(?:本|该|此)层级|这里|这个空间|空间)\s*是一(?:片|座|个|条|间|处|块|段)[^。！？]{2,100}[。！？]/iu.test(text)
    || /^(?:Level\s*[\w. -]+|(?:本|该|此)层级|这(?:里|个空间)?|空间)?\s*(?:主体(?:为|是|由)|由.{0,60}(?:组成|构成|相连而成)|是一(?:片|座|个|条).{0,60}(?:空间|建筑|海域|城市|森林|房间|走廊)|是.{0,12}(?:非线性|线性)空间)/iu.test(text)
    || /^[^，。！？]{0,45}(?:空间|区域|房间|走廊|矿洞|洞穴|通道|过道|地面|地板|建筑)(?:部分)?(?:由|是由).{0,65}(?:组成|构成|相连而成)/u.test(text)) return 'space';
  if (unusualPhenomenon.test(text)) return 'anomaly';
  if (/^(?:(?:异常|特殊|物理)?(?:性质|特性|规则)|异常现象|特殊现象)$/u.test(heading)) return 'anomaly';
  if (/幻觉|幻境|视错觉|特殊性质|视觉效应|消失|非线性|折返|返回起点|导航|定位|通信|空间.{0,12}(?:变化|扭曲)|(?:时间|时空).{0,15}(?:收缩|膨胀|扭曲|停止|加速|减速|静止|倒流)|异常|重复|循环|错位|扭曲|失效|逆向|悬浮|不稳定|重力|坚不可摧|不可能|无法(?:破坏|打破|摧毁|改变|启动|游泳|找到|进入)|无规律|不受.{0,12}影响|破坏.{0,40}(?:失败|证明)|永不(?:停歇|熄灭)|污秽.{0,30}永无|(?:引导|触发|改变).{0,16}(?:思绪|记忆|回忆)|不(?:存在|会出现)两个完全相同|特殊效应|祈祷|召唤|全知|不再是.{0,12}(?:凡人|人类|活物)|无须燃料|不需要燃料/u.test(text)) return 'anomaly';
  if (/环境|气候|光照|声音|温度/u.test(heading)) return 'sensory';
  if (/光线|灯光|光源|白光|白昼|照明|阳光|日光|路灯|灯管|黑暗|明亮|昏暗|鸣叫|嬉笑声|铃声|能见度|颜色|粉刷|声音|回声|回响|音乐|乐声|嗡鸣|温度|气温|气候|天气|晴朗|降雨|暴雨|龙吸水|降雪|温水|寒冷|冰冷|炎热|温暖|干燥|湿|气味|空气|瓷砖|水泥|砖墙|地毯|木材|金属|玻璃|墙纸|白雾|雾气/u.test(text)) return 'sensory';
  // Entity records matter to survival even when their risk is unknown. Only
  // actual records or dedicated headings can opt in, not "phenomena & entities".
  if (/实体/u.test(text) || /^(?:(?:关于|普通|已知)?实体(?:[？?]|[ -][^与和、]{1,20})?|(?:环境)?(?:风险|危险)(?:因素|物质|说明)?|生存(?:指南|建议|须知))$/u.test(heading)) return 'risk';
  return /空间|区域|房间|走廊|大厅|街道|道路|森林|海洋|海域|岛|水池|建筑|发电厂|电站|工厂|洞穴|矿洞|地面|地板|墙壁|楼梯|草地|天空|阳台|山|城市|塔|殿|楼|桥|门|窗|洗手台|洗手盆|浴缸|浴盆|柜子/u.test(text) ? 'space' : '';
}

function completeIntroSentences(paragraph) {
  const pairs = { '“': '”', '「': '」', '『': '』' }; const quotes = [];
  const sentences = []; let start = 0;
  for (let index = 0; index < paragraph.length; index++) {
    const char = paragraph[index];
    if (pairs[char]) quotes.push(pairs[char]);
    else if (quotes.at(-1) === char) quotes.pop();
    if (!quotes.length && /[。！？]/u.test(char)) { sentences.push(paragraph.slice(start, index + 1)); start = index + 1; }
  }
  if (start < paragraph.length) sentences.push(paragraph.slice(start));
  return sentences;
}

export function introTopic(id, text) {
  if (id === 'sensory') {
    if (/光线|灯光|光源|阳光|日光|明亮|昏暗|黑暗|能见度/u.test(text)) return 'lighting';
    if (/声音|回声|嗡鸣|噪音|水声|铃声|音乐|乐声|嬉笑声/u.test(text)) return 'sound';
    if (/温度|冷|热|气候|天气|晴朗|降雨|暴雨|龙吸水|气味|空气|风|湿/u.test(text)) return 'climate';
    return 'surfaces';
  }
  if (id === 'anomaly') {
    if (/空间|非线性|导航|定位|通信|折返|起点/u.test(text)) return 'geometry';
    if (/幻觉|幻境|知觉|意识|感知|思绪|回忆|记忆/u.test(text)) return 'perception';
    if (/时间|周期|循环|昼夜/u.test(text)) return 'time';
    return 'physical';
  }
  if (id === 'risk') {
    if (resourceTerm.test(text) || /(?:可(?:以)?|能够)放心使用|安全(?:地)?(?:使用|饮用|食用)/u.test(text)) return 'supplies';
    if (/实体|人类|生命迹象/u.test(text)) return 'entities';
    if (/危险|危害|攻击|威胁|严禁|不(?:被)?允许/u.test(text) || physicalHazard.test(text)) return 'hazard';
    return 'survival';
  }
  return 'space';
}

/** Keep a leading condition across its paragraph. Otherwise independent
 * complete sentences may separate; genuine dependent clauses retain their
 * antecedent. The category of a merged unit is stable, not re-guessed from
 * whatever keyword appears last. */
export function introTopicalUnits(paragraph, headings = []) {
  if (/^(?:如果|假如|倘若|若(?!干)|仅当|除非|一旦|只要|只有|当|每当)[^。！？]{0,180}/u.test(paragraph)) {
    return [{ text: paragraph, id: introCategory(paragraph, headings) }];
  }
  const units = [];
  for (const sentence of completeIntroSentences(paragraph).filter(Boolean)) {
    const id = introCategory(sentence, headings);
    const previous = units.at(-1);
    const dependent = introNeedsAntecedent(sentence) || /^(?:例如|比如|具体来说|直到)/u.test(sentence);
    const sameTopic = previous?.id === id && id && introTopic(id, sentence) === introTopic(id, previous.text);
    // A consequential risk may deserve its own card, without taking over
    // the earlier explanation or losing the explicit condition that it needs.
    const separateRisk = id === 'risk' && previous?.id !== 'risk' && physicalHazard.test(sentence)
      && ((/^(?:过(?:浓|密|亮|强)的|过高的|过低的)[^，。！？]{1,24}(?:将|会|使|令)/u.test(sentence)
        && /^(?:在|当)[^。！？]{0,36}(?:时|中|期间|阶段)[，,]/u.test(previous?.text || ''))
      || (previous?.id === 'anomaly'
        && /^(?:长久|继续|持续|过分)[^，。！？]{0,12}(?:于此|其中)/u.test(sentence)));
    if (separateRisk) units.push({ text: sentence, id, antecedentRequired: true });
    else if (previous && !introListLead(sentence) && (dependent && !/^与它/u.test(sentence) || sameTopic && previous.text.length + sentence.length <= 260)) {
      previous.text += sentence;
      if (dependent && id === 'risk' && explicitRisk(sentence)) previous.id = 'risk';
      else if (dependent && id === 'anomaly' && unusualPhenomenon.test(sentence) && !explicitRisk(previous.text)) previous.id = 'anomaly';
    } else units.push({ text: sentence, id });
  }
  return units;
}

/** Choose complementary source-backed points, not whichever four sentences
 * happened to occur first. Original source order resolves every tie. */
export function selectIntroHighlights(candidates, id, limit = 8) {
  const sourceOrder = (a, b) => a.sourceRef.entryIndex - b.sourceRef.entryIndex || a.sourceOffset - b.sourceOffset;
  const ranked = [...candidates].sort((a, b) => b.priority - a.priority || sourceOrder(a, b));
  const base = ranked.filter((item) => item.sourceRef.phaseEntryIndex === undefined);
  const selected = []; const topics = new Set(); const contexts = new Set();
  const primary = base.length ? base : ranked;
  for (const item of primary) {
    if (selected.length >= 3) break;
    const topic = introTopic(id, item.text);
    const context = item.context || 'whole-level';
    if (topics.has(topic) && contexts.has(context)) continue;
    selected.push(item); topics.add(topic); contexts.add(context);
  }
  for (const item of primary) {
    if (selected.length >= Math.min(3, primary.length)) break;
    if (!selected.includes(item)) selected.push(item);
  }
  for (const item of ranked) {
    if (selected.length >= limit) break;
    if (!selected.includes(item)) selected.push(item);
  }
  return selected;
}
