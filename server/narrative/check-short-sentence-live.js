// One explicitly authorized, isolated Spark review. This script neither
// writes player state nor generates prose/images. The once marker prevents
// an observation timeout or accidental rerun from becoming a second request.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { loadEnvironment } from '../config.js';
import { completeJson } from '../glm.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../generation-budget.js';
import { readPrimarySourceFixture } from '../../test/fixtures/primary-source-fixture.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { applySceneCardAuthority } from './scene-generator.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { createShortSentencePlan, buildShortSentenceReviewTask, decodeShortSentenceReview,
  applyBoundShortSentencePatches } from './short-sentence-review.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
if (process.argv.length !== 3 || process.argv[2] !== '--live') throw new Error('EXPLICIT_SINGLE_LIVE_REVIEW_REQUIRED');
const fixture = JSON.parse(await readFile(new URL('./fixtures/search-result-20261013.json', import.meta.url), 'utf8'));
const plan = createShortSentencePlan(fixture.narrative);
if (plan.narrativeSha256 !== '384baaf601a0f6f7317c150c6ed5b2954da33a4f5d01d49a1a13e3393e9f26df') throw new Error('FIXED_REAL_PROSE_BINDING_REQUIRED');
const source = (await readPrimarySourceFixture()).entries.find(({ level }) => level.slug === fixture.levelSlug);
if (source.sourceHash !== fixture.sourceHash) throw new Error('FIXED_REAL_SOURCE_BINDING_REQUIRED');
const card = buildSceneCardFromContext({ level: source.level, actionText: fixture.action,
  context: { currentPosition: '房间', player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } } });
const directory = new URL('../../artifacts/text-validation/', import.meta.url);
await mkdir(directory, { recursive: true });
const marker = new URL('short-sentence-20261014-384baaf-once.json', directory);
await writeFile(marker, JSON.stringify({ inputSha256: plan.narrativeSha256, startedAt: new Date().toISOString(), authority: 'one-isolated-current-Spark-review' }), { flag: 'wx' });
const ledger = new URL('../../.cache/generation-ledger.json', import.meta.url);
const originalLedgerHash = hash(await readFile(ledger));
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0 } });
const report = { scope: 'one-isolated-short-grammar-review-not-literary-acceptance', recordedAt: new Date().toISOString(),
  sourceHash: source.sourceHash, inputSha256: plan.narrativeSha256, originalHan: fixture.recordedHan,
  originalNarrative: fixture.narrative, model: '4.0Ultra', imageRequests: 0, playerSaveChanged: false,
  protocolValid: false, publicationReady: false };
try {
  loadEnvironment();
  const task = buildShortSentenceReviewTask(plan);
  report.promptCharacters = task.system.length + task.user.length;
  const response = await withGenerationBudget(budget, () => completeJson({ ...task, signal: AbortSignal.timeout(45000),
    onResponseMetadata: (metadata) => { report.responseMetadata = metadata; } }));
  report.response = response;
  const decoded = decodeShortSentenceReview(plan, response);
  report.protocolValid = decoded.protocolValid;
  report.diagnoses = decoded.diagnoses;
  report.rejected = decoded.rejected;
  report.originalQuality = validateSimplifiedSceneQuality(applySceneCardAuthority({ narrative: fixture.narrative }, card), { sceneCard: card });
  const candidate = applyBoundShortSentencePatches(plan, decoded.patches);
  if (candidate) {
    report.candidateNarrative = candidate; report.candidateSha256 = hash(candidate);
    report.candidateQuality = validateSimplifiedSceneQuality(applySceneCardAuthority({ narrative: candidate }, card), { sceneCard: card });
  }
  // Even a successful grammar patch is not proof of this old draft's
  // literature, physical grounding, gameplay or complete picture consistency.
} catch (error) {
  const message = String(error?.message || '');
  report.error = { code: /^[A-Z_]+$/u.test(error?.code || '') ? error.code : 'SHORT_REVIEW_FAILED',
    status: Number(message.match(/status=(\d+)/u)?.[1]) || null,
    providerCode: message.match(/code=(\d+)/u)?.[1] || null,
    protocolFailure: /non-JSON/u.test(message), timeout: /timed out|timeout/iu.test(message) };
}
report.budget = budget.snapshot();
report.playerLedgerFileUnchanged = hash(await readFile(ledger)) === originalLedgerHash;
report.originalFixtureUnchanged = createShortSentencePlan(JSON.parse(await readFile(new URL('./fixtures/search-result-20261013.json', import.meta.url), 'utf8')).narrative).narrativeSha256 === plan.narrativeSha256;
const name = `short-sentence-live-${report.recordedAt.replace(/[:.]/gu, '-')}.json`;
await writeFile(new URL(name, directory), JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ report: `artifacts/text-validation/${name}`, protocolValid: report.protocolValid,
  diagnoses: report.diagnoses?.length || 0, publicationReady: false, used: report.budget.used,
  originalFixtureUnchanged: report.originalFixtureUnchanged, playerLedgerFileUnchanged: report.playerLedgerFileUnchanged,
  error: report.error || null }, null, 2));
process.exitCode = report.error || !report.protocolValid ? 1 : 0;
