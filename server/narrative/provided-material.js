import crypto from 'node:crypto';
import { atomizeDevelopmentFacts, writingFactSignature } from './development-plan.js';

// This is allocation history, not discoveries or facts established by prose.
// It never authorizes an object/action or removes archive validation evidence.
export function sourceMaterialIdentity(level = {}) {
  return {
    levelSlug: String(level.slug || level.levelSlug || ''),
    sourceUrl: String(level.loreSource?.url || level.sourceUrl || level.url || ''),
    sourceVersion: String(level.loreSource?.version || level.sourceVersion || ''),
  };
}

export function sourceMaterialDigest(fact = '') {
  const normalized = String(fact).normalize('NFKC').replace(/[\s。！？；，,]+/gu, '');
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function canonicalDigests(fact) {
  const atoms = atomizeDevelopmentFacts([fact]);
  return [...new Set((atoms.length ? atoms.map(({ text }) => text) : [fact]).map(sourceMaterialDigest))];
}

const sameSource = (left, right) => Boolean(left.levelSlug) && left.levelSlug === right.levelSlug
  && left.sourceUrl === right.sourceUrl && left.sourceVersion === right.sourceVersion;

export function createProvidedSourceMaterial(level, facts = []) {
  const selected = (Array.isArray(facts) ? facts : []).slice(0, 8);
  return { version: 1, ...sourceMaterialIdentity(level),
    factDigests: [...new Set(selected.flatMap(canonicalDigests))].slice(0, 64),
    focuses: selected.map(writingFactSignature) };
}

export function mergeProvidedMaterialHistory(level, history = [], current) {
  const identity = sourceMaterialIdentity(level);
  return [...(Array.isArray(history) ? history : []), ...(current ? [current] : [])]
    .filter((entry) => entry?.version === 1 && sameSource(identity, entry) && Array.isArray(entry.factDigests))
    .slice(-6).map((entry) => ({ version: 1, ...identity,
      factDigests: [...new Set(entry.factDigests.filter((id) => /^[a-f0-9]{16}$/u.test(id)))].slice(0, 64) }));
}

export function previouslyProvidedMaterial(level, history = []) {
  const prior = new Set(mergeProvidedMaterialHistory(level, history).flatMap((entry) => entry.factDigests));
  return (fact) => canonicalDigests(fact).every((id) => prior.has(id));
}

export function prioritizeUnprovidedMaterials(facts, level, history = []) {
  const provided = previouslyProvidedMaterial(level, history);
  return [...facts.filter((fact) => !provided(fact)), ...facts.filter(provided)];
}
