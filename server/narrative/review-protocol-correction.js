import crypto from 'node:crypto';
import { inspectExplicitFindingTargets, normalizeFindingTargetId } from './finding-targets.js';
import { decodeBoundReviewFindings, unresolvedFindingId } from './review-findings.js';
import { splitAssertionClauses } from './assertion-scope.js';

export const REVIEW_PROTOCOL_CORRECTION_VERSION = 'same-packet-relation-correction-v1';
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .filter(key => value[key] !== undefined).map(key => [key, stable(value[key])])) : value;
export const correctionDigest = value => crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
  });
const denseDataArray = value => Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
  && Reflect.ownKeys(value).length === value.length + 1 && Array.from({ length: value.length }, (_, index) =>
    Object.getOwnPropertyDescriptor(value, String(index))).every(descriptor => descriptor
      && Object.hasOwn(descriptor, 'value') && descriptor.enumerable);
const copy = value => JSON.parse(JSON.stringify(value));
const esc = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const placementQualifier = /只有|仅在|只在|仅有|唯一|仅此|必须|禁止|不得|不许|除非|如果|一旦|若|否则|先[^，。]{0,25}再|除了|除去|因为|所以|导致|使得|才/u;
const touchesPlacement = (part, a, b, objects) => [a, b, ...objects].some(word => part.includes(word))
  || /(?:它们|这些用品|那些用品)/u.test(part) && /在|有|找|放|摆/u.test(part);

export function createReviewCorrectionChallenge(plan, receipt) {
  const blockedReasons = [];
  const faults = receipt?.unboundFindings ?? [];
  if (!Array.isArray(faults) || faults.some(record => !record || typeof record !== 'object'
    || !record.binding || !record.target || !record.rawFinding)) return {
    version: REVIEW_PROTOCOL_CORRECTION_VERSION, eligible: false, blockedReasons: ['malformed_fault_record'], faults: [], expectedHolds: [],
  };
  if (!plan?.eligible || receipt?.status !== 'incomplete' || receipt.reviewCompleted
    || receipt.protocolValid || !faults.length || faults.length > 9 || receipt.memoryHolds?.length
    || receipt.reviewCorrections?.length) blockedReasons.push('not_recoverable_review_state');
  const expectedHolds = [];
  const candidates = faults.map((record, index) => {
    const item = record.rawFinding;
    const known = ['kind', 'sentence', 'related', 'reason', 'sourceIds'];
    const fields = item && typeof item === 'object' && !Array.isArray(item) ? Reflect.ownKeys(item) : [];
    const sentence = normalizeFindingTargetId(item?.sentence);
    const span = plan.spans.find(value => value.id === sentence);
    const sourceIds = Object.hasOwn(item ?? {}, 'sourceIds') ? item.sourceIds : [];
    const { id, ...recordData } = record;
    if (record.code !== 'unbound_progress_relation' || record.rawFindingCaptureError
      || id !== unresolvedFindingId(recordData)
      || correctionDigest(record.binding) !== correctionDigest(plan.binding)
      || record.bindingSha256 !== plan.bindingSha256 || record.packetSha256 !== plan.packetSha256
      || record.narrativeSha256 !== plan.binding.narrativeSha256
      || !['link', 'repeat'].includes(item?.kind) || !span
      || Object.entries(span ?? {}).some(([key, value]) => record.target?.[key] !== value)
      || fields.some(key => !known.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(item, key), 'value'))
      || !['kind', 'sentence', 'reason'].every(key => Object.hasOwn(item ?? {}, key))
      || Object.hasOwn(item, 'related') && item.related !== null && item.related !== ''
      || typeof item.reason !== 'string' || item.reason.trim().length < 12 || item.reason.length > 220
      || !Array.isArray(sourceIds) || new Set(sourceIds).size !== sourceIds.length
      || sourceIds.some(sourceId => !plan.sources.some(source => source.id === sourceId))
      || !inspectExplicitFindingTargets({ ...item, sentence }).compatible) blockedReasons.push('nonempty_or_opaque_relation_fault');
    expectedHolds.push(`uninspected_finding:${record.index}:unbound_progress_relation`);
    return { id: `F${index + 1}`, recordId: id, record: copy(record), sentence, original: span?.original ?? '' };
  });
  if ((receipt?.protocolHolds ?? []).some(hold => !expectedHolds.includes(hold))
    || expectedHolds.some(hold => !receipt?.protocolHolds?.includes(hold))
    || (receipt?.rejected ?? []).some(reason => reason !== 'unbound_progress_relation')) blockedReasons.push('other_uninspected_review_content');
  const record = { version: REVIEW_PROTOCOL_CORRECTION_VERSION, binding: copy(plan.binding),
    bindingSha256: plan.bindingSha256, packetSha256: plan.packetSha256,
    priorReceiptSha256: receipt?.receiptSha256 ?? '', faults: candidates, expectedHolds };
  return { ...record, eligible: blockedReasons.length === 0, blockedReasons: [...new Set(blockedReasons)],
    challengeSha256: correctionDigest(record) };
}

export function buildReviewCorrectionTask(challenge, originalTask) {
  if (!challenge?.eligible || !originalTask) return null;
  const system = originalTask.system.replace(/^核断言(?:衔接)?，不改稿不打分。/u, '核原全文与旧诊断。')
    .replace('只回JSON{"issues":[]}', '回JSON含issues和resolutions').replace('至多9项勿凑数', '至多9项');
  const faults = challenge.faults.map(({ id, sentence, record }) => ({ id, sentence, finding: record.rawFinding }));
  const user = originalTask.user.replaceAll('只回issues', '回issues及resolutions')
    .replaceAll('JSON除issues外加memory字段', 'JSON含issues、resolutions和memory字段')
    + `\n同一全文的旧诊断缺关系端，不是改稿任务。逐ID纠正：${JSON.stringify(faults)}\n`
    + '仍完整核六类，issues列其他问题。resolutions逐项：真问题填{id,disposition:"bound",finding:完整诊断}；'
    + '仅因少写来源条目填{id,disposition:"coverage-only",sentence:原T,observed:正文已写位置,omitted:原理由引用的漏写位置}。'
    + 'bound必须保留原kind和原reason，只补关系端和合法来源编号；新发现另列issues。coverage-only不可多填reason或其他键。'
    + '不得撤销真条件、排他、否定或矛盾；不能只填空issues、漏ID或泛说可选。不改正文。';
  if (system.length >= 500 || system.length + user.length > 22000) return null;
  return { ...originalTask, system, user };
}

// Positive proof of a very narrow source subset, not a keyword pardon. The
// source must CURRENTLY state one shared availability predicate at A and B.
// Unknown syntax, another place/phase/trigger, or mixed claims stay on hold.
export function coverageSubsetProof(plan, fault, resolution) {
  if (fault.record.rawFinding.kind !== 'link') return null;
  const { observed, omitted, sentence } = resolution;
  if (sentence !== fault.sentence || typeof observed !== 'string' || typeof omitted !== 'string'
    || observed.length < 2 || omitted.length < 2 || observed === omitted || observed.length > 32 || omitted.length > 32
    || !fault.original.includes(observed) || fault.original.includes(omitted)) return null;
  const oldReason = fault.record.rawFinding.reason;
  if (!oldReason.includes(observed) || !new RegExp(`(?:未覆盖|未提及|未描述|没有提到|没有描述|未写到)[“「『"]${esc(omitted)}[”」』"]`, 'u').test(oldReason)) return null;
  const observations = plan.sourceClaimAuthority?.records?.filter(record => record.role === 'observation') ?? [];
  for (const source of observations) for (const clause of splitAssertionClauses(source.text)) {
    const parallel = clause.text.trim().match(/^(?:(?:你|流浪者|人们)?(?:总|始终|都|均)?(?:能|可(?:以)?)?)?在([^，。；]{1,24}?)(?:和|与|及|、)([^，。；]{1,24}?)(?:都|均)?(?:能|可(?:以)?)?(找到|发现|看见|见到|摆放着|放着|摆着|有)([^，。；]{1,60})$/u);
    if (!parallel) continue;
    const [, a, b, predicate, objectText] = parallel;
    if (!([a, b].includes(observed) && [a, b].includes(omitted))) continue;
    const objects = objectText.split(/和|与|及|、/u).map(value => value.trim());
    if (!objects.length || objects.some(value => value.length < 2 || value.length > 16 || !fault.original.includes(value))) continue;
    if (splitAssertionClauses(source.text).some(part => part.start !== clause.start
      && touchesPlacement(part.text, a, b, objects) && placementQualifier.test(part.text))) continue;
    // Exhaust the specific old claim into its positive source summary,
    // omission statement and an unsubstantiated generic label. Any other
    // factual/conditional/causal allegation remains unresolved.
    let rest = oldReason;
    rest = rest.replace(new RegExp(`${esc(observed)}(?:和|与|及|、)${esc(omitted)}(?:都|均)?(?:有|能找到|可找到|可以找到|放着|摆着)${objects.map(esc).join('(?:和|与|及|、)')}`, 'gu'), '');
    rest = rest.replace(new RegExp(`(?:正文|文中|文本)(?:仅|只)(?:提到|提及|描述|写到|提|写)${esc(observed)}`, 'gu'), '');
    rest = rest.replace(new RegExp(`(?:未覆盖|未提及|未描述|没有提到|没有描述|未写到)[“「『"]${esc(omitted)}[”」』"](?:(?:这一|这个|该)?(?:来源|资料)(?:指定)?(?:位置|条目|内容|信息)?)?`, 'gu'), '');
    rest = rest.replace(/条件指代不完整|指代不完整|资料覆盖不全|描述不完整|信息不完整/gu, '').replace(/[\s，,。；：:]/gu, '');
    if (rest) continue;
    const statement = splitAssertionClauses(fault.original).find(part => {
      const occurrence = part.text.match(/摆放着|摆着|放置着|放着|有|找到/u);
      return occurrence && objects.every(object => part.text.slice(occurrence.index).includes(object));
    });
    if (!statement) continue;
    if (splitAssertionClauses(fault.original).some(part => part.start !== statement.start
      && touchesPlacement(part.text, observed, omitted, objects) && placementQualifier.test(part.text))) continue;
    const positionEnd = statement.end;
    const prefix = fault.original.slice(0, positionEnd);
    // These guard the SAME placement proposition, not a later independent
    // neutral appearance such as an unmarked bottle surface.
    if (placementQualifier.test(prefix)
      || /(?:没有|并无|不存在|不是|并非)[^，。]{0,18}(?:摆|放|找到|有)/u.test(prefix)) continue;
    const row = plan.sources.find(value => value.unitId === source.unitId && value.text === source.text
      && value.role === source.role && correctionDigest(value.sourceRef) === correctionDigest(source.sourceRef)
      && value.conditions === source.conditions && correctionDigest(value.activationRefs) === correctionDigest(source.activationRefs)
      && value.region === source.region && value.location === source.location && value.remoteSubject === source.remoteSubject
      && value.distanceMeters === source.distanceMeters && value.distanceScopeReached === source.distanceScopeReached
      && value.disposition === (source.validationDisposition ?? ''));
    if (!row) continue;
    return { disposition: 'omitted-parallel-source-position-only', sentence, observed, omitted,
      targetOriginal: fault.original, targetStart: fault.record.target.start, targetEnd: fault.record.target.end,
      sourceId: row.id, sourceUnitId: source.unitId, sourceRef: copy(source.sourceRef),
      sourceEvidence: clause.text, sourceStart: clause.start, sourceEnd: clause.end, predicate, objects,
      explanation: `来源的${observed}与${omitted}共享“${predicate}${objectText}”这一命题，原${sentence}只叙述前者；省略后者不构成该位置命题错误。`,
      grantsWholeSentenceApproval: false, grantsQualityApproval: false };
  }
  return null;
}

export function inspectReviewCorrectionResolutions(plan, challenge, resolutions) {
  const rejected = [], findings = [], resolved = [];
  if (!challenge?.eligible || !denseDataArray(resolutions) || resolutions.length !== challenge.faults.length) {
    return { valid: false, rejected: ['correction_resolution_count'], findings, resolved };
  }
  const seen = new Set();
  for (const value of resolutions) {
    const fault = challenge.faults.find(item => item.id === value?.id);
    if (!fault || seen.has(value.id)) { rejected.push('correction_unknown_or_duplicate_id'); continue; }
    seen.add(value.id);
    if (value.disposition === 'bound' && exact(value, ['id', 'disposition', 'finding'])) {
      const checked = decodeBoundReviewFindings(plan, [value.finding]);
      const issue = checked.issues[0];
      if (!checked.protocolValid || checked.protocolHolds.length || checked.issues.length !== 1
        || ![issue.sentence, issue.related].includes(fault.sentence)
        || value.finding?.kind !== fault.record.rawFinding.kind
        || value.finding?.reason !== fault.record.rawFinding.reason) { rejected.push('correction_not_bound_to_original'); continue; }
      findings.push(value.finding); resolved.push({ id: value.id, recordId: fault.recordId, disposition: 'bound', finding: copy(value.finding) });
    } else if (value.disposition === 'coverage-only'
      && exact(value, ['id', 'disposition', 'sentence', 'observed', 'omitted'])) {
      const proof = coverageSubsetProof(plan, fault, value);
      if (!proof) { rejected.push('correction_subset_not_proven'); continue; }
      resolved.push({ id: value.id, recordId: fault.recordId, disposition: 'coverage-only', proof });
    } else rejected.push('correction_resolution_fields');
  }
  return { valid: !rejected.length && seen.size === challenge.faults.length, rejected, findings, resolved };
}
