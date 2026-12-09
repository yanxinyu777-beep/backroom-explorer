// Read-only source compilation audit; no browser, model or network requests.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { buildSourceLevelIntro, INTRO_GROUPS } from '../server/source-level-intro.js';
import { readSourceLevelIntro } from '../src/level-intro.js';
const data = JSON.parse(await readFile('.cache/verified-levels-v1.json', 'utf8'));
let sourceItems = 0;
const missingIntroductions = [];
const unavailableSources = [];
const sourceLimitedIntroductions = [];
const partialArchives = [];
for (const { level } of data.entries) {
  const compiled = buildSourceLevelIntro(level);
  const sections = readSourceLevelIntro({ ...level, ...compiled });
  if (!sections.length) { missingIntroductions.push(level.slug); unavailableSources.push(level.slug); }
  else {
    assert.deepEqual(sections.map(({ id }) => id), INTRO_GROUPS.map(([id]) => id));
    if (!sections.some(({ items }) => items.length)) { missingIntroductions.push(level.slug); sourceLimitedIntroductions.push(level.slug); }
  }
  if (compiled.levelIntroSource?.partial) partialArchives.push(level.slug);
  for (const item of sections.flatMap(({ items }) => items)) {
    assert.ok(item.evidence.includes(item.text), level.slug);
    assert.equal(item.evidence, level.loreSource.entries[item.sourceRef.entryIndex].text.replace(/\s+/gu, ' ').trim());
    assert.equal(item.sourceRef.url, compiled.levelIntroSource.url);
    sourceItems++;
  }
}
const report = { at: new Date().toISOString(), levels: data.entries.length, sourceItems,
  evidenceMismatches: 0, fixedSectionOrder: true, missingIntroductions, partialArchives,
  levelsWithIndependentExcerpts: data.entries.length - missingIntroductions.length,
  unavailableSources, sourceLimitedIntroductions,
  modelCalls: 0, networkRequests: 0,
  limitations: 'Verifies literal source evidence and schema, not semantic classification, source completeness or UI layout.' };
await mkdir('artifacts/source-validation/restart-intro', { recursive: true });
await writeFile('artifacts/source-validation/restart-intro/source-intro-audit.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
