import { buildKnowledgeFrame, hasLeadingKnowledgeCondition, partitionKnowledgeUnits, partitionKnowledgeSentences } from './knowledge-frame.js';
import { validateJourneyWritingRoute } from './journey-writing.js';
import { hasNoActivationPrerequisites } from '../source-unit-conditions.js';
import { sourceClaimScopeIdentity as scopeIdentity, isValidSourceClaimRef as validSourceRef,
  isValidSourceClaimScope as validScope } from './source-claim-authority.js';

const text = (value) => typeof value === 'string' ? value.trim() : '';
const EXPLICIT_PRESENCE = /(?:安装(?:着|了|有|在)|摆放(?:着|了|有|在)|放着|摆着|挂着|立着|生长(?:着|有)|长着|排列(?:着|有)|设有|装有|放置(?:着|了|有|在)|随处可见|存在着|(?:眼前|面前|身旁|脚边|墙上|桌上|室内|屋内|房间内|门厅内)[^。；]{0,20}有)/u;
const CLASS_QUANTIFIER = /(?:任何|所有|每台|每一台|无论|凡是|所有的|一切|等设备|携带的(?:设备|物品)|(?:用电|电子|示时|观测|通讯|通信|机械)设备)/u;
// This is predicate/epistemic classification, not a list of forbidden items.
// "GPS无法正常运行" describes a capability; "墙上装有GPS终端" binds
// an instance. "指南针转得乱" asserts a current state, not the rule alone.
const CAPABILITY = /(?:无法|不能|不可|可以|能够|可用于|可用来|用于|不能够|无法正常|不能正常)[^。；]{0,28}(?:运行|工作|运转|使用|读取|识别|记录|显示|定位|导航|通信|通讯|拍摄|观测|供电|供暖|取暖|检测|计时|计量|打开|关闭)|(?:设备|仪器|机器|终端)[^。；]{0,18}(?:不受|将|会|可以|能够)|(?:无线电|通信|通讯)[^。；]{0,18}(?:会|将|变得|不可靠|失真)|(?:指针|时钟|示时设备)[^。；]{0,18}(?:总处于|始终|永远|恒定|总是)/u;
const RULE_PREDICATE = /(?:会|将|总|始终|永远|恒定|能够|可以|无法|不能|不受|失效|失真|不可靠|不工作|不运行)/u;

export function isReferentClassKnowledge(value = '') {
  const clause = text(value);
  return !EXPLICIT_PRESENCE.test(clause)
    && (CAPABILITY.test(clause) || CLASS_QUANTIFIER.test(clause) && RULE_PREDICATE.test(clause));
}

/** Keep physical source statements, not conditional uses/witness episodes.
 * A later rule cannot donate its equipment to the earlier environment; nor
 * can one rule erase an independent physical sentence from the same entry. */
export function currentSourcePresenceFacts(facts = []) {
  return facts.flatMap((raw) => partitionKnowledgeUnits(raw).flatMap((unit) => {
    const frame = buildKnowledgeFrame([unit]);
    if (frame.reported.length || hasLeadingKnowledgeCondition(unit)
      || /^(?:只要|要是|假设|假使|倘使)/u.test(text(unit))
      || /(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(unit)) return [];
    return partitionKnowledgeSentences(unit, { preserveLeadingCondition: false }).flatMap((sentence) => {
      const state = buildKnowledgeFrame([sentence]);
      if (state.reported.length || state.conditional.length || state.uncertain.length) return [];
      return sentence.split(/[，,；;]/u).filter((clause) => !isReferentClassKnowledge(clause)).map(text).filter(Boolean);
    });
  }));
}

function inventoryNames(items) {
  return Array.isArray(items) ? [...new Set(items.flatMap((item) => typeof item === 'string' ? [item]
    : item && (item.qty === undefined || Number(item.qty) > 0) ? [item.name] : []).map(text).filter(Boolean))] : [];
}

/** The server's current instance authority, separate from possible actions.
 * In typed mode, action text/target, old prose and generic noun catalogues
 * never establish a new object. Legacy small fixtures retain their old
 * context/target inference until their caller supplies typed evidence.
 * This records evidence, not literary quality or image approval. */
export function buildReferentAuthority(card = {}) {
  const level = card.levelFacts || {};
  const scope = scopeIdentity(card);
  const typed = Boolean(scope || Array.isArray(level.writingUnits) || Array.isArray(level.sourceImageWritingUnits)
    || level.validationSourceView || card.imageItinerary);
  const ownedItems = inventoryNames(card.narrativeActionAuthority?.inventoryItems ?? card.currentInventory);
  const records = [];
  const add = (values, kind, provenance) => currentSourcePresenceFacts(values)
    .forEach((value) => records.push({ text: value, kind, ...provenance }));
  if (!typed) {
    add(level.allowedFacts || [], 'legacy-source');
    // Compatibility only: typed production cards must never take this path.
    add([card.previousContext || '', card.actionResolution?.target || ''], 'legacy-context');
  } else if (validScope(scope, card)) {
    for (const unit of level.writingUnits || []) {
      if (unit.role !== 'observation' || unit.conditions || !hasNoActivationPrerequisites(unit)
        || !validSourceRef(unit.sourceRef, scope, level.validationSourceRecords)) continue;
      const original = text(unit.originalText || unit.text);
      if (!original || !unit.sourceRef.text.includes(original)) continue;
      add([unit.text], 'source-observation', { sourceRef: unit.sourceRef, unitId: unit.id });
    }
    // A legal program-selected location is a location instance, not proof
    // that a noun anywhere in its source paragraph is installed beside me.
    if (text(scope.location) && scope.sourceRefs.some((ref) => Number.isInteger(ref?.entryIndex)
      && text(ref.text).includes(scope.location))) records.push({ text: scope.location, kind: 'settled-position',
      sourceRefs: scope.sourceRefs, selectionReason: scope.selectionReason });
    for (const instance of card.settledSceneInstances || []) {
      if (instance?.authority !== 'program-settlement' || instance.status !== 'settled' || instance.authorized !== true
        || !text(instance.resolutionId) || !text(instance.name) || !Array.isArray(instance.sourceRefs)
        || !instance.sourceRefs.some((ref) => validSourceRef(ref, scope, level.validationSourceRecords)
          && currentSourcePresenceFacts([ref.text]).some((fact) => fact.includes(instance.name)))) continue;
      records.push({ text: instance.name, kind: 'settled-instance', resolutionId: instance.resolutionId,
        sourceRefs: instance.sourceRefs });
    }
  }
  if (card.imageItinerary) {
    try {
      const route = validateJourneyWritingRoute(card.imageItinerary);
      if (route.sourceIdentity.levelSlug === card.levelSlug
        && card.actionResolution?.authorized === true && card.narrativeActionAuthority?.canRelocate === true) {
        for (const step of route.steps) {
          if (card.narrativeSourceNodeId && step.nodeId !== card.narrativeSourceNodeId) continue;
          add(step.localFacts.map((fact) => fact.text), 'source-image-observation', {
            regionId: step.nodeId, imageHash: step.assetHash, sourceIdentity: step.sourceIdentity });
          records.push({ text: step.programSettled.positionText, kind: 'settled-position', regionId: step.nodeId,
            sourceIdentity: step.sourceIdentity });
        }
      }
    } catch { /* Unvalidated/mutated image facts cannot establish instances. */ }
  }
  ownedItems.forEach((name) => records.push({ text: name, kind: 'inventory' }));
  return { version: 'referent-authority-v1', typed, enabled: typed || (level.allowedFacts || []).length > 0,
    records, ownedItems };
}
