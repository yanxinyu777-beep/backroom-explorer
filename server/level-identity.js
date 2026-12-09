// Decimal and alphabetic sub-levels are complete identifiers. Matching only
// the numeric prefix turns an article's own name into a foreign-level claim.
export const LEVEL_REFERENCE_PATTERN_SOURCE = 'Level\\s*(?:C\\s*[-–—]?\\s*)?\\d+(?:\\.[a-z0-9]+)*(?![a-z0-9.])';
export const LEVEL_SLUG_PATTERN = /^level-(?:c-)?\d+(?:[.-][a-z0-9]+)*$/iu;
export function canonicalLevelReference(value = '') {
  return String(value).normalize('NFKC').trim().toLowerCase()
    .replace(/^level\s*/u, 'level-').replace(/^level-c\s*[-–—]?\s*/u, 'level-c-')
    .replace(/[–—]/gu, '-').replace(/\s+/gu, '').replace(/-+/gu, '-');
}
// Wikidot page paths normalize punctuation in sublevel names to hyphens.
// Preserve every sublevel component: neither spelling aliases its parent.
export function levelIdentifierKey(value = '') {
  return canonicalLevelReference(value).replace(/\./gu, '-');
}
