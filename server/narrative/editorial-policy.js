// Counts are editing signals, not proof of repetition or bad literature.
// Actual repeated phrases/actions, missing length and factual violations are
// still hard failures. This policy applies to every level and generation path.
export const EDITORIAL_CODES = new Set([
  'focal_word_repetition',
  'paragraph_first_person_overuse', 'first_person_pronoun_overuse',
  'lexical_repetition',
  'simile_overuse',
]);

export function separateEditorialSignals(errors, warnings) {
  for (let index = errors.length - 1; index >= 0; index--) {
    if (!EDITORIAL_CODES.has(errors[index].code)) continue;
    const [issue] = errors.splice(index, 1);
    warnings.push({ ...issue, severity: 'low', category: 'editorial' });
  }
}

export function hasEditorialSignals(inspection) {
  return (inspection.qualityResult?.warnings ?? []).some((issue) => EDITORIAL_CODES.has(issue.code));
}

export function editorialMetrics(text = '', warnings = []) {
  const result = {};
  for (const issue of warnings.filter((item) => EDITORIAL_CODES.has(item.code))) {
    let count = 1;
    if (issue.code === 'simile_overuse') count = Math.max(1, (text.match(/(?:(?<![图画影神雕塑肖摄录])像|仿佛|如同|宛如|好似|仿若|俨然|似的)/gu)?.length || 0) - 4);
    if (issue.code === 'focal_word_repetition') count = (issue.details ?? []).reduce((sum, item) => sum + Math.max(0, (item.count || 0) - 4), 0) || 1;
    if (issue.code === 'first_person_pronoun_overuse') count = Math.max(1, (text.match(/我/gu)?.length || 0) - Math.max(14, Math.ceil((text.match(/\p{Script=Han}/gu)?.length || 0) / 80)));
    if (issue.code === 'paragraph_first_person_overuse') {
      const paragraphs = text.split(/\n\s*\n/u).filter(Boolean);
      count = Math.max(1, paragraphs.filter((p) => p.trim().startsWith('我')).length - Math.floor(paragraphs.length * 0.4));
    }
    result[issue.code] = count;
  }
  return result;
}

// At most two paragraphs; never reconstruct an otherwise valid chapter just
// to hit a pronoun quota. A failed suggestion leaves the original intact.
export function planEditorialRepairs(narrative, warnings = []) {
  const paragraphs = String(narrative).split(/\n\s*\n/u).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length < 5) return null;
  const names = warnings.find((issue) => issue.code === 'focal_word_repetition')?.details?.map((item) => item.term).filter(Boolean) ?? [];
  const ranked = paragraphs.map((original, index) => ({ index, original,
    score: Math.max(0, (original.match(/我/gu)?.length || 0) - 2)
      + Math.max(0, (original.match(/像|仿佛|如同|宛如/gu)?.length || 0) - 1)
      + names.filter((name) => original.includes(name)).length,
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 2);
  if (!ranked.length) return null;
  return { paragraphs, targets: ranked.sort((a, b) => a.index - b.index).map(({ index, original }) => ({ index, original,
    minimumHan: original.match(/\p{Script=Han}/gu)?.length || 0,
    reasons: ['删去重复解释同一发现的句子，用尚未展开的具体关系充实此段；事实、动作和段落作用保持不变。', '主语清楚处自然省略代词，比喻保留最准确的一处；必要的对象名称不要改成含混别称，也不要机械删字。'],
  })) };
}
