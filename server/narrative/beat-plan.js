const PLAN_TYPE = 'BeatPlan';
const PLAN_VERSION = 1;

const ABSTRACT_VISUAL_OBJECTS = new Set([
  '场景',
  '环境',
  '异常',
  '物体',
  '东西',
  '画面',
  '空间',
  '氛围',
]);

export class TurnResolutionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TurnResolutionError';
    this.code = code;
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function stableHash(value = '') {
  let hash = 2166136261;
  for (const char of String(value)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function generatedId(kind, seed) {
  return `${kind}-${stableHash(seed)}`;
}

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

function uniqueById(values) {
  const seen = new Set();
  return values.filter((value) => {
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    return true;
  });
}

function buildLookup(values, idKeys) {
  const lookup = new Map();
  for (const value of asArray(values)) {
    if (!isRecord(value)) continue;
    const id = firstText(value, idKeys);
    if (id) lookup.set(id, value);
  }
  return lookup;
}

function firstText(value, keys) {
  for (const key of keys) {
    const candidate = text(value?.[key]);
    if (candidate) return candidate;
  }
  return '';
}

function normalizedMentions(value, fallback) {
  const source = asArray(value)
    .map((entry) => text(entry))
    .filter((entry) => entry.length >= 2);
  const mentions = source.length > 0 ? source : [fallback].filter((entry) => entry.length >= 2);
  return [...new Set(mentions)];
}

function normalizeNode(rawNode, context, lookup) {
  const reference = text(rawNode);
  const source = reference && lookup.has(reference) ? lookup.get(reference) : rawNode;
  const id = isRecord(source)
    ? firstText(source, ['nodeId', 'id', 'key'])
    : '';
  const label = isRecord(source)
    ? firstText(source, ['label', 'name', 'title', 'text', 'description'])
    : reference;

  if (!label) {
    throw new TurnResolutionError(
      'beat_visible_node_missing',
      `Beat ${context.beatId} has a visible node without a label.`,
    );
  }

  return {
    id: id || generatedId('node', `${context.turnId}:${context.beatId}:${context.index}:${label}`),
    label,
  };
}

function resolveNodeId(value, nodes) {
  const reference = isRecord(value)
    ? firstText(value, ['nodeId', 'id', 'key', 'label', 'name'])
    : text(value);
  const matched = nodes.find((node) => node.id === reference || node.label === reference);
  return matched?.id || reference;
}

function normalizeFact(rawFact, context, nodes, lookup) {
  const reference = text(rawFact);
  const source = reference && lookup.has(reference) ? lookup.get(reference) : rawFact;
  const id = isRecord(source)
    ? firstText(source, ['factId', 'id', 'key'])
    : '';
  const factText = isRecord(source)
    ? firstText(source, ['text', 'label', 'description', 'value'])
    : reference;

  if (!factText) {
    throw new TurnResolutionError(
      'beat_visible_fact_missing',
      `Beat ${context.beatId} has a visible fact without text.`,
    );
  }

  const rawNodeId = isRecord(source)
    ? source.nodeId ?? source.visibleNodeId ?? source.node
    : '';
  const nodeId = resolveNodeId(rawNodeId, nodes) || nodes[0]?.id;
  if (!nodeId || !nodes.some((node) => node.id === nodeId)) {
    throw new TurnResolutionError(
      'fact_node_not_visible',
      `Fact ${id || factText} in beat ${context.beatId} is not bound to a visible node.`,
    );
  }

  return {
    id: id || generatedId('fact', `${context.turnId}:${context.beatId}:${context.index}:${factText}`),
    nodeId,
    text: factText,
    mentions: normalizedMentions(
      isRecord(source)
        ? source.mentions ?? source.requiredMentions ?? source.anchorTerms ?? source.terms
        : [],
      factText,
    ),
  };
}

function normalizeVisualObject(rawObject, context, nodes, facts) {
  const source = isRecord(rawObject) ? rawObject : { label: rawObject };
  const label = firstText(source, ['label', 'name', 'text', 'description']);
  if (!isConcreteVisualObject(label)) {
    throw new TurnResolutionError(
      'visual_object_not_concrete',
      `Beat ${context.beatId} needs a concrete visual object, received "${label || 'empty'}".`,
    );
  }

  const nodeId = resolveNodeId(source.nodeId ?? source.visibleNodeId ?? source.node, nodes) || nodes[0]?.id;
  const factReference = firstText(source, ['factId', 'visibleFactId', 'fact']);
  const fact = facts.find((entry) => entry.id === factReference) || facts[0];
  if (!nodeId || !nodes.some((node) => node.id === nodeId)) {
    throw new TurnResolutionError(
      'visual_object_node_not_visible',
      `Visual object ${label} in beat ${context.beatId} is not bound to a visible node.`,
    );
  }
  if (!fact || fact.nodeId !== nodeId) {
    throw new TurnResolutionError(
      'visual_object_fact_not_visible',
      `Visual object ${label} in beat ${context.beatId} is not bound to a visible fact on its node.`,
    );
  }

  return {
    id: firstText(source, ['objectId', 'id', 'key']) || generatedId(
      'object',
      `${context.turnId}:${context.beatId}:${context.index}:${label}`,
    ),
    label,
    nodeId,
    factId: fact.id,
  };
}

function getBeats(turnResolution) {
  const beats = turnResolution?.beats ?? turnResolution?.beatResolutions;
  if (!Array.isArray(beats) || beats.length === 0) {
    throw new TurnResolutionError('turn_resolution_beats_missing', 'TurnResolution.beats must be a non-empty array.');
  }
  return beats;
}

function normalizeBeat(rawBeat, context, nodeLookup, factLookup) {
  if (!isRecord(rawBeat)) {
    throw new TurnResolutionError('beat_invalid', `Beat at index ${context.index} must be an object.`);
  }

  const beatId = firstText(rawBeat, ['beatId', 'id']);
  if (!beatId) {
    throw new TurnResolutionError('beat_id_missing', `Beat at index ${context.index} is missing beatId.`);
  }

  const beatContext = { ...context, beatId };
  const nodes = uniqueById(
    asArray(rawBeat.visibleNodes ?? rawBeat.nodes ?? rawBeat.visibleNode ?? rawBeat.node)
      .map((node) => normalizeNode(node, beatContext, nodeLookup)),
  );
  if (nodes.length === 0) {
    throw new TurnResolutionError('beat_visible_nodes_missing', `Beat ${beatId} must expose at least one visible node.`);
  }

  const facts = uniqueById(
    asArray(rawBeat.visibleFacts ?? rawBeat.facts ?? rawBeat.visibleFact ?? rawBeat.fact)
      .map((fact) => normalizeFact(fact, beatContext, nodes, factLookup)),
  );
  if (facts.length === 0) {
    throw new TurnResolutionError('beat_visible_facts_missing', `Beat ${beatId} must expose at least one visible fact.`);
  }

  const visualObjects = uniqueById(
    asArray(rawBeat.visualObjects ?? rawBeat.objects ?? rawBeat.visualObject)
      .map((object) => normalizeVisualObject(object, beatContext, nodes, facts)),
  );
  if (visualObjects.length === 0) {
    throw new TurnResolutionError('beat_visual_objects_missing', `Beat ${beatId} must provide at least one visual object.`);
  }

  return {
    beatId,
    order: Number.isFinite(rawBeat.order) ? rawBeat.order : context.index,
    purpose: firstText(rawBeat, ['purpose', 'kind', 'type']),
    visibleNodes: nodes,
    visibleFacts: facts,
    visualObjects,
  };
}

/**
 * A concrete object is required because media generation must have something
 * observable to frame. Abstract scene labels cannot satisfy that contract.
 */
export function isConcreteVisualObject(value) {
  const label = text(value);
  return label.length >= 2 && !ABSTRACT_VISUAL_OBJECTS.has(label);
}

/**
 * Compiles the authoritative decision output into an immutable visual/text plan.
 * No game state is inferred or changed by this module.
 */
export function createBeatPlan(turnResolution) {
  if (!isRecord(turnResolution)) {
    throw new TurnResolutionError('turn_resolution_invalid', 'TurnResolution must be an object.');
  }

  const turnId = firstText(turnResolution, ['turnId', 'id']) || 'turn-resolution';
  const nodeLookup = buildLookup(
    turnResolution.nodes ?? turnResolution.visibleNodes ?? turnResolution.world?.nodes,
    ['nodeId', 'id', 'key'],
  );
  const factLookup = buildLookup(
    turnResolution.facts ?? turnResolution.visibleFacts ?? turnResolution.world?.facts,
    ['factId', 'id', 'key'],
  );
  const beats = getBeats(turnResolution).map((beat, index) =>
    normalizeBeat(beat, { turnId, index }, nodeLookup, factLookup),
  );
  const beatIds = new Set();
  for (const beat of beats) {
    if (beatIds.has(beat.beatId)) {
      throw new TurnResolutionError('beat_id_duplicate', `Beat id ${beat.beatId} appears more than once.`);
    }
    beatIds.add(beat.beatId);
  }

  return freezeDeep({
    type: PLAN_TYPE,
    version: PLAN_VERSION,
    turnId,
    beats: [...beats].sort((left, right) => left.order - right.order),
  });
}

/**
 * Capitalized factory for consumers that treat BeatPlan as a named contract.
 */
export function BeatPlan(turnResolution) {
  return createBeatPlan(turnResolution);
}

export function validateTurnResolution(turnResolution) {
  try {
    return { valid: true, errors: [], plan: createBeatPlan(turnResolution) };
  } catch (error) {
    return {
      valid: false,
      errors: [{
        code: error?.code || 'turn_resolution_invalid',
        message: error instanceof Error ? error.message : String(error),
      }],
      plan: null,
    };
  }
}
