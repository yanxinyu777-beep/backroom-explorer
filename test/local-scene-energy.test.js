import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildScene } from '../experiments/local-scene-sample/scene.js';
import { validateEmitterSurface, LIGHT_TRANSPORT_VERSION, LIGHT_TRANSPORT_GLSL } from '../experiments/local-scene-sample/renderer.js';

test('actual luminaire face, direct sampling and declared emitter share one plane without changing room or cameras', () => {
  const world = buildScene(); const emitter = validateEmitterSurface(world);
  assert.ok(world.objects.length <= 128); assert.equal(emitter.object, 'light-bezel');
  assert.equal(world.objects.filter(o => o.mat === 6).length, 1);
  assert.equal(emitter.lowerFace, true); assert.equal(emitter.centre[1], 2.693);
  assert.deepEqual(world.recipe.cameras.map(c => c.id), ['01-wide', '02-tile-detail', '03-basin']);
  const old = structuredClone(world); old.recipe.light.centre[1] = 2.689;
  assert.throws(() => validateEmitterSurface(old), /UNMATCHED_ACTUAL_AREA_EMITTER/u);
});

test('actual shader uses complementary MIS on both strategies and one complete BRDF*cos/mixture-pdf throughput', async () => {
  const source = await readFile('experiments/local-scene-sample/renderer.js', 'utf8');
  assert.match(source, /powerHeuristic\(previousPdf,pl\)/u);
  assert.match(source, /powerHeuristic\(pl,pb\)/u);
  assert.match(source, /energy\*=brdf\*dot\(n,next\)\/pb/u);
  assert.doesNotMatch(source, /energy\*=F\/max\(chooseSpec/u);
  assert.match(LIGHT_TRANSPORT_GLSL, /pdf=\(1\.-chooseSpec\)\*nl\/PI\+chooseSpec\*ggxReflectionPdf/u);
  assert.match(LIGHT_TRANSPORT_GLSL, /visible\?d\*smithG1\(nv,alpha\)\/\(4\.\*nv\):d\*nh\/\(4\.\*vh\)/u);
  assert.match(source, /previousDelta=true/u); assert.match(source, /energy\*=eta\*eta/u);
  assert.match(LIGHT_TRANSPORT_GLSL, /fresnel\(nv,vec3\(\.04\)\).*fresnel\(nl,vec3\(\.04\)\)/u);
  assert.match(source, /return result;/u); assert.doesNotMatch(source, /min\(result,vec3\(24\.\)\)/u);
  assert.equal(LIGHT_TRANSPORT_VERSION, 'matched-emitter-vndf-geometric-side-mis-v4');
});
