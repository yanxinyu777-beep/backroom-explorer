// Preserve an existing actual diagnostic without calling any model/service.
import { readFile } from 'node:fs/promises';
import { persistNarrativeDiagnostic } from '../server/narrative/failure-record.js';

const file = new URL('../artifacts/text-validation/latest-runtime-failure.json', import.meta.url);
const record = JSON.parse(await readFile(file, 'utf8'));
if (record.passed !== false || typeof record.rejectedNarrative !== 'string'
  || typeof record.recordedAt !== 'string' || !Array.isArray(record.drafts)) throw new Error('No complete existing failure diagnostic');
const result = await persistNarrativeDiagnostic(record);
console.log(JSON.stringify({ archive: result.archiveName, recordedAt: record.recordedAt,
  level: record.slug, draftsRetained: record.drafts.length, modelInvoked: false,
  playerSaveChanged: false, archiveLimitReached: result.archiveLimitReached }));
