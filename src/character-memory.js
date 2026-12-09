// Per-run character facts, not Backrooms lore and not a bank of future prose.
// Both the server and the atomic text/image commit use this small contract.
export const CHARACTER_MEMORY_VERSION = 1;
export const CHARACTER_MEMORY_LIMITS = Object.freeze({ episodes: 8, characters: 360, han: 140 });
const fail = () => { throw new Error('人物记忆与本回合不一致，原进度未更改'); };
const han = value => (value.match(/\p{Script=Han}/gu) ?? []).length;

export function normalizeCharacterMemories(value = []) {
  if (!Array.isArray(value) || value.length > CHARACTER_MEMORY_LIMITS.episodes) return fail();
  return value.map((entry, index) => {
    if (!entry || entry.id !== `M${index + 1}` || typeof entry.text !== 'string'
      || !entry.text.trim() || entry.text !== entry.text.trim()
      || entry.text.length > CHARACTER_MEMORY_LIMITS.characters || han(entry.text) > CHARACTER_MEMORY_LIMITS.han
      || value.slice(0, index).some(old => old.text === entry.text)) return fail();
    return { id: entry.id, text: entry.text };
  });
}

// No truncation/rotation: once the bounded notebook is full, keep every fact
// and stop introducing new episodes. A restart gets a new, empty notebook.
export function applyCharacterMemoryProposal(memories = [], scene = {}) {
  const current = normalizeCharacterMemories(memories);
  const proposal = scene.characterMemoryProposal;
  if (!proposal) return current; // Older saves/scenes have no notebook.
  if (proposal.version !== CHARACTER_MEMORY_VERSION || !Array.isArray(proposal.base) || !Array.isArray(proposal.additions)
    || proposal.additions.length > 1) return fail();
  const base = normalizeCharacterMemories(proposal.base);
  if (JSON.stringify(base) !== JSON.stringify(current)) return fail();
  const narrative = String(scene.narrative ?? '');
  const additions = proposal.additions.map(({ id, text, start, end }) => {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start
      || end > narrative.length || narrative.slice(start, end) !== text) return fail();
    return { id, text };
  });
  return normalizeCharacterMemories([...current, ...additions]);
}
