import crypto from 'node:crypto';
import { currentSceneTextDigest } from '../images/semantic-gate.js';
import { validateJourneyWritingRoute, createJourneyActionWindow, journeyNodeMention } from './journey-writing.js';
import { currentNarrativeText } from './memory-marker.js';
import { matchSourceProposition } from './source-propositions.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const NON_ACTUAL = /(?:没有|并未|未曾|不曾|不会|不能|不敢|不再|不必|还没|尚未|想|希望|盼|打算|准备|决定|计划|如果|假如|倘若|要是|将会|下一步|接下来|以后|曾经|从前|那时|传闻|据说|据报告)/u;
const ARRIVAL = /(?:我)?(?:已|已经|终于|便|又|随后|于是)?(?:抵达|到达|来到|到了|走到|走进|进入|穿过|站在|停在|立在|身在|置身于)/u;
const COMPLETED_TRAVEL = /(?:我)?(?:已|已经|终于|便|又|随后|于是)?(?:抵达|到达|来到|到了|走到|走进|进入|穿过)/u;
const OTHER_ACTOR = /^(?:他|她|它|他们|她们|它们|居民|店员|守卫|实体|怪物|灯光|光线|光斑|视线|目光|声音|水流|影子|风)/u;
const EXPERIENCED_TRAVERSAL = /(?:走|穿行|行走|跑)起来(?:才|就)(?:知道|发现|明白|觉出|感觉)|(?:我)?(?:已经|终于|便|又)?(?:跨|迈|走|踏)(?:到位|过来|过去|过了|完了)|(?:我)?(?:沿着|顺着)[^，。！？；]{1,24}(?:走过|经过|穿行)/u;

function issue(code, message, details = []) { return { code, message, details, severity: 'high' }; }
function sourceIdentity(route) { return structuredClone(route.sourceIdentity); }
function paragraphsWithOffsets(value = '') {
  const output = [];
  for (const match of String(value).matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]+)*/gu)) {
    const raw = match[0]; const offset = raw.search(/\S/u); const text = raw.trim();
    if (text) output.push({ index: output.length, start: match.index + Math.max(0, offset),
      end: match.index + raw.trimEnd().length, text });
  }
  return output;
}

function currentClauses(paragraph, memoryCue = '') {
  const current = currentNarrativeText(paragraph.text, memoryCue);
  const clauses = [];
  let cursor = 0;
  for (const match of current.matchAll(/[^。！？；，,\n]+[。！？；，,\n]?/gu)) {
    const text = match[0].trim().replace(/[。！？；，,\n]+$/u, '');
    if (!text) continue;
    const local = paragraph.text.indexOf(text, cursor);
    if (local < 0) continue;
    cursor = local + text.length;
    clauses.push({ text, start: paragraph.start + local, end: paragraph.start + cursor,
      paragraphStart: paragraph.index, paragraphEnd: paragraph.index + 1 });
  }
  return clauses;
}

// Chinese normally carries one assertion over a comma ("圆形拱洞，沿水道
// 延伸"). Losing that subject/predicate link creates a false missing-fact
// repair. Join only adjacent clauses in the SAME sentence. The complete
// source assertion still has to pass its subject/attribute/negation matcher;
// arbitrary paragraph nouns, another sentence and recollections never join.
function currentAssertions(paragraph, memoryCue = '') {
  const clauses = currentClauses(paragraph, memoryCue);
  const assertions = [...clauses];
  for (let index = 0; index < clauses.length - 1; index++) {
    const left = clauses[index]; const right = clauses[index + 1];
    const localStart = left.end - paragraph.start;
    const localEnd = right.start - paragraph.start;
    if (!/^[\s，,]+$/u.test(paragraph.text.slice(localStart, localEnd))
      || OTHER_ACTOR.test(right.text) || left.text.length + right.text.length > 180) continue;
    assertions.push({ ...left, end: right.end,
      text: paragraph.text.slice(left.start - paragraph.start, right.end - paragraph.start),
      assertionText: `${left.text} ${right.text}`, evidenceKind: 'same-sentence-assertion' });
  }
  return assertions;
}

function assertionMatches(fact, assertion) {
  return matchSourceProposition(fact.text, assertion.assertionText ?? assertion.text, { factualBinding: true });
}

function completedAtNode(clause, nodeId, window, { travel = false } = {}) {
  if (!clause || OTHER_ACTOR.test(clause.text)) return false;
  // "到X时/到了X以后" is an actual perfective arrival in a narrated
  // experience, even without "我终于抵达". Its own pre-predicate modal
  // scope still distinguishes "如果到X时" or "打算到X".
  const bare = clause.text.match(/到[^，。！？；]{1,28}(?:时|的时候|之后|以后|后)/u);
  const predicate = clause.text.match(travel ? COMPLETED_TRAVEL : ARRIVAL) || (bare ? { 0: '到', index: bare.index } : null);
  if (!predicate || NON_ACTUAL.test(clause.text.slice(0, predicate.index))) return false;
  // The place belongs after the actual predicate. A noun elsewhere in a
  // paragraph or a direction still visible from another node is not arrival.
  const destination = clause.text.slice(predicate.index + predicate[0].length);
  return journeyNodeMention(destination, window)?.nodeId === nodeId
    && !/(?:时|后)(?:我)?(?:就|将|会|要|准备|打算)/u.test(destination)
    && !/(?:是|仍是|还是)(?:不可能|一个(?:愿望|打算|计划))/u.test(destination);
}

function traversalAtNode(paragraph, step, window, memoryCue = '') {
  const clauses = currentClauses(paragraph, memoryCue);
  const explicit = clauses.find((clause) => completedAtNode(clause, step.nodeId, window, { travel: true }));
  if (explicit) {
    const index = clauses.indexOf(explicit);
    const bareTimedArrival = /^到/u.test(explicit.text) && /时|之后|以后|后/u.test(explicit.text);
    if (!bareTimedArrival || !/^(?:我)?(?:将|会|要|打算|准备)/u.test(clauses[index + 1]?.text || '')) {
      return { ...explicit, evidenceKind: 'completed-destination' };
    }
    return null;
  }
  const named = clauses.find((clause) => {
    const mention = journeyNodeMention(clause.text, window);
    if (mention?.nodeId !== step.nodeId) return false;
    return !NON_ACTUAL.test(clause.text.slice(0, clause.text.indexOf(mention.alias)))
      && !/之后将|以后会|时(?:我)?(?:要|将|会)|(?:打算|准备|计划)/u.test(clause.text);
  });
  const assertions = currentAssertions(paragraph, memoryCue);
  if (!named || !step.coreFactIds.every((id) => {
    const fact = step.localFacts.find((candidate) => candidate.id === id);
    return assertions.some((assertion) => assertionMatches(fact, assertion));
  })) return null;
  const experienced = clauses.find((clause) => {
    if (OTHER_ACTOR.test(clause.text)) return false;
    const predicate = clause.text.match(EXPERIENCED_TRAVERSAL);
    return predicate && !NON_ACTUAL.test(clause.text.slice(0, predicate.index));
  });
  return experienced ? { ...experienced, evidenceKind: 'experienced-current-traversal',
    nodeNameEvidence: { ...named } } : null;
}

function checkedNodeRanges(ranges, paragraphs, steps) {
  if (!Array.isArray(ranges) || ranges.length !== 3) return null;
  const result = ranges.map((range, index) => {
    if (range?.nodeId !== steps[index].nodeId || !Number.isInteger(range.paragraphStart)
      || !Number.isInteger(range.paragraphEnd) || range.paragraphStart < 0
      || range.paragraphEnd <= range.paragraphStart || range.paragraphEnd > paragraphs.length) return null;
    const start = paragraphs[range.paragraphStart]?.start;
    const end = paragraphs[range.paragraphEnd - 1]?.end;
    if (range.start !== undefined && range.start !== start || range.end !== undefined && range.end !== end) return null;
    return { nodeId: range.nodeId, start, end, paragraphStart: range.paragraphStart, paragraphEnd: range.paragraphEnd };
  });
  if (result.some((range) => !range) || result[0].paragraphStart !== 0
    || result[2].paragraphEnd !== paragraphs.length
    || result.slice(1).some((range, index) => result[index].paragraphEnd !== range.paragraphStart)) return null;
  return result;
}

function evidenceSpan(assertion) {
  return { start: assertion.start, end: assertion.end,
    paragraphStart: assertion.paragraphStart, paragraphEnd: assertion.paragraphEnd };
}

/** Diagnostic evidence is available EVEN WHEN paragraph ranges fail. It is
 * never a node binding or an observation authority. Partial local facts and
 * names can help an editor locate a repair, but cannot certify arrival. */
export function inspectJourneyNarrativeOccurrences({ route, finalScene, memoryCue = '' } = {}) {
  validateJourneyWritingRoute(route);
  const narrative = String(finalScene?.narrative ?? '');
  const paragraphs = paragraphsWithOffsets(narrative);
  const window = createJourneyActionWindow(route);
  const nodes = route.steps.map((step, slot) => {
    const arrivals = paragraphs.map((paragraph) => traversalAtNode(paragraph, step, window, memoryCue))
      .filter(Boolean).map((arrival) => ({ ...arrival, span: evidenceSpan(arrival) }));
    const facts = step.localFacts.map((fact) => {
      const matches = paragraphs.flatMap((paragraph) => currentAssertions(paragraph, memoryCue)
        .filter((assertion) => assertionMatches(fact, assertion))
        .map((assertion) => ({ text: assertion.text, ...(assertion.assertionText
          ? { assertionText: assertion.assertionText } : {}), span: evidenceSpan(assertion) })));
      return { factId: fact.id, sourceText: fact.text, isCore: step.coreFactIds.includes(fact.id),
        sourceIdentity: sourceIdentity(route), assetHash: step.assetHash, matches };
    });
    const aliases = window.positions[slot].aliases;
    const mentions = paragraphs.flatMap((paragraph) => currentClauses(paragraph, memoryCue)
      .flatMap((clause) => {
        const alias = aliases.find((value) => clause.text.includes(value));
        if (!alias) return [];
        const before = clause.text.slice(0, clause.text.indexOf(alias));
        const actual = !NON_ACTUAL.test(before) && !OTHER_ACTOR.test(clause.text)
          && !/望向|望着|望见|遥望|朝着|看向|看着|远处|回头|回望/u.test(before);
        return [{ text: clause.text, alias, kind: actual ? 'present-name-not-arrival' : 'non-arrival-mention',
          span: evidenceSpan(clause) }];
      }));
    return { slot, nodeId: step.nodeId, positionText: step.programSettled.positionText,
      initialProgramPosition: slot === 0, arrivals, facts, mentions };
  });
  return { version: 'journey-occurrence-diagnostic-v1', routeDigest: route.digest,
    finalTextDigest: currentSceneTextDigest(finalScene), narrativeDigest: hash(narrative),
    paragraphs, nodes, publicationReady: false, grantsOccurrence: false };
}

/** Proposals are not certificates: only completed destination predicates may
 * suggest a split. No visible object or future sentence selects a route. The
 * verifier below independently checks every range, fact and transition. */
export function proposeJourneyNarrativeRanges({ route, finalScene, memoryCue = '' } = {}) {
  validateJourneyWritingRoute(route);
  const paragraphs = paragraphsWithOffsets(finalScene?.narrative);
  const window = createJourneyActionWindow(route);
  const cuts = route.steps.slice(1).map((step) => paragraphs.find((paragraph) =>
    traversalAtNode(paragraph, step, window, memoryCue))?.index);
  if (cuts.some((index) => index === undefined) || cuts[0] <= 0 || cuts[1] <= cuts[0]) return null;
  return route.steps.map((step, index) => ({ nodeId: step.nodeId,
    paragraphStart: index === 0 ? 0 : cuts[index - 1],
    paragraphEnd: index === 2 ? paragraphs.length : cuts[index] }));
}

/** Verify the FINAL unmodified prose, not a model's claim that it visited a
 * node. Strict ordered paragraph windows, actual movement predicates and all
 * local core assertions are necessary. Unknown paraphrases fail closed and
 * need a targeted revision/manual diagnosis; this grants neither literary
 * acceptance nor pixel/semantic image approval. Offsets are raw UTF-16. */
export function verifyJourneyNarrativeBindings({ route, finalScene, nodeRanges, transitionRanges,
  finalTextDigest: suppliedDigest, narrativeDigest: suppliedNarrativeDigest, memoryCue = '' } = {}) {
  validateJourneyWritingRoute(route);
  const narrative = String(finalScene?.narrative ?? '');
  const finalTextDigest = currentSceneTextDigest(finalScene);
  const narrativeDigest = hash(narrative);
  const window = createJourneyActionWindow(route);
  const paragraphs = paragraphsWithOffsets(narrative);
  const errors = [];
  if (!narrative.trim()) errors.push(issue('journey_narrative_missing', '行程没有最终正文。'));
  if (suppliedDigest !== undefined && suppliedDigest !== finalTextDigest
    || suppliedNarrativeDigest !== undefined && suppliedNarrativeDigest !== narrativeDigest) errors.push(issue(
    'journey_final_digest_changed', '行程绑定不属于当前最终正文，不能复用旧稿的经过记录。'));
  if (/\[\[(?:node|scene|route)[^\]]*\]\]|<(?:node|scene|route)[^>]*>/iu.test(narrative)) errors.push(issue(
    'journey_hidden_marker', '正文含内部节点标记；必须重新写成原生叙述，不能靠删标记伪造经历。'));
  const proposed = nodeRanges ?? proposeJourneyNarrativeRanges({ route, finalScene, memoryCue });
  const ranges = checkedNodeRanges(proposed, paragraphs, route.steps);
  if (!ranges) {
    const diagnostic = inspectJourneyNarrativeOccurrences({ route, finalScene, memoryCue });
    const details = diagnostic.nodes.map((node) => {
      const missing = node.facts.filter((fact) => fact.isCore && !fact.matches.length);
      const namedParagraphs = node.mentions.map((mention) => mention.span.paragraphStart);
      const factParagraphs = node.facts.filter((fact) => fact.isCore)
        .flatMap((fact) => fact.matches.map((match) => match.span.paragraphStart));
      const paragraphIndices = [...new Set([...namedParagraphs, ...factParagraphs])];
      return { nodeId: node.nodeId, positionText: node.positionText, paragraphIndices,
        arrivalMissing: node.slot > 0 && !node.arrivals.length,
        actualArrivalRequirement: node.slot === 0 ? '起点由程序预先确定，写当前所见即可'
          : `在原生叙述中完成到达${node.positionText}，不能以遥望、打算、曾经或程序visited替代`,
        missingFactIds: missing.map((fact) => fact.factId),
        sourceFacts: node.facts.filter((fact) => fact.isCore).map(({ factId, sourceText }) => ({ factId, text: sourceText })),
        quotedSpans: paragraphIndices.map((index) => ({ ...paragraphs[index],
          paragraphIndex: index })),
        diagnosticOnly: true, grantsOccurrence: false };
    });
    errors.push(issue('journey_paragraph_ranges_invalid',
      '三处经历缺少按正文顺序独立、连续且不重叠的段落范围。', details));
  }
  const bindings = []; const evidenceByNode = {}; const completedTransitions = [];
  if (ranges) {
    for (const [index, range] of ranges.entries()) {
      const step = route.steps[index];
      const localParagraphs = paragraphs.slice(range.paragraphStart, range.paragraphEnd);
      const clauses = localParagraphs.flatMap((paragraph) => currentClauses(paragraph, memoryCue));
      const assertions = localParagraphs.flatMap((paragraph) => currentAssertions(paragraph, memoryCue));
      const arrival = index > 0 ? localParagraphs.map((paragraph) => traversalAtNode(paragraph, step, window, memoryCue)).find(Boolean)
        : clauses.find((clause) => completedAtNode(clause, step.nodeId, window));
      // The initial point was fixed by the program before prose. It may be
      // rendered as immediate observation instead of another "I stand here"
      // report; later points ALWAYS require a completed traversal predicate.
      if (index > 0 && !arrival) errors.push(issue('journey_node_unvisited',
        '正文只提名、遥望或计划去节点，没有实际完成到达。', [step.nodeId]));
      const factEvidence = [];
      for (const factId of step.coreFactIds) {
        const fact = step.localFacts.find(({ id }) => id === factId);
        const eligible = assertions.filter((clause) => !arrival || arrival.evidenceKind === 'experienced-current-traversal'
          || clause.end >= arrival.start);
        const matched = eligible.find((assertion) => assertionMatches(fact, assertion));
        if (!matched) errors.push(issue('journey_node_fact_missing',
          '该画面的核心事实没有作为这个已抵达节点的完整现场断言写出；名词或计划不能代替。', [step.nodeId, factId, fact.text]));
        else factEvidence.push({ factId, sourceIdentity: sourceIdentity(route), assetHash: step.assetHash,
          text: matched.text, span: { start: matched.start, end: matched.end,
            paragraphStart: matched.paragraphStart, paragraphEnd: matched.paragraphEnd } });
      }
      // Local properties of another picture must not be assembled into this
      // room. A clearly signalled recollection/looking back is not local, but
      // cannot count as evidence for the remembered node either.
      const mixed = [];
      for (const other of route.steps.filter((candidate) => candidate.nodeId !== step.nodeId)) {
        for (const factId of other.coreFactIds) {
          const fact = other.localFacts.find(({ id }) => id === factId);
          if (step.localFacts.some((local) => local.text === fact.text)) continue;
          const wronglyHere = assertions.find((clause) => !/回想|想起|记起|记得|刚才|方才|来路|先前|后方|身后|远处|遥望/u.test(clause.text)
            && assertionMatches(fact, clause));
          if (wronglyHere) mixed.push({ otherNodeId: other.nodeId, factId, text: wronglyHere.text });
        }
      }
      if (mixed.length) errors.push(issue('journey_mixed_local_scene',
        '正文把另一处画面的局部对象拼进同一地点，不能以三图属于同层级代替空间绑定。', mixed));
      const narrativeText = narrative.slice(range.start, range.end);
      bindings.push({ nodeId: step.nodeId, occurrence: 'observed-after-settlement',
        sourceIdentity: sourceIdentity(route), routeDigest: route.digest, finalTextDigest, narrativeDigest,
        narrativeText, span: { ...range }, ...(arrival ? { arrivalEvidence: { ...arrival } } : { initialProgramPosition: true }) });
      evidenceByNode[step.nodeId] = { nodeId: step.nodeId, authority: 'validated-current-node',
        sourceIdentity: sourceIdentity(route), routeDigest: route.digest, finalTextDigest, narrativeDigest,
        text: factEvidence.map(({ text }) => text).join('；'),
        confirmedFactIds: factEvidence.map(({ factId }) => factId), factEvidence, span: { ...range } };
      if (index > 0 && arrival) {
        const edge = route.transitions[index - 1];
        completedTransitions.push({ fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId,
          occurred: true, routeDigest: route.digest, finalTextDigest, narrativeDigest,
          narrativeText: narrative.slice(arrival.start, arrival.end),
          span: { start: arrival.start, end: arrival.end,
            paragraphStart: arrival.paragraphStart, paragraphEnd: arrival.paragraphEnd } });
      }
    }
    // Supplied transition spans are rechecked against independently parsed
    // occurrences. Neither client text nor "occurred:true" is an authority.
    if (transitionRanges !== undefined && (!Array.isArray(transitionRanges) || transitionRanges.length !== 2
      || transitionRanges.some((range, index) => {
        const actual = completedTransitions[index];
        return !actual || range.fromNodeId !== actual.fromNodeId || range.toNodeId !== actual.toNodeId
          || range.start !== actual.span.start || range.end !== actual.span.end;
      }))) errors.push(issue('journey_transition_range_changed', '提供的过渡范围不等于正文中实际已完成的过渡。'));
  }
  const valid = errors.length === 0;
  return { version: 'journey-narrative-occurrence-v1', valid, errors,
    routeId: route.routeId, routeDigest: route.digest, finalTextDigest, narrativeDigest,
    sourceIdentity: sourceIdentity(route), nodeRanges: ranges,
    narrativeNodeBindings: valid ? bindings : [], currentEvidenceByNode: valid ? evidenceByNode : {},
    completedTransitions: valid ? completedTransitions : [],
    status: valid ? 'occurrence-bound-pending-image-and-literary-review' : 'occurrence-not-established',
    publicationReady: false, sceneQualified: false };
}
