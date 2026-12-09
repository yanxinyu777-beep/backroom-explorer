import crypto from 'node:crypto';

export const REPAIR_PACKET_VERSION = 'bound-paragraph-repair-notes-v2-exact-span-locations';
export const REPAIR_TASK_CHARACTER_LIMIT = 9000;

function paragraphsOf(text) {
  let cursor = 0;
  return text.split(/\n\s*\n+/u).filter(raw => raw.trim()).map((raw, index) => {
    const rawStart = text.indexOf(raw, cursor); const value = raw.trim();
    const start = rawStart + raw.indexOf(value); cursor = rawStart + raw.length;
    return { number: index + 1, start, end: start + value.length, text: value };
  });
}

// Preserve the complete defect list in memory/diagnostics, but refer to the
// ONE original draft by paragraph. Repeating a long faulty paragraph inside
// five overlapping JSON errors trains a weak repair call to repeat it again.
// These are location notes, never authorization to delete/approve any prose.
export function compileRepairPacket(narrative = '', inspection = {}, progressIssues = []) {
  const text = String(narrative); const paragraphs = paragraphsOf(text);
  const narrativeSha256 = crypto.createHash('sha256').update(text).digest('hex');
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const literalKeys = ['evidence', 'excerpt', 'original', 'fragment'];
  const located = value => paragraphs.filter(part => typeof value === 'string' && value.trim()
    && (part.text.includes(value.trim()) || value.includes(part.text))).map(part => part.number);
  const dividesSurrogate = offset => offset > 0 && offset < text.length
    && /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]);
  const position = (value, ownerHash) => {
    if (!value || typeof value !== 'object') return { status: 'absent' };
    if (ownerHash !== undefined && ownerHash !== narrativeSha256
      || value.narrativeSha256 !== undefined && value.narrativeSha256 !== narrativeSha256) return { status: 'invalid' };
    const supplied = value.start !== undefined || value.end !== undefined
      || value.paragraphStart !== undefined || value.paragraphEnd !== undefined
      || value.paragraphSha256 !== undefined || value.originalSha256 !== undefined;
    if (!supplied) return { status: 'absent' };
    const { start, end } = value;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length
      || dividesSurrogate(start) || dividesSurrogate(end)) return { status: 'invalid' };
    const literal = text.slice(start, end);
    if (!literalKeys.some(key => typeof value[key] === 'string' && value[key] === literal)) return { status: 'invalid' };
    const parent = paragraphs.find(part => start >= part.start && end <= part.end);
    if (!parent || value.paragraph !== undefined && value.paragraph !== parent.number
      || value.paragraphStart !== undefined && value.paragraphStart !== parent.start
      || value.paragraphEnd !== undefined && value.paragraphEnd !== parent.end
      || value.paragraphSha256 !== undefined && value.paragraphSha256 !== digest(parent.text)
      || value.originalSha256 !== undefined && value.originalSha256 !== digest(literal)) return { status: 'invalid' };
    return { status: 'bound', parent };
  };
  const collect = (value, numbers, unbound, context = { status: 'absent' }, location = { invalid: false }) => {
    if (typeof value === 'string') {
      if (!value.trim()) return;
      // Once a typed span identifies one occurrence, equal excerpts and
      // fragments within its parent cannot expand it to identical text in
      // another paragraph. Truly separate legacy details remain independent.
      const at = context.status === 'invalid' ? []
        : context.status === 'bound' && context.parent.text.includes(value.trim())
          ? [context.parent.number] : located(value);
      if (at.length) at.forEach(number => numbers.add(number));
      else if (value.trim()) unbound.add(value.trim());
    } else if (Array.isArray(value)) value.forEach(item => collect(item, numbers, unbound, context, location));
    else if (value && typeof value === 'object') {
      const ownPosition = position(value);
      const local = context.status === 'invalid' || ownPosition.status === 'absent' ? context : ownPosition;
      if (local.status === 'bound') numbers.add(local.parent.number);
      if (local.status === 'invalid') location.invalid = true;
      // Index arrays from the deterministic inspector are zero-based.
      for (const index of local.status !== 'invalid' && Array.isArray(value.paragraphIndices) ? value.paragraphIndices : []) if (Number.isInteger(index)
        && paragraphs[index]) numbers.add(index + 1);
      for (const key of ['paragraphs', ...literalKeys]) {
        if (Object.hasOwn(value, key)) collect(value[key], numbers, unbound, local, location);
      }
    }
  };
  const program = (inspection.qualityResult?.errors || [])
    .filter(issue => ['high', 'critical'].includes(issue.severity)).map(issue => {
      const numbers = new Set(); const unbound = new Set(); const location = { invalid: false };
      const context = position(issue);
      if (context.status === 'bound') numbers.add(context.parent.number);
      if (context.status === 'invalid') location.invalid = true;
      collect(issue.details, numbers, unbound, context, location);
      for (const key of literalKeys) if (Object.hasOwn(issue, key)) collect(issue[key], numbers, unbound, context, location);
      const relations = (issue.unsupportedDetails || []).map(detail => {
        const detailNumbers = new Set(); const detailUnbound = new Set(); const detailLocation = { invalid: false };
        collect(detail, detailNumbers, detailUnbound, context, detailLocation);
        const at = [...detailNumbers].sort((a, b) => a - b);
        at.forEach(number => numbers.add(number));
        detailUnbound.forEach(value => unbound.add(value));
        if (detailLocation.invalid) location.invalid = true;
        const fragment = typeof detail.fragment === 'string' && detail.fragment.trim()
          && at.some(number => paragraphs[number - 1].text.includes(detail.fragment)) ? detail.fragment : '';
        return { paragraphs: at, identity: detail.identity || '',
          ...(!at.length || detailLocation.invalid ? { unbound: true } : {}),
          ...(fragment && !detailLocation.invalid ? { fragment } : {}),
          ...(detail.surface ? { surface: detail.surface } : {}),
          ...(detail.property ? { property: detail.property } : {}),
          ...(detail.event ? { event: detail.event } : {}) };
      });
      const shortTargets = /^(?:unauthorized_|unchosen_|unowned_)/u.test(issue.code)
        && context.status !== 'invalid' && Array.isArray(issue.details)
        ? [...new Set(issue.details.filter(value => typeof value === 'string' && value.trim()
          && value.length <= 45 && located(value).length
          && !paragraphs.some(part => part.text === value)
          && (context.status !== 'bound' || context.parent.text.includes(value))))].slice(0, 3) : [];
      return { code: issue.code, message: issue.message,
        paragraphs: [...numbers].sort((a, b) => a - b),
        ...(shortTargets.length ? { shortTargets } : {}),
        ...(location.invalid ? { locationUnbound: true } : {}),
        ...(relations.length ? { relations } : {}),
        ...(unbound.size ? { unboundDetails: [...unbound] } : {}) };
    });
  const progress = progressIssues.map(issue => {
    const firstNumbers = new Set(); const secondNumbers = new Set(); const unbound = new Set();
    const firstPosition = position(issue.first, issue.narrativeSha256);
    const secondPosition = position(issue.second, issue.narrativeSha256);
    const firstLocation = { invalid: firstPosition.status === 'invalid' };
    const secondLocation = { invalid: secondPosition.status === 'invalid' };
    if (firstPosition.status === 'bound') firstNumbers.add(firstPosition.parent.number);
    if (secondPosition.status === 'bound') secondNumbers.add(secondPosition.parent.number);
    // The span has already been checked against its relationship's complete
    // narrative binding. Do not re-check it without that owner hash and let
    // a locally matching span override an invalid whole-text context.
    collect(issue.first?.original, firstNumbers, unbound, firstPosition, firstLocation);
    collect(issue.second?.original, secondNumbers, unbound, secondPosition, secondLocation);
    const first = [...firstNumbers].sort((a, b) => a - b); const second = [...secondNumbers].sort((a, b) => a - b);
    return { kind: issue.kind, firstParagraphs: first, secondParagraphs: second, reason: issue.reason,
      ...(!first.length || !second.length || firstLocation.invalid || secondLocation.invalid ? { unbound: true } : {}),
      ...(unbound.size ? { unboundDetails: [...unbound] } : {}) };
  });
  return { version: REPAIR_PACKET_VERSION,
    narrativeSha256,
    paragraphs, program, progress,
    inputDefectCount: program.length + progress.length, droppedDefectCount: 0 };
}

const at = numbers => numbers.length ? numbers.map(number => `P${number}`).join('、') : '全篇/定位待核';

export function renderRepairNotes(packet) {
  const lines = packet.program.map(issue => `- ${issue.code}（${at(issue.paragraphs)}）：${issue.message}`
    + (issue.shortTargets?.length ? ` 具体原句片段=${JSON.stringify(issue.shortTargets)}` : '')
    + (issue.locationUnbound ? '（定位未确认，结合完整原稿核对，不猜原句。）' : '')
    + (issue.relations?.length ? ` 具体关系：${issue.relations.map(relation =>
      `${at(relation.paragraphs)} ${relation.identity}${relation.surface ? `，对象=${relation.surface}` : ''}`
      + `${relation.fragment && relation.fragment.length <= 120 && !relation.paragraphs.some(number => packet.paragraphs[number - 1].text === relation.fragment) ? `，问题片段=${JSON.stringify(relation.fragment)}` : ''}`
      + `${relation.property ? `，属性=${relation.property}` : ''}${relation.event ? `，事件=${relation.event}` : ''}`).join('；')}` : '')
    + (issue.unboundDetails?.length ? ` 尚未定位的原始反馈：${JSON.stringify(issue.unboundDetails)}` : ''));
  lines.push(...packet.progress.map(issue => `- 关联两段 ${at(issue.firstParagraphs)}→${at(issue.secondParagraphs)}（${issue.kind}）：${issue.reason}`
    + (issue.unbound ? '（定位未确认，结合完整原稿核对，不猜原句。）' : '')
    + (issue.unboundDetails?.length ? ` 尚未定位的原始反馈：${JSON.stringify(issue.unboundDetails)}` : '')));
  return lines.join('\n') || '没有可定位的额外诊断；仍须遵守事实、行动和篇幅要求。';
}

export function renderRepairDraft(packet) {
  return packet.paragraphs.map(part => `[P${part.number}]\n${part.text}`).join('\n\n');
}
