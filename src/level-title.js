const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const same = (left, right) => left.normalize('NFKC').toLowerCase().replace(/\s*[-–—]\s*/gu, '-')
  === right.normalize('NFKC').toLowerCase().replace(/\s*[-–—]\s*/gu, '-');

export function composeLevelTitle(label, alias) {
  const identifier = clean(label);
  const subtitle = clean(alias);
  return identifier && subtitle && !same(identifier, subtitle)
    ? `${identifier} - “${subtitle}”` : identifier || subtitle;
}

/** Old archive records may quote their own identifier as an alias. Fix that
 * only at display time; authored source and saved operation bindings stay exact. */
export function displayLevelTitle({ title, label, slug } = {}) {
  const raw = clean(title);
  const duplicate = raw.match(/^(.*?) +[-–—] +[“"「『]([^”"」』]+)[”"」』]$/u);
  if (duplicate && same(duplicate[1], duplicate[2])) return duplicate[1];
  return raw || clean(label) || clean(slug);
}
