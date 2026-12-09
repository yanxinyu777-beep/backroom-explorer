// Read-only primary-cache audit. No getLevelData(), background refresh, model,
// browser or image/vision service calls. Review flags are not product approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLevelResourceCache, DEFAULT_LEVEL_RESOURCE_CACHE_PATH } from '../server/level-resource-cache.js';
import { createInitialSourceScope, validateSourceScope, projectSourceTurn, matchSourceWritingUnits } from '../server/source-turn-scope.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { compileSceneWritingFacts, buildSingleScenePrompt } from '../server/narrative/scene-blocks.js';
import { atomizeDevelopmentFacts } from '../server/narrative/development-plan.js';
import { sourceMaterialDigest } from '../server/narrative/provided-material.js';
import { LEVEL_REFERENCE_PATTERN_SOURCE, levelIdentifierKey } from '../server/level-identity.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const reportArg = process.argv.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
const clientDate = process.argv.find((arg) => arg.startsWith('--client-date='))?.slice('--client-date='.length) || '2026-10-08';
assert.match(clientDate, /^\d{4}-\d{2}-\d{2}$/u, 'Client date must be an explicit ISO date');
const output = path.resolve(root, reportArg || `artifacts/source-validation/turn-scope-200-${clientDate}.json`);
assert.ok(output.startsWith(`${path.join(root, 'artifacts/source-validation')}${path.sep}`), 'Audit report must remain in source-validation');
const cacheHash = hash(await readFile(DEFAULT_LEVEL_RESOURCE_CACHE_PATH));
let attemptedNetwork = 0;
globalThis.fetch = async () => { attemptedNetwork++; throw new Error('offline_scope_audit_network_forbidden'); };
const levels = await createLevelResourceCache().list();
const files = ['server/source-turn-scope.js', 'server/scene-source.js', 'server/lore-source.js',
  'server/narrative/knowledge-frame.js', 'server/narrative/writing-evidence.js',
  'server/narrative/development-plan.js', 'server/narrative/scene-blocks.js',
  'server/adapters/scene-card-adapter.js', 'server/level-identity.js', 'server/runtime-fact-contract.js', 'src/content-contract.js'];
const versions = Object.fromEntries(await Promise.all(files.map(async (file) => [file, hash(await readFile(path.join(root, file)))])));
const normalize = (text, slug) => String(text || '').normalize('NFKC')
  .replace(new RegExp(LEVEL_REFERENCE_PATTERN_SOURCE, 'giu'), (name) =>
    levelIdentifierKey(name) === levelIdentifierKey(slug) ? '这里' : name)
  .replace(/(?:本|该|此)层级/gu, '这里').replace(/\s+/gu, ' ').trim();
const atoms = (text, slug) => {
  const normalized = normalize(text, slug);
  const parts = atomizeDevelopmentFacts([normalized]);
  return (parts.length ? parts.map(({ text: value }) => value) : [normalized]).map(sourceMaterialDigest);
};
const sourceTextFor = (level, record) => level.loreSource.entries[record.sourceRef?.entryIndex]?.text || '';
const rows = [];
for (const level of levels) {
  const before = JSON.stringify(level);
  const scope = createInitialSourceScope(level);
  const projection = projectSourceTurn(level, scope);
  const card = buildSceneCardFromContext({ level, actionText: '观察周围环境', context: { sourceScope: scope }, turnContract: {} });
  const writing = compileSceneWritingFacts(card);
  const prompt = buildSingleScenePrompt({ ...card, writingFacts: writing });
  const tags = prompt.split('\n').filter((line) => /^\d+\. \[/u.test(line));
  const tagValues = tags.map((line) => line.match(/^\d+\. \[([^\]]+)\]/u)?.[1] || '');
  const flags = [];
  const observations = projection.observations.map((record) => {
    const source = sourceTextFor(level, record);
    const reasons = [];
    if (/^(?:[“"「『])?(?:若(?!干)|如果|假如|一旦|当|倘若|仅当|仅在|只在|除非)/u.test(record.text)) reasons.push('conditional_statement_in_observations');
    if (/^(?:若(?!干)|如果|假如|一旦|当|倘若|仅当|仅在|只在|除非)/u.test(source)
      && !record.text.startsWith(source.split(/[。！？]/u)[0])) reasons.push('parent_trigger_not_attached');
    if (/^(?:但因|其(?:内|外|表|数)|它(?:们)?|这些|该(?:现象|特性)|全长|全宽|从两岸)/u.test(record.text)) reasons.push('dependent_subject_requires_review');
    if (/(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(source) || record.conditions && /幻觉|错觉/u.test(record.conditions)) reasons.push('perception_example_in_observations');
    if (/仅能通过.{0,24}口述|只能听.{0,24}讲述/u.test(source)) reasons.push('oral_access_restriction_in_observations');
    if (/海上部分|露出水面|水面以上/u.test(scope.location) && /海底部分|水下|水底|海中/u.test(record.text)) reasons.push('underwater_fact_in_land_observations');
    if (record.distanceMeters >= 100 && /屏障|围墙|山脉|建筑|高塔|城墙/u.test(source)
      && scope.selectionReason !== 'settled-move') reasons.push('remote_location_in_observations');
    for (const reason of reasons) flags.push({ reason, entryIndex: record.sourceRef.entryIndex, text: record.text });
    return { ...record, reviewFlags: reasons };
  });
  const knowledgeDigests = new Map();
  for (const entry of projection.knowledge) for (const digest of atoms(entry.text, level.slug)) {
    knowledgeDigests.set(digest, [...(knowledgeDigests.get(digest) || []), { role: entry.role, sourceRef: entry.sourceRef }]);
  }
  const knowledgeTagReview = writing.flatMap((text, index) => {
    const matches = atoms(text, level.slug).flatMap((digest) => knowledgeDigests.get(digest) || []);
    return matches.length && tagValues[index] === '环境描述' ? [{ index, text, shownTag: tagValues[index],
      sourceKnowledge: matches, status: 'semantic-role-review-required' }] : [];
  });
  const sourceLineageReview = writing.flatMap((text, index) => {
    const matched = matchSourceWritingUnits(text, card.levelFacts.writingUnits || [], {
      transform: (sourceText) => atomizeDevelopmentFacts([sourceText]).map(({ text: atom }) => atom),
    });
    return !matched.fullyCovered || !matched.eligible ? [{ index, text, roles: matched.roles,
      fullyCovered: matched.fullyCovered, status: matched.fullyCovered ? 'excluded-source-role-reinjection-review' : 'unmatched-deterministic-lineage-review' }] : [];
  });
  const validationNormalized = card.levelFacts.validationFacts.map((fact) => normalize(fact, level.slug)).join('\n');
  const missingValidation = projection.validationEntries.filter((entry) => /必须|不得|禁止|无法|不能|风险|危险|溺|始终|永远|恒定/u.test(entry.text)
    && !validationNormalized.includes(normalize(entry.text, level.slug)))
    .map((entry) => ({ entryIndex: entry.entryIndex, text: entry.text,
      status: 'outside-current-string-packet; independent-source-retention checked separately' }));
  const permitted = [...projection.observations, ...projection.knowledge, ...projection.withheld];
  const evidenceIssues = permitted.flatMap((record) => {
    const source = sourceTextFor(level, record);
    if (source.includes(record.text)) return [];
    const condition = record.conditions || '';
    const sourceConditionFound = condition && level.loreSource.entries.some((entry) => entry.text === condition);
    const suffix = condition && record.text.startsWith(condition) ? record.text.slice(condition.length).replace(/^[：:]/u, '') : '';
    return sourceConditionFound && suffix && source.includes(suffix) ? []
      : [{ role: record.role, entryIndex: record.sourceRef?.entryIndex, text: record.text, status: 'unresolved-literal-provenance' }];
  });
  const completeSourceRetention = projection.validationEntries.length === level.loreSource.entries.length
    && projection.validationEntries.every((entry, index) => entry.text === level.loreSource.entries[index].text
      && entry.sourceRef.entryIndex === index && entry.sourceRef.text === entry.text);
  const cardRecords = card.levelFacts.validationSourceRecords || [];
  const cardCompleteSourceRetention = cardRecords.length === level.loreSource.entries.length
    && cardRecords.every((entry, index) => entry.text === level.loreSource.entries[index].text
      && entry.sourceRef.entryIndex === index && entry.sourceRef.text === entry.text);
  assert.equal(JSON.stringify(level), before, `${level.slug}: source mutated`);
  rows.push({ slug: level.slug, sourceUrl: level.loreSource.url, scope, scopeValid: validateSourceScope(level, scope),
    catalogDefault: level.sceneScope?.active || '', audit: projection.audit, observations,
    knowledge: projection.knowledge, withheld: projection.withheld,
    validationEntryCount: projection.validationEntries.length, completeSourceRetention, cardCompleteSourceRetention,
    currentObservationAnchorCount: card.levelFacts.observationFacts?.length || 0,
    cardValidationFactCount: card.levelFacts.validationFacts.length,
    missingValidation, observationReviewFlags: flags, evidenceIssues, writingFacts: writing, shownTags: tags,
    knowledgeTagReview, sourceLineageReview, documentedObjects: card.levelFacts.documentedObjects, documentedPaths: card.levelFacts.documentedPaths,
    choiceSeeds: card.choiceSeeds, sourceMaterialHistoryUsed: false });
}
assert.equal(attemptedNetwork, 0);
assert.equal(hash(await readFile(DEFAULT_LEVEL_RESOURCE_CACHE_PATH)), cacheHash, 'Persistent cache changed');
const changedImplementationFiles = (await Promise.all(files.map(async (file) =>
  hash(await readFile(path.join(root, file))) === versions[file] ? '' : file))).filter(Boolean);
const totals = { levels: rows.length, validScopes: rows.filter((row) => row.scopeValid).length,
  boundScopes: rows.filter((row) => row.audit.scopeBound).length,
  unbound: rows.filter((row) => !row.audit.scopeBound).map((row) => row.slug),
  observationRecords: rows.reduce((sum, row) => sum + row.observations.length, 0),
  knowledgeRecords: rows.reduce((sum, row) => sum + row.knowledge.length, 0),
  withheldRecords: rows.reduce((sum, row) => sum + row.withheld.length, 0),
  literalEvidenceIssues: rows.reduce((sum, row) => sum + row.evidenceIssues.length, 0),
  observationFlagCounts: rows.flatMap((row) => row.observationReviewFlags).reduce((result, flag) => ({ ...result,
    [flag.reason]: (result[flag.reason] || 0) + 1 }), {}),
  knowledgeTagReviewCount: rows.reduce((sum, row) => sum + row.knowledgeTagReview.length, 0),
  knowledgeTagReviewLevels: rows.filter((row) => row.knowledgeTagReview.length).map((row) => row.slug),
  fullSourceRetentionLevels: rows.filter((row) => row.completeSourceRetention).length,
  fullSourceRetentionFailures: rows.filter((row) => !row.completeSourceRetention).map((row) => row.slug),
  fullSourceRetainedOnCardLevels: rows.filter((row) => row.cardCompleteSourceRetention).length,
  fullSourceRetainedOnCardFailures: rows.filter((row) => !row.cardCompleteSourceRetention).map((row) => row.slug),
  sparseWritingPackets: rows.filter((row) => row.writingFacts.length < 4).map((row) => row.slug),
  fewCurrentObservationAnchors: rows.filter((row) => row.currentObservationAnchorCount < 4).map((row) => row.slug),
  sourceLineageReviewCount: rows.reduce((sum, row) => sum + row.sourceLineageReview.length, 0),
  excludedRoleReinjectionReviewCount: rows.flatMap((row) => row.sourceLineageReview)
    .filter((review) => review.fullyCovered).length,
  completeValidationUnitReviewCount: rows.reduce((sum, row) => sum + row.missingValidation.length, 0),
  completeValidationUnitsOutsideCurrentStrings: rows.reduce((sum, row) => sum + row.missingValidation.length, 0) };
const report = { clientDate, generatedAt: new Date().toISOString(), versions, cacheHash, totals, rows,
  implementationStableDuringAudit: changedImplementationFiles.length === 0, changedImplementationFiles,
  networkAttempts: attemptedNetwork, textHttp: 0, imageHttp: 0, visionHttp: 0, persistentCacheChanged: false,
  limitations: ['Flags are audit candidates, not automated semantic verdicts or literary approval.',
    'Complete-unit retention compares literal normalized units; equivalent clauses require manual review.',
    'A bound starting place is not a claim that the source prescribes every arrival there.',
    'Routes and movement pictures require settled itinerary evidence; this audit covers stationary first observations only.'] };
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ artifact: output, ...totals, implementationStableDuringAudit: changedImplementationFiles.length === 0,
  changedImplementationFiles, networkAttempts: attemptedNetwork, textHttp: 0, imageHttp: 0, visionHttp: 0 }));
