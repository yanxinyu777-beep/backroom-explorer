import { completeJson } from '../glm.js';
import { createBeatPlan, TurnResolutionError } from './beat-plan.js';

const MODEL_RESPONSE_KEYS = new Set(['beats']);
const MODEL_BEAT_KEYS = new Set(['beatId', 'text']);
const STATE_MUTATION_KEYS = new Set([
  'position',
  'location',
  'coordinates',
  'resource',
  'resources',
  'inventory',
  'item',
  'items',
  'event',
  'events',
  'action',
  'actions',
  'suggestedactions',
  'image',
  'images',
  'imageposition',
  'imageplacement',
  'media',
  'state',
  'effects',
  'position',
  '位置',
  '资源',
  '物品',
  '事件',
  '动作选项',
  '图片位置',
  '图片',
]);

export class NarrativeValidationError extends Error {
  constructor(code, message, errors = []) {
    super(message);
    this.name = 'NarrativeValidationError';
    this.code = code;
    this.errors = errors;
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

function normalizeFieldName(value) {
  return String(value).replace(/[_\-\s]/gu, '').toLowerCase();
}

function parseOutput(output) {
  if (typeof output !== 'string') return output;
  try {
    return JSON.parse(output);
  } catch {
    throw new NarrativeValidationError('model_output_not_json', 'Model output must be JSON.');
  }
}

function modelOutputError(code, message, errors) {
  return {
    valid: false,
    errors: [{ code, message }, ...(errors ?? [])],
    rendered: null,
  };
}

function getPlan(turnResolutionOrPlan) {
  return turnResolutionOrPlan?.type === 'BeatPlan'
    ? turnResolutionOrPlan
    : createBeatPlan(turnResolutionOrPlan);
}

function collectTerms(beat) {
  const terms = new Set();
  for (const node of beat.visibleNodes) {
    if (node.label.length >= 2) terms.add(node.label);
  }
  for (const fact of beat.visibleFacts) {
    if (fact.text.length >= 2) terms.add(fact.text);
    for (const mention of fact.mentions) {
      if (mention.length >= 2) terms.add(mention);
    }
  }
  return terms;
}

function validateFactTerms(plan, beat, renderedText) {
  const errors = [];
  const localTerms = collectTerms(beat);

  for (const fact of beat.visibleFacts) {
    if (!fact.mentions.some((mention) => renderedText.includes(mention))) {
      errors.push({
        code: 'fact_not_bound',
        message: `Beat ${beat.beatId} does not render a required mention for fact ${fact.id}.`,
      });
    }
  }

  for (const otherBeat of plan.beats) {
    if (otherBeat.beatId === beat.beatId) continue;
    for (const term of collectTerms(otherBeat)) {
      if (localTerms.has(term) || !renderedText.includes(term)) continue;
      errors.push({
        code: 'fact_leakage',
        message: `Beat ${beat.beatId} mentions unbound fact or node term "${term}" from ${otherBeat.beatId}.`,
      });
    }
  }

  return errors;
}

function createRenderedNarrative(source, plan, beats) {
  const textByBeatId = Object.fromEntries(beats.map((beat) => [beat.beatId, beat.text]));
  return freezeDeep({
    type: 'NarrativeRender',
    source,
    turnId: plan.turnId,
    beats,
    textByBeatId,
  });
}

function normalizeAcceptedBeats(plan, rawBeats) {
  return rawBeats.map((entry) => ({
    beatId: text(entry.beatId),
    text: text(entry.text),
  }));
}

/**
 * Validates the model's intentionally narrow response schema. Any field other
 * than beatId/text is rejected before prose is allowed into the scene.
 */
export function validateModelBeatOutput(turnResolutionOrPlan, output) {
  let plan;
  try {
    plan = getPlan(turnResolutionOrPlan);
  } catch (error) {
    return modelOutputError(
      error?.code || 'turn_resolution_invalid',
      error instanceof Error ? error.message : String(error),
    );
  }

  let payload;
  try {
    payload = parseOutput(output);
  } catch (error) {
    return modelOutputError(error.code, error.message);
  }

  if (!isRecord(payload)) {
    return modelOutputError('model_output_invalid', 'Model output must be an object with a beats array.');
  }

  for (const key of Object.keys(payload)) {
    if (MODEL_RESPONSE_KEYS.has(key)) continue;
    const normalized = normalizeFieldName(key);
    const code = STATE_MUTATION_KEYS.has(normalized)
      ? 'model_state_mutation'
      : 'model_output_field_not_allowed';
    return modelOutputError(code, `Model output field "${key}" is not allowed.`);
  }

  if (!Array.isArray(payload.beats)) {
    return modelOutputError('model_beats_missing', 'Model output must contain a beats array.');
  }

  const expectedIds = new Set(plan.beats.map((beat) => beat.beatId));
  const receivedIds = new Set();
  const errors = [];
  for (const entry of payload.beats) {
    if (!isRecord(entry)) {
      errors.push({ code: 'model_beat_invalid', message: 'Each model beat must be an object.' });
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (MODEL_BEAT_KEYS.has(key)) continue;
      const normalized = normalizeFieldName(key);
      errors.push({
        code: STATE_MUTATION_KEYS.has(normalized) ? 'model_state_mutation' : 'model_beat_field_not_allowed',
        message: `Model beat field "${key}" is not allowed.`,
      });
    }
    const beatId = text(entry.beatId);
    if (!beatId) {
      errors.push({ code: 'model_beat_id_missing', message: 'Model beat is missing beatId.' });
      continue;
    }
    if (receivedIds.has(beatId)) {
      errors.push({ code: 'model_beat_duplicate', message: `Model beat ${beatId} appears more than once.` });
      continue;
    }
    receivedIds.add(beatId);
    if (!expectedIds.has(beatId)) {
      errors.push({ code: 'model_beat_unknown', message: `Model beat ${beatId} is not in the BeatPlan.` });
    }
    if (!text(entry.text)) {
      errors.push({ code: 'model_beat_text_missing', message: `Model beat ${beatId} has no text.` });
    }
  }

  for (const beatId of expectedIds) {
    if (!receivedIds.has(beatId)) {
      errors.push({ code: 'model_beat_coverage_missing', message: `Model omitted beat ${beatId}.` });
    }
  }
  if (receivedIds.size !== expectedIds.size) {
    errors.push({ code: 'model_beat_coverage_invalid', message: 'Model beat coverage is not exact.' });
  }

  const accepted = normalizeAcceptedBeats(plan, payload.beats);
  for (const entry of accepted) {
    const beat = plan.beats.find((candidate) => candidate.beatId === entry.beatId);
    if (beat && entry.text) errors.push(...validateFactTerms(plan, beat, entry.text));
  }

  if (errors.length > 0) {
    return { valid: false, errors, rendered: null };
  }

  const ordered = plan.beats.map((beat) => accepted.find((entry) => entry.beatId === beat.beatId));
  return { valid: true, errors: [], rendered: createRenderedNarrative('model', plan, ordered) };
}

export function assertValidModelBeatOutput(turnResolutionOrPlan, output) {
  const result = validateModelBeatOutput(turnResolutionOrPlan, output);
  if (!result.valid) {
    const message = result.errors.map((error) => `${error.code}: ${error.message}`).join('; ');
    throw new NarrativeValidationError(result.errors[0]?.code || 'model_output_invalid', message, result.errors);
  }
  return result.rendered;
}

/**
 * Builds the only schema sent to the narrative model. Resolution state is not
 * included, so the model has no channel for mutating positions or resources.
 */
export function buildNarrativeModelRequest(turnResolution) {
  const plan = createBeatPlan(turnResolution);
  const beats = plan.beats.map((beat) => ({
    beatId: beat.beatId,
    visibleNodes: beat.visibleNodes.map((node) => node.label),
    visibleFacts: beat.visibleFacts.map((fact) => ({
      factId: fact.id,
      nodeId: fact.nodeId,
      requiredMentions: fact.mentions,
    })),
    visualObjects: beat.visualObjects.map((object) => object.label),
  }));
  const schema = { beats: [{ beatId: 'string', text: 'string' }] };
  const system = [
    '你只负责叙事措辞，不负责游戏状态。',
    '只能返回 JSON，且根对象只能包含 beats。',
    'beats 中每个对象只能包含 beatId 和 text；必须完整覆盖输入中的每一个 beatId，不能新增、删除或重复。',
    '不得返回或建议位置、资源、物品、事件、动作选项、图片、图片位置、状态或数值。',
    '每段 text 只能使用该 beat 的可见节点和事实；必须自然包含每个 requiredMentions。',
  ].join('\n');
  const user = JSON.stringify({ beats, responseSchema: schema });
  return freezeDeep({ plan, system, user, schema: freezeDeep(schema) });
}

/**
 * Deterministic, pure fallback for tests and explicitly offline callers. It is
 * deliberately not used by NarrativeRenderer.render(), whose production path
 * always calls the configured language model.
 */
export function renderNarrativeFallback(turnResolution) {
  const plan = createBeatPlan(turnResolution);
  const beats = plan.beats.map((beat) => {
    const node = beat.visibleNodes[0];
    const facts = beat.visibleFacts.map((fact) => fact.mentions.join('，')).join('；');
    const objects = beat.visualObjects.map((object) => object.label).join('、');
    return {
      beatId: beat.beatId,
      text: `${node.label}里，${facts}。画面锚定在${objects}。`,
    };
  });
  return createRenderedNarrative('fallback', plan, beats);
}

async function requestDefaultModel({ system, user }) {
  return completeJson({ system, user, maxTokens: 1600, temperature: 0.45 });
}

export class NarrativeRenderer {
  constructor({ requestModel = requestDefaultModel } = {}) {
    if (typeof requestModel !== 'function') {
      throw new TypeError('NarrativeRenderer requires a requestModel function.');
    }
    this.requestModel = requestModel;
  }

  buildRequest(turnResolution) {
    return buildNarrativeModelRequest(turnResolution);
  }

  async render(turnResolution) {
    const request = this.buildRequest(turnResolution);
    const output = await this.requestModel({
      system: request.system,
      user: request.user,
      schema: request.schema,
    });
    return assertValidModelBeatOutput(request.plan, output);
  }
}

export { TurnResolutionError };
