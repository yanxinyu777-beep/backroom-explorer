import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildScene } from '../experiments/local-scene-sample/scene.js';

test('local sample cites the real archived room, not a fabricated intro or another canon', async () => {
  const { recipe } = buildScene();
  const archive = JSON.parse(await readFile(`data/primary-source-archive-v1/${recipe.source.key}/${recipe.source.archiveHash}.json`, 'utf8'));
  assert.equal(archive.sourceHash, recipe.source.archiveHash); assert.equal(archive.canon, 'wikidot');
  const source = recipe.source.entryIndices.map(i => archive.level.loreSource.entries[i].text).join('\n');
  for (const re of [/封闭狭小/u, /11m2/u, /光滑、洁白的瓷砖/u, /白光/u, /洗手台和浴缸/u, /没有标签信息/u]) assert.match(source, re);
  assert.match(recipe.interpretation.disclosure, /不是文档事实/u);
  assert.equal(recipe.source.phase, 'before-bathing');
});

test('three independent cameras share a deterministically immutable world', () => {
  const world = buildScene(), world2 = buildScene();
  const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  assert.equal(sha(world), sha(world2));
  assert.equal(world.recipe.cameras.length, 3);
  assert.equal(new Set(world.recipe.cameras.map(c => JSON.stringify(c.position))).size, 3);
  assert.equal(new Set(world.recipe.cameras.map(c => c.id)).size, 3);
  assert.throws(() => { world.objects[0].a[0] = 99; }, TypeError);
  assert.throws(() => { world.recipe.light.radiance[0] = 99; }, TypeError);
});

test('declared 11 square metres and camera/geometry coordinates are valid', () => {
  const { recipe, objects } = buildScene();
  const [width, height, depth] = recipe.interpretation.room;
  assert.equal(width * depth, 11); assert.ok(objects.length <= 128);
  for (const c of recipe.cameras) { assert.ok(Math.abs(c.position[0]) < width / 2); assert.ok(Math.abs(c.position[2]) < depth / 2); assert.ok(c.position[1] > 0 && c.position[1] < height); }
  for (const o of objects) { assert.ok([1, 2, 3, 4, 5, 6].includes(o.type)); assert.ok([...o.a, ...o.b, ...o.c].every(Number.isFinite)); }
  assert.equal(new Set(objects.map(o => o.name)).size, objects.length);
});

test('sample does not add generic bathroom decor or substitute another project', () => {
  const { objects, recipe } = buildScene();
  assert.equal(objects.some(o => /window|mirror|shower|plant|fish|duck|label|person/u.test(o.name)), false);
  assert.ok(recipe.interpretation.unsupportedExcluded.includes('windows'));
  assert.ok(objects.some(o => o.name === 'bath')); assert.ok(objects.some(o => o.name === 'basin'));
  for (const name of ['soap', 'shampoo', 'bath-wash']) assert.ok(objects.some(o => o.name === `${name}-neck`));
});

test('condensation geometry is entirely in front of the wall so refraction cannot exit into solid wall', () => {
  const { objects, recipe } = buildScene();
  const wallZ = -recipe.interpretation.room[2] / 2;
  for (const o of objects.filter(o => o.mat === 5)) { assert.ok(o.a[2] - o.b[2] > wallZ); assert.equal(o.type, 2); }
});

test('sample has no production import, network provider, image input, resize, or save mutation', async () => {
  const runner = await readFile('scripts/render-local-scene-sample.js', 'utf8');
  const renderer = await readFile('experiments/local-scene-sample/renderer.js', 'utf8');
  assert.doesNotMatch(runner + renderer, /localStorage|sessionStorage|cogview|api\.bigmodel|electron|\.resize\(/u);
  assert.doesNotMatch(runner, /from ['"]\.\.\/server\//u);
  assert.match(runner, /route\.abort\(/u); assert.match(runner, /assert\.equal\(report\.externalRequests, 0\)/u);
  assert.match(renderer, /1024, 1024/u); assert.match(runner, /independentlyQualityAccepted: false/u);
});
