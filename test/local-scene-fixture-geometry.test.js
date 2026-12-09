import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScene, FIXTURE_GEOMETRY_VERSION } from '../experiments/local-scene-sample/scene.js';

const close = (a, b, label, tolerance = 1e-10) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} != ${b}`);
const byName = () => new Map(buildScene().objects.map(object => [object.name, object]));
const ellipseAt = (object, p, radii = object.b) => p.reduce((sum, value, axis) => sum + ((value - object.a[axis]) / radii[axis]) ** 2, 0);

test('fixture geometry has finite closed primitives within the shared capacity, and declares art interpretation', () => {
  const { objects, recipe } = buildScene();
  assert.ok(objects.length <= 128);
  assert.equal(recipe.interpretation.fixtureGeometryVersion, FIXTURE_GEOMETRY_VERSION);
  assert.match(recipe.interpretation.fixtureDisclosure, /美术造型/u);
  assert.match(recipe.interpretation.fixtureDisclosure, /尚非圆润实物翻边/u);
  assert.equal(new Set(objects.map(object => object.name)).size, objects.length);
  for (const object of objects) {
    assert.ok([1, 2, 3, 4, 5, 6].includes(object.type));
    assert.ok([...object.a, ...object.b, ...object.c].every(Number.isFinite));
    if ([1, 2, 3, 6].includes(object.type)) assert.ok(object.b.every(value => value > 0));
    if (object.type === 6) assert.ok(object.c[0] > 0 && object.c[0] < Math.min(...object.b));
    if ([4, 5].includes(object.type)) {
      assert.ok(object.c[0] > 0);
      assert.ok(object.a.some((value, axis) => value !== object.b[axis]));
    }
  }
});

test('both bowl shells stay strictly nested, closed and above a positive minimum thickness', () => {
  const objects = byName();
  for (const name of ['bath', 'basin']) {
    const object = objects.get(name);
    assert.equal(object.type, 3);
    for (let axis = 0; axis < 3; axis++) assert.ok(object.c[axis] > 0 && object.c[axis] < object.b[axis]);
    // The same-centre, axis-aligned ellipsoids are nested in every direction,
    // not only along the three axes. Sample lower-hemisphere radial thickness.
    let minThickness = Infinity;
    for (let latitude = 0; latitude <= 24; latitude++) for (let longitude = 0; longitude < 96; longitude++) {
      const phi = latitude * Math.PI / 48, theta = longitude * Math.PI / 48;
      const direction = [Math.cos(phi) * Math.cos(theta), -Math.sin(phi), Math.cos(phi) * Math.sin(theta)];
      const radial = radii => 1 / Math.sqrt(direction.reduce((sum, value, axis) => sum + (value / radii[axis]) ** 2, 0));
      minThickness = Math.min(minThickness, radial(object.b) - radial(object.c));
    }
    assert.ok(minThickness > 0.018, `${name}: minimum sampled shell ${minThickness}`);
  }
  const basin = objects.get('basin');
  close(basin.b[0] - basin.c[0], 0.024, 'basin x rim');
  close(basin.b[2] - basin.c[2], 0.024, 'basin z rim');
});

test('basin has a flat area contact and its support meets the cabinet without piercing the inner bowl', () => {
  const objects = byName(), basin = objects.get('basin'), foot = objects.get('basin-foot'), cabinet = objects.get('cabinet');
  assert.equal(foot.type, 5);
  close(foot.a[1], cabinet.a[1] + cabinet.b[1], 'foot/cabinet contact');
  close(basin.a[1] - basin.b[1], foot.a[1], 'outer bowl bottom/foot');
  assert.ok(foot.c[0] >= 0.10, 'support is a substantial flat disk, not an ellipsoid point');
  assert.ok(foot.b[1] < basin.a[1] - basin.c[1], 'foot top does not enter the open cavity');
  for (let i = 0; i < 96; i++) {
    const theta = i * Math.PI / 48;
    const p = [foot.b[0] + Math.cos(theta) * foot.c[0], foot.b[1], foot.b[2] + Math.sin(theta) * foot.c[0]];
    assert.ok(ellipseAt(basin, p) < 1, 'top end of the foot is connected inside outer porcelain');
    assert.ok(ellipseAt(basin, p, basin.c) > 1, 'top end is outside the inner cavity');
  }
  const bath = objects.get('bath'), plinth = objects.get('bath-plinth');
  close(plinth.a[1] - plinth.b[1], 0, 'bath plinth/floor contact');
  assert.ok(plinth.a[1] + plinth.b[1] > bath.a[1] - bath.b[1], 'bath/plinth overlap');
});

test('white packaging has flat supported bottoms and C1 continuous cylinder/shoulder junctions', () => {
  const objects = byName(), deck = objects.get('basin-tap-deck');
  for (const name of ['soap', 'shampoo', 'bath-wash']) {
    const body = objects.get(`${name}-body`), shoulder = objects.get(`${name}-shoulder`), neck = objects.get(`${name}-neck`);
    assert.equal(body.type, 5, `${name}: no capsule point touching the surface`);
    assert.equal(shoulder.type, 2); assert.equal(neck.type, 5);
    close(body.c[0], shoulder.b[0], `${name} x equator`);
    close(body.c[0], shoulder.b[2], `${name} z equator`);
    for (let axis = 0; axis < 3; axis++) close(body.b[axis], shoulder.a[axis], `${name} shoulder centre ${axis}`);
    assert.ok(ellipseAt(shoulder, neck.a) < 1, `${name}: neck penetrates shoulder instead of floating`);
    if (name !== 'bath-wash') {
      close(body.a[1], deck.a[1] + deck.b[1], `${name} deck contact`);
      // Entire footprint fits on the flat top, away from the rounded edge.
      for (const axis of [0, 2]) assert.ok(Math.abs(body.a[axis] - deck.a[axis]) + body.c[0] < deck.b[axis] - deck.c[0]);
    } else {
      const bath = objects.get('bath');
      close(body.a[1], bath.a[1], 'travel bottle/rim plane');
      for (let i = 0; i < 192; i++) {
        const theta = i * Math.PI / 96;
        const dx = body.a[0] - bath.a[0] + body.c[0] * Math.cos(theta), dz = body.a[2] - bath.a[2] + body.c[0] * Math.sin(theta);
        assert.ok((dx / bath.b[0]) ** 2 + (dz / bath.b[2]) ** 2 <= 1 + 1e-10, 'base stays within outer rim');
        assert.ok((dx / bath.c[0]) ** 2 + (dz / bath.c[2]) ** 2 >= 1 - 1e-10, 'base does not overhang cavity');
      }
    }
    const closure = objects.get(`${name}-${name === 'soap' ? 'pump-base' : 'cap'}`);
    assert.equal(closure.type, 5);
    assert.ok(closure.a[1] < neck.b[1] && closure.b[1] > neck.a[1], `${name} closure overlaps neck`);
  }
});

test('pump parts and cabinet grips have actual material connections, not detached decorative pieces', () => {
  const objects = byName(), head = objects.get('soap-pump-head'), stem = objects.get('soap-pump-stem'), outlet = objects.get('soap-pump-outlet');
  assert.equal(head.type, 6);
  assert.ok(stem.b[1] > head.a[1] - head.b[1] && stem.b[1] < head.a[1] + head.b[1]);
  assert.ok(outlet.a[1] > head.a[1] - head.b[1] && outlet.a[1] < head.a[1] + head.b[1]);
  assert.ok(outlet.b[1] < head.a[1] - head.b[1]);
  for (const side of ['left', 'right']) {
    const grip = objects.get(`cabinet-pull-${side}`), door = objects.get(`cabinet-door-${side}`);
    for (const end of ['a', 'b']) {
      const stand = objects.get(`cabinet-pull-${side}-stand-${end}`);
      assert.ok(stand.a[2] < door.a[2] + door.b[2]);
      assert.ok(stand.b[2] > grip.a[2] - grip.b[2]);
      for (const axis of [0, 1]) assert.ok(Math.abs(stand.b[axis] - grip.a[axis]) < grip.b[axis] - grip.c[0]);
    }
  }
  const left = objects.get('cabinet-door-left'), right = objects.get('cabinet-door-right');
  close((right.a[0] - right.b[0]) - (left.a[0] + left.b[0]), 0.004, 'closed door seam');
});

test('faucet bend segments form connected quarter-circle paths and retain flat floor/deck feet', () => {
  const objects = byName();
  for (const prefix of ['bath', 'basin']) {
    const column = objects.get(`${prefix}-tap-column`), spout = objects.get(`${prefix}-tap-spout`);
    const bends = Array.from({ length: 4 }, (_, i) => objects.get(`${prefix}-tap-bend-${i}`));
    for (let axis = 0; axis < 3; axis++) close(column.b[axis], bends[0].a[axis], `${prefix} column/bend ${axis}`);
    for (let i = 0; i < 3; i++) for (let axis = 0; axis < 3; axis++) close(bends[i].b[axis], bends[i + 1].a[axis], `${prefix} bend ${i}/${axis}`);
    for (let axis = 0; axis < 3; axis++) close(bends[3].b[axis], spout.a[axis], `${prefix} bend/spout ${axis}`);
    assert.equal(column.type, 5);
    assert.ok(bends.every(bend => bend.type === 4 && bend.c[0] === column.c[0]));
    const foot = objects.get(`${prefix}-tap-foot`);
    assert.equal(foot.type, 5);
    close(foot.a[1], prefix === 'bath' ? 0 : 0.925, `${prefix} foot support plane`);
  }
});
