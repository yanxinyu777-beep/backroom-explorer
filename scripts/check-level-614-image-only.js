// Exactly one authorized isolated image-quality case. No HTTP without --live.
// Archive excerpts are visual evidence, not player prose or a saved turn.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { claimFocusedOperation, createFocusedFetchGuard } from './check-focused-illustrated-live.js';
import { createInitialSourceScope, projectSourceTurn, validateSourceScope } from '../server/source-turn-scope.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const id = 'level-614-images-only-20261203-center-v1';
const output = path.join(root, 'artifacts/gameplay-validation', id);
const slug = 'level-614';
const archiveSha = '80b01997df36076f10851f06658a6728954a3a4583ad4ec6a5b0412967101f96';
const archiveFile = `data/primary-source-archive-v1/${slug}/${archiveSha}.json`;
const protectedOperations = ['f996ef5402aa38eae1444a9da5af4d9b958cfce7182bf4a726c161bef9063547',
  '98feb57ca9224b06afbcdc2ee21fd2b722b4998def994131f69d2878f5ad5c7e'];
const protectedJobs = ['075d364b9f8e3cb1956a70fe24cf93a7d7cfbbea6307e128b2c7082cbe52e65f',
  '713f9569cb49a273c57ce08915fe915aa24797eb6e0b3ff14b570a5ae4353367'];
const priorOriginalIds = ['b1c7fe2d1991ab705524ebc81b65fe3a87af8060', 'd1403e99257ffd87bc5ad5df54e3b0fb74f9fdef',
  'ca9ea9c16cd958945202114ce9aa6c05917d12a0', '31882fd66c5702a7045949565cac0df7feecf74f',
  'd6e379d144b066e8f77436bab2a01d9c0599d9f6', 'b78d598edec6b7a29d651024476ab120a22479ae',
  '07aad9368f47c0110454a3b8365fc696d5d53277', '3959d53c9b90de0a116767fa5b87257435b32f3c'];
const protectedFiles = [archiveFile, '.cache/generation-ledger.json', '.cache/story-memory.json',
  ...protectedOperations.flatMap(hash => [`.cache/story-completions/${hash}.json`, `.cache/image-slot-operations-v1/${hash}.json`]),
  ...protectedJobs.map(hash => `.cache/image-review-jobs/${hash}.job.json`),
  '.cache/pixel-observations-v1/d8f3c8c2dc4a499b33f030a07fd0324e094087ce421198f34c00376a925bdb27.json',
  '.cache/pixel-observations-v1/38b4032d93cc21140a5bc3d1107cd6ecb19625906e1c4c7a7ffe5f5b2362b6ce.json',
  ...priorOriginalIds.flatMap(image => [`.cache/cogview/${image}.img`, `.cache/generated-original-bindings-v1/${image}.json`])];
const phrases = ['广袤的草原，地表上零星分布着一些小型森林', '有一座长满青草的小丘，丘顶矗立着一块石碑',
  '该层级的天气常年保持晴朗，天空中漂浮着少许云朵，缓缓掠过蔚蓝的苍穹'];
const sha = value => createHash('sha256').update(value).digest('hex');
const fail = code => Object.assign(new Error(code), { code, retryable: false });
const safeCode = value => typeof value === 'string' && /^[a-z\d_.:-]{1,100}$/iu.test(value) ? value : null;
const json = (file, value) => writeFile(file, JSON.stringify(value, null, 2), { flag: 'wx' });
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const snapshot = () => Promise.all(protectedFiles.map(async file => ({ file, sha256: sha(await readFile(path.join(root, file))) })));
const snapshotsMatch = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function sourceCase() {
  const archive = await readJson(path.join(root, archiveFile));
  const level = archive.level;
  const sourceScope = createInitialSourceScope(level);
  if (archive.key !== slug || archive.sourceHash !== archiveSha || level?.slug !== slug
    || sourceScope.location !== '中心' || sourceScope.selectionReason !== 'source-arrival'
    || sourceScope.sourceRefs[0]?.entryIndex !== 13 || !validateSourceScope(level, sourceScope)) throw fail('LEVEL614_IMAGE_SOURCE_INVALID');
  const projection = projectSourceTurn(level, sourceScope, { strictLocalVariants: true });
  const line = level.loreSource.entries[13].text;
  if (phrases.some(phrase => !line.includes(phrase)
    || !projection.observations.some(observation => observation.sourceRef.entryIndex === 13 && observation.text.includes(phrase)))) {
    throw fail('LEVEL614_IMAGE_CURRENT_EVIDENCE_INVALID');
  }
  const exactReferences = phrases.map(phrase => ({ entryIndex: 13, text: phrase, charStart: line.indexOf(phrase),
    charEnd: line.indexOf(phrase) + phrase.length }));
  const scene = { narrative: `${phrases.join('。')}。`, sceneTitle: '草原中心', sourceScope,
    sceneImages: [], actionText: '观察刚刚切入后的周围环境' };
  return { level, scene, exactReferences };
}

function planCase({ level, scene }, game, semantic) {
  const runId = `${id}-isolated`;
  const opts = { ...scene, runId, operationId: id, action: scene.actionText, turnCount: 0, levelTurn: 0,
    sceneKey: semantic.sceneImageRequestKey(runId, slug, 0, 0, scene), recentImageIdentities: [], forceGeneratedOnOpening: true };
  const specs = game.buildStableGeneratedPromptSpecs(level, opts);
  if (specs.length !== 3 || new Set(specs.map(spec => spec.prompt)).size !== 3
    || specs.some((spec, index) => spec.slot !== index || !spec.visualSpec?.semanticContract?.digest
      || /小屋|草顶|屋顶|蒸汽|间歇泉/u.test(spec.visualSpec.evidenceText))
    || !/石碑/u.test(specs[0].visualSpec.evidenceText) || specs[2].visualSpec.focusObject !== '石碑') throw fail('LEVEL614_IMAGE_SHOT_PLAN_INVALID');
  return { opts, specs };
}

function safeFailure(error) {
  return { code: safeCode(error?.code) ?? 'IMAGE_CASE_UNCLASSIFIED',
    stage: safeCode(error?.reviewFailurePhase ?? error?.reviewStage ?? error?.stage),
    reason: safeCode(error?.reason ?? error?.detectorReason), verifiedCount: error?.verifiedCount ?? null,
    requiredRequests: error?.requiredRequests ?? null, remainingRequests: error?.remainingRequests ?? null,
    localImageReasons: Array.isArray(error?.imageReasons) ? error.imageReasons.slice(0, 3) : [] };
}

// This only inspects the isolated production slot ledger after the first
// live attempt. A provider ambiguity, format issue or joint review cannot
// earn a fourth image. Only the single already-rejected local slot can.
async function localRejectedSlot(stage, error, budget, seen) {
  if (error?.code !== 'SCENE_IMAGES_INCOMPLETE' || error.verifiedCount !== 2
    || budget.used.imageHttp !== 3 || budget.used.visionHttp !== 0 || seen.size !== 3
    || new Set([...seen.values()].map(item => item.slot)).size !== 3) return null;
  const receipt = await readJson(path.join(stage, '.cache/image-slot-operations-v1', `${sha(id)}.json`));
  const slots = receipt.record?.slots;
  if (receipt.record?.operationHash !== sha(id) || receipt.record.startedAt !== budget.startedAt
    || receipt.sha256 !== sha(JSON.stringify(receipt.record)) || !Array.isArray(slots) || slots.length !== 3) throw fail('LEVEL614_IMAGE_SLOT_PROOF_INVALID');
  const revised = slots.flatMap((slot, index) => slot.revision === 1 && Array.isArray(slot.feedback) && slot.feedback.length
    && !slot.feedback.includes('joint_review_mismatch') ? [index] : []);
  return revised.length === 1 && slots.every((slot, index) => index === revised[0] || slot.revision === 0) ? revised[0] : null;
}

async function liveCase(input) {
  const before = await snapshot();
  const originalHashes = new Set(before.filter(item => /\.cache\/cogview\/.*\.img$/u.test(item.file)).map(item => item.sha256));
  const parent = path.join(root, '.cache/campaign-image-workspaces');
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(path.join(parent, 'level-614-'));
  for (const relative of ['package.json', 'server', 'src', 'data/source-image-credits-v1', '.cache/models/yolos-tiny',
    '.cache/source-original-resolutions-v1', '.cache/source-images', '.cache/source-original-assets', '.cache/pixel-quality-holds-v1',
    '.cache/pixel-observation-amendments-v1', '.cache/pixel-observations-v1']) {
    await cp(path.join(root, relative), path.join(stage, relative), { recursive: true, filter: file => !file.endsWith('.test.js') });
  }
  if (typeof process.loadEnvFile === 'function') process.loadEnvFile(path.join(root, '.env'));
  const nativeFetch = globalThis.fetch;
  const previousDirectory = process.cwd();
  const stamp = () => new Date().toISOString();
  let claimed = false; let budget; let fourthSlot = null;
  const event = (name, data = {}) => {
    if (claimed) appendFileSync(path.join(output, 'events.ndjson'), `${JSON.stringify({ at: stamp(), name, ...data })}\n`);
  };
  const transport = createFocusedFetchGuard(nativeFetch, { onProviderResponse: async ({ kind, status, rawBody }) => {
    let response; try { response = JSON.parse(rawBody); } catch { /* provider's non-JSON body is still a failure */ }
    event('provider_response', { kind, status, code: safeCode(String(response?.error?.code ?? '')),
      finishReason: safeCode(response?.choices?.[0]?.finish_reason) });
  } });
  globalThis.fetch = (input, options) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    if (!claimed || !budget || /chat\/completions/u.test(url) && url !== 'https://open.bigmodel.cn/api/paas/v4/chat/completions')
      throw fail('LEVEL614_IMAGE_NETWORK_OUT_OF_SCOPE');
    if (budget.remainingMs('imageHttp') <= 0) throw fail('LEVEL614_IMAGE_DEADLINE');
    const stats = transport.snapshot();
    if (url === 'https://open.bigmodel.cn/api/paas/v4/images/generations' && stats.imagePosts >= (fourthSlot === null ? 3 : 4)
      || url === 'https://open.bigmodel.cn/api/paas/v4/chat/completions' && stats.visionPosts >= 4) throw fail('LEVEL614_IMAGE_TRANSPORT_CAP');
    return transport.fetch(input, options);
  };
  try {
    process.chdir(stage);
    const mod = file => import(pathToFileURL(path.join(stage, file)).href);
    const [game, provider, vision, person, ocr, budgetModule, ledgerModule, contract, semantic, source, approvals] = await Promise.all([
      'server/backrooms.js', 'server/cogview.js', 'server/images/scene-visual-review.js', 'server/images/person-detector.js',
      'server/images/native-text-detector.js', 'server/generation-budget.js', 'server/generation-ledger.js', 'src/content-contract.js',
      'server/images/semantic-gate.js', 'server/images/source-scene-candidates.js', 'server/images/scene-image-approval-store.js',
    ].map(mod));
    provider.assertFreeImageModel();
    if (!process.env.BIGMODEL_API_KEY || provider.BIGMODEL_IMAGE_MODEL !== 'cogview-3-flash'
      || vision.VISUAL_REVIEW_MODEL !== 'glm-4.1v-thinking-flash') throw fail('LEVEL614_IMAGE_FREE_MODELS_MISSING');
    const { level, scene, exactReferences } = input;
    const { opts, specs } = planCase(input, game, semantic);
    const fullFinalTextHash = sha(semantic.buildCurrentSceneFinalText(scene));
    const [personReady, ocrReady, sourceCandidates] = await Promise.all([person.ensurePersonDetectorReady(),
      sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#999999' } }).png().toBuffer().then(ocr.runWindowsTextInspection),
      source.prepareSourceSceneCandidates(level)]);
    if (!personReady || !ocrReady.complete || sourceCandidates.report.sourceHttpCalls || sourceCandidates.report.modelHttpCalls
      || sourceCandidates.candidates.length !== 0) throw fail('LEVEL614_IMAGE_PREFLIGHT_INVALID');
    const limits = { ...budgetModule.GENERATION_LIMITS, textCalls: 0, textHttp: 0, imageHttp: 4, visionHttp: 4, totalMs: 420000 };
    budget = new budgetModule.GenerationBudget({ limits });
    await claimFocusedOperation(output, { id, startedAt: budget.startedAt, deadlineAt: budget.startedAt + limits.totalMs, limits,
      purpose: 'source-backed still-image validation only; not a text or whole-game test', playerTurn: false,
      source: { slug, archiveSha, scope: scene.sourceScope, exactReferences }, fullFinalTextHash,
      privateStage: path.relative(root, stage), shots: specs.map(spec => ({ slot: spec.slot,
        focus: spec.visualSpec.focusObject ?? '', prompt: spec.prompt, promptHash: sha(spec.prompt) })),
      localChecks: { person: true, ocr: true, eligibleSourceOriginals: 0 }, protectedBefore: before });
    claimed = true;
    const ledger = ledgerModule.createGenerationLedger(path.join(output, 'operation-ledger.json'));
    budget.onCharge = () => ledger.save([{ key: sha(id), startedAt: budget.startedAt,
      used: { ...budget.used }, limits: budget.limits, profile: budget.profile }]);
    budget.onCharge();
    const signal = budget.signal('imageHttp');
    const seen = new Map(); const attempts = [];
    const report = { id, playerTurn: false, textClaim: false, automaticImageGate: false, manualReview: 'not_performed',
      privateStage: path.relative(root, stage), fullFinalTextHash, attempts, originals: [], storedDiagnostics: [], endError: null };
    let accepted = [];
    function run(generationAttempt) {
      return budgetModule.withGenerationBudget(budget, async () => {
        event('slot_attempt', { generationAttempt, ...(generationAttempt > 0 ? { fourthSlot } : {}) });
        return game.buildSceneImages(level, { ...opts, generationAttempt, signal }, {
          generateImages: request => {
            const requested = request.promptSpecs.map(item => item.slot);
            if (generationAttempt === 0 ? JSON.stringify(requested) !== '[0,1,2]'
              : JSON.stringify(requested) !== JSON.stringify([fourthSlot])) throw fail('LEVEL614_IMAGE_SLOT_TRANSPORT_SCOPE');
            return provider.generateCogViewImageSet({ ...request, onAssetReady: async item => {
              seen.set(item.image.id, { id: item.image.id, slot: item.slot });
              event('original_stored', { id: item.image.id, slot: item.slot });
              return request.onAssetReady?.(item);
            } });
          },
        });
      });
    }
    try {
      try { accepted = await run(0); attempts.push({ generationAttempt: 0, qualifiedCount: accepted.length }); }
      catch (error) {
        attempts.push({ generationAttempt: 0, ...safeFailure(error) });
        event('attempt_failed', attempts.at(-1));
        fourthSlot = await localRejectedSlot(stage, error, budget, seen);
        if (fourthSlot === null) throw error;
        try { accepted = await run(1); attempts.push({ generationAttempt: 1, qualifiedCount: accepted.length }); }
        catch (retryError) { attempts.push({ generationAttempt: 1, ...safeFailure(retryError) }); throw retryError; }
      }
      if (!contract.hasCurrentImageCertificates(accepted, scene)
        || accepted.some(image => image.finalTextDigest !== semantic.currentSceneTextDigest(scene) || originalHashes.has(image.assetHash)))
        throw fail('LEVEL614_IMAGE_CERTIFICATES_MISSING');
      const approval = await approvals.sceneImageApprovalStore.read(game.imageSceneApprovalBinding(level, opts));
      if (approval?.operationHash !== sha(id) || approval.fullFinalTextHash !== fullFinalTextHash
        || approval.assetHashes.some((value, index) => value !== accepted[index].assetHash)) throw fail('LEVEL614_IMAGE_DURABLE_PROOF_MISSING');
      report.jobId = approval.jobId;
      report.automaticImageGate = true;
    } catch (error) { report.endError = safeFailure(error); event('end_error', report.endError); }
    finally {
      for (const item of seen.values()) {
        const asset = await provider.readGeneratedImageAsset(item.id, { localOnly: true });
        if (!asset?.buffer) { report.originals.push({ ...item, localOriginalUnavailable: true }); continue; }
        const hash = sha(asset.buffer); const meta = await sharp(asset.buffer).metadata();
        const filename = `slot-${item.slot + 1}-${hash.slice(0, 12)}.${meta.format}`;
        await writeFile(path.join(output, filename), asset.buffer, { flag: 'wx' });
        report.originals.push({ ...item, sha256: hash, width: meta.width, height: meta.height, filename,
          jointlyQualified: report.automaticImageGate && accepted.some(image => image.assetHash === hash) });
      }
      for (const dir of ['.cache/image-review-jobs', '.cache/pixel-observations-v1']) {
        try {
          const files = await readdir(path.join(stage, dir), { withFileTypes: true });
          for (const file of files.filter(file => file.isFile() && file.name.endsWith('.json'))) {
            const document = await readJson(path.join(stage, dir, file.name));
            if (document.input?.assetHashes?.some(hash => report.originals.some(item => item.sha256 === hash)))
              report.storedDiagnostics.push(`${dir}/${file.name}`);
          }
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      report.completedAt = stamp(); report.fourthSlot = fourthSlot;
      report.budget = budget.snapshot(); report.transport = transport.snapshot();
      report.protectedFilesUnchanged = snapshotsMatch(before, await snapshot());
      await json(path.join(output, 'result.json'), report);
      console.log(JSON.stringify({ id, automaticImageGate: report.automaticImageGate, originals: report.originals.length,
        transport: report.transport, used: report.budget.used, protectedFilesUnchanged: report.protectedFilesUnchanged, endError: report.endError }));
      if (!report.automaticImageGate || !report.protectedFilesUnchanged) process.exitCode = 1;
    }
  } finally { globalThis.fetch = nativeFetch; process.chdir(previousDirectory); }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some(arg => arg !== '--live')) throw fail('LEVEL614_IMAGE_ARGUMENT_INVALID');
  const input = await sourceCase();
  const closed = existsSync(path.join(output, 'once.json'));
  if (closed || args.length === 0) {
    const network = globalThis.fetch;
    globalThis.fetch = () => { throw fail('LEVEL614_IMAGE_PREFLIGHT_HTTP_DENIED'); };
    try {
      const [game, semantic] = await Promise.all([import('../server/backrooms.js'), import('../server/images/semantic-gate.js')]);
      const { specs } = planCase(input, game, semantic);
      console.log(JSON.stringify({ id, closed, networkCalls: 0, playerTurn: false, textClaim: false,
        source: input.scene.sourceScope.location, archiveSha, exactReferences: input.exactReferences, maxSeconds: 420,
        plannedShots: specs.map(spec => ({ slot: spec.slot, focus: spec.visualSpec.focusObject ?? '', promptHash: sha(spec.prompt) })),
        initialImages: 3, optionalOnlyLocalReject: 1, maxVisionHttp: 4 }));
    } finally { globalThis.fetch = network; }
    return;
  }
  await liveCase(input);
}

await main().catch(error => { console.error('Level 614 image-only case stopped:', safeCode(error?.code) || safeCode(error?.name) || 'ERROR'); process.exitCode = 1; });
