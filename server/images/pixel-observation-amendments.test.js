import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPixelObservationAmendmentStore } from './pixel-observation-amendments.js';
import { inspectPixelPresenceAmendments, reviewSceneImageSet, reviewSourceItineraryImageSet } from './scene-visual-review.js';
import { reviewVerifiedSceneImageSet } from './verified-candidates.js';
import { checkImageQuality } from './quality-filter.js';

const createStore = async () => createPixelObservationAmendmentStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'pixel-presence-test-')) });
const input = (buffer, object = 'window') => ({ buffer, object, observed: '左侧墙面实际有窗框与百叶帘。',
  inspector: 'offline-synthetic-test-not-quality-acceptance', evidenceRef: 'test/fixtures/window.json' });

test('immutable independent presence facts survive restart, duplicate and cross-instance writes', async () => {
  const store = await createStore(); const buffer = Buffer.from('synthetic-window-original');
  const reopened = createPixelObservationAmendmentStore({ directory: store.directory });
  await Promise.all([store.record(input(buffer)), reopened.record(input(buffer)),
    reopened.record({ ...input(buffer, 'mirror'), observed: '右侧是镜子。' })]);
  const facts = await reopened.read(buffer);
  assert.equal(facts.length, 2); assert.equal(await reopened.read(Buffer.from('different-pixels')).then((value) => value.length), 0);
  assert.ok(facts.every((fact) => fact.assetHash === crypto.createHash('sha256').update(buffer).digest('hex')));
});

test('presence blocks unsupported scenes, never universally bans pixels or creates approval', async () => {
  const amendmentStore = await createStore(); const buffer = Buffer.from('synthetic-window-original');
  await amendmentStore.record(input(buffer));
  const unsupported = await inspectPixelPresenceAmendments([buffer], '封闭的白瓷砖房间', { amendmentStore });
  assert.equal(unsupported.valid, false); assert.match(unsupported.images[0].issues.join('；'), /窗户/u);
  const authorized = await inspectPixelPresenceAmendments([buffer], '窗户覆盖着百叶帘的白瓷砖房间', { amendmentStore });
  assert.equal(authorized.valid, true); assert.equal(authorized.grantsQualityApproval, false);
  assert.equal((await inspectPixelPresenceAmendments([buffer], '墙壁没有窗户', { amendmentStore })).valid, false);
});

test('same known pixels in a new group are rejected before optimistic cached verdict or provider', async () => {
  const amendmentStore = await createStore(); const buffers = [0, 1, 2].map((value) => Buffer.from(`synthetic-presence-${value}`));
  await amendmentStore.record(input(buffers[0]));
  const images = buffers.map((_, index) => ({ id: String(index), qualityVerified: true }));
  const review = await reviewVerifiedSceneImageSet(images, { amendmentStore, evidence: '没有窗户的房间',
    loadAsset: async (image) => ({ buffer: buffers[Number(image.id)] }),
    reviewer: () => assert.fail('Known conflict must not be reviewed again'),
    reviewStore: { retain: () => assert.fail('Old valid:true cannot override independent presence') } });
  assert.equal(review.valid, false); assert.deepEqual(review.rejected, [images[0]]);
  await assert.rejects(amendmentStore.record({ ...input(buffers[0]), object: 'approval' }), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
});

test('direct reviewer also consults facts before any approval cache or model availability', async () => {
  const amendmentStore = await createStore(); const buffer = Buffer.from('synthetic-direct-window');
  await amendmentStore.record(input(buffer));
  const review = await reviewSceneImageSet([buffer], { amendmentStore, evidence: '封闭白墙房间',
    fetchImpl: () => assert.fail('No provider for a known source contradiction') });
  assert.equal(review.valid, false); assert.match(review.images[0].issues.join('；'), /窗户/u);
});

test('itinerary veto is node-specific and cannot borrow another node window permission', async () => {
  const amendmentStore = await createStore(); const buffers = [0, 1, 2].map((value) => Buffer.from(`synthetic-route-${value}`));
  await amendmentStore.record(input(buffers[0]));
  const reviewPlan = { mode: 'source-itinerary', status: 'pending-pixel-semantic-review', sceneQualified: false,
    groups: [{ evidenceText: '封闭的白瓷砖房间', localFacts: [] }, { evidenceText: '窗户所在的走廊', localFacts: [] }, { evidenceText: '庭院', localFacts: [] }],
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true, transitions: [{}, {}] } };
  const review = await reviewSourceItineraryImageSet(buffers, { reviewPlan, finalText: '已依次经过房间、走廊、庭院。', amendmentStore,
    fetchImpl: () => assert.fail('Other node cannot authorize this photograph') });
  assert.equal(review.valid, false); assert.match(review.images[0].issues.join('；'), /窗户/u);
  assert.deepEqual(review.images[1].issues, []);
});

test('corrupt fact receipt cannot disappear into new approval or self-repair', async () => {
  const store = await createStore(); const buffer = Buffer.from('synthetic-corrupt-fact');
  const receipt = await store.record(input(buffer));
  await writeFile(path.join(store.directory, receipt.assetHash, `${receipt.id}.json`), '{bad');
  await assert.rejects(store.read(buffer), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
  await assert.rejects(store.record(input(buffer)), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
});

test('frozen actual false-positive window blocks the old sealed scene without changing original pixels', async () => {
  const amendmentStore = await createStore();
  const buffer = await readFile(new URL('../../test/fixtures/window-presence-original-v1.img', import.meta.url));
  const fixture = JSON.parse(await readFile(new URL('../../test/fixtures/window-presence-original-v1.json', import.meta.url), 'utf8'));
  assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'), fixture.assetHash);
  await amendmentStore.record({ buffer, ...fixture });
  const review = await inspectPixelPresenceAmendments([buffer], '封闭狭小的卫生间，白瓷砖，洗手台与浴缸。', { amendmentStore });
  assert.equal(review.valid, false); assert.match(review.images[0].issues.join('；'), /无依据窗户/u);
  assert.equal(fixture.grantsUniversalRejection, false);
  const quality = await checkImageQuality(buffer, { visualSpec: { evidenceText: '封闭白瓷砖房间，洗手台与浴缸。' },
    presenceInspector: (buffers, evidence) => inspectPixelPresenceAmendments(buffers, evidence, { amendmentStore }),
    textDetector: () => assert.fail('Known source contradiction must not rerun slow OCR'),
    personDetector: () => assert.fail('Known source contradiction must not rerun slow local inference') });
  assert.equal(quality.valid, false); assert.equal(quality.metrics.knownSourceConflict, true);
});
