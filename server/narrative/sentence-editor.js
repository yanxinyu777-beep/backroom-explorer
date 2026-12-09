/** Exact-span repair: untouched prose is immutable, not fed back as evidence. */
import { formatWritingEvidence } from './writing-evidence.js';
const hanLength = (text) => String(text).match(/\p{Script=Han}/gu)?.length || 0;
const LOCATED = /^(?:unsupported_scene_assertion|unsupported_thermal_effect|unsupported_direct_observation|unsupported_text_fragment|unauthorized_relocation|unowned_held_item|unchosen_.+|narrative_report_voice|restraint_report_loop|stationary_report_loop|future_choice_takeover|third_person_self_reference|awkward_prose)$/u;

export const SENTENCE_EDITOR_SYSTEM = '只修小说中给定的句子。外部事实仅用材料；不改其他句子，不汇报守规，不增加动作。不换词保留错误断言，也不把内容删成摘要。用第一人称人物的自然口吻保留本句正确内容。只回JSON：{"replacements":[{"index":0,"text":"完整改正句子。"}]}。';

export function planSentenceRepairs(narrative = '', issues = []) {
  const value = String(narrative);
  const spans = [...value.matchAll(/[^。！？\n]+[。！？]?/gu)]
    .map((match, index) => ({ index, start: match.index, end: match.index + match[0].length, original: match[0] }));
  const targets = new Map();
  for (const issue of issues) {
    if (!['high', 'critical'].includes(issue.severity) || issue.code.startsWith('situation_')) continue;
    // A sentence-only task must not hide a simultaneous chapter-level fault.
    // Broad report/repetition failures need the normal paragraph or grounded
    // composition path, not three calls to the same earliest four sentences.
    if (!LOCATED.test(issue.code)) return null;
    let located = false;
    for (const detail of issue.details ?? []) {
      const fragment = typeof detail === 'string' ? detail : detail?.evidence || detail?.fragment || '';
      // Short generic hits (e.g. 留在) are not an exact localization.
      if (fragment.length < 6) continue;
      for (const span of spans.filter(({ original }) => original.includes(fragment))) {
        located = true;
        if (!targets.has(span.index)) targets.set(span.index, { ...span, reasons: [] });
        const target = targets.get(span.index);
        const exactDefects = (issue.unsupportedDetails ?? []).filter((defect) =>
          typeof defect.evidence === 'string' && typeof defect.fragment === 'string'
          && span.original.includes(defect.evidence) && span.original.includes(defect.fragment));
        const reasons = exactDefects.length ? exactDefects.map((defect) =>
          `删除无来源的“${defect.fragment}”（${defect.identity}），不换词保留这个断言；句内有依据的内容保留`)
          : [issue.message];
        for (const reason of reasons) if (!target.reasons.includes(reason)) target.reasons.push(reason);
      }
    }
    if (!located) return null;
  }
  if (!targets.size || targets.size > 4) return null;
  // Only selected sentences are shown to the weak editor. Sparse whole-text
  // indices made it return invented local indices and lose every patch.
  return { narrative: value, targets: [...targets.values()]
    .map((target, index) => ({ ...target, sentenceIndex: target.index, index })),
    minimumNarrativeHan: Math.max(500, Math.floor(hanLength(value) * 0.85)) };
}

export function buildSentenceEditorPrompt(plan, card) {
  const evidenceCard = Array.isArray(card.writingFacts)
    ? { ...card, levelFacts: { ...(card.levelFacts || {}), allowedFacts: card.writingFacts } } : card;
  return `行动：${card.action}。已发生结果：${card.result}。\n事实：${formatWritingEvidence(evidenceCard)}\n待修句子：${JSON.stringify(plan.targets.map(({ index, original, reasons }) => ({ index, original, reasons })))}\n每句保留正确的现场内容；只去掉错误部分，用现有事实或当下心情承接，不复述资料，不补写新事件。返回指定编号，不返回全文。`;
}

export function sentenceReplacementVariants(plan, response) {
  if (!Array.isArray(response?.replacements) || !response.replacements.length || response.replacements.length > 4) return [];
  const allowed = new Map(plan.targets.map((target) => [target.index, target]));
  const seen = new Set();
  const valid = [];
  for (const item of response.replacements) {
    if (!Number.isInteger(item?.index) || !allowed.has(item.index) || seen.has(item.index)) return [];
    seen.add(item.index);
    if (typeof item.text !== 'string' || !item.text.trim() || /\n/u.test(item.text)) continue;
    valid.push({ ...allowed.get(item.index), text: item.text.trim() });
  }
  const variants = [];
  for (let mask = 1; mask < 1 << valid.length; mask++) {
    const selected = valid.filter((_, index) => mask & 1 << index).sort((a, b) => b.start - a.start);
    let narrative = plan.narrative;
    for (const { start, end, text } of selected) narrative = narrative.slice(0, start) + text + narrative.slice(end);
    if (hanLength(narrative) < plan.minimumNarrativeHan) continue;
    variants.push({ narrative, indices: selected.map(({ index }) => index) });
  }
  return variants.sort((a, b) => b.indices.length - a.indices.length);
}
