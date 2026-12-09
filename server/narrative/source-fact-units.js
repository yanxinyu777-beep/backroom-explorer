// Keep a statement and its dependent qualification together. Selection may
// omit a whole unit, never just the uncertainty/permission part to save room.
export function sourceFactUnits(paragraph = '') {
  const value = String(paragraph).trim();
  // Paragraphs are the smallest source-provided semantic boundary available
  // in the archive. Guessing dependencies from “但/它” misses restrictions
  // whose subject is repeated by name several sentences later.
  return value ? [value] : [];
}
