// Source projection may change without changing a single photographed pixel.
// Recheck current source/phase and exact visual inputs; NEVER rewrite the old
// manifest, silently renew an image approval, or render to replace inspection.
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { compileRoomBlueprint } from '../experiments/local-scene-sample/room-blueprint.js';
import { buildRoomWorld } from '../experiments/local-scene-sample/room-builder.js';
import { prototypeColourPolicy } from '../experiments/local-scene-sample/native-inspection.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Import-safe read-only verification, shared by the explicit CLI receipt and
// the optional native A/B inspection. This never migrates the old manifest.
export async function checkExistingVisualInputs(input, { verifiedCaptureHash = '' } = {}) {
const directory = path.resolve(input);
const raw = await readFile(path.join(directory, 'manifest.json')), old = JSON.parse(raw);
assert.equal(old.prototypeOnly, true); assert.equal(old.productionIntegrated, false);
assert.equal(old.images.length, 3);
// Only the isolated native scanner can pass a witnessed counter-only capture
// failure after verifying the retained report, frame bytes and completion.
if(verifiedCaptureHash)assert.equal(verifiedCaptureHash,sha(raw));
else assert.deepEqual(old.errors, []);
assert.match(old.source.key, /^level-[a-z\d]+(?:[.-][a-z\d]+)*$/iu);
assert.match(old.source.archiveHash, /^[a-f\d]{64}$/u);
const archive = JSON.parse(await readFile(path.join('data/primary-source-archive-v1', old.source.key, `${old.source.archiveHash}.json`), 'utf8'));
assert.equal(archive.canon, old.source.canon); assert.equal(archive.sourceId, old.source.sourceId);
assert.equal(archive.sourceHash, old.source.archiveHash); assert.equal(archive.key, old.source.key);
const blueprint = compileRoomBlueprint(archive, { sourceScope: old.blueprint.scope,
  caption: old.blueprint.binding.caption, phase: old.source.phase });
assert.equal(blueprint.family, old.blueprint.family); assert.equal(blueprint.phase, old.blueprint.phase);
assert.deepEqual(blueprint.artState, old.blueprint.artState);
assert.equal(blueprint.binding.captionSHA256, old.blueprint.binding.captionSHA256);
let world = buildRoomWorld(blueprint, { archive });
if(old.rimExperiment){
  const {withCeramicRimStudy}=await import('../experiments/local-scene-sample/ceramic-rim.js');
  assert.equal(sha(JSON.stringify(world)),old.rimExperiment.baselineWorldHash);
  world=withCeramicRimStudy(world);
  assert.deepEqual(world.recipe.interpretation.ceramicRimStudy,old.rimExperiment.mechanism);
  assert.equal(sha(JSON.stringify(world)),old.worldHash);
}
const geometry = { objects: world.objects, room: world.recipe.interpretation.room,
  light: world.recipe.light, materialOverrides: world.materialOverrides || null };
assert.equal(sha(JSON.stringify(geometry)), old.geometryHash, 'changed objects/material/light must be rendered, not rebound');
const code = [];
for (const name of ['render.html', 'renderer.js', 'scene.js', 'glaze-profile.js', 'rounded-box.js', ...(old.rimExperiment?['ceramic-rim.js']:[])]) {
  const actual = sha(await readFile(path.join('experiments/local-scene-sample', name)));
  assert.equal(actual, old.renderCode[name], `${name} differs from the code that rendered these actual pixels`);
  code.push({ file: name, sha256: actual });
}
const images = [];
for (const image of old.images) {
  assert.match(image.file, /^0[123]-[a-z-]+\.png$/u);
  assert.deepEqual(image.camera, world.recipe.cameras.find(camera => camera.id === image.camera.id));
  assert.equal(image.worldHash, old.worldHash);
  const actual = sha(await readFile(path.join(directory, image.file))); assert.equal(actual, image.sha256);
  images.push({ file: image.file, sha256: actual, nativeCamera: image.camera.id, originalUnchanged: true });
}
const colourPolicy = prototypeColourPolicy({ prototypeOnly: true, productionIntegrated: false,
  source: { ...blueprint.source, phase: blueprint.phase }, blueprint }, archive);
assert.equal(sha(await readFile(path.join(directory, 'manifest.json'))), sha(raw));
const report = { version: 'current-source-same-actual-visual-inputs-v1', originalManifestSHA256: sha(raw),
  originalWorldHash: old.worldHash, currentWorldHash: sha(JSON.stringify(world)), geometryHash: old.geometryHash,
  oldBlueprintVersion: old.blueprint.version, currentBlueprintVersion: blueprint.version,
  currentSourceProjectionVersion: blueprint.sourceProjectionVersion, blueprint, colourPolicy, code, images,
  sourceGeometryCompatible: true, sameGeometryLightsMaterialsCamerasAndShaders: true,
  regeneratedImages: 0, externalRequests: 0, modelRequests: 0, originalFilesChanged: false, playerStateWrites: 0,
  productionIntegrated: false, approvedGameText: false, independentlyQualityAccepted: false,
  limitation: 'Current-source and unchanged-visual-input receipt only. Previous native checks remain bound to the same original SHAs, not reissued as story/photography/whole-game approval.' };
return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
const input = process.argv.find(arg => arg.startsWith('--input='))?.slice(8);
assert.ok(input, 'use --input=<existing prototype directory>');
const directory = path.resolve(input), report = await checkExistingVisualInputs(directory);
const output = path.join(directory, `current-source-inputs-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`);
await writeFile(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, sourceGeometryCompatible: true, regeneratedImages: 0, independentlyQualityAccepted: false }));
}
