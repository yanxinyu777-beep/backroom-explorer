// One new, fixed, isolated TEXT -> THREE ORIGINAL IMAGES operation.
// No old operation is resumed. Only root may explicitly run the live case.
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { GenerationBudget, GENERATION_LIMITS, REVIEWED_FOUR_DRAFT_LIMITS,
  withGenerationBudget } from '../server/generation-budget.js';
import { createGenerationLedger } from '../server/generation-ledger.js';
import { loadEnvironment } from '../server/config.js';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { validateSourceSemanticReviewReceipt } from '../server/narrative/source-semantic-review.js';
import { currentSceneTextDigest } from '../server/images/semantic-gate.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION,
  hasCurrentImageCertificates } from '../src/content-contract.js';
import { prepareTurnCommit, verifyTurnPublicationText } from '../src/turn-commit.js';

export const FOCUSED_ILLUSTRATED_CASE = 'focused-illustrated-v42-20261030';
export const LOCATED_ILLUSTRATED_CASE = 'located-illustrated-v43-20261107';
export const NEUTRAL_ILLUSTRATED_CASE = 'neutral-illustrated-v44-20261107';
export const CLARIFIED_ILLUSTRATED_CASE = 'clarified-illustrated-v45-20261108';
export const WIRE_ILLUSTRATED_CASE = 'review-wire-illustrated-v46-20261110';
export const GROUNDED_VISIT_ILLUSTRATED_CASE = 'grounded-visit-illustrated-v47-20261110';
export const LOCAL_FIRST_ILLUSTRATED_CASE = 'local-first-illustrated-v48-20261110';
export const LOCATED_ACTION_ILLUSTRATED_CASE = 'located-action-illustrated-v49-20261110';
export const LOCKED_SENTENCE_ILLUSTRATED_CASE = 'locked-sentence-illustrated-v51-20261111';
export const LOCKED_SENTENCE_NEW_OPERATION = 'locked-sentence-new-op-v51-20261111';
export const ATOMIC_OPENING_ILLUSTRATED_CASE = 'atomic-opening-illustrated-v52-20261111';
export const OBSERVATION_MATERIAL_ILLUSTRATED_CASE = 'observation-material-illustrated-v53-20261111';
export const STABLE_ILLUSTRATED_CASE = 'stable-illustrated-v54-20261112';
export const CONTACT_LENGTH_ILLUSTRATED_CASE = 'contact-length-illustrated-v55-20261113';
export const FOCUSED_ILLUSTRATED_LIMITS = REVIEWED_FOUR_DRAFT_LIMITS;
const root = fileURLToPath(new URL('../', import.meta.url));
const expectedContract = 42;
export const FOCUSED_ILLUSTRATED_CASES = Object.freeze(Object.fromEntries([
  [FOCUSED_ILLUSTRATED_CASE, 42, 'level-c-770', FOCUSED_ILLUSTRATED_LIMITS, 19],
  [LOCATED_ILLUSTRATED_CASE, 43, 'level-c-770', FOCUSED_ILLUSTRATED_LIMITS, 20],
  [NEUTRAL_ILLUSTRATED_CASE, 44, 'level-c-770', FOCUSED_ILLUSTRATED_LIMITS, 21],
  [CLARIFIED_ILLUSTRATED_CASE, 45, 'level-c-770', FOCUSED_ILLUSTRATED_LIMITS, 22],
  [WIRE_ILLUSTRATED_CASE, 46, 'level-603', GENERATION_LIMITS, 23],
  [GROUNDED_VISIT_ILLUSTRATED_CASE, 47, 'level-603', GENERATION_LIMITS, 24],
  [LOCAL_FIRST_ILLUSTRATED_CASE, 48, 'level-603', GENERATION_LIMITS, 26],
  [LOCATED_ACTION_ILLUSTRATED_CASE, 49, 'level-603', GENERATION_LIMITS, 27],
  [LOCKED_SENTENCE_ILLUSTRATED_CASE, 51, 'level-603', GENERATION_LIMITS, 28],
  // The morning operation lost its process after its first charged request
  // and never returned a body. A later user continuation is a NEW operation.
  [LOCKED_SENTENCE_NEW_OPERATION, 51, 'level-603', GENERATION_LIMITS, 28],
  [ATOMIC_OPENING_ILLUSTRATED_CASE, 52, 'level-c-868', GENERATION_LIMITS, 29],
  [OBSERVATION_MATERIAL_ILLUSTRATED_CASE, 53, 'level-c-868', GENERATION_LIMITS, 30],
  [STABLE_ILLUSTRATED_CASE, 54, 'level-c-868', GENERATION_LIMITS, 30],
  [CONTACT_LENGTH_ILLUSTRATED_CASE, 55, 'level-c-868', GENERATION_LIMITS, 31],
].map(([id, contract, levelSlug, limits, requiredClosed]) => [id,
  Object.freeze({ contract, levelSlug, limits, requiredClosed })])));
const caseContracts = Object.freeze(Object.fromEntries(Object.entries(FOCUSED_ILLUSTRATED_CASES)
  .map(([id, definition]) => [id, definition.contract])));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = code => Object.assign(new Error(code), { code, retryable: false });
const snapshot = value => JSON.parse(JSON.stringify(value));

export function parseFocusedArguments(args) {
  const allowed = ['--live', ...Object.keys(caseContracts).map(id => `--diagnostic=${id}`)];
  if (!Array.isArray(args) || args.some(arg => !allowed.includes(arg)) || new Set(args).size !== args.length)
    throw fail('FOCUSED_DIAGNOSTIC_ARGUMENT_INVALID');
  if (args.filter(arg => arg.startsWith('--diagnostic=')).length > 1) throw fail('FOCUSED_DIAGNOSTIC_ARGUMENT_INVALID');
  if (args.includes('--live') && args.length !== 2) throw fail('FOCUSED_DIAGNOSTIC_EXPLICIT_CASE_REQUIRED');
  const selected = Object.keys(caseContracts).find(id => args.includes(`--diagnostic=${id}`));
  return { live: args.includes('--live'), ...(selected && selected !== FOCUSED_ILLUSTRATED_CASE
    ? { caseId: selected } : {}) };
}

export async function claimFocusedOperation(folder, record) {
  await mkdir(folder, { recursive: true });
  // The marker, not a mutable success/failure flag, owns the one attempt.
  await writeFile(path.join(folder, 'once.json'), JSON.stringify(record, null, 2), { flag: 'wx' });
}

// Field-for-field counterpart of the normal /api/images/scene route. No new
// image-specific story, alternate source scope or replacement text is made.
export function focusedImageOptions(state, signal) {
  const scene = state.currentScene, level = state.currentLevel;
  const content = [scene.narrative, scene.situation, scene.statusText, scene.transitionHint,
    ...(Array.isArray(scene.changed) ? scene.changed : [])].filter(Boolean).join('|');
  return { runId: state.runId,
    sceneKey: `${state.runId}:${level.slug}:${state.turnCount}:${state.levelTurn}:${hash(content).slice(0, 16)}`,
    sceneTitle: scene.sceneTitle, narrative: scene.narrative, sourceScope: scene.sourceScope,
    situation: scene.situation, statusText: scene.statusText, transitionHint: scene.transitionHint,
    changed: scene.changed, primaryAnomaly: scene.primaryAnomaly, temporaryAnchor: scene.temporaryAnchor,
    entityBehavior: scene.entityBehavior, prompts: [scene.imagePromptText, ...(scene.imagePrompts ?? [])].filter(Boolean),
    turnCount: state.turnCount, levelTurn: state.levelTurn, actionText: scene.actionText || scene.statusText || '',
    visualContinuity: scene.visualContinuity, recentImageIdentities: [], previousLevelSlug: '', previousScene: null,
    generationAttempt: 0, forceGeneratedOnOpening: true, retainedSceneImages: scene.sceneImages, signal };
}

/** Narrow transport policy for this diagnostic process. Source acquisition
 * and dependency downloads cannot silently borrow an old GET allowance.
 * Original-image downloads are allowed only after this operation's actual
 * free CogView response issued that URL. No credentials or request bodies
 * are retained by this transport observer. */
export function createFocusedFetchGuard(fetchImpl, { onProviderResponse = async () => {} } = {}) {
  const generatedUrls = new Set();
  const stats = { textPosts: 0, imagePosts: 0, visionPosts: 0, generatedGets: 0,
    deniedSourceOrDependencyRequests: 0, sourceHttp: 0 };
  const endpoints = new Map([
    ['https://spark-api-open.xf-yun.com/v1/chat/completions', ['textPosts', '4.0Ultra']],
    ['https://open.bigmodel.cn/api/paas/v4/images/generations', ['imagePosts', 'cogview-3-flash']],
    ['https://open.bigmodel.cn/api/paas/v4/chat/completions', ['visionPosts', 'glm-4.1v-thinking-flash']],
  ]);
  const fetchGuard = async (input, options = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const method = String(options.method || 'GET').toUpperCase();
    const endpoint = endpoints.get(url);
    let kind;
    if (method === 'POST' && endpoint) {
      let body; try { body = JSON.parse(options.body); } catch { throw fail('FOCUSED_PROVIDER_WIRE_INVALID'); }
      if (body?.model !== endpoint[1]) throw fail('FOCUSED_PROVIDER_MODEL_FORBIDDEN');
      kind = endpoint[0];
    } else if (method === 'GET' && generatedUrls.has(url)) kind = 'generatedGets';
    else { stats.deniedSourceOrDependencyRequests++; throw fail('FOCUSED_SOURCE_OR_DEPENDENCY_HTTP_FORBIDDEN'); }
    stats[kind]++;
    // Observe redirects ourselves: no implicit download or credential-bearing
    // redirect can escape the exact endpoint/issued-original policy.
    let response = await fetchImpl(input, { ...options, redirect: method === 'GET' ? 'manual' : 'error' });
    if (kind === 'generatedGets') {
      let currentUrl = url;
      for (let redirects = 0; [301, 302, 303, 307, 308].includes(response.status); redirects++) {
        const location = response.headers.get('location');
        if (!location || redirects >= 5) throw fail('FOCUSED_GENERATED_REDIRECT_INVALID');
        const target = new URL(location, currentUrl);
        if (target.protocol !== 'https:') throw fail('FOCUSED_GENERATED_REDIRECT_INVALID');
        generatedUrls.add(target.href); currentUrl = target.href;
        await response.body?.cancel(); stats.generatedGets++;
        response = await fetchImpl(currentUrl, { ...options, redirect: 'manual' });
      }
    }
    if (kind !== 'generatedGets') {
      const raw = await response.clone().text();
      let payload; try { payload = JSON.parse(raw); } catch { /* preserve non-JSON provider response too */ }
      if (kind === 'imagePosts' && response.ok) for (const item of Array.isArray(payload?.data) ? payload.data : []) {
        try { const target = new URL(item.url); if (target.protocol === 'https:') generatedUrls.add(target.href); } catch { /* not a URL */ }
      }
      await onProviderResponse({ kind, status: response.status, rawBody: raw });
    }
    return response;
  };
  return { fetch: fetchGuard, snapshot: () => ({ ...stats }) };
}

function assertTextResult(generated) {
  if (!generated?._sceneCard || generated._qualityResult?.valid !== true
    || generated._qualityResult.errors?.some(item => ['high', 'critical'].includes(item.severity))
    || generated._sourceSemanticReview?.publicationReady !== true
    || !validateSourceSemanticReviewReceipt(generated._sourceSemanticReceipt, generated._sceneCard, generated.narrative).valid
    || (String(generated.narrative).match(/\p{Script=Han}/gu)?.length || 0) < 500) throw fail('FOCUSED_TEXT_NOT_QUALIFIED');
}

// Dependencies are server-side QA seams, never CLI/model/player choices.
// Unit-test substitutes prove wiring only, not prose or pixel quality.
export async function executeFocusedIllustratedTurn({ level, budget, services, signal,
  onDiagnostic = async () => {}, onProgress = () => {}, caseId = FOCUSED_ILLUSTRATED_CASE }) {
  if (!Object.hasOwn(caseContracts, caseId)) throw fail('FOCUSED_DIAGNOSTIC_ARGUMENT_INVALID');
  const { levelSlug } = FOCUSED_ILLUSTRATED_CASES[caseId];
  return withGenerationBudget(budget, async () => {
    let generated = null, writerCalls = 0;
    const state = await services.startRun({ recordMemory: false, skipImages: true,
      levelSlug, levelLoader: async requested => {
        if (requested !== levelSlug) throw fail('FOCUSED_LEVEL_CHANGED');
        return structuredClone(level);
      }, generationOperationId: caseId, signal,
      onProgress, sceneGenerator: async options => {
        if (++writerCalls !== 1) throw fail('FOCUSED_STORY_RESTART_FORBIDDEN');
        generated = await services.generateScene({ ...options, onDiagnostic });
        await onDiagnostic({ stage: 'generated_scene_result', narrative: generated.narrative,
          narrativeSha256: hash(generated.narrative), sceneCard: generated._sceneCard,
          quality: generated._qualityResult, sourceReview: generated._sourceSemanticReview,
          sourceReceipt: generated._sourceSemanticReceipt });
        assertTextResult(generated);
        return generated;
      } });
    if (!generated || state?.currentLevel?.slug !== levelSlug
      || state.currentScene?.narrative !== generated.narrative
      || state.currentScene.textContractVersion !== SCENE_TEXT_CONTRACT_VERSION
      || state.currentScene.textQuality?.passed !== true
      || state.currentScene.textQuality.validatorVersion !== SCENE_TEXT_VALIDATOR_VERSION)
      throw fail('FOCUSED_FINAL_STORY_BINDING_INVALID');
    signal?.throwIfAborted();
    if (budget.remainingMs('textCalls') <= 0) throw budget.fail('textCalls_deadline');
    await onDiagnostic({ stage: 'text_qualified_before_images', state, textSha256: hash(state.currentScene.narrative) });
    onProgress({ phase: 'actual_three_image_delivery', message: '正文已过真实程序门，开始同一操作的三图路径。' });
    let images;
    if ([OBSERVATION_MATERIAL_ILLUSTRATED_CASE, STABLE_ILLUSTRATED_CASE, CONTACT_LENGTH_ILLUSTRATED_CASE].includes(caseId)) {
      // Use the real browser publication gate and bounded slot-completion
      // loop with the exact same operation, prose and absolute deadline.
      await verifyTurnPublicationText(state.currentScene, caseId, signal);
      const complete = await prepareTurnCommit(state, { operationId: caseId, signal,
        onProgress: ({ attempt }) => onProgress({ phase: 'image_slots', attempt, message: '仅补原回合缺失镜头并复核。' }),
        fetchImages: async candidate => {
          try {
            return await services.buildImages(level, { ...focusedImageOptions(candidate, signal),
              generationAttempt: candidate.generationAttempt });
          } catch (error) {
            // The web response classifier, not the mere presence of an
            // exception, decides whether another slot request is legitimate.
            // Local detector/format failures must not become new generation.
            signal?.throwIfAborted();
            const publicError = services.classifyImageError?.(error);
            throw Object.assign(error instanceof Error ? error : fail('FOCUSED_IMAGE_PIPELINE_FAILED'),
              { retryable: publicError?.retryable === true });
          }
        },
      });
      images = complete.currentScene.sceneImages;
    } else images = await services.buildImages(level, focusedImageOptions(state, signal));
    await onDiagnostic({ stage: 'image_pipeline_result', images });
    if (budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
    if (!hasCurrentImageCertificates(images, state.currentScene)
      || images.some(image => !Number.isFinite(image.qualityScore) || image.qualityScore < 80
        || image.finalTextDigest !== currentSceneTextDigest(state.currentScene))) throw fail('FOCUSED_THREE_IMAGE_CERTIFICATES_INCOMPLETE');
    const originals = [];
    for (const [index, image] of images.entries()) {
      const asset = await services.readOriginal(image, signal);
      if (!Buffer.isBuffer(asset?.buffer) || !asset.buffer.length) throw fail('FOCUSED_LOCAL_ORIGINAL_MISSING');
      const bytes = Buffer.from(asset.buffer), sha256 = hash(bytes);
      const metadata = await services.inspectOriginal(bytes);
      if (metadata.width < 1024 || metadata.height < 932 || !Number.isInteger(metadata.width)
        || !Number.isInteger(metadata.height) || originals.some(item => item.sha256 === sha256)
        || image.assetHash && image.assetHash !== sha256
        || image.generationLabelEvidence?.assetHash && image.generationLabelEvidence.assetHash !== sha256)
        throw fail('FOCUSED_NATIVE_ORIGINAL_INVALID');
      originals.push({ index, bytes, sha256, width: metadata.width, height: metadata.height, format: metadata.format || 'img' });
    }
    signal?.throwIfAborted();
    if (budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
    return { state: { ...state, currentScene: { ...state.currentScene, sceneImages: images } }, generated, originals };
  });
}

async function treeFiles(workspace, directory) {
  const entries = await readdir(path.join(workspace, directory), { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory()
    ? treeFiles(workspace, `${directory}/${entry.name}`)
    : entry.isFile() ? [`${directory}/${entry.name}`] : []))).flat();
}
const hashes = async (workspace, paths) => Promise.all([...new Set(paths)].sort().map(async relative => ({
  path: relative, sha256: hash(await readFile(path.join(workspace, relative))),
})));
async function closedCaseFiles(workspace, excludeCaseId) {
  const files = ['.cache/generation-ledger.json', '.cache/story-memory.json']; let count = 0;
  for (const group of ['text-validation', 'gameplay-validation']) {
   for (const entry of await readdir(path.join(workspace, `artifacts/${group}`), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === excludeCaseId) continue;
    const folder = `artifacts/${group}/${entry.name}`;
    try { await readFile(path.join(workspace, folder, 'once.json')); await readFile(path.join(workspace, folder, 'result.json')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    files.push(...await treeFiles(workspace, folder)); count++;
   }
  }
  files.push(...await treeFiles(workspace, 'artifacts/cache-preservation/20261106-before-focused-v42'));
  files.push(...await treeFiles(workspace, 'artifacts/text-validation/player-c603-20261109-before-review-transport'));
  for (const id of [LOCKED_SENTENCE_ILLUSTRATED_CASE, OBSERVATION_MATERIAL_ILLUSTRATED_CASE]) {
    if (id === excludeCaseId) continue;
    const interrupted = `artifacts/gameplay-validation/${id}`;
    try {
      await readFile(path.join(workspace, interrupted, 'once.json'));
      // During a brand-new invocation there is no marker yet. A stopped
      // run's records are evidence even without a result.json.
      if (!files.includes(`${interrupted}/once.json`)) files.push(...await treeFiles(workspace, interrupted));
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { files, count };
}
const implementationFiles = async () => [...await treeFiles(root, 'server'), ...await treeFiles(root, 'src'),
  'scripts/check-focused-illustrated-live.js', 'package.json', 'package-lock.json']
  .filter(file => /\.(?:js|jsx|mjs|cjs|ts|tsx|css|json)$/u.test(file) && !/\.test\.[cm]?[jt]sx?$/u.test(file)).sort();

export function focusedErrorRecord(error) {
  const names = ['code', 'message', 'reason', 'budgetKind', 'reviewFailurePhase', 'reviewStage', 'requiredRequests', 'remainingRequests', 'imageReasons', 'verifiedCount',
    'rejectedNarrative', 'qualityResult', 'revisions', 'modelCalls', 'maxModelCalls', 'proseDraftCount',
    'reviewResponse', 'reviewTermination', 'reviewOutput', 'reviewProtocolHistory', 'formatAttempts'];
  return { code: error?.code || 'FOCUSED_OPERATION_FAILED',
    ...Object.fromEntries(names.filter(name => error?.[name] !== undefined).map(name => [name, snapshot(error[name])])) };
}

async function runLive(caseId = FOCUSED_ILLUSTRATED_CASE) {
  if (!Object.hasOwn(caseContracts, caseId)) throw fail('FOCUSED_DIAGNOSTIC_ARGUMENT_INVALID');
  const { levelSlug, limits, requiredClosed } = FOCUSED_ILLUSTRATED_CASES[caseId];
  if (SCENE_TEXT_CONTRACT_VERSION !== caseContracts[caseId]) throw fail('FOCUSED_EXPECTED_TEXT_CONTRACT_CHANGED');
  loadEnvironment();
  if (!String(process.env.SPARK_API_PASSWORD || '').trim() || !String(process.env.BIGMODEL_API_KEY || '').trim())
    throw fail('FOCUSED_PROVIDER_CREDENTIAL_MISSING');
  const rawLevel = await primarySourceArchive.get(levelSlug);
  if (!rawLevel || rawLevel.loreSource?.truncated !== false) throw fail('FOCUSED_COMPLETE_ARCHIVE_REQUIRED');
  const sourceHash = primarySourceContentHash(rawLevel);
  const [{ startRun }, { generateSceneWithSceneCard }, { buildSceneImages, loadSceneImageOriginal },
    { normalizeRuntimeLevel }, { readGeneratedImageAsset }, { readSourceOriginalAsset }, { classifyError }, sharpModule] = await Promise.all([
    import('../server/story.js'), import('../server/narrative/scene-generator.js'), import('../server/backrooms.js'),
    import('../server/level-enhancer.js'), import('../server/cogview.js'), import('../server/source-original-assets.js'), import('../server/index.js'), import('sharp'),
  ]);
  const level = normalizeRuntimeLevel(rawLevel);
  const protectedBefore = await closedCaseFiles(root, caseId);
  if (protectedBefore.count < requiredClosed) throw fail('FOCUSED_CLOSED_CASE_EVIDENCE_MISSING');
  const protectedHashes = await hashes(root, protectedBefore.files);
  const implementation = await hashes(root, await implementationFiles());
  const fingerprint = hash(JSON.stringify(implementation));
  const folder = path.join(root, 'artifacts/gameplay-validation', caseId);
  const ledger = createGenerationLedger(path.join(folder, 'operation-ledger.json'));
  const operationKey = hash(caseId);
  const persistBudget = () => ledger.save([{ key: operationKey, startedAt: budget.startedAt,
    used: { ...budget.used }, limits: budget.limits, profile: budget.profile }]);
  const budget = new GenerationBudget({ limits, onCharge: persistBudget });
  await claimFocusedOperation(folder, { caseId,
    pid: process.pid, startedAt: new Date(budget.startedAt).toISOString(), sourceHash,
    limits: budget.limits, profile: budget.profile, implementationFingerprint: fingerprint });
  persistBudget();
  const report = { schemaVersion: 'focused-illustrated-operation-v2-closed-case-preservation', caseId,
    levelSlug, sourceHash, textContractVersion: SCENE_TEXT_CONTRACT_VERSION, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
    soleAuthor: 'Spark 4.0Ultra', productionReviewerChanged: false, diagnosticOnly: true,
    resourceValidationScope: 'controlled-existing-local-material-and-free-generation', sourceAcquisitionAcceptance: false,
    prewrittenProseOrSkeletonUsed: false, randomFirstLevelAcceptance: false, continuousGameplayAcceptance: false,
    literaryAcceptance: false, pixelAcceptance: false, completeProductAcceptance: false, machineCompleteTurn: false,
    startedAt: new Date(budget.startedAt).toISOString(), implementationFingerprint: fingerprint,
    implementationFiles: implementation, protectedFiles: protectedHashes, diagnostics: [], events: [] };
  const secrets = [process.env.SPARK_API_PASSWORD, process.env.BIGMODEL_API_KEY].filter(Boolean);
  const redact = value => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED_CREDENTIAL_ECHO]'), value);
  let sequence = 0;
  const record = async data => {
    const event = JSON.parse(redact(JSON.stringify({ at: new Date().toISOString(), ...data, budget: budget.snapshot() })));
    report.diagnostics.push(event);
    await writeFile(path.join(folder, `${String(++sequence).padStart(3, '0')}-${String(data.stage).replace(/[^a-z_-]/gi, '')}.json`), JSON.stringify(event, null, 2), { flag: 'wx' });
  };
  const originalFetch = globalThis.fetch;
  const guarded = createFocusedFetchGuard(originalFetch, { onProviderResponse: data => record({ stage: 'provider_response', ...data }) });
  // This single-purpose process keeps the guard until exit, also covering
  // late cancelled work; restoring fetch must not reopen source HTTP.
  globalThis.fetch = guarded.fetch;
  try {
    for (const item of implementation) {
      if (budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
      const bytes = await readFile(path.join(root, item.path));
      if (hash(bytes) !== item.sha256) throw fail('FOCUSED_IMPLEMENTATION_CHANGED_BEFORE_REQUEST');
      const destination = path.join(folder, 'implementation', item.path);
      await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, bytes, { flag: 'wx' });
    }
    await writeFile(path.join(folder, 'input.json'), JSON.stringify({ level, sourceHash }, null, 2), { flag: 'wx' });
    const result = await executeFocusedIllustratedTurn({ level, budget, signal: budget.signal('total'), caseId,
      services: { startRun, generateScene: generateSceneWithSceneCard, buildImages: buildSceneImages, classifyImageError: classifyError,
        readOriginal: (image, signal) => loadSceneImageOriginal(image, { signal,
          loadGeneratedOriginal: id => readGeneratedImageAsset(id, { localOnly: true }), loadSourceOriginal: readSourceOriginalAsset,
          loadRemoteOriginal: async () => null }),
        inspectOriginal: bytes => sharpModule.default(bytes).metadata() },
      onDiagnostic: record, onProgress: event => {
        report.events.push({ at: new Date().toISOString(), ...event });
        console.log(JSON.stringify({ phase: event.phase, attempt: event.attempt, message: event.message }));
      } });
    report.state = result.state;
    report.nativeOriginals = [];
    for (const item of result.originals) {
      const { bytes, ...metadata } = item;
      const name = `${String(item.index + 1).padStart(2, '0')}-original.${['png', 'jpeg', 'webp'].includes(item.format) ? item.format : 'img'}`;
      await writeFile(path.join(folder, name), bytes, { flag: 'wx' });
      report.nativeOriginals.push({ ...metadata, file: name });
    }
    if (budget.remainingMs('total') <= 0) throw budget.fail('total_deadline');
    report.machineCompleteTurn = true;
  } catch (error) {
    report.error = JSON.parse(redact(JSON.stringify(focusedErrorRecord(error))));
    await record({ stage: 'operation_error', error: report.error });
  } finally {
    const verify = async (name, work) => { try { report[name] = await work(); }
      catch (error) { report[name] = false; (report.verificationErrors ??= []).push({ stage: name, code: error.code || 'RECHECK_FAILED' }); } };
    await verify('protectedFilesUnchanged', async () => JSON.stringify(protectedHashes)
      === JSON.stringify(await hashes(root, (await closedCaseFiles(root, caseId)).files)));
    await verify('implementationUnchanged', async () => fingerprint === hash(JSON.stringify(await hashes(root, await implementationFiles()))));
    await verify('permanentSourceUnchanged', async () => sourceHash === primarySourceContentHash(await primarySourceArchive.get(levelSlug)));
    report.budget = budget.snapshot(); report.transport = guarded.snapshot(); report.completedAt = new Date().toISOString();
    report.machineCompleteTurn &&= report.protectedFilesUnchanged && report.implementationUnchanged && report.permanentSourceUnchanged;
    await writeFile(path.join(folder, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  }
  console.log(JSON.stringify({ output: path.relative(root, path.join(folder, 'result.json')),
    machineCompleteTurn: report.machineCompleteTurn, literaryAcceptance: false, pixelAcceptance: false,
    nativeOriginals: report.nativeOriginals?.length || 0, used: report.budget.used, elapsedMs: report.budget.elapsedMs,
    error: report.error?.code || null, transport: report.transport,
    protectedFilesUnchanged: report.protectedFilesUnchanged, implementationUnchanged: report.implementationUnchanged }));
  if (!report.machineCompleteTurn) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { live, caseId = FOCUSED_ILLUSTRATED_CASE } = parseFocusedArguments(process.argv.slice(2));
  if (live) await runLive(caseId);
  else console.log(JSON.stringify({ caseId, modelHttp: 0, defaultOffline: true,
    required: `--live --diagnostic=${caseId}`, expectedContract: caseContracts[caseId],
    levelSlug: FOCUSED_ILLUSTRATED_CASES[caseId].levelSlug,
    limits: FOCUSED_ILLUSTRATED_CASES[caseId].limits, randomFirstLevelAcceptance: false, completeProductAcceptance: false }));
}
