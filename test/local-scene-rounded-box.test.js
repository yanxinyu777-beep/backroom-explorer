import test from 'node:test';
import assert from 'node:assert/strict';
import { intersectRoundedBox, roundedBoxDistance, validateRoundedBox } from '../experiments/local-scene-sample/rounded-box.js';
import { buildSceneBVH } from '../experiments/local-scene-sample/renderer.js';

test('millimetre bevel keeps outer dimensions but removes sharp corners with exact face/edge/corner roots', () => {
  const b = [.46, .302, .295], r = .003, centre = [0, 0, 0];
  const face = intersectRoundedBox([0, 0, 1], [0, 0, -1], centre, b, r);
  assert.ok(Math.abs(face.t - .705) < 1e-12); assert.deepEqual(face.normal, [0, 0, 1]);
  for (const p of [[b[0] - r * .3, 0, 1], [b[0] - r * .6, b[1] - r * .6, 1], [0, 0, 0]]) {
    const hit = intersectRoundedBox(p, [0, 0, -1], centre, b, r);
    assert.ok(hit); assert.ok(Math.abs(roundedBoxDistance(hit.point, b, r)) < 1e-10);
    assert.ok(Math.abs(Math.hypot(...hit.normal) - 1) < 1e-10);
  }
  assert.equal(intersectRoundedBox([.46, .302, 1], [0, 0, -1], centre, b, r), null);
});

test('closed bevel supports rays inside, parallel to faces and all octants without hidden interior faces', () => {
  const b = [.46, .302, .295], r = .002;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    for (let step = 0; step < 30; step++) {
      const d = [sx * (.1 + step * .03), sy * .7, sz * 1.2], norm = Math.hypot(...d);
      const direction = d.map(x => x / norm), origin = direction.map(x => -x * 2);
      const hit = intersectRoundedBox(origin, direction, [0, 0, 0], b, r);
      assert.ok(hit); assert.ok(Math.abs(roundedBoxDistance(hit.point, b, r)) < 1e-9);
      assert.ok(roundedBoxDistance(hit.point.map((x, i) => x - direction[i] * 1e-6), b, r) >= 0);
      assert.ok(roundedBoxDistance(hit.point.map((x, i) => x + direction[i] * 1e-6), b, r) <= 0);
    }
  }
  const inside = intersectRoundedBox([0, 0, 0], [1, 0, 0], [0, 0, 0], b, r);
  assert.ok(Math.abs(inside.t - b[0]) < 1e-10);
});

test('BVH uses rounded box outer bounds rather than treating b as a cylinder endpoint', () => {
  const object = { type: 6, a: [.75, .402, -1.16], b: [.46, .302, .295], c: [.003, 0, 0], mat: 3 };
  const bvh = buildSceneBVH([object]);
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.abs(bvh.nodes[0].low[axis] - (object.a[axis] - object.b[axis] - .00001)) < 1e-12);
    assert.ok(Math.abs(bvh.nodes[0].high[axis] - (object.a[axis] + object.b[axis] + .00001)) < 1e-12);
  }
  for (const radius of [0, -1, NaN, .302, 2]) assert.throws(() => validateRoundedBox(object.b, radius), /INVALID/u);
  assert.throws(() => buildSceneBVH([{ ...object, c: [.5, 0, 0] }]), /INVALID/u);
});
