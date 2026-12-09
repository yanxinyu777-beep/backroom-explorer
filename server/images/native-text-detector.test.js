import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { buildOcrInspectionRegions, interpretNativeOcrResponse, createNativeTextDetector,
  nativeOcrProcessOptions, runWindowsTextInspection, NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';

test('应用的空取消信号不会让真实子进程因参数类型错误启动失败，取消信号原样保留', async t => {
  const run = promisify(execFile);
  for (const signal of [undefined, null, new AbortController().signal]) {
    // This child only prints a fixture word; it does not execute OCR or use
    // a game budget. Give cold OS process startup an explicit observer bound.
    const observedStart = Date.now();
    const options = nativeOcrProcessOptions({ signal, timeoutMs: 60000 });
    assert.equal(options.timeout, 60000);
    assert.equal(options.signal, signal ?? undefined);
    const { stdout } = await run(process.execPath, ['-e', 'process.stdout.write("child-started")'], options);
    assert.equal(stdout, 'child-started');
    t.diagnostic(JSON.stringify({ isolatedChildStartupMs: Date.now() - observedStart,
      signalKind: signal === undefined ? 'undefined' : signal === null ? 'null' : 'abort-signal' }));
  }
});

test('OCR只传系统执行环境，不把模型密码/令牌送给本地识别子进程', () => {
  const options = nativeOcrProcessOptions({ environment: { Path: 'fixture-path', SystemRoot: 'fixture-root',
    TEMP: 'fixture-temp', SPARK_API_PASSWORD: 'not-forwarded', COGVIEW_API_KEY: 'not-forwarded' } });
  assert.deepEqual(options.env, { Path: 'fixture-path', SystemRoot: 'fixture-root', TEMP: 'fixture-temp' });
  assert.equal(options.windowsHide, true);
});

test('真实OCR入口预先取消时不准备图像/不启动子进程；不把取消变为识别不可用', async () => {
  const controller = new AbortController(); const reason = new Error('cancel-before-ocr');
  controller.abort(reason);
  if (process.platform !== 'win32') return;
  await assert.rejects(runWindowsTextInspection(Buffer.from('must-not-decode'), { signal: controller.signal }),
    (error) => error === reason);
});

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
// Typed OCR fixtures only; actual system OCR is replayed separately against
// the three real failed images and four acquired source originals.
const inspection = { width: 1024, height: 1024, regions: [
  { id: 'whole', left: 0, top: 0, width: 1024, height: 1024, scale: 1 },
  ...['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((id) => ({ id,
    left: id.endsWith('right') ? 666 : 0, top: id.startsWith('bottom') ? 799 : 0, width: 358, height: 225, scale: 3 })),
] };
function raw() { return { available: true, version: 'windows-media-ocr-v1', language: 'zh-Hans-CN',
  results: inspection.regions.map((region) => ({ id: region.id, text: '', width: region.width * region.scale,
    height: region.height * region.scale, lines: [] })) }; }
function line(text, x = 870, y = 960) { return { text, words: [{ text, x, y, width: 110, height: 35 }] }; }

test('真实稀疏角落生成标记按OCR文字与位置拒绝，合法指示牌不冒充水印', () => {
  const labeled = raw(); labeled.results[0].text = 'AI 生 成'; labeled.results[0].lines = [line('AI 生 成')];
  const rejected = interpretNativeOcrResponse(labeled, inspection, 'a'.repeat(64));
  assert.equal(rejected.watermarkDetected, true); assert.equal(rejected.hasReadableText, true);
  assert.equal(rejected.watermarkLines[0].classification, 'known-generation-watermark');
  const sign = raw(); sign.results[0].text = '出口 EXIT'; sign.results[0].lines = [line('出口 EXIT', 600, 400)];
  const scene = interpretNativeOcrResponse(sign, inspection, 'b'.repeat(64));
  assert.equal(scene.watermarkDetected, false); assert.equal(scene.hasReadableText, true);
  assert.equal(scene.sceneText[0].classification, 'scene-text-needs-semantic-review');
  assert.equal(scene.textAbsenceCertified, false);
});

test('角落放大仅供检查，边界恢复到原图像素；重复或缺失扫描不签阴性', () => {
  const enlarged = raw(); enlarged.results[4].text = 'AI generated';
  enlarged.results[4].lines = [line('AI generated', 600, 500)];
  const result = interpretNativeOcrResponse(enlarged, inspection, 'c'.repeat(64));
  assert.ok(result.watermarkLines[0].bounds.x < 1024 && result.watermarkLines[0].bounds.y < 1024);
  for (const edit of [
    (value) => { value.available = false; }, (value) => { value.results.pop(); },
    (value) => { value.results[1].id = 'whole'; }, (value) => { value.results[0].lines = [{ text: 'AI生成', words: [] }]; },
  ]) { const value = raw(); edit(value); assert.throws(() => interpretNativeOcrResponse(value, inspection, 'd'.repeat(64)),
    { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE' }); }
});

test('检测准备只解码检查副本，原始bytes与SHA不改变，五扫描区域明确完整', async () => {
  const original = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#bbbba0' } }).jpeg().toBuffer();
  const before = hash(original); const prepared = await buildOcrInspectionRegions(original);
  assert.equal(hash(original), before); assert.equal(prepared.regions.length, 5);
  assert.equal(prepared.regions[0].scale, 1); assert.equal(prepared.regions[4].scale, 3);
  for (const region of prepared.regions) {
    const dimensions = await sharp(region.buffer).metadata();
    assert.equal(dimensions.width, region.width * region.scale); assert.equal(dimensions.height, region.height * region.scale);
  }
});

function negative(bytes) { return { version: NATIVE_TEXT_DETECTOR_VERSION, available: true, complete: true,
  assetHash: hash(bytes), width: 1024, height: 1024, watermarkDetected: false, sceneText: [] }; }
test('SHA缓存合并同像素并发、串行执行；故障或假阴性不入缓存，下次可以重新检查', async () => {
  let calls = 0; const detector = createNativeTextDetector({ run: async (bytes) => {
    calls++; if (calls === 1) throw Object.assign(new Error('fixture timeout'), { code: 'IMAGE_DETECTOR_OCR_TIMEOUT' });
    return negative(bytes);
  } });
  const pixels = Buffer.from('fixture-same-pixels');
  await assert.rejects(detector(pixels), { code: 'IMAGE_DETECTOR_OCR_TIMEOUT' });
  const [first, second] = await Promise.all([detector(pixels), detector(pixels)]);
  assert.equal(calls, 2); assert.equal(first, second);
  const broken = createNativeTextDetector({ run: async () => ({ watermarkDetected: false }) });
  await assert.rejects(broken(pixels), { code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE' });
});

test('本地OCR队列有上限，已经取消的调用不发子进程', async () => {
  const pending = []; const detector = createNativeTextDetector({ maxPending: 1,
    run: (bytes) => new Promise((resolve) => pending.push(() => resolve(negative(bytes)))) });
  const work = detector(Buffer.from('first')); await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(detector(Buffer.from('second')), { code: 'IMAGE_DETECTOR_OCR_BUSY' });
  pending[0](); await work;
  const controller = new AbortController(); controller.abort(new Error('fixture cancel'));
  await assert.rejects(async () => detector(Buffer.from('never-run'), { signal: controller.signal }), /fixture cancel/);
});

test('排队后才取消的OCR在真正执行前停止，不等到启动子进程，也不阻塞其他调用', async () => {
  let release; const calls = [];
  const detector = createNativeTextDetector({ run: async bytes => {
    calls.push(bytes.toString());
    if (bytes.toString() === 'first') await new Promise(resolve => { release = resolve; });
    return negative(bytes);
  } });
  const first = detector(Buffer.from('first'));
  await new Promise(resolve => setImmediate(resolve));
  const controller = new AbortController(), reason = new Error('original deadline ended');
  const cancelled = detector(Buffer.from('cancelled-in-queue'), { signal: controller.signal });
  const checked = assert.rejects(cancelled, actual => actual === reason);
  const other = detector(Buffer.from('another-operation'));
  controller.abort(reason); release();
  await first; await checked; await other;
  assert.deepEqual(calls, ['first', 'another-operation']);
});
