import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { mkdtemp, readdir, readFile, rm, link } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { buildSceneImages, imageSceneApprovalBinding, replayRetainedSceneImages, loadSceneImageOriginal,
  buildStableGeneratedPromptSpecs, buildRetainedCameraV1Specs } from '../backrooms.js';
import { createRetainedReviewStore } from './retained-review-store.js';
import { createSceneImageApprovalStore } from './scene-image-approval-store.js';
import { VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION, PIXEL_OBSERVATION_VERSION } from './scene-visual-review.js';
import { SINGLE_PHYSICAL_VERSION } from './single-pixel-physical.js';
import { SINGLE_OPENING_VERSION } from './single-opening-observation.js';
import { VISUAL_TERMINATION_VERSION } from './visual-termination.js';
import { buildPixelInspectionViews, inspectionViewReceipts } from './pixel-inspection-views.js';
import { SCENE_IMAGE_QUALITY_VERSION } from '../../src/content-contract.js';
import { readGeneratedImageAsset } from '../cogview.js';
import { buildCurrentSceneFinalText } from './semantic-gate.js';
import { extractLoreSource } from '../lore-source.js';
import { createInitialSourceScope, settledSourceScope, validateSourceScope } from '../source-turn-scope.js';
import { runSceneImageOperation, createApp } from '../index.js';
import { loadConfig } from '../config.js';
import { once } from 'node:events';

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const termination = () => ({ version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true });
const expired = error => error?.code === 'GENERATION_BUDGET_EXHAUSTED' && error.budgetKind === 'total_deadline';
const level = { slug: 'level-full-approval-fixture', title: 'Fixture', label: 'Fixture', url: 'https://fixture.invalid/level-full-approval-fixture',
  summary: ['白色瓷砖空房间使用白光照明。'], blocks: [], images: [] };
const options = { sceneKey: 'unit:full-scene-approval', narrative: '白色瓷砖铺满空房间，白光照在墙面。',
  actionText: '留在原地观察', sceneTitle: '空房间' };

// Synthetic pixels/provider verdicts exercise ownership and exact replay.
// These fixtures are NOT photography or end-to-end quality acceptance.
async function fixture(t, selectedLevel = level, currentOptions = options, project = buildStableGeneratedPromptSpecs) {
  const level = selectedLevel, options = currentOptions;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'backroom-image-binding-unit-'));
  t.after(async () => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(directory).startsWith('backroom-image-binding-unit-'));
    await rm(directory, { recursive: true, force: true });
  });
  let now = 1000;
  const budget = new GenerationBudget({ now: () => now }); budget.startedAt = 0;
  const buffers = await Promise.all(['#d3d3d3', '#dedede', '#e8e8e8'].map(background => sharp({
    create: { width: 1024, height: 1024, channels: 3, background },
  }).png().toBuffer()));
  const sourceAssets = new Map(buffers.map(buffer => [sha(buffer), { buffer, assetHash: sha(buffer) }]));
  const reviewStore = createRetainedReviewStore({ directory: path.join(directory, 'reviews'), assetStore: {
    store: async buffer => ({ buffer, assetHash: sha(buffer) }), read: async hash => sourceAssets.get(hash),
  } });
  const approvalStore = createSceneImageApprovalStore({ directory: path.join(directory, 'approvals') });
  const contract = project(level, { ...options, action: options.actionText })[0].visualSpec.semanticContract;
  const images = buffers.map((buffer, promptSlot) => ({ source: 'wiki', id: `unit-original-${promptSlot}`, promptSlot,
    rawUrl: `https://fixture.invalid/original-${promptSlot}.png`, url: `/api/images/source/${sha(buffer)}`, assetHash: sha(buffer),
    qualityVerified: true, qualityScore: 100, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
    semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed',
    semanticContractDigest: contract.digest, finalTextDigest: contract.finalTextDigest, finalTextFingerprint: contract.finalTextFingerprint }));
  const evidence = project(level, { ...options, action: options.actionText })[0].visualSpec.evidenceText;
  const finalText = buildCurrentSceneFinalText(options); const fullFinalTextHash = sha(finalText);
  const job = await reviewStore.retain({ buffers, evidence, finalText, shots: ['', '', ''], generationLabels: [null, null, null],
    model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION });
  const observed = [0, 1, 2].map(index => ({ index, observed: '白色瓷砖空房间，没有人物或其他物件。',
    framing: ['wide', 'detail', 'closeup'][index], counts: {}, issues: [], uncertain: false }));
  const verdict = { valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION, fullFinalTextHash, termination: termination(),
    images: observed, setIssues: [], pixelObservation: { version: PIXEL_OBSERVATION_VERSION, termination: termination(),
      assetHashes: buffers.map(sha), images: observed, setIssues: [],
      inspectionViews: inspectionViewReceipts(await buildPixelInspectionViews(buffers)),
      physicalObservation: { version: SINGLE_PHYSICAL_VERSION, model: VISUAL_REVIEW_MODEL, assetHash: sha(buffers[2]), termination: termination(),
        inspectionViews: inspectionViewReceipts(await buildPixelInspectionViews([buffers[2]])),
        observed: observed[2].observed, framing: 'closeup', issues: [], uncertain: false },
      openingObservation: { version: SINGLE_OPENING_VERSION, model: VISUAL_REVIEW_MODEL, assetHash: sha(buffers[0]), termination: termination(),
        windows: [], mirrors: [], uncertain: false, grantsQualityApproval: false },
    } };
  await reviewStore.recordResult(job, verdict);
  const deps = { reviewStore, approvalStore, loadSourceOriginal: async hash => sourceAssets.get(hash),
    observationStore: { read: async () => null, record: async () => assert.fail('read-only recovery must not migrate observations') },
    amendmentStore: { read: async () => [] }, qualityHoldStore: { read: async () => null } };
  return { directory, budget, advance: value => { now = value; }, images, buffers, sourceAssets, job, verdict, deps, fullFinalTextHash,
    level, options,
    save: () => withGenerationBudget(budget, () => buildSceneImages(level, options, { ...deps,
      sourceCandidates: async () => ({ candidates: [], heldIdentities: [] }), ensureDetector: async () => {},
      verifyCandidates: async () => images, completedReview: async () => images,
    })) };
}

function equalVisualScopes() {
  const scopedLevel = { ...level, loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1>'
    + '<p>房间与走廊相连。</p><p>墙面均铺着白色瓷砖，白光照亮地面。</p></div>', { url: level.url }) };
  const first = createInitialSourceScope(scopedLevel);
  const second = settledSourceScope(scopedLevel, first, { authorized: true, target: '走廊' }, true);
  assert.equal(first.location, '房间'); assert.equal(second.location, '走廊');
  assert.equal(validateSourceScope(scopedLevel, first), true); assert.equal(validateSourceScope(scopedLevel, second), true);
  const current = { ...options, narrative: '白色瓷砖铺满墙面，白光照在地面。', sourceScope: first };
  const other = { ...current, sourceScope: second };
  const getContract = value => buildStableGeneratedPromptSpecs(scopedLevel, value)[0].visualSpec.semanticContract;
  // Same full final body and identical visual evidence deliberately exercise
  // the gap that a stronger visual digest alone cannot close.
  assert.equal(getContract(current).digest, getContract(other).digest);
  return { scopedLevel, current, other };
}

test('a frozen complete old camera job can only be replayed by its exact operation and original clock',async t=>{
  const chosen={...level,summary:['窄窄的砖石路，两侧是海面。']};
  const owned={...options,actionText:'原地观察',operationId:'positive-old-camera-case',
    narrative:'面前是一条窄窄的砖石路。我把脚往砖石路上收了收。远处的海面很平。'};
  const state=await fixture(t,chosen,owned,buildRetainedCameraV1Specs);
  const prior=imageSceneApprovalBinding(chosen,owned,buildRetainedCameraV1Specs);
  assert.notEqual(prior.semanticContractDigest,imageSceneApprovalBinding(chosen,owned).semanticContractDigest);
  await state.deps.approvalStore.retain({binding:prior,images:state.images,jobId:state.job.id,assetHashes:state.buffers.map(sha),
    fullFinalTextHash:state.fullFinalTextHash,operationHash:sha(owned.operationId)},{budget:state.budget,assertActive:()=>{}});
  state.advance(430000);state.budget.used.visionHttp=4;
  const replay=(opts,budget=state.budget)=>withGenerationBudget(budget,()=>replayRetainedSceneImages(chosen,opts,state.deps));
  assert.equal(await replay({...owned,operationId:'another-case'}),null);
  const different=new GenerationBudget({now:()=>430000});different.startedAt=1;
  assert.equal(await replay(owned,different),null);
  assert.deepEqual((await replay(owned))?.map(i=>i.assetHash),state.buffers.map(sha));
  assert.deepEqual(state.budget.used,{textCalls:0,textHttp:0,imageHttp:0,visionHttp:4});
  assert.equal(await state.deps.approvalStore.read(imageSceneApprovalBinding(chosen,owned)),null);
});

test('相同正文和视觉事实的两个有效位置也有不同完整批准绑定，并保留确切已到范围', () => {
  const { scopedLevel, current, other } = equalVisualScopes();
  const first = imageSceneApprovalBinding(scopedLevel, current);
  const second = imageSceneApprovalBinding(scopedLevel, other);
  assert.equal(first.semanticContractDigest, second.semanticContractDigest);
  assert.notDeepEqual(first, second);
  assert.deepEqual(first.scene.sourceScope, current.sourceScope);
  assert.deepEqual(second.scene.sourceScope, other.sourceScope);
  assert.deepEqual(first.source.selected.turnScope, current.sourceScope);
  assert.deepEqual(second.source.selected.turnScope, other.sourceScope);
  assert.equal(first.source.selected.scope.location, '房间'); assert.equal(second.source.selected.scope.location, '走廊');
  current.sourceScope.sourceRefs[0].text = 'changed after binding';
  assert.notEqual(first.scene.sourceScope.sourceRefs[0].text, current.sourceScope.sourceRefs[0].text);
  assert.notEqual(first.source.selected.turnScope.sourceRefs[0].text, current.sourceScope.sourceRefs[0].text);
});

test('完整批准绑定拒绝过期 scope，不以默认初始位置替代', () => {
  const { scopedLevel, current } = equalVisualScopes();
  assert.throws(() => imageSceneApprovalBinding(scopedLevel, { ...current,
    sourceScope: { ...current.sourceScope, archiveHash: '0'.repeat(64) } }), { code: 'IMAGE_SOURCE_SCOPE_INVALID' });
});

test('真实 retained 编排：同范围可只读恢复，同视觉不同有效范围在原件读取前严格 miss', async t => {
  const { scopedLevel, current, other } = equalVisualScopes();
  const state = await fixture(t, scopedLevel, current); await state.save();
  const before = await readFile(path.join(state.directory, 'approvals', (await readdir(path.join(state.directory, 'approvals')))[0]));
  state.advance(420001); state.budget.used.visionHttp = 4;
  const services = { buildSceneImages: async () => assert.fail('expired replay cannot create new work'),
    replayRetainedSceneImages: (selected, scene) => replayRetainedSceneImages(selected, scene, state.deps) };
  const restored = await withGenerationBudget(state.budget, () => runSceneImageOperation(scopedLevel,
    { ...current, retainedSceneImages: state.images }, services));
  assert.equal(restored.length, 3);
  let reads = 0;
  await withGenerationBudget(state.budget, () => assert.rejects(runSceneImageOperation(scopedLevel,
    { ...other, retainedSceneImages: state.images }, { ...services,
      replayRetainedSceneImages: (selected, scene) => replayRetainedSceneImages(selected, scene, { ...state.deps,
        reviewStore: { ...state.deps.reviewStore,
          loadBuffers: async () => { reads++; assert.fail('different full scope must miss before original IO'); } } }),
    }), expired));
  assert.equal(reads, 0); assert.deepEqual(budgetSnapshot(state.budget), { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 4 });
  assert.deepEqual(await readFile(path.join(state.directory, 'approvals', (await readdir(path.join(state.directory, 'approvals')))[0])), before);
  assert.equal((await readdir(path.join(state.directory, 'approvals'))).length, 1);
});

const budgetSnapshot = budget => ({ ...budget.used });

for (const route of ['quick-scene', 'regenerate-scene']) {
  test(`真实 HTTP ${route} 的闭账回放将完整 sourceScope 接入服务端不可变批准`, async t => {
    const { scopedLevel, current, other } = equalVisualScopes();
    const runId = `isolated-source-scope-${route}`, operationId = `${runId}-operation`;
    const sceneKey = route === 'quick-scene'
      ? `quick:${runId}:${scopedLevel.slug}:0:0:${crypto.createHash('sha1').update(current.actionText).digest('hex').slice(0, 10)}`
      : `${runId}:${scopedLevel.slug}:0:0:${sha([current.narrative, current.situation, current.statusText,
        current.transitionHint, ...(current.changed || [])].filter(Boolean).join('|')).slice(0, 16)}`;
    const state = await fixture(t, scopedLevel, { ...current, sceneKey }); await state.save();
    const retainedFile = path.join(state.directory, 'approvals', (await readdir(path.join(state.directory, 'approvals')))[0]);
    const before = await readFile(retainedFile); let sourceReads = 0, ledgerWrites = 0;
    const app = createApp({ runtimeConfig: loadConfig({ LLM_PROVIDER: 'spark-ultra',
      SPARK_API_PASSWORD: 'isolated-test-not-a-credential',
      SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra', STORY_RATE_LIMIT_MAX: '100' }),
      logger: { error() {}, log() {}, warn() {} },
      generationLedger: { load: () => [{ key: sha(operationId), startedAt: 0,
        used: { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 4 } }], save: () => { ledgerWrites++; assert.fail('closed replay cannot rewrite ledger'); } },
      services: { buildSceneImages: async () => assert.fail('closed route cannot enter new generation'),
        replayRetainedSceneImages: (selected, scene) => replayRetainedSceneImages(selected, scene, { ...state.deps,
          reviewStore: { ...state.deps.reviewStore, loadBuffers: async job => {
            sourceReads += 3; return state.deps.reviewStore.loadBuffers(job);
          } } }),
      },
    });
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const request = async scene => fetch(`${base}/api/images/${route}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, currentLevel: scopedLevel,
          actionText: current.actionText, turnCount: 0, levelTurn: 0,
          currentScene: { ...scene, sceneImages: state.images, generationOperationId: operationId } }) });
      const restored = await request(current);
      assert.equal(restored.status, 200); assert.equal((await restored.json()).sceneImages.length, 3);
      assert.equal(sourceReads, 3);
      const wrongPlace = await request(other);
      assert.equal(wrongPlace.status, 422); const failure = await wrongPlace.json();
      assert.equal(failure.error, 'generation_budget_exhausted'); assert.equal(failure.budgetKind, 'total_deadline');
      assert.equal(failure.retryable, false); assert.equal(sourceReads, 3); assert.equal(ledgerWrites, 0);
      assert.deepEqual(await readFile(retainedFile), before);
      assert.equal((await readdir(path.join(state.directory, 'approvals'))).length, 1);
    } finally {
      server.closeIdleConnections?.();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}

test('正式成功的完整服务端绑定在原总期限内持久保存，重建store后可在闭账下严格只读恢复', async t => {
  const state = await fixture(t); const saved = await state.save(); assert.equal(saved.length, 3);
  const binding = imageSceneApprovalBinding(level, options);
  const first = await state.deps.approvalStore.read(binding);
  assert.equal(first.jobId, state.job.id); assert.deepEqual(first.assetHashes, state.buffers.map(sha));
  assert.equal(first.binding.scene.narrative, options.narrative); assert.equal(first.binding.scene.actionText, options.actionText);
  assert.deepEqual(first.binding.source.selected.summary, level.summary);
  assert.equal(first.approvedAt, 1000); assert.equal(first.deadlineAt, 420000);
  const before = await readFile(path.join(state.directory, 'approvals', (await readdir(path.join(state.directory, 'approvals')))[0]));
  state.advance(420001); state.budget.used.visionHttp = 4;
  const restarted = createSceneImageApprovalStore({ directory: path.join(state.directory, 'approvals') });
  let forbidden = 0;
  const result = await withGenerationBudget(state.budget, () => buildSceneImages(level, { ...options, retainedSceneImages: saved }, {
    replayRetainedImages: (selected, current) => replayRetainedSceneImages(selected, current, { ...state.deps, approvalStore: restarted }),
    sourceCandidates: async () => { forbidden++; assert.fail('closed operation cannot acquire candidates'); },
    ensureDetector: async () => { forbidden++; assert.fail('closed operation cannot start native detectors'); },
    verifyCandidates: async () => { forbidden++; assert.fail('closed operation cannot create a new quality result'); },
  }));
  assert.equal(forbidden, 0); assert.equal(result.length, 3);
  assert.deepEqual(result.map(image => image.assetHash), state.buffers.map(sha));
  assert.equal(state.budget.used.visionHttp, 4); assert.deepEqual(state.budget.requests, []); assert.equal(state.budget.startedAt, 0);
  assert.deepEqual(await readFile(path.join(state.directory, 'approvals', (await readdir(path.join(state.directory, 'approvals')))[0])), before);
});

test('即使场景和起始毫秒相同，另一个请求号也不能借取新封存的三图；原账活跃也能只读取回', async t => {
  const owned = { ...options, sceneKey: 'unit:operation-owned-approval', operationId: 'isolated-image-owner' };
  const state = await fixture(t, level, owned); await state.save();
  const proof = await state.deps.approvalStore.read(imageSceneApprovalBinding(level, owned));
  assert.equal(proof.operationHash, sha(owned.operationId));
  const sameMilliseconds = new GenerationBudget({ now: () => 1000 });
  sameMilliseconds.startedAt = state.budget.startedAt;
  const noRead = { ...state.deps, reviewStore: { ...state.deps.reviewStore,
    loadBuffers: () => assert.fail('a different original operation never reaches the original pixels') } };
  assert.equal(await withGenerationBudget(sameMilliseconds, () => replayRetainedSceneImages(level,
    { ...owned, operationId: 'different-owner-same-scene' }, noRead)), null);
  assert.equal(await withGenerationBudget(new GenerationBudget({ now: () => 1000 }), () =>
    replayRetainedSceneImages(level, owned, noRead)), null);
  const recovered = await withGenerationBudget(state.budget, () => buildSceneImages(level, owned, {
    ...state.deps, replayRetainedImages: (selected, input) => replayRetainedSceneImages(selected, input, state.deps),
    sourceCandidates: () => assert.fail('present approval should be checked before any new image work'),
  }));
  assert.deepEqual(recovered.map(image => image.assetHash), state.buffers.map(sha));
  assert.deepEqual(state.budget.used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
});

test('仅旧视觉job和浏览器全文digest不能倒填服务端批准；缺凭据时不读原图、不检测', async t => {
  const state = await fixture(t); state.advance(420001); let originals = 0;
  const result = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level,
    { ...options, retainedSceneImages: state.images }, { ...state.deps,
      reviewStore: { ...state.deps.reviewStore,
        loadBuffers: async () => { originals++; assert.fail('legacy metadata is not a bound approval'); } } }));
  assert.equal(result, null); assert.equal(originals, 0);
  assert.equal(await state.deps.approvalStore.read(imageSceneApprovalBinding(level, options)), null);
});

test('三图即使有旧摘要联合positive和完整本地原件，也不能事后补造已审全文旁证', async t => {
  const state = await fixture(t);
  const legacyStore = createRetainedReviewStore({ directory: path.join(state.directory, 'legacy-only-reviews'),
    assetStore: { store: async buffer => ({ buffer, assetHash: sha(buffer) }), read: async hash => state.sourceAssets.get(hash) } });
  const legacy = await legacyStore.retain({ buffers: state.buffers, evidence: state.job.input.evidence,
    shots: state.job.input.shots, generationLabels: state.job.input.generationLabels,
    model: VISUAL_REVIEW_MODEL, reviewVersion: VISUAL_REVIEW_VERSION });
  const verdict = structuredClone(state.verdict); delete verdict.fullFinalTextHash;
  await legacyStore.recordResult(legacy, verdict);
  state.deps.reviewStore = legacyStore;
  assert.equal((await state.save()).length, 3);
  assert.equal(await state.deps.approvalStore.read(imageSceneApprovalBinding(level, options)), null);
  state.advance(420001);
  assert.equal(await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, state.deps)), null);
  assert.deepEqual(await legacyStore.readResult(legacy), verdict);
  assert.equal(state.budget.used.visionHttp, 0);
});

test('同视觉材料的新正文、动作或来源均不能借旧批准，浏览器重填digest也不行', async t => {
  const state = await fixture(t); await state.save(); state.advance(420001);
  for (const change of [
    { selected: level, current: { ...options, narrative: `${options.narrative}我想起周一没交完的报表。` } },
    { selected: level, current: { ...options, actionText: '原地休息' } },
    { selected: { ...level, summary: [...level.summary, '这里的规则只适用于灯亮的时候。'] }, current: options },
  ]) {
    const forged = buildStableGeneratedPromptSpecs(change.selected, { ...change.current, action: change.current.actionText })[0].visualSpec.semanticContract;
    const result = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(change.selected,
      { ...change.current, retainedSceneImages: state.images.map(image => ({ ...image, semanticContractDigest: forged.digest,
        finalTextDigest: forged.finalTextDigest, finalTextFingerprint: forged.finalTextFingerprint })) }, {
        ...state.deps, reviewStore: { ...state.deps.reviewStore,
          loadBuffers: async () => assert.fail('changed full input must stop before originals') },
      }));
    assert.equal(result, null);
  }
});

test('生成缓存已被清理时闭账仍从已绑定job原件恢复，不下载、不创建新批准或预算', async t => {
  const state = await fixture(t); const temporaryCache = new Map();
  state.images.forEach((image, index) => {
    image.source = 'generated'; image.id = String(index + 1).repeat(40);
    image.url = `/api/images/generated/${image.id}`; delete image.assetHash;
    if (index === 0) delete image.rawUrl;
    if (index === 1) image.rawUrl = '';
    temporaryCache.set(image.id, { buffer: state.buffers[index] });
  });
  state.deps.loadGeneratedOriginal = async id => temporaryCache.get(id) ?? null;
  await state.save();
  const originalApproval = await state.deps.approvalStore.read(imageSceneApprovalBinding(level, options));
  temporaryCache.clear(); state.advance(420001); state.budget.used.visionHttp = 4;
  const result = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, {
    ...state.deps, loadGeneratedOriginal: async () => null,
    fetchImpl: async () => assert.fail('closed replay cannot fetch'),
  }));
  assert.equal(result?.length, 3);
  assert.deepEqual(result.map(image => image.id), state.images.map(image => image.id));
  assert.deepEqual(result.map(image => image.url), state.buffers.map(buffer => `/api/images/source/${sha(buffer)}`));
  assert.deepEqual(result.map(image => image.rawUrl), state.images.map(image => image.rawUrl ?? image.url ?? ''));
  assert.deepEqual(result.map(image => image.assetHash), state.buffers.map(sha));
  let originalReads = 0;
  const dependencies = { loadGeneratedOriginal: async () => assert.fail('legacy generated cache is gone'),
    loadSourceOriginal: async hash => { originalReads++; return state.sourceAssets.get(hash); },
    loadRemoteOriginal: async () => assert.fail('retained display cannot download') };
  for (const [index, image] of result.entries()) {
    const asset = await loadSceneImageOriginal(image, dependencies);
    assert.deepEqual(asset.buffer, state.buffers[index]);
  }
  assert.equal(originalReads, 3);
  assert.equal(await loadSceneImageOriginal({ ...result[0], assetHash: '0'.repeat(64) }, dependencies), null);
  assert.equal(originalReads, 3, 'URL and recorded SHA mismatch must stop before original IO');
  assert.equal(await loadSceneImageOriginal(result[0], { ...dependencies,
    loadSourceOriginal: async hash => ({ assetHash: hash, buffer: Buffer.from('changed original') }) }), null);
  const repeated = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level,
    { ...options, retainedSceneImages: result }, { ...state.deps, loadGeneratedOriginal: async () => null,
      fetchImpl: async () => assert.fail('second read-only replay cannot fetch') }));
  assert.equal(repeated?.length, 3);
  assert.deepEqual(repeated.map(image => image.url), result.map(image => image.url));
  assert.deepEqual(await state.deps.approvalStore.read(imageSceneApprovalBinding(level, options)), originalApproval);
  assert.deepEqual(budgetSnapshot(state.budget), { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 4 });
  assert.deepEqual(state.budget.requests, []);
});

test('准确批准也不能恢复缺失或变动原件、当前质量留置或新增来源冲突', async t => {
  const state = await fixture(t); await state.save(); state.advance(420001);
  for (const loadBuffers of [async () => null, async () => state.buffers.map(buffer => Buffer.from(`changed-${sha(buffer)}`))]) {
    assert.equal(await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, {
      ...state.deps, reviewStore: { ...state.deps.reviewStore, loadBuffers },
    })), null);
  }
  const held = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, {
    ...state.deps, qualityHoldStore: { read: async () => ({ holds: [{ code: 'malformed_geometry', reason: 'unit hold' }] }) },
  }));
  assert.equal(held, null);
  const conflicting = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, {
    ...state.deps, amendmentStore: { read: async () => [{ id: 'unit-window', object: 'window', observed: '墙上有明确窗框和玻璃', inspector: 'unit', evidenceRef: 'unit/pixels' }] },
  }));
  assert.equal(conflicting, null);
});

test('总期限后、三图不齐、没有原账本的结果都不能新写旁证，已有旁证不被重写', async t => {
  const state = await fixture(t);
  const input = { binding: imageSceneApprovalBinding(level, options), images: state.images,
    jobId: state.job.id, assetHashes: state.buffers.map(sha), fullFinalTextHash: state.fullFinalTextHash };
  await assert.rejects(state.deps.approvalStore.retain(input), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
  await assert.rejects(state.deps.approvalStore.retain({ ...input, images: state.images.slice(0, 2) }, {
    budget: state.budget, assertActive: () => {},
  }), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
  state.advance(420001);
  await assert.rejects(state.deps.approvalStore.retain(input, { budget: state.budget,
    assertActive: () => { if (!state.budget.remainingMs('total')) throw state.budget.fail('total_deadline'); },
  }), expired);
  assert.equal(await state.deps.approvalStore.read(input.binding), null);
  state.advance(1000); await state.save();
  const approved = await state.deps.approvalStore.read(input.binding);
  state.advance(2000); await state.save();
  assert.deepEqual(await state.deps.approvalStore.read(input.binding), approved);
});

test('localOnly生成原件读取永远不补下载；仍可读旧remote元数据下已有的准确本地文件', async () => {
  let reads = 0;
  const id = 'a'.repeat(40);
  const dependencies = { readMetadata: async () => ({ storage: 'remote', sourceUrl: 'https://fixture.invalid/original.png', contentType: 'image/png' }),
    readBlob: async () => { reads++; throw Object.assign(new Error('fixture absent'), { code: 'ENOENT' }); },
    materialize: async () => assert.fail('local-only replay cannot materialize or fetch'),
  };
  assert.equal(await readGeneratedImageAsset(id, { localOnly: true }, dependencies), null);
  assert.equal(reads, 1);
  const buffer = Buffer.from('exact retained bytes');
  assert.deepEqual((await readGeneratedImageAsset(id, { localOnly: true }, { ...dependencies, readBlob: async () => buffer })).buffer, buffer);
});

test('旁证文件的数量与字节都有固定上限，达到上限不淘汰或改写旧凭据', async t => {
  const state = await fixture(t);
  for (const [label, limits] of [['entries', { maxEntries: 0 }], ['record-bytes', { maxRecordBytes: 1 }], ['total-bytes', { maxTotalBytes: 1 }]]) {
    const limited = createSceneImageApprovalStore({ directory: path.join(state.directory, `limited-${label}`), ...limits });
    await assert.rejects(limited.retain({ binding: imageSceneApprovalBinding(level, options), images: state.images,
      jobId: state.job.id, assetHashes: state.buffers.map(sha), fullFinalTextHash: state.fullFinalTextHash }, {
      budget: state.budget, assertActive: () => {},
    }), { code: 'IMAGE_REVIEW_HOLD_CORRUPT' });
    assert.equal(await limited.read(imageSceneApprovalBinding(level, options)), null);
  }
});

test('原子提交跨过原总期限时清理本次新文件，不能留下可供下一次恢复的已完成旁证', async t => {
  const state = await fixture(t);
  const late = createSceneImageApprovalStore({ directory: path.join(state.directory, 'late-commit'),
    commitFile: async (from, to) => { await link(from, to); state.advance(420001); },
  });
  const input = { binding: imageSceneApprovalBinding(level, options), images: state.images,
    jobId: state.job.id, assetHashes: state.buffers.map(sha), fullFinalTextHash: state.fullFinalTextHash };
  await assert.rejects(late.retain(input, { budget: state.budget,
    assertActive: () => { if (!state.budget.remainingMs('total')) throw state.budget.fail('total_deadline'); },
  }), expired);
  assert.equal(await late.read(input.binding), null);
  assert.deepEqual(await readdir(path.join(state.directory, 'late-commit')), []);
});

test('两个独立store并发提交同一完整绑定不能覆盖首次不可变凭据，也不删除另一提交者的记录', async t => {
  const state = await fixture(t); const directory = path.join(state.directory, 'racing-commit');
  let arrivals = 0, release;
  const bothReady = new Promise(resolve => { release = resolve; });
  const commitFile = async (from, to) => { if (++arrivals === 2) release(); await bothReady; await link(from, to); };
  const left = createSceneImageApprovalStore({ directory, commitFile });
  const right = createSceneImageApprovalStore({ directory, commitFile });
  const input = { binding: imageSceneApprovalBinding(level, options), images: state.images,
    jobId: state.job.id, assetHashes: state.buffers.map(sha), fullFinalTextHash: state.fullFinalTextHash };
  const secondBudget = new GenerationBudget({ now: () => 2000 }); secondBudget.startedAt = 0;
  const results = await Promise.all([left.retain(input, { budget: state.budget, assertActive: () => {} }),
    right.retain(input, { budget: secondBudget, assertActive: () => {} })]);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(await left.read(input.binding), await right.read(input.binding));
  assert.equal((await readdir(directory)).length, 1);
});

test('完整绑定存在但独立像素观察缺失时只判miss，禁止回退模型、原生检测或任何写入', async t => {
  const state = await fixture(t); await state.save();
  const incomplete = { ...state.verdict }; delete incomplete.pixelObservation;
  await state.deps.reviewStore.recordResult(state.job, incomplete);
  const priorFetch = globalThis.fetch; let http = 0;
  globalThis.fetch = async () => { http++; assert.fail('read-only miss must not request a model or download'); };
  t.after(() => { globalThis.fetch = priorFetch; });
  // Keep a LIVE budget here as well: the no-request property comes from
  // onlyReplay, not merely from an exhausted budget rejecting a fifth call.
  const result = await withGenerationBudget(state.budget, () => replayRetainedSceneImages(level, options, {
    ...state.deps, fetchImpl: globalThis.fetch,
    observationStore: { read: async () => null, record: async () => assert.fail('no new observation') },
  }));
  assert.equal(result, null); assert.equal(http, 0); assert.deepEqual(state.budget.requests, []);
  assert.deepEqual(state.budget.used, { textCalls: 0, textHttp: 0, imageHttp: 0, visionHttp: 0 });
});
