import { LEVEL_INTRO_VERSION } from './content-contract.js';
import { INTRO_GROUPS, INTRO_ITEM_LIMIT, INTRO_DOCUMENT_LIMIT, INTRO_DOCUMENT_GENRES, cleanIntroText, sourceIntroUrl, sourceIntroReliabilityEntry } from './source-intro-contract.js';

function sourceEnvelope(level) {
  if (level.levelIntroContractVersion !== LEVEL_INTRO_VERSION || !/^[a-f\d]{64}$/u.test(level.levelIntroSource?.archiveHash || '')) return null;
  const url = sourceIntroUrl(level.levelIntroSource.url, level.slug);
  if (!url) return null;
  const entries = level.loreSource?.entries;
  if (Array.isArray(entries) && (level.loreSource.version !== level.levelIntroSource.archiveVersion
    || sourceIntroUrl(level.loreSource.url, level.slug) !== url)) return null;
  return { url, entries };
}

function sourceExcerptValid(item, { url, entries }) {
  return item && typeof item.text === 'string' && item.text.trim() && typeof item.evidence === 'string'
    && item.evidence.includes(item.text) && item.sourceRef?.url === url
    && Number.isInteger(item.sourceRef.entryIndex) && item.sourceRef.entryIndex >= 0
    && (!item.sourceRef.contextText || item.evidence.includes(item.sourceRef.contextText))
    && (!Array.isArray(entries) || cleanIntroText(entries[item.sourceRef.entryIndex]?.text) === item.evidence
      && JSON.stringify(entries[item.sourceRef.entryIndex]?.section || []) === JSON.stringify(item.sourceRef.section || []));
}

export function readSourceIntroReliability(level = {}) {
  const envelope = sourceEnvelope(level);
  if (!envelope) return null;
  const note = level.levelIntroSource.reliability;
  if (!sourceExcerptValid(note, envelope)) return null;
  if (Array.isArray(envelope.entries)) {
    const expected = sourceIntroReliabilityEntry(envelope.entries);
    if (!expected || note.sourceRef.entryIndex !== expected.entryIndex || note.text !== expected.text) return null;
  }
  return note;
}

export function readSourceIntroDocuments(level = {}) {
  const envelope = sourceEnvelope(level);
  if (!envelope) return [];
  let characters = 0;
  return (Array.isArray(level.levelIntroDocuments) ? level.levelIntroDocuments : [])
    .filter((item) => INTRO_DOCUMENT_GENRES[item?.genre] && sourceExcerptValid(item, envelope)
      && item.text === item.evidence && item.text.length <= 650)
    .slice(0, INTRO_DOCUMENT_LIMIT)
    .filter((item) => { characters += item.text.length; return characters <= 1200; })
    .map((item) => ({ ...item, label: INTRO_DOCUMENT_GENRES[item.genre] }));
}

export function readSourceLevelIntro(level = {}) {
  const envelope = sourceEnvelope(level);
  if (!envelope) return [];
  const { url, entries } = envelope;
  const reliability = readSourceIntroReliability(level);
  const expectedReliability = Array.isArray(entries) ? sourceIntroReliabilityEntry(entries) : level.levelIntroSource.reliability;
  if (expectedReliability && !reliability) return [];
  const labels = Object.fromEntries(INTRO_GROUPS);
  const sections = (Array.isArray(level.levelIntroSections) ? level.levelIntroSections : [])
    .filter((section) => section && labels[section.id])
    .map((section) => ({ id: section.id, label: labels[section.id], items: (Array.isArray(section.items) ? section.items : [])
      .filter((item) => sourceExcerptValid(item, envelope)
        && (!item.antecedent || sourceExcerptValid(item.antecedent, envelope))
        && (!reliability || item.sourceRef.reliabilityEntryIndex === reliability.sourceRef.entryIndex
          && item.sourceRef.reliabilityText === reliability.text)
        && (item.sourceRef.conditionEntryIndex === undefined || Number.isInteger(item.sourceRef.conditionEntryIndex)
          && item.sourceRef.conditionEntryIndex >= 0
          && typeof item.sourceRef.conditionText === 'string'
          && (!Array.isArray(entries) || cleanIntroText(entries[item.sourceRef.conditionEntryIndex]?.text) === item.sourceRef.conditionText)))
      .slice(0, INTRO_ITEM_LIMIT), emptyReason: '本次来源归档未整理出可核验的独立说明。' }));
  if (!sections.some((section) => section.items.length) && level.levelIntroStatus !== 'source-limited') return [];
  return Object.entries(labels).map(([id, label]) => sections.find((section) => section.id === id) || { id, label, items: [] });
}
