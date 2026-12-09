import crypto from 'node:crypto';
import { NATIVE_TEXT_DETECTOR_VERSION } from './native-text-detector.js';

export const GENERATION_LABEL_POLICY_VERSION = 'original-small-corner-ai-label-v1';
export const GENERATION_LABEL_LIMITS = Object.freeze({ cornerWidthRatio: 0.20, cornerHeightRatio: 0.12,
  maxWidthRatio: 0.18, maxHeightRatio: 0.05, maxAreaRatio: 0.006,
  maxCombinedAreaRatio: 0.012, maxPhysicalLabels: 4 });
const REGIONS = Object.freeze(['whole', 'top-left', 'top-right', 'bottom-left', 'bottom-right']);
const SHA256 = /^[a-f0-9]{64}$/u;
const MARK = 'known-generation-watermark';
const SCENE_TEXT = 'scene-text-needs-semantic-review';
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const normalizedOcrText = (text) => typeof text === 'string'
  ? text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '';
const failure = () => Object.assign(new Error('IMAGE_REVIEW_LABEL_EVIDENCE_INVALID'), {
  code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID', retryable: false,
});

/** Exact attribution only, not a substring match. Brand text, punctuation,
 * zero-width control characters and AIGC/vendor labels cannot acquire this exception. */
function canonicalText(value) {
  if (typeof value !== 'string' || value.length > 500) return null;
  const text = normalizedOcrText(value);
  return text === 'ai生成' ? 'AI生成' : text === 'aigenerated' ? 'AI generated' : null;
}
function dimensionsValid(width, height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    && width <= 10000 && height <= 10000 && width * height <= 40_000_000;
}
function scansValid(regions) {
  return Array.isArray(regions) && regions.length === REGIONS.length && new Set(regions).size === REGIONS.length
    && REGIONS.every((region) => regions.includes(region));
}
function boundsOf(value, width, height) {
  if (!value || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(value[key]))
    || value.x < 0 || value.y < 0 || value.width <= 0 || value.height <= 0
    || value.x + value.width > width || value.y + value.height > height) return null;
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}
function cornerOf(bounds, width, height) {
  const left = bounds.x + bounds.width <= width * GENERATION_LABEL_LIMITS.cornerWidthRatio;
  const right = bounds.x >= width * (1 - GENERATION_LABEL_LIMITS.cornerWidthRatio);
  const top = bounds.y + bounds.height <= height * GENERATION_LABEL_LIMITS.cornerHeightRatio;
  const bottom = bounds.y >= height * (1 - GENERATION_LABEL_LIMITS.cornerHeightRatio);
  return (left || right) && (top || bottom) ? `${top ? 'top' : 'bottom'}-${left ? 'left' : 'right'}` : null;
}
function labelOf(line, width, height) {
  const text = canonicalText(line?.text);
  if (!text) return { reason: 'not-pure-ai-attribution' };
  const bounds = boundsOf(line.bounds, width, height);
  if (!bounds) return { reason: 'missing-or-invalid-original-bounds' };
  const corner = cornerOf(bounds, width, height);
  if (!corner) return { reason: 'not-in-small-corner' };
  if (bounds.width > width * GENERATION_LABEL_LIMITS.maxWidthRatio
    || bounds.height > height * GENERATION_LABEL_LIMITS.maxHeightRatio
    || bounds.width * bounds.height > width * height * GENERATION_LABEL_LIMITS.maxAreaRatio) {
    return { reason: 'ai-attribution-too-large' };
  }
  return { label: { text, bounds, corner } };
}
function lineKey(line) {
  return JSON.stringify([line?.text, line?.region, line?.classification,
    line?.bounds?.x, line?.bounds?.y, line?.bounds?.width, line?.bounds?.height,
    Array.isArray(line?.words) ? line.words.map(word => [word?.text,
      word?.bounds?.x, word?.bounds?.y, word?.bounds?.width, word?.bounds?.height]) : null]);
}
function counts(lines) {
  const result = new Map();
  for (const line of lines) { const key = lineKey(line); result.set(key, (result.get(key) ?? 0) + 1); }
  return result;
}
function sameLines(first, second) {
  if (first.length !== second.length) return false;
  const a = counts(first); const b = counts(second);
  return a.size === b.size && [...a].every(([key, count]) => b.get(key) === count);
}
function validRegionBounds(line, width, height) {
  const bounds = boundsOf(line?.bounds, width, height);
  if (!bounds || !REGIONS.includes(line.region)) return false;
  if (line.region === 'whole') return true;
  const regionWidth = Math.min(width, Math.max(192, Math.round(width * 0.35)));
  const regionHeight = Math.min(height, Math.max(112, Math.round(height * 0.22)));
  const left = line.region.endsWith('right') ? width - regionWidth : 0;
  const top = line.region.startsWith('bottom') ? height - regionHeight : 0;
  return bounds.x >= left && bounds.y >= top && bounds.x + bounds.width <= left + regionWidth
    && bounds.y + bounds.height <= top + regionHeight;
}
function inspectionProblem(inspection) {
  if (inspection?.available !== true || inspection.complete !== true
    || inspection.version !== NATIVE_TEXT_DETECTOR_VERSION || !SHA256.test(inspection.assetHash ?? '')
    || !dimensionsValid(inspection.width, inspection.height) || !scansValid(inspection.scannedRegions)
    || typeof inspection.watermarkDetected !== 'boolean' || typeof inspection.hasReadableText !== 'boolean'
    || !Array.isArray(inspection.lines) || !Array.isArray(inspection.watermarkLines) || !Array.isArray(inspection.sceneText)
    || [inspection.lines, inspection.watermarkLines, inspection.sceneText].some((lines) => lines.length > 1000)) {
    return 'incomplete-original-text-inspection';
  }
  if (inspection.lines.some((line) => typeof line?.text !== 'string' || !line.text.trim() || line.text.length > 500
    || ![MARK, SCENE_TEXT].includes(line.classification) || !validRegionBounds(line, inspection.width, inspection.height))) {
    return 'invalid-original-text-position';
  }
  if (inspection.watermarkDetected !== (inspection.watermarkLines.length > 0)
    || inspection.hasReadableText !== (inspection.lines.length > 0)
    || !sameLines(inspection.watermarkLines, inspection.lines.filter((line) => line.classification === MARK))
    || !sameLines(inspection.sceneText, inspection.lines.filter((line) => line.classification === SCENE_TEXT))) {
    return 'inconsistent-original-text-inspection';
  }
  return null;
}
function rejection(line, reason) {
  return { text: typeof line?.text === 'string' ? line.text.slice(0, 500) : '',
    bounds: line?.bounds ? { x: line.bounds.x, y: line.bounds.y, width: line.bounds.width, height: line.bounds.height } : null, reason };
}
function noisyWholeAttributionDisagreement(line, lines, width, height) {
  // Two actual native views disagree over one capsule-edge-like prefix.
  // This is NOT punctuation normalization or permission for an extra mark.
  // Only an independent enlarged scan of the same small original corner
  // with the ENTIRE pure AI text can defer this exact ambiguous reading to
  // the mandatory pixel reviewer. One noisy scan alone remains rejected.
  const normalized = normalizedOcrText(line?.text);
  if (line?.region !== 'whole' || !/^[《,]ai生成$/u.test(normalized)) return null;
  const bounds = boundsOf(line.bounds, width, height); const corner = bounds && cornerOf(bounds, width, height);
  if (!corner || bounds.width > width * 0.18 || bounds.height > height * 0.05
    || bounds.width * bounds.height > width * height * 0.0065) return null;
  const support = lines.find((other) => other.region === corner && canonicalText(other.text) === 'AI生成'
    && labelOf(other, width, height).label && overlap(bounds, other.bounds) >= 0.65
    && Math.abs(bounds.y - other.bounds.y) <= height * 0.012
    && bounds.x <= other.bounds.x && other.bounds.x - bounds.x <= width * 0.04
    && Math.abs(bounds.x + bounds.width - other.bounds.x - other.bounds.width) <= width * 0.012);
  return support ? { text: line.text, bounds: { ...bounds }, region: line.region, status: 'requires-pixel-confirmation' } : null;
}
function nativeEdgeMark(text) {
  const value = normalizedOcrText(text);
  if (/^[《,']ai生成$/u.test(value)) return { side: 'left', text: value[0] };
  if (value === 'ai生成。') return { side: 'right', text: '。' };
  return null;
}
function nativeOcrMarkDoesNotOverlap(bounds, mark, side) {
  return side === 'left' ? bounds.x + 0.000001 >= mark.x + mark.width
    : bounds.x + bounds.width <= mark.x + 0.000001;
}
/** Review needs the possibly extra token at its own original-pixel bounds,
 * not the allowed AI glyphs on the opposite edge of the same OCR line. */
export function generationLabelDisagreementCue(item) {
  const edge = nativeEdgeMark(item?.text);
  const mark = edge && item.nativeWordEvidence?.[edge.side === 'left' ? 0 : item.nativeWordEvidence.length - 1];
  return { text: mark?.text ?? item.text, bounds: mark?.bounds ?? item.bounds, region: item.region };
}
function wordBoundAttributionDisagreement(line, width, height) {
  const edge = nativeEdgeMark(line?.text); const parent = boundsOf(line?.bounds, width, height);
  if (!edge || !parent || !Array.isArray(line.words)
    || line.words.length < 2 || line.words.length > 8 || line.region !== cornerOf(parent, width, height)) return null;
  if (parent.width > width * 0.18 || parent.height > height * 0.05
    || parent.width * parent.height > width * height * 0.0065) return null;
  const words = line.words;
  const mark = edge.side === 'left' ? words[0] : words.at(-1);
  const glyphs = edge.side === 'left' ? words.slice(1) : words.slice(0, -1);
  if (normalizedOcrText(mark?.text) !== edge.text
    || normalizedOcrText(glyphs.map((word) => word?.text).join('')) !== 'ai生成') return null;
  if (words.some((word) => {
    const bounds = boundsOf(word?.bounds, width, height);
    return !bounds || bounds.x < parent.x || bounds.y < parent.y
      || bounds.x + bounds.width > parent.x + parent.width + 0.000001
      || bounds.y + bounds.height > parent.y + parent.height + 0.000001;
  })) return null;
  const left = Math.min(...glyphs.map((word) => word.bounds.x));
  const top = Math.min(...glyphs.map((word) => word.bounds.y));
  const bounds = { x: left, y: top, width: Math.max(...glyphs.map((word) => word.bounds.x + word.bounds.width)) - left,
    height: Math.max(...glyphs.map((word) => word.bounds.y + word.bounds.height)) - top };
  const label = labelOf({ text: 'AI生成', bounds }, width, height).label;
  if (!label || !nativeOcrMarkDoesNotOverlap(bounds, mark.bounds, edge.side)) return null;
  if (edge.text === '。' || edge.text === "'") {
    // Both failed C-945 originals have a separately located tiny, adjacent
    // mark. A detached dot, an oversized mark or mixed OCR is not equivalent.
    const gap = edge.side === 'left' ? bounds.x - mark.bounds.x - mark.bounds.width
      : mark.bounds.x - bounds.x - bounds.width;
    const verticalOverlap = Math.min(bounds.y + bounds.height, mark.bounds.y + mark.bounds.height)
      - Math.max(bounds.y, mark.bounds.y);
    if (mark.bounds.width > width * 0.026 || mark.bounds.height > height * 0.026
      || gap > width * 0.025 || verticalOverlap < Math.min(bounds.height, mark.bounds.height) * 0.5) return null;
  } else if (bounds.x - mark.bounds.x > width * 0.04) return null;
  return { label, disagreement: { text: line.text, bounds: { ...parent }, region: line.region,
    status: 'requires-pixel-confirmation', nativeWordEvidence: words.map((word) => ({ text: word.text, bounds: { ...word.bounds } })) },
  mark, side: edge.side };
}
function overlap(first, second) {
  const x = Math.max(0, Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x));
  const y = Math.max(0, Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y));
  const intersection = x * y;
  return intersection / (first.width * first.height + second.width * second.height - intersection);
}
function mergeLabels(labels, width, height) {
  const result = [];
  for (const label of labels) {
    const existing = result.find((item) => item.text === label.text && item.corner === label.corner
      && overlap(item.bounds, label.bounds) >= 0.75);
    if (!existing) { result.push({ ...label, bounds: { ...label.bounds } }); continue; }
    const x = Math.min(existing.bounds.x, label.bounds.x); const y = Math.min(existing.bounds.y, label.bounds.y);
    existing.bounds = { x, y,
      width: Math.max(existing.bounds.x + existing.bounds.width, label.bounds.x + label.bounds.width) - x,
      height: Math.max(existing.bounds.y + existing.bounds.height, label.bounds.y + label.bounds.height) - y };
  }
  const tooMuch = result.length > GENERATION_LABEL_LIMITS.maxPhysicalLabels
    || result.reduce((sum, label) => sum + label.bounds.width * label.bounds.height, 0)
      > width * height * GENERATION_LABEL_LIMITS.maxCombinedAreaRatio;
  return { labels: result, tooMuch };
}
const knownUnapprovedText = (text) => /https?:\/\/|www\.|\b(?:copyright|watermark|logo)\b|[©®™]|智谱清言|(?:署名|摄影|作者|版权)\s*[:：]|(?:image|photo|art|design)\s+by\b/iu.test(text);

/** The sole exception is a physically small, pure generation attribution in
 * a corner of these fully inspected original pixels. This does not assert
 * no other writing, no people, same-scene geometry or final scene approval. */
export function assessGenerationLabelPolicy(inspection) {
  const problem = inspectionProblem(inspection);
  const result = { policyVersion: GENERATION_LABEL_POLICY_VERSION, inspectionComplete: !problem,
    retainedAIAnnotations: [], rejectedKnownOverlays: [], pendingNativeDisagreements: [], overlayRejected: false };
  if (problem) {
    result.rejectedKnownOverlays.push(rejection(null, problem)); result.overlayRejected = true; return result;
  }
  const candidates = [];
  for (const line of inspection.watermarkLines) {
    const assessed = labelOf(line, inspection.width, inspection.height);
    if (assessed.label) candidates.push(assessed.label);
    else {
      const wordBound = wordBoundAttributionDisagreement(line, inspection.width, inspection.height);
      if (wordBound) {
        candidates.push(wordBound.label); result.pendingNativeDisagreements.push(wordBound.disagreement); continue;
      }
      const disagreement = noisyWholeAttributionDisagreement(line, inspection.lines, inspection.width, inspection.height);
      if (disagreement) result.pendingNativeDisagreements.push(disagreement);
      else result.rejectedKnownOverlays.push(rejection(line, assessed.reason));
    }
  }
  for (const line of inspection.sceneText) {
    if (canonicalText(line.text)) result.rejectedKnownOverlays.push(rejection(line,
      labelOf(line, inspection.width, inspection.height).reason ?? 'unclassified-ai-attribution'));
    else if (knownUnapprovedText(line.text)) result.rejectedKnownOverlays.push(rejection(line, 'unapproved-attribution-logo-or-url'));
  }
  const merged = mergeLabels(candidates, inspection.width, inspection.height);
  for (const label of merged.labels) {
    const checked = labelOf(label, inspection.width, inspection.height);
    if (!checked.label || merged.tooMuch) result.rejectedKnownOverlays.push(rejection(label,
      checked.reason ?? 'combined-ai-attribution-too-large'));
    else result.retainedAIAnnotations.push(checked.label);
  }
  result.overlayRejected = result.rejectedKnownOverlays.length > 0;
  return result;
}

function evidencePayload({ assetHash, width, height, labels, nativeDisagreements = [] }) {
  return { policyVersion: GENERATION_LABEL_POLICY_VERSION, assetHash, width, height,
    detectorVersion: NATIVE_TEXT_DETECTOR_VERSION, inspectionComplete: true,
    scannedRegions: [...REGIONS], watermarkDetected: true,
    labels: labels.map((label) => ({ text: label.text, bounds: { ...label.bounds }, corner: label.corner })),
    ...(nativeDisagreements.length ? { nativeDisagreements: nativeDisagreements.map((item) => ({
      text: item.text, bounds: { ...item.bounds }, region: item.region, status: item.status,
      ...(item.nativeWordEvidence ? { nativeWordEvidence: item.nativeWordEvidence.map((word) => ({ text: word.text, bounds: { ...word.bounds } })) } : {}) })) } : {}) };
}
function seal(payload) { return { ...payload, evidenceDigest: sha(JSON.stringify(payload)) }; }

/** No labels, incomplete inspection or any rejected known overlay grants no
 * allowance. Raw inspection.watermarkDetected remains true and is not edited. */
export function buildGenerationLabelEvidence(inspection) {
  const assessment = assessGenerationLabelPolicy(inspection);
  if (!assessment.inspectionComplete || assessment.overlayRejected || !assessment.retainedAIAnnotations.length) return null;
  return seal(evidencePayload({ assetHash: inspection.assetHash, width: inspection.width, height: inspection.height,
    labels: assessment.retainedAIAnnotations, nativeDisagreements: assessment.pendingNativeDisagreements }));
}

/** Integrity/content binding, not a client authentication signature. The
 * review caller computes actual buffer SHA and decoded width/height itself.
 * Missing evidence grants no exception; supplied bad evidence fails closed. */
export function validateGenerationLabelEvidence(evidence, { assetHash, width, height } = {}) {
  if (evidence === undefined || evidence === null) return null;
  if (!evidence || typeof evidence !== 'object' || evidence.policyVersion !== GENERATION_LABEL_POLICY_VERSION
    || !SHA256.test(assetHash ?? '') || evidence.assetHash !== assetHash
    || evidence.detectorVersion !== NATIVE_TEXT_DETECTOR_VERSION || evidence.inspectionComplete !== true
    || evidence.watermarkDetected !== true || !scansValid(evidence.scannedRegions)
    || !dimensionsValid(evidence.width, evidence.height)
    || (width !== undefined && width !== evidence.width) || (height !== undefined && height !== evidence.height)
    || !Array.isArray(evidence.labels) || !evidence.labels.length
    || evidence.labels.length > GENERATION_LABEL_LIMITS.maxPhysicalLabels || !SHA256.test(evidence.evidenceDigest ?? '')) throw failure();
  const labels = evidence.labels.map((label) => {
    const assessed = labelOf(label, evidence.width, evidence.height);
    if (!assessed.label || assessed.label.corner !== label.corner) throw failure();
    return assessed.label;
  });
  const merged = mergeLabels(labels, evidence.width, evidence.height);
  if (merged.tooMuch || merged.labels.length !== labels.length) throw failure();
  const disagreements = evidence.nativeDisagreements ?? [];
  if (!Array.isArray(disagreements) || disagreements.length > 4) throw failure();
  for (const item of disagreements) {
    if (item?.status !== 'requires-pixel-confirmation') throw failure();
    if (item.nativeWordEvidence !== undefined) {
      const native = wordBoundAttributionDisagreement({ ...item, words: item.nativeWordEvidence }, evidence.width, evidence.height);
      if (!native || !labels.some((label) => label.text === native.label.text && label.corner === native.label.corner
        && overlap(label.bounds, native.label.bounds) >= 0.75
        && label.bounds.x <= native.label.bounds.x + 0.000001 && label.bounds.y <= native.label.bounds.y + 0.000001
        && label.bounds.x + label.bounds.width + 0.000001 >= native.label.bounds.x + native.label.bounds.width
        && label.bounds.y + label.bounds.height + 0.000001 >= native.label.bounds.y + native.label.bounds.height
        && nativeOcrMarkDoesNotOverlap(label.bounds, native.mark.bounds, native.side))) throw failure();
    } else if (!noisyWholeAttributionDisagreement(item, labels.map((label) => ({ ...label, region: label.corner })), evidence.width, evidence.height)) throw failure();
  }
  const payload = evidencePayload({ assetHash, width: evidence.width, height: evidence.height, labels, nativeDisagreements: disagreements });
  if (sha(JSON.stringify(payload)) !== evidence.evidenceDigest) throw failure();
  return seal(payload);
}
