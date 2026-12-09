import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';
import sharp from 'sharp';

import {
  checkImageQuality as inspectImageQuality,
  checkImagesQuality as inspectImagesQuality,
  hammingDistance,
  selectBestImage as inspectBestImage,
} from './quality-filter.js';

// Synthetic pixel/protocol unit fixtures are not a real ONNX photograph
// inspection. Inject a typed detector; dedicated scripts test the real model.
const fixtureDetector = async () => ({ version: 'unit-fixture-only', people: [] });
const checkImageQuality = (buffer, options = {}) => inspectImageQuality(buffer, { personDetector: fixtureDetector, ...options });
const checkImagesQuality = (buffers, options = {}) => inspectImagesQuality(buffers, { personDetector: fixtureDetector, ...options });
const selectBestImage = (candidates, options = {}) => inspectBestImage(candidates, { personDetector: fixtureDetector, ...options });

function pngChunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, data, Buffer.alloc(4)]);
}

function makePng(width = 800, height = 450, pixel = (x, y) => [
  (x * 3) % 256,
  (y * 5) % 256,
  ((x + y) * 7) % 256,
  255,
]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    rows[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const rgba = pixel(x, y);
      const offset = rowStart + 1 + x * 4;
      rows[offset] = rgba[0];
      rows[offset + 1] = rgba[1];
      rows[offset + 2] = rgba[2];
      rows[offset + 3] = rgba[3] ?? 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('合格 PNG 使用真实像素生成确定性主色与差异哈希', async () => {
  const png = makePng(800, 450, () => [180, 30, 20, 255]);
  const first = await checkImageQuality(png, { checkText: false });
  const second = await checkImageQuality(png, { checkText: false });

  assert.equal(first.metrics.width, 800);
  assert.equal(first.metrics.height, 450);
  assert.equal(first.metrics.format, 'png');
  assert.equal(first.metrics.pixelAnalysisAvailable, true);
  assert.equal(first.metrics.dominantColor, '#b41e14');
  assert.match(first.metrics.perceptualHash, /^[0-9a-f]{16}$/);
  assert.equal(first.metrics.perceptualHash, second.metrics.perceptualHash);
});

test('JPEG 与 WebP 同样进入真实像素和差异哈希检查', async () => {
  const raw = {
    create: {
      width: 800,
      height: 450,
      channels: 3,
      background: { r: 40, g: 90, b: 150 },
    },
  };
  const [jpeg, webp] = await Promise.all([
    sharp(raw).jpeg().toBuffer(),
    sharp(raw).webp().toBuffer(),
  ]);
  const [jpegResult, webpResult] = await Promise.all([
    checkImageQuality(jpeg, { checkText: false }),
    checkImageQuality(webp, { checkText: false }),
  ]);

  assert.equal(jpegResult.metrics.format, 'jpeg');
  assert.equal(webpResult.metrics.format, 'webp');
  assert.equal(jpegResult.metrics.pixelAnalysisAvailable, true);
  assert.equal(webpResult.metrics.pixelAnalysisAvailable, true);
  assert.match(jpegResult.metrics.perceptualHash, /^[0-9a-f]{16}$/);
  assert.match(webpResult.metrics.perceptualHash, /^[0-9a-f]{16}$/);
});

test('低分辨率 PNG 被扣分', async () => {
  const result = await checkImageQuality(makePng(256, 256), { checkText: false });
  assert.ok(result.issues.some((issue) => issue.includes('分辨率')));
  assert.ok(result.score < 100);
});

test('无法解码的数据返回 0 分', async () => {
  const result = await checkImageQuality(Buffer.from('this is not an image'));
  assert.equal(result.valid, false);
  assert.equal(result.score, 0);
});

test('图片组以差异哈希识别重复像素，不依赖文件头 MD5', async () => {
  const scene = makePng(800, 450);
  const results = await checkImagesQuality([scene, Buffer.from(scene)], {
    checkText: false,
    checkDuplicates: true,
  });

  assert.equal(hammingDistance(
    results[0].metrics.perceptualHash,
    results[1].metrics.perceptualHash,
  ), 0);
  assert.ok(results[1].issues.includes('与已有图片高度重复'));
  assert.ok(results[1].score < results[0].score);
});

test('主色匹配分数确定且读取视觉规范', async () => {
  const png = makePng(800, 450, () => [205, 125, 45, 255]);
  const options = { checkText: false, visualBible: { palette: ['工业橙'] } };
  const first = await checkImageQuality(png, options);
  const second = await checkImageQuality(png, options);

  assert.equal(first.metrics.colorMatch, second.metrics.colorMatch);
  assert.ok(first.metrics.colorMatch > 0.9);
});

test('缺失证据的视觉规范不能获得质量证书', async () => {
  const result = await checkImageQuality(makePng(), {
    checkText: false,
    visualSpec: { evidenceText: '' },
  });
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes('视觉规范缺少来源证据'));
});

test('像素轮廓通过仍须检测人物，检测失败不能伪装成无人图', async () => {
  const image = makePng(800, 450, () => [128, 128, 128, 255]);
  const options = { checkText: false, visualSpec: { evidenceText: '空房间', semanticContract: { evidencePresent: true, allowFigures: false } } };
  const good = await checkImageQuality(image, { ...options, personDetector: async () => ({ people: [], version: 'fixture' }) });
  assert.equal(good.valid, true);
  const person = await checkImageQuality(image, { ...options, personDetector: async () => ({ people: [{ label: 'person', score: 0.98 }] }) });
  assert.equal(person.valid, false);
  assert.ok(person.issues.includes('图片语义不符：unauthorized_person_detected'));
  await assert.rejects(checkImageQuality(image, { ...options, personDetector: async () => { throw Object.assign(new Error('offline'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' }); } }), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
});

test('实体画面许可不跳过人检测：无人可过，有人和缺少检测证据仍拒绝', async () => {
  const image = makePng(800, 450, () => [128, 128, 128, 255]);
  const options = { checkText: false, semanticReview: 'joint', personPolicy: 'forbid',
    visualSpec: { evidenceText: '已结算的实体在空房间内',
      semanticContract: { evidencePresent: true, allowFigures: true } } };
  let detections = 0;
  const good = await checkImageQuality(image, { ...options,
    personDetector: async () => { detections++; return { people: [], version: 'fixture-only' }; } });
  assert.equal(good.valid, true); assert.equal(detections, 1);
  assert.equal(good.metrics.personPolicy, 'forbid');
  assert.deepEqual(good.metrics.personDetection.people, []);
  const bad = await checkImageQuality(image, { ...options,
    personDetector: async () => ({ people: [{ label: 'person', score: 0.99 }] }) });
  assert.equal(bad.valid, false);
  await assert.rejects(checkImageQuality(image, { ...options, personDetector: async () => ({ version: 'broken-fixture' }) }),
    { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
  await assert.rejects(checkImageQuality(image, { ...options, personPolicy: 'allow-source-people' }),
    { code: 'IMAGE_PERSON_POLICY_UNSUPPORTED' });
});

test('缺少语义契约也必须实际调用人物检测，不能仅凭尺寸和OCR获得无人结论', async () => {
  const pixels = makePng(800, 450, () => [128, 128, 128, 255]);
  for (const visualSpec of [null, { evidenceText: '空房间' }, { evidenceText: '空房间', semanticContract: null }]) {
    let calls = 0;
    const good = await inspectImageQuality(pixels, { checkText: false, visualSpec,
      personDetector: async (bytes) => { calls++; assert.equal(bytes, pixels); return { people: [], version: 'fixture' }; } });
    assert.equal(calls, 1); assert.equal(good.valid, true);
    assert.equal(good.metrics.personDetectionState, 'checked');
    assert.equal(good.metrics.personDetectionAssetHash, crypto.createHash('sha256').update(pixels).digest('hex'));
    const bad = await inspectImageQuality(pixels, { checkText: false, visualSpec,
      personDetector: async () => ({ people: [{ score: .98 }] }) });
    assert.equal(bad.valid, false); assert.ok(bad.issues.some(issue => issue.includes('unauthorized_person_detected')));
    await assert.rejects(inspectImageQuality(pixels, { checkText: false, visualSpec,
      personDetector: async () => ({ version: 'missing-people' }) }), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
  }
});

test('已被廉价硬门槛拒绝的图不再消耗人物推理，也不伪称checked', async () => {
  let calls = 0;
  const small = await inspectImageQuality(makePng(256, 256), { checkText: false,
    personDetector: async () => { calls++; throw new Error('must not run'); } });
  assert.equal(calls, 0); assert.equal(small.valid, false);
  assert.equal(small.metrics.personDetectionState, 'not-run-already-rejected');
  assert.equal(small.metrics.personDetection, undefined);
});

test('selectBestImage 从多个候选选出最高分', async () => {
  const good = { buffer: makePng(800, 450), url: 'good.png' };
  const bad = { buffer: makePng(256, 256), url: 'bad.png' };
  const best = await selectBestImage([bad, good], { checkText: false });
  assert.equal(best.url, 'good.png');
});

test('selectBestImage 空数组返回 null', async () => {
  assert.equal(await selectBestImage([], {}), null);
});

// Typed native-protocol fixtures, not claims of a real image inspection.
const ocrFixture = (buffer, dimensions, additions = {}) => ({ version: NATIVE_TEXT_DETECTOR_VERSION,
  available: true, complete: true, assetHash: crypto.createHash('sha256').update(buffer).digest('hex'),
  width: dimensions.width, height: dimensions.height, watermarkDetected: false, hasReadableText: false,
  scannedRegions: ['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
  lines: [], watermarkLines: [], sceneText: [], ...additions });
test('边缘阴性不能伪称无水印：无位置证据的AI字仍拒绝，合法牌文只移交语义审核', async () => {
  const pixels = makePng(1024, 1024, () => [120, 120, 120, 255]);
  await assert.rejects(checkImageQuality(pixels, { textDetector: async (buffer, dimensions) => ocrFixture(buffer, dimensions,
    { watermarkDetected: true, hasReadableText: true, watermarkLines: [{ text: 'AI生成' }] }) }),
  { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE', reason: 'invalid_native_overlay_evidence', retryable: false });
  const sign = { text: '请勿进入', classification: 'scene-text-needs-semantic-review', region: 'whole',
    bounds: { x: 400, y: 400, width: 100, height: 20 } };
  const signage = await checkImageQuality(pixels, { textDetector: async (buffer, dimensions) => ocrFixture(buffer, dimensions,
    { hasReadableText: true, lines: [sign], sceneText: [sign] }) });
  assert.equal(signage.valid, true); assert.equal(signage.metrics.hasReadableText, true);
  assert.equal(signage.metrics.watermarkDetected, false); assert.equal(signage.metrics.semanticReviewRequired, true);
});

test('OCR故障、缺少角落检查或旧图SHA结果不能伪装成hasText=false', async () => {
  const pixels = makePng(1024, 1024, () => [100, 100, 100, 255]);
  await assert.rejects(checkImageQuality(pixels, { textDetector: async () => { throw Object.assign(new Error('fixture unavailable'),
    { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE' }); } }), { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE' });
  for (const additions of [{ complete: false }, { assetHash: 'f'.repeat(64) }, { scannedRegions: ['whole'] }]) {
    await assert.rejects(checkImageQuality(pixels, { textDetector: async (buffer, dimensions) => ocrFixture(buffer, dimensions, additions) }),
      { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE' });
  }
});
