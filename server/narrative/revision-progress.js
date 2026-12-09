import crypto from 'node:crypto';
import { editorialMetrics } from './editorial-policy.js';

// Paragraph boundaries affect the structure gate. Discarding ALL whitespace
// made a valid reflow collide with the rejected draft and waste every retry.
const fingerprint = (text) => crypto.createHash('sha256').update(String(text)
  .split(/\n\s*\n+/u).map((part) => part.replace(/\s+/gu, '')).join('\n\n')).digest('hex');
const han = (text) => String(text).match(/\p{Script=Han}/gu)?.length ?? 0;
const similes = /(?:(?<![图画影神雕塑肖摄录])像|仿佛|如同|宛如|好似|仿若|俨然|似的)/gu;

export function revisionMetrics(scene, inspection) {
  const text = String(scene.narrative || '');
  const defects = {};
  for (const issue of inspection.qualityResult?.errors ?? []) {
    if (!['high', 'critical'].includes(issue.severity)) continue;
    let amount = Math.max(1, issue.details?.length || 1);
    if (issue.code === 'simile_overuse') amount = Math.max(1, (text.match(similes)?.length || 0) - 4);
    if (issue.code === 'first_person_pronoun_overuse') amount = Math.max(1, (text.match(/我/gu)?.length || 0) - Math.max(14, Math.ceil(han(text) / 80)));
    if (issue.code === 'narrative_too_short') amount = Math.max(1, 500 - han(text));
    if (issue.code === 'narrative_under_literary_floor') amount = Math.max(1, 620 - han(text));
    if (issue.code === 'dynamic_phrase_repetition') amount = (issue.details ?? []).reduce((sum, entry) => sum + Math.max(1, (entry.count || 1) - 4), 0) || 1;
    if (issue.code === 'action_microloop') amount = (issue.details ?? []).reduce((sum, entry) => sum + Math.max(1, entry.total || 1) + Math.max(1, entry.paragraphCount || 1), 0) || 1;
    if (issue.code === 'body_channel_overuse' && issue.channels?.length) {
      const total = issue.channels.reduce((sum, channel) => sum + channel.count, 0);
      amount = Math.max(0, total - 14) + issue.channels.reduce((sum, channel) => sum + Math.max(0, channel.count - 5), 0);
    }
    defects[issue.code] = amount;
  }
  const check = inspection.clicheCheck;
  for (const kind of ['cliches', 'mechanical']) {
    if (['high', 'severe'].includes(check?.[kind]?.severity)) defects[`cliche_${kind}`] = Math.max(1, check[kind].issues?.length || 1);
  }
  return { digest: fingerprint(text), han: han(text), defects, editorial: editorialMetrics(text, inspection.qualityResult?.warnings ?? []), passed: inspection.passed };
}

// A higher scalar score cannot pay for a new factual violation. Every
// accepted version must improve a measured defect without worsening another.
// This is a convergence guard, not proof of literary taste.
export function compareRevision(previous, candidate, seen = new Set()) {
  if (candidate.digest === previous.digest || seen.has(candidate.digest)) return { accepted: false, reason: 'repeated_candidate', improved: [], regressed: [] };
  // An empty/malformed draft is not a usable baseline. Any non-empty chapter
  // is objective recovery even if its first readable form still has defects;
  // accepting it lets the remaining bounded calls perform local repairs.
  if (previous.han === 0 && candidate.han > 0) {
    return { accepted: true, reason: 'recovered_missing_content', improved: ['narrative_missing'], regressed: [] };
  }
  const regressed = Object.entries(candidate.defects).filter(([code, amount]) => amount > (previous.defects[code] || 0)).map(([code]) => code);
  const improved = Object.entries(previous.defects).filter(([code, amount]) => (candidate.defects[code] || 0) < amount).map(([code]) => code);
  // Length improvement inside the same missing-content defect must not be
  // cancelled by crossing 500 into the stricter 620-character display floor.
  const lengthCodes = new Set(['narrative_too_short', 'narrative_under_literary_floor']);
  const bothShort = Object.keys(previous.defects).some((code) => lengthCodes.has(code)) && candidate.han > previous.han && candidate.han < 620;
  const harmful = regressed.filter((code) => !(bothShort && lengthCodes.has(code)));
  // More words cannot pay for a new hard defect. A rejected candidate may be
  // used as a bounded repair base, but never replaces the best draft until
  // the newly introduced report/repetition/action errors are removed.
  if (harmful.length) return { accepted: false, reason: 'regression', improved, regressed: harmful };
  if (previous.passed && candidate.passed) {
    const oldStyle = previous.editorial ?? {};
    const newStyle = candidate.editorial ?? {};
    const styleRegressed = Object.keys(newStyle).filter((code) => newStyle[code] > (oldStyle[code] || 0));
    const styleImproved = Object.keys(oldStyle).filter((code) => (newStyle[code] || 0) < oldStyle[code]);
    const targetLengthImproved = Math.min(candidate.han, 680) > Math.min(previous.han, 680);
    const targetLengthRegressed = Math.min(candidate.han, 680) < Math.min(previous.han, 680);
    if (!styleRegressed.length && !targetLengthRegressed && targetLengthImproved) {
      return { accepted: true, reason: 'target_length_improvement', improved: ['narrative_target_length'], regressed: [] };
    }
    if (styleRegressed.length || !styleImproved.length) return { accepted: false, reason: 'no_editorial_improvement', improved: [], regressed: styleRegressed };
    return { accepted: true, reason: 'editorial_improvement', improved: styleImproved, regressed: [] };
  }
  if (!improved.length && !candidate.passed) return { accepted: false, reason: 'no_measured_improvement', improved, regressed: [] };
  return { accepted: true, reason: candidate.passed ? 'quality_passed' : 'measured_improvement', improved, regressed: [] };
}

export function focusRevision(inspection, attempt) {
  const errors = inspection.qualityResult?.errors ?? [];
  const blocking = errors.filter((issue) => ['high', 'critical'].includes(issue.severity));
  const factual = blocking.filter((issue) => /^(?:unauthorized|unchosen|unowned|unsupported|meta_|source_|style_example|system_|instruction_)/u.test(issue.code));
  const structure = blocking.filter((issue) => /repetition|microloop|body_|narrative_(?:too_short|under_literary_floor|report_voice)|reassurance/u.test(issue.code));
  const selected = factual.length ? factual : attempt === 2 && structure.length ? structure : blocking;
  return { ...inspection.qualityResult, errors: selected.length ? selected : errors };
}

export function rejectedRevisionFeedback(previous) {
  if (!previous || previous.accepted !== false) return '';
  const guidance = {
    non_action_reassurance_loop: '不要新增没触碰、未移动等守规声明',
    future_choice_takeover: '不要替玩家写下一步决定，正文停在本轮结果上',
    explanatory_overreach: '不要把猜测写成承重机制、空间规则或物件职责',
    cognitive_reassurance_loop: '不要把各段再次写成猜测和谨慎，保留已经得到的具体认识',
    memory_repetition: '不要重复同一回忆',
    first_person_missing: '保留主人公用我亲口讲述',
    unsupported_scene_assertion: '不能新增材料没有的物件、空间或材质',
    unsupported_thermal_effect: '保留当前真实温度，不把正常凉感写成汗水或水体结冰',
    settled_outcome_repetition: '不再换词重说同一次行动结果，保留不同事实带来的处境变化',
    unowned_held_item: '不能把现场物件写成已经拿到手中',
    simile_overuse: '比较词合计不超过四处，不轮换同义比喻',
    narrative_report_voice: '不要写设定分析、合规汇报和待验证报告',
  };
  const failures = (previous.regressed ?? []).slice(0, 2).map((code) => guidance[code] || `保留原稿正确部分，避免新增错误（${code}）`);
  return `上一候选已丢弃，当前提供的是保留稿。${failures.length ? `上次退步原因：${failures.join('；')}。` : '上次没有减少缺陷；不能只替换同义词，按本次目标改变段落的具体内容。'}`;
}

// A promising but too-short draft is never published or made the best draft.
// A remaining slot may repair it, provided its factual checks did not regress.
export function canFinishRejectedRevision(decision) {
  const repairable = new Set(['narrative_under_literary_floor', 'narrative_too_short', 'paragraph_first_person_overuse', 'first_person_pronoun_overuse', 'simile_overuse', 'paragraph_lead_repetition', 'unauthorized_relocation', 'source_verbatim_copy', 'future_choice_takeover', 'non_action_reassurance_loop', 'explanatory_overreach']);
  return decision?.reason === 'regression' && decision.improved?.length > 0
    && decision.regressed?.length > 0 && decision.regressed.every((code) => repairable.has(code));
}
