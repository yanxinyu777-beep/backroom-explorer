/** Located, bounded route repairs. This module makes NO text/model request,
 * settles no movement, inserts no traversal prose and grants no certificate. */
import { validateJourneyWritingRoute } from './journey-writing.js';
import { inspectJourneyNarrativeOccurrences, verifyJourneyNarrativeBindings } from './journey-occurrence.js';

const hanLength = (value) => String(value ?? '').match(/\p{Script=Han}/gu)?.length ?? 0;
const clone = (value) => structuredClone(value);
const paragraphIndex = (evidence) => evidence.span.paragraphStart;
function fail(code) {
  throw Object.assign(new Error(code), { code, retryable: false, stage: 'journey-repair-input' });
}

function checkedHints(value, paragraphs, steps) {
  if (!Array.isArray(value) || value.length !== steps.length) return null;
  const ranges = value.map((range, slot) => range?.nodeId === steps[slot].nodeId
    && Number.isInteger(range.paragraphStart) && Number.isInteger(range.paragraphEnd)
    && range.paragraphStart >= 0 && range.paragraphStart < range.paragraphEnd
    && range.paragraphEnd <= paragraphs.length
    ? { nodeId: range.nodeId, paragraphStart: range.paragraphStart, paragraphEnd: range.paragraphEnd }
    : null);
  if (ranges.some((range) => !range) || ranges[0].paragraphStart !== 0
    || ranges.at(-1).paragraphEnd !== paragraphs.length
    || ranges.slice(1).some((range, index) => ranges[index].paragraphEnd !== range.paragraphStart)) return null;
  return ranges;
}

function uniqueToNode(fact, node, nodes) {
  return !nodes.some((other) => other.nodeId !== node.nodeId
    && other.facts.some((candidate) => candidate.sourceText === fact.sourceText));
}

function currentNamedObservation(mention) {
  if (mention.kind !== 'non-arrival-mention') return false;
  const before = mention.text.slice(0, mention.text.indexOf(mention.alias));
  // Looking at an explicitly named place locates the sentence to EDIT, not
  // a completed arrival. Future plans, remembered places and other actors
  // must not displace a current paragraph merely because they name a node.
  return /遥望|望向|望着|望见|看向|看着|远处/u.test(before)
    && !/没有|并未|未曾|不曾|不会|不能|不敢|不再|不必|还没|尚未|想|希望|盼|打算|准备|决定|计划|如果|假如|倘若|要是|将会|下一步|接下来|以后|曾经|从前|那时|传闻|据说|据报告|回头|回望/u.test(before)
    && !/^(?:他|她|它|他们|她们|它们|居民|店员|守卫|实体|怪物|灯光|光线|光斑|视线|目光|声音|水流|影子|风)/u.test(mention.text);
}

function candidateRanges(diagnostic, route, suggestedNodeRanges) {
  const { nodes, paragraphs } = diagnostic;
  const anchors = nodes.map((node, slot) => {
    if (slot === 0) return { index: 0, basis: 'program-selected-start-only' };
    const arrival = node.arrivals[0];
    if (arrival) return { index: paragraphIndex(arrival), basis: 'actual-traversal-text' };
    const core = node.facts.filter((fact) => fact.isCore && uniqueToNode(fact, node, nodes))
      .flatMap((fact) => fact.matches).sort((a, b) => a.span.start - b.span.start)[0];
    if (core) return { index: paragraphIndex(core), basis: 'complete-local-core-assertion-only' };
    const other = node.facts.filter((fact) => uniqueToNode(fact, node, nodes))
      .flatMap((fact) => fact.matches).sort((a, b) => a.span.start - b.span.start)[0];
    if (other) return { index: paragraphIndex(other), basis: 'complete-local-assertion-only' };
    const named = node.mentions.find((mention) => mention.kind === 'present-name-not-arrival');
    if (named) return { index: paragraphIndex(named), basis: 'place-name-only' };
    const observation = node.mentions.find(currentNamedObservation);
    return observation ? { index: paragraphIndex(observation),
      basis: 'unvisited-place-observation-edit-location-only' } : null;
  });
  // A missing middle section can be located between two actual source-bound
  // scene anchors. This is a proposed EDIT LOCATION, not proof the player
  // visited that location. Never arbitrarily divide an ungrounded text in 3.
  if (!anchors[1] && anchors[2]) {
    const firstEvidenceEnd = Math.max(0, ...nodes[0].facts.filter((fact) => fact.isCore)
      .flatMap((fact) => fact.matches.map((match) => paragraphIndex(match))));
    if (firstEvidenceEnd + 1 < anchors[2].index) anchors[1] = {
      index: firstEvidenceEnd + 1, basis: 'gap-between-source-bound-scenes-only' };
  }
  if (anchors.every(Boolean) && anchors[1].index > 0 && anchors[2].index > anchors[1].index
    && anchors[2].index < paragraphs.length) return {
    ranges: nodes.map((node, slot) => ({ nodeId: node.nodeId,
      paragraphStart: anchors[slot].index,
      paragraphEnd: slot === 2 ? paragraphs.length : anchors[slot + 1].index,
      basis: anchors[slot].basis, diagnosticOnly: true, grantsOccurrence: false })),
    usedCallerHints: false,
  };
  const hints = checkedHints(suggestedNodeRanges, paragraphs, route.steps);
  return { ranges: hints?.map((range) => ({ ...range, basis: 'caller-edit-location-only',
    diagnosticOnly: true, grantsOccurrence: false })) ?? null, usedCallerHints: Boolean(hints) };
}

function nodeNeeds(diagnostic, proposed) {
  return diagnostic.nodes.map((node, slot) => {
    const range = proposed.ranges?.[slot];
    const local = (evidence) => range && paragraphIndex(evidence) >= range.paragraphStart
      && paragraphIndex(evidence) < range.paragraphEnd;
    const arrival = node.arrivals.find(local);
    const coreFacts = node.facts.filter((fact) => fact.isCore);
    const missingFacts = coreFacts.filter((fact) => !fact.matches.some((match) => local(match)
      && (!arrival || arrival.evidenceKind === 'experienced-current-traversal'
        || match.span.end >= arrival.span.start)));
    return { slot, nodeId: node.nodeId, positionText: node.positionText, candidateRange: range ?? null,
      arrivalMissing: slot > 0 && !arrival,
      actualArrivalRequirement: slot === 0 ? null : { positionText: node.positionText,
        fromNodeId: diagnostic.nodes[slot - 1].nodeId,
        fromPositionText: diagnostic.nodes[slot - 1].positionText,
        settledBeforeProse: true, completedTraversalRequired: true },
      missingFactIds: missingFacts.map((fact) => fact.factId),
      sourceFacts: coreFacts.map(({ factId, sourceText, sourceIdentity, assetHash }) => ({
        factId, text: sourceText, sourceIdentity, assetHash })),
      existingFactEvidence: coreFacts.flatMap((fact) => fact.matches.filter(local)
        .map((match) => ({ factId: fact.factId, ...clone(match) }))),
      existingArrivalEvidence: arrival ? clone(arrival) : null,
      diagnosticOnly: true, grantsOccurrence: false };
  });
}

function metrics(verification, needs) {
  return { missingArrivals: needs.filter((need) => need.arrivalMissing).length,
    missingCoreFacts: needs.reduce((sum, need) => sum + need.missingFactIds.length, 0),
    structuralIssues: verification.errors.filter((error) => error.code !== 'journey_node_unvisited'
      && error.code !== 'journey_node_fact_missing').map((error) => error.code),
    fullyBound: verification.valid };
}

/** A paragraph-editor compatible plan. All diagnostics carry actual quoted
 * UTF16 spans and complete source facts. Caller-proposed fragment windows
 * may choose an edit location ONLY; the final verifier never consumes them. */
export function buildJourneyRepairPlan({ route, finalScene, memoryCue = '',
  suggestedNodeRanges, maximumTargets = 2 } = {}) {
  if (!route) return null; // Stationary scenes do not acquire a route.
  validateJourneyWritingRoute(route);
  if (!Number.isInteger(maximumTargets) || maximumTargets < 1 || maximumTargets > 3) fail('JOURNEY_REPAIR_TARGET_LIMIT_INVALID');
  const verification = verifyJourneyNarrativeBindings({ route, finalScene, memoryCue });
  if (verification.valid) return null;
  const diagnostic = inspectJourneyNarrativeOccurrences({ route, finalScene, memoryCue });
  const proposed = candidateRanges(diagnostic, route, suggestedNodeRanges);
  const needs = nodeNeeds(diagnostic, proposed);
  const deficits = needs.filter((need) => need.arrivalMissing || need.missingFactIds.length);
  const candidates = deficits.filter((need) => need.candidateRange)
    .sort((a, b) => Number(b.arrivalMissing) - Number(a.arrivalMissing) || a.slot - b.slot);
  const targets = [];
  const selected = new Set();
  for (const need of candidates) {
    const index = need.candidateRange.paragraphStart;
    if (selected.has(index)) continue; // Same-paragraph visits need a structural edit, not a fake split.
    selected.add(index);
    const paragraph = diagnostic.paragraphs[index];
    const requiredFacts = need.sourceFacts.filter((fact) => need.missingFactIds.includes(fact.factId));
    const preserveFacts = need.existingFactEvidence.filter((match) => match.span.paragraphStart === index)
      .map((match) => need.sourceFacts.find((fact) => fact.factId === match.factId))
      .filter((fact, at, list) => fact && list.findIndex((other) => other.factId === fact.factId) === at);
    const reasons = [need.arrivalMissing
      ? `本段缺少已经到达${need.positionText}的实际经历；写已完成的路程，不写准备、希望或遥望，不新增接触或终点后行动`
      : `本段保留${need.positionText}的当前经历与顺序`,
    ...requiredFacts.map((fact) => `补足本处的完整现场断言：${fact.text}`),
    ...preserveFacts.map((fact) => `保留已经写对的事实：${fact.text}`)];
    targets.push({ index, nodeId: need.nodeId, positionText: need.positionText,
      original: paragraph.text, quotedSpan: { start: paragraph.start, end: paragraph.end, text: paragraph.text },
      paragraphIndex: index, reasons, minimumHan: hanLength(paragraph.text),
      missingFactIds: [...need.missingFactIds], requiredFacts, preserveFacts,
      actualArrivalRequirement: need.arrivalMissing ? need.actualArrivalRequirement : null,
      candidateRange: clone(need.candidateRange),
      appendOnly: false, requireUnusedFact: false, requireMemoryCue: false, enforcePlanTerms: false,
      // Neighbours are style/continuity context only. They cannot authorize a
      // stone floor, ankle-depth water or contact with rails from a bad draft.
      beforeContext: diagnostic.paragraphs[index - 1]?.text.slice(-60) ?? '',
      afterContext: diagnostic.paragraphs[index + 1]?.text.slice(0, 60) ?? '',
      contextIsFactualAuthority: false,
    });
    if (targets.length >= maximumTargets) break;
  }
  targets.sort((a, b) => a.index - b.index);
  const targetIds = new Set(targets.map((target) => target.nodeId));
  const lockedParagraphIndices = diagnostic.paragraphs.filter((paragraph) => !selected.has(paragraph.index))
    .map((paragraph) => paragraph.index);
  return { version: 'journey-located-repair-plan-v1', routeId: route.routeId, routeDigest: route.digest,
    finalTextDigest: diagnostic.finalTextDigest, narrativeDigest: diagnostic.narrativeDigest,
    memoryCue, paragraphs: diagnostic.paragraphs.map((paragraph) => paragraph.text),
    minimumNarrativeHan: hanLength(finalScene?.narrative), targets, lockedParagraphIndices,
    nodes: needs, pendingNodes: deficits.filter((need) => !targetIds.has(need.nodeId)),
    inputMetrics: metrics(verification, needs), originalErrors: clone(verification.errors),
    candidateNodeRanges: proposed.ranges, usedCallerHints: proposed.usedCallerHints,
    status: targets.length ? 'located-edit-pending' : 'structural-diagnosis-required',
    noWholeChapterRewrite: targets.length > 0, publicationReady: false, grantsOccurrence: false,
    textHttpCalls: 0, modelCalls: 0 };
}

export function assertJourneyRepairPlanCurrent(plan, { route, finalScene } = {}) {
  validateJourneyWritingRoute(route);
  const diagnostic = inspectJourneyNarrativeOccurrences({ route, finalScene, memoryCue: plan?.memoryCue });
  if (plan?.version !== 'journey-located-repair-plan-v1' || plan.routeDigest !== route.digest
    || plan.finalTextDigest !== diagnostic.finalTextDigest || plan.narrativeDigest !== diagnostic.narrativeDigest)
    fail('JOURNEY_REPAIR_BASE_CHANGED');
  return true;
}

/** Small complete edit requests. If a target cannot fit, fail explicitly;
 * never truncate a factual qualifier or replace the whole chapter. */
export function buildJourneyRepairRequest(plan, { maximumCharacters = 1600 } = {}) {
  if (!plan?.targets?.length || !Number.isInteger(maximumCharacters) || maximumCharacters < 500)
    fail('JOURNEY_REPAIR_REQUEST_INVALID');
  const system = '你是中文小说编辑，只改指定段落，保持第一人称、原文口吻和真实内容。写已经完成的路程，不替玩家增加行动。只返回JSON：{"replacements":[{"index":0,"text":"完整替换段落"}]}，不返全文。';
  const request = (targets) => `只修这些段落，其余锁定。邻文仅衔接，不作事实，原段里的新增地面、水深、伤势也不因此真实。\n${targets.map((target, index) =>
    `index=${index}，位置=${target.positionText}，至少${target.minimumHan}汉字。\n${target.reasons.join('。')}。\n原段：${target.original}\n前文：${target.beforeContext}\n后文：${target.afterContext}`).join('\n')}\n不用守规说明来代替经历，不返回未指定的段落。`;
  let selected = [...plan.targets];
  while (selected.length && system.length + request(selected).length > maximumCharacters) selected.pop();
  if (!selected.length) fail('JOURNEY_REPAIR_PACKET_TOO_LARGE');
  const localPlan = { ...plan, targets: selected,
    lockedParagraphIndices: plan.paragraphs.map((_, index) => index)
      .filter((index) => !selected.some((target) => target.index === index)) };
  const user = request(selected);
  return { system, user, promptCharacters: system.length + user.length,
    plan: localPlan, outputMode: 'json', publicationReady: false, modelCalls: 0 };
}

/** Check an editor's proposal against the original locked text AND rerun
 * actual occurrence/fact validation. This is only convergence eligibility;
 * full grounding, literary and pixel/semantic checks remain mandatory. */
export function assessJourneyRepairCandidate({ plan, route, baseScene, candidateScene } = {}) {
  assertJourneyRepairPlanCurrent(plan, { route, finalScene: baseScene });
  const candidate = inspectJourneyNarrativeOccurrences({ route, finalScene: candidateScene, memoryCue: plan.memoryCue });
  const targetIndices = new Set(plan.targets.map((target) => target.index));
  const untouched = candidate.paragraphs.length === plan.paragraphs.length
    && plan.paragraphs.every((paragraph, index) => targetIndices.has(index) || candidate.paragraphs[index].text === paragraph);
  if (!untouched) return { acceptedForWholeSceneValidation: false, reason: 'locked-paragraphs-changed',
    publicationReady: false, grantsOccurrence: false };
  const verification = verifyJourneyNarrativeBindings({ route, finalScene: candidateScene, memoryCue: plan.memoryCue });
  const proposed = candidateRanges(candidate, route);
  const needs = nodeNeeds(candidate, proposed);
  const currentMetrics = metrics(verification, needs);
  const regressed = [];
  for (const original of plan.nodes) {
    const now = needs.find((need) => need.nodeId === original.nodeId);
    if (!original.arrivalMissing && now.arrivalMissing) regressed.push(`${original.nodeId}:arrival`);
    for (const fact of original.sourceFacts) if (!original.missingFactIds.includes(fact.factId)
      && now.missingFactIds.includes(fact.factId)) regressed.push(`${original.nodeId}:${fact.factId}`);
  }
  if (hanLength(candidateScene?.narrative) < plan.minimumNarrativeHan) regressed.push('narrative-length');
  const inputTotal = plan.inputMetrics.missingArrivals + plan.inputMetrics.missingCoreFacts;
  const currentTotal = currentMetrics.missingArrivals + currentMetrics.missingCoreFacts;
  const newStructural = currentMetrics.structuralIssues.filter((code) => !plan.inputMetrics.structuralIssues.includes(code));
  regressed.push(...newStructural);
  const improved = verification.valid || currentTotal < inputTotal
    || currentTotal === inputTotal && currentMetrics.structuralIssues.length < plan.inputMetrics.structuralIssues.length;
  return { acceptedForWholeSceneValidation: improved && !regressed.length,
    reason: regressed.length ? 'journey-regression' : improved ? 'journey-improved' : 'journey-no-improvement',
    fullyBound: verification.valid, metrics: currentMetrics, regressed, verification,
    publicationReady: false, grantsOccurrence: false };
}
