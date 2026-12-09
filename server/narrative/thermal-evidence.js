import { currentNarrativeText, isKnowledgeRecallSentence } from './memory-marker.js';
import { currentSourcePresenceFacts } from './referent-authority.js';
import { selectWritingEvidence } from './writing-evidence.js';

// This is a narrow physical contradiction check, not a medical model or a
// ban on describing cold. Positive ambient temperature does not authorize
// literal ice in sweat/water; normal discomfort, fear and imagery stay legal.
const TEMPERATURE = /(?:零下|负|[-－])?[\d０-９零〇一二两三四五六七八九十百]+(?:[.．点][\d０-９零〇一二三四五六七八九]+)?\s*(?:摄氏度|℃|°\s*C)/giu;
const AMBIENT_HEAD = /室内温度|室温|气温|空气温度|环境温度|房间温度|温度/gu;
const COLD_MATERIALS = [
  { family: '汗液', subject: /汗(?:水|珠|液|滴|迹)?|薄汗/u },
  { family: '水体', subject: /水面|池水|海水|水珠|水滴|水汽|积水|流水/u },
];
const FREEZE = /冻住|冻结|结冰|结霜|冻成(?:了)?[^，,。；]{0,6}冰|结成(?:了)?[^，,。；]{0,6}冰/u;

function numberValue(literal) {
  let input = String(literal).normalize('NFKC').replace(/摄氏度|℃|°\s*C/giu, '').trim();
  const negative = /^(?:零下|负|-)/u.test(input);
  input = input.replace(/^(?:零下|负|-)/u, '');
  if (/^\d+(?:\.\d+)?$/u.test(input)) return Number(input) * (negative ? -1 : 1);
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const [integer, fractional = ''] = input.split('点');
  let total = 0; let digit = 0;
  for (const char of integer) {
    if (char in digits) digit = digits[char];
    else if (char === '十' || char === '百') { total += (digit || 1) * (char === '十' ? 10 : 100); digit = 0; }
    else return NaN;
  }
  const decimal = fractional ? Number(`0.${[...fractional].map((char) => digits[char] ?? '').join('')}`) : 0;
  return (total + digit + decimal) * (negative ? -1 : 1);
}

function currentAmbient(facts) {
  const result = [];
  for (const fact of currentSourcePresenceFacts(facts)) {
    for (const sentence of String(fact).split(/[。！？；\n]/u)) {
      for (const match of sentence.matchAll(TEMPERATURE)) {
        const prefix = sentence.slice(0, match.index);
        const head = [...prefix.matchAll(AMBIENT_HEAD)].at(-1);
        if (!head || prefix.length - head.index > 28) continue;
        // A bathtub/pipe temperature is not the room's air temperature.
        const beforeHead = prefix.slice(Math.max(0, head.index - 10), head.index);
        if (head[0] === '温度' && /水|管道|物体|表面|金属|冰柜|冷柜/u.test(beforeHead)) continue;
        const celsius = numberValue(match[0]);
        if (Number.isFinite(celsius)) result.push({ celsius, literal: match[0], evidence: sentence.trim() });
      }
    }
  }
  return result;
}

function literalFreezeOccurrences(value, family) {
  const result = [];
  const pattern = new RegExp(`(?:${family.subject.source})[^，,。！？；]{0,24}(?:${FREEZE.source})`, 'gu');
  for (const sentence of currentNarrativeText(value).split(/[。！？；\n]/u)) {
    if (isKnowledgeRecallSentence(sentence)) continue;
    for (const match of sentence.matchAll(pattern)) {
      const localPrefix = sentence.slice(0, match.index).split(/[，,:：]/u).at(-1);
      const freeze = match[0].match(FREEZE);
      const beforeFreeze = match[0].slice(0, freeze.index);
      // A comparison can govern the predicate AFTER its subject too:
      // "汗水仿佛冻住" is imagery, not a newly settled freezing event.
      const subjectivePredicate = /(?:仿佛|好像|(?<![图画影神雕塑肖摄录])像(?:是)?|如同|宛如|好似|犹如|似乎|也许|或许|可能)[^，,]{0,16}$/u.test(beforeFreeze);
      const denial = beforeFreeze.match(/(?:没有|并未|没|不会|未曾|不再|不是|并非|不)[^，,]{0,5}$/u);
      const doubleDenial = /(?:不是|并非|并不是)[^，,]{0,3}(?:没有|没|不会|不再|不)$/u.test(beforeFreeze);
      if (/(?:若|如果|假如|倘若|要是|希望|也许|可能|恐怕|仿佛|像|如同|好似|似乎)[^，,]{0,40}$/u.test(localPrefix)
        || subjectivePredicate
        || denial && !doubleDenial && !/^不(?:但|仅|只)/u.test(denial[0])) continue;
      result.push({ evidence: sentence.trim(), fragment: match[0] });
    }
  }
  return result;
}

export function findThermalGroundingIssues(narrative = '', card = {}) {
  const all = card.validationFacts ?? card.levelFacts?.validationFacts ?? card.levelFacts?.allowedFacts ?? [];
  const facts = selectWritingEvidence(all, card, { maxFacts: Infinity }).facts;
  const ambient = currentAmbient(facts);
  // A range/ambiguous scene that includes cold conditions is not a proved
  // contradiction. Missing evidence also never means "the room is warm".
  if (!ambient.length || ambient.some(({ celsius }) => celsius < 5)) return [];
  const settled = [...(card.actionResolution?.authorized === true
    ? [card.result, card.authorizedConsequence, card.eventConstraint] : []),
    card.protagonist?.condition].filter((value) => typeof value === 'string');
  const currentAuthority = currentSourcePresenceFacts([...facts, ...settled]);
  const errors = [];
  for (const family of COLD_MATERIALS) {
    // Explicit source anomalous laws / already-settled effects remain valid.
    // An unrelated frozen wall or an old literary draft grants no authority.
    if (currentAuthority.some((fact) => literalFreezeOccurrences(fact, family).length)) continue;
    const occurrences = literalFreezeOccurrences(narrative, family);
    if (!occurrences.length) continue;
    errors.push({ code: 'unsupported_thermal_effect', severity: 'high',
      message: `真实环境为${ambient[0].literal}，正文却把${family.family}写成已冻住或结冰；保留正常冷感和本句正确内容，不凭空制造冻结结果。`,
      details: occurrences.map(({ evidence }) => evidence),
      thermalEvidence: { source: ambient.map(({ evidence }) => evidence), family: family.family,
        occurrences, grantsMedicalConclusion: false } });
  }
  return errors;
}
