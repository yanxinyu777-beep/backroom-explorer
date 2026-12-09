import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPixelQualityHoldStore } from './pixel-quality-holds.js';
import { checkImageQuality } from './quality-filter.js';
import { reviewVerifiedSceneImageSet } from './verified-candidates.js';
import { readFile } from 'node:fs/promises';

const store = async () => createPixelQualityHoldStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'pixel-quality-hold-')) });
const hold = (buffer) => ({ buffer, code: 'physical_geometry_uncertain', reason: '组件之间未见连续连接，构造无法确认。',
  inspector: 'offline-test-fixture-not-real-acceptance', evidenceRef: 'fixtures/geometry-negative.json' });

test('pixel-bound source-independent hold persists across regrouping and restart, not image id or text', async () => {
  const first = await store(); const pixels = Buffer.from('synthetic-geometry-negative');
  await first.record(hold(pixels));
  const reopened = createPixelQualityHoldStore({ directory: first.directory });
  const record = await reopened.read(Buffer.from(pixels));
  assert.equal(record.grantsQualityApproval, false);
  assert.equal(record.holds[0].code, 'physical_geometry_uncertain');
  assert.equal(await reopened.read(Buffer.from('new-original-pixels')), null);
  await reopened.record(hold(pixels));
  assert.equal((await reopened.read(pixels)).holds.length, 1);
  await assert.rejects(reopened.record({ ...hold(pixels), code: 'palette_warm_mismatch' }), /BOUND_PIXEL/u);
});

test('held pixels skip local detectors; high old score cannot override the hold', async () => {
  const qualityHoldStore = await store(); const pixels = Buffer.from('synthetic-old-high-score-pixels');
  await qualityHoldStore.record(hold(pixels));
  const result = await checkImageQuality(pixels, { qualityHoldStore,
    personDetector: () => assert.fail('Do not run detectors for already-held pixels'),
    textDetector: () => assert.fail('Do not run OCR for already-held pixels') });
  assert.equal(result.valid, false); assert.equal(result.score, 0);
  assert.match(result.issues.join('；'), /physical_geometry_uncertain/u);
});

test('joint reviewer rejects only held slot before provider or old verdict lookup; other two are retained', async () => {
  const qualityHoldStore = await store(); const buffers = [0, 1, 2].map((index) => Buffer.from(`synthetic-slot-${index}`));
  await qualityHoldStore.record(hold(buffers[2]));
  const images = buffers.map((_, index) => ({ id: String(index), qualityVerified: true, source: 'generated' }));
  const result = await reviewVerifiedSceneImageSet(images, { qualityHoldStore, evidence: '新的材料不能使旧坏像素合格。',
    loadAsset: async (image) => ({ buffer: buffers[Number(image.id)] }),
    reviewer: () => assert.fail('No extra model for known held pixels'),
    reviewStore: { retain: () => assert.fail('Do not use optimistic old group metadata') } });
  assert.equal(result.valid, false); assert.deepEqual(result.rejected, [images[2]]);
  assert.match(result.issues.join('；'), /构造无法确认/u);
});

test('corrupt persistent hold fails closed instead of reopening pixel approval', async () => {
  const qualityHoldStore = await store(); const pixels = Buffer.from('synthetic-corrupt-hold');
  const record = await qualityHoldStore.record(hold(pixels));
  await writeFile(path.join(qualityHoldStore.directory, `${record.assetHash}.json`), '{bad json');
  await assert.rejects(qualityHoldStore.read(pixels), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
});

test('real retained near-shot stays held under a different grouping without a new model request', async () => {
  const bytes = await readFile(new URL('../../test/fixtures/near-geometry-original-v1.img', import.meta.url));
  const fixture = JSON.parse(await readFile(new URL('../../test/fixtures/near-geometry-original-v1.json', import.meta.url), 'utf8'));
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), fixture.assetHash);
  const qualityHoldStore = await store();
  await qualityHoldStore.record({ buffer: bytes, code: 'physical_geometry_uncertain', reason: fixture.reason,
    inspector: fixture.inspector, evidenceRef: 'test/fixtures/near-geometry-original-v1.json' });
  const buffers = [Buffer.from('synthetic-unheld-wide'), Buffer.from('synthetic-unheld-surface'), bytes];
  const images = buffers.map((_, index) => ({ id: String(index), qualityVerified: true, source: 'generated' }));
  const result = await reviewVerifiedSceneImageSet(images, { qualityHoldStore, evidence: '新分组不改变原像素的局部构造。',
    loadAsset: async (image) => ({ buffer: buffers[Number(image.id)] }),
    reviewer: () => assert.fail('Known real hold must not consume a new audit') });
  assert.equal(result.valid, false); assert.deepEqual(result.rejected, [images[2]]);
  const checked = await checkImageQuality(bytes, { qualityHoldStore });
  assert.equal(checked.valid, false); assert.equal(checked.metrics.independentlyHeld, true);
});
