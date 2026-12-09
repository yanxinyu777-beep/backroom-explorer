// Preserve source wording and certainty. This partitions existing evidence;
// it does not invent observations, fees, threats or gameplay consequences.
const UNCERTAIN = /似乎|疑似|可能|或许|据说|据称|推测|猜测|猜想|假说|假設|有观点|被认为|目前认为|传闻|(?:尚未|未经|未能|没有)(?:得到|获得|被)?(?:确认|证实|验证)|无法证实/u;
const RULE = /必须|不得|不能|需要|要求|免费|结算|禁止|只有|否则|能够|可以|可读取|会显现/u;
const REPORTED = /仅能通过.{0,24}口述|只能听.{0,24}讲述|未经允许.{0,24}不得进入|(?:某|数名|部分|许多|少数|一名|一位|两名)(?:流浪者|探索者)|(?:有人|人员|流浪者)(?:报告|曾|声称|宣称)|报告(?:称|指出|显示)|(?:据|據)(?:记载|記載|记录|記錄|記録|报告|報告)|(?:有记录|有記錄|有記録)表明|(?:研究|实验|化验|检测).{0,8}(?:表明|显示|发现)|根据[^。]{0,35}(?:探查|探索|调查)(?:情报|结果)|(?:当年|昔日|过往事件|探索日志)|\d{4}\s*年.{0,30}(?:收到|发现|发生|记录)/u;

const UNIVERSAL_TIME = /^(?:无论|不论|不管)(?:何时|什么时候|在什么时候)[，,]/u;
const NARRATOR_INSPECTION = /^(?<intro>(?:当|在)我[^，,。！？]{1,35}(?:跋涉|走动|行走|前行|驻足|停下|走过|行进)(?:的?时候|时)[，,]\s*我(?:留意|观察|打量|留心|看着|观察着)(?:着)?(?:周围|四周|这里)(?:的环境|的景象|的情况)?[。！？])(?=我(?:的)?周围的)/u;

// Only an independent universal-time prefix is invariant. “无论何时按下
// 开关，…” still describes an operation and does not activate it this turn.
export function hasCircumstantialTimeCondition(value = '') {
  const text = String(value || '').trim();
  if (UNIVERSAL_TIME.test(text)) return false;
  return /^(?:无论|不论|不管)(?:何时|什么时候|在什么时候)[^，。！？]{1,80}[，,]/u.test(text)
    || /^[^，。！？]{1,30}(?:的时候|时)[，,]/u.test(text)
    // Travel writing often narrates a future visit as though it were the
    // reader's present. A duration and completed journey are prerequisites,
    // not proof that a newly arrived player has spent days walking here.
    || /^(?:至此[，,]\s*)?在[^，。！？]{0,45}(?:度过|停留|逗留|行走|走了|走过|走)[^，。！？]{0,30}(?:小时|小時|分钟|分鐘|天|日|周|週|年|时间|時間)(?:之后|以後|以后|後|后)[，,]/u.test(text);
}

function universalTimeParts(value = '') {
  const text = String(value || '').trim();
  const prefix = text.match(UNIVERSAL_TIME);
  if (!prefix) return null;
  // The independent permanent assertion precedes a separately introduced
  // condition. Return original contiguous bytes, not a synthesized sentence;
  // the source projection keeps exact original-entry character intervals.
  const conditional = /[，,；;](?=(?:倘若|如果|假如|一旦|仅当|只有|除非|若(?!干)|当(?!前|代|地|然|众|初|下)))/u.exec(text.slice(prefix[0].length));
  if (!conditional) return null;
  const index = prefix[0].length + conditional.index;
  const current = text.slice(0, index).trim();
  const condition = text.slice(index + 1).trim();
  if (current.length <= prefix[0].length + 3 || !condition) return null;
  return [current, condition];
}

export function hasLeadingKnowledgeCondition(value = '') {
  const text = String(value || '').trim().replace(/^[“"「『]+/u, '').replace(/^(?:此外|然而|而|例如)[，,]?\s*/u, '');
  return /^(?:若(?!干)|如果|假如|一旦|当(?!前|代|地|然|众|初|下)|倘若|只有|仅当|仅在|只在|除非|夜间|夜晚|白天|白日|入夜|黎明|黄昏|午夜|天色.{0,8}(?:暗|昏)|在(?:某些|一些|少数|部分|特定|更.{0,4}|较.{0,4}).{0,12}(?:区域|房间|地带|情况下))/u.test(text)
    || hasProceduralKnowledgeCondition(text) || hasCircumstantialTimeCondition(text);
}

// A source describes what happens during/after an operation, not proof that
// today's player has performed it. Do not mistake ordinary locations such as
// "在房间中" for operation triggers.
export function hasProceduralKnowledgeCondition(value = '') {
  const text = String(value || '').trim();
  return /^在[^，。；]{0,24}(?:注水|放水|沐浴|洗浴|清洗|洗澡|按下|开启|打开|关闭|触碰|操作|启动|通电|运行|下潜|饮用|食用|破坏)[^，。；]{0,16}(?:期间|过程中|之时|之前|之后|前|后|时|中)[，,]/u.test(text)
    || /^(?:万事俱备|准备就绪|一切准备就绪)[，,][^。！？]{0,16}(?:开始|启动|继续)/u.test(text);
}

/** A documented behaviour/example is possible material, not evidence that
 * this turn already triggered it. Do not classify every “会”: a persistent
 * affordance (“窗户会映出光线”) is distinct from a sudden state change. */
export function isSourceBehaviorKnowledge(value = '') {
  const text = String(value || '').trim();
  const change = /突然|逐渐|自行|时而|开始|停止|变得|变成|变化|改变|过渡|涌出|填满|降低|升高|上升|下降|增长|减少|出现|消失|恢复|减小|增大|打开|关闭|切换|发生|受到.{0,12}干扰/u;
  const modalOrFrequency = /(?<!不|没|未|莫)会|有时|偶尔|偶爾|不时|不時|时常|時常|间或|間或|经常|每隔.{0,12}(?:秒|分钟|小時|小时|天|日)/u;
  return change.test(text) && (modalOrFrequency.test(text) || /^(?:例如|比如|举例|舉例|以.{0,20}为例)[，,：:]/u.test(text));
}

/** Sentence splitting must retain anaphora and dependent measurements.
 * Scope stays paragraph-local; an unrelated entry cannot donate its subject. */
export function partitionKnowledgeSentences(value = '', { preserveLeadingCondition = true } = {}) {
  const fact = String(value || '').trim();
  if (!fact) return [];
  if (preserveLeadingCondition && hasLeadingKnowledgeCondition(fact)
    || /仅能通过.{0,24}口述|只能听.{0,24}讲述|(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(fact)) return [fact];
  const sentences = (fact.match(/[^。！？]+[。！？]?/gu) || [fact])
    .flatMap((sentence) => universalTimeParts(sentence) || [sentence]);
  const units = [];
  for (const sentence of sentences) {
    const dependent = /^(?:但(?:因|由于|是|却|无论)|然而|不过|可是|因此|所以|除此|与此|其中|其(?:[的内外表四上下左右前后余中数]|数量)|它(?:们)?|这(?:一|种|些|个)|该(?:现象|特性|机制|区域)|此(?:处|时|后|种)|全长|全宽|全高|宽约|高约|长约|从(?:两岸|两侧|其))/u.test(sentence.trim());
    // A possible explanation is not a certainty modifier of its physical
    // antecedent. Keep the full original paragraph in validation; the two
    // source units can retain their different epistemic roles.
    if (dependent && units.length && !UNCERTAIN.test(sentence)) units[units.length - 1] += sentence;
    else units.push(sentence);
  }
  return units.map((unit) => unit.trim()).filter(Boolean);
}

/** A later witness account does not change earlier environment sentences
 * into history. Retain the account and everything after it as ONE unit, so
 * dependent outcomes ("此后他们…") never become present observations.
 * A leading condition still governs the whole original paragraph. */
export function partitionKnowledgeUnits(value = '') {
  const fact = String(value || '').trim();
  if (!fact) return [];
  const universalParts = universalTimeParts(fact);
  if (universalParts) return universalParts;
  // This sentence merely describes the old narrator starting to look; it
  // is not a trigger for the explicitly separate, stable local description.
  // Do not separate an operation or remove a rule about what changes once
  // somebody walks. The exact author POV and rest are retained as recorded.
  const inspection = NARRATOR_INSPECTION.exec(fact);
  if (inspection) return [inspection.groups.intro, ...partitionKnowledgeUnits(fact.slice(inspection[0].length))];
  if (hasLeadingKnowledgeCondition(fact)) return [fact];
  if (/(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(fact)) return [fact];
  // A later access/second-hand qualification governs the earlier furnishing
  // description too. Unlike an unrelated witness episode it cannot be split
  // after the furniture, or the writer will climb a prohibited lookout.
  if (/仅能通过.{0,24}口述|只能听.{0,24}讲述|(?:未经允许|不被允许|不允许|不得).{0,30}(?:进入|登上|接近)/u.test(fact)) return [fact];
  // A colon can introduce a distribution/trigger behind an abstract lead-in.
  // Extract it BEFORE the downstream atomizer removes that lead-in, or
  // “几何构造…：在某些区域…” inherits a false observation role.
  const conditionalColon = [...fact.matchAll(/[：:]/gu)].find((match) => hasLeadingKnowledgeCondition(fact.slice(match.index + 1)));
  if (conditionalColon) {
    const prefix = fact.slice(0, conditionalColon.index + 1).trim();
    const suffix = fact.slice(conditionalColon.index + 1).trim();
    const distribution = /^(?:在(?:某些|一些|少数|部分|特定|更.{0,4}|较.{0,4}).{0,12}(?:区域|房间|地带))/u.test(suffix);
    if (!distribution) return [prefix, suffix]; // Action/time condition retains all its outcomes.
    const pieces = partitionKnowledgeSentences(suffix, { preserveLeadingCondition: false });
    const rest = suffix.slice(suffix.indexOf(pieces[0]) + pieces[0].length).trim();
    return [prefix, pieces[0], ...partitionKnowledgeUnits(rest)].filter(Boolean);
  }
  const sentences = fact.match(/[^。！？]+[。！？]?/gu) ?? [fact];
  const proceduralIndex = sentences.findIndex((sentence) => hasProceduralKnowledgeCondition(sentence));
  if (proceduralIndex > 0) return [sentences.slice(0, proceduralIndex).join('').trim(),
    sentences.slice(proceduralIndex).join('').trim()];
  const reportedIndex = sentences.findIndex((sentence) => REPORTED.test(sentence));
  if (reportedIndex <= 0) return [fact];
  return [sentences.slice(0, reportedIndex).join('').trim(), sentences.slice(reportedIndex).join('').trim()];
}

export function isInvariantTimeFact(fact = '') {
  return /(?:总(?:是|处于)|始终(?:是|处于|保持)|永远(?:是|处于|停(?:滞|留)?在)|恒定(?:在|于))[^。；]{0,18}(?:黎明|黄昏|午夜|白天|白日|夜晚|夜间)/u.test(fact)
    && !/^(?:若|如果|假如|一旦|当|入夜|夜间|白天|白日)/u.test(fact);
}

export function buildKnowledgeFrame(facts = []) {
  const frame = { environment: [], knownRules: [], uncertain: [], reported: [], conditional: [] };
  for (const value of facts) {
    const fact = String(value || '').trim();
    if (!fact) continue;
    const category = REPORTED.test(fact) ? 'reported'
      : hasProceduralKnowledgeCondition(fact) || hasCircumstantialTimeCondition(fact) || !isInvariantTimeFact(fact) && /^(?:若(?!干)|如果|假如|一旦|当|倘若|仅当|仅在|只在|除非)[^。]{0,180}(?:[，,]|则|会|将|可|能够|可以)|夜间|白天|白日|昼夜|黎明|黄昏|午夜|天黑|天色.{0,6}(?:暗|昏)|入夜|若是沿|从.{0,8}(?:内部|亭内|室内)向|站在.{0,12}(?:亭内|室内|屋内)|(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(fact) ? 'conditional'
        : UNCERTAIN.test(fact) ? 'uncertain' : isSourceBehaviorKnowledge(fact) ? 'conditional'
          : RULE.test(fact) ? 'knownRules' : 'environment';
    frame[category].push(fact);
  }
  return frame;
}

export function formatKnowledgeFrame(facts = []) {
  const frame = buildKnowledgeFrame(facts);
  return [
    ['环境材料（只写当前区域可见部分）', frame.environment],
    ['已知规则（可以据此判断，但不等于已经亲手操作）', frame.knownRules],
    ['不确定材料（仅带推测措辞的部分不确定，同段确定规则仍然确定）', frame.uncertain],
    ['间接材料（口述或旧案例，不等于当前亲眼看见或已经接触；案例人物不在眼前）', frame.reported],
    ['条件资料（不代表本轮发生；前情和结算未给出相应时段/位置时，不演出这些变化，只可有条件地理解）', frame.conditional],
  ].filter(([, lines]) => lines.length).map(([label, lines]) => `${label}：\n- ${lines.join('\n- ')}`).join('\n');
}
