import { createBeatPlan, isConcreteVisualObject } from '../narrative/beat-plan.js';

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function mediaId(turnId, beatId) {
  return `${turnId}:${beatId}:image`;
}

function buildPrompt({ visibleNode, visibleFact, visualObject }) {
  const mentions = visibleFact.mentions.join('，');
  return `${visibleNode.label}，聚焦${visualObject.label}，可见事实：${mentions}。`;
}

function specFromBeat(plan, beat) {
  const visibleNode = beat.visibleNodes[0];
  const visibleFact = beat.visibleFacts.find((fact) => fact.nodeId === visibleNode.id) || beat.visibleFacts[0];
  const visualObject = beat.visualObjects.find(
    (object) => object.nodeId === visibleNode.id && object.factId === visibleFact.id,
  ) || beat.visualObjects[0];
  const node = { nodeId: visibleNode.id, label: visibleNode.label };
  const fact = {
    factId: visibleFact.id,
    nodeId: visibleFact.nodeId,
    text: visibleFact.text,
    mentions: [...visibleFact.mentions],
  };
  const object = {
    objectId: visualObject.id,
    nodeId: visualObject.nodeId,
    factId: visualObject.factId,
    label: visualObject.label,
  };
  return {
    type: 'BeatMediaSpec',
    version: 1,
    mediaId: mediaId(plan.turnId, beat.beatId),
    beatId: beat.beatId,
    visibleNode: node,
    visibleFact: fact,
    visualObject: object,
    prompt: buildPrompt({ visibleNode: node, visibleFact: fact, visualObject: object }),
  };
}

/**
 * Creates one image instruction for every resolution beat. Image placement is
 * intentionally absent: UI layout remains outside this media contract.
 */
export function buildBeatMediaSpecs(turnResolution) {
  const plan = createBeatPlan(turnResolution);
  return freezeDeep(plan.beats.map((beat) => specFromBeat(plan, beat)));
}

export function BeatMediaSpec(turnResolution) {
  return buildBeatMediaSpecs(turnResolution);
}

export function validateBeatMediaSpecs(turnResolution, specs) {
  let plan;
  try {
    plan = createBeatPlan(turnResolution);
  } catch (error) {
    return {
      valid: false,
      errors: [{ code: error?.code || 'turn_resolution_invalid', message: error?.message || String(error) }],
    };
  }

  if (!Array.isArray(specs)) {
    return { valid: false, errors: [{ code: 'media_specs_invalid', message: 'Media specs must be an array.' }] };
  }

  const errors = [];
  const seen = new Set();
  for (const spec of specs) {
    const beatId = text(spec?.beatId);
    if (!beatId) {
      errors.push({ code: 'media_beat_id_missing', message: 'Media spec is missing beatId.' });
      continue;
    }
    if (seen.has(beatId)) {
      errors.push({ code: 'media_beat_duplicate', message: `Media spec for ${beatId} appears more than once.` });
      continue;
    }
    seen.add(beatId);
    const beat = plan.beats.find((candidate) => candidate.beatId === beatId);
    if (!beat) {
      errors.push({ code: 'media_beat_unknown', message: `Media spec targets unknown beat ${beatId}.` });
      continue;
    }

    const nodeId = text(spec?.visibleNode?.nodeId);
    const factId = text(spec?.visibleFact?.factId);
    const objectId = text(spec?.visualObject?.objectId);
    const node = beat.visibleNodes.find((candidate) => candidate.id === nodeId);
    const fact = beat.visibleFacts.find((candidate) => candidate.id === factId);
    const object = beat.visualObjects.find((candidate) => candidate.id === objectId);

    if (!node) {
      errors.push({ code: 'media_node_unbound', message: `Media spec ${beatId} has no bound visible node.` });
    }
    if (!fact || fact.nodeId !== nodeId) {
      errors.push({ code: 'media_fact_unbound', message: `Media spec ${beatId} has no fact bound to its visible node.` });
    }
    if (
      !object ||
      object.nodeId !== nodeId ||
      object.factId !== factId ||
      text(spec?.visualObject?.nodeId) !== nodeId ||
      text(spec?.visualObject?.factId) !== factId
    ) {
      errors.push({ code: 'media_object_unbound', message: `Media spec ${beatId} has no object bound to its node and fact.` });
    }
    if (!isConcreteVisualObject(spec?.visualObject?.label)) {
      errors.push({ code: 'media_object_not_concrete', message: `Media spec ${beatId} needs a concrete visual object.` });
    }
    if (!text(spec?.prompt).includes(text(spec?.visualObject?.label))) {
      errors.push({ code: 'media_prompt_object_missing', message: `Media prompt ${beatId} must name its visual object.` });
    }
  }

  for (const beat of plan.beats) {
    if (!seen.has(beat.beatId)) {
      errors.push({ code: 'media_beat_coverage_missing', message: `Media spec omitted beat ${beat.beatId}.` });
    }
  }
  if (seen.size !== plan.beats.length) {
    errors.push({ code: 'media_beat_coverage_invalid', message: 'Media beat coverage is not exact.' });
  }

  return { valid: errors.length === 0, errors };
}
