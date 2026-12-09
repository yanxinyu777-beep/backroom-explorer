import { splitAssertionClauses, findComparisonScopeRanges, isWithinComparisonScope } from './assertion-scope.js';
import { projectNarrativeMemorySpans, isKnowledgeRecallSentence } from './memory-marker.js';
import { buildKnowledgeFrame, hasLeadingKnowledgeCondition } from './knowledge-frame.js';
import { collectBoundSourceClaimRecords, hasNonCurrentClaimTime } from './source-claim-authority.js';

// These twelve families discover claims, never authorize an entire family.
// Objects within a family remain distinct; only explicit lexical aliases are
// unified. In particular an entrance is not an exit, a rail is not a rope,
// and scarce supplies are not an empty inventory.
export const NEGATIVE_CLAIM_FAMILIES = Object.freeze([
  { id: 'component', label: '无依据的构件缺失结论', targets: /把手|门轴|铰链|合页|门锁|窗锁/gu },
  { id: 'route', label: '无依据的路线缺失结论', targets: /岔路|出口|入口|道路|路线|路径|终点|路(?=通向|可走|可去|可退)/gu },
  { id: 'object', label: '无依据的物件缺失结论', targets: /藏物|物件|物体|东西|食物资源|食物|食品|粮食|口粮|干粮|面包|饼干|饮用水资源|饮用水|杏仁水|洗发水|沐浴露|补给品?|资源|一物|水(?=$|[了的，,。！？；\s]|可供|可饮|可用|能喝|喝)/gu },
  { id: 'furnishing', label: '无依据的陈设或标记缺失结论', targets: /摆设|陈设|装饰|标记|记号|指示牌|路标|据点/gu },
  { id: 'support', label: '无依据的落脚或支撑缺失结论', targets: /落脚(?:处|点)?|借力(?:处|点)?|支点|重心点|可踩的边缘|容脚的边缘/gu },
  { id: 'protection', label: '无依据的防护结构缺失结论', targets: /扶手|栏杆|护栏|围栏|安全绳|防护网/gu },
  { id: 'safety', label: '无依据的安全缺失结论', targets: /威胁|危险|意外|异常|人影/gu },
  { id: 'water-purity', label: '无依据的水体纯净结论', targets: /杂质|污物|沉淀/gu },
  { id: 'structure', label: '无依据的结构缺失结论', targets: /弯折|台阶|遮挡|突起|隔断/gu },
  { id: 'seam', label: '无依据的接缝缺失结论', targets: /接缝|缝隙/gu },
  { id: 'surface-difference', label: '无依据的表面差异缺失结论', targets: /粗糙处|粗糙部分|表面差异|材质差异/gu },
  { id: 'height-difference', label: '无依据的高低差缺失结论', targets: /落差|高低差|坡度变化/gu },
]);

const EXPLICIT_NEGATION = /未能找到|找不到|无法找到|没有找到|未找到|没找到|没有发现|未发现|没发现|看不到|看不见|未曾看见|没有看见|没有看到|未见|不见(?!得)|不存在|并无|既无|也无|没有|不含|空无/u;
// Bare 无 is an absence operator only before a discovered object (and its
// ordinary quantifier), never merely the first character of 无法/无力/无论.
const NEGATION = new RegExp(`${EXPLICIT_NEGATION.source}|无(?=(?:任何|一切|一点|半点|一个|一件|一处|一条|一道|一片|一块|其他|别的)?(?:的)?(?:${NEGATIVE_CLAIM_FAMILIES.map(family => family.targets.source).join('|')}))`, 'gu');
const POLARITY_INVERTER = /(?:不是|并非|并不是|并没有|没有)(?:完全|真的|绝对)?$/u;
const NON_CURRENT = /^(?:如果|假如|要是|只要|倘若|假设|假使|万一|也许|或许|可能|据说|听说)|(?:我)?(?:想象|幻想|设想|猜想)/u;
const CURRENT_RETURN = /^(?:(?:但(?:是)?|然而|可是|不过|而)\s*)?(?:现在|如今|此刻|眼前|眼下|这里|这儿|此处|我(?:看见|看到|发现|注意到))/u;
const FILLER = /^(?:(?:任何|一切|一点|半点|丝毫|一丝|一个|一件|一处|一条|一道|一片|一块|别的|其他)(?:的)?|(?:再|也|都|还|仍|已经|根本|完全|绝对|了|的|可见|能看到的|能看见的))*/u;
const QUANTITY = /太多|多少|足够|充足|大量|很多|几(?:个|件|处)/gu;
const READABLE = value => String(value).replace(/\s+/gu, ' ').trim();
const PROCESS_COMPLEMENT = /^(?:(?:已经|正在|真正|逐渐|最终|直接|完全|彻底|还|仍|再)(?:地)?)*(?:(?:对|给)(?:我|我们|自己))?(?:演变成|转变成|发展成|变成|变为|成为|构成|造成|形成|导致|引发|喝(?:过|了|掉)?|吃(?:过|了|掉)?|拿起|取用|说(?:过)?|声称|断言|相信|认为)/u;
const DENIED_CONTENT = /(?:不(?:再)?(?:相信|信|认为|觉得|承认|接受)|(?:不是|并非)(?:在)?(?:说|认为)|(?:没有|没|未)(?:说(?:过)?|声称|断言|承认)|(?:没有|没)(?:理由|证据)(?:说|认为|相信))[^，,。！？；]{0,60}$/u;
const DENIED_REPORT_TAIL = /^[”」』"]?(?:的)?(?:说法|断言|判断|观点)(?:并不|不|并非|不是)(?:成立|正确|可信|对|真的)/u;
const RESOURCE_NOUN = /食物资源|食物|食品|粮食|口粮|干粮|饮用水资源|饮用水|补给品?|资源/gu;

function quantityQualifier(value) {
  return [...value.matchAll(QUANTITY)].map(([word]) => ({ 充足: '足够', 大量: '很多' })[word] || word).join('、');
}

// A preposed exception can govern the next comma clause. Keep its literal
// subject instead of treating the unqualified consequent as a universal.
function standaloneException(value) {
  const candidate = String(value).trim().match(/^(?:除了|除去|除)(.+?)(?:(?:以|之)外)?$/u)?.[1]?.trim();
  return candidate && !new RegExp(NEGATION.source, 'u').test(candidate) ? candidate : '';
}

function canonicalTarget(value) {
  return ({ 物体: '物件', 东西: '物件', 一物: '物件', 补给品: '补给', 食物资源: '食物', 食品: '食物', 饮用水资源: '饮用水', 合页: '铰链',
    记号: '标记', 摆设: '陈设', 粗糙部分: '粗糙处', 落脚: '落脚点', 落脚处: '落脚点',
    借力: '借力点', 借力处: '借力点', 路线: '路径', 路: '路径', 高低差: '落差' })[value] || value;
}

function normalizeCarrier(value) {
  return READABLE(value)
    .replace(/^(?:(?:但(?:是)?|然而|可是|不过|而|也|还|仍|依旧|竟然|果然|至少|在)|我(?:看见|看到|发现|注意到|确认)(?:的是)?)+/u, '')
    .replace(/^(?:眼前|面前|这里|此处|现在|如今|此刻|眼下|当前|目前)(?:的)?/u, '')
    .replace(/^(?:每(?:一)?(?:扇|片|面|段|座|个|间|条|块|处)?|所有(?:的)?|全部(?:的)?|任何(?:的)?)/u, '')
    .replace(/^(?:这|那|该|此)(?:(?:一|两|三|几)?(?:扇|片|面|段|座|个|间|条|块|处))?(?:的)?/u, '')
    .replace(/^(?:左侧|右侧|左边|右边|左|右)(?:的)?/u, '')
    .replace(/(?:也|都|还|仍|依旧|目前|现在|始终|永远|暂时|暂且|眼下|已经)+$/u, '')
    .replace(/(?:上|里|内|中|旁|边|处)$/u, '').replace(/的/gu, '')
    .replace(/墙壁|墙体/gu, '墙面').replace(/^墙$/u, '墙面')
    .replace(/屋子|室内|屋内|房间内|房间里/gu, '房间')
    .replace(/池水|水池中|水池里/gu, '水池').replace(/台上|台面上/gu, '台面');
}

function claimScope(clause, before, { scope = null, exception = '' } = {}) {
  const domain = /背包|库存|衣袋|口袋/u.test(before) ? 'inventory'
    : /层级|全层/u.test(before) ? 'level'
      : /视野|可见范围|视线|眼前|面前|远处|四周|周围/u.test(before) ? 'visible' : 'current';
  const side = /左(?:侧|边|墙|门|窗|岸|桥|端|部)/u.test(before) ? 'left'
    : /右(?:侧|边|墙|门|窗|岸|桥|端|部)/u.test(before) ? 'right' : '';
  const allCarriers = /(?:所有|全部|每一?|任何)[^，。！？；]{0,10}(?:门|窗|墙|桥|柜|台|池|面|段)|(?:门|窗|墙|桥|柜|台|池|面|段)(?:都|均)$/u.test(before);
  let carrier = normalizeCarrier(before);
  // Classify the complete location phrase before generic suffix stripping:
  // "远处" is a visibility domain, not a physical carrier named "远".
  if (/^(?:(?:在|而|但|不过|现在|此刻|眼下)\s*)?(?:远处|四周|周围|附近|(?:周围)?视野(?:可见)?范围(?:内)?|视野(?:中)?|可见范围(?:内)?|视线(?:里|中)?|眼前|面前)(?:也|都|还|仍|依旧)*$/u.test(before.trim())) carrier = '';
  if (/^(?:远处|四周|周围|附近|视野(?:中)?|(?:周围)?视野(?:可见)?范围(?:内)?|可见范围(?:内)?|视线(?:里|中)?|眼前|面前)$/u.test(carrier)) carrier = '';
  if (domain === 'level') carrier = carrier.replace(/^(?:整个|该|本|此)?层级(?:内部|内|中)?|^全层/u, '');
  if (carrier === '房间' || scope && carrier && normalizeCarrier(scope.location) === carrier) carrier = '@current-place';
  const qualifiers = {
    temporal: /永远|始终|一直|永久/u.test(clause) ? 'permanent' : /暂时|暂且|目前|眼下|当前/u.test(clause) ? 'current' : '',
    exceptions: clause.match(/(?:除了|除去|除)([^，。！？；]{1,24}?)(?:之外|以外)/u)?.[1] || exception,
  };
  return { domain, carrier, side, allCarriers, ...qualifiers };
}

function relationAfterTarget(clause, target) {
  const after = clause.slice(target.index + target[0].length);
  const destination = after.match(/^(?:可|能)?(?:通向|通往|通到|绕(?:向|到)?|走向)([^，。！？；]{1,24})/u);
  return destination ? READABLE(destination[0]) : '';
}

function predicateOf(operator, gap = '') {
  if (/找|发现/u.test(operator) || /(?:找到|找着|发现)/u.test(gap)) return 'not-found';
  if (/见|看到/u.test(operator) || /(?:看见|看到|见到)/u.test(gap)) return 'not-visible';
  return 'absent';
}

function negatorForTarget(clause, target) {
  const operators = [...clause.matchAll(NEGATION)];
  const before = operators.filter(op => op.index + op[0].length <= target.index).at(-1);
  if (before) {
    const gap = clause.slice(before.index + before[0].length, target.index);
    if (PROCESS_COMPLEMENT.test(gap.trim()) || DENIED_CONTENT.test(clause.slice(0, before.index))
      || DENIED_REPORT_TAIL.test(clause.slice(target.index + target[0].length))) return null;
    // In "没有一丝阴影藏得住东西", negation quantifies the subject
    // of a potential predicate. 东西 is that predicate's object, not the
    // absent head. Do not turn inability to hide/reach/pull into an absent
    // object. A following 的 closes a relative modifier instead; the head
    // in "没有能吃的东西" remains an ordinary absence claim. This is only
    // argument scope, not evidence that the claimed ability is true.
    if (/[\p{Script=Han}]{1,8}(?:得|不)(?:住|下|到|过|动|着|见|了)(?:(?:任何|一个|一件|一处|一点|半点)(?:的)?)?$/u.test(gap.trim())) return null;
    if (gap.length <= 32 && !/但|然而|却|而是|可是|于是|然后|接着|随后/u.test(gap)
      && !/(?:就|却|但|而|又|再)[^，。；]{0,12}(?:看见|看到|发现|听见|听到|找到|遇到|有|是)/u.test(gap)
      && !POLARITY_INVERTER.test(clause.slice(0, before.index))) return { operator: before, gap, inverted: false };
  }
  const after = operators.find(op => op.index >= target.index + target[0].length
    && /^(?:也|都|还|仍|并|却|再|依旧|根本|完全|一个也)*$/u.test(clause.slice(target.index + target[0].length, op.index)));
  if (after && !POLARITY_INVERTER.test(clause.slice(target.index + target[0].length, after.index))) {
    return { operator: after, gap: '', inverted: true };
  }
  return null;
}

function targetModifier(gap, family) {
  // Earlier coordinated objects do not become modifiers of this object.
  // Unknown argument/predicate text stays unresolved rather than supplying
  // source authority simply because a later noun belongs to the same family.
  let residual = gap;
  for (const group of NEGATIVE_CLAIM_FAMILIES) residual = residual.replace(group.targets, '');
  residual = residual.replace(/(?:和|与|及|以及|、|并且)/gu, '');
  return residual.replace(FILLER, '').replace(/的$/u, '').trim();
}

/** Discover asserted negative propositions without editing prose. Positions
 * always refer to the original UTF16 text, including emoji and whitespace.
 * Full review still receives the complete unmodified narrative. */
export function parseNegativeClaims(value = '', { scope = null } = {}) {
  const text = String(value); const claims = [];
  const present = projectNarrativeMemorySpans(text).current;
  const comparisons = findComparisonScopeRanges(text);
  const sentencePattern = /[^。！？；\n]+[。！？；]?/gu;
  for (const sentence of text.matchAll(sentencePattern)) {
    const full = sentence[0].replace(/[。！？；]$/u, '');
    const wholeFrame = buildKnowledgeFrame([full]);
    let nonCurrent = NON_CURRENT.test(full.trim()) || hasLeadingKnowledgeCondition(full) || hasNonCurrentClaimTime(full)
      || wholeFrame.reported.length > 0 || isKnowledgeRecallSentence(full);
    let exception = '';
    for (const clause of splitAssertionClauses(full)) {
      const clauseStart = sentence.index + clause.start;
      if (!present.some(span => clauseStart >= span.start && clauseStart < span.end)) continue;
      if (hasNonCurrentClaimTime(clause.text)) nonCurrent = true;
      else if (CURRENT_RETURN.test(clause.text.trim()) && !hasLeadingKnowledgeCondition(full)) nonCurrent = false;
      if (nonCurrent) continue;
      const introducedException = standaloneException(clause.text);
      if (introducedException) { exception = introducedException; continue; }
      for (const family of NEGATIVE_CLAIM_FAMILIES) {
        if (family.id === 'water-purity' && !/水|池/u.test(clause.text)) continue;
        for (const target of clause.text.matchAll(family.targets)) {
          const bound = negatorForTarget(clause.text, target);
          if (!bound) continue;
          const { operator, gap, inverted } = bound;
          // In 「没有异常的响动」 the claimed absence is an *unusual sound*,
          // not a safety finding. Leave independent safety targets intact.
          if (!inverted && family.id === 'safety' && target[0] === '异常'
            && /^(?:的)?(?:响动|声响|响声|声音|噪音|杂音|回声|动静)/u.test(clause.text.slice(target.index + target[0].length))) continue;
          const start = clauseStart + Math.min(operator.index, target.index);
          const end = clauseStart + Math.max(operator.index + operator[0].length, target.index + target[0].length);
          if (isWithinComparisonScope(comparisons, start, end)) continue;
          const before = clause.text.slice(0, inverted ? target.index : operator.index);
          const modifier = targetModifier(gap, family);
          const knownOnly = /已知|确认|被发现/u.test(modifier);
          const quantity = quantityQualifier(modifier);
          const limited = Boolean(quantity);
          const unresolved = modifier === '非' || /(?:看到|看见|找到|发现|看过|见过|拥有|携带|拿起|放着|摆着|有)[^，。；]*$/u.test(modifier)
            || /(?:在|从|到|于)[^，。；]{1,18}$/u.test(modifier);
          claims.push({ family: family.id, identity: family.label, target: canonicalTarget(target[0]),
            predicate: predicateOf(operator[0], gap), scope: claimScope(clause.text, before, { scope, exception }),
            modifier: modifier.replace(/已知|确认|被发现/gu, '').replace(QUANTITY, ''),
            knownOnly, limited, quantity, unresolved, relation: relationAfterTarget(clause.text, target),
            start, end, fragment: text.slice(start, end), evidence: full.trim(),
            clauseStart, clauseEnd: clauseStart + clause.text.length });
        }
      }
    }
  }
  return claims;
}

function scopeSupports(source, claim, authority) {
  const a = source.scope, b = claim.scope;
  if (a.domain !== b.domain) {
    const globalToLocal = a.domain === 'level' && ['current', 'visible'].includes(b.domain)
      && authority.typed && authority.scope?.location;
    const localToVisible = a.domain === 'current' && b.domain === 'visible';
    if (!globalToLocal && !localToVisible) return false;
  }
  if (a.domain === 'level' && a.carrier === '' && b.carrier === '@current-place') {
    // Explicit whole-level absence can entail the same object is absent at
    // a genuinely bound current place, but does not create that place.
  } else if (a.carrier !== b.carrier) return false;
  if (a.side !== b.side && !(a.allCarriers && !a.side)) return false;
  if (b.allCarriers && !a.allCarriers) return false;
  if (b.temporal === 'permanent' && a.temporal !== 'permanent') return false;
  if (a.exceptions && a.exceptions !== b.exceptions) return false;
  return true;
}

function predicateSupports(source, claim) {
  if (source.predicate === 'insufficient') return claim.predicate === 'absent' && claim.limited && claim.quantity === '足够';
  // Failure to see is not failure to find (an object could be found by touch),
  // and neither epistemic predicate proves physical nonexistence.
  return source.predicate === claim.predicate || source.predicate === 'absent';
}

function resourceScarcityClaims(text, scope) {
  const claims = [];
  for (const clause of splitAssertionClauses(text)) {
    if (hasNonCurrentClaimTime(clause.text) || NON_CURRENT.test(clause.text.trim())) continue;
    for (const target of clause.text.matchAll(RESOURCE_NOUN)) {
      const after = clause.text.slice(target.index + target[0].length);
      const shortage = after.match(/^(?:的)?(?:严重|极度|十分|较为|相当)?(?:匮乏|稀缺|稀少|短缺|不足)/u);
      if (!shortage) continue;
      let before = clause.text.slice(0, target.index).trim();
      if (/(?:不是|并非|不|没有|没)$/u.test(before)) continue;
      if (/^(?:因(?:为)?|由于)(?:其|这里的?)?$/u.test(before)) before = '';
      claims.push({ family: 'object', target: canonicalTarget(target[0]), predicate: 'insufficient',
        scope: claimScope(clause.text, before, { scope }), modifier: '', knownOnly: false,
        limited: true, quantity: '足够', unresolved: false, relation: '',
        start: clause.start + target.index, end: clause.start + target.index + target[0].length + shortage[0].length,
        fragment: target[0] + shortage[0], evidence: clause.text.trim() });
    }
  }
  return claims;
}

export function matchNegativeClaimAuthority(claim, authority) {
  if (!claim || claim.unresolved || authority?.version !== 'source-claim-authority-v1') return { supported: false, sourceBindings: [] };
  for (const record of authority.records) {
    for (const source of [...parseNegativeClaims(record.text, { scope: authority.scope }), ...resourceScarcityClaims(record.text, authority.scope)]) {
      if (source.unresolved || source.target !== claim.target || source.family !== claim.family
        || !predicateSupports(source, claim) || source.relation !== claim.relation
        || source.knownOnly && !claim.knownOnly || source.limited && !claim.limited
        || source.quantity && source.quantity !== claim.quantity
        || source.modifier && source.modifier !== claim.modifier
        || !scopeSupports(source, claim, authority)) continue;
      return { supported: true, sourceBindings: [{ unitId: record.unitId, sourceRef: record.sourceRef,
        sourceStart: source.start, sourceEnd: source.end, sourceFragment: source.fragment,
        sourceEvidence: source.evidence, role: record.role }], grantsQualityApproval: false };
    }
  }
  return { supported: false, sourceBindings: [], grantsQualityApproval: false };
}

export function findUnsupportedNegativeClaims(narrative, card = {}) {
  const authority = collectBoundSourceClaimRecords(card);
  return parseNegativeClaims(narrative, { scope: authority.scope })
    .filter(claim => !matchNegativeClaimAuthority(claim, authority).supported)
    .map(claim => ({ identity: claim.identity, evidence: claim.evidence, fragment: claim.fragment,
      pruneMode: 'clause', claim: { family: claim.family, target: claim.target, predicate: claim.predicate,
        scope: claim.scope, start: claim.start, end: claim.end, unresolved: claim.unresolved } }));
}
