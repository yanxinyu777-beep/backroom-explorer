import { sourceIntroUrl } from './source-intro-contract.js';

const KINDS = new Set(['start', 'continue', 'transition']);
const KEY = 'backrooms-story-reading-v1';
const hasText = (value, length) => typeof value === 'string' && value.trim().length > 0 && value.length <= length;
const slugPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/iu;

// A reading is a terminal, non-playable result. It deliberately does not
// contain a scene, player state, action results, memory or image approvals.
export function readStoryReading(value, { operationId, kind, levelSlug } = {}) {
  if (!value || value.version !== 1 || !hasText(value.operationId, 128) || !KINDS.has(value.kind)
    || (operationId !== undefined && value.operationId !== operationId) || (kind !== undefined && value.kind !== kind)
    || !['best-draft', 'reference'].includes(value.mode) || !hasText(value.reason, 360)
    || !Number.isInteger(value.attempts) || value.attempts < 0 || value.attempts > 6) return null;
  const level = value.level;
  if (level !== null && (!level || !hasText(level.slug, 128) || !slugPattern.test(level.slug) || !hasText(level.title, 180))) return null;
  if (levelSlug && level?.slug !== levelSlug) return null;
  if (value.mode === 'best-draft' ? !level || !hasText(value.narrative, 12000) : value.narrative !== '') return null;
  if (!Array.isArray(value.references) || value.references.length > 4
    || value.references.some(item => !item || !hasText(item.label, 48) || !hasText(item.text, 1500))) return null;
  const sourceUrl = value.sourceUrl ? sourceIntroUrl(value.sourceUrl, level?.slug) : '';
  if (value.sourceUrl && !sourceUrl || value.references.length && !sourceUrl) return null;
  return { version: 1, operationId: value.operationId, kind: value.kind, mode: value.mode,
    level: level ? { slug: level.slug, title: level.title } : null, narrative: value.narrative,
    reason: value.reason, attempts: value.attempts, sourceUrl,
    references: value.references.map(({ label, text }) => ({ label, text })) };
}

export function loadStoryReading(binding, storage) {
  if (!binding?.operationId || !KINDS.has(binding.kind)) return null;
  try { return readStoryReading(JSON.parse((storage ?? globalThis.localStorage)?.getItem(`${KEY}:${binding.kind}`) ?? 'null'), binding); }
  catch { return null; }
}

export function storeStoryReading(value, storage) {
  const reading = readStoryReading(value);
  if (!reading) return false;
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target) return false;
    target.setItem(`${KEY}:${reading.kind}`, JSON.stringify(reading));
    return true;
  }
  catch { return false; }
}

export async function fetchRetainedStoryReading(binding, { state, signal, fetchImpl = globalThis.fetch } = {}) {
  if (!hasText(binding?.operationId, 128) || !KINDS.has(binding.kind)) return null;
  const timeout = AbortSignal.timeout(5000);
  const response = await fetchImpl('/api/story/reading', {
    method: 'POST', cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': binding.operationId },
    body: JSON.stringify({ kind: binding.kind, ...(binding.kind === 'start' ? {} : { state }) }),
  });
  if (!response.ok || response.status === 204) return null;
  const value = await response.json();
  return value && Object.keys(value).length === 1 ? readStoryReading(value.reading, binding) : null;
}
