import { compileLevelFacts, makeStableLevelId } from '../domain/level-facts.js';

export const LEVEL_BLUEPRINT_VERSION = '2026-07-10.level-blueprint.v1';

const MOVEMENT_LANGUAGE = /(?:通过|连接|相连|通向|通往|进入|离开|抵达|沿着?|前往)/u;

function normalize(value = '') {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
}

function comparable(value = '') {
  return normalize(value).toLocaleLowerCase('en-US');
}

function unique(values = []) {
  return [...new Set(values.filter(Boolean))];
}

function sortById(entries = [], property) {
  return [...entries].sort((left, right) => String(left[property]).localeCompare(String(right[property]), 'en-US'));
}

function validFact(fact) {
  return Boolean(
    fact &&
      typeof fact === 'object' &&
      normalize(fact.factId) &&
      normalize(fact.name) &&
      Array.isArray(fact.evidence) &&
      fact.evidence.some((entry) => entry?.polarity !== 'negated' && normalize(entry?.source)),
  );
}

function cloneEvidence(evidence = []) {
  return evidence
    .filter((entry) => entry?.polarity !== 'negated')
    .map((entry) => ({ ...entry }))
    .sort((left, right) => String(left.evidenceId).localeCompare(String(right.evidenceId), 'en-US'));
}

function nodeFromFact(levelId, type, fact) {
  const evidence = cloneEvidence(fact.evidence);
  const firstEvidence = evidence[0] ?? {};
  return {
    nodeId: makeStableLevelId('node', levelId, type, fact.factId),
    type,
    name: fact.name,
    factId: fact.factId,
    source: fact.source ?? firstEvidence.source,
    sourceRef: fact.sourceRef ?? firstEvidence.sourceRef,
    evidence,
  };
}

function occurrenceInExcerpt(node, excerpt) {
  const index = normalize(excerpt).indexOf(normalize(node.name));
  return index >= 0 ? index : Number.POSITIVE_INFINITY;
}

function nodesMentionedByPath(path, nodes, excerpt) {
  return nodes
    .map((node) => ({ node, index: occurrenceInExcerpt(node, excerpt) }))
    .filter(({ index }) => Number.isFinite(index))
    .sort(
      (left, right) =>
        left.index - right.index || left.node.nodeId.localeCompare(right.node.nodeId, 'en-US'),
    )
    .map(({ node }) => node);
}

function movementEdgesFromPath(levelId, path, nodes) {
  const result = [];
  for (const evidence of cloneEvidence(path.evidence)) {
    const excerpt = normalize(evidence.excerpt);
    if (!excerpt || !MOVEMENT_LANGUAGE.test(excerpt)) continue;
    const mentioned = nodesMentionedByPath(path, nodes, excerpt);
    for (let index = 0; index < mentioned.length - 1; index += 1) {
      const from = mentioned[index];
      const to = mentioned[index + 1];
      if (from.nodeId === to.nodeId) continue;
      result.push({
        edgeId: makeStableLevelId('edge', levelId, 'move', path.factId, from.nodeId, to.nodeId),
        type: 'move',
        mode: 'documented',
        fromNodeId: from.nodeId,
        toNodeId: to.nodeId,
        pathFactId: path.factId,
        source: evidence.source,
        sourceRef: evidence.sourceRef,
        evidence: [evidence],
      });
    }
  }

  const byId = new Map();
  for (const edge of result) {
    const current = byId.get(edge.edgeId);
    if (!current) {
      byId.set(edge.edgeId, edge);
      continue;
    }
    current.evidence = cloneEvidence([...current.evidence, ...edge.evidence]);
  }
  return sortById([...byId.values()], 'edgeId');
}

function blueprintPaths(levelId, paths, edges) {
  return sortById(
    paths.map((path) => {
      const pathId = makeStableLevelId('path', levelId, path.factId);
      const pathEdges = edges.filter((edge) => edge.pathFactId === path.factId).map((edge) => edge.edgeId);
      return {
        pathId,
        factId: path.factId,
        name: path.name,
        source: path.source,
        sourceRef: path.sourceRef,
        evidence: cloneEvidence(path.evidence),
        edgeIds: pathEdges.sort((left, right) => left.localeCompare(right, 'en-US')),
      };
    }),
    'pathId',
  );
}

function objectsFromFacts(levelId, kind, facts, nodes) {
  return sortById(
    facts.filter(validFact).map((fact) => {
      const matchedNodes = nodes.filter((node) => comparable(node.name) === comparable(fact.name));
      return {
        objectId: makeStableLevelId('object', levelId, kind, fact.factId),
        kind,
        name: fact.name,
        factId: fact.factId,
        nodeId: matchedNodes.length === 1 ? matchedNodes[0].nodeId : null,
        source: fact.source,
        sourceRef: fact.sourceRef,
        evidence: cloneEvidence(fact.evidence),
      };
    }),
    'objectId',
  );
}

function entityFromFact(levelId, fact) {
  return {
    entityId: makeStableLevelId('entity', levelId, fact.factId),
    name: fact.name,
    factId: fact.factId,
    source: fact.source,
    sourceRef: fact.sourceRef,
    evidence: cloneEvidence(fact.evidence),
  };
}

function buildRestrictions(facts, nodes, edges) {
  const reasons = [...(facts?.restrictions?.reasons ?? [])].map(normalize).filter(Boolean);
  if (nodes.filter((node) => node.type === 'entrance').length === 0) reasons.push('no_documented_entrance');
  if (nodes.filter((node) => node.type === 'internal' || node.type === 'observation-point').length === 0) {
    reasons.push('no_documented_internal_space');
  }
  if (edges.length === 0) reasons.push('no_documented_movement_edge');
  if (nodes.filter((node) => node.type === 'exit-candidate').length === 0) reasons.push('no_documented_exit_candidate');

  const normalizedReasons = unique(reasons).sort((left, right) => left.localeCompare(right, 'en-US'));
  return {
    mode: normalizedReasons.length > 0 ? 'restricted' : 'grounded',
    reasons: normalizedReasons,
    movement: edges.length > 0 ? 'documented-only' : 'unavailable',
    exit: nodes.some((node) => node.type === 'exit-candidate') ? 'candidate-only' : 'unavailable',
  };
}

/**
 * Builds a graph from LevelFacts only. It deliberately creates no fallback
 * rooms, corridors, or traversal edges when the archive does not document
 * them; callers can inspect `restrictions` before exposing an action.
 */
export function buildLevelBlueprint(facts = {}) {
  const levelId = normalize(facts?.level?.id ?? facts?.level?.slug) || 'level-unknown';
  const entrances = (facts?.entrances ?? []).filter(validFact).map((fact) => nodeFromFact(levelId, 'entrance', fact));
  const internals = (facts?.internals ?? []).filter(validFact).map((fact) => nodeFromFact(levelId, 'internal', fact));
  const observations = (facts?.observationPoints ?? [])
    .filter(validFact)
    .map((fact) => nodeFromFact(levelId, 'observation-point', fact));
  const exits = (facts?.exitCandidates ?? [])
    .filter(validFact)
    .map((fact) => nodeFromFact(levelId, 'exit-candidate', fact));
  const nodes = sortById([...entrances, ...internals, ...observations, ...exits], 'nodeId');
  const paths = (facts?.paths ?? []).filter(validFact);
  const edges = sortById(
    paths.flatMap((path) => movementEdgesFromPath(levelId, path, nodes)),
    'edgeId',
  );
  const restrictions = buildRestrictions(facts, nodes, edges);

  return {
    kind: 'LevelBlueprint',
    version: LEVEL_BLUEPRINT_VERSION,
    level: {
      id: levelId,
      slug: normalize(facts?.level?.slug) || levelId,
      label: normalize(facts?.level?.label) || levelId,
      alias: normalize(facts?.level?.alias),
    },
    status: restrictions.mode,
    restrictions,
    nodes,
    edges,
    paths: blueprintPaths(levelId, paths, edges),
    operableObjects: objectsFromFacts(levelId, 'operable', facts?.operableObjects ?? [], nodes),
    visibleObjects: objectsFromFacts(levelId, 'visible', facts?.visibleObjects ?? [], nodes),
    entities: sortById((facts?.entities ?? []).filter(validFact).map((fact) => entityFromFact(levelId, fact)), 'entityId'),
  };
}

export function compileLevelBlueprint(level = {}, options = {}) {
  return buildLevelBlueprint(compileLevelFacts(level, options));
}

export function isRestrictedLevelBlueprint(blueprint = {}) {
  return blueprint?.status === 'restricted' || blueprint?.restrictions?.mode === 'restricted';
}
