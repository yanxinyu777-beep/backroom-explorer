import { buildScene } from './scene.js';
import { freeze, ROOM_BLUEPRINT_VERSION, verifyBlueprintBinding } from './room-blueprint.js';

/** Two source-supported geometry families in the same primitive renderer.
 * Unknown families never receive somebody else's fixture set. No source ID
 * controls this builder, no game state is written, no 3D gameplay is created. */
export function buildRoomWorld(blueprint, { archive } = {}) {
  if (!archive) throw new Error('SCENE_BLUEPRINT_ARCHIVE_REQUIRED');
  verifyBlueprintBinding(blueprint, { archive });
  if (blueprint?.version !== ROOM_BLUEPRINT_VERSION || blueprint.grantsImageApproval !== false
    || blueprint.binding?.productionEligible !== false) throw new Error('SCENE_BLUEPRINT_NOT_VALIDATED');
  const source = { ...blueprint.source, phase: blueprint.phase };
  let world;
  if (blueprint.family === 'white-ceramic-bathroom') {
    world = structuredClone(buildScene());
    // The fixture kit is an art asset, not an archive named C-770. Small
    // explicit source room areas can resize the footprint without changing
    // fixture type or claiming the wiki specified an exact layout.
    const scale = Math.sqrt((blueprint.dimensions.sourceArea || 11) / 11);
    world.recipe.interpretation.room[0] *= scale; world.recipe.interpretation.room[2] *= scale;
    for (const object of world.objects) {
      object.a[0] *= scale; object.a[2] *= scale;
      object.b[0] *= scale; object.b[2] *= scale;
      if (object.type === 3) { object.c[0] *= scale; object.c[2] *= scale; }
      if (object.type === 4 || object.type === 5) object.c[0] *= scale;
      // Millimetre bevels are manufacturing detail, not a room-scale pipe.
      if (object.type === 6) object.c[0] = Math.min(object.c[0], Math.min(...object.b) * .9);
    }
    for (const camera of world.recipe.cameras) for (const field of ['position', 'target']) {
      camera[field][0] *= scale; camera[field][2] *= scale;
    }
    world.recipe.light.centre[0] *= scale; world.recipe.light.centre[2] *= scale;
    world.recipe.light.halfSize = world.recipe.light.halfSize.map(v => v * scale);
  } else if (blueprint.family === 'partitioned-paper-rooms') {
    const objects = [];
    const box = (name, a, b, mat) => objects.push({ name, type: 1, a, b, c: [0, 0, 0], mat });
    // Snapshot of source-backed random room divisions, not the geometry of
    // the whole non-linear level and not a claim that these rooms are fixed.
    box('partition-a', [-1.10, 1.37, -1.80], [0.055, 1.37, 2.40], 10);
    box('partition-b', [2.10, 1.37, -2.20], [0.055, 1.37, 2.00], 10);
    box('partition-c', [3.80, 1.37, 0.80], [1.60, 1.37, 0.055], 10);
    box('partition-d', [-3.80, 1.37, -0.90], [1.60, 1.37, 0.055], 10);
    box('light-bezel', [0, 2.736, -0.40], [0.76, 0.003, 0.14], 6);
    world = { objects, recipe: {
      version: 'offline-room-photography-v2-source-family', source,
      interpretation: { room: [10.8, 2.74, 8.4],
        disclosure: blueprint.artDisclosure,
        unsupportedExcluded: ['windows', 'mirrors', 'furniture', 'people', 'entities', 'printed-labels'],
      },
      light: { centre: [0, 2.733, -0.40], halfSize: [0.74, 0.12], radiance: [190, 190, 190] },
      cameras: [
        { id: '01-wide', label: '同一组房间全景', position: [0.45, 1.67, 3.50], target: [-0.45, 1.18, -1.4], fov: 76 },
        { id: '02-surface-detail', label: '同场景墙纸特写', position: [-0.28, 1.44, -2.72], target: [-1.044, 1.41, -2.75], fov: 39 },
        // Photograph the lit side of the same partition, not the occluded
        // back pocket. A distinct camera is not sufficient if almost all of
        // its sensor is black; do not compensate with a per-shot extra light.
        { id: '03-room-corner', label: '同场景拐角近景', position: [1.45, 1.52, 1.90], target: [-1.10, 1.08, -0.40], fov: 62 },
      ],
    }, materialOverrides: {
      walls: { albedo: [0.66, 0.46, 0.18], roughness: 0.62, specular: 0.06, pattern: 'wallpaper' },
      floor: { albedo: [0.30, 0.225, 0.082], roughness: 0.72, specular: 0.08, pattern: 'carpet' },
      ceiling: { albedo: [0.67, 0.67, 0.62], roughness: 0.68, specular: 0.05, pattern: 'plain' },
    } };
  } else throw new Error('SCENE_BLUEPRINT_FAMILY_UNSUPPORTED');
  world.recipe.version = 'offline-room-photography-v2-source-family';
  world.recipe.source = source;
  world.recipe.interpretation.disclosure = blueprint.artDisclosure;
  world.blueprint = blueprint;
  return freeze(world);
}
