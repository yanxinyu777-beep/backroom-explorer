const number = '[\\d０-９一二三四五六七八九十百千零两]+(?:[.点][\\d一二三四五六七八九零]+)?';
const unit = '(?:毫米|厘米|公分|公里|米每分|米|分钟|秒钟|秒|小时|摄氏度|℃|度|%|％|毫升|升)';
const count = '(?:盏|道|个|块|排|根|条|扇|级|层|处|步|格|间|滴|团|缕|只|次|遍|阶|座|圈)';
const many = '(?:[3-9３-９]|[1-9１-９]\\d+|[一二两]?十[一二三四五六七八九]?|[三四五六七八九百千][一二三四五六七八九十百千零]*)';
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const anchors = (value) => [...segmenter.segment(value)].filter(({ isWordLike, segment }) => isWordLike
  && /^[\p{Script=Han}]{2,}$/u.test(segment) && !/^(?:这里|那里|一个|可以|没有|看见|看到|出现|位于|高出|周围|多少|超过|左右|已经|仍然)$/u.test(segment)).map(({ segment }) => segment);

export function unsupportedMeasurements(narrative = '', facts = []) {
  const patterns = [new RegExp(`${number}\\s*${unit}`, 'gu'), new RegExp(`第\\s*${number}\\s*${count}`, 'gu'), new RegExp(`(?<!第)${many}\\s*${count}`, 'gu')];
  const sourceClauses = facts.flatMap((fact) => String(fact).split(/[。！？；]/u));
  const unsupported = [];
  for (const clause of String(narrative).split(/[。！？；]/u)) {
    for (const pattern of patterns) for (const match of clause.matchAll(pattern)) {
      const value = match[0];
      const localAnchors = anchors(clause.replace(value, ''));
      // A matching number alone is not enough: it must describe a shared
      // object in the source. This is conservative evidence, not NLP proof.
      const grounded = sourceClauses.some((source) => source.includes(value) && localAnchors.some((anchor) => source.includes(anchor)));
      if (!grounded) unsupported.push(value);
    }
  }
  return unsupported;
}
