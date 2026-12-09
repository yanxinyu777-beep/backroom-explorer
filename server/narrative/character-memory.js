import crypto from 'node:crypto';
import { CHARACTER_MEMORY_LIMITS, CHARACTER_MEMORY_VERSION, normalizeCharacterMemories } from '../../src/character-memory.js';
import { projectNarrativeMemorySpans } from './memory-marker.js';
import { reviewSentenceSpans } from './review-findings.js';

export const LIVE_CHARACTER_MEMORY_POLICY = 'realtime-ordinary-life-v1';
const ORDINARY_ANCHOR = /切入前|现实(?:世界|里|中)|下班|加班|同事|公司|茶水间|工位|出租屋|合租屋|早高峰|末班车|小时候|母亲|父亲|妈妈|爸爸/u;
const LORE_PAST = /\bLevel\b|层级|后室|实体|杏仁水|切入后|切入以后|(?:上|前|第)[一二三四五六七八九十\d]+层/iu;
const han = value => (value.match(/\p{Script=Han}/gu) ?? []).length;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Capture an exact, explicit personal flashback, never a current object or
 * lore citation. The existing present-scene inspector still sees any prefix
 * before the recollection and any explicit return to the current scene. */
export function inspectCharacterMemories(narrative = '', protagonist = {}) {
  if (protagonist?.memoryPolicy !== LIVE_CHARACTER_MEMORY_POLICY) return { enabled: false, episodes: [], errors: [] };
  normalizeCharacterMemories(protagonist.personalMemories ?? []);
  const episodes = []; const errors = [];
  const value = String(narrative);
  const projection = projectNarrativeMemorySpans(value);
  for (const span of projection.ambiguous) errors.push({ code: 'character_memory_scope', severity: 'high',
    message: '回忆与当前场景的边界不清；写清说话人、引语和回到现在的位置，不让当前断言藏入往事。',
    details: [value.slice(span.start, span.end)] });
  for (const span of projection.past) {
    const text = span.text.trim();
    const explicitPast = /^(?:我)?(?:从前|以前|小时候)|切入前|现实(?:世界|里|中)/u.test(text);
    const valid = text && (ORDINARY_ANCHOR.test(text) || explicitPast) && !LORE_PAST.test(text)
      && text.length <= CHARACTER_MEMORY_LIMITS.characters && han(text) <= CHARACTER_MEMORY_LIMITS.han;
    if (!valid) {
      errors.push({ code: 'character_memory_scope', severity: 'high',
        message: text.length > CHARACTER_MEMORY_LIMITS.characters || han(text) > CHARACTER_MEMORY_LIMITS.han
          ? `这段往事有${han(text)}汉字，超过最多140汉字的限制；只缩短这一段往事，不缩短当前场面。`
          : '往事只能是明确置于现实过去的一小段普通生活，不能补后室经历、知识来历或当前物品、伤势；集中为一段且不超过140汉字，回到现场另起段，不用新的“记忆里/当初”续写第二段未标明时间的往事。', details: [span.text] });
      continue;
    }
    const start = span.start + span.text.indexOf(text);
    episodes.push({ text, start, end: start + text.length });
  }
  if (episodes.length > 1) errors.push({ code: 'character_memory_overflow', severity: 'high',
    message: '回忆分散成多段，挤占当前场面；最多保留一小段有作用的现实往事，也可以不写。', details: episodes.map(({ text }) => text) });
  // A paraphrase is not necessarily a new event. Classification belongs to
  // the already-budgeted final character/source review, not string overlap.
  return { enabled: true, episodes, errors };
}

// Trim only the end of a self-contained, explicitly real-world opening
// memory. No new words, moving sentences, or touching the present scene.
// Mixed time, a quotation cut, marginal length or an unfit memory still
// require an editor. The complete resulting body still needs real review.
export function compactOpeningMemory(narrative, card = {}) {
  const value = String(narrative ?? '');
  const person = card.protagonist;
  if (!card.isFirstEntry || person?.memoryPolicy !== LIVE_CHARACTER_MEMORY_POLICY) return value;
  const breakAt = value.search(/\n\s*\n/u);
  if (breakAt < 0) return value;
  const first = value.slice(0, breakAt);
  if (!/^(?:切入前|现实(?:里|世界|中)|我(?:想起|记得)切入前)[，,]/u.test(first)
    || /[“”‘’「」『』"]/u.test(first) || LORE_PAST.test(first)
    || first.length <= CHARACTER_MEMORY_LIMITS.characters && han(first) <= CHARACTER_MEMORY_LIMITS.han) return value;
  const projected = projectNarrativeMemorySpans(first);
  if (projected.past.length !== 1 || projected.past[0].start !== 0 || projected.past[0].end !== first.length
    || projected.current.length || projected.ambiguous.length) return value;
  const minHan = Math.max(620, Math.ceil(han(value) * 0.9));
  const chunks = reviewSentenceSpans(first).slice(0, -1).reverse();
  for (const { end } of chunks) {
    const prefix = first.slice(0, end);
    if (!/[。！？]$/u.test(prefix) || han(prefix) < 40 || prefix.length > CHARACTER_MEMORY_LIMITS.characters
      || han(prefix) > CHARACTER_MEMORY_LIMITS.han) continue;
    const candidate = prefix + value.slice(breakAt);
    if (han(candidate) < minHan) return value;
    const checked = inspectCharacterMemories(candidate, person);
    if (!checked.errors.length && checked.episodes[0]?.text === prefix) return candidate;
  }
  return value;
}

export function characterMemoryReviewInput(narrative, protagonist = {}) {
  const inspection = inspectCharacterMemories(narrative, protagonist);
  if (!inspection.enabled || inspection.errors.length || inspection.episodes.length !== 1) return null;
  const candidate = inspection.episodes[0];
  const known = normalizeCharacterMemories(protagonist.personalMemories ?? []);
  return { candidate, candidateSha256: digest(candidate), known,
    knownSha256: digest(known), mayAddEpisode: known.length < CHARACTER_MEMORY_LIMITS.episodes };
}

// This binds a model's classification, not its semantic correctness. A known
// ID must mean "no added facts", never "some overlapping words".
export function decodeCharacterMemoryDecision(input, choice) {
  if (!input || typeof choice !== 'string'
    || choice !== 'new' && !input.known.some(({ id }) => id === choice)) return null;
  return { choice, candidateSha256: input.candidateSha256, knownSha256: input.knownSha256 };
}

export function checkCharacterMemoryDecision(input, decision) {
  if (!input) return { protocolValid: decision == null, allowed: decision == null };
  const expected = decodeCharacterMemoryDecision(input, decision?.choice);
  const protocolValid = Boolean(expected && decision && Object.keys(decision).length === 3
    && decision.candidateSha256 === expected.candidateSha256 && decision.knownSha256 === expected.knownSha256);
  return { protocolValid, allowed: protocolValid && (decision.choice !== 'new' || input.mayAddEpisode),
    ...(protocolValid && decision.choice === 'new' && !input.mayAddEpisode ? { reason: 'character_memory_capacity' } : {}) };
}

// Called only after the final text review. This is STILL a proposal: the
// browser commits it with the same candidate only after all three images pass.
export function proposeCharacterMemories(narrative, protagonist = {}, decision = null) {
  const inspection = inspectCharacterMemories(narrative, protagonist);
  if (!inspection.enabled) return undefined;
  if (inspection.errors.length) throw Object.assign(new Error('CHARACTER_MEMORY_INVALID'), { quality: { errors: inspection.errors } });
  const base = normalizeCharacterMemories(protagonist.personalMemories ?? []);
  const input = characterMemoryReviewInput(narrative, protagonist);
  if (!checkCharacterMemoryDecision(input, decision).allowed) throw new Error('CHARACTER_MEMORY_REVIEW_NOT_QUALIFIED');
  return { version: CHARACTER_MEMORY_VERSION, base,
    additions: decision?.choice === 'new' ? [{ id: `M${base.length + 1}`, ...input.candidate }] : [] };
}

export function liveCharacterMemoryPrompt(protagonist = {}) {
  const memories = normalizeCharacterMemories(protagonist.personalMemories ?? []);
  const known = memories.length ? `已记住的现实往事（事实须沿用，不照抄成段）：${memories.map(({ id, text }) => `${id}：${text}`).join('；')}\n` : '';
  return `${known}${memories.length >= CHARACTER_MEMORY_LIMITS.episodes ? '人物往事已够用，不再新增，也可以不写回忆。' : '可实时创作一小段普通上班者的现实往事，也可以不写回忆；新事实会被记住，须保持一致。'}写了须影响当下的注意或期待。最多一段、140汉字，写清“切入前”或“现实里”；回到现场另起一段。不编后室经历、知识来历，不把回忆中的东西带到现在。\n`;
}
