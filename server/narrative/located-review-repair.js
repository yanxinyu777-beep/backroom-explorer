import crypto from 'node:crypto';
import { renderRepairDraft, renderRepairNotes } from './repair-packet.js';
import { reviewSentenceSpans } from './review-findings.js';
import { normalizeFindingTargetId } from './finding-targets.js';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const han = value => String(value).match(/\p{Script=Han}/gu)?.length || 0;
const exactKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const planHash = plan => hash(JSON.stringify([plan.narrativeSha256, plan.minimumNarrativeHan,
  plan.targets, plan.paragraphs]));
const lengthFloor = (originalHan) => Math.max(Math.min(originalHan, 620), Math.ceil(originalHan * 0.9));
const repairLengthNote = (originalHan, selectedHan, minimumHan) => {
  const editableMin = minimumHan - (originalHan - selectedHan);
  return editableMin > 0
    ? `所改文字原有${selectedHan}汉字，合计至少${editableMin}汉字；用有据观察或人物反应接上，不靠复述凑字。\n` : '';
};

export const LOCATED_REVIEW_EDITOR_SYSTEM = '你是中文小说编辑，只修改指定段落中的已定位问题，保留真实内容和叙述口吻。未指定段落由程序原样保留，不用重写。只回JSON：{"replacements":[{"paragraph":2,"text":"该段完整替换文字"}]}。paragraph照抄给定P编号，不返回其它字段或段落。';
export const LOCATED_SENTENCE_EDITOR_SYSTEM = '只改指定小说句子，保留其中正确内容和人物口吻。事实据给定材料，邻句只供衔接。只回JSON：{"replacements":[{"sentence":"T2","text":"完整修正句子。"}]}。原T号各填一次，不写全文、说明或新段落。';
const SENTENCE_VERSION = 'located-full-review-sentence-repair-v1';
const SENTENCE_LOCAL_CODE = /^(?:unauthorized_.+|unchosen_.+|unowned_.+|unsupported_scene_assertion|unsupported_thermal_effect|unsupported_direct_observation|unsupported_text_fragment|source_semantic_review_issue|initial_source_review_issue|known_review_issue_unresolved|awkward_prose|third_person_self_reference|stationary_report_loop|appearance_restatement_loop|run_on_sentences)$/u;
const sentencePlanHash = plan => hash(JSON.stringify([plan.version, plan.narrativeSha256, plan.minimumNarrativeHan, plan.targets, plan.spans]));

// A local patch is only useful when EVERY hard diagnostic can be bound.
// Ambiguous repeated wording and cross-sentence problems fall back to the
// existing paragraph/full-scene repair instead of guessing a target.
function locateSentenceEvidence(narrative, spans, detail, narrativeSha256) {
  const evidence = typeof detail === 'string' ? detail.trim() : detail?.excerpt || detail?.evidence || detail?.original;
  if (typeof evidence !== 'string' || evidence.length < 4) return null;
  let start;
  if (detail && typeof detail === 'object' && (detail.start !== undefined || detail.end !== undefined)) {
    if (!Number.isInteger(detail.start) || !Number.isInteger(detail.end) || detail.start < 0
      || detail.end - detail.start !== evidence.length || narrative.slice(detail.start, detail.end) !== evidence
      || detail.narrativeSha256 !== undefined && detail.narrativeSha256 !== narrativeSha256
      || detail.originalSha256 !== undefined && detail.originalSha256 !== hash(evidence)) return null;
    start = detail.start;
  } else {
    start = narrative.indexOf(evidence);
    if (start < 0 || narrative.indexOf(evidence, start + 1) >= 0) return null;
  }
  const span = spans.find(row => start >= row.start && start + evidence.length <= row.end);
  return span ? { span, evidence, start } : null;
}

export function buildLocatedSentenceReviewRepairTask({ narrative, packet, inspection, material, evidence = '', previous = '', compact = false }) {
  if (typeof narrative !== 'string' || packet?.narrativeSha256 !== hash(narrative)
    || packet.progress?.length || !Array.isArray(packet.program) || !packet.program.length || packet.program.some(issue =>
      !issue.paragraphs?.length || issue.locationUnbound || issue.unboundDetails?.length
      || issue.relations?.some(relation => relation.unbound))) return null;
  const originalHan = han(narrative);
  if (originalHan < 500) return null;
  const spans = reviewSentenceSpans(narrative), targets = new Map();
  const issues = (inspection?.qualityResult?.errors || []).filter(issue => ['high', 'critical'].includes(issue.severity));
  if (issues.length !== packet.program.length) return null;
  for (const issue of issues) {
    if (!SENTENCE_LOCAL_CODE.test(issue.code) || issue.relatedExcerpt) return null;
    const details = [...(Array.isArray(issue.details) ? issue.details : []),
      ...(Array.isArray(issue.unsupportedDetails) ? issue.unsupportedDetails : []),
      ...(issue.excerpt ? [issue] : [])];
    if (!details.length) return null;
    const bindings = details.map(detail => ({ detail,
      site: locateSentenceEvidence(narrative, spans, detail, packet.narrativeSha256) }));
    if (bindings.some(({ site }) => !site)) return null;
    // One initial placement is normal narration. If a position-reminder
    // loop is fully localized, edit its later repetitions, not that foothold.
    const edits = issue.code === 'stationary_report_loop' && bindings.length > 1
      ? bindings.sort((left, right) => left.site.start - right.site.start).slice(1) : bindings;
    for (const { detail, site } of edits) {
      const { span } = site;
      if (!targets.has(span.id)) targets.set(span.id, { span, notes: new Map() });
      // An aggregate label describes every sentence's faults, not THIS
      // sentence's faults. Typed findings below already cover this span.
      if (issue.code === 'unsupported_scene_assertion' && typeof detail === 'string'
        && bindings.some(binding => binding.site.span === span && binding.detail?.identity)) continue;
      const fragment = typeof detail?.fragment === 'string' && site.evidence.includes(detail.fragment)
        ? detail.fragment : site.evidence;
      const note = { code: issue.code, problem: issue.code === 'stationary_report_loop'
        ? '开篇已有站位；此处不再重复站着或停着，保留本句其他有效内容。'
        : detail?.identity === '未经结算的身体症状' ? '删除无结算的身体不适和因此耽搁的反应；保留真实所见，不改写成别处不舒服。'
        : issue.code === 'unchosen_contact_action' ? '删去触物动作及它带来的触感，不换成另一动作。'
        : issue.code === 'run_on_sentences' ? '把逗号串接的观察与反应拆成完整短句。'
        : issue.code === 'unsupported_scene_assertion' && detail?.identity?.startsWith('没有现场存在依据')
          ? `删去${detail.fragment}及依赖它的描写；不换成另一物件。`
        : detail?.identity || issue.message,
        ...(fragment.length <= 45 && fragment !== span.original ? { fragment } : {}) };
      targets.get(span.id).notes.set(JSON.stringify(note), note);
    }
  }
  if (!targets.size || targets.size > 4 || targets.size >= spans.length) return null;
  const selected = spans.filter(span => targets.has(span.id));
  const plan = { version: SENTENCE_VERSION, narrative, narrativeSha256: packet.narrativeSha256,
    minimumNarrativeHan: lengthFloor(originalHan),
    targets: selected.map(({ id }) => id), spans: selected };
  plan.planSha256 = sentencePlanHash(plan);
  const neighbor = span => span && !targets.has(span.id) && span.original.length <= 120 ? span.original : undefined;
  const rows = selected.map(span => {
    const index = spans.indexOf(span);
    return { sentence: span.id, original: span.original, problems: [...targets.get(span.id).notes.values()],
      ...(compact ? {} : { before: neighbor(spans[index - 1]), after: neighbor(spans[index + 1]) }) };
  });
  const user = `只修下面的句子，其他文字由程序原样保留。保留有依据的内容，不另加动作、天气、触感或事件。可把过长句拆短，不缩成摘要。\n`
    + repairLengthNote(originalHan, selected.reduce((total, span) => total + han(span.original), 0), plan.minimumNarrativeHan)
    + (previous ? `${previous}\n` : '')
    + `已知材料与行动结算：\n${material}\n`
    + (evidence ? `相关原始来源：\n${evidence}\n` : '')
    + `待修句（原句含错误；邻句不改）：\n${JSON.stringify(rows)}`;
  return { system: LOCATED_SENTENCE_EDITOR_SYSTEM, user, plan };
}

const quoteMarks = text => (text.match(/["“”‘’「」『』]/gu) || []).join('');
const terminal = /[。！？][”’」』]*$/u;

// An assembled patch which only misses length may be inspected as an
// unpublished draft. Never expose it as a successful assembly. Large loss,
// wrong scope, missing lines, or any unvalidated wire stay unusable.
function shortAssembly(plan, narrative, reject, inspectShortened) {
  const candidateHan = han(narrative);
  const originalHan = han(plan.narrative);
  return { ...reject('shortened_local_repair'), candidateHan,
    ...(inspectShortened && candidateHan >= 500 && candidateHan < 620 && candidateHan >= Math.ceil(originalHan * 0.85)
      ? { unpublishedNarrative: narrative } : {}) };
}

export function applyLocatedSentenceReviewRepair(plan, response, { inspectShortened = false } = {}) {
  const reject = reason => ({ valid: false, reason, narrative: plan?.narrative || '', appliedSentences: [] });
  if (!plan || plan.version !== SENTENCE_VERSION || typeof plan.narrative !== 'string'
    || plan.narrativeSha256 !== hash(plan.narrative) || !Array.isArray(plan.targets) || !Array.isArray(plan.spans)
    || plan.planSha256 !== sentencePlanHash(plan)) return reject('stale_plan');
  if (!exactKeys(response, ['replacements']) || !Array.isArray(response.replacements)
    || response.replacements.length !== plan.targets.length) return reject('replacement_schema');
  const registry = new Map(plan.spans.map(span => [span.id, span]));
  const replacements = new Map();
  for (const item of response.replacements) {
    if (!exactKeys(item, ['sentence', 'text'])) return reject('replacement_schema');
    const id = normalizeFindingTargetId(item.sentence), span = registry.get(id);
    if (!span || !plan.targets.includes(id) || replacements.has(id) || typeof item.text !== 'string') return reject('replacement_scope');
    const text = item.text.trim();
    if (!text || /[\r\n]/u.test(text) || /^\[T\d+\]/u.test(text) || reviewSentenceSpans(text).length > 3
      || quoteMarks(text) !== quoteMarks(span.original) || terminal.test(span.original) && !terminal.test(text)) return reject('replacement_scope');
    replacements.set(id, text);
  }
  let narrative = plan.narrative;
  for (const span of [...plan.spans].reverse()) {
    if (narrative.slice(span.start, span.end) !== span.original || hash(span.original) !== span.originalSha256) return reject('stale_plan');
    narrative = narrative.slice(0, span.start) + replacements.get(span.id) + narrative.slice(span.end);
  }
  if (han(narrative) < plan.minimumNarrativeHan) return shortAssembly(plan, narrative, reject, inspectShortened);
  return { valid: true, reason: narrative === plan.narrative ? 'no_change' : 'located_sentences_assembled',
    narrative, appliedSentences: [...plan.targets] };
}

/** A local edit is a program boundary, not merely a promise in a prose
 * prompt. Unknown/global/relational defects must use the full repair task;
 * this helper never truncates a defect list into a partial approval. */
export function buildLocatedReviewRepairTask({ narrative, packet, material, evidence = '', previous = '' }) {
  if (typeof narrative !== 'string' || packet?.narrativeSha256 !== hash(narrative)
    || !Array.isArray(packet.paragraphs) || packet.paragraphs.length < 2 || packet.paragraphs.length > 12
    || !Array.isArray(packet.program) || !packet.program.length || packet.progress?.length
    || packet.program.some(issue => !issue.paragraphs?.length || issue.locationUnbound
      || issue.unboundDetails?.length || issue.relations?.some(relation => relation.unbound))) return null;
  const numbers = [...new Set(packet.program.flatMap(issue => issue.paragraphs))].sort((a, b) => a - b);
  if (!numbers.length || numbers.length > 6 || numbers.length >= packet.paragraphs.length
    || numbers.some(number => !Number.isInteger(number) || number < 1 || !packet.paragraphs[number - 1])) return null;
  for (const part of packet.paragraphs) if (narrative.slice(part.start, part.end) !== part.text) return null;
  const originalHan = han(narrative);
  const plan = { version: 'located-full-review-repair-v1', narrative, narrativeSha256: hash(narrative),
    // Correcting an invented clause may need a little concision. Prevent
    // wholesale compression, not every single lost character. The existing
    // full-scene 500/620/700 gates still run on the assembled final chapter.
    minimumNarrativeHan: lengthFloor(originalHan),
    paragraphs: packet.paragraphs.map(part => ({ ...part, sha256: hash(part.text) })), targets: numbers };
  plan.planSha256 = planHash(plan);
  const targets = numbers.map(number => `P${number}（原${han(packet.paragraphs[number - 1].text)}汉字）`).join('、');
  const user = `局部修订，只返回${targets}的替换段落。其它段落原样锁定；不能缩写、合并或删除它们。\n`
    + `全篇目标仍为1000至1400汉字；本稿已有${originalHan}汉字，修后至少${plan.minimumNarrativeHan}汉字。只在问题句上必要凝练，不压缩全篇，以有依据的细节与人物念头承接，不硬造事件补字。\n`
    + repairLengthNote(originalHan, numbers.reduce((total, number) => total + han(packet.paragraphs[number - 1].text), 0), plan.minimumNarrativeHan)
    + (previous ? `${previous}\n` : '')
    + `本次事实与结算（不是段落顺序）：\n${material}\n`
    + `完整问题清单：\n${renderRepairNotes(packet)}\n`
    + (evidence ? `相关原始来源：\n${evidence}\n` : '')
    + `完整原稿仅此一份，含错误，不是事实来源：\n${renderRepairDraft(packet)}`;
  return { system: LOCATED_REVIEW_EDITOR_SYSTEM, user, plan };
}

export function applyLocatedReviewRepair(plan, response, { inspectShortened = false } = {}) {
  const reject = reason => ({ valid: false, reason, narrative: plan?.narrative || '', appliedParagraphs: [] });
  if (!plan || typeof plan.narrative !== 'string' || plan.narrativeSha256 !== hash(plan.narrative)
    || !Array.isArray(plan.paragraphs) || !Array.isArray(plan.targets)
    || plan.planSha256 !== planHash(plan)) return reject('stale_plan');
  if (!exactKeys(response, ['replacements']) || !Array.isArray(response.replacements)
    || response.replacements.length !== plan.targets.length) return reject('replacement_schema');
  const replacements = new Map();
  for (const item of response.replacements) {
    if (!exactKeys(item, ['paragraph', 'text']) || !Number.isInteger(item.paragraph)
      || !plan.targets.includes(item.paragraph) || replacements.has(item.paragraph)
      || typeof item.text !== 'string' || !item.text.trim() || /\n\s*\n/u.test(item.text)) return reject('replacement_scope');
    replacements.set(item.paragraph, item.text.trim());
  }
  let narrative = plan.narrative;
  for (const part of [...plan.paragraphs].reverse()) {
    if (plan.narrative.slice(part.start, part.end) !== part.text || hash(part.text) !== part.sha256) return reject('stale_plan');
    if (replacements.has(part.number)) narrative = narrative.slice(0, part.start)
      + replacements.get(part.number) + narrative.slice(part.end);
  }
  if (han(narrative) < plan.minimumNarrativeHan) return shortAssembly(plan, narrative, reject, inspectShortened);
  return { valid: true, reason: narrative === plan.narrative ? 'no_change' : 'located_edits_assembled',
    narrative, appliedParagraphs: [...replacements.keys()].sort((a, b) => a - b) };
}
