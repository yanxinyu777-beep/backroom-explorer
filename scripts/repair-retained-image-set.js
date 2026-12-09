// Controlled real free repair of a retained material fixture. Normal local
// and joint production gates; keep passing original slots, replace only a
// pixel-bound held near-shot. Independent ledger, never reopen a player one.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { retainedReviewStore } from '../server/images/retained-review-store.js';
import { pixelQualityHoldStore } from '../server/images/pixel-quality-holds.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet } from '../server/images/verified-candidates.js';
import { buildStableGeneratedPromptSpecs } from '../server/backrooms.js';
import { generateCogViewImageSet, readGeneratedImageAsset, BIGMODEL_IMAGE_MODEL } from '../server/cogview.js';
import { VISUAL_REVIEW_MODEL } from '../server/images/scene-visual-review.js';
import { recordImageRejection, applyImageRetryFeedback } from '../server/images/retry-feedback.js';
import { hammingDistance } from '../server/images/quality-filter.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--live' && !/^--job=[a-f0-9]{64}$/u.test(arg)
  && !/^--fixture=2026-[\dTZ-]+-search-action-live\.json$/u.test(arg)
  && !/^--level=level-[a-z\d]+(?:[.-][a-z\d]+)*$/u.test(arg))) throw new Error('INVALID_ARGUMENT');
if (!args.includes('--live')) { console.log(JSON.stringify({ scope: 'one-held-slot-isolated-free-repair', providerCalls: 0 })); process.exit(0); }
const id = args.find((arg) => arg.startsWith('--job='))?.slice(6);
const filename = args.find((arg) => arg.startsWith('--fixture='))?.slice(10);
const slug = args.find((arg) => arg.startsWith('--level='))?.slice(8);
if (!id || !filename || !slug || BIGMODEL_IMAGE_MODEL !== 'cogview-3-flash'
  || VISUAL_REVIEW_MODEL !== 'glm-4.1v-thinking-flash') throw new Error('EXPLICIT_FREE_IMAGE_REPAIR_INPUT_REQUIRED');
loadEnvironment();
const job = await retainedReviewStore.readJob(id); const originals = await retainedReviewStore.loadBuffers(job);
const prose = JSON.parse(await readFile(`artifacts/gameplay-validation/${filename}`, 'utf8'));
if (!prose.textReplayOnly || !prose.textQuality?.passed || !prose.narrative
  || prose.imageIds?.length !== 3 || prose.imageIds.some((value) => !/^[a-f0-9]{40}$/u.test(value))) throw new Error('REAL_RETAINED_FIXTURE_REQUIRED');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
for (let index = 0; index < 3; index++) {
  const asset = await readGeneratedImageAsset(prose.imageIds[index]);
  if (hash(asset.buffer) !== job.input.assetHashes[index]) throw new Error('ORIGINAL_GROUP_IDENTITY_CHANGED');
}
if (!await pixelQualityHoldStore.read(originals[2])) throw new Error('EXISTING_NEAR_PIXEL_HOLD_REQUIRED');
const level = await levelResourceCache.get(slug); if (!level) throw new Error('REAL_PRIMARY_SOURCE_REQUIRED');
const base = buildStableGeneratedPromptSpecs(level, { narrative: prose.narrative, actionText: prose.action });
const current = new Set(base[0].visualSpec.evidenceText.split('；'));
// Reconstruct only already retained final-state evidence, and prove the exact
// full evidence round-trip. Do not invent state or silently drop source facts.
const changed = job.input.evidence.split('；').filter((entry) => !current.has(entry));
const specs = buildStableGeneratedPromptSpecs(level, { narrative: prose.narrative, actionText: prose.action, changed });
if (specs.length !== 3 || specs[0].visualSpec.evidenceText !== job.input.evidence
  || JSON.stringify(specs.map((spec) => spec.visualSpec.focusObject || '')) !== JSON.stringify(job.input.shots))
  throw new Error('EXACT_RETAINED_MATERIAL_BINDING_REQUIRED');
const operationId = `isolated-held-near-repair-${crypto.randomUUID()}`;
const binding = `${operationId}:${specs[0].visualSpec.semanticContract.digest}`;
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, textCalls: 0, textHttp: 0, imageHttp: 4 } });
const signal = AbortSignal.timeout(GENERATION_LIMITS.totalMs);
const ledgerBefore = hash(await readFile('.cache/generation-ledger.json'));
const report = { scope: 'one-held-near-slot-real-free-repair', originalJobId: id, originalHashes: job.input.assetHashes,
  preservedOriginalSlots: [0, 1], bodyUnchanged: true, playerSaveChanged: false, requestModels: { image: BIGMODEL_IMAGE_MODEL, vision: VISUAL_REVIEW_MODEL },
  originalBodyHash: hash(prose.narrative), events: [], attempts: [] };
try {
  await withGenerationBudget(budget, async () => {
    const candidates = prose.imageIds.map((id, promptSlot) => ({ id, promptSlot, source: 'generated', url: `/api/images/generated/${id}` }));
    const kept = await verifyImageCandidates(candidates, { visualSpecs: specs.map((spec) => spec.visualSpec), signal,
      loadAsset: (image) => readGeneratedImageAsset(image.id) });
    if (JSON.stringify(kept.map((image) => image.promptSlot)) !== '[0,1]') throw new Error('OTHER_ORIGINAL_SLOTS_NOT_LOCALLY_QUALIFIED');
    recordImageRejection(binding, 2, ['physical_geometry_uncertain']);
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted();
      const spec = applyImageRetryFeedback(specs[2], binding);
      const generated = await generateCogViewImageSet({ cacheKey: `${operationId}:near:${attempt}`, promptSpecs: [spec],
        userId: 'isolated-near-quality-repair', signal });
      const checked = await verifyImageCandidates(generated.map((image) => ({ ...image, promptSlot: 2, source: 'generated', url: `/api/images/generated/${image.id}` })),
        { visualSpecs: [spec.visualSpec], signal, loadAsset: (image) => readGeneratedImageAsset(image.id),
          onRejected: (_image, _index, issues) => recordImageRejection(binding, 2, issues) });
      const entry = { attempt: attempt + 1, imageIds: generated.map((image) => image.id), locallyAccepted: checked.length };
      report.attempts.push(entry);
      if (!checked.length) continue;
      if (kept.some((image) => image.perceptualHash && checked[0].perceptualHash
        && hammingDistance(image.perceptualHash, checked[0].perceptualHash) <= 5)) {
        entry.reason = 'duplicate_pixels'; recordImageRejection(binding, 2, ['duplicate_pixels']); continue;
      }
      const images = [...kept, checked[0]];
      const review = await reviewVerifiedSceneImageSet(images, { signal, evidence: job.input.evidence,
        loadAsset: (image) => readGeneratedImageAsset(image.id) });
      entry.jointQualified = review.valid; entry.issues = review.issues;
      if (review.valid) {
        report.completedMachineReview = true;
        report.images = images.map((image) => ({ ...image, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed' }));
        report.originalTwoUnchanged = report.images.slice(0, 2).every((image, index) => image.id === prose.imageIds[index]);
        return;
      }
      if (review.rejected.some((image) => image.promptSlot !== 2)) throw new Error('OTHER_RETAINED_SLOTS_REQUIRE_NEW_INSPECTION');
      recordImageRejection(binding, 2, review.issues);
    }
    throw new Error('HELD_NEAR_REPAIR_NOT_QUALIFIED');
  });
} catch (error) { report.error = { code: error.code || error.message, budgetKind: error.budgetKind,
  reviewFailurePhase: error.reviewFailurePhase, detail: error.message }; }
report.budget = budget.snapshot(); report.finalHumanVisualAcceptance = false;
report.playerLedgerFileUnchanged = ledgerBefore === hash(await readFile('.cache/generation-ledger.json'));
report.allOriginalsUnchanged = (await retainedReviewStore.loadBuffers(job)).every((bytes, index) => hash(bytes) === job.input.assetHashes[index]);
await mkdir('artifacts/image-validation', { recursive: true });
const output = `artifacts/image-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-held-near-repair-${id.slice(0, 12)}.json`;
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, completedMachineReview: report.completedMachineReview || false, imageIds: report.images?.map((image) => image.id),
  attempts: report.attempts, error: report.error, budget: report.budget,
  playerLedgerFileUnchanged: report.playerLedgerFileUnchanged, allOriginalsUnchanged: report.allOriginalsUnchanged,
  originalTwoUnchanged: report.originalTwoUnchanged }));
if (!report.completedMachineReview) process.exitCode = 1;
