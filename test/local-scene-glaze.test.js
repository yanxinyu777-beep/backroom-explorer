import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGlazeProfile, evaluateWorldGlazeProfile, GLAZE_WAVES, GLAZE_WORLD_DIRECTIONS, GLAZE_PROFILE_GLSL } from '../experiments/local-scene-sample/glaze-profile.js';
import { readFile } from 'node:fs/promises';

test('clean glaze height/slope/roughness is bounded in metres, not new dirt or image grain', () => {
  const maxHeight = GLAZE_WAVES.reduce((sum, wave) => sum + wave.amplitude, 0);
  const maxSlope = GLAZE_WAVES.reduce((sum, wave) => sum + 2 * Math.PI * wave.amplitude / wave.wavelength, 0);
  assert.ok(maxHeight < .000005); assert.ok(maxSlope < .008);
  for (let x = 0; x < 160; x++) for (let y = 0; y < 80; y++) {
    const v = evaluateGlazeProfile([x * .00037, y * .00043], .0001);
    assert.ok(Math.abs(v.height) <= maxHeight + 1e-12);
    assert.ok(Math.hypot(...v.slope) <= maxSlope + 1e-12);
    assert.ok(Math.abs(v.roughnessDelta) <= .006 + 1e-12);
  }
});

test('analytic micron slopes agree with finite differences and remain continuous across old grid cells', () => {
  for (const uv of [[.29, .17], [.009, -.103], [2.23, 1.01]]) {
    const value = evaluateGlazeProfile(uv, 0), step = 1e-8;
    for (let axis = 0; axis < 2; axis++) {
      const before = [...uv], after = [...uv]; before[axis] -= step; after[axis] += step;
      const slope = (evaluateGlazeProfile(after, 0).height - evaluateGlazeProfile(before, 0).height) / (2 * step);
      assert.ok(Math.abs(slope - value.slope[axis]) < 1e-7);
    }
  }
});

test('unresolved detail is filtered out rather than become a noisy distant surface', () => {
  for (const uv of [[.3, 1.07], [8.5, -.23], [0, 0]]) {
    assert.deepEqual(evaluateGlazeProfile(uv, .003), { height: 0, slope: [0, 0], roughnessDelta: 0 });
    assert.deepEqual(evaluateGlazeProfile(uv, .05), { height: 0, slope: [0, 0], roughnessDelta: 0 });
  }
  assert.throws(() => evaluateGlazeProfile([0, NaN], 0), /INPUT_INVALID/u);
  assert.throws(() => evaluateGlazeProfile([0, 0], -1), /INPUT_INVALID/u);
});

test('the actual renderer compiles that profile only into clean ceramic/tile response, no new geometry or albedo spots', async () => {
  const code = await readFile('experiments/local-scene-sample/renderer.js', 'utf8');
  assert.match(code, /\$\{GLAZE_PROFILE_GLSL\}/u);
  assert.match(code, /useGlazeDetail&&\(h.mat==0\|\|tile\)/u);
  assert.match(code, /rough=clamp\(rough\+\.006\*glaze.x\/.00000445,.06,1.\)/u);
  assert.match(code, /cleanWorldGlazeProfile\(p,footprint\)/u);
  assert.match(code, /p\+geometricNormal\*\.00025/u);
  assert.match(code, /dot\(geometricNormal,next\)<=0./u);
  assert.doesNotMatch(GLAZE_PROFILE_GLSL, /random\(|hash\(|texture\(|albedo/u);
});

test('world gradient is an analytic continuous field without a curved-bowl tangent-frame branch', () => {
  for (const direction of GLAZE_WORLD_DIRECTIONS) assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-12);
  for (const point of [[.75, .922, -1.145], [.13, .17, -.3], [2, -.3, 1]]) {
    const value = evaluateWorldGlazeProfile(point, .0001);
    assert.ok(Math.abs(value.height) <= .00000445 + 1e-12); assert.ok(Math.hypot(...value.gradient) < .008);
    for (let axis = 0; axis < 3; axis++) {
      const before = [...point], after = [...point]; before[axis] -= 1e-8; after[axis] += 1e-8;
      const finite = (evaluateWorldGlazeProfile(after, .0001).height - evaluateWorldGlazeProfile(before, .0001).height) / 2e-8;
      assert.ok(Math.abs(finite - value.gradient[axis]) < 1e-7);
    }
    assert.deepEqual(evaluateWorldGlazeProfile(point, .004), { height: 0, gradient: [0, 0, 0], roughnessDelta: 0 });
  }
  const point = [.73, .81, -1.3], field = evaluateWorldGlazeProfile(point, 0);
  const normals = [.99 - 1e-8, .99 + 1e-8].map(y => [Math.sqrt(1 - y * y), y, 0]);
  const shade = normals.map(n => {
    const dot = n.reduce((sum, value, i) => sum + value * field.gradient[i], 0);
    const s = n.map((value, i) => value - field.gradient[i] + value * dot), l = Math.hypot(...s);
    return s.map(value => value / l);
  });
  assert.ok(Math.hypot(...shade[0].map((value, i) => value - shade[1][i])) < 1e-6);
});
