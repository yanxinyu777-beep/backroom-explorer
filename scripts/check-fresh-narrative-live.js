// One isolated operation using the real permanent source and production text
// path. This is not a random-first-level or complete-game acceptance test.
import crypto from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { ENTRY_OBSERVATION_ACTION } from '../server/domain/entry-scene.js';
import { GENERATION_LIMITS, REVIEWED_FOUR_DRAFT_LIMITS, GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION } from '../src/content-contract.js';
import { SOURCE_TURN_PROJECTION_VERSION } from '../server/source-turn-scope.js';
import { REVIEWED_DRAFT_PIPELINE_VERSION } from '../server/narrative/source-reviewed-draft.js';
import { ITERATIVE_REVIEWED_DRAFT_VERSION } from '../server/narrative/iterative-source-reviewed-draft.js';

const args = process.argv.slice(2);
// Explicitly authorized cases only. An arbitrary slug, random UUID or repeat
// parameter cannot mint a fresh allowance after a closed operation.
const cases = Object.freeze({
  'fresh-source-20261016': { expectedContract: null, scope: 'isolated-source-grounded-first-observation' },
  'post-fix-v22-20261016': { expectedContract: 22, scope: 'isolated-post-fix-v22-first-observation' },
  'realtime-v23-20261016': { expectedContract: 23, scope: 'isolated-realtime-v23-no-prewritten-first-observation' },
  'source-review-v24-20261017': { expectedContract: 24,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v24-source-review-no-prewritten-first-observation' },
  'progress-source-v25-20261017': { expectedContract: 25,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v25-linked-progress-final-source-no-prewritten-first-observation' },
  'expression-scope-v26-20261017': { expectedContract: 26,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v26-expression-boundaries-real-repair-final-source' },
  'paragraph-review-v27-20261017': { expectedContract: 27,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v27-server-bound-editorial-paragraphs-real-repair-final-source' },
  'entry-memory-v30-20261019': { expectedContract: 30,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v30-zero-cost-entry-realtime-ordinary-memory-final-source' },
  'compact-repair-v31-20261019': { expectedContract: 31,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v31-one-copy-paragraph-repair-precise-memory-scope-final-source' },
  'sentence-ids-v32-20261022': { expectedContract: 32,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v32-server-sentence-ids-empty-memory-final-source' },
  'initial-joint-v33-20261022': { expectedContract: 33,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v33-initial-joint-diagnosis-contextual-physics-final-source' },
  'writing-authority-v34-20261023': { expectedContract: 34,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v34-system-writing-authority-state-action-need-final-source' },
  'control-data-v35-20261024': { expectedContract: 35,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v35-single-system-positive-action-data-literal-review-final-source' },
  'explicit-observe-v36-20261024': { expectedContract: 36,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v36-explicit-observe-no-fictional-duration-empty-memory-noop-final-source' },
  'unified-findings-v37-20261024': { expectedContract: 37,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v37-one-t-registry-six-kind-final-preserved-negative-exact-repair-location' },
  'grounded-voice-v38-20261026': { expectedContract: 38,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v38-grounded-needs-reduced-task-data-lossless-review-local-assertion-scope' },
  'bound-materials-v39-20261026': { expectedContract: 39,
    expectedProjection: 'source-turn-v5-source-bound-distance-scope',
    scope: 'isolated-v39-lossless-source-grouping-shared-materials-bound-structural-editing' },
  'reviewed-four-drafts-v40-20261026': { expectedContract: 40,
    expectedProjection: 'source-turn-v6-typed-activation-prerequisites', reviewedFourDrafts: true,
    scope: 'isolated-v40-prospective-four-drafts-each-full-review-fixed-deadline' },
});
const caseArgs = args.filter((arg) => arg.startsWith('--diagnostic='));
if (args.some((arg) => arg !== '--live' && !caseArgs.includes(arg))
  || caseArgs.length > 1 || args.filter((arg) => arg === '--live').length > 1
  || caseArgs.some((arg) => !Object.hasOwn(cases, arg.slice('--diagnostic='.length)))) throw new Error('INVALID_ARGUMENT');
if (!args.includes('--live')) {
  console.log(JSON.stringify({ scope: 'isolated-fresh-real-source-text', modelHttp: 0,
    requires: '--live plus one explicitly authorized --diagnostic case',
    allowedCases: Object.keys(cases), limits: GENERATION_LIMITS }));
  process.exit(0);
}
if (caseArgs.length !== 1) throw new Error('EXPLICIT_DIAGNOSTIC_REQUIRED');
const caseId = caseArgs[0].slice('--diagnostic='.length);
if (cases[caseId].expectedContract !== null && SCENE_TEXT_CONTRACT_VERSION !== cases[caseId].expectedContract) {
  throw new Error('AUTHORIZED_TEXT_CONTRACT_CHANGED');
}
if (cases[caseId].expectedProjection && SOURCE_TURN_PROJECTION_VERSION !== cases[caseId].expectedProjection) {
  throw new Error('AUTHORIZED_SOURCE_PROJECTION_CHANGED');
}
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const implementationPaths = [...(await readdir('server/narrative')).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'))
  .map((name) => `server/narrative/${name}`),
  'server/adapters/scene-card-adapter.js', 'server/domain/scene-card.js', 'server/domain/level-facts.js', 'server/domain/entry-scene.js',
  'server/glm.js', 'server/spark-response-completion.js', 'server/generation-budget.js',
  'server/source-turn-scope.js', 'server/source-unit-conditions.js', 'server/source-contract.js',
  'server/runtime-fact-contract.js',
  'server/images/current-scene-evidence.js',
  'server/scene-source.js', 'server/primary-source-archive.js', 'src/content-contract.js', 'src/character-memory.js',
  'scripts/check-fresh-narrative-live.js'].sort();
const implementation = async () => Promise.all(implementationPaths.map(async (path) => ({ path, sha256: digest(await readFile(path)) })));
const implementationBefore = await implementation();
const implementationFingerprint = digest(JSON.stringify(implementationBefore));
const directory = `artifacts/text-validation/${caseId}`;
await mkdir(directory, { recursive: true });
// A stable authorization marker prevents a disconnected observer from
// silently starting a second operation. Partial records remain for recovery.
await writeFile(`${directory}/once.json`, JSON.stringify({ startedAt: new Date().toISOString(), pid: process.pid,
  caseId, textContractVersion: SCENE_TEXT_CONTRACT_VERSION, implementationFingerprint }), { flag: 'wx' });
loadEnvironment();
const level = await primarySourceArchive.get('level-c-770');
if (!level || level.loreSource.truncated !== false) throw new Error('COMPLETE_REAL_PRIMARY_SOURCE_REQUIRED');
const ledgerPath = '.cache/generation-ledger.json';
const ledgerBefore = digest(await readFile(ledgerPath));
const storyMemoryPath = '.cache/story-memory.json';
const storyMemoryBefore = digest(await readFile(storyMemoryPath));
const sourceHashBefore = primarySourceContentHash(level);
const context = { isContinuation: false, levelTurn: 0, inventory: [], characterMemories: [],
  player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } };
const contextBefore = JSON.stringify(context);
const budget = new GenerationBudget({ limits: {
  ...(cases[caseId].reviewedFourDrafts ? REVIEWED_FOUR_DRAFT_LIMITS : GENERATION_LIMITS), imageHttp: 0, visionHttp: 0,
} });
// Cases are append-only, chronologically listed above. A new fixed experiment
// preserves every earlier closed operation, not just the most recent failure.
const priorCaseIds = Object.keys(cases).slice(0, Object.keys(cases).indexOf(caseId));
const priorClosedCases = await Promise.all(priorCaseIds.map(async priorId => ({ caseId: priorId,
  files: await Promise.all(['once.json', 'result.json'].map(async file => ({ file,
    sha256: digest(await readFile(`artifacts/text-validation/${priorId}/${file}`)) }))),
})));
const report = { schemaVersion: 'fresh-real-source-text-v2', scope: cases[caseId].scope, caseId,
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
  reviewPipelineVersion: cases[caseId].reviewedFourDrafts ? ITERATIVE_REVIEWED_DRAFT_VERSION : REVIEWED_DRAFT_PIPELINE_VERSION,
  sourceProjectionVersion: SOURCE_TURN_PROJECTION_VERSION, implementationFingerprint,
  implementationFiles: implementationBefore, ...(priorClosedCases.length ? { priorClosedCases } : {}),
  prewrittenProseOrSkeletonUsed: false,
  randomFirstLevelAcceptance: false, completeGameAcceptance: false, literaryAcceptance: false,
  soleProvider: 'spark-ultra', soleModel: '4.0Ultra', operationId: crypto.randomUUID(),
  levelSlug: level.slug, sourcePage: level.loreSource.url, primarySourceHash: sourceHashBefore,
  action: ENTRY_OBSERVATION_ACTION, inputContext: context, events: [], diagnostics: [] };
const previousDiagnostics = process.env.TEXT_DIAGNOSTICS;
process.env.TEXT_DIAGNOSTICS = 'true';
let diagnosticIndex = 0;
try {
  const scene = await withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level, actionText: ENTRY_OBSERVATION_ACTION, context, turnContract: {},
    singleDraft: true, splitDrafting: false, signal: AbortSignal.timeout(GENERATION_LIMITS.textMs),
    onProgress: (event) => { report.events.push({ at: new Date().toISOString(), ...event });
      console.log(JSON.stringify({ phase: event.phase, attempt: event.attempt, message: event.message })); },
    onDiagnostic: async (diagnostic) => {
      const record = { at: new Date().toISOString(), ...diagnostic, budget: budget.snapshot() };
      report.diagnostics.push(record);
      await writeFile(`${directory}/${String(++diagnosticIndex).padStart(2, '0')}-${diagnostic.stage}.json`, JSON.stringify(record, null, 2), { flag: 'wx' });
    },
  }));
  report.machinePassed = scene._qualityResult.valid === true;
  report.scene = scene; report.bestNarrative = scene.narrative;
} catch (error) {
  report.machinePassed = false;
  report.error = { code: error.code, message: error.message, modelCalls: error.modelCalls,
    qualityResult: error.qualityResult, revisions: error.revisions, budgetKind: error.budgetKind };
  report.bestNarrative = error.rejectedNarrative || '';
} finally {
  if (previousDiagnostics === undefined) delete process.env.TEXT_DIAGNOSTICS;
  else process.env.TEXT_DIAGNOSTICS = previousDiagnostics;
  report.budget = budget.snapshot();
  report.han = (report.bestNarrative?.match(/\p{Script=Han}/gu) || []).length;
  report.playerLedgerUnchanged = ledgerBefore === digest(await readFile(ledgerPath));
  report.storyMemoryUnchanged = storyMemoryBefore === digest(await readFile(storyMemoryPath));
  report.inputContextUnchanged = contextBefore === JSON.stringify(context);
  report.permanentSourceUnchanged = sourceHashBefore === primarySourceContentHash(await primarySourceArchive.get(level.slug));
  report.implementationUnchanged = implementationFingerprint === digest(JSON.stringify(await implementation()));
  report.closedPriorCaseUnchanged = (await Promise.all(priorClosedCases.flatMap(prior => prior.files.map(async file =>
    file.sha256 === digest(await readFile(`artifacts/text-validation/${prior.caseId}/${file.file}`)))))).every(Boolean);
  const modelMetrics = report.events.filter((event) => event.phase === 'model_response');
  report.providerUsage = { callsWithUsage: modelMetrics.length,
    promptTokens: modelMetrics.reduce((sum, event) => sum + (Number(event.promptTokens) || 0), 0),
    completionTokens: modelMetrics.reduce((sum, event) => sum + (Number(event.completionTokens) || 0), 0),
    currencyAmount: null, currencyAmountKnown: false };
  report.completedAt = new Date().toISOString();
  await writeFile(`${directory}/result.json`, JSON.stringify(report, null, 2), { flag: 'wx' });
  await writeFile(`${directory}/best-narrative.txt`, report.bestNarrative || '', { flag: 'wx' });
}
console.log(JSON.stringify({ output: `${directory}/result.json`, machinePassed: report.machinePassed,
  literaryAcceptance: false, han: report.han, error: report.error?.code, budget: report.budget,
  playerLedgerUnchanged: report.playerLedgerUnchanged, permanentSourceUnchanged: report.permanentSourceUnchanged }));
if (!report.machinePassed) process.exitCode = 1;
