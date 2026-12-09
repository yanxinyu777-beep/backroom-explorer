const safeLink = (value) => {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
  } catch { return ''; }
};
const label = (value, limit = 120) => String(value || '').replace(/\s+/gu, ' ').trim().slice(0, limit);

// Image-specific credit, not the page's general license footer. React renders
// these as text; imported credit data never becomes executable HTML or a URL.
export function readSourceImageCredit(image = {}) {
  const credit = image.credit;
  if (credit?.imageLicenseVerified !== true || credit.permissionScope !== 'this-image') return null;
  const sourcePage = safeLink(credit.sourcePage);
  const licenseUrl = safeLink(credit.licenseUrl);
  const creator = label(credit.creator);
  const license = label(credit.license);
  if (!sourcePage || !licenseUrl || !creator || !license) return null;
  const workPage=safeLink(credit.workPage),workTitle=label(credit.workTitle,160);
  return { creator, creatorLink: safeLink(credit.creatorLink), sourcePage, license, licenseUrl,
    ...(workPage && workTitle?{workPage,workTitle}:{}),
    modifications: label(credit.modifications, 240) };
}

const itineraryImage = image => [image?.mode, image?.imageMode, image?.visualReviewMode].includes('source-itinerary');
const identitiesFor = image => [image?.assetHash && `sha:${image.assetHash}`, image?.id != null && `id:${image.source || ''}:${image.id}`,
  image?.rawUrl && `url:${image.rawUrl.trim()}`, image?.url && `url:${image.url.trim()}`].filter(Boolean);

// The publish boundary must never accept a set the reader would silently
// collapse or move. A filename or a generation slot does not identify bytes.
export function hasDisplayableOriginalSet(images, scene) {
  if (!Array.isArray(images) || images.length !== 3) return false;
  const seen = new Set();
  const route = images.some(itineraryImage);
  let priorEnd = 0;
  for (const [slot, frame] of images.entries()) {
    if (frame?.promptSlot !== slot || typeof frame.url !== 'string' || !frame.url.trim()
      || (frame.rawUrl != null && typeof frame.rawUrl !== 'string') || !/^[0-9a-f]{64}$/u.test(frame.assetHash ?? '')) return false;
    const keys = identitiesFor(frame);
    if (keys.some(key => seen.has(key))) return false;
    keys.forEach(key => seen.add(key));
    if (route) {
      const binding = frame.narrativeBinding;
      if (!itineraryImage(frame) || !frame.routeId || !frame.routeDigest || !frame.nodeId
        || frame.routeId !== images[0].routeId || frame.routeDigest !== images[0].routeDigest
        || binding?.nodeId !== frame.nodeId || !Number.isInteger(binding.start)
        || binding.start < priorEnd || !Number.isInteger(binding.end) || binding.end <= binding.start) return false;
      priorEnd = binding.end;
    }
  }
  if (!scene && !route) return true;
  return layoutNarrativeImages(scene?.narrative, images).flatMap(p => p.imageIndices).length === 3;
}

export function imageParagraphSlots(images = [], paragraphCount = 0) {
  if (!Number.isSafeInteger(paragraphCount) || paragraphCount < 1) return images.map(() => null);
  const last = paragraphCount - 1;
  const legacy = [...new Set([0, Math.max(1, Math.floor(paragraphCount / 2)),
    Math.max(1, paragraphCount - 2), last].map(slot => Math.min(slot, last)))];
  return images.map((image, index) => {
    const actual = image?.narrativeBinding?.paragraphStart;
    if (itineraryImage(image)) {
      return Number.isInteger(actual) && actual >= 0 && actual < paragraphCount ? actual : null;
    }
    // Same-scene shots need not occupy different paragraphs. A short
    // chapter can show several independent originals after its last beat.
    return legacy[index] ?? last;
  });
}

export function layoutNarrativeImages(narrative, images = []) {
  const body = String(narrative ?? '');
  const sourceRoute = images.some(itineraryImage);
  // Journey verification counts physical paragraphs (blank-line breaks),
  // not each soft line break. Use its same UTF-16 trimmed range boundaries.
  const pattern = sourceRoute ? /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/gu : /[^\n]+/gu;
  const paragraphs = [...body.matchAll(pattern)].flatMap(match => {
    const raw = match[0]; const text = raw.trim();
    return text ? [{ text, start: match.index + raw.search(/\S/u), end: match.index + raw.trimEnd().length, imageIndices: [] }] : [];
  });
  const seen = new Set();
  imageParagraphSlots(images, paragraphs.length).forEach((slot, index) => {
    if (slot === null) return;
    const image = images[index];
    if (itineraryImage(image)) {
      const binding = image.narrativeBinding;
      // Never reposition a route shot when the certified paragraph range is
      // missing or does not describe this exact displayed text.
      if (!Number.isInteger(binding.paragraphEnd) || binding.paragraphEnd <= slot || binding.paragraphEnd > paragraphs.length
        || binding.end !== paragraphs[binding.paragraphEnd - 1]?.end || binding.start !== paragraphs[slot].start) return;
    }
    const identities = identitiesFor(image);
    if (identities.some(identity => seen.has(identity))) return;
    identities.forEach(identity => seen.add(identity));
    paragraphs[slot].imageIndices.push(index);
  });
  return paragraphs;
}
