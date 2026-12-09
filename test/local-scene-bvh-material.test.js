import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScene } from '../experiments/local-scene-sample/scene.js';
import { buildSceneBVH, packMaterialOverrides, CHROME_F0 } from '../experiments/local-scene-sample/renderer.js';

test('balanced BVH preserves all exact object identities without reordering the immutable geometry', () => {
  const world = buildScene(), original = JSON.stringify(world.objects), tree = buildSceneBVH(world.objects);
  assert.equal(JSON.stringify(world.objects), original); assert.ok(tree.nodes.length <= 63); assert.ok(tree.maxDepth <= 5);
  assert.deepEqual([...tree.order].sort((a, b) => a - b), world.objects.map((_, index) => index));
  for (const node of tree.nodes) {
    if (node.count) assert.ok(node.count >= 1 && node.count <= 4);
    else { assert.ok(node.left > 0 && node.right > 0); assert.notEqual(node.left, node.right); }
  }
  assert.deepEqual(buildSceneBVH(world.objects), tree);
});

test('all object bounds stay inside their BVH ancestors, including water ellipsoids and thin connected pipes', () => {
  const world = buildScene(), tree = buildSceneBVH(world.objects);
  function verify(id, ancestors = []) {
    const node = tree.nodes[id];
    if (!node.count) { verify(node.left, [...ancestors, node]); verify(node.right, [...ancestors, node]); return; }
    for (const index of tree.order.slice(node.offset, node.offset + node.count)) {
      const object = world.objects[index];
      for (const ancestor of [...ancestors, node]) for (const axis of [0, 1, 2]) {
        const segment = object.type === 4 || object.type === 5;
        const low = segment ? Math.min(object.a[axis], object.b[axis]) - object.c[0] : object.a[axis] - object.b[axis];
        const high = segment ? Math.max(object.a[axis], object.b[axis]) + object.c[0] : object.a[axis] + object.b[axis];
        assert.ok(ancestor.low[axis] <= low); assert.ok(ancestor.high[axis] >= high);
      }
    }
  }
  verify(0); assert.deepEqual(buildSceneBVH([]).nodes, []);
  const full = Array.from({ length: 128 }, (_, index) => ({ ...world.objects[0], a: [index, 0, 0] }));
  assert.ok(buildSceneBVH(full).nodes.length <= 63);
  assert.throws(() => buildSceneBVH([...full, full[0]]), /BVH_OBJECT_CAPACITY/u);
});

test('source-driven material overrides are optional, typed, linear and independent of a level id', () => {
  assert.deepEqual(packMaterialOverrides().parameters, Array.from({ length: 3 }, () => [0, 0, 0, 0]));
  const values = { floor: { albedo: [.32, .23, .10], roughness: .86, specular: .08, pattern: 'carpet' },
    walls: { albedo: [.70, .59, .32], roughness: .48, specular: .12, pattern: 'wallpaper' },
    ceiling: { albedo: [.80, .80, .78], roughness: .65, specular: .07, pattern: 'plain' } };
  const packed = packMaterialOverrides(values);
  assert.deepEqual(packed.parameters.map(row => row.slice(1, 3)), [[3, 1], [2, 1], [1, 1]]);
  assert.deepEqual(packed.colours[0], [.32, .23, .10, .86]);
  for (const invalid of [{ ...values, walls: { ...values.walls, pattern: 'anything' } },
    { ...values, walls: { ...values.walls, albedo: [255, 200, 100] } },
    { ...values, floor: { ...values.floor, roughness: -1 } }, { ...values, unknownSurface: values.floor }]) {
    assert.throws(() => packMaterialOverrides(invalid), /MATERIAL_/u);
  }
  assert.deepEqual(CHROME_F0, [.550, .556, .554]);
});
