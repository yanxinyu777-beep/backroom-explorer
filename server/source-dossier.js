import { createHash } from 'node:crypto';
import { sourcePageUrl, normalizePageTitle } from './lore-library.js';
import { chooseNarrativeFacts } from './narrative/fact-selection.js';

export const DOSSIER_VERSION = 'source-dossier-v1-independent-edition';
export const DOSSIER_GROUPS = Object.freeze([
  { id: 'environment', label: '空间与感官' }, { id: 'risk', label: '规则与风险' },
  { id: 'routes', label: '路径记载' }, { id: 'documentary', label: '旧记录与推测' },
]);
const clean = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
const decoration = /MS-DOS Prompt|COMMAND\.COM|C:\\WINDOWS|Oxford Languages|点击.{0,8}(?:进入|阅读|关闭)|^\s*打开.{0,12}(?:作者|著作)|@import|font-family:|^\s*(?:资源|生存难度)[：:]\s*\d/iu;
const documentary = /(?:日志|记录|访谈|附录|附记|附加信息|理论|历史|基地|前哨|组织|手记|笔记|通信)/u;
const personal = /(?:^|[。！？])(?:我|我们|他说|她说|有一个人)|我记得|我曾|“[^”]{20,}”/u;
const uncertainty = /可能|推测|据称|据说|似乎|尚未|未知|被认为|报告/u;
function roleFor(entry, text) {
  const heading = entry.section.join('/');
  if (/入口|出口|出入口/u.test(heading)) return 'routes';
  if (entry.role === 'documentary' || documentary.test(heading) || personal.test(text)
    || /理论|阴谋|假说|术语|模拟|研究表明|调查记录|声称|据说/u.test(text)) return 'documentary';
  if (/实体|风险|危险|规则/u.test(heading) || /必须|不得|禁止|不要|不能|危险|淹死|溺亡|失温|毒素|感染/u.test(text)) return 'risk';
  return 'environment';
}
export function dossierId(sourceId, pageTitle) {
  return createHash('sha256').update(`${sourceId}:${normalizePageTitle(pageTitle)}`).digest('hex');
}
function previewFor(text = '') {
  const sentences = text.match(/[^。！？]+[。！？]+/gu) || [];
  return sentences.find((sentence) => sentence.length >= 18 && sentence.length <= 160 && !/第\s*[\d一二三四五六七八九十百]+\s*层/u.test(sentence))
    || '点击阅读这份档案中的完整空间、规则与路径记载。';
}

/** Reading projection only. Never promotes a partial dump into game lore. */
export function buildSourceDossier(record) {
  const m = record?.material;
  if (!m || m.sourceId !== 'fandom-zh' || m.canon !== 'fandom' || m.language !== 'zh'
    || m.url !== sourcePageUrl(m.sourceId, m.pageTitle) || record.completeness?.rawPreserved !== true
    || createHash('sha256').update(m.rawWikitext).digest('hex') !== record.sha256) throw new Error('dossier_source_unverified');
  const groups = DOSSIER_GROUPS.map((group) => ({ ...group, blocks: [] }));
  let omitted = 0; let chars = 0;
  for (const entry of m.entries || []) {
    if (!Array.isArray(entry.section) || entry.role === 'attribution' || entry.kind === 'image-caption') continue;
    const parents = (entry.parentEntryIds || []).map((id) => m.entries.find((item) => item.id === id)).filter(Boolean);
    const noteIds = [...new Set([...(entry.footnoteIds || []), ...parents.flatMap((parent) => parent.footnoteIds || [])])];
    const notes = noteIds.map((id) => m.footnotes.find((note) => note.id === id)).filter(Boolean);
    // Media/template markers are presentation chrome, not source sentences.
    // Removing a marker does NOT make the surrounding paragraph complete.
    const text = clean(entry.contextText || entry.text).replace(/\[(?:图片|未展开模板)[：:][^\]]*\]/gu, '')
      .replace(/\[注:footnote-(\d+)\]/gu, '[注$1]').trim();
    if (!text || text.length < 12 || decoration.test(text)) { omitted++; continue; }
    if (chars + text.length > 65000 || groups.reduce((n, group) => n + group.blocks.length, 0) >= 400) { omitted++; continue; }
    const partial = !entry.resolved || parents.some((parent) => !parent.resolved)
      || notes.some((note) => !note.resolved || !note.defined) || notes.length !== noteIds.length
      || m.sections.some((section) => entry.section.includes(section.title) && section.unresolvedIds?.length > 0);
    const groupId = roleFor(entry, text);
    groups.find((group) => group.id === groupId).blocks.push({ id: entry.id, text, section: entry.section,
      partial, certainty: uncertainty.test(text) ? 'qualified' : 'source-statement',
      notes: notes.map((note) => ({ id: note.id, text: note.text, partial: !note.resolved })),
      sourceRef: { sourceId: m.sourceId, pageTitle: m.pageTitle, revisionId: m.revisionId, entryId: entry.id, url: m.url },
      // Editorial eligibility is not manual world-fact or game approval.
      editorialEligible: !partial && ['environment', 'risk'].includes(groupId) && entry.role === 'source-text'
        && !(text.match(/Level\s+(?:(?:ZH|CN|C)[ -]?)?[+-]?\d+(?:\.\d+)?/giu) || [])
          .some((mention) => clean(mention).toLowerCase() !== clean(m.pageTitle.split('/')[0]).toLowerCase()),
    });
    chars += text.length;
  }
  const unresolved = record.completeness.unresolved || [];
  const redirect = unresolved.find((item) => item.type === 'redirect_page')?.target || '';
  const kind = /^Level\s/iu.test(m.pageTitle) ? 'level' : 'related';
  const previewBlock = groups[0].blocks.find((block) => block.text.length > 60) || groups[0].blocks[0] || groups[1].blocks[0];
  const related = [...new Set((m.links || []).filter((link) => !link.external && link.url && link.target && !link.target.includes(':'))
    .map((link) => link.target.split('#')[0]).filter(Boolean))].filter((title) => title !== m.pageTitle);
  return { version: DOSSIER_VERSION, id: dossierId(m.sourceId, m.pageTitle), sourceId: m.sourceId, canon: m.canon,
    sourceLabel: 'Fandom 中文 · 独立版本', language: 'zh', pageTitle: m.pageTitle, kind, url: m.url,
    revisionId: m.revisionId, revisedAt: m.timestamp, editionDate: m.provenance?.dump?.lastModified || '',
    rawHash: record.sha256, rawChars: m.rawWikitext.length, groups, related, redirect,
    preview: previewBlock ? previewFor(previewBlock.text) : '该条目保留于原始档案，暂无可读片段。',
    credits: (m.attribution || []).map((item) => clean(item.text)).filter(Boolean),
    coverage: { unresolved: unresolved.length, omitted, partial: !record.completeness.compiledComplete, displayChars: chars },
    validatedForGame: false, imagesVerified: false };
}

/** Small, exact-source editorial card. It cannot authorize a turn by itself. */
export function buildDossierFactCard(dossier, { sourceId, canon, region = '', action = '' } = {}) {
  if (dossier?.version !== DOSSIER_VERSION || sourceId !== dossier.sourceId || canon !== dossier.canon) throw new Error('dossier_canon_mismatch');
  const regions = [...new Set(dossier.groups.flatMap((group) => group.blocks.flatMap((block) => block.section)))];
  if (region && !regions.includes(region)) throw new Error('dossier_region_not_found');
  const candidates = dossier.groups.flatMap((group) => group.blocks)
    .filter((block) => block.editorialEligible && (!region || block.section.includes(region)))
    .map((block) => ({ ...block, completeText: [block.text, ...block.notes.map((note) => `注：${note.text}`)].join(' ') }));
  const chosen = chooseNarrativeFacts(candidates.map((block) => block.completeText), action, { count: 8, chars: 3200 }).facts;
  return { sourceId, canon, pageTitle: dossier.pageTitle, region, usage: 'editorial-candidate',
    validatedForGame: false, facts: chosen.flatMap((text) => {
      const block = candidates.find((candidate) => candidate.completeText.replace(/^\d+[.、]\s*/u, '').trim() === text);
      return block ? [{ text: block.completeText, sourceRef: block.sourceRef, certainty: block.certainty }] : [];
    }), images: [], imagesVerified: false };
}
