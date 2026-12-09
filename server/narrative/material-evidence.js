import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { buildKnowledgeFrame } from './knowledge-frame.js';
import { buildReferentAuthority } from './referent-authority.js';
import { currentSourcePresenceFacts } from './referent-authority.js';
import { currentNarrativeText, isKnowledgeRecallSentence } from './memory-marker.js';
import { hasLeadingKnowledgeCondition } from './knowledge-frame.js';
import { assessNeutralCleanClaims } from './neutral-appearance.js';

// Bind explicit material predicates to their subjects. Finding both nouns in
// one source paragraph does not prove that a concrete floor is a concrete wall.
// This is deliberately narrow: ambiguous/inferred predicates are not claimed
// to be semantically verified by this deterministic check.
const SURFACES = [
  ['墙面', '墙壁|墙面|墙体|墙砖|墙'],
  ['地面', '地板|地面|地坪|地砖|地(?!图|点|方|区|带|域|球|址)', '地板|地面|地坪|地砖|地上'],
  ['天花板', '天花板|天花|顶棚'],
  ['门', '门板|门扇|门'],
  ['台面', '洗手台面|洗手台|台面|桌面|柜面'],
];
// Humidity is a property of air, not of a nearby wall. Keep it in the
// property relation graph without claiming that air has a building material.
const PROPERTY_CARRIERS = [...SURFACES, ['空气', '空气']];
const SURFACE_VISUAL_TERMS = PROPERTY_CARRIERS.flatMap(([, pattern]) => pattern.split('|'))
  .filter((term) => /^[\p{Script=Han}]+$/u.test(term)).concat(['物品', '物件', '物体', '表面']);
const MATERIALS = [
  ['瓷砖', '瓷砖|瓷面|陶瓷'],
  ['混凝土', '混凝土|水泥'],
  ['砖', '(?<!瓷)砖(?:块|砌)?'],
  ['木', '木质|木制|木头|木板|木'],
  ['金属', '金属|钢铁|铁制|铁质|铁'],
  ['玻璃', '玻璃'],
  ['石', '石头|石质|石制'],
  ['地毯', '地毯'],
];

function explicitBindings(text = '') {
  const bindings = [];
  const add = (surface, material, fragment) => {
    if (!bindings.some((item) => item.surface === surface && item.material === material)) bindings.push({ surface, material, fragment });
  };
  for (const clause of String(text).split(/[，,。！？；\n]+/u)) {
    if (/^(?:不|没|并未|不是|如果|假如|要是|想要)/u.test(clause.trim())) continue;
    const presentMaterials = MATERIALS.filter(([, pattern]) => new RegExp(pattern, 'u').test(clause));
    const paired = /(?:均为|分别(?:是|为))[^。；]{0,40}[与和、]/u.test(clause);
    for (const [surface, nouns] of SURFACES) {
      for (const [material, pattern] of MATERIALS) {
        const nominal = clause.match(new RegExp(`(?:${pattern})(?:质|制|的|制成的)?(?:${nouns})`, 'u'));
        const predicate = !paired && clause.match(new RegExp(`(?:${nouns})(?:是|为|由|铺着|铺有|覆盖着?|采用|用|皆铺有|均铺有)(?:[^，。；]{0,14}?)(?:${pattern})`, 'u'));
        // Reversed covering order still identifies the SAME carrier:
        // "瓷砖铺满四面墙". A nearby material/painting does not; require
        // the explicit covering verb and only a bounded quantifier link.
        const covering = !paired && clause.match(new RegExp(`(?:${pattern})(?:均|皆|都|全)?(?:铺满|铺遍|覆盖着?|覆盖了|贴满)(?:了|着)?[这那整全各每所有部一二两三四五六七八九十\\d]{0,6}(?:面|侧|片|块)?(?:${nouns})`, 'u'));
        const match = nominal || predicate || covering;
        const prefix = match ? clause.slice(0, match.index) : '';
        if (match && !/(?:不|没|未|不是|并非)/u.test(match[0])
          && !/(?:不是|并非|没有|未见)[^，。]{0,4}$/u.test(prefix)) add(surface, material, match[0]);
      }
    }
    // Shared surfaces with one explicit material: walls, ceiling and floor
    // tiled in the same porcelain. Multiple materials are never spread to all.
    if (presentMaterials.length === 1 && /(?:皆|均|都|全)(?:为|是|铺|覆盖)|相同的/u.test(clause)) {
      for (const [surface, nouns] of SURFACES) {
        if (new RegExp(nouns, 'u').test(clause)) add(surface, presentMaterials[0][0], clause);
      }
    }
  }
  return bindings;
}

export function findMaterialBindingIssues(narrative = '', card = {}) {
  const known = new Map();
  const authority = buildReferentAuthority(card);
  const facts = authority.typed ? authority.records.filter(({ kind }) => !['inventory', 'legacy-context'].includes(kind)).map(({ text }) => text)
    : [...(card.levelFacts?.allowedFacts ?? []), card.previousContext || ''];
  for (const fact of facts) {
    const frame = buildKnowledgeFrame([fact]);
    if (frame.reported.length || frame.conditional.length || frame.uncertain.length) continue;
    for (const { surface, material } of explicitBindings(fact)) {
      if (!known.has(surface)) known.set(surface, new Set());
      known.get(surface).add(material);
    }
  }
  const issues = [];
  for (const { text } of extractCurrentVisualEvidence(narrative)) {
    for (const { surface, material, fragment } of explicitBindings(text)) {
      const allowed = known.get(surface);
      if (allowed?.has(material) || !allowed && !authority.typed) continue;
      issues.push({ identity: allowed ? '材质归属不符合来源' : '未确认物体的具体材质', evidence: text, fragment, pruneMode: 'sentence',
        surface, material, supportedMaterials: [...(allowed ?? [])] });
    }
  }
  return issues;
}

// Property authority is a relation (carrier, predicate), not the occurrence
// of an adjective anywhere in a source. These few physical predicates share
// the same surface/material and referent lineage used above; no level IDs or
// level-specific forbidden words are involved.
const SURFACE_PROPERTIES = [
  ['film', /水雾|薄雾|雾汽|雾气|薄(?:薄的)?水膜/gu],
  ['moisture', /微湿(?!润)|湿润|潮湿/gu],
  ['soaked', /湿漉漉|湿淋淋|湿透|浸透/gu],
  ['droplets', /水珠|水滴/gu],
  ['water-residue', /水渍|水迹|积水/gu],
  ['clean', /光洁如新|洁净|干净|清洁|(?:没有|无|未见|不见)(?:任何|一点|半点)?(?:污渍|污垢|污痕|积灰|灰尘)/gu],
];
const FILM_MOTION = [
  ['fall', /飘落|滴落|落(?:了)?下(?:来)?|落在|落向|落到|滴在|滴到/u],
  ['disperse', /飘散|散开|消散|散去|弥散/u],
  ['spread', /蔓延|扩散|漫开|漫延/u],
  ['rise', /升起|涌起|涌出|冒出|飘起/u],
  ['condense', /凝结|凝成|凝出/u],
  ['flow', /流动|流淌|滑动/u],
];
const ALL_SURFACES = /(?:所有|一切|任何|每[一个种]*)(?:的)?(?:光滑的?)?(?:物体|物件|物品|表面)(?:的)?(?:光滑的?)?(?:表面)?/u;
// A negative persistence predicate is a positive cleanliness claim. Use the
// same relation for source and prose, not one exact source phrasing only.
const CLEAN_SURFACE_LAW = /(?:任何形式的?|任何)?(?:污秽|污垢|污渍|脏污|灰尘)[^，,。！？；\n]{0,40}?(?:永无驻足(?:之地)?|(?:无法|不能|没法|无从)[^，,。！？；\n]{0,24}?(?:停留|驻足|留存|附着))/u;
const FILM_CONTINUATION = new RegExp(`^(?:(?:一点点|逐渐|慢慢|缓缓|轻轻|不断|正在|已经|开始|随后|然后|最终|也|又|仍|还|则|便|却|才|正|会|将)\\s*)*(?:${FILM_MOTION.map(([, pattern]) => pattern.source).join('|')})`, 'u');

// Full current source units retain their time/place/condition frame. A
// clipped final clause is not independent authority for a surface film.
export function isCurrentFilmSourceFact(fact) {
  return typeof fact === 'string' && currentSourcePresenceFacts([fact]).length > 0
    && !hasLeadingKnowledgeCondition(fact) && !isKnowledgeRecallSentence(fact)
    && !/曾经|过去|从前|昔日|当年|原先|原本|据说|听说|另一(?:间|个|处)|别处|其他(?:房间|区域)/u.test(fact);
}

const FILM_STATIC_ATTACH = /覆有|覆着|覆满|蒙有|蒙着|覆盖着?|挂有|挂着|带有|带着|有/gu;
const FILM_STEADY_END = /(?:(?:始终|一直|仍然|仍旧|依旧|依然|仍|都|均|全|总是|永远|同样|一样|也|还)\s*)+$/u;
const FILM_INVALID_CARRIER = /如果|假如|假设|可能|或许|也许|未必|据说|听说|曾经|过去|从前|另一(?:间|个|处|片)|别处|其他(?:房间|区域)|将|会|没有|并未|并不|不再|覆有|覆着|覆满|蒙有|蒙着|覆盖|挂有|挂着|带有|带着|弥漫|笼罩|充满|布满/u;
const FILM_RELATIONAL_MODIFIER = /[，,。！？；：:“”‘’「」『』"\n]|(?:表面|外壁|边缘|边沿|旁边|里面|外面|上|内|里)(?:的)|覆有|覆着|蒙着|贴在|来自|源于/u;
const FILM_AMOUNT_ONLY = /^(?:(?:一|几)?(?:层|片)|薄薄的?|稀薄的?|细薄的?|均匀的?|\s)*$/u;

function resolveFilmCarrier(phrase, materialBindings) {
  let name = phrase.trim().replace(FILM_STEADY_END, '').trim();
  if (!name || name.length > 40 || FILM_INVALID_CARRIER.test(name)) return null;
  if (FILM_AMOUNT_ONLY.test(name)) return null;
  const ambientName = name.replace(/^(?:(?:眼前|现在|此刻|这里)的?|这(?:个|间|条)的?)/u, '');
  if (/^(?:空气|房间|室内|屋内|房内|大厅|走廊|通道|这里|四周)(?:里|中|内)?$/u.test(ambientName)) return null;
  name = name.replace(/(?:的)?(?:表面|外壁|上)$/u, '');
  const edge = name.match(/(?:的)?(?:边缘|边沿)$/u);
  if (edge) name = name.slice(0, edge.index).replace(/(?:的)?(?:表面|外壁|上)$/u, '');
  name = name.replace(/^(?:这些|那些|该|此|这|那)(?:一)?(?:片|面|个|块|层|段|只|瓶|间|条)?/u, '');
  if (!name || /^(?:其|它|它们|上面|表面|空气|房间|室内|屋内|房内|大厅|走廊|通道|这里|四周)(?:里|中|内)?$/u.test(name)) return null;
  // A named wall's tiles still name THAT wall, not an opaque new object.
  // Only a complete carrier-head + material-tail construction qualifies;
  // a bottle beside/on a wall is not the wall. The full original carrier
  // text stays in the claim: this does not authorize the material modifier.
  for (const [surface, pattern] of SURFACES) {
    const head = name.match(new RegExp(`^(?:${pattern})`, 'u'));
    if (!head || !MATERIALS.some(([, material]) => new RegExp(`^(?:的)?(?:${material})$`, 'u').test(name.slice(head[0].length)))) continue;
    const carrier = surfaceMentions(head[0]).find(mention => mention.surface === surface)?.carrier || surface;
    return { name: carrier, surface, ...(edge ? { surfacePart: 'edge' } : {}) };
  }
  const material = MATERIALS.find(([, pattern]) => new RegExp(`^(?:${pattern})$`, 'u').test(name));
  if (material) {
    const candidates = materialBindings.filter(binding => binding.material === material[0] && isCurrentFilmSourceFact(binding.sourceText))
      .flatMap(binding => {
        const named = binding.surface === '台面' ? surfaceMentions(binding.fragment || binding.sourceText)
          .filter(item => item.surface === binding.surface).map(item => item.carrier) : [];
        return named.length ? named.map(carrier => ({ surface: binding.surface, name: carrier }))
          : [{ surface: binding.surface, name: binding.carrier || binding.surface }];
      });
    const unique = [...new Map(candidates.map(candidate => [`${candidate.surface}|${candidate.name}`, candidate])).values()];
    return { name: unique.length === 1 ? unique[0].name : null,
      surface: unique.length === 1 ? unique[0].surface : null,
      material: material[0], materialLiteral: name, materialCandidateCount: unique.length,
      ...(edge ? { surfacePart: 'edge' } : {}) };
  }
  const surface = SURFACES.find(([, pattern]) => new RegExp(`(?:${pattern})$`, 'u').test(name));
  const carrier = surface ? surfaceMentions(name).filter(item => item.surface === surface[0]).at(-1)?.carrier : name;
  return { name: carrier || name, surface: surface?.[0] || name, ...(edge ? { surfacePart: 'edge' } : {}) };
}

// A narrow current discourse link, not a scan of the source's object list.
// Only the immediately preceding sentence/clauses in this SAME paragraph
// may supply one explicit material/perception subject. Unknown intervening
// clauses, another subject, past/other-place frames and a new paragraph end it.
function currentFilmAntecedent(evidence, clauseStart) {
  const paragraphStart = evidence.lastIndexOf('\n', clauseStart - 1) + 1;
  const before = evidence.slice(paragraphStart, clauseStart).trim().replace(/[，,]$/u, '').trim();
  const sentences = before.split(/[。！？；]/u).map(value => value.trim()).filter(Boolean);
  const nearest = sentences.at(-1);
  if (!nearest || hasLeadingKnowledgeCondition(nearest) || isKnowledgeRecallSentence(nearest)
    || /^(?:过去|以前)/u.test(nearest)
    || /曾经|从前|昔日|当年|原先|原本|据说|听说|另一(?:间|个|处)|别处|其他(?:房间|区域)|(?:过去|以前)(?:的|在|[，,])/u.test(nearest)) return null;
  let chosen = null;
  for (const clause of nearest.split(/[，,]/u).map(value => value.trim()).filter(Boolean)) {
    if (/^(?:指尖|指腹|手指)(?:稍稍|微微)?靠近时$/u.test(clause) && chosen) continue;
    const mentions = surfaceMentions(clause);
    const unique = [...new Map(mentions.map(item => [`${item.surface}|${item.carrier}`, item])).values()];
    if (unique.length !== 1) return null;
    const material = explicitBindings(clause);
    const perception = /^我(?:只)?(?:用)?(?:目光|视线|眼睛)[^。！？；]{0,30}(?:扫|看|望)/u.test(clause);
    const visible = /^(?:墙面|墙壁|地面|地板|天花板|门板|洗手台|台面)(?:清晰可见|就在眼前)$/u.test(clause);
    const currentHead = /^(?:(?:这|那)(?:面|块|个)?|眼前的|当前的|房间的|卫生间的)?(?:墙面|墙壁|墙|地面|地板|天花板|天花|顶棚|门板|门扇|门|洗手台面|洗手台|台面|桌面|柜面)/u.test(clause);
    if (!(material.length && currentHead) && !perception && !visible) return null;
    const subject = unique[0];
    if (chosen && (chosen.surface !== subject.surface || chosen.carrier !== subject.carrier)) return null;
    const carrierText = clause.slice(subject.index, subject.end);
    const carrierStart = evidence.lastIndexOf(carrierText, clauseStart - 1);
    chosen = { surface: subject.surface, name: subject.carrier, carrierText,
      carrierStart, carrierEnd: carrierStart + carrierText.length };
  }
  return chosen;
}

/** Binding-only grammar, not a verdict on modifiers, optics or movement.
 * Offsets are exact UTF-16 positions into the supplied unmodified evidence.
 * A recognized ambiguous material returns name=null and must not fall back
 * to choosing a carrier. No source or narrative object is changed. */
export function parseSurfaceFilmCarrier({ evidence, index, fragment } = {}, { materialBindings = [] } = {}) {
  if (typeof evidence !== 'string' || !Number.isInteger(index) || index < 0
    || evidence.slice(index, index + String(fragment).length) !== fragment
    || !/^(?:水雾|薄雾|雾汽|雾气|薄(?:薄的)?水膜)$/u.test(fragment)) return null;
  const preceding = evidence.slice(0, index);
  const boundary = [...preceding.matchAll(/[，,。！？；\n]/gu)].at(-1);
  const start = boundary ? boundary.index + boundary[0].length : 0;
  const rawPrefix = evidence.slice(start, index);
  const leading = rawPrefix.length - rawPrefix.trimStart().length;
  let prefixStart = start + leading;
  let prefix = rawPrefix.trimStart();
  const perception = prefix.match(/^(?:我)?(?:能|可以)?(?:看见|看到|注意到|发现|感到)(?:了)?/u);
  if (perception) { prefixStart += perception[0].length; prefix = prefix.slice(perception[0].length); }
  const contextual = () => {
    const antecedent = currentFilmAntecedent(evidence, start);
    return antecedent ? { kind: 'surface', ...antecedent, role: 'current-surface-reference',
      modifierText: evidence.slice(prefixStart, index), modifierStart: prefixStart, modifierEnd: index,
      bindingOnly: true, grantsModifierAuthority: false } : null;
  };
  const make = (carrier, carrierEnd, modifierStart, role) => {
    const carrierText = prefix.slice(0, carrierEnd).trimEnd();
    return { kind: 'surface', ...carrier, role, carrierText,
      carrierStart: prefixStart, carrierEnd: prefixStart + carrierText.length,
      modifierText: evidence.slice(prefixStart + modifierStart, index),
      modifierStart: prefixStart + modifierStart, modifierEnd: index,
      bindingOnly: true, grantsModifierAuthority: false };
  };
  for (const verb of prefix.matchAll(FILM_STATIC_ATTACH)) {
    const left = prefix.slice(0, verb.index).replace(FILM_STEADY_END, '').trimEnd();
    const modifierStart = verb.index + verb[0].length;
    if (FILM_RELATIONAL_MODIFIER.test(prefix.slice(modifierStart))) continue;
    const carrier = resolveFilmCarrier(left, materialBindings);
    if (carrier) return make(carrier, left.length, modifierStart, 'static-predicate');
    if (/^(?:其|它的|它们的)?(?:表面|上面)$/u.test(left)
      && FILM_AMOUNT_ONLY.test(prefix.slice(modifierStart))) return contextual();
  }
  if (FILM_AMOUNT_ONLY.test(prefix)
    && /^(?:覆在|蒙在|贴在|附在)(?:其|它的|它们的)?(?:表面|上面)(?:[，,。！？；]|$)/u.test(evidence.slice(index + fragment.length))) return contextual();
  // A reverse bare-material restatement ("雾气贴在瓷砖上") still needs
  // the existing same-sentence antecedent; it is not seeded globally here.
  if (new RegExp(FILM_STATIC_ATTACH.source, 'u').test(prefix)) return null;
  const locatives = [...prefix.matchAll(/表面|外壁|边缘|边沿|上/gu)].reverse();
  for (const location of locatives) {
    const end = location.index + location[0].length;
    const modifierStart = prefix[end] === '的' ? end + 1 : end;
    if (FILM_RELATIONAL_MODIFIER.test(prefix.slice(modifierStart))) continue;
    const carrier = resolveFilmCarrier(prefix.slice(0, end), materialBindings);
    if (carrier) return make(carrier, end, modifierStart, 'nominal-reference');
  }
  if (!prefix.endsWith('的')) return null;
  const carrier = resolveFilmCarrier(prefix.slice(0, -1), materialBindings);
  return carrier ? make(carrier, prefix.length - 1, prefix.length, 'nominal-reference') : null;
}

export function hasPositiveFilmEvent({ evidence, index, fragment }) {
  const before = evidence.slice(0, index);
  const start = Math.max(before.lastIndexOf('，'), before.lastIndexOf(',')) + 1;
  const rest = evidence.slice(index + fragment.length).search(/[，,]/u);
  const end = rest < 0 ? evidence.length : index + fragment.length + rest;
  const clause = evidence.slice(start, end);
  if (FILM_MOTION.some(([, pattern]) => [...clause.matchAll(new RegExp(pattern.source, 'gu'))]
    .some(match => positiveFilmMotion(clause, match.index)))) return true;
  // A local prediction does not authorize a later accomplished event. The
  // carrier/state exemption must also inspect the existing sentence-local
  // film-subject chain, even if a drawing projection omits the prediction.
  // This collector uses the same predicate scope and cannot promote another
  // explicit subject's motion merely because mist occurred earlier.
  return collectSurfaceClaims(evidence, new Map()).motions.length > 0;
}

const FILM_EVENT_NEGATOR = '并不是|不是|并非|并不|没有|并未|未曾|不曾|不会|不再|从不|从未|不|未';
const FILM_EVENT_PHASE = '(?:(?:开始|继续|正在|已经|再次|再|还|仍|始终|缓缓|慢慢|轻轻|逐渐|一点点)\\s*)*';
const FILM_EVENT_NEGATIVE_CHAIN = new RegExp(`(?:(?:${FILM_EVENT_NEGATOR})${FILM_EVENT_PHASE})+$`, 'u');
function positiveFilmMotion(clause, index) {
  if (hasLeadingKnowledgeCondition(clause)) return false;
  const prefix = clause.slice(0, index);
  // Uncertainty is not a second explicit negation and does not assert an
  // accomplished event. An independently contrasted later predicate still
  // gets its own scope ("未必流动，但已经凝结").
  const local = prefix.split(/但(?:是)?|然而|不过|可是|却|随后|然后|接着/u).at(-1);
  if (/未必|不一定|不见得|未见得|不能确定|无法确认|可能|也许|或许|假如|如果|假设|要是|倘若/u.test(local)) return false;
  const chain = local.match(FILM_EVENT_NEGATIVE_CHAIN);
  if (chain) return [...chain[0].matchAll(new RegExp(FILM_EVENT_NEGATOR, 'gu'))].length % 2 === 0;
  return positivePredicate(clause, index);
}

function positivePredicate(clause, index) {
  const prefix = clause.slice(0, index);
  if (/(?:不是|并非|并不是)[^，,。；]{0,12}(?:没有|没|不)[^，,。；]{0,3}$/u.test(prefix)) return true;
  if (/(?:并非|不是|并不是|并不|没有|未必)(?:所有|每个|全部|一切)/u.test(prefix)
    || /(?:并不是|并非|不是|不代表|不能说)[^，,。；]{0,24}$/u.test(prefix)) return false;
  return !/(?:没有|并无|未见|不见|并未|从未|未曾|不是|并非|不再|并不|不|未|无)(?:任何|一点|半点|太|很|显得|是|那么|那样)?$/u.test(prefix)
    && !/(?:无法|不能|未能)[^，,。；]{0,6}$/u.test(prefix);
}

function surfaceMentions(clause) {
  return PROPERTY_CARRIERS.flatMap(([surface, pattern, propertyPattern]) => [...clause.matchAll(new RegExp(propertyPattern || pattern, 'gu'))]
    .map((match) => ({ surface, index: match.index, end: match.index + match[0].length,
      // Table-like surfaces are not one object: a smooth basin does not
      // establish a smooth desk/cabinet, even though both classify as 台面.
      carrier: surface === '台面' ? /^洗手台/u.test(match[0]) ? '洗手台' : match[0] : surface })))
    .sort((left, right) => left.index - right.index || right.end - left.end);
}

function cleanSubjectList(clause) {
  const mentions = surfaceMentions(clause);
  if (!mentions.length) return [];
  let cursor = 0; let link = '';
  for (const mention of mentions) {
    if (mention.index < cursor) continue;
    link += clause.slice(cursor, mention.index); cursor = mention.end;
  }
  link += clause.slice(cursor);
  // Only a bare, coordinated subject list can donate a pronoun antecedent
  // to the immediately following clause in THIS sentence. A property, other
  // subject, full stop, condition or paragraph ends that local relation.
  if (!/^(?:不管|无论|不论|是|还是|或是|以及|和|与|及|、|\s)*$/u.test(link)) return [];
  return mentions.map(({ surface, carrier }) => ({ surface, carrier, carrierBound: true }))
    .filter((item, index, all) => all.findIndex(other => other.surface === item.surface && other.carrier === item.carrier) === index);
}

function cleanLawCarriers(clause, law, priorSubjects) {
  const attached = mention => mention.end <= law.index
    ? /^(?:上|的|表面|\s)*$/u.test(clause.slice(mention.end, law.index))
    : /(?:在|于)(?:所有|任何|一切)?(?:的)?(?:光滑的?)?$/u.test(clause.slice(law.index, mention.index));
  const universal = clause.match(ALL_SURFACES)
    || clause.match(/(?:光滑的?)?(?:物品|物件|物体)(?:的)?表面/u);
  if (universal && attached({ index: universal.index, end: universal.index + universal[0].length })) {
    return [{ surface: '*', carrier: '*',
      ...(/光滑/u.test(universal[0]) ? { carrierConstraint: { predicate: 'smooth' } } : {}) }];
  }
  const direct = surfaceMentions(clause).filter(attached)
    .map(({ surface, carrier }) => ({ surface, carrier, carrierBound: true }));
  if (direct.length) return direct;
  return /(?:在|于)(?:上面|其表面|它们的?表面)/u.test(clause.slice(law.index)) ? priorSubjects : [];
}

function attachedSurfaceTargets(clause, property, priorMaterials = new Map()) {
  if (ALL_SURFACES.test(clause)) return [{ surface: '*', carrier: '*' }];
  const mentions = surfaceMentions(clause);
  const after = mentions.find((item) => item.index >= property.index + property[0].length);
  if (after && /^(?:(?:始终|一直|静静|薄薄|均匀)(?:地)?)?(?:的|在|贴在|贴着|覆在|蒙在|附在|附着在|覆盖在|落在|落到|铺在|布在|积在|挂在|留在|从|于|\s)*$/u.test(
    clause.slice(property.index + property[0].length, after.index))) return [{ surface: after.surface, carrier: after.carrier }];
  // A clean garment lying ON a floor does not say the floor is clean.
  if (/^的[\p{Script=Han}A-Za-z0-9]/u.test(clause.slice(property.index + property[0].length))) return [];
  const before = mentions.filter((item) => item.end <= property.index);
  if (before.length) {
    const selected = [before.at(-1)];
    for (let index = before.length - 2; index >= 0; index--) {
      const between = clause.slice(before[index].end, selected[0].index);
      if (!/^[和与及、\s的]*$/u.test(between)) break;
      selected.unshift(before[index]);
    }
    return selected.map(({ surface, carrier }) => ({ surface, carrier }))
      .filter((item, index, items) => items.findIndex((other) => other.surface === item.surface && other.carrier === item.carrier) === index);
  }
  // A bare material inherits only the nearest explicit binding in this same
  // original source paragraph (or current narrative paragraph), never from a
  // different source entry, old prose or merely documented object catalog.
  const materials = MATERIALS.filter(([, pattern]) => new RegExp(pattern, 'u').test(clause)).map(([name]) => name);
  if (materials.length === 1 && priorMaterials.has(materials[0])) return [...priorMaterials.get(materials[0])]
    .map((surface) => ({ surface, carrier: surface }));
  return [];
}

const DIRECT_CARRIER_PREDICATE = /^(?:(?:的)?(?:表面|瓷砖|瓷面|外壁)|上|内|里|均|皆|都|全|十分|非常|很|略显|略微|稍显|极其|完全|仍然|仍|始终|一直|永远|总是|依旧|保持|显得|看起来|看着|是|为|铺上|铺有|铺着|覆盖着?|并不|并未|没有|不|未|那么|那样|同样|太|够|也|已经|已|\s)*$/u;
const WATER_PROPERTY_LINK = /^(?:(?:的)?(?:表面|瓷砖|瓷面|外壁)|的|上|内|里|均|皆|都|全|十分|非常|很|略显|略微|微微|稍显|极其|完全|仍然|仍|始终|一直|永远|总是|依旧|保持|显得|看起来|看上去|看着|是|为|同样|一样|也|已经|已|不是|并非|没有|并未|不|未|有|带着|带有|留着|留有|覆着|覆满|覆有|蒙着|蒙有|覆盖着?|铺着|沾着|沾有|挂着|挂有|凝出|凝成|一层|薄的?|薄薄的?|稀薄的?|细薄的?|浅淡的?|轻微的?|一些|一点|少量|\s)*$/u;
// A named surface's edge is still that carrier, not an unrelated noun.
// Keep the narrower scope in source AND prose: edge-only evidence cannot
// authorize the entire surface. These are ordinary part synonyms, not lore.
const WATER_SURFACE_EDGE = /^(?:的)?(?:边缘|边沿)/u;

export function isPostfixPropertyAbsence(tail = '') {
  return /^(?:的(?:影子|踪迹|痕迹))?(?:都|也|还)?(?:没有|不见|不存在|未见|寻不到|找不到|看不见|见不到)(?:了)?(?:[，,。！？；]|$)/u.test(tail);
}

function positiveSurfaceProperty(clause, property) {
  if (!positivePredicate(clause, property.index)) return false;
  const prefix = clause.slice(0, property.index);
  // "不挂水珠" denies the property; it does not replace the preceding
  // film's carrier or create droplets on that carrier. A positive washing
  // result such as "水珠都没有洗干净" is not a postfix absence.
  if (/(?:没有|并未|未曾|不曾|不会|不再|不)(?:挂|留|覆|蒙|带|沾|凝)(?:着|有|成|出)?(?:一层|任何|一点|半点)?$/u.test(prefix)) return false;
  return !isPostfixPropertyAbsence(clause.slice(property.index + property[0].length));
}

function waterPropertyTargets(clause, property, priorMaterials, localSubjects = []) {
  const targets = attachedSurfaceTargets(clause, property, priorMaterials);
  if (targets.some(({ surface }) => surface === '*')) return targets;
  const mentions = surfaceMentions(clause);
  const after = mentions.find((mention) => mention.index >= property.index + property[0].length);
  if (after && targets.some((target) => target.surface === after.surface && target.carrier === after.carrier)
    && /^(?:(?:始终|一直|静静|薄薄|均匀)(?:地)?)?(?:的|在|贴在|贴着|覆在|蒙在|附在|附着在|覆盖在|落在|落到|铺在|布在|积在|挂在|留在|从|于|\s)*$/u.test(
      clause.slice(property.index + property[0].length, after.index))) {
    const edge = WATER_SURFACE_EDGE.test(clause.slice(after.end));
    return edge ? targets.map(target => ({ ...target, surfacePart: 'edge' })) : targets;
  }
  const before = mentions.filter((mention) => mention.end <= property.index);
  if (before.length) {
    const link = clause.slice(before.at(-1).end, property.index);
    const edge = link.match(WATER_SURFACE_EDGE);
    if (!WATER_PROPERTY_LINK.test(link.slice(edge?.[0].length ?? 0))) return [];
    return edge ? targets.map(target => ({ ...target, surfacePart: 'edge' })) : targets;
  }
  if (targets.length) {
    const prefix = clause.slice(0, property.index).trim();
    return MATERIALS.some(([, pattern]) => {
      const material = prefix.match(new RegExp(`^(?:这些|那些|该|这种|这层|那层)?(?:${pattern})(.*)$`, 'u'));
      return material && WATER_PROPERTY_LINK.test(material[1]);
    }) ? targets : [];
  }
  // Only an explicit surface pronoun in this same sentence may inherit
  // the immediately active carrier. No cross-sentence/global noun search.
  const prefix = clause.slice(0, property.index).trim();
  const pronoun = prefix.match(/^(?:其|它的|它们的)?(?:表面|上面)(.*)$/u);
  return pronoun && WATER_PROPERTY_LINK.test(pronoun[1]) ? localSubjects : [];
}

function waterAppearanceTargets(clause, property, filmTargets) {
  // A film can give ITS OWN surface a wet sheen. This narrow anaphoric
  // appearance does not establish humidity, touch, flow or a new object.
  const prefix = clause.slice(0, property.index);
  const head = clause.slice(property.index + property[0].length);
  return filmTargets.length && /^(?:只是|只|也|又|便|因此|因而|于是)?(?:让|使)?(?:(?:这|那)(?:片|层|面)?(?:颜色|色彩|色泽|光泽|亮色|[红橙黄绿青蓝紫黑白灰银金棕褐]色)|(?:其|它)的?(?:表面|色泽|光泽|颜色))(?:也|又|便|就)?(?:多了|添了|带着|带了|显出|泛出|透出|泛着|有)(?:点|一点|一丝|几分|些许)?$/u.test(prefix)
    && /^的(?:柔光|光泽|反光|亮光|光亮|色泽)[。！？；]?$/u.test(head)
    && !surfaceMentions(clause).length ? filmTargets : [];
}

function restatedFilmTargets(clause, property, filmTargets, materialBindings) {
  // "墙面覆雾，雾气贴在瓷砖上" restates one carrier only when the
  // independently gated source really binds THAT wall to ceramic tiles.
  // A material word alone, another sentence or a new object is not anaphora.
  if (property.index !== 0 || filmTargets.length !== 1 || filmTargets[0].surface === '*') return [];
  const target = filmTargets[0];
  const tail = clause.slice(property[0].length);
  for (const [material, pattern] of MATERIALS) {
    const match = tail.match(new RegExp(`^(?:(?:始终|一直|静静|均匀|匀匀|薄薄)(?:地)?)?(?:贴在|贴着|覆在|蒙在)(?:${pattern})((?:的)?(?:边缘|边沿)|上|表面)[。；]?$`, 'u'));
    if (!match || !materialBindings.some((binding) => binding.surface === target.surface && binding.material === material)) continue;
    const edge = WATER_SURFACE_EDGE.test(match[1]);
    if (target.surfacePart && !edge) return []; // An edge cannot become the whole tile surface.
    return [{ ...target, ...(edge ? { surfacePart: 'edge' } : {}) }];
  }
  return [];
}

function surfacePredicateContinuation(clause) {
  return /^(?:光滑|平滑|粗糙|微湿|湿润|潮湿)(?:得|而|又|且|\s|[。；]|$)/u.test(clause)
    || /^(?:不|没有|并未|未曾|不会)(?:挂|留|覆|蒙|带|沾|凝)(?:着|有|成|出)?(?:一层|任何|一点|半点)?(?:水珠|水滴|水渍|水迹|水雾)[。；]?$/u.test(clause);
}

const samePropertySubjects = (left, right) => left.length === right.length
  && left.every(({ surface, carrier, surfacePart }) => right.some((target) => target.surface === surface
    && target.carrier === carrier && target.surfacePart === surfacePart));

function explicitCarrierTargets(clause, property, priorMaterials) {
  const targets = attachedSurfaceTargets(clause, property, priorMaterials);
  const mentions = surfaceMentions(clause);
  if (!targets.length) {
    // "墙面铺着光滑的瓷砖" attributes the covering's finish to that
    // carrier; "墙边放着光滑的石头" does not. Require an actual covering
    // predicate and its complete material head, not a nearby adjective.
    const before = mentions.filter((mention) => mention.end <= property.index).at(-1);
    const link = before ? clause.slice(before.end, property.index) : '';
    const head = clause.slice(property.index + property[0].length);
    const covering = /^(?:均|皆|都|全)?(?:铺上|铺着|铺有|覆盖着?)$/u.test(link);
    const materialHead = MATERIALS.some(([, pattern]) => new RegExp(`^的(?:白色|洁白|白|黑色|灰色|黄色)?(?:${pattern})[。；]?$`, 'u').test(head));
    return before && covering && materialHead ? [{ surface: before.surface, carrier: before.carrier }] : [];
  }
  if (targets.some(({ surface }) => surface === '*')) return [];
  // The adjective's direct nominal carrier ("光滑的墙面") is already
  // constrained by attachedSurfaceTargets; an earlier nearby object cannot
  // replace it. Predicate form needs a grammatical link, not mere proximity.
  const after = mentions.find((mention) => mention.index >= property.index + property[0].length);
  if (after && targets.some(({ surface, carrier }) => surface === after.surface && carrier === after.carrier)
    && /^(?:(?:始终|一直|静静|薄薄|均匀)(?:地)?)?(?:的|在|贴在|贴着|覆在|蒙在|附在|附着在|覆盖在|落在|落到|铺在|布在|积在|挂在|留在|从|于|\s)*$/u.test(
      clause.slice(property.index + property[0].length, after.index))) return targets;
  const before = mentions.filter((mention) => mention.end <= property.index);
  if (before.length) return DIRECT_CARRIER_PREDICATE.test(clause.slice(before.at(-1).end, property.index)) ? targets : [];
  // Bare material inheritance is source-paragraph-local as before, but
  // "瓷砖旁的石头光滑" is not an assertion about that ceramic carrier.
  const prefix = clause.slice(0, property.index).trim();
  return MATERIALS.some(([, pattern]) => {
    const match = prefix.match(new RegExp(`^(?:这些|那些|该|这种|这层|那层)?(?:${pattern})(.*)$`, 'u'));
    return match && DIRECT_CARRIER_PREDICATE.test(match[1]);
  }) ? targets : [];
}

/** Smoothness is a separate explicit source assertion, not a consequence
 * of cleanliness, ceramic/glass material or a universal law's qualifier.
 * A generic material cannot prove WHICH of several table objects is smooth. */
function explicitCarrierTraits(clause, priorMaterials) {
  const traits = [];
  for (const match of clause.matchAll(/光滑|平滑|粗糙|毛糙|凹凸不平/gu)) {
    const prefix = clause.slice(0, match.index);
    if (/未必|不一定|不见得|似乎|可能|仿佛|好像/u.test(prefix)) continue;
    const positive = positivePredicate(clause, match.index);
    const smooth = /光滑|平滑/u.test(match[0]);
    // Not rough does not entail smooth. A direct "not smooth" is retained
    // as a negative witness, but an uncertain/qualified denial is not fact.
    const explicitNegative = /(?:不|没|未|并不|并未|没有)(?:很|太|够|那么|那样)?$/u.test(prefix);
    if (!positive && (!smooth || !explicitNegative)) continue;
    for (const { surface, carrier } of explicitCarrierTargets(clause, match, priorMaterials)) {
      if (surface === '*') continue; // "smooth objects" is a class, not all objects being smooth.
      traits.push({ surface, carrier, predicate: 'smooth', value: smooth && positive,
        fragment: clause, evidence: clause });
    }
  }
  return traits;
}

function surfaceSourceRecords(card, authority) {
  const records = [];
  const seen = new Set();
  if (authority.typed) {
    for (const record of authority.records) {
      if (['inventory', 'legacy-context', 'settled-instance', 'settled-position'].includes(record.kind)) continue;
      const ref = record.sourceRef;
      const ranged = ref && Number.isInteger(ref.charStart) && Number.isInteger(ref.charEnd)
        && ref.charStart >= 0 && ref.charEnd > ref.charStart && ref.charEnd <= ref.text.length;
      const text = ranged ? ref.text.slice(ref.charStart, ref.charEnd) : record.text;
      const group = ref ? `${ref.url}|${ref.entryIndex}|${ref.text}`
        : `${record.kind}|${record.regionId || ''}|${text}`;
      const key = `${group}|${ranged ? ref.charStart : text}`;
      if (!seen.has(key)) { seen.add(key); records.push({ text, group, order: ranged ? ref.charStart : records.length,
        kind: record.kind, ...(ref ? { sourceRef: ref } : {}), ...(record.unitId ? { unitId: record.unitId } : {}) }); }
    }
  } else {
    (card.levelFacts?.allowedFacts || []).forEach((text, index) => {
      // Every legacy fact is its own paragraph. An adjacent fact cannot
      // silently donate its subject when source lineage was not supplied.
      records.push({ text, group: `legacy-source:${index}`, order: 0, kind: 'legacy-source' });
    });
  }
  if (card.actionResolution?.authorized === true) {
    [card.result, card.authorizedConsequence, card.eventConstraint].filter((value) => typeof value === 'string' && value.trim())
      .forEach((text, index) => records.push({ text, group: `program-settlement:${index}`, order: 0, kind: 'program-settlement' }));
  }
  return records.sort((a, b) => a.group.localeCompare(b.group) || a.order - b.order);
}

function collectSurfaceClaims(text, priorMaterials, { includeUnbound = false, materialBindings = [], sourceRecord = null } = {}) {
  const properties = [], motions = [], carrierTraits = [], currentMaterialBindings = [];
  for (const sentenceMatch of String(text).matchAll(/[^。！？；\n]+[。！？；]?/gu)) {
    const sentence = sentenceMatch[0];
    if (hasLeadingKnowledgeCondition(sentence) || isKnowledgeRecallSentence(sentence)) continue;
    // A historical covering is not the present material alias needed for
    // a later film restatement. Reuse the shared memory projection; mixed
    // historical material sentences stay unverified rather than guessed.
    const currentMaterialFrame = !/曾经|过去|从前|昔日|当年|旧时|原先|原本/u.test(sentence)
      && currentNarrativeText(sentence) === sentence;
    let filmSubject = false;
    let localSubjects = [], localFilmTargets = [];
    let conditional = false;
    let priorCleanSubjects = [];
    let rawCursor = 0;
    for (const raw of sentence.split(/[，,]/u)) {
      const rawStart = sentence.indexOf(raw, rawCursor);
      rawCursor = rawStart + raw.length + 1;
      const clause = raw.trim();
      if (!clause) continue;
      const clauseStart = sentenceMatch.index + rawStart + raw.length - raw.trimStart().length;
      const parseFilm = property => parseSurfaceFilmCarrier({ evidence: String(text),
        index: clauseStart + property.index, fragment: property[0] }, { materialBindings: filmMaterials });
      conditional ||= hasLeadingKnowledgeCondition(clause) || /^(?:只要|要是|假设|假使|倘使)/u.test(clause);
      if (conditional) continue;
      const bindings = explicitBindings(clause);
      if (currentMaterialFrame) currentMaterialBindings.push(...bindings);
      // Shared-material clauses legitimately establish several carriers.
      for (const material of new Set(bindings.map((binding) => binding.material))) {
        priorMaterials.set(material, new Set(bindings.filter((binding) => binding.material === material).map(({ surface }) => surface)));
      }
      const filmMaterials = sourceRecord ? [...materialBindings, ...currentMaterialBindings.map(binding => ({ ...binding,
        sourceText: sourceRecord.text, kind: sourceRecord.kind }))] : materialBindings;
      carrierTraits.push(...explicitCarrierTraits(clause, priorMaterials));
      const film = [...clause.matchAll(SURFACE_PROPERTIES[0][1])].find((match) => positiveSurfaceProperty(clause, match));
      const motionCandidates = FILM_MOTION.flatMap(([predicate, pattern]) => [...clause.matchAll(new RegExp(pattern.source, 'gu'))]
        .map(match => ({ predicate, index: match.index, positive: positiveFilmMotion(clause, match.index) })));
      const motion = motionCandidates.find(candidate => candidate.positive) || motionCandidates[0];
      const assertedMotion = motion?.positive === true;
      const motionPrefix = motion ? clause.slice(0, motion.index) : '';
      const continuesFilm = filmSubject && (FILM_CONTINUATION.test(clause)
        || motion && /^(?:(?:但|而|可是|然而|不过)?(?:它|其)?)?(?:(?:随后|然后|接着|忽然|突然|逐渐|慢慢|缓缓|轻轻|不断|正在|已经|开始|也|又|仍|还|便|却|才|正)\s*)*(?:(?:向|朝|往)[^，,。！？；]{1,12})?$/u.test(motionPrefix));
      if (film || continuesFilm) {
        if (assertedMotion) {
          const surfaces = surfaceMentions(clause).map(({ surface }) => surface);
          const parsed = film ? parseFilm(film) : null;
          let targets = parsed ? parsed.name ? [{ surface: parsed.surface || parsed.name, carrier: parsed.name,
            ...(parsed.surfacePart ? { surfacePart: parsed.surfacePart } : {}) }] : []
            : film ? waterPropertyTargets(clause, film, priorMaterials, localSubjects) : localFilmTargets;
          if (!parsed && !targets.length && film?.index === 0 && filmSubject
            && FILM_CONTINUATION.test(clause.slice(film[0].length))) targets = localFilmTargets;
          const carriers = targets.filter(target => target.surface && target.surface !== '*' && target.carrier)
            .map(({ surface, carrier, surfacePart }) => ({ surface, carrier, ...(surfacePart ? { surfacePart } : {}) }));
          if (carriers.length) localFilmTargets = carriers;
          motions.push({ predicate: motion.predicate, surfaces: [...new Set(surfaces)], carriers,
            fragment: clause, evidence: sentence.trim() });
        }
        filmSubject = true;
      } else if (!continuesFilm) filmSubject = false;
      const clauseSubjects = [];
      for (const [predicate, pattern] of SURFACE_PROPERTIES) {
        // A denied dispersal/fall does not erase the explicit film state.
        if (predicate === 'film' && assertedMotion && (film || continuesFilm)) continue;
        for (const property of clause.matchAll(pattern)) {
          if (!positiveSurfaceProperty(clause, property)) continue;
          // A thin film can make its OWN carrier look wet. This is neither
          // saturation nor permission for droplets/flow, and does not move
          // a wall's film to the floor, basin or air. Literal soaking remains
          // the stronger predicate, including “看起来湿透/浸透”.
          const appearanceMoisture = predicate === 'soaked' && /^(?:湿漉漉|湿淋淋)$/u.test(property[0])
            && /(?:显得|看起来|看上去|看着)$/u.test(clause.slice(0, property.index));
          const physicalPredicate = appearanceMoisture ? 'moisture' : predicate;
          const filmCarrier = predicate === 'film' ? parseFilm(property) : null;
          let targets = filmCarrier ? filmCarrier.name ? [{ surface: filmCarrier.surface || filmCarrier.name,
            carrier: filmCarrier.name, ...(filmCarrier.surfacePart ? { surfacePart: filmCarrier.surfacePart } : {}) }] : []
            : predicate === 'clean' ? attachedSurfaceTargets(clause, property, priorMaterials)
              : waterPropertyTargets(clause, property, priorMaterials, localSubjects);
          if (!targets.length && predicate === 'film' && !filmCarrier) targets = restatedFilmTargets(clause, property, localFilmTargets, materialBindings);
          if (!targets.length && physicalPredicate === 'moisture') targets = waterAppearanceTargets(clause, property, localFilmTargets);
          clauseSubjects.push(...targets);
          if (predicate === 'film') localFilmTargets = targets;
          const explicitTargets = predicate === 'clean' ? explicitCarrierTargets(clause, property, priorMaterials) : [];
          const smoothClass = predicate === 'clean' && /光滑/u.test(clause.match(ALL_SURFACES)?.[0] || '');
          targets.forEach(({ surface, carrier, surfacePart }) => properties.push({ surface, predicate: physicalPredicate, fragment: clause, evidence: sentence.trim(),
            ...(surfacePart ? { surfacePart } : {}),
            ...(predicate === 'film' ? { carrier } : {}),
            ...(predicate === 'clean' ? { carrier, carrierBound: explicitTargets.some((target) => target.surface === surface && target.carrier === carrier) } : {}),
            ...(surface === '*' && smoothClass ? { carrierConstraint: { predicate: 'smooth' } } : {}) }));
          if (includeUnbound && !targets.length) properties.push({ surface: null, predicate: physicalPredicate, fragment: clause, evidence: sentence.trim() });
        }
      }
      if (clauseSubjects.length) {
        if (!film && !samePropertySubjects(localSubjects, clauseSubjects)) localFilmTargets = [];
        localSubjects = clauseSubjects;
      } else if (bindings.length) {
        const subjects = [...new Set(bindings.map(({ surface }) => surface))].map((surface) => ({ surface, carrier: surface }));
        if (!samePropertySubjects(localSubjects, subjects)) localFilmTargets = [];
        localSubjects = subjects;
      }
      else if (!surfacePredicateContinuation(clause) && !film && !continuesFilm) { localSubjects = []; localFilmTargets = []; }
      const cleanLaw = clause.match(CLEAN_SURFACE_LAW);
      if (cleanLaw && positivePredicate(clause, cleanLaw.index)
        && !/(?:并非|不是|并不是|不代表|不能说)[^，。；]{0,12}(?:无法|不能|没法|无从|永无)/u.test(cleanLaw[0])) {
        const targets = cleanLawCarriers(clause, cleanLaw, priorCleanSubjects);
        for (const target of targets) properties.push({ ...target, predicate: 'clean', fragment: clause, evidence: sentence.trim() });
        if (includeUnbound && !targets.length) properties.push({ surface: null, predicate: 'clean', fragment: clause, evidence: sentence.trim() });
      }
      priorCleanSubjects = cleanSubjectList(clause);
    }
  }
  return { properties, motions, carrierTraits, currentMaterialBindings };
}

/** One source relation structure is used by writer disambiguation AND by
 * validation. Original source bytes and stage/settlement authority stay on
 * each binding; a matching adjective elsewhere is not a relation. */
export function buildSurfacePropertyAuthority(card = {}) {
  const authority = buildReferentAuthority(card);
  const bindings = [];
  const motions = [];
  const carrierTraits = [];
  const materialBindings = [];
  let priorGroup = '';
  let materials = new Map();
  let filmMaterials = [];
  for (const record of surfaceSourceRecords(card, authority)) {
    if (record.group !== priorGroup) { materials = new Map(); filmMaterials = []; priorGroup = record.group; }
    const frame = buildKnowledgeFrame([record.text]);
    if (frame.reported.length || frame.conditional.length || frame.uncertain.length) continue;
    // The same source-presence gate used for referents rejects optional
    // action/phase descriptions even in a legacy plain-string fixture.
    if (!currentSourcePresenceFacts([record.text]).length) continue;
    const claims = collectSurfaceClaims(record.text, materials, { materialBindings: filmMaterials, sourceRecord: record });
    const recordMaterials = claims.currentMaterialBindings.map((binding) => ({ ...binding, sourceText: record.text, kind: record.kind,
      ...(record.sourceRef ? { sourceRef: record.sourceRef } : {}), ...(record.unitId ? { unitId: record.unitId } : {}) }));
    materialBindings.push(...recordMaterials);
    filmMaterials.push(...recordMaterials);
    carrierTraits.push(...claims.carrierTraits.map((trait) => ({ ...trait, sourceText: record.text, kind: record.kind,
      ...(record.sourceRef ? { sourceRef: record.sourceRef } : {}), ...(record.unitId ? { unitId: record.unitId } : {}) })));
    claims.properties.forEach((claim) => {
      const binding = { ...claim, sourceText: record.text, kind: record.kind,
        ...(record.sourceRef ? { sourceRef: record.sourceRef } : {}), ...(record.unitId ? { unitId: record.unitId } : {}) };
      bindings.push(binding);
      // One-way, same-carrier physical implication: a sourced surface water
      // film is mildly wet. It does not create a fog film from humidity,
      // saturate a surface, condense droplets, or authorize touching it.
      if (claim.predicate === 'film') bindings.push({ ...binding, predicate: 'moisture',
        derivation: { rule: 'surface-water-film-implies-moisture-v1', from: 'film', grantsContact: false } });
    });
    motions.push(...claims.motions.map(motion => ({ ...motion, sourceText: record.text, kind: record.kind,
      ...(record.sourceRef ? { sourceRef: record.sourceRef } : {}), ...(record.unitId ? { unitId: record.unitId } : {}) })));
  }
  return { version: 'surface-property-authority-v8-shared-film-carrier', enabled: authority.enabled,
    typed: authority.typed, bindings, motions, carrierTraits, materialBindings };
}

function supportsSurfaceClaim(binding, claim, authority, narrativeTraits = []) {
  if (binding.predicate !== claim.predicate || binding.surface !== claim.surface && binding.surface !== '*') return false;
  if ((binding.predicate === 'film' || binding.derivation?.from === 'film') && !isCurrentFilmSourceFact(binding.sourceText)) return false;
  if (binding.surfacePart && binding.surfacePart !== claim.surfacePart) return false;
  const carrier = claim.carrier || claim.surface;
  // A direct cleanliness assertion remains direct evidence, not an inferred
  // smoothness proof. Preserve its actual table/basin/cabinet identity too.
  if (binding.surface !== '*' && ['clean', 'film'].includes(binding.predicate) && binding.carrier
    && binding.carrier !== carrier) return false;
  if (!binding.carrierConstraint) return true;
  // Repeating the SAME restricted universal is valid without pretending an
  // individual carrier has that property. Dropping the qualifier is not.
  if (binding.surface === '*' && claim.surface === '*') {
    return binding.carrierConstraint.predicate === 'smooth' && claim.carrierConstraint?.predicate === 'smooth';
  }
  if (binding.carrierConstraint.predicate !== 'smooth' || !carrier || carrier === '*' || claim.carrierBound !== true) return false;
  const sameCarrier = (trait) => trait.surface === claim.surface && trait.carrier === carrier && trait.predicate === 'smooth';
  // Prose may contradict a sourced carrier, but cannot self-authorize an
  // unknown one by adding "smooth". Positive witnesses come only from the
  // independently gated source/program-settlement authority above.
  if (narrativeTraits.some((trait) => sameCarrier(trait) && trait.value === false)) return false;
  const witnesses = authority.carrierTraits.filter(sameCarrier);
  return witnesses.some(({ value }) => value === true) && !witnesses.some(({ value }) => value === false);
}

/** The reverse cleanliness check uses the SAME carrier rule as the positive
 * permission path. A permanent law about smooth objects cannot prove that an
 * unknown floor, grout gap or bath is smooth (and therefore cannot be dirty).
 * This only narrows that contradiction; it does not approve a new dirty fact. */
export function hasPermanentCleanSurfaceConstraint(narrative, fragment, card = {}, { sourcePattern } = {}) {
  if (!(sourcePattern instanceof RegExp)) return false;
  const authority = buildSurfacePropertyAuthority(card);
  const pattern = new RegExp(sourcePattern.source, sourcePattern.flags.replace(/[gy]/gu, ''));
  const bindings = authority.bindings.filter((binding) => binding.predicate === 'clean' && pattern.test(binding.fragment));
  if (!bindings.length) return false;
  const narrativeTraits = collectSurfaceClaims(narrative, new Map()).carrierTraits;
  const dirtyLink = /^(?:(?:的)?表面|上|内|里|处|仍然|仍|却|也|还|有|留着|留有|留下|沾有|沾着|满是|堆着|残留着?|覆盖着?|可见|现出|显出|能看见|一层|一些|少量|厚厚的?|\s)*$/u;
  for (const property of String(fragment).matchAll(/斑驳|污垢|污渍|脏污|残渣|积灰/gu)) {
    const targets = attachedSurfaceTargets(fragment, property);
    const mentions = surfaceMentions(fragment);
    const after = mentions.find((mention) => mention.index >= property.index + property[0].length);
    // A directly modified tile WALL is still that wall; bare "tiles" with
    // no carrier remain unbound rather than borrowing every tiled surface.
    const nominalWall = after && /^(?:的)?(?:瓷砖|白瓷|瓷)?$/u.test(
      fragment.slice(property.index + property[0].length, after.index));
    if (!targets.length && nominalWall) targets.push({ surface: after.surface, carrier: after.carrier });
    const before = mentions.filter((mention) => mention.end <= property.index);
    const locatedAfter = after && targets.some((target) => target.surface === after.surface && target.carrier === after.carrier)
      && /^(?:的|贴在|粘在|黏在|卡在|堆在|在|于|\s)*$/u.test(fragment.slice(property.index + property[0].length, after.index));
    const bound = Boolean(nominalWall || locatedAfter || before.length && dirtyLink.test(fragment.slice(before.at(-1).end, property.index)));
    for (const target of targets) {
      if (!bound) continue;
      const claim = { ...target, predicate: 'clean', carrierBound: true };
      if (bindings.some((binding) => supportsSurfaceClaim(binding, claim, authority, narrativeTraits))) return true;
    }
  }
  return false;
}

const propertySourceKey = (value) => String(value).normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');

/** At most two tiny writer labels resolve a bare material's sourced carrier.
 * They are not new prose, edits to the archive, a new fact selection, or a
 * grant for unknown wording/conditions. The validator uses these same edges. */
export function sourceSurfaceSubjectNotes(facts = [], card = {}) {
  const authority = buildSurfacePropertyAuthority(card);
  const notes = [];
  let count = 0, chars = 0;
  if (!authority.typed) return notes;
  for (const [index, fact] of facts.entries()) {
    if (count >= 2 || surfaceMentions(fact).length) continue;
    const frame = buildKnowledgeFrame([fact]);
    if (frame.conditional.length || frame.reported.length || frame.uncertain.length) continue;
    const key = propertySourceKey(fact);
    const matching = authority.bindings.filter((binding) => binding.kind === 'source-observation' && binding.sourceRef
      && binding.surface !== '*' && [binding.sourceText, binding.evidence, binding.fragment].some((text) => propertySourceKey(text) === key));
    const subjects = [...new Set(matching.map(({ surface }) => surface))];
    if (!subjects.length || subjects.length > 2) continue;
    const note = `主体：${subjects.join('、')}`;
    if (chars + note.length > 32) continue;
    notes[index] = note; count += 1; chars += note.length;
  }
  return notes;
}

/** The legacy family gate must not reject the same surface relation (including
 * a one-way film -> mild moisture entailment) supported by current source or
 * an actual program settlement. Every matching predicate needs a carrier;
 * a wet wall cannot donate this exemption to an unbound wet-air claim. */
export function hasSupportedSurfaceProperty(narrative, fragment, card = {}) {
  const authority = buildSurfacePropertyAuthority(card);
  const predicates = new Set(collectSurfaceClaims(fragment, new Map(), { includeUnbound: true }).properties.map(({ predicate }) => predicate));
  if (!predicates.size) return false;
  const collected = collectSurfaceClaims(narrative, new Map(), { includeUnbound: true, materialBindings: authority.materialBindings });
  if (predicates.has('film') && collected.motions.some(motion => !supportsFilmMotion(motion, authority.motions))) return false;
  const claims = collected.properties.filter((claim) => predicates.has(claim.predicate));
  return claims.length > 0 && claims.every((claim) => claim.surface && authority.bindings.some((binding) =>
    supportsSurfaceClaim(binding, claim, authority, collected.carrierTraits)));
}

function supportsFilmMotion(claim, motions) {
  if (!Array.isArray(claim.carriers) || !claim.carriers.length) return false;
  // Explicit other surfaces are event arguments too: a sourced fall FROM
  // a wall does not authorize landing ON a table. A repeated owner noun is
  // redundant with the carrier binding, unlike an additional destination.
  const others = motion => [...new Set(motion.surfaces.filter(surface => !motion.carriers.some(carrier => carrier.surface === surface)))];
  const claimOthers = others(claim);
  return motions.some(supported => isCurrentFilmSourceFact(supported.sourceText)
    && ['source-observation', 'source-image-observation', 'program-settlement', 'legacy-source'].includes(supported.kind)
    && supported.predicate === claim.predicate && Array.isArray(supported.carriers)
    && supported.carriers.length === claim.carriers.length
    && others(supported).length === claimOthers.length && others(supported).every(surface => claimOthers.includes(surface))
    && supported.carriers.every(source => claim.carriers.some(target => source.surface === target.surface
      && source.carrier === target.carrier && source.surfacePart === target.surfacePart)));
}

/** Relational complement to the generic attribute check. An ambiguous
 * surface is left unverified, never recorded as approved. Explicit claims
 * cannot borrow a property from another concrete carrier or an untriggered
 * source rule; persistent surface state does not grant a new film event. */
export function findSurfacePropertyBindingIssues(narrative = '', card = {}) {
  const authority = buildSurfacePropertyAuthority(card);
  if (!authority.enabled) return [];
  const motions = authority.motions;
  const issues = [];
  const cleanCandidates = [];
  for (const paragraph of currentNarrativeText(narrative, card.protagonist?.memoryCue).split(/\n\s*\n+/u)) {
    const paragraphMaterials = new Map();
    for (const { text, originalText } of extractCurrentVisualEvidence(paragraph, { retainOriginal: true, visualTerms: SURFACE_VISUAL_TERMS })) {
      const claims = collectSurfaceClaims(text, paragraphMaterials, { materialBindings: authority.materialBindings });
      for (const claim of claims.properties) {
        if (authority.bindings.some((binding) => supportsSurfaceClaim(binding, claim, authority, claims.carrierTraits))) continue;
        if (claim.predicate === 'clean') {
          cleanCandidates.push({ ...claim, evidence: originalText || claim.evidence });
          continue;
        }
        issues.push({ identity: '表面属性缺少同主体来源', evidence: originalText || claim.evidence,
          fragment: claim.fragment, pruneMode: 'sentence', surface: claim.surface, property: claim.predicate });
      }
      for (const claim of claims.motions) {
        if (supportsFilmMotion(claim, motions)) continue;
        issues.push({ identity: '常驻表面状态未授权新雾汽事件', evidence: originalText || claim.evidence,
          fragment: claim.fragment, pruneMode: 'sentence', property: 'film', event: claim.predicate,
          surfaces: claim.surfaces });
      }
    }
  }
  const neutral = assessNeutralCleanClaims(narrative, card, cleanCandidates);
  const allowed = new Set(neutral.allowed.map(detail => detail.index));
  const limited = new Set(neutral.issues.map(detail => detail.index));
  for (const [index, claim] of cleanCandidates.entries()) {
    if (allowed.has(index) || limited.has(index)) continue;
    issues.push({ identity: '表面属性缺少同主体来源', evidence: claim.evidence,
      fragment: claim.fragment, pruneMode: 'sentence', surface: claim.surface, property: claim.predicate });
  }
  issues.push(...neutral.issues.map(issue => ({ ...issue, surface: cleanCandidates[issue.index]?.surface })));
  return issues.filter((issue, index, all) => all.findIndex((other) => other.identity === issue.identity
    && other.fragment === issue.fragment && other.surface === issue.surface && other.event === issue.event) === index);
}
