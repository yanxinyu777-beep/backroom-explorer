import { buildSourceLevelIntro } from '../source-level-intro.js';
import { readStoryReading } from '../../src/story-reading.js';

const factual = /^(?:unsupported_|unauthorized_|unchosen_|unowned_|future_choice_takeover|source_semantic_review_issue|known_review_issue_unresolved)/u;
const serious = error => ['critical', 'high'].includes(error?.severity);
const countHan = value => value.match(/\p{Script=Han}/gu)?.length ?? 0;

function isProtocolEnvelope(narrative) {
  const bare = narrative.replace(/^```(?:json)?\s*\n?/iu, '').replace(/\s*```$/u, '').trim();
  if (!/^[{\[]/u.test(bare)) return false;
  // A provider can answer a prose request with review/edit JSON or an error
  // packet. Those are not drafts, even if their message contains Chinese.
  try { return typeof JSON.parse(bare) === 'object'; } catch { return false; }
}

// Compare received drafts, not the last response. Source/action/state
// defects count before style or length; longer is not by itself better.
// Reviewing the same text updates evidence in-place and never erases a known
// negative merely because a later glance missed it.
export function createReadableDraftShelf() {
  const drafts = new Map();
  return {
    consider(scene, inspection, { issues = [], reviewCompleted = false } = {}) {
      const narrative = typeof scene?.narrative === 'string' ? scene.narrative.trim() : '';
      if (!narrative || narrative.length > 12000 || !/\p{L}/u.test(narrative) || isProtocolEnvelope(narrative)) return;
      const old = drafts.get(narrative);
      const known = new Map(old?.issues.map(issue => [JSON.stringify(issue), issue]) ?? []);
      for (const issue of issues) if (issue?.kind) {
        const entry = { kind: issue.kind, original: issue.original || '', reason: issue.reason || '' };
        known.set(JSON.stringify(entry), entry);
      }
      const result = inspection?.qualityResult || {};
      const errors = (result.errors ?? []).filter(serious);
      const risk = new Set(errors.filter(row => factual.test(row.code)).flatMap(row =>
        (Array.isArray(row.details) && row.details.length ? row.details : [row.excerpt || row.message || row.code]).map(detail => JSON.stringify(detail))));
      const structural = errors.filter(row => !factual.test(row.code) && !/^(?:narrative_too_short|narrative_under_literary_floor|source_semantic_review_incomplete)$/u.test(row.code));
      const semantics = [...known.values()];
      const han = countHan(narrative);
      drafts.set(narrative, { narrative, issues: semantics, reviewed: Boolean(old?.reviewed || reviewCompleted),
        risk: risk.size + semantics.filter(issue => ['fact', 'action', 'state'].includes(issue.kind)).length,
        critical: errors.filter(row => row.severity === 'critical').length,
        fragment: han < 100 && narrative.length < 240, belowRequestedLength: han < 500, floorGap: Math.max(0, 620 - han),
        faults: structural.length + semantics.filter(issue => !['fact', 'action', 'state'].includes(issue.kind)).length,
        score: Number.isFinite(result.score) ? result.score : 0, han });
    },
    best({ minimumHan = 0 } = {}) {
      return [...drafts.values()].filter(draft => draft.han >= minimumHan).sort((left, right) => Number(left.fragment) - Number(right.fragment)
        || left.critical - right.critical || Number(left.belowRequestedLength) - Number(right.belowRequestedLength)
        || left.risk - right.risk
        || left.floorGap - right.floorGap || left.faults - right.faults || Number(right.reviewed) - Number(left.reviewed)
        || right.score - left.score || Math.min(right.han, 1000) - Math.min(left.han, 1000))[0]?.narrative ?? '';
    },
  };
}

export function makeReadingLevel(level = {}) {
  if (typeof level?.slug !== 'string' || !level.slug.trim()) return { level: null, references: [], sourceUrl: '' };
  const identity = { slug: level.slug, title: String(level.title || level.label || level.slug).slice(0, 180).trim() || level.slug };
  const intro = buildSourceLevelIntro(level);
  const sourceUrl = intro.levelIntroSource?.url || '';
  if (!sourceUrl) return { level: identity, references: [], sourceUrl };
  const references = intro.levelIntroSections.flatMap(({ label, items }) => {
    // A complete evidence item, with its context, rather than a clipped
    // sentence that could lose a location, condition or reversal.
    const item = items.find(row => row?.text?.trim() && `${row.context || ''}${row.text}`.length <= 1460);
    return item ? [{ label, text: item.context ? `${item.context}：${item.text}` : item.text }] : [];
  }).slice(0, 4);
  return { level: identity, references, sourceUrl };
}

export function createStoryReadingResult({ operationId, kind, draft = {}, level, attempts, reason }) {
  const meta = draft.level ? draft : makeReadingLevel(level);
  const narrative = draft.narrative || '';
  const reading = readStoryReading({ version: 1, operationId, kind, ...meta, attempts,
    mode: narrative ? 'best-draft' : 'reference', narrative,
    reason: narrative ? '本轮未通过全部核对，已选出这次最好的可读稿。' : reason });
  return reading ? { reading } : null;
}
