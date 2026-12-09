// Offline real-source audit. No fetch/provider, service restart, mutable cache
// access, save rewrite or source archive mutation is permitted in this script.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { readPrimarySourceFixture } from '../test/fixtures/primary-source-fixture.js';
import { buildSourceKnowledge, SOURCE_KNOWLEDGE_VERSION } from '../server/source-knowledge.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { compileLevelFacts } from '../server/domain/level-facts.js';
import { buildSourceLevelIntro } from '../server/source-level-intro.js';
import { readSourceLevelIntro } from '../src/level-intro.js';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { SOURCE_CONTRACT_VERSION } from '../server/source-contract.js';

const fixture = await readPrimarySourceFixture();
const before = JSON.stringify(fixture);
const totals = { ratings: 0, resources: 0, exits: 0, introItems: 0 };
const cases = []; const unknownRatings = [];
for (const { level: original, sourceHash } of fixture.entries) {
  const knowledge = buildSourceKnowledge(original);
  const normalized = normalizeRuntimeLevel(original);
  const intros = readSourceLevelIntro({ ...original, ...buildSourceLevelIntro(original) });
  const receipts = [...knowledge.resources, ...knowledge.exits,
    ...(knowledge.survivalDifficulty ? [knowledge.survivalDifficulty] : [])];
  for (const item of receipts) {
    const raw = original.loreSource.entries[item.sourceRef.entryIndex];
    assert.equal(item.evidence, raw.text.replace(/\s+/gu, ' ').trim(), original.slug);
    assert.ok(item.evidence.includes(item.text), original.slug);
    assert.equal(item.sourceRef.url, original.loreSource.url, original.slug);
    assert.equal(item.role, 'source-knowledge-not-current');
    for (const [indexKey, textKey] of [['conditionEntryIndex', 'conditionText'],
      ['phaseEntryIndex', 'phaseText'], ['reliabilityEntryIndex', 'reliabilityText']]) {
      if (item.sourceRef[indexKey] !== undefined) assert.equal(item.sourceRef[textKey],
        original.loreSource.entries[item.sourceRef[indexKey]].text.replace(/\s+/gu, ' ').trim(), original.slug);
    }
  }
  for (const item of intros.flatMap((section) => section.items)) {
    assert.equal(item.evidence, original.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim(), original.slug);
    assert.ok(item.evidence.includes(item.text));
  }
  totals.ratings += Boolean(knowledge.survivalDifficulty); totals.resources += knowledge.resources.length;
  totals.exits += knowledge.exits.length; totals.introItems += intros.flatMap((section) => section.items).length;
  if (!knowledge.survivalDifficulty) unknownRatings.push(original.slug);
  if (['level-c-770', 'level-c-1235', 'level-189', 'level-37', 'level-c-511', 'level-c-1113'].includes(original.slug)) {
    cases.push({ slug: original.slug, sourceHash, survivalDifficulty: normalized.survivalDifficulty,
      ratingEvidence: normalized.survivalDifficultyEvidence || null, objects: normalized.sourceContract.operableObjects,
      paths: normalized.sourceContract.pathObjects, domainPaths: compileLevelFacts(normalized).paths.map((path) => path.name),
      entities: normalized.entities, resources: knowledge.resources, exits: knowledge.exits,
      introduction: intros.map((group) => ({ id: group.id, items: group.items })) });
  }
}
assert.equal(JSON.stringify(fixture), before);
const archived = await primarySourceArchive.get('level-c-770');
const archivedHash = primarySourceContentHash(archived);
const current = normalizeRuntimeLevel(archived);
assert.equal(primarySourceContentHash(archived), archivedHash);
assert.equal(current.survivalDifficulty, 'Class 0');
assert.deepEqual(current.entities, ['小黄鸭']);
assert.ok(!current.sourceContract.pathObjects.includes('走廊'));
assert.ok(!compileLevelFacts(current).paths.some((path) => path.name === '走廊'));
const at = new Date().toISOString();
const report = { at, sourceContractVersion: SOURCE_CONTRACT_VERSION, knowledgeVersion: SOURCE_KNOWLEDGE_VERSION,
  fixedRealSources: fixture.entries.length, totals, evidenceMismatches: 0, unchangedFixture: true,
  currentArchivedC770: { sourceHash: archivedHash, pathObjects: current.sourceContract.pathObjects,
    survivalDifficulty: current.survivalDifficulty, entities: current.entities,
    resources: current.facts.resources.length, exits: current.facts.exits.length, archiveUnchanged: true },
  unknownRatings, cases, modelRequests: 0, externalRequests: 0, playerSaveWrites: 0,
  limitations: 'Source/schema/selected real counterexample regressions only. Does not prove all-library semantic correctness, live service deployment, literary quality, three-image qualification or gameplay acceptance.' };
const directory = 'artifacts/source-validation';
await mkdir(directory, { recursive: true });
const file = `${directory}/${at.replace(/[:.]/gu, '-')}-source-knowledge-offline.json`;
await writeFile(file, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ file, fixedRealSources: fixture.entries.length, ...totals,
  currentArchivedC770: report.currentArchivedC770, evidenceMismatches: 0, modelRequests: 0, externalRequests: 0 }));
