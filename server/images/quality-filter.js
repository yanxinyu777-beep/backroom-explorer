/**
 * Deterministic image quality checks.
 *
 * PNG, JPEG and WebP all receive real local pixel analysis. The in-file PNG
 * decoder keeps deterministic test coverage; the free local sharp decoder covers
 * JPEG, WebP and uncommon PNG layouts. No paid or remote vision service is used.
 */

import zlib from 'node:zlib';
import { inspectNeutralSurface } from './surface-detail-color.js';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { evaluateImageSemantics } from './semantic-gate.js';
import { detectPeople } from './person-detector.js';
import { detectImageText } from './native-text-detector.js';
import { assessGenerationLabelPolicy, buildGenerationLabelEvidence } from './generation-label-policy.js';
import { pixelQualityHoldStore, pixelQualityHoldIssues } from './pixel-quality-holds.js';
import { inspectPixelPresenceAmendments, canCompletePendingPresenceReview, pendingPresenceReviewError } from './scene-visual-review.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DEFAULT_DUPLICATE_DISTANCE = 5;

export async function checkImageQuality(imageBuffer, options = {}) {
  const {
    minWidth = 512,
    minHeight = 288,
    checkText = true,
    checkDuplicates = false,
    existingHashes = [],
    duplicateDistance = DEFAULT_DUPLICATE_DISTANCE,
    visualBible = null,
    visualSpec = null,
    semanticReview = 'local',
    personDetector = detectPeople,
    personPolicy = 'forbid',
    textDetector = detectImageText,
    signal = undefined,
    qualityHoldStore = pixelQualityHoldStore,
    presenceInspector = inspectPixelPresenceAmendments,
  } = options;

  signal?.throwIfAborted?.();
  const held = Buffer.isBuffer(imageBuffer) && imageBuffer.length ? await qualityHoldStore.read(imageBuffer) : null;
  signal?.throwIfAborted?.();
  if (held) return { valid: false, score: 0, issues: pixelQualityHoldIssues(held),
    metrics: { assetHash: held.assetHash, independentlyHeld: true } };

  if (personPolicy !== 'forbid') {
    throw Object.assign(new Error('IMAGE_PERSON_POLICY_UNSUPPORTED'), {
      code: 'IMAGE_PERSON_POLICY_UNSUPPORTED', retryable: false,
    });
  }

  let pendingPresenceReview = false;
  if (Buffer.isBuffer(imageBuffer) && imageBuffer.length && typeof visualSpec?.evidenceText === 'string' && visualSpec.evidenceText.trim()) {
    const presence = await presenceInspector([imageBuffer], visualSpec.evidenceText);
    signal?.throwIfAborted?.();
    if (presence.pendingPresenceReview && !presence.knownSourceConflict) {
      // Keep original candidates for their already-budgeted joint review.
      // Unknown object identity is not a reason to throw away good pixels and
      // generate again. Closed/no-owner ledgers remain stopped, never reset.
      if (semanticReview !== 'joint' || !canCompletePendingPresenceReview()) throw pendingPresenceReviewError(presence);
      pendingPresenceReview = true;
    } else if (!presence.valid) return { valid: false, score: 0, issues: presence.images[0].issues,
      metrics: { assetHash: crypto.createHash('sha256').update(imageBuffer).digest('hex'),
        knownSourceConflict: true, semanticReviewRequired: true } };
  }

  const issues = [];
  const metrics = pendingPresenceReview ? { pendingPresenceReview: true, semanticReviewRequired: true } : {};
  let score = 100;

  let imageInfo;
  try {
    imageInfo = getImageInfo(imageBuffer);
    metrics.width = imageInfo.width;
    metrics.height = imageInfo.height;
    metrics.format = imageInfo.format;
  } catch {
    return {
      valid: false,
      score: 0,
      issues: ['图片无法解码'],
      metrics,
    };
  }

  if (imageInfo.width < minWidth || imageInfo.height < minHeight) {
    issues.push(`分辨率过低：${imageInfo.width}x${imageInfo.height}`);
    score -= 30;
  }

  let pixelImage = null;
  try {
    pixelImage = await decodePixels(imageBuffer, imageInfo);
  } catch {
    signal?.throwIfAborted?.();
    return {
      valid: false,
      score: 0,
      issues: ['图片像素数据无法解码'],
      metrics: {
        ...metrics,
        pixelAnalysisAvailable: false,
      },
    };
  }
  signal?.throwIfAborted?.();
  metrics.pixelAnalysisAvailable = Boolean(pixelImage);

  if (pixelImage) {
    const dominantColor = computeDominantColor(pixelImage);
    const differenceHash = computeDifferenceHash(pixelImage);
    metrics.dominantColor = dominantColor.hex;
    metrics.dominantRgb = dominantColor.rgb;
    metrics.perceptualHash = differenceHash;

    const surface=visualSpec?.shot===1 ? inspectNeutralSurface(pixelImage,visualSpec.surfaceDetail) : null;
    if(surface) metrics.surfaceDetailColor=surface;
    if(surface?.contradiction) {
      // Proven local failure, not an approval on the strength of colour.
      // Inspect a replacement for this slot only before any vision requests.
      return {valid:false,score:0,issues:['surface_detail_palette_conflict'],metrics};
    }

    if (checkText) {
      // Sparse corner AI marks reproduced three false negatives. Edge ratios
      // are only a diagnostic, never evidence of no readable text/watermark.
      metrics.edgeOverlaySuspicion = detectTextLikeOverlay(pixelImage);
      const inspection = await textDetector(imageBuffer, { signal, width: imageInfo.width, height: imageInfo.height });
      signal?.throwIfAborted?.();
      if (inspection?.available !== true || inspection.complete !== true || typeof inspection.version !== 'string'
        || inspection.assetHash !== crypto.createHash('sha256').update(imageBuffer).digest('hex')
        || inspection.width !== imageInfo.width || inspection.height !== imageInfo.height
        || typeof inspection.watermarkDetected !== 'boolean' || typeof inspection.hasReadableText !== 'boolean'
        || !Array.isArray(inspection.sceneText) || !Array.isArray(inspection.scannedRegions)
        || !['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right'].every((region) => inspection.scannedRegions.includes(region))) {
        throw Object.assign(new Error('本地图片文字检查没有完整有效结果，不能将未检查图当作无水印图。'), {
          code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE', reason: 'incomplete_text_inspection', retryable: false,
        });
      }
      metrics.textInspection = inspection;
      metrics.watermarkDetected = inspection.watermarkDetected;
      metrics.hasReadableText = inspection.hasReadableText;
      const overlay = assessGenerationLabelPolicy(inspection);
      if (!overlay.inspectionComplete) {
        throw Object.assign(new Error('本地图片文字检测记录不完整，不能用重复生图代替完成检测。'), {
          code: 'IMAGE_DETECTOR_OCR_UNAVAILABLE', reason: 'invalid_native_overlay_evidence', retryable: false,
        });
      }
      metrics.generationLabelPolicy = overlay.policyVersion;
      metrics.retainedAIAnnotations = overlay.retainedAIAnnotations;
      metrics.pendingNativeDisagreements = overlay.pendingNativeDisagreements;
      metrics.generationLabelEvidence = buildGenerationLabelEvidence(inspection);
      // Backward-compatible hasText means the legacy overlay rejection, not
      // "no letters exist". Scene signage stays explicit for semantic review.
      metrics.hasText = overlay.overlayRejected;
      metrics.textAbsenceCertified = false;
      metrics.semanticReviewRequired = true;
      if (overlay.overlayRejected) {
        issues.push('检测到生成标记或覆盖水印');
        score -= 25;
      }
      if (overlay.pendingNativeDisagreements.length && semanticReview !== 'joint') {
        issues.push('图片文字识别有原像素分歧，必须完成联合复核，不能仅凭本地检测批准');
        score -= 25;
      }
    }

    if (checkDuplicates && existingHashes.length > 0) {
      const nearestDistance = existingHashes.reduce(
        (nearest, existingHash) => Math.min(nearest, hammingDistance(differenceHash, existingHash)),
        Infinity,
      );
      metrics.nearestHashDistance = nearestDistance;
      if (nearestDistance <= duplicateDistance) {
        issues.push('与已有图片高度重复');
        score -= 40;
      }
    }

    const palette = visualBible?.palette ?? visualSpec?.palette;
    if (Array.isArray(palette) && palette.length > 0) {
      const colorMatch = checkColorMatch(dominantColor.rgb, palette);
      metrics.colorMatch = colorMatch;
      if (colorMatch !== null && colorMatch < 0.35) {
        issues.push('主色调与层级视觉规范偏差较大');
        score -= 15;
      }
    }
  } else if (checkText) {
    metrics.hasText = null;
  }

  if (visualSpec) {
    const evidenceText = String(visualSpec.evidenceText ?? '').trim();
    metrics.visualEvidenceDigest = String(visualSpec.evidenceDigest ?? '');
    metrics.visualEvidencePresent = evidenceText.length > 0;
    if (!evidenceText) {
      issues.push('视觉规范缺少来源证据');
      score -= 40;
    }

    if (visualSpec.semanticContract) {
      const semantic = evaluateImageSemantics(pixelImage, visualSpec.semanticContract);
      metrics.semantic = semantic.metrics;
      metrics.semanticContractVersion = visualSpec.semanticContract.version ?? '';
      metrics.semanticContractDigest = visualSpec.semanticContract.digest ?? '';
      metrics.finalTextDigest = visualSpec.semanticContract.finalTextDigest ?? '';
      metrics.finalTextFingerprint = visualSpec.semanticContract.finalTextFingerprint ?? '';
      metrics.visualFactsDigest = visualSpec.semanticContract.visualFactsDigest ?? '';
      // Brown panels and tall machines are not people. The pixel silhouette
      // is diagnostic only; actual person rejection requires the local model.
      const semanticFailures = semantic.issues.filter((issue) => issue !== 'unauthorized_person_or_entity');
      metrics.semanticPrecheckIssues = semanticFailures;
      // Pixel colour/edge ratios cannot identify tile or object identity.
      // In the joint-review pipeline these are hypotheses for the vision
      // gate, never a certificate. Resolution/overlays/people remain hard.
      metrics.semanticReviewRequired = semanticReview === 'joint' || checkText;
      if (semanticFailures.length && semanticReview !== 'joint') {
        for (const issue of semanticFailures) {
          issues.push(`图片语义不符：${issue}`);
        }
        score -= Math.max(35, semanticFailures.length * 35);
      }
    }
  }

  // No semanticContract (e.g. a source original or an isolated render sample)
  // is not permission to omit the actual person detector. Existing cheap
  // checks can reject first, but every locally valid image must be checked.
  // Entity/figure evidence, a corner AI label and checkText:false do not relax
  // this gate; unavailable is an error, not an empty people[] certificate.
  metrics.personPolicy = personPolicy;
  metrics.personDetectionState = 'not-run-already-rejected';
  if (issues.length === 0) {
    signal?.throwIfAborted?.();
    const detection = await personDetector(imageBuffer, { signal });
    signal?.throwIfAborted?.();
    if (!Array.isArray(detection?.people)) {
      throw Object.assign(new Error('IMAGE_DETECTOR_UNAVAILABLE'), {
        code: 'IMAGE_DETECTOR_UNAVAILABLE', retryable: false,
      });
    }
    metrics.personDetection = detection;
    metrics.personDetectionState = 'checked';
    metrics.personDetectionAssetHash = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    if (detection.people.length > 0) {
      issues.push('图片语义不符：unauthorized_person_detected');
      score -= 100;
    }
  }

  return {
    valid: issues.length === 0,
    score: Math.max(0, score),
    issues,
    metrics,
  };
}

function getImageInfo(imageBuffer) {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length < 24) {
    throw new Error('invalid_image');
  }
  const type = detectImageType(imageBuffer);
  if (type === 'png') return parsePngInfo(imageBuffer);
  if (type === 'jpeg') return parseJpegInfo(imageBuffer);
  if (type === 'webp') return parseWebpInfo(imageBuffer);
  throw new Error('unsupported_image');
}

function detectImageType(buffer) {
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpeg';
  if (
    buffer.length >= 16
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP'
  ) return 'webp';
  return 'unknown';
}

function parsePngInfo(buffer) {
  if (buffer.length < 33 || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('invalid_png');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height) throw new Error('invalid_png_dimensions');
  return {
    width,
    height,
    format: 'png',
    bitDepth: buffer[24],
    colorType: buffer[25],
    interlace: buffer[28],
  };
}

function parseJpegInfo(buffer) {
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = buffer.readUInt16BE(offset + 5);
      const width = buffer.readUInt16BE(offset + 7);
      if (!width || !height) throw new Error('invalid_jpeg_dimensions');
      return { width, height, format: 'jpeg' };
    }
    offset += 2 + segmentLength;
  }
  throw new Error('invalid_jpeg');
}

function parseWebpInfo(buffer) {
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buffer.length >= 30) {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
      format: 'webp',
    };
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      format: 'webp',
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
      format: 'webp',
    };
  }
  throw new Error('invalid_webp');
}

async function decodePixels(buffer, imageInfo) {
  if (imageInfo.format === 'png') {
    try {
      return decodePngPixels(buffer, imageInfo);
    } catch {
      // Interlaced or uncommon PNG layouts fall through to the same free local
      // decoder used for JPEG/WebP, so every accepted format receives pixels.
    }
  }
  const decoded = await sharp(buffer, { failOn: 'error' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (!decoded?.info?.width || !decoded?.info?.height || decoded.info.channels !== 4) {
    throw new Error('unsupported_decoded_pixels');
  }
  return {
    width: decoded.info.width,
    height: decoded.info.height,
    data: decoded.data,
  };
}

function decodePngPixels(buffer, imageInfo) {
  const { width, height, bitDepth, colorType, interlace } = imageInfo;
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error('unsupported_png_layout');
  }
  const channelsByType = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);
  const channels = channelsByType.get(colorType);
  if (!channels) throw new Error('unsupported_png_color_type');

  const idat = [];
  let palette = null;
  let transparency = null;
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buffer.length) throw new Error('invalid_png_chunk');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IDAT') idat.push(data);
    if (type === 'PLTE') palette = data;
    if (type === 'tRNS') transparency = data;
    offset = end;
    if (type === 'IEND') break;
  }
  if (idat.length === 0) throw new Error('missing_png_data');

  const packed = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (packed.length < height * (stride + 1)) throw new Error('truncated_png_data');
  const raw = Buffer.alloc(stride * height);
  let sourceOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = packed[sourceOffset];
    sourceOffset += 1;
    const rowOffset = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = packed[sourceOffset + x];
      const left = x >= channels ? raw[rowOffset + x - channels] : 0;
      const up = y > 0 ? raw[rowOffset - stride + x] : 0;
      const upperLeft = y > 0 && x >= channels ? raw[rowOffset - stride + x - channels] : 0;
      raw[rowOffset + x] = unfilterByte(filter, value, left, up, upperLeft);
    }
    sourceOffset += stride;
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, out = 0; i < raw.length; i += channels, out += 4) {
    if (colorType === 0) {
      rgba[out] = raw[i];
      rgba[out + 1] = raw[i];
      rgba[out + 2] = raw[i];
      rgba[out + 3] = 255;
    } else if (colorType === 2) {
      rgba[out] = raw[i];
      rgba[out + 1] = raw[i + 1];
      rgba[out + 2] = raw[i + 2];
      rgba[out + 3] = 255;
    } else if (colorType === 3) {
      const index = raw[i];
      rgba[out] = palette?.[index * 3] ?? 0;
      rgba[out + 1] = palette?.[index * 3 + 1] ?? 0;
      rgba[out + 2] = palette?.[index * 3 + 2] ?? 0;
      rgba[out + 3] = transparency?.[index] ?? 255;
    } else if (colorType === 4) {
      rgba[out] = raw[i];
      rgba[out + 1] = raw[i];
      rgba[out + 2] = raw[i];
      rgba[out + 3] = raw[i + 1];
    } else {
      rgba[out] = raw[i];
      rgba[out + 1] = raw[i + 1];
      rgba[out + 2] = raw[i + 2];
      rgba[out + 3] = raw[i + 3];
    }
  }
  return { width, height, data: rgba };
}

function unfilterByte(filter, value, left, up, upperLeft) {
  if (filter === 0) return value;
  if (filter === 1) return (value + left) & 0xff;
  if (filter === 2) return (value + up) & 0xff;
  if (filter === 3) return (value + Math.floor((left + up) / 2)) & 0xff;
  if (filter === 4) return (value + paeth(left, up, upperLeft)) & 0xff;
  throw new Error('invalid_png_filter');
}

function paeth(left, up, upperLeft) {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const cornerDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= cornerDistance) return left;
  if (upDistance <= cornerDistance) return up;
  return upperLeft;
}

function pixelAt(image, x, y) {
  const clampedX = Math.max(0, Math.min(image.width - 1, x));
  const clampedY = Math.max(0, Math.min(image.height - 1, y));
  const offset = (clampedY * image.width + clampedX) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

function luminance(rgb) {
  return Math.round((rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000);
}

function computeDifferenceHash(image) {
  let bits = '';
  for (let y = 0; y < 8; y += 1) {
    const sampleY = Math.floor(((y + 0.5) * image.height) / 8);
    for (let x = 0; x < 8; x += 1) {
      const leftX = Math.floor(((x + 0.5) * image.width) / 9);
      const rightX = Math.floor(((x + 1.5) * image.width) / 9);
      bits += luminance(pixelAt(image, leftX, sampleY)) > luminance(pixelAt(image, rightX, sampleY))
        ? '1'
        : '0';
    }
  }
  return BigInt(`0b${bits}`).toString(16).padStart(16, '0');
}

function computeDominantColor(image) {
  const buckets = new Map();
  const pixelCount = image.width * image.height;
  const step = Math.max(1, Math.floor(pixelCount / 8192));
  for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex += step) {
    const offset = pixelIndex * 4;
    if (image.data[offset + 3] < 128) continue;
    const r = image.data[offset];
    const g = image.data[offset + 1];
    const b = image.data[offset + 2];
    const key = `${r >> 5}:${g >> 5}:${b >> 5}`;
    const current = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    current.count += 1;
    current.r += r;
    current.g += g;
    current.b += b;
    buckets.set(key, current);
  }
  const dominant = [...buckets.values()].sort((a, b) => b.count - a.count)[0]
    ?? { count: 1, r: 0, g: 0, b: 0 };
  const rgb = [
    Math.round(dominant.r / dominant.count),
    Math.round(dominant.g / dominant.count),
    Math.round(dominant.b / dominant.count),
  ];
  return {
    rgb,
    hex: `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`,
  };
}

function detectTextLikeOverlay(image) {
  // Deterministic high-contrast edge density in common overlay bands. This is
  // deliberately reported as "text-like", not as OCR.
  const bands = [
    [0, Math.max(1, Math.floor(image.height * 0.18))],
    [Math.floor(image.height * 0.78), image.height],
  ];
  let edgeCount = 0;
  let samples = 0;
  for (const [startY, endY] of bands) {
    const yStep = Math.max(1, Math.floor((endY - startY) / 32));
    const xStep = Math.max(1, Math.floor(image.width / 96));
    for (let y = startY; y < endY; y += yStep) {
      for (let x = xStep; x < image.width; x += xStep) {
        const delta = Math.abs(luminance(pixelAt(image, x, y)) - luminance(pixelAt(image, x - xStep, y)));
        if (delta > 100) edgeCount += 1;
        samples += 1;
      }
    }
  }
  return samples > 0 && edgeCount / samples > 0.42;
}

const NAMED_COLORS = new Map([
  ['黑', [18, 18, 18]],
  ['白', [235, 235, 235]],
  ['灰', [128, 128, 128]],
  ['红', [165, 55, 45]],
  ['橙', [205, 125, 45]],
  ['黄', [190, 170, 75]],
  ['绿', [70, 115, 75]],
  ['蓝', [65, 95, 145]],
  ['棕', [115, 80, 55]],
  ['紫', [105, 75, 125]],
]);

function parsePaletteColor(value) {
  if (Array.isArray(value) && value.length >= 3) return value.slice(0, 3).map(Number);
  const text = String(value ?? '').trim();
  const hex = text.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    return [
      Number.parseInt(hex[1].slice(0, 2), 16),
      Number.parseInt(hex[1].slice(2, 4), 16),
      Number.parseInt(hex[1].slice(4, 6), 16),
    ];
  }
  for (const [name, rgb] of NAMED_COLORS) {
    if (text.includes(name)) return rgb;
  }
  return null;
}

function checkColorMatch(dominantRgb, palette) {
  const colors = palette.map(parsePaletteColor).filter(Boolean);
  if (colors.length === 0) return null;
  const distance = Math.min(...colors.map((rgb) => Math.sqrt(
    ((dominantRgb[0] - rgb[0]) ** 2)
    + ((dominantRgb[1] - rgb[1]) ** 2)
    + ((dominantRgb[2] - rgb[2]) ** 2),
  )));
  return Math.max(0, 1 - distance / Math.sqrt(3 * (255 ** 2)));
}

export function hammingDistance(hash1, hash2) {
  if (!/^[0-9a-f]+$/i.test(hash1) || hash1.length !== hash2.length) return Infinity;
  let xor = BigInt(`0x${hash1}`) ^ BigInt(`0x${hash2}`);
  let distance = 0;
  while (xor > 0n) {
    distance += Number(xor & 1n);
    xor >>= 1n;
  }
  return distance;
}

export async function checkImagesQuality(imageBuffers, options = {}) {
  const results = [];
  const hashes = [];
  for (const buffer of imageBuffers) {
    const result = await checkImageQuality(buffer, {
      ...options,
      checkDuplicates: options.checkDuplicates !== false,
      existingHashes: hashes,
    });
    results.push(result);
    if (result.metrics.perceptualHash) hashes.push(result.metrics.perceptualHash);
  }
  return results;
}

export async function selectBestImage(candidates, options = {}) {
  if (candidates.length === 0) return null;
  const results = await Promise.all(candidates.map(async (candidate) => ({
    candidate,
    quality: await checkImageQuality(candidate.buffer, options),
  })));
  results.sort((a, b) => b.quality.score - a.quality.score);
  return results[0]?.candidate ?? null;
}
