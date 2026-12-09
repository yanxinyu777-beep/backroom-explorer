import crypto from 'node:crypto';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const present = value => typeof value === 'string' && value.trim().length > 0;
export const SOURCE_CREDIT_TABLE_VERSION = 'retained-exact-file-credit-table-v1';

// This is a literal declaration compiler, not a legal judgement. In particular,
// NC/ND/unknown clauses are not shortened into a different reusable licence.
function declaredLicense(value) {
  const id = String(value || '').trim().replace(/[。.;；]$/u, '').replace(/[\s-]/gu, '').toUpperCase();
  if (id === 'CC0' || id === 'CC01.0') return { license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' };
  const match = id.match(/^CCBY(SA)?(2\.0|3\.0|4\.0)$/u);
  return match ? { license: `CC-BY${match[1] ? '-SA' : ''}-${match[2]}`,
    licenseUrl: `https://creativecommons.org/licenses/by${match[1] ? '-sa' : ''}/${match[2]}/` } : null;
}

function exactSource(level, identity) {
  const source = level?.loreSource;
  return source && source.truncated !== true && present(source.license)
    && ['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion', 'archiveHash'].every(key => present(identity?.[key]))
    && identity.levelSlug === level.slug && identity.sourcePage === level.url && identity.sourcePage === source.url
    && identity.archiveVersion === source.version && identity.archiveHash === hash(JSON.stringify(source))
    && [level.sourceIdentity, source.sourceIdentity].every(value => !value
      || value.sourceId === identity.sourceId && value.canon === identity.canon);
}

/** Each row must explicitly name its file, creator AND licence. No neighbouring
 * row, article licence, manifest flag, caption or page footer can donate them.
 * Input and exact table spans come from the current complete source itself. */
export function inspectRetainedFileTableCredit({ imageUrl, level, sourceIdentity, normalizeUrl } = {}) {
  if (typeof normalizeUrl !== 'function' || !exactSource(level, sourceIdentity)) return null;
  const unresolved = reason => ({ status: 'image-specific-file-declaration-unresolved',
    imageLicenseEvidenceRetained: false, imageLicenseVerified: false, permissionScope: 'this-image',
    imageUrl, sourcePage: sourceIdentity.sourcePage, reason, legalOrSceneApproval: false });
  const text = level.loreSource.license;
  if (text.length > 128 * 1024 || normalizeUrl(imageUrl) !== imageUrl) return null;
  const starts = [...text.matchAll(/(?:^|\s)(?:名称|文件名)\s*[：:]/gu)].map(match => match.index);
  const matches = [];
  for (let index = 0; index < starts.length; index++) {
    const start = starts[index], end = starts[index + 1] ?? text.length;
    const raw = text.slice(start, end);
    if (raw.length > 4000) continue;
    const tags = [...raw.matchAll(/(?:^|\s)(名称|文件名|作者|链接|许可|来源)\s*[：:]\s*/gu)];
    const values = new Map(), fileLinks = []; let ambiguous = false;
    tags.forEach((tag, offset) => {
      const key = tag[1] === '文件名' ? '名称' : tag[1];
      if (values.has(key)) ambiguous = true;
      const value = raw.slice(tag.index + tag[0].length, tags[offset + 1]?.index ?? raw.length).trim();
      values.set(key, value);
      if (key === '链接') fileLinks.push(value);
    });
    if (!fileLinks.some(value => normalizeUrl(value) === imageUrl)) continue;
    if (ambiguous || !['名称', '作者', '链接', '许可'].every(key => present(values.get(key)))
      || values.get('作者').length > 160 || !/^https?:\/\/\S+$/u.test(values.get('链接'))
      || normalizeUrl(values.get('链接')) !== imageUrl) return unresolved('incomplete-or-ambiguous-file-row');
    const declaration = declaredLicense(values.get('许可'));
    if (!declaration || /(?:不得|禁止|不适用|未授权|不允许|仅供学习|非商用|not licensed|not permitted)/iu.test(raw))
      return unresolved('unsupported-or-restricted-file-license');
    const charStart = start + raw.length - raw.trimStart().length;
    const charEnd = end - (raw.length - raw.trimEnd().length);
    matches.push({ creator: values.get('作者'), name: values.get('名称'), ...declaration,
      sourceStatement: text.slice(charStart, charEnd),
      sourceStatementRef: { version: SOURCE_CREDIT_TABLE_VERSION, field: 'loreSource.license', charStart, charEnd,
        textDigest: hash(text), statementDigest: hash(text.slice(charStart, charEnd)),
        sourceIdentity: { ...sourceIdentity }, declaredImageUrl: values.get('链接') } });
  }
  // A file named twice with conflicting declarations is unresolved, not a
  // first-row-wins grant. Identical repeated rows still represent ONE image.
  if (!matches.length) return null;
  if (matches.some(row => row.creator !== matches[0].creator || row.license !== matches[0].license))
    return unresolved('conflicting-file-rows');
  const row = matches[0];
  return { status: 'image-specific-retained-file-table', imageLicenseEvidenceRetained: true,
    imageLicenseVerified: true, permissionScope: 'this-image', imageUrl, sourcePage: sourceIdentity.sourcePage,
    creator: row.creator, creatorLink: '', license: row.license, licenseUrl: row.licenseUrl,
    licenseUrlDerivedFromDeclaredId: true, sourceStatement: row.sourceStatement,
    sourceStatementRef: row.sourceStatementRef, workName: row.name,
    modifications: '未修改原始像素', reuseRequirements: row.license.startsWith('CC0') ? []
      : ['Credit the image creator', 'Link the original source and license', 'Indicate modifications',
        ...(row.license.includes('-SA-') ? ['Share adapted images under the same license'] : [])],
    legalOrSceneApproval: false };
}

export function compileRetainedFileTableCredit(options) {
  const result = inspectRetainedFileTableCredit(options);
  return result?.imageLicenseEvidenceRetained === true ? result : null;
}
