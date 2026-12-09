import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { inspectPrototypePeople, prototypeColourPolicy } from '../experiments/local-scene-sample/native-inspection.js';
import { compileRoomBlueprint } from '../experiments/local-scene-sample/room-blueprint.js';
import { PERSON_DETECTOR_VERSION } from '../server/images/person-detector.js';

const archiveFor = async key => {
  const pointer = JSON.parse(await readFile(`data/primary-source-archive-v1/${key}/current.json`, 'utf8'));
  return JSON.parse(await readFile(`data/primary-source-archive-v1/${key}/${pointer.sourceHash}.json`, 'utf8'));
};
const manifestFor = blueprint => ({ prototypeOnly: true, productionIntegrated: false,
  source: { ...blueprint.source, phase: blueprint.phase }, blueprint });

test('white policy comes from validated real current white ceramic source, including legacy prototype manifests', async () => {
  const archive = await archiveFor('level-c-770'), blueprint = compileRoomBlueprint(archive);
  const manifest = manifestFor(blueprint), policy = prototypeColourPolicy(manifest, archive);
  assert.equal(policy.whiteSurfaceEnabled, true); assert.equal(policy.phase, 'before-bathing');
  assert.equal(policy.sourceHash, archive.sourceHash); assert.match(policy.whiteSurfaceEvidence, /白光/u);
  const legacy = { ...manifest }; delete legacy.blueprint;
  assert.deepEqual(prototypeColourPolicy(legacy, archive), policy);
});

test('real yellow-wallpaper source never inherits a hardcoded white bathroom colour rule', async () => {
  const archive = await archiveFor('level-0'), blueprint = compileRoomBlueprint(archive);
  const manifest = manifestFor(blueprint);
  manifest.sourceExcerpt = '白色瓷砖墙面，温和白光。'; // A copied sentence has no authority.
  const policy = prototypeColourPolicy(manifest, archive);
  assert.equal(policy.family, 'partitioned-paper-rooms'); assert.equal(policy.phase, 'ordinary-room');
  assert.equal(policy.whiteSurfaceEnabled, false); assert.equal(policy.whiteSurfaceEvidence, '');
});

test('changed archive or phase cannot authorize prototype colour checking', async () => {
  const archive = await archiveFor('level-c-770'), blueprint = compileRoomBlueprint(archive);
  const manifest = manifestFor(blueprint);
  assert.throws(() => prototypeColourPolicy({ ...manifest, source: { ...manifest.source, phase: 'after-bathing' } }, archive), /PHASE_MISMATCH/u);
  assert.throws(() => prototypeColourPolicy({ ...manifest, source: { ...manifest.source, archiveHash: '0'.repeat(64) } }, archive), /BINDING_INVALID/u);
  assert.throws(() => prototypeColourPolicy({ ...manifest, productionIntegrated: true }, archive), /BINDING_INVALID/u);
  assert.throws(() => prototypeColourPolicy({ ...manifest, blueprint: { ...blueprint, family: 'partitioned-paper-rooms' } }, archive), /BINDING_CHANGED/u);
});

test('explicit person evidence preserves true original dimensions and SHA, not a narrative-contract guess', async () => {
  const pixels = await sharp({ create: { width: 64, height: 32, channels: 3, background: '#eeeeee' } }).png().toBuffer();
  let seen;
  const negative = await inspectPrototypePeople(pixels, { detect: async buffer => {
    seen = buffer; return { version: PERSON_DETECTOR_VERSION, people: [], inferenceMs: 12 };
  } });
  assert.equal(seen, pixels); assert.equal(negative.sha256, createHash('sha256').update(pixels).digest('hex'));
  assert.deepEqual(negative.originalPixels, { width: 64, height: 32, format: 'png' });
  assert.equal(negative.checked, true); assert.equal(negative.valid, true);
  const positive = await inspectPrototypePeople(pixels, { detect: async () => ({ version: PERSON_DETECTOR_VERSION, people: [{ label: 'person', score: .99 }] }) });
  assert.equal(positive.checked, true); assert.equal(positive.valid, false);
});

test('unavailable/incomplete person detection is never upgraded to checked or valid', async () => {
  const pixels = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#eeeeee' } }).png().toBuffer();
  for (const detect of [async () => { throw Object.assign(new Error('not ready'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' }); },
    async () => ({ version: PERSON_DETECTOR_VERSION }), async () => ({ version: 'unverified', people: [] })]) {
    const result = await inspectPrototypePeople(pixels, { detect });
    assert.equal(result.checked, false); assert.equal(result.valid, false); assert.ok(result.error);
    assert.equal(result.originalPixels.width, 16);
  }
});
