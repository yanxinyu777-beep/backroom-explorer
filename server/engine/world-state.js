const DEFAULT_RESOURCES = Object.freeze({
  health: 100,
  energy: 100,
  hydration: 100,
  sanity: 100,
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return structuredClone(value);
}

function asId(value, label) {
  const id = String(value ?? '').trim();
  if (!id) throw new TypeError(`${label} is required`);
  return id;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normaliseResourceMap(value, fallback = {}) {
  const resources = {};
  for (const [name, amount] of Object.entries(isRecord(value) ? value : fallback)) {
    const numeric = Number(amount);
    if (Number.isFinite(numeric)) resources[name] = numeric;
  }
  return resources;
}

export function getBlueprintNodes(levelBlueprint) {
  if (!isRecord(levelBlueprint)) throw new TypeError('levelBlueprint must be an object');
  const nodes = asArray(levelBlueprint.nodes).length > 0
    ? levelBlueprint.nodes
    : asArray(levelBlueprint.locations);
  if (nodes.length === 0) throw new TypeError('levelBlueprint requires nodes or locations');

  return nodes.map((node) => ({ ...node, id: asId(node?.id ?? node?.nodeId ?? node?.locationId, 'node.id') }));
}

export function getBlueprintEdges(levelBlueprint) {
  const edges = asArray(levelBlueprint?.edges);
  return edges.map((edge) => ({
    ...edge,
    id: asId(edge?.id ?? edge?.edgeId, 'edge.id'),
    fromNodeId: asId(edge?.fromNodeId ?? edge?.from ?? edge?.source ?? edge?.sourceNodeId, 'edge.fromNodeId'),
    toNodeId: asId(edge?.toNodeId ?? edge?.to ?? edge?.target ?? edge?.targetNodeId, 'edge.toNodeId'),
  }));
}

export function getStartNodeId(levelBlueprint, nodes = getBlueprintNodes(levelBlueprint)) {
  const requested = String(
    levelBlueprint?.startNodeId
      ?? levelBlueprint?.startLocationId
      ?? levelBlueprint?.startLocation
      ?? levelBlueprint?.initialNodeId
      ?? '',
  ).trim();
  const startNodeId = requested || nodes[0].id;
  if (!nodes.some((node) => node.id === startNodeId)) {
    throw new TypeError(`start node ${startNodeId} is not in the blueprint`);
  }
  return startNodeId;
}

export function normaliseItems(levelBlueprint, nodes = getBlueprintNodes(levelBlueprint)) {
  const result = {};
  const addItem = (item, fallbackNodeId) => {
    if (!isRecord(item)) return;
    const id = String(item.id ?? item.itemId ?? item.name ?? '').trim();
    if (!id) return;
    const quantity = Math.max(0, Number(item.quantity ?? item.qty ?? 1) || 0);
    result[id] = {
      ...item,
      id,
      name: String(item.name ?? id),
      locationNodeId: String(item.locationNodeId ?? item.nodeId ?? item.locationId ?? fallbackNodeId ?? '').trim() || null,
      quantity,
    };
  };

  for (const item of asArray(levelBlueprint?.items)) addItem(item, null);
  for (const node of nodes) {
    for (const item of asArray(node.items)) addItem(item, node.id);
  }
  return result;
}

export function normaliseEntities(levelBlueprint, nodes = getBlueprintNodes(levelBlueprint)) {
  const result = {};
  const addEntity = (entity, fallbackNodeId) => {
    if (!isRecord(entity)) return;
    const id = String(entity.id ?? entity.entityId ?? entity.name ?? '').trim();
    if (!id) return;
    result[id] = {
      ...entity,
      id,
      name: String(entity.name ?? id),
      locationNodeId: String(entity.locationNodeId ?? entity.nodeId ?? entity.locationId ?? fallbackNodeId ?? '').trim() || null,
      revealWithinDistance: Math.max(0, Number(entity.revealWithinDistance ?? entity.discoveryDistance ?? 0) || 0),
    };
  };

  for (const entity of asArray(levelBlueprint?.entities)) addEntity(entity, null);
  for (const node of nodes) {
    for (const entity of asArray(node.entities)) addEntity(entity, node.id);
  }
  return result;
}

function normaliseInventory(value) {
  if (Array.isArray(value)) {
    return value.reduce((inventory, item) => {
      const id = String(item?.id ?? item?.itemId ?? item?.name ?? '').trim();
      if (id) inventory[id] = Math.max(0, Number(item.quantity ?? item.qty ?? 1) || 0);
      return inventory;
    }, {});
  }
  return Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).map(([id, quantity]) => [id, Math.max(0, Number(quantity) || 0)]),
  );
}

function normaliseDiscoveries(value) {
  const source = isRecord(value) ? value : {};
  return {
    nodes: [...new Set(asArray(source.nodes ?? source.locations).map(String))],
    edges: [...new Set(asArray(source.edges).map(String))],
    items: [...new Set(asArray(source.items).map(String))],
    entities: [...new Set(asArray(source.entities).map(String))],
    exits: [...new Set(asArray(source.exits).map(String))],
  };
}

export function getAdjacentNodeId(edge, nodeId) {
  if (edge.fromNodeId === nodeId) return edge.toNodeId;
  if ((edge.bidirectional === true || edge.twoWay === true || edge.direction === 'both') && edge.toNodeId === nodeId) {
    return edge.fromNodeId;
  }
  return null;
}

export function calculateEntityDistances(levelBlueprint, nodeId, entities = normaliseEntities(levelBlueprint)) {
  const edges = getBlueprintEdges(levelBlueprint);
  const distances = {};
  const queue = [{ nodeId, distance: 0 }];
  const seen = new Set([nodeId]);

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    for (const edge of edges) {
      const nextNodeId = getAdjacentNodeId(edge, current.nodeId);
      if (nextNodeId && !seen.has(nextNodeId)) {
        seen.add(nextNodeId);
        queue.push({ nodeId: nextNodeId, distance: current.distance + 1 });
      }
    }
  }

  const distanceByNode = new Map(queue.map((entry) => [entry.nodeId, entry.distance]));
  for (const entity of Object.values(entities)) {
    distances[entity.id] = entity.locationNodeId && distanceByNode.has(entity.locationNodeId)
      ? distanceByNode.get(entity.locationNodeId)
      : null;
  }
  return distances;
}

export function createWorldState(levelBlueprint, options = {}) {
  const nodes = getBlueprintNodes(levelBlueprint);
  const currentNodeId = String(options.currentNodeId ?? options.locationId ?? getStartNodeId(levelBlueprint, nodes));
  if (!nodes.some((node) => node.id === currentNodeId)) {
    throw new TypeError(`current node ${currentNodeId} is not in the blueprint`);
  }

  const resources = normaliseResourceMap(options.resources, levelBlueprint.resources ?? DEFAULT_RESOURCES);
  const entities = normaliseEntities(levelBlueprint, nodes);
  const state = {
    kind: 'WorldState',
    levelId: String(options.levelId ?? levelBlueprint.id ?? levelBlueprint.levelId ?? 'level'),
    revision: Math.max(0, Number(options.revision) || 0),
    turn: Math.max(0, Number(options.turn) || 0),
    currentNodeId,
    resources,
    resourceMaximums: normaliseResourceMap(options.resourceMaximums, levelBlueprint.resourceMaximums ?? levelBlueprint.resourceCaps),
    inventory: normaliseInventory(options.inventory ?? levelBlueprint.initialInventory),
    items: clone(isRecord(options.items) ? options.items : normaliseItems(levelBlueprint, nodes)),
    entities: clone(isRecord(options.entities) ? options.entities : entities),
    entityDistances: {},
    flags: { ...(isRecord(levelBlueprint.initialFlags) ? levelBlueprint.initialFlags : {}), ...(isRecord(options.flags) ? options.flags : {}) },
    discoveries: normaliseDiscoveries(options.discoveries),
    history: asArray(options.history).map(clone),
  };
  state.discoveries.nodes = [...new Set([...state.discoveries.nodes, currentNodeId])];
  state.entityDistances = calculateEntityDistances(levelBlueprint, currentNodeId, state.entities);
  return state;
}

export function normaliseWorldState(levelBlueprint, worldState) {
  if (!isRecord(worldState)) return createWorldState(levelBlueprint);
  return createWorldState(levelBlueprint, worldState);
}

export function cloneWorldState(worldState) {
  return clone(worldState);
}

export function getResourceDelta(before, after) {
  const names = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return Object.fromEntries(
    [...names]
      .map((name) => [name, Number(after?.[name] ?? 0) - Number(before?.[name] ?? 0)])
      .filter(([, delta]) => delta !== 0),
  );
}

export function getNode(levelBlueprint, nodeId) {
  return getBlueprintNodes(levelBlueprint).find((node) => node.id === nodeId) ?? null;
}

export function getEdgesFromNode(levelBlueprint, nodeId) {
  return getBlueprintEdges(levelBlueprint)
    .filter((edge) => getAdjacentNodeId(edge, nodeId) !== null);
}

export class WorldState {
  constructor(levelBlueprint, options) {
    return createWorldState(levelBlueprint, options);
  }

  static create(levelBlueprint, options) {
    return createWorldState(levelBlueprint, options);
  }

  static normalise(levelBlueprint, state) {
    return normaliseWorldState(levelBlueprint, state);
  }
}
