// Exact public origins used by retained wiki sources. Never use a wildcard
// for all Wikidot sites; per-hop DNS/public-address checks remain mandatory.
export const TRUSTED_IMAGE_HOSTS = new Set([
  'backrooms-wiki.wdfiles.com', 'backrooms-wiki.wikidot.com',
  'backrooms-wiki-cn.wdfiles.com', 'backrooms-wiki-cn.wikidot.com',
  'images.unsplash.com', 'lite.imagebed.pro', 'img.imagebed.pro',
  'brsandbox-mini.wikidot.com', 'brsandbox-mini.wdfiles.com',
  'brsandbox-pro.wikidot.com', 'brsandbox-pro.wdfiles.com',
  'backroomssandboxcn.wikidot.com', 'backroomssandboxcn.wdfiles.com',
  'theliminalgallery.com', 'upload.wikimedia.org',
]);

// Existing established file-service aliases only. Newly supported origins
// still require an actual HTTPS URL rather than guessing protocol upgrades.
export const SOURCE_HTTPS_ALIAS_HOSTS = new Set(['backrooms-wiki.wdfiles.com', 'backrooms-wiki-cn.wdfiles.com']);

/** Exact Commons originals only: hash directory / hash-prefix directory /
 * one filename. A trusted host/prefix is not authority for API, thumbnail,
 * archived version, nested directory or encoded path-separator URLs. */
export function isOfficialCommonsOriginalUrl(url) {
  if (!(url instanceof URL) || url.protocol !== 'https:' || url.username || url.password
    || url.hash || url.port && url.port !== '443' || url.hostname !== 'upload.wikimedia.org'
    || !/^\/wikipedia\/commons\/([a-f0-9])\/\1[a-f0-9]\/[^/]+$/u.test(url.pathname)) return false;
  let filename;
  try { filename = decodeURIComponent(url.pathname.split('/').at(-1)); } catch { return false; }
  return Boolean(filename) && filename !== '.' && filename !== '..' && !/[/\\\u0000-\u001f\u007f]/u.test(filename);
}

/** Wikimedia now appends three fixed public attribution parameters to its
 * official imageinfo original URL. Preserve them, do not strip arbitrary
 * query strings or accept a signature/account token under this exception. */
export function isPublicCommonsOriginalTrackingQuery(url) {
  if (!isOfficialCommonsOriginalUrl(url)) return false;
  const expected = { utm_source: 'commons.wikimedia.org', utm_campaign: 'imageinfo', utm_content: 'original' };
  const entries = [...url.searchParams];
  return entries.length === 3 && entries.every(([key, value]) => expected[key] === value)
    && new Set(entries.map(([key]) => key)).size === 3;
}
