import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { createSharedNativeDetectionQueue } from './native-detection-queue.js';

export const NATIVE_TEXT_DETECTOR_VERSION = 'windows-media-ocr-v1-full-corners3x';
const nativeScript = fileURLToPath(new URL('./native-ocr-windows.ps1', import.meta.url));
const runFile = promisify(execFile);
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** Application callers may use null for "no cancellation". Node's child
 * process API requires that absent signal to be undefined, not null. Keep
 * real abort signals unchanged and never forward application credentials. */
export function nativeOcrProcessOptions({ signal, timeoutMs = 20000, environment = process.env } = {}) {
  return {
    env: Object.fromEntries(Object.entries(environment)
      .filter(([name]) => /^(?:PATH|SystemRoot|WINDIR|TEMP|TMP)$/iu.test(name))),
    windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8', signal: signal ?? undefined,
  };
}
function failure(reason, code = 'IMAGE_DETECTOR_OCR_UNAVAILABLE') {
  return Object.assign(new Error('本地图片文字检查不可用；未检查图片不会被当作无水印结果。'), {
    code, stage: 'local-image-text-inspection', reason, retryable: false,
  });
}

/** Inspection-only copies, never returned to the game or used to remove a
 * watermark. The actual originals remain unchanged. Enlarged corner scans
 * cover sparse AI marks that global edge ratios demonstrably missed. */
export async function buildOcrInspectionRegions(buffer) {
  const info = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).metadata();
  if (!info.width || !info.height || info.width > 10000 || info.height > 10000) throw failure('invalid_ocr_dimensions');
  const width = info.width; const height = info.height;
  const cornerWidth = Math.min(width, Math.max(192, Math.round(width * 0.35)));
  const cornerHeight = Math.min(height, Math.max(112, Math.round(height * 0.22)));
  const regions = [{ id: 'whole', left: 0, top: 0, width, height, scale: 1,
    buffer: await sharp(buffer).png().toBuffer() }];
  for (const [id, left, top] of [['top-left', 0, 0], ['top-right', width - cornerWidth, 0],
    ['bottom-left', 0, height - cornerHeight], ['bottom-right', width - cornerWidth, height - cornerHeight]]) {
    regions.push({ id, left, top, width: cornerWidth, height: cornerHeight, scale: 3,
      buffer: await sharp(buffer).extract({ left, top, width: cornerWidth, height: cornerHeight })
        .resize(cornerWidth * 3, cornerHeight * 3).png().toBuffer() });
  }
  return { width, height, regions };
}

function boundsOf(words, region) {
  if (!words.length) return null;
  return { x: region.left + Math.min(...words.map((word) => word.x)) / region.scale,
    y: region.top + Math.min(...words.map((word) => word.y)) / region.scale,
    width: (Math.max(...words.map((word) => word.x + word.width)) - Math.min(...words.map((word) => word.x))) / region.scale,
    height: (Math.max(...words.map((word) => word.y + word.height)) - Math.min(...words.map((word) => word.y))) / region.scale };
}
const normalizeMark = (text) => String(text).normalize('NFKC').replace(/[\s·•_:：\-]/gu, '').toLowerCase();
const knownMark = (text) => /(?:ai|aigc)(?:生成|generated)|generated(?:by|with)ai|智谱清言|(?:由|通过)人工智能生成/u.test(normalizeMark(text));

/** OCR recognizes text; it does not prove a physical sign is an overlay.
 * Only a known generation mark in an isolated peripheral label becomes an
 * overlay rejection. Other text remains sceneText for the joint/source gate. */
export function interpretNativeOcrResponse(raw, inspection, assetHash) {
  if (raw?.available !== true || raw.version !== 'windows-media-ocr-v1' || typeof raw.language !== 'string'
    || !raw.language || !Array.isArray(raw.results) || raw.results.length !== inspection.regions.length) throw failure('invalid_native_ocr_response');
  const lines = []; const seen = new Set();
  for (const result of raw.results) {
    const region = inspection.regions.find((entry) => entry.id === result?.id);
    if (!region || seen.has(result.id) || result.width !== region.width * region.scale
      || result.height !== region.height * region.scale || typeof result.text !== 'string'
      || !Array.isArray(result.lines)) throw failure('incomplete_native_ocr_scan');
    seen.add(result.id);
    for (const line of result.lines.slice(0, 200)) {
      if (typeof line?.text !== 'string' || !Array.isArray(line.words)
        || !line.words.every((word) => typeof word?.text === 'string'
          && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(word[key]) && word[key] >= 0))) throw failure('invalid_native_ocr_words');
      if (!line.text.trim()) continue;
      const bounds = boundsOf(line.words, region);
      if (!bounds) throw failure('native_ocr_text_without_position');
      const peripheral = bounds.y + bounds.height <= inspection.height * 0.23
        || bounds.y >= inspection.height * 0.77
        || bounds.x + bounds.width <= inspection.width * 0.15 || bounds.x >= inspection.width * 0.85;
      const watermark = knownMark(line.text) && peripheral && line.text.length <= 48;
      lines.push({ text: line.text.slice(0, 500), region: result.id, bounds,
        words: line.words.map((word) => ({ text: word.text,
          bounds: { x: region.left + word.x / region.scale, y: region.top + word.y / region.scale,
            width: word.width / region.scale, height: word.height / region.scale } })),
        classification: watermark ? 'known-generation-watermark' : 'scene-text-needs-semantic-review' });
    }
  }
  const watermarkLines = lines.filter((line) => line.classification === 'known-generation-watermark');
  return { version: NATIVE_TEXT_DETECTOR_VERSION, available: true, complete: true,
    assetHash, width: inspection.width, height: inspection.height, language: raw.language,
    scannedRegions: inspection.regions.map(({ id }) => id), lines,
    watermarkDetected: watermarkLines.length > 0, hasReadableText: lines.length > 0,
    watermarkLines, sceneText: lines.filter((line) => line.classification !== 'known-generation-watermark'),
    textAbsenceCertified: false, note: 'No OCR recognition is not proof of absolute text absence; joint pixel/semantic review remains required.' };
}

export async function runWindowsTextInspection(buffer, { signal, timeoutMs = 20000 } = {}) {
  if (process.platform !== 'win32') throw failure('windows_native_ocr_not_available');
  signal?.throwIfAborted?.();
  const inspection = await buildOcrInspectionRegions(buffer);
  signal?.throwIfAborted?.();
  const directory = await mkdtemp(path.join(tmpdir(), 'backrooms-ocr-')); const files = [];
  try {
    const regions = [];
    for (const region of inspection.regions) {
      signal?.throwIfAborted?.();
      const filename = path.join(directory, `${region.id}.png`); files.push(filename);
      await writeFile(filename, region.buffer); regions.push({ id: region.id, path: filename });
    }
    const manifest = path.join(directory, 'manifest.json'); files.push(manifest);
    await writeFile(manifest, JSON.stringify({ regions }));
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let stdout;
    try {
      signal?.throwIfAborted?.();
      ({ stdout } = await runFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', nativeScript, '-ManifestPath', manifest], nativeOcrProcessOptions({ signal, timeoutMs })));
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      throw failure(error.killed ? 'native_ocr_timeout' : 'native_ocr_process_unavailable',
        error.killed ? 'IMAGE_DETECTOR_OCR_TIMEOUT' : 'IMAGE_DETECTOR_OCR_UNAVAILABLE');
    }
    let raw;
    try { raw = JSON.parse(stdout.replace(/^\uFEFF/u, '').trim()); } catch { throw failure('invalid_native_ocr_json'); }
    return interpretNativeOcrResponse(raw, inspection, sha(buffer));
  } finally {
    // Exact files created above, no recursive delete and no broad directory.
    await Promise.all(files.map((filename) => unlink(filename).catch(() => {})));
    await rmdir(directory).catch(() => {});
  }
}

export function createNativeTextDetector({ run = runWindowsTextInspection, capacity = 128, maxPending = 12 } = {}) {
  return createSharedNativeDetectionQueue({ run, capacity, maxPending,
    keyOf: buffer => `${NATIVE_TEXT_DETECTOR_VERSION}:${sha(buffer)}`,
    busyError: () => failure('native_ocr_queue_full', 'IMAGE_DETECTOR_OCR_BUSY'),
    validate: (value, buffer) => {
      if (value?.available !== true || value.complete !== true || value.assetHash !== sha(buffer)
        || typeof value.watermarkDetected !== 'boolean' || !Array.isArray(value.sceneText)) throw failure('invalid_cached_ocr_result');
    } });
}
export const detectImageText = createNativeTextDetector();
