import crypto from 'node:crypto';
import { buildReferentAuthority } from './referent-authority.js';
import { collectBoundSourceClaimRecords } from './source-claim-authority.js';
import { projectNarrativeMemorySpans } from './memory-marker.js';
import { NEUTRAL_APPEARANCE_POLICY, NEUTRAL_APPEARANCE_POLICY_VERSION } from './creative-detail-policy.js';

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const aliases = Object.freeze({
  '墙面': ['墙面', '墙壁', '墙体', '墙砖', '墙'],
  '地面': ['地面', '地板', '地坪', '地砖'],
  '天花板': ['天花板', '天花', '顶棚'],
  '门': ['门板', '门扇', '门'],
  '洗手台': ['洗手台面', '洗手台'], '桌面': ['桌面'], '柜面': ['柜面'], '台面': ['台面'],
});
const staticClean = /干净|洁净/u;
const nonLocal = /任何|所有|一切|每(?:个|种|件|处|一)|无论|不论|永远|永恒|始终|一直|总是|永无|永久|自动|自行|自我清洁/u;
const epistemic = /据说|听说|声称|传闻|文档|资料|规定|记载|曾经|从前|过去|昔日|如果|假如|假设|要是|倘若|想象|梦里/u;
const tactile = /触感|手感|摸|触碰|触摸|擦|抹|清洗|冲洗|洗过|洗了|搓|拂|指尖|指腹|手掌|手背/u;
const functional = /安全|无害|无毒|无菌|抗菌|杀菌|消毒|食用|饮用|能喝|可喝|治愈|恢复|修复|供电|逃生|出口|保证|证明|意味着|所以|因此/u;
const bodySurface = /^(?:物品|物件|物体|表面|环境|空气|房间|空间|它|其|它们|\*)$/u;
const sourceKey = record => `${record.unitId || ''}|${record.sourceRef?.url || ''}|${record.sourceRef?.entryIndex ?? ''}|${record.sourceRef?.text || ''}`;

function currentPresenceRecords(card) {
  const authority = buildReferentAuthority(card);
  if (!authority.typed) return [];
  const bound = collectBoundSourceClaimRecords(card).records.filter(record => record.role === 'observation');
  return authority.records.filter(record => {
    if (record.kind === 'source-observation') return bound.some(unit => sourceKey(unit) === sourceKey(record)
      && unit.text.includes(record.text));
    if (record.kind === 'source-image-observation') return typeof card.narrativeSourceNodeId === 'string'
      && card.narrativeSourceNodeId.length > 0 && record.regionId === card.narrativeSourceNodeId;
    return record.kind === 'settled-instance';
  });
}

function carrierNames(carrier) { return aliases[carrier] || [carrier]; }
function carrierOccurrences(text, carrier) {
  if (typeof carrier !== 'string' || !carrier.length) return [];
  return carrierNames(carrier).flatMap(name => {
    const found = []; let cursor = 0;
    while ((cursor = text.indexOf(name, cursor)) >= 0) {
      // A basin's 洗手台面 is not a free-standing generic 台面 identity.
      if (!(carrier === '台面' && /(?:洗手|洗手台的|桌子的|柜子的|桌面的|柜面的)$/u.test(text.slice(0, cursor)))) found.push({ index: cursor, end: cursor + name.length, name });
      cursor += name.length;
    }
    return found;
  });
}
function presenceFor(carrier, records, qualifier = '') {
  return records.find(record => carrierOccurrences(record.text, carrier).some(mention => {
    const prefix = record.text.slice(0, mention.index);
    if (/(?:没有|并无|无|不存在|未见|不见|看不到|看不见|找不到)(?:任何|一个|一张|一台|一扇|一面|一块)?$/u.test(prefix)) return false;
    if (qualifier && !record.text.includes(qualifier + mention.name) && !record.text.includes(qualifier + '的' + mention.name)
      && !/(?:所有|四面|四周|全部|均|都)/u.test(record.text)) return false;
    return true;
  }));
}
function surfaceMentions(text, names) {
  return names.flatMap(name => carrierOccurrences(text, name).map(found => ({ ...found, carrier: name })))
    .sort((left, right) => left.index - right.index || right.end - left.end)
    .filter((mention, index, all) => !all.slice(0, index).some(prior => prior.index <= mention.index && prior.end >= mention.end));
}
function dirtyConflict(carrier, records) {
  const surfaceNames = [...new Set(Object.keys(aliases).concat(carrier))];
  const conjunction = /^\s*(?:和|与|及|、|以及)\s*$/u;
  const propertyBridge = /^(?:(?:的)?(?:表面|上面|上|处)|都|均|很|十分|非常|比较|看起来|显得|有|带有|留有|满是|布满|覆盖着|沾着|沾满|一层|一些|明显的|厚厚的|\s)*$/u;
  const universalSurface = /^(?:(?:这里|此处|房间里|本层级|整个层级)(?:的)?)?(?:所有|一切|全部|任何|每(?:一)?(?:个|件))(?:的)?(?:物体|物件|物品)(?:的)?(?:表面)?/u;
  for (const record of records) {
    // Keep the complete source sentence, including exceptions and qualifiers.
    // A current class constraint can contradict an independently visible object;
    // it is never used by the separate object-presence gate.
    for (const sentence of record.text.split(/[。！？；\n]/u)) {
      if (epistemic.test(sentence)) continue;
      for (const match of sentence.matchAll(/脏污|脏|污渍|污垢|污痕|积灰|灰尘|霉斑|发霉|(?:并不|并非|不是|不)(?:太|很|那么|完全)?(?:干净|洁净)/gu)) {
        const prefix = sentence.slice(0, match.index);
        if (/(?:没有|并无|无|未见|不见|看不到|看不见|并不|并非|不)(?:任何|一点|半点|太|很|明显的?)?$/u.test(prefix)) continue;
        // Naming dirt in a negative adhesion rule is not a dirty observation.
        if (/^(?:无法|不能|不会|从未|不)(?:在[^，。；]{0,12})?(?:停留|驻足|附着|留存|留下)/u.test(sentence.slice(match.index + match[0].length))) continue;
        const wholePrefix = prefix.trim();
        const exception = wholePrefix.match(/^(?:除了|除去|除)([^，,。！？；]{1,80})[，,]\s*/u);
        const generalPrefix = exception ? wholePrefix.slice(exception[0].length) : wholePrefix;
        const universal = generalPrefix.match(universalSurface);
        if (universal && propertyBridge.test(generalPrefix.slice(universal[0].length))) {
          if (!exception) return true;
          const list = exception[1].trim().replace(/(?:以外|之外)$/u, '');
          const excluded = surfaceMentions(list, surfaceNames);
          // Only an explicit list of concrete exceptions can determine that
          // this carrier is outside it. Unknown class membership is not guessed.
          const explicitList = excluded.length > 0 && !list.slice(0, excluded[0].index).trim()
            && !list.slice(excluded.at(-1).end).trim()
            && excluded.every((mention, index) => !index || conjunction.test(list.slice(excluded[index - 1].end, mention.index)));
          if (explicitList && !excluded.some(mention => mention.carrier === carrier)) return true;
        }
        const mentions = surfaceMentions(prefix, surfaceNames);
        const nearest = mentions.at(-1);
        // Keep established named dirty claims, including dirt colour/quantity,
        // but do not jump from an exception into a different comma clause.
        if (!nearest || /[，,]/u.test(prefix.slice(nearest.end))) continue;
        // Only a pure conjunction joins subjects of this SAME dirty predicate.
        // Spatial modifiers and earlier predicates stop the subject group.
        let first = mentions.length - 1;
        while (first > 0 && conjunction.test(prefix.slice(mentions[first - 1].end, mentions[first].index))) first--;
        const subjectPrefix = prefix.slice(0, mentions[first].index);
        if (/(?:并非|不是|未必|不一定)(?:所有|全部|任何|每(?:一)?(?:个|件))?\s*$/u.test(subjectPrefix)) continue;
        if (mentions.slice(first).some(mention => mention.carrier === carrier)) return true;
      }
    }
  }
  return false;
}

function paragraphsOf(text) {
  let cursor = 0;
  return text.split(/\n\s*\n+/u).filter(raw => raw.trim()).map((raw, index) => {
    const at = text.indexOf(raw, cursor); const value = raw.trim(); cursor = at + raw.length;
    const start = at + raw.indexOf(value);
    return { number: index + 1, start, end: start + value.length, text: value, sha256: sha(value) };
  });
}
function bindingOf(narrative, fragment, projection, paragraphs, used) {
  let cursor = 0;
  while ((cursor = narrative.indexOf(fragment, cursor)) >= 0) {
    const start = cursor, end = start + fragment.length; cursor += fragment.length;
    if (used.has(start) || !projection.current.some(span => span.start <= start && span.end >= end)) continue;
    const paragraph = paragraphs.find(part => part.start <= start && part.end >= end);
    if (paragraph) { used.add(start); return { start, end, paragraph: paragraph.number,
      paragraphStart: paragraph.start, paragraphEnd: paragraph.end, paragraphSha256: paragraph.sha256,
      originalSha256: sha(fragment) }; }
  }
  return null;
}
function resolvedCarrier(claim, narrative, binding, records) {
  let carrier = claim.carrier || claim.surface;
  if (carrier !== '台面') return carrierOccurrences(claim.fragment, carrier).length ? carrier : '';
  const explicit = claim.fragment.match(/(洗手台|桌面|柜面)(?:的)?台面/u)?.[1];
  if (explicit) return explicit;
  if (presenceFor('台面', records)) return '台面';
  // Narrative discourse may identify a part, never establish its existence.
  // Only a unique immediately preceding visible carrier in this paragraph
  // can resolve bare 台面. A catalogue or an older paragraph cannot do so.
  const prefix = narrative.slice(binding.paragraphStart, binding.start).trim().replace(/[，,。！？；]+$/u, '');
  const prior = prefix.split(/[。！？；]/u).at(-1) || '';
  if (epistemic.test(prior)) return '';
  const candidates = ['洗手台', '桌面', '柜面'].filter(name => carrierOccurrences(prior, name).length
    && presenceFor(name, records));
  return candidates.length === 1 ? candidates[0] : '';
}

/** Optional authorial latitude for already-visible carriers. Input claims
 * come from the existing relation parser, NOT new source facts. No record,
 * inventory, sourceRef, settlement, or image approval is created or changed. */
export function assessNeutralCleanClaims(narrative = '', card = {}, claims = []) {
  const text = String(narrative), records = currentPresenceRecords(card);
  // Current known constraints may contradict a detail without installing
  // their class of objects. Presence still comes ONLY from the records above.
  const constraints = collectBoundSourceClaimRecords(card).records;
  const projection = projectNarrativeMemorySpans(text, card.protagonist?.memoryCue);
  const paragraphs = paragraphsOf(text), used = new Map(), allowed = [], denied = [], issues = [];
  const narrativeSha256 = sha(text);
  for (const [index, claim] of claims.entries()) {
    const decline = reason => denied.push({ index, reason });
    const fragment = typeof claim?.fragment === 'string' ? claim.fragment : '';
    const clean = fragment.match(staticClean);
    const carrierMentions = carrierOccurrences(fragment, claim?.carrier || claim?.surface || '');
    const carrierEnd = carrierMentions.filter(mention => mention.end <= (clean?.index ?? -1)).at(-1)?.end;
    const propertyScope = carrierEnd === undefined ? fragment : fragment.slice(carrierEnd);
    if (claim?.predicate !== 'clean' || claim.carrierBound !== true || !fragment || !clean
      || bodySurface.test(claim.carrier || claim.surface || '') || nonLocal.test(fragment) || epistemic.test(fragment)
      || tactile.test(fragment.replace(/洗手台面|洗手台/gu, '台'))
      || functional.test(propertyScope)
      || /(?:没有|并不|并非|不是|未|不)(?:很|太|那么|那样)?$/u.test(fragment.slice(0, clean.index))) { decline('not_static_visual_clean'); continue; }
    const key = `${claim.carrier || claim.surface}|${fragment}`;
    if (!used.has(key)) used.set(key, new Set());
    const binding = bindingOf(text, fragment, projection, paragraphs, used.get(key));
    if (!binding) { decline('unbound_current_text'); continue; }
    const localPrefix = text.slice(binding.paragraphStart, binding.start).split(/[，,。！？；\n]/u).at(-1) || '';
    if (epistemic.test(localPrefix) || tactile.test(localPrefix.replace(/洗手台面|洗手台/gu, '台'))) {
      decline('reported_imagined_or_tactile_context'); continue;
    }
    const carrier = resolvedCarrier(claim, text, binding, records);
    const qualifier = fragment.match(/(左侧|右侧|左边|右边|前方|后方)(?:的)?(?:墙面|墙壁|门|台面|洗手台|桌面|柜面)/u)?.[1] || '';
    const presence = carrier && presenceFor(carrier, records, qualifier);
    if (!presence) { decline('no_current_visible_carrier'); continue; }
    // Source-observation referents may be clause-sized. Use their full bound
    // unit instead so an exception cannot be stripped by presence projection.
    if (dirtyConflict(carrier, [...records.filter(record => record.kind !== 'source-observation'), ...constraints])) {
      decline('source_dirty_conflict'); continue;
    }
    const detail = { index, policyVersion: NEUTRAL_APPEARANCE_POLICY_VERSION, carrier, property: 'clean',
      narrativeSha256, ...binding, fragment, evidence: claim.evidence || fragment,
      authorialAppearance: true, grantsPresence: false, grantsSourceAuthority: false, grantsPersistence: false,
      grantsImageApproval: false, presenceEvidence: { kind: presence.kind, unitId: presence.unitId || '',
        textSha256: sha(presence.text), ...(presence.regionId ? { regionId: presence.regionId } : {}) } };
    if (allowed.length >= NEUTRAL_APPEARANCE_POLICY.maxDetails) {
      decline('neutral_appearance_limit');
      issues.push({ ...detail, code: 'neutral_appearance_limit', identity: `中性静态外观超过${NEUTRAL_APPEARANCE_POLICY.maxDetails}处`,
        severity: 'high', maxDetails: NEUTRAL_APPEARANCE_POLICY.maxDetails, pruneMode: 'sentence' });
    } else allowed.push(detail);
  }
  return { policyVersion: NEUTRAL_APPEARANCE_POLICY_VERSION, maxDetails: NEUTRAL_APPEARANCE_POLICY.maxDetails,
    allowed, denied, issues, grantsSourceAuthority: false, grantsImageApproval: false };
}
