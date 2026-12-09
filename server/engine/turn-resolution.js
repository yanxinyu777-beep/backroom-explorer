import { isActionPlan, parseActionPlan } from './action-plan.js';
import {
  calculateEntityDistances,
  cloneWorldState,
  getAdjacentNodeId,
  getBlueprintEdges,
  getEdgesFromNode,
  getNode,
  getResourceDelta,
  normaliseWorldState,
} from './world-state.js';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function list(value) {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function addUnique(bucket, value) {
  if (!bucket.includes(value)) bucket.push(value);
}

function getCondition(rule) {
  return rule?.requirements ?? rule?.condition ?? rule?.conditions ?? rule?.requires ?? null;
}

function normaliseResourceCosts(rule) {
  const source = rule?.resourceCost ?? rule?.cost ?? rule?.resources ?? rule?.resourceDelta ?? {};
  if (!isRecord(source)) return {};
  return Object.fromEntries(
    Object.entries(source)
      .map(([name, amount]) => [name, Math.abs(Number(amount) || 0)])
      .filter(([, amount]) => amount > 0),
  );
}

function conditionFailures(condition, state) {
  if (!condition || condition === true) return [];
  if (condition === false) return [{ code: 'condition_false' }];
  if (typeof condition === 'string') return state.flags[condition] ? [] : [{ code: 'flag_required', flag: condition }];
  if (Array.isArray(condition)) return condition.flatMap((entry) => conditionFailures(entry, state));
  if (!isRecord(condition)) return [{ code: 'invalid_condition' }];

  const failures = [];
  const flags = list(condition.flags ?? condition.flag ?? condition.requiresFlags);
  for (const flag of flags) {
    if (!state.flags[String(flag)]) failures.push({ code: 'flag_required', flag: String(flag) });
  }
  const items = isRecord(condition.items ?? condition.inventory)
    ? condition.items ?? condition.inventory
    : {};
  for (const [itemId, quantity] of Object.entries(items)) {
    if (Number(state.inventory[itemId] ?? 0) < Number(quantity)) {
      failures.push({ code: 'item_required', itemId, quantity: Number(quantity) });
    }
  }
  const resources = isRecord(condition.resources ?? condition.resourceMinimums)
    ? condition.resources ?? condition.resourceMinimums
    : {};
  for (const [resource, required] of Object.entries(resources)) {
    if (Number(state.resources[resource] ?? 0) < Number(required)) {
      failures.push({ code: 'resource_required', resource, amount: Number(required) });
    }
  }
  for (const discovery of list(condition.discoveries ?? condition.discovered)) {
    const id = String(discovery);
    const known = Object.values(state.discoveries).some((entries) => entries.includes(id));
    if (!known) failures.push({ code: 'discovery_required', id });
  }
  if (Array.isArray(condition.allOf)) failures.push(...condition.allOf.flatMap((entry) => conditionFailures(entry, state)));
  if (Array.isArray(condition.anyOf) && !condition.anyOf.some((entry) => conditionFailures(entry, state).length === 0)) {
    failures.push({ code: 'any_condition_required' });
  }
  return failures;
}

function costFailures(cost, state) {
  return Object.entries(cost)
    .filter(([resource, amount]) => Number(state.resources[resource] ?? 0) < amount)
    .map(([resource, amount]) => ({ code: 'resource_insufficient', resource, amount }));
}

function applyCost(cost, state) {
  for (const [resource, amount] of Object.entries(cost)) {
    state.resources[resource] = Number(state.resources[resource] ?? 0) - amount;
  }
}

function markDiscovery(state, discoveries, category, id) {
  if (!id || !state.discoveries[category]) return;
  if (!state.discoveries[category].includes(id)) {
    state.discoveries[category].push(id);
    discoveries[category].push(id);
  }
}

function findByIdOrName(entries, targetId, targetText) {
  const needle = String(targetId ?? targetText ?? '').trim().toLocaleLowerCase();
  if (!needle) return null;
  return entries.find((entry) => {
    const id = String(entry.id ?? '').toLocaleLowerCase();
    const name = String(entry.name ?? '').toLocaleLowerCase();
    return id === needle || name === needle || name.includes(needle) || needle.includes(name);
  }) ?? null;
}

function resolveExit(edge, levelBlueprint) {
  const exits = asArray(levelBlueprint.exits ?? levelBlueprint.levelExits);
  return edge.exit === true || edge.isExit === true || exits.some((exit) => String(exit?.edgeId ?? exit?.id ?? '') === edge.id);
}

function exitCondition(edge, levelBlueprint) {
  const exits = asArray(levelBlueprint.exits ?? levelBlueprint.levelExits);
  const matching = exits.find((exit) => String(exit?.edgeId ?? exit?.id ?? '') === edge.id);
  return matching?.requirements ?? matching?.condition ?? edge.exitCondition ?? null;
}

function collectRuleDiscoveries(rule, state, discoveries) {
  const declared = rule?.discoveries ?? rule?.discover;
  if (!declared) return;
  if (Array.isArray(declared)) {
    for (const id of declared) markDiscovery(state, discoveries, 'nodes', String(id));
    return;
  }
  if (!isRecord(declared)) return;
  for (const [category, ids] of Object.entries(declared)) {
    const normalisedCategory = category === 'locations' ? 'nodes' : category;
    for (const id of list(ids)) markDiscovery(state, discoveries, normalisedCategory, String(id));
  }
}

function updateEntityDistances(levelBlueprint, state, discoveries, events, beatFacts) {
  state.entityDistances = calculateEntityDistances(levelBlueprint, state.currentNodeId, state.entities);
  for (const entity of Object.values(state.entities)) {
    const distance = state.entityDistances[entity.id];
    if (distance !== null && distance <= Number(entity.revealWithinDistance ?? 0)) {
      const wasKnown = state.discoveries.entities.includes(entity.id);
      markDiscovery(state, discoveries, 'entities', entity.id);
      if (!wasKnown) {
        events.push({ type: 'entity_discovered', entityId: entity.id, distance });
        beatFacts.push({ type: 'entity_revealed', entityId: entity.id, distance });
      }
    }
    events.push({ type: 'entity_distance_updated', entityId: entity.id, distance });
  }
}

function suggestedActions(levelBlueprint, state) {
  const descriptors = [];
  const currentNode = getNode(levelBlueprint, state.currentNodeId);
  descriptors.push({
    id: `inspect:${state.currentNodeId}`,
    type: 'inspect',
    label: `检查${currentNode?.name ?? currentNode?.title ?? state.currentNodeId}`,
    targetId: state.currentNodeId,
    enabled: true,
  });
  for (const edge of getEdgesFromNode(levelBlueprint, state.currentNodeId)) {
    const destinationNodeId = getAdjacentNodeId(edge, state.currentNodeId);
    const failures = [
      ...conditionFailures(getCondition(edge), state),
      ...costFailures(normaliseResourceCosts(edge), state),
      ...(resolveExit(edge, levelBlueprint) ? conditionFailures(exitCondition(edge, levelBlueprint), state) : []),
    ];
    descriptors.push({
      id: `move:${edge.id}`,
      type: 'move',
      label: `前进至${getNode(levelBlueprint, destinationNodeId)?.name ?? getNode(levelBlueprint, destinationNodeId)?.title ?? destinationNodeId}`,
      edgeId: edge.id,
      targetNodeId: destinationNodeId,
      enabled: failures.length === 0,
      requirements: failures,
    });
  }
  for (const item of Object.values(state.items)) {
    if (item.locationNodeId === state.currentNodeId && Number(item.quantity) > 0) {
      descriptors.push({ id: `take:${item.id}`, type: 'take', label: `取用${item.name ?? item.id}`, targetId: item.id, enabled: true });
    }
  }
  return descriptors;
}

function stepFailure(step, code, detail = {}) {
  return { stepId: step.id, type: step.type, status: 'failed', code, ...detail };
}

export function resolveTurn(levelBlueprint, worldState, action) {
  const before = normaliseWorldState(levelBlueprint, worldState);
  const state = cloneWorldState(before);
  const plan = isActionPlan(action) ? action : parseActionPlan(action);
  const discoveries = { nodes: [], edges: [], items: [], entities: [], exits: [] };
  const stateEvents = [];
  const beatFacts = [];
  const stepResults = [];
  const locationChange = { fromNodeId: state.currentNodeId, toNodeId: state.currentNodeId, changed: false, traversed: [] };
  let blocked = false;

  if (plan.steps.length === 0) {
    stepResults.push({ stepId: 'step-1', type: 'unknown', status: 'failed', code: 'action_unrecognised' });
  }

  for (const step of plan.steps) {
    if (blocked) {
      stepResults.push({ stepId: step.id, type: step.type, status: 'blocked', code: 'prior_step_failed' });
      continue;
    }

    if (step.type === 'move') {
      if (!step.edgeId) {
        stepResults.push(stepFailure(step, 'edge_id_required'));
        blocked = true;
        continue;
      }
      const edge = getBlueprintEdges(levelBlueprint).find((candidate) => candidate.id === step.edgeId);
      if (!edge) {
        stepResults.push(stepFailure(step, 'edge_not_found', { edgeId: step.edgeId }));
        blocked = true;
        continue;
      }
      const destinationNodeId = getAdjacentNodeId(edge, state.currentNodeId);
      if (!destinationNodeId) {
        stepResults.push(stepFailure(step, 'edge_not_adjacent', { edgeId: edge.id, currentNodeId: state.currentNodeId }));
        blocked = true;
        continue;
      }
      const failures = [
        ...conditionFailures(getCondition(edge), state),
        ...costFailures(normaliseResourceCosts(edge), state),
      ];
      if (resolveExit(edge, levelBlueprint)) failures.push(...conditionFailures(exitCondition(edge, levelBlueprint), state));
      if (failures.length > 0) {
        stepResults.push(stepFailure(step, 'movement_denied', { edgeId: edge.id, requirements: failures }));
        blocked = true;
        continue;
      }

      const fromNodeId = state.currentNodeId;
      const cost = normaliseResourceCosts(edge);
      applyCost(cost, state);
      state.currentNodeId = destinationNodeId;
      markDiscovery(state, discoveries, 'edges', edge.id);
      markDiscovery(state, discoveries, 'nodes', destinationNodeId);
      collectRuleDiscoveries(edge, state, discoveries);
      if (resolveExit(edge, levelBlueprint)) {
        markDiscovery(state, discoveries, 'exits', edge.id);
        stateEvents.push({ type: 'exit_reached', edgeId: edge.id, nodeId: destinationNodeId });
        beatFacts.push({ type: 'exit_condition_satisfied', edgeId: edge.id });
      }
      locationChange.changed = true;
      locationChange.toNodeId = destinationNodeId;
      locationChange.traversed.push({ edgeId: edge.id, fromNodeId, toNodeId: destinationNodeId });
      stateEvents.push({ type: 'location_changed', edgeId: edge.id, fromNodeId, toNodeId: destinationNodeId });
      beatFacts.push({ type: 'movement_resolved', edgeId: edge.id, fromNodeId, toNodeId: destinationNodeId });
      stepResults.push({ stepId: step.id, type: step.type, status: 'resolved', edgeId: edge.id, fromNodeId, toNodeId: destinationNodeId });
      updateEntityDistances(levelBlueprint, state, discoveries, stateEvents, beatFacts);
      continue;
    }

    if (step.type === 'inspect') {
      const currentNode = getNode(levelBlueprint, state.currentNodeId);
      const target = findByIdOrName(Object.values(state.entities), step.targetId, step.targetText)
        ?? findByIdOrName(Object.values(state.items), step.targetId, step.targetText);
      if (target && target.locationNodeId !== state.currentNodeId) {
        stepResults.push(stepFailure(step, 'target_not_present', { targetId: target.id }));
        blocked = true;
        continue;
      }
      const inspectedId = target?.id ?? currentNode?.id;
      if (target?.id) {
        markDiscovery(state, discoveries, state.entities[target.id] ? 'entities' : 'items', target.id);
      } else {
        markDiscovery(state, discoveries, 'nodes', state.currentNodeId);
      }
      collectRuleDiscoveries(target ?? currentNode, state, discoveries);
      stateEvents.push({ type: 'inspected', targetId: inspectedId, nodeId: state.currentNodeId });
      beatFacts.push({ type: 'inspection_resolved', targetId: inspectedId, nodeId: state.currentNodeId });
      stepResults.push({ stepId: step.id, type: step.type, status: 'resolved', targetId: inspectedId });
      continue;
    }

    if (step.type === 'take') {
      const item = findByIdOrName(Object.values(state.items), step.targetId, step.targetText);
      if (!item) {
        stepResults.push(stepFailure(step, 'item_not_found'));
        blocked = true;
        continue;
      }
      if (item.locationNodeId !== state.currentNodeId || Number(item.quantity) < 1) {
        stepResults.push(stepFailure(step, 'item_not_available', { itemId: item.id }));
        blocked = true;
        continue;
      }
      const takeQuantity = Math.max(1, Math.min(Number(step.quantity ?? 1) || 1, Number(item.quantity)));
      item.quantity = Number(item.quantity) - takeQuantity;
      state.inventory[item.id] = Number(state.inventory[item.id] ?? 0) + takeQuantity;
      markDiscovery(state, discoveries, 'items', item.id);
      stateEvents.push({ type: 'item_taken', itemId: item.id, quantity: takeQuantity, nodeId: state.currentNodeId });
      beatFacts.push({ type: 'inventory_changed', itemId: item.id, delta: takeQuantity });
      stepResults.push({ stepId: step.id, type: step.type, status: 'resolved', itemId: item.id, quantity: takeQuantity });
      continue;
    }

    stepResults.push(stepFailure(step, 'action_unrecognised'));
    blocked = true;
  }

  updateEntityDistances(levelBlueprint, state, discoveries, stateEvents, beatFacts);
  state.revision = before.revision + 1;
  state.turn = before.turn + 1;
  state.history.push({ revision: state.revision, plan: structuredClone(plan), stepResults: structuredClone(stepResults) });
  return {
    kind: 'TurnResolution',
    accepted: true,
    revision: state.revision,
    actionPlan: plan,
    stepResults,
    locationChange,
    stateEvents,
    resourceDelta: getResourceDelta(before.resources, state.resources),
    discoveries,
    suggestedActions: suggestedActions(levelBlueprint, state),
    beatFacts,
    worldState: state,
  };
}

export class TurnResolution {
  static resolve(levelBlueprint, worldState, action) {
    return resolveTurn(levelBlueprint, worldState, action);
  }
}
