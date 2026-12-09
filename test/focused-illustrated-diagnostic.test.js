import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { claimFocusedOperation, createFocusedFetchGuard, executeFocusedIllustratedTurn,
  focusedErrorRecord, focusedImageOptions, parseFocusedArguments,
  FOCUSED_ILLUSTRATED_CASE, FOCUSED_ILLUSTRATED_LIMITS } from '../scripts/check-focused-illustrated-live.js';
import { LOCATED_ILLUSTRATED_CASE, NEUTRAL_ILLUSTRATED_CASE, CLARIFIED_ILLUSTRATED_CASE } from '../scripts/check-focused-illustrated-live.js';
import { GenerationBudget, GENERATION_LIMITS, currentGenerationBudget, spendGenerationBudget } from '../server/generation-budget.js';
import { WIRE_ILLUSTRATED_CASE, GROUNDED_VISIT_ILLUSTRATED_CASE, LOCAL_FIRST_ILLUSTRATED_CASE, LOCKED_SENTENCE_ILLUSTRATED_CASE,
  STABLE_ILLUSTRATED_CASE, CONTACT_LENGTH_ILLUSTRATED_CASE, FOCUSED_ILLUSTRATED_CASES } from '../scripts/check-focused-illustrated-live.js';
import { classifyError } from '../server/index.js';
import { createGenerationLedger } from '../server/generation-ledger.js';
import { createSourceSemanticReviewPlan, createSourceSemanticReviewReceipt,
  decodeSourceSemanticReview, validateSourceSemanticReviewReceipt } from '../server/narrative/source-semantic-review.js';
import { currentSceneTextDigest } from '../server/images/semantic-gate.js';
import { SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  sceneTextFingerprint } from '../src/content-contract.js';

// Substituted author/reviewer/pixels below are transport-and-wiring fixtures,
// emphatically not literary, image, native-model or real-provider acceptance.
const workspace = fileURLToPath(new URL('../', import.meta.url));
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const level = { slug: 'level-c-770', title: '离线接线夹具' };
const textEndpoint = 'https://spark-api-open.xf-yun.com/v1/chat/completions';
const imageEndpoint = 'https://open.bigmodel.cn/api/paas/v4/images/generations';
const post = model => ({ method: 'POST', body: JSON.stringify({ model }), headers: { Authorization: 'fixture-only-never-send' } });
async function temporary(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'focused-illustrated-qa-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('focused-illustrated-qa-'));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}
function generatedFixture() {
  const text = '墙面铺有白色瓷砖。';
  const unit = { id: '0:0:0', entryIndex: 0, text, originalText: text, role: 'observation',
    sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length, section: ['描述'] } };
  const card = { action: '观察墙面', result: '看清墙面瓷砖',
    sourceScope: { location: '房间', region: '', selectionReason: 'session-choice', archiveHash: 'fixture' },
    actionResolution: { authorized: true, actionKind: 'observe', target: '墙面', inventoryChanges: [] },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [], activeItems: [] },
    protagonist: { currentNeed: '', memoryCue: '' }, levelFacts: { writingUnits: [unit], validationFacts: [text],
      validationSourceRecords: [{ entryIndex: 0, text, section: ['描述'] }],
      sourceScopeAudit: { scopeBound: true, scopeValid: true } } };
  const narrative = '我看见白色瓷砖。' + '这是离线接线夹具，重复正文不代表任何文学质量。'.repeat(30);
  const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  const receipt = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }));
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, true);
  return { narrative, situation: '白色瓷砖在眼前。', statusText: '未改变角色状态。', changed: [],
    sceneTitle: '离线夹具', actionText: '观察眼前', imagePromptText: 'wide', imagePrompts: ['medium', 'near'],
    sourceScope: card.sourceScope, visualContinuity: { anchor: '房间' },
    _sceneCard: card, _qualityResult: { valid: true, score: 100, errors: [] },
    _sourceSemanticReview: { publicationReady: true }, _sourceSemanticReceipt: receipt };
}
function fixtures({ budget = new GenerationBudget({ limits: FOCUSED_ILLUSTRATED_LIMITS }),
  fixtureLevel = level, caseId = FOCUSED_ILLUSTRATED_CASE } = {}) {
  const generated = generatedFixture(); const calls = { author: 0, start: 0, images: 0, originals: 0 };
  let state, imageOptions;
  const services = {
    async startRun(options) {
      calls.start++; assert.equal(currentGenerationBudget(), budget);
      assert.equal(options.recordMemory, false); assert.equal(options.skipImages, true);
      assert.equal(options.levelSlug, fixtureLevel.slug); assert.equal(options.generationOperationId, caseId);
      const loaded = await options.levelLoader(fixtureLevel.slug);
      assert.deepEqual(loaded, fixtureLevel); assert.notEqual(loaded, fixtureLevel);
      const body = await options.sceneGenerator({ level: loaded, actionText: '观察眼前', signal: options.signal });
      state = { runId: 'offline-run', currentLevel: loaded, turnCount: 0, levelTurn: 0,
        currentScene: { ...body, _sceneCard: undefined, _qualityResult: undefined, sceneImages: [],
          generationOperationId: caseId, textContractVersion: SCENE_TEXT_CONTRACT_VERSION,
          textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
            sourceReview: { completed: true, progressReviewCompleted: true,
              narrativeSha256: sha(body.narrative), sourceSha256: sha('synthetic transport fixture') } } } };
      return state;
    },
    async generateScene(options) {
      calls.author++; assert.equal(currentGenerationBudget(), budget);
      assert.equal(typeof options.onDiagnostic, 'function');
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
      return generated;
    },
    async buildImages(receivedLevel, options) {
      calls.images++; assert.equal(currentGenerationBudget(), budget); assert.equal(receivedLevel, fixtureLevel);
      imageOptions = options; assert.equal(options.narrative, generated.narrative);
      assert.deepEqual(options.sourceScope, generated.sourceScope);
      for (let i = 0; i < 3; i++) spendGenerationBudget('imageHttp');
      for (let i = 0; i < 4; i++) spendGenerationBudget('visionHttp');
      return [0, 1, 2].map(index => ({ id: `offline-${index}`, url:'/fixture/'+index, promptSlot:index,
        assetHash:sha('fixture-bytes-offline-'+index), source: 'generated', qualityVerified: true,
        qualityScore: 80, qualityVersion: SCENE_IMAGE_QUALITY_VERSION, semanticReviewRequired: false,
        visualReviewStatus: 'joint-reviewed', semanticContractDigest: 'fixture-shared-contract',
        finalTextDigest: currentSceneTextDigest(state.currentScene), finalTextFingerprint: sceneTextFingerprint(state.currentScene) }));
    },
    async readOriginal(image) { calls.originals++; return { buffer: Buffer.from(`fixture-bytes-${image.id}`) }; },
    async inspectOriginal() { return { width: 1024, height: 1024, format: 'png' }; },
  };
  const run = more => executeFocusedIllustratedTurn({ level: fixtureLevel, budget, services, caseId, ...more });
  return { generated, budget, calls, services, run, get imageOptions() { return imageOptions; } };
}

test('default CLI is 0 HTTP, expected v42, fixed candidate limits, and does not claim live marker', async () => {
  const marker = new URL(`../artifacts/gameplay-validation/${FOCUSED_ILLUSTRATED_CASE}/once.json`, import.meta.url);
  const markerBefore = await readFile(marker).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  const output = JSON.parse(execFileSync(process.execPath, ['scripts/check-focused-illustrated-live.js'], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(output.modelHttp, 0); assert.equal(output.defaultOffline, true); assert.equal(output.expectedContract, 42);
  assert.deepEqual(output.limits, { textCalls: 8, textHttp: 10, imageHttp: 12, visionHttp: 4, textMs: 270000, totalMs: 420000, maxProseDrafts: 4 });
  assert.equal(output.completeProductAcceptance, false); assert.equal(output.randomFirstLevelAcceptance, false);
  const markerAfter = await readFile(marker).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  assert.deepEqual(markerAfter, markerBefore);
});

test('live needs the exact new case; old cases, duplicate and unknown flags rejected before work', () => {
  assert.deepEqual(parseFocusedArguments([]), { live: false });
  assert.deepEqual(parseFocusedArguments([`--diagnostic=${FOCUSED_ILLUSTRATED_CASE}`]), { live: false });
  assert.deepEqual(parseFocusedArguments(['--live', `--diagnostic=${FOCUSED_ILLUSTRATED_CASE}`]), { live: true });
  assert.deepEqual(parseFocusedArguments(['--live', `--diagnostic=${LOCATED_ILLUSTRATED_CASE}`]), { live: true, caseId: LOCATED_ILLUSTRATED_CASE });
  assert.deepEqual(parseFocusedArguments(['--live', `--diagnostic=${NEUTRAL_ILLUSTRATED_CASE}`]), { live: true, caseId: NEUTRAL_ILLUSTRATED_CASE });
  assert.deepEqual(parseFocusedArguments([`--diagnostic=${NEUTRAL_ILLUSTRATED_CASE}`]), { live: false, caseId: NEUTRAL_ILLUSTRATED_CASE });
  assert.deepEqual(parseFocusedArguments(['--live', `--diagnostic=${CLARIFIED_ILLUSTRATED_CASE}`]), { live: true, caseId: CLARIFIED_ILLUSTRATED_CASE });
  assert.deepEqual(parseFocusedArguments([`--diagnostic=${CLARIFIED_ILLUSTRATED_CASE}`]), { live: false, caseId: CLARIFIED_ILLUSTRATED_CASE });
  assert.throws(() => parseFocusedArguments(['--live', `--diagnostic=${FOCUSED_ILLUSTRATED_CASE}`, `--diagnostic=${LOCATED_ILLUSTRATED_CASE}`]));
  assert.throws(() => parseFocusedArguments(['--live', `--diagnostic=${NEUTRAL_ILLUSTRATED_CASE}`, `--diagnostic=${LOCATED_ILLUSTRATED_CASE}`]));
  assert.throws(() => parseFocusedArguments(['--live', `--diagnostic=${CLARIFIED_ILLUSTRATED_CASE}`, `--diagnostic=${NEUTRAL_ILLUSTRATED_CASE}`]));
  for (const args of [['--live'], ['--live', '--diagnostic=reviewed-four-drafts-v40-20261026'],
    ['--live', '--live'], ['--retry'], ['--diagnostic=anything']]) assert.throws(() => parseFocusedArguments(args));
});

test('v46只使用603及网页原4/6预算，旧案例仍固定原版本/原额度', async () => {
  const definition = FOCUSED_ILLUSTRATED_CASES[WIRE_ILLUSTRATED_CASE];
  assert.equal(definition.contract, 46); assert.equal(definition.levelSlug, 'level-603');
  assert.deepEqual(definition.limits, GENERATION_LIMITS); assert.equal(definition.requiredClosed, 23);
  assert.equal(FOCUSED_ILLUSTRATED_CASES[CLARIFIED_ILLUSTRATED_CASE].contract, 45);
  assert.deepEqual(FOCUSED_ILLUSTRATED_CASES[CLARIFIED_ILLUSTRATED_CASE].limits, FOCUSED_ILLUSTRATED_LIMITS);
  const offline = JSON.parse(execFileSync(process.execPath, ['scripts/check-focused-illustrated-live.js',
    `--diagnostic=${WIRE_ILLUSTRATED_CASE}`], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(offline.modelHttp, 0); assert.equal(offline.levelSlug, 'level-603');
  assert.deepEqual(offline.limits, GENERATION_LIMITS);
  const f = fixtures({ budget: new GenerationBudget(), fixtureLevel: { slug: 'level-603', title: '离线接线，不是质量样稿' }, caseId: WIRE_ILLUSTRATED_CASE });
  const result = await f.run();
  assert.equal(result.state.currentLevel.slug, 'level-603'); assert.equal(f.budget.profile, 'legacy-v1');
  assert.match(f.imageOptions.sceneKey, /level-603/u);
  assert.deepEqual(f.budget.used, { textCalls: 1, textHttp: 1, imageHttp: 3, visionHttp: 4 });
  assert.throws(() => parseFocusedArguments(['--live', `--diagnostic=${WIRE_ILLUSTRATED_CASE}`, '--textCalls=8']));
});

test('v55 是独立新操作，失败的 v54 仍固定旧版本和原预算', () => {
  const fresh = FOCUSED_ILLUSTRATED_CASES[CONTACT_LENGTH_ILLUSTRATED_CASE];
  assert.deepEqual(fresh, { contract: 55, levelSlug: 'level-c-868', limits: GENERATION_LIMITS, requiredClosed: 31 });
  assert.equal(FOCUSED_ILLUSTRATED_CASES[STABLE_ILLUSTRATED_CASE].contract, 54);
  assert.notEqual(STABLE_ILLUSTRATED_CASE, CONTACT_LENGTH_ILLUSTRATED_CASE);
  assert.deepEqual(parseFocusedArguments(['--live', `--diagnostic=${CONTACT_LENGTH_ILLUSTRATED_CASE}`]),
    { live: true, caseId: CONTACT_LENGTH_ILLUSTRATED_CASE });
});

test('wx marker owns a failed as well as a successful attempt; private ledger charges before provider work', async t => {
  const directory = await temporary(t); const marker = { caseId: FOCUSED_ILLUSTRATED_CASE, failed: false };
  await claimFocusedOperation(directory, marker);
  await assert.rejects(claimFocusedOperation(directory, { ...marker, failed: true }), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'once.json'), 'utf8')), marker);
  const ledger = createGenerationLedger(path.join(directory, 'operation-ledger.json'));
  const budget = new GenerationBudget({ limits: FOCUSED_ILLUSTRATED_LIMITS,
    onCharge: () => ledger.save([{ key: sha(FOCUSED_ILLUSTRATED_CASE), startedAt: budget.startedAt,
      used: { ...budget.used }, limits: budget.limits, profile: budget.profile }]) });
  const f = fixtures({ budget }); const startedAt = budget.startedAt;
  const originalAuthor = f.services.generateScene;
  f.services.generateScene = async options => {
    const result = await originalAuthor(options); const [saved] = ledger.load();
    assert.equal(saved.used.textHttp, 1); assert.equal(saved.startedAt, startedAt);
    assert.equal(saved.profile, 'reviewed-four-drafts-v1'); assert.deepEqual(saved.limits, FOCUSED_ILLUSTRATED_LIMITS);
    return result;
  };
  await f.run(); assert.deepEqual(ledger.load()[0].used, { textCalls: 1, textHttp: 1, imageHttp: 3, visionHttp: 4 });
  assert.equal(ledger.load()[0].startedAt, startedAt);
});

test('v47是独立603材料整改验证，旧v46保持关闭，不增加网页4/6额度', async () => {
  const definition = FOCUSED_ILLUSTRATED_CASES[GROUNDED_VISIT_ILLUSTRATED_CASE];
  assert.equal(definition.contract, 47); assert.equal(definition.levelSlug, 'level-603');
  assert.deepEqual(definition.limits, GENERATION_LIMITS); assert.equal(definition.requiredClosed, 24);
  assert.equal(FOCUSED_ILLUSTRATED_CASES[WIRE_ILLUSTRATED_CASE].contract, 46);
  const offline = JSON.parse(execFileSync(process.execPath, ['scripts/check-focused-illustrated-live.js',
    `--diagnostic=${GROUNDED_VISIT_ILLUSTRATED_CASE}`], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(offline.modelHttp, 0); assert.deepEqual(offline.limits, GENERATION_LIMITS);
  const f = fixtures({ budget: new GenerationBudget(), fixtureLevel: { slug: 'level-603' }, caseId: GROUNDED_VISIT_ILLUSTRATED_CASE });
  assert.equal((await f.run()).state.currentLevel.slug, 'level-603');
  assert.equal(f.budget.profile, 'legacy-v1');
});

test('v48只校验新的本地先修路径，4/6原额度及已关闭26案均固定', () => {
  const definition = FOCUSED_ILLUSTRATED_CASES[LOCAL_FIRST_ILLUSTRATED_CASE];
  assert.equal(definition.contract, 48); assert.equal(definition.levelSlug, 'level-603');
  assert.deepEqual(definition.limits, GENERATION_LIMITS); assert.equal(definition.requiredClosed, 26);
  const offline = JSON.parse(execFileSync(process.execPath, ['scripts/check-focused-illustrated-live.js',
    `--diagnostic=${LOCAL_FIRST_ILLUSTRATED_CASE}`], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(offline.modelHttp, 0); assert.deepEqual(offline.limits, GENERATION_LIMITS);
});

test('v51是新的锁句对照，不改旧案例或原网页预算，默认0外部请求', () => {
  const definition = FOCUSED_ILLUSTRATED_CASES[LOCKED_SENTENCE_ILLUSTRATED_CASE];
  assert.equal(definition.contract, 51); assert.equal(definition.levelSlug, 'level-603');
  assert.deepEqual(definition.limits, GENERATION_LIMITS); assert.equal(definition.requiredClosed, 28);
  const offline = JSON.parse(execFileSync(process.execPath, ['scripts/check-focused-illustrated-live.js',
    `--diagnostic=${LOCKED_SENTENCE_ILLUSTRATED_CASE}`], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(offline.modelHttp, 0); assert.deepEqual(offline.limits, GENERATION_LIMITS);
  assert.throws(() => parseFocusedArguments(['--live', `--diagnostic=${LOCKED_SENTENCE_ILLUSTRATED_CASE}`, '--retry']));
});

test('实测同样遵循网页错误分类：本地检测超时不再生成第二批原图', async () => {
  const f = fixtures({ budget: new GenerationBudget(), fixtureLevel: { slug: 'level-c-868' }, caseId: STABLE_ILLUSTRATED_CASE });
  let attempts = 0;
  f.services.classifyImageError = classifyError;
  f.services.buildImages = async (_level, options) => {
    attempts++;
    assert.equal(options.generationAttempt, 0);
    spendGenerationBudget('imageHttp');
    throw Object.assign(new Error('测试本地推理超时'), { code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'inference', detectorReason: 'timeout' });
  };
  await assert.rejects(f.run(), { code: 'IMAGE_DETECTOR_UNAVAILABLE', retryable: false });
  assert.equal(attempts, 1);
  assert.deepEqual(f.budget.used, { textCalls: 1, textHttp: 1, imageHttp: 1, visionHttp: 0 });
  assert.equal(classifyError({ code: 'IMAGE_DETECTOR_BUSY' }).retryable, false);
});

test('actual full-body record is taken before story strip and images share original scope, action and budget', async () => {
  const f = fixtures(); const events = []; const startedAt = f.budget.startedAt;
  const result = await f.run({ onDiagnostic: async event => events.push(event) });
  assert.deepEqual(f.calls, { start: 1, author: 1, images: 1, originals: 3 });
  assert.deepEqual(events.map(value => value.stage), ['generated_scene_result', 'text_qualified_before_images', 'image_pipeline_result']);
  assert.equal(events[0].narrativeSha256, sha(f.generated.narrative));
  assert.equal(events[0].quality, f.generated._qualityResult); assert.equal(events[0].sceneCard, f.generated._sceneCard);
  assert.equal(events[0].sourceReceipt, f.generated._sourceSemanticReceipt); assert.equal(events[0].sourceReview, f.generated._sourceSemanticReview);
  assert.equal(result.state.currentScene._sceneCard, undefined);
  assert.equal(f.budget.startedAt, startedAt); assert.equal(currentGenerationBudget(), undefined);
  assert.deepEqual(f.imageOptions.prompts, ['wide', 'medium', 'near']);
  assert.equal(f.imageOptions.forceGeneratedOnOpening, true); assert.equal(f.imageOptions.generationAttempt, 0);
  assert.deepEqual(result.originals.map(value => value.sha256), [0, 1, 2].map(index => sha(Buffer.from(`fixture-bytes-offline-${index}`))));
});

test('normal route field map retains final narrative auxiliaries and exact scene identity', () => {
  const scene = { ...generatedFixture(), sceneImages: [], transitionHint: '继续观察', changed: ['看清墙面'],
    primaryAnomaly: '无新增异常', temporaryAnchor: '墙边', entityBehavior: '无', visualContinuity: { anchor: '墙边' } };
  const state = { runId: 'fixed-run', currentLevel: level, currentScene: scene, turnCount: 0, levelTurn: 0 };
  const signal = new AbortController().signal; const options = focusedImageOptions(state, signal);
  const digest = sha([scene.narrative, scene.situation, scene.statusText, scene.transitionHint, ...scene.changed].filter(Boolean).join('|')).slice(0, 16);
  assert.equal(options.sceneKey, `fixed-run:level-c-770:0:0:${digest}`);
  for (const key of ['sceneTitle', 'narrative', 'sourceScope', 'situation', 'statusText', 'transitionHint', 'changed',
    'primaryAnomaly', 'temporaryAnchor', 'entityBehavior', 'visualContinuity', 'actionText']) assert.deepEqual(options[key], scene[key], key);
  assert.equal(options.signal, signal); assert.equal(options.retainedSceneImages, scene.sceneImages);
  assert.deepEqual(options.recentImageIdentities, []); assert.equal(options.previousScene, null); assert.equal(options.previousLevelSlug, '');
});

for (const fault of ['lowQuality', 'unreadyReview', 'changedReceipt', 'shortBody']) test(`unqualified ${fault} blocks images without second author`, async () => {
  const f = fixtures();
  if (fault === 'lowQuality') f.generated._qualityResult.errors.push({ severity: 'high', code: 'fixture' });
  if (fault === 'unreadyReview') f.generated._sourceSemanticReview.publicationReady = false;
  if (fault === 'changedReceipt') f.generated._sourceSemanticReceipt = { ...f.generated._sourceSemanticReceipt, receiptSha256: 'wrong' };
  if (fault === 'shortBody') f.generated.narrative = '过短';
  await assert.rejects(f.run(), { code: 'FOCUSED_TEXT_NOT_QUALIFIED' });
  assert.equal(f.calls.author, 1); assert.equal(f.calls.images, 0);
});

test('exact original image error survives, no outer image retry and no regenerated story', async () => {
  const f = fixtures(); const error = Object.assign(new Error('fixture failure'), { code: 'SCENE_IMAGES_INCOMPLETE',
    reviewOutput: 'raw final negative', reviewProtocolHistory: [{ raw: 'full negative' }], formatAttempts: 2 });
  f.services.buildImages = async () => { f.calls.images++; throw error; };
  await assert.rejects(f.run(), value => value === error);
  assert.equal(f.calls.author, 1); assert.equal(f.calls.images, 1); assert.equal(f.calls.originals, 0);
  assert.deepEqual(focusedErrorRecord(error).reviewProtocolHistory, [{ raw: 'full negative' }]);
});

for (const fault of ['twoImages', 'staleCertificate', 'wrongTextDigest', 'score79', 'missingOriginal', 'duplicateOriginal', 'lowResolution', 'wrongOriginalHash'])
  test(`three-image delivery rejects ${fault}; no placeholder passes`, async () => {
    const f = fixtures(); const original = f.services.buildImages;
    f.services.buildImages = async (...args) => {
      const images = await original(...args);
      if (fault === 'twoImages') return images.slice(0, 2);
      if (fault === 'staleCertificate') images[0].qualityVersion = 'old';
      if (fault === 'wrongTextDigest') for (const image of images) image.finalTextDigest = 'wrong';
      if (fault === 'score79') images[0].qualityScore = 79;
      if (fault === 'wrongOriginalHash') images[0].assetHash = sha('different-original-bytes');
      return images;
    };
    if (fault === 'missingOriginal') f.services.readOriginal = async () => null;
    if (fault === 'duplicateOriginal') f.services.readOriginal = async () => ({ buffer: Buffer.from('same-original') });
    if (fault === 'lowResolution') f.services.inspectOriginal = async () => ({ width: 512, height: 512 });
    await assert.rejects(f.run(), { code: fault === 'missingOriginal' ? 'FOCUSED_LOCAL_ORIGINAL_MISSING'
      : ['duplicateOriginal', 'lowResolution', 'wrongOriginalHash'].includes(fault) ? 'FOCUSED_NATIVE_ORIGINAL_INVALID'
        : 'FOCUSED_THREE_IMAGE_CERTIFICATES_INCOMPLETE' });
    assert.equal(f.calls.author, 1); assert.equal(f.calls.images, 1);
  });

test('270s author deadline and 420s total deadline stay anchored to the first operation', async () => {
  for (const phase of ['text', 'image']) {
    let now = 10000; const budget = new GenerationBudget({ limits: FOCUSED_ILLUSTRATED_LIMITS, now: () => now });
    const f = fixtures({ budget }); const service = phase === 'text' ? 'startRun' : 'buildImages';
    const original = f.services[service]; f.services[service] = async (...args) => {
      const value = await original(...args); now += phase === 'text' ? 270000 : 420000; return value;
    };
    await assert.rejects(f.run(), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: phase === 'text' ? 'textCalls_deadline' : 'total_deadline' });
    assert.equal(budget.startedAt, 10000); assert.equal(f.calls.author, 1);
    assert.equal(f.calls.images, phase === 'text' ? 0 : 1);
  }
});

test('transport allows only the fixed author/free image/free review endpoints and issued originals', async () => {
  const calls = [], events = []; const firstUrl = 'https://issued.example.invalid/original.png', redirectedUrl = 'https://cdn.example.invalid/exact.png';
  const guarded = createFocusedFetchGuard(async (url, options) => {
    calls.push({ url, options });
    if (url === imageEndpoint) return Response.json({ data: [{ url: firstUrl }] });
    if (url === firstUrl) return new Response(null, { status: 302, headers: { location: redirectedUrl } });
    if (url === redirectedUrl) return new Response(Buffer.from('original-pixels'));
    return Response.json({ choices: [] });
  }, { onProviderResponse: async value => events.push(value) });
  await assert.rejects(guarded.fetch('https://backrooms-wiki-cn.wikidot.com/level-c-770'), { code: 'FOCUSED_SOURCE_OR_DEPENDENCY_HTTP_FORBIDDEN' });
  await assert.rejects(guarded.fetch(firstUrl), { code: 'FOCUSED_SOURCE_OR_DEPENDENCY_HTTP_FORBIDDEN' });
  await assert.rejects(guarded.fetch(textEndpoint, post('other-model')), { code: 'FOCUSED_PROVIDER_MODEL_FORBIDDEN' });
  assert.equal(calls.length, 0);
  await guarded.fetch(textEndpoint, post('4.0Ultra'));
  await guarded.fetch(imageEndpoint, post('cogview-3-flash'));
  await guarded.fetch('https://open.bigmodel.cn/api/paas/v4/chat/completions', post('glm-4.1v-thinking-flash'));
  assert.equal(await (await guarded.fetch(firstUrl)).text(), 'original-pixels');
  assert.deepEqual(guarded.snapshot(), { textPosts: 1, imagePosts: 1, visionPosts: 1, generatedGets: 2, deniedSourceOrDependencyRequests: 2, sourceHttp: 0 });
  assert.ok(calls.slice(-2).every(value => value.options.redirect === 'manual'));
  assert.ok(calls.slice(0, 3).every(value => value.options.redirect === 'error'));
  assert.doesNotMatch(JSON.stringify(events), /fixture-only-never-send/u);
});

test('malformed free-image response is retained instead of observer hiding it; unsafe redirect fails closed', async () => {
  const events = [];
  const malformed = createFocusedFetchGuard(async () => Response.json({ data: {} }), { onProviderResponse: value => events.push(value) });
  await malformed.fetch(imageEndpoint, post('cogview-3-flash')); assert.equal(events[0].rawBody, '{"data":{}}');
  const guarded = createFocusedFetchGuard(async url => url === imageEndpoint ? Response.json({ data: [{ url: 'https://issued.example.invalid/a' }] })
    : new Response(null, { status: 302, headers: { location: 'http://untrusted.example.invalid/a' } }));
  await guarded.fetch(imageEndpoint, post('cogview-3-flash'));
  await assert.rejects(guarded.fetch('https://issued.example.invalid/a'), { code: 'FOCUSED_GENERATED_REDIRECT_INVALID' });
});

test('actual exported original loader uses the supplied local readers with bytes unchanged and no download', async () => {
  const originalFetch = globalThis.fetch; let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('QA_NETWORK_FORBIDDEN'); };
  try {
    const { loadSceneImageOriginal } = await import('../server/backrooms.js');
    assert.equal(typeof loadSceneImageOriginal, 'function');
    const bytes = Buffer.from('local-original-unchanged'); const digest = sha(bytes); let readers = 0, remote = 0;
    const dependencies = { loadGeneratedOriginal: async id => { assert.equal(id, 'fixture-id'); readers++; return { buffer: bytes }; },
      loadSourceOriginal: async hash => { assert.equal(hash, digest); readers++; return { assetHash: digest, buffer: bytes }; },
      loadRemoteOriginal: async () => { remote++; return null; } };
    assert.equal((await loadSceneImageOriginal({ id: 'fixture-id', source: 'generated' }, dependencies)).buffer, bytes);
    assert.equal((await loadSceneImageOriginal({ source: 'wiki', assetHash: digest, url: `/api/images/source/${digest}` }, dependencies)).buffer, bytes);
    assert.equal(readers, 2); assert.equal(remote, 0); assert.equal(networkCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('errors retain meaningful original diagnostics, never request headers or arbitrary secrets', () => {
  const record = focusedErrorRecord(Object.assign(new Error('original message'), { code: 'ORIGINAL_FAILURE',
    reviewOutput: 'negative final answer', reviewProtocolHistory: [{ final: 'negative evidence' }],
    headers: { Authorization: 'do-not-retain' }, apiPassword: 'secret', request: { private: true } }));
  assert.equal(record.code, 'ORIGINAL_FAILURE'); assert.equal(record.message, 'original message');
  assert.equal(record.reviewOutput, 'negative final answer'); assert.equal(record.headers, undefined);
  assert.equal(record.apiPassword, undefined); assert.equal(record.request, undefined);
  assert.equal(focusedErrorRecord(new Error('uncoded')).code, 'FOCUSED_OPERATION_FAILED');
});
