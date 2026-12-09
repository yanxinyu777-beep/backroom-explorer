import { buildJourneyWritingTask, validateJourneyWritingRoute } from './journey-writing.js';
import { buildNarrativeActionAuthority } from './action-authority.js';

/** Server-only integration. A caller must already possess the current node
 * and a before-prose, source-bound, program-settled plan. Never reconstruct a
 * plan from a submitted story, an image retry or an untrusted client field. */
export function applySourceItinerary(card, { route, currentNodeId, sourcePage } = {}) {
  validateJourneyWritingRoute(route);
  if (card.levelSlug !== route.sourceIdentity.levelSlug || sourcePage !== route.sourceIdentity.sourcePage
    || currentNodeId !== route.currentNodeId || card.actionResolution?.authorized !== true
    || card.narrativeActionAuthority?.canRelocate !== true) {
    throw Object.assign(new Error('SOURCE_ITINERARY_ACTION_OR_START_UNBOUND'), { code: 'SOURCE_ITINERARY_ACTION_OR_START_UNBOUND', retryable: false });
  }
  const positions = route.steps.map((step) => step.programSettled.positionText);
  const result = `已经从${positions[0]}，经过${positions[1]}，到达${positions[2]}；只完成本轮已选行程`;
  const task = buildJourneyWritingTask({ route, actionText: card.action, settledOutcome: result,
    protagonist: card.protagonist, previousContext: card.previousContext });
  const observations = route.steps.flatMap((step) => step.localFacts.map((fact) => fact.text));
  const rules = [...new Set(route.steps.flatMap((step) => step.knowledgeRules.map((rule) => rule.text)))];
  const corpus = observations.join('；');
  // All pixel-confirmed route observations remain in inspection. The writer
  // gets only the two core facts per node selected in its short task.
  const writingFacts = route.steps.flatMap((step) => step.localFacts
    .filter((fact) => step.coreFactIds.includes(fact.id)).map((fact) => fact.text));
  const authority = buildNarrativeActionAuthority(card.actionResolution, {
    inventory: card.narrativeActionAuthority.inventoryItems,
    sceneObjects: [...card.narrativeActionAuthority.sceneObjects ?? [], ...positions],
    journeyWindow: task.actionWindow,
  });
  return { ...card, result, imageItinerary: route, journeyWritingTask: task,
    entryPosition: positions[0], currentPosition: positions[2],
    newFact: writingFacts.at(-1) || '', newQuestion: '', newPressure: '',
    narrativeActionAuthority: authority,
    developmentFacts: writingFacts, writingFacts,
    forbiddenTerms: (card.forbiddenTerms ?? []).filter((term) => !corpus.includes(term)),
    levelFacts: { ...card.levelFacts, allowedFacts: writingFacts,
      validationFacts: [...observations, ...rules], observationFacts: observations,
      // Source-image facts have separate, hash-bound lineage, not page text
      // unit roles. Do not mislabel them via an unrelated archive mapping.
      writingUnits: null, writingSourceFacts: writingFacts,
      sourceImageWritingUnits: route.steps.flatMap((step) => step.localFacts),
      knowledgeFacts: rules.map((text) => ({ text, role: 'known-rule' })),
    } };
}
