// Detect corrupted output, not foreign languages as such. A source-grounded
// inscription/name remains legal; unexplained script fragments need repair.
export function findBrokenSentenceLinks(narrative = '') {
  return (String(narrative).match(/[^。！？\n]+[。！？]?/gu) ?? [])
    .map((sentence) => sentence.trim()).filter((sentence) =>
      /既(?:不|没|是|要|能|可)[^。！？]{2,}/u.test(sentence) && !/又|也|还|更|而且/u.test(sentence)
      || /(?:看向|望向|走向|伸向|转向)[，,]/u.test(sentence)
      || /[，,]除了?[^，。！？]{1,24}[。！？]$/u.test(sentence)
        && !/(?:除了?[^。]{0,18}(?:之外|以外)|还有|再也|没有|只剩|找不到)/u.test(sentence));
}

export function findTextIntegrityIssues(narrative = '', source = '') {
  const text = String(narrative);
  const fragments = [...text.matchAll(/[^\p{Script=Han}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\s]{3,}/gu)]
    .map(([value]) => value).filter((value) => !String(source).includes(value));
  if (text.includes('\uFFFD')) fragments.push('\uFFFD');
  const brokenLinks = findBrokenSentenceLinks(text);
  if (!fragments.length && !brokenLinks.length) return [];
  return [{ code: 'unsupported_text_fragment', severity: 'high',
    message: '正文出现损坏字符或被删断的关联句；根据本句原意重写整句，不直接删字符或子句拼接残句。',
    details: [...new Set([...text.split(/(?<=[。！？])/u).filter((sentence) => fragments.some((fragment) => sentence.includes(fragment))).map((sentence) => sentence.trim()), ...brokenLinks])],
  }];
}
