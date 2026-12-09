import { buildSourceContract, isCompleteSourceText, isPhysicalSourceObjectOccurrence, SOURCE_CONTRACT_VERSION } from '../source-contract.js';
import { selectSceneSource } from '../scene-source.js';

export const LEVEL_FACTS_VERSION = '2026-07-10.level-facts.v1';

const INTERNAL_TERMS = Object.freeze([
  '内部',
  '房间',
  '客房',
  '大厅',
  '走廊',
  '通道',
  '过道',
  '平台',
  '楼梯',
  '街道',
  '道路',
  '建筑',
  '水池',
  '岛屿',
  '崖壁',
  '区域',
]);

const OBSERVATION_TERMS = Object.freeze([
  '观察点',
  '观察室',
  '观察窗',
  '瞭望台',
  '制高点',
  '窗口',
  '看台',
]);

const PATH_TERMS = Object.freeze([
  '走廊',
  '通道',
  '过道',
  '楼梯',
  '街道',
  '道路',
  '路径',
  '路线',
  '门',
  '入口',
  '出口',
]);

const TEXTUAL_SPATIAL_RULES = Object.freeze([
  { canonical: '入口', kind: 'spatial', pattern: /入口|进入点|起点/gu },
  { canonical: '出口', kind: 'spatial', pattern: /出口|逃生口|离开点/gu },
  { canonical: '走廊', kind: 'spatial', pattern: /走廊|长廊/gu },
  { canonical: '通道', kind: 'spatial', pattern: /通道|过道/gu },
  { canonical: '楼梯', kind: 'spatial', pattern: /楼梯|阶梯|台阶/gu },
  { canonical: '平台', kind: 'spatial', pattern: /平台/gu },
  { canonical: '房间', kind: 'spatial', pattern: /房间|客房/gu },
  { canonical: '大厅', kind: 'spatial', pattern: /大厅/gu },
  { canonical: '观察点', kind: 'observation', pattern: /观察点|观察室|观察窗/gu },
  { canonical: '瞭望台', kind: 'observation', pattern: /瞭望台|制高点|看台/gu },
  { canonical: '街道', kind: 'spatial', pattern: /街道|道路/gu },
  { canonical: '建筑', kind: 'spatial', pattern: /建筑|楼房|住宅/gu },
  { canonical: '水池', kind: 'spatial', pattern: /水池|泳池|浅池/gu },
]);

function normalize(value = '') {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
}

function comparable(value = '') {
  return normalize(value).toLocaleLowerCase('en-US');
}

function unique(values = []) {
  const result = [];
  const seen = new Set();
  for (const value of values) {
    const normalized = normalize(value);
    const key = comparable(normalized);
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

function hash(value = '') {
  let result = 0x811c9dc5;
  for (const char of String(value)) {
    result ^= char.codePointAt(0) ?? 0;
    result = Math.imul(result, 0x01000193) >>> 0;
  }
  return result.toString(36);
}

export function makeStableLevelId(namespace, ...parts) {
  const normalizedNamespace = normalize(namespace) || 'level';
  const signature = parts.map((part) => comparable(part)).join('|');
  return `${normalizedNamespace}:${hash(signature)}`;
}

function sourceDescriptor(level, levelId) {
  const primary = normalize(level?.sources?.primary ?? level?.url ?? level?.sourceUrl);
  const source = normalize(level?.summarySource ?? level?.sourceLabel ?? (primary ? 'wiki' : 'level-data'));
  return {
    source,
    sourceRef: primary || `level:${levelId}`,
  };
}

function sourceText(level = {}) {
  const selected = selectSceneSource(level);
  return [
    ...selected.summary,
    ...selected.blocks,
  ]
    .map((part) => normalize(part))
    .filter(Boolean)
    .join('\n');
}

function sentenceExcerpt(text = '', index = 0, length = 0) {
  const prefix = text.slice(0, Math.max(0, index));
  const boundaries = [...prefix.matchAll(/[。！？；\n]/gu)];
  const start = boundaries.length > 0 ? (boundaries.at(-1)?.index ?? -1) + 1 : 0;
  const punctuation = /[。！？；\n]/gu;
  punctuation.lastIndex = Math.max(index + length, start);
  const match = punctuation.exec(text);
  const end = match ? match.index + match[0].length : text.length;
  const excerpt = normalize(text.slice(start, end));
  return isCompleteSourceText(excerpt) ? excerpt : '';
}

function makeEvidence({ kind, canonical, source, sourceRef, excerpt = '', polarity = 'positive' }) {
  const normalizedKind = normalize(kind) || 'level-data';
  const normalizedCanonical = normalize(canonical);
  const normalizedSource = normalize(source) || 'level-data';
  const normalizedSourceRef = normalize(sourceRef) || 'unknown';
  const normalizedExcerpt = normalize(excerpt);
  if (!normalizedExcerpt || !isCompleteSourceText(normalizedExcerpt)) return null;
  return {
    evidenceId: makeStableLevelId(
      'evidence',
      normalizedKind,
      normalizedCanonical,
      normalizedSource,
      normalizedSourceRef,
      normalizedExcerpt,
      polarity,
    ),
    kind: normalizedKind,
    canonical: normalizedCanonical,
    source: normalizedSource,
    sourceRef: normalizedSourceRef,
    excerpt: normalizedExcerpt,
    polarity: polarity === 'negated' ? 'negated' : 'positive',
  };
}

function evidenceKey(entry) {
  return [
    entry.kind,
    comparable(entry.canonical),
    entry.source,
    entry.sourceRef,
    entry.excerpt,
    entry.polarity,
  ].join('|');
}

function sortEvidence(entries = []) {
  return [...entries]
    .filter(Boolean)
    .sort((left, right) => evidenceKey(left).localeCompare(evidenceKey(right), 'en-US'));
}

function collectContractEvidence(contract, fallbackSource) {
  if (!contract || !Array.isArray(contract.evidence)) return [];
  return contract.evidence
    .map((entry) => {
      const canonical = normalize(entry?.canonical);
      if (!canonical) return null;
      return makeEvidence({
        kind: entry.kind,
        canonical,
        source: entry.source ?? fallbackSource.source,
        sourceRef: entry.sourceRef ?? fallbackSource.sourceRef,
        excerpt: entry.excerpt,
        polarity: entry.polarity,
      });
    })
    .filter(Boolean);
}

function collectTextualSpatialEvidence(text, source) {
  if (!text) return [];
  const evidence = [];
  for (const rule of TEXTUAL_SPATIAL_RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      if (!isPhysicalSourceObjectOccurrence(text, match.index ?? -1, match[0])) continue;
      evidence.push(
        makeEvidence({
          kind: rule.kind,
          canonical: rule.canonical,
          source: source.source,
          sourceRef: source.sourceRef,
          excerpt: sentenceExcerpt(text, match.index ?? 0, match[0].length),
        }),
      );
    }
  }
  return evidence;
}

function uniqueEvidence(entries = []) {
  const result = [];
  const seen = new Set();
  for (const entry of sortEvidence(entries)) {
    const key = evidenceKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

function includesTerm(name, terms) {
  const candidate = comparable(name);
  return terms.some((term) => candidate.includes(comparable(term)));
}

function evidenceForName(evidence, name) {
  const target = comparable(name);
  return evidence.filter((entry) => entry.polarity === 'positive' && comparable(entry.canonical) === target);
}

function makeFact(levelId, kind, name, evidence) {
  const normalizedEvidence = uniqueEvidence(evidence);
  if (!name || normalizedEvidence.length === 0) return null;
  const firstEvidence = normalizedEvidence[0];
  return {
    factId: makeStableLevelId('fact', levelId, kind, name),
    kind,
    name: normalize(name),
    source: firstEvidence.source,
    sourceRef: firstEvidence.sourceRef,
    evidence: normalizedEvidence,
  };
}

function sortFacts(facts = []) {
  return [...facts].sort((left, right) => left.factId.localeCompare(right.factId, 'en-US'));
}

function rawFieldEvidence(levelId, field, values) {
  return unique(values).map((name) =>
    makeEvidence({
      kind: `level.${field}`,
      canonical: name,
      source: 'level-data',
      sourceRef: `level:${levelId}:${field}`,
      excerpt: name,
    }),
  ).filter(Boolean);
}

function factsFromNames(levelId, kind, names, evidence) {
  return sortFacts(
    unique(names)
      .map((name) => makeFact(levelId, kind, name, evidenceForName(evidence, name)))
      .filter(Boolean),
  );
}

function positiveContractNames(contract, kind) {
  return unique(
    (contract?.evidence ?? [])
      .filter((entry) => entry?.polarity !== 'negated' && normalize(entry?.kind) === kind)
      .map((entry) => entry.canonical),
  );
}

function createRestrictions({ hasSourceText, hasContract, missingOperableEvidence, spatialFactCount }) {
  const reasons = [];
  if (!hasSourceText && !hasContract) reasons.push('no_documentary_corpus');
  if (spatialFactCount === 0) reasons.push('no_spatial_evidence');
  if (missingOperableEvidence) reasons.push('operable_objects_missing_evidence');
  return {
    mode: reasons.length > 0 ? 'restricted' : 'grounded',
    reasons,
  };
}

/**
 * Compiles a raw Level record into only the facts that have provenance. When a
 * source contract is present it is authoritative: stale seed fields cannot
 * introduce entities, objects, or paths without matching contract evidence.
 */
export function compileLevelFacts(level = {}, options = {}) {
  const levelId = normalize(level?.slug) || 'level-unknown';
  const source = sourceDescriptor(level, levelId);
  const text = sourceText(level);
  const hasExplicitContract = Boolean(level?.sourceContract && typeof level.sourceContract === 'object');
  const staleContract = hasExplicitContract && level.sourceContract.version
    && level.sourceContract.version !== SOURCE_CONTRACT_VERSION;
  const contract = staleContract && text ? buildSourceContract(level, options) : hasExplicitContract
    ? level.sourceContract
    : text
      ? buildSourceContract(level, options)
      : null;
  const hasContract = Boolean(contract);
  const contractEvidence = collectContractEvidence(contract, source);
  const textualEvidence = collectTextualSpatialEvidence(text, source);
  const evidence = uniqueEvidence([...contractEvidence, ...textualEvidence]);

  const contractOperableNames = unique([
    ...(Array.isArray(contract?.operableObjects) ? contract.operableObjects : []),
    ...positiveContractNames(contract, 'operableObject'),
  ]);
  const missingOperableEvidence = contractOperableNames.some(
    (name) => evidenceForName(evidence, name).length === 0,
  );
  const operableObjects = factsFromNames(levelId, 'operable-object', contractOperableNames, evidence);

  const visibleNames = unique([
    ...(Array.isArray(contract?.visualCues) ? contract.visualCues : []),
    ...(Array.isArray(contract?.spatialAnchors) ? contract.spatialAnchors : []),
    ...contractOperableNames,
    ...evidence
      .filter((entry) => entry.polarity === 'positive' && (entry.kind === 'spatial' || entry.kind === 'observation'))
      .map((entry) => entry.canonical),
  ]);
  const visibleObjects = factsFromNames(levelId, 'visible-object', visibleNames, evidence);

  const spatialNames = unique(evidence.filter((entry) => entry.polarity === 'positive').map((entry) => entry.canonical));
  const entrances = factsFromNames(
    levelId,
    'entrance',
    spatialNames.filter((name) => includesTerm(name, ['入口', '进入点', '起点'])),
    evidence,
  );
  const exitCandidates = factsFromNames(
    levelId,
    'exit-candidate',
    spatialNames.filter((name) => includesTerm(name, ['出口', '逃生口', '离开点'])),
    evidence,
  );
  const observationPoints = factsFromNames(
    levelId,
    'observation-point',
    spatialNames.filter((name) => includesTerm(name, OBSERVATION_TERMS)),
    evidence,
  );
  const internals = factsFromNames(
    levelId,
    'internal',
    spatialNames.filter(
      (name) =>
        includesTerm(name, INTERNAL_TERMS) &&
        !includesTerm(name, ['入口', '进入点', '起点', '出口', '逃生口', '离开点']) &&
        !includesTerm(name, OBSERVATION_TERMS),
    ),
    evidence,
  );
  const pathNames = unique([
    ...(Array.isArray(contract?.pathObjects) ? contract.pathObjects : []),
    ...spatialNames.filter((name) => includesTerm(name, PATH_TERMS)),
  ]);
  const paths = factsFromNames(levelId, 'path', pathNames, evidence);

  const entities = hasContract
    ? factsFromNames(levelId, 'entity', positiveContractNames(contract, 'entity'), evidence)
    : factsFromNames(levelId, 'entity', level.entities ?? [], rawFieldEvidence(levelId, 'entities', level.entities ?? []));
  const hazards = hasContract
    ? factsFromNames(levelId, 'hazard', positiveContractNames(contract, 'hazard'), evidence)
    : factsFromNames(levelId, 'hazard', level.hazards ?? [], rawFieldEvidence(levelId, 'hazards', level.hazards ?? []));
  const resources = hasContract
    ? factsFromNames(levelId, 'resource', positiveContractNames(contract, 'portableItem'), evidence)
    : factsFromNames(levelId, 'resource', level.finds ?? [], rawFieldEvidence(levelId, 'finds', level.finds ?? []));

  const restrictions = createRestrictions({
    hasSourceText: Boolean(text),
    hasContract,
    missingOperableEvidence,
    spatialFactCount: entrances.length + internals.length + observationPoints.length + paths.length + exitCandidates.length,
  });

  return {
    kind: 'LevelFacts',
    version: LEVEL_FACTS_VERSION,
    level: {
      id: levelId,
      slug: levelId,
      label: normalize(level?.label ?? level?.title) || levelId,
      alias: normalize(level?.alias),
    },
    status: restrictions.mode,
    restrictions,
    sources: uniqueEvidence(evidence).map(({ source: evidenceSource, sourceRef }) => ({ source: evidenceSource, sourceRef })),
    evidence,
    entrances,
    internals,
    observationPoints,
    paths,
    exitCandidates,
    operableObjects,
    visibleObjects,
    entities,
    hazards,
    resources,
    entityPolicy: entities.length === 0 ? 'none-documented' : 'documented-only',
  };
}

export const buildLevelFacts = compileLevelFacts;
