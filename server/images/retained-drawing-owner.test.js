import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSceneImages, buildStableGeneratedPromptSpecs, buildRetainedDrawingV2Specs,
  buildRetainedDrawingV3Specs, imageSceneApprovalBinding } from '../backrooms.js';
import { BIGMODEL_IMAGE_MODEL, GENERATED_IMAGE_SANITIZATION_VERSION, readOwnedGeneratedSlots } from '../cogview.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { createGeneratedOriginalStore } from './generated-original-store.js';
import { applyImageRetryFeedback } from './retry-feedback.js';
import { createSceneImageSlotStore } from './scene-image-slots.js';

// Captured before the camera wording change. The test simulates delivery
// metadata in its own temporary directories; no fixture earns pixel approval.
const sha = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');
const start = 123_000;
const level = { slug: 'fixture-water-walkway', label: '取景隔离样本', gallery: [], summary: [], blocks: [] };
const scene = { runId: 'projection-unit-run', sceneKey: 'projection-unit:water', operationId: 'projection-legacy-unit',
  actionText: '原地观察四周', narrative: '面前是一条窄窄的砖石路。我把脚往砖石路上收了收，鞋底踩在砖面上。灰白砖块间还嵌着些细细的水泥缝。几块碎砖半浮在海面上。一头巨大的鲸鱼缓缓浮出水面，浅蓝的身躯在太阳底下泛着透亮的光。' };
const oldOwner = { operationHash: sha(scene.operationId), sceneHash: '3150a5fc0c0246ced9f2463e9af810573bb82717bc49bb8c87d6533e843f90ca', startedAt: start };
const firstPromptHashes = ['c13705e8030b9855bef60f9187e8d84ae2dc85925fd9a8bf71f55535f8d6f829',
  '2cd51cd3ae5d68a04a86c40cbf7623d58de8c60d0e2804712dfe406aea670371', 'b23ce40476646d7f6ee8642ea5ab7cdb23bd52a9f7a3cf0cd8637188e205c679'];
const oldFeedback = ['space_type_invented_city', 'shot_framing_mismatch'];
const oldRevisedDetail = 'f0858e1df83f564172ece587d66688a1066acc48023f4a9b0a148d88afc257fc';
const specs = (builder, options = scene) => builder(level, { ...options, action: options.actionText });
const failure = code => Object.assign(new Error(code), { code });
const never = async () => { throw new Error('unexpected image or review request'); };

async function isolate(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'drawing-owner-unit-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^drawing-owner-unit-[\w-]+$/u);
    await rm(root, { recursive: true });
  });
  const dir = path.join(root, 'slots');
  return { root, openStore: () => createSceneImageSlotStore({ directory: dir }), file: path.join(dir, `${oldOwner.operationHash}.json`) };
}
function clock(at = start, used = 0, elapsed = 1) {
  const budget = new GenerationBudget({ now: () => at + elapsed });
  budget.startedAt = at; budget.used.imageHttp = used; return budget;
}
function invoke(slotStore, budget, { source = level, options = scene, ...deps } = {}) {
  return withGenerationBudget(budget, () => buildSceneImages(source, options, {
    slotStore, replayRetainedImages: async () => null, sourceCandidates: never,
    verifyCandidates: async () => [], ensureDetector: async () => {}, readOwnedSlots: never,
    generateImages: never, normalizeGenerated: never, completedReview: never, ...deps,
  }));
}
const noSource = async () => ({ candidates: [], heldIdentities: [] });

test('封存 V3 的三条真实提示原样复现；仅相同旧账、同一时钟可取回，最新只改全景', async t => {
  const lock=JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/campaign-images-only-20261126-local-frame-v3/once.json',import.meta.url),'utf8'));
  const hashes=['16a96827b5e55529408b9368e4cf015865242958d5f1ad45b8cfd6b3c12c92a1',
    '47ea35b0cb4f3be6b58fbb7e7bfb8c05bfad1fd030bb24883c22c2de9062150f','ed6b05824194bc48816787d65b323ed877939785098a5bb79a5313815f3a0482'];
  assert.deepEqual(lock.shots.map(s=>s.promptHash),hashes);
  // The contributing visual clauses reproduce all three sealed drawing
  // requests without a private save, cache, OCR, publication, or model.
  const options={...scene,narrative:'面前是一条窄窄的砖石路，铺得整整齐齐，灰白砖块间还嵌着些细细的水泥缝。'
    +'我把脚往砖石路上收了收，鞋底踩在砖面上，远处的海面平得像块没铺开的蓝绸。'
    +'缝里透出的光慢慢变成透亮的海水，几块碎砖半浮在海面上。'
    +'一头巨大的鲸鱼缓缓浮出水面，浅蓝的身躯在太阳底下泛着透亮的光，鲸尾轻轻拍了下海面。'};
  const old=specs(buildRetainedDrawingV3Specs,options), fresh=specs(buildStableGeneratedPromptSpecs,options);
  assert.deepEqual(old.map(s=>s.prompt),lock.shots.map(s=>s.prompt));
  assert.deepEqual(old.map(s=>sha(s.prompt)),hashes);
  assert.deepEqual(fresh.map((s,i)=>s.prompt===old[i].prompt),[false,true,true]);
  assert.match(fresh[0].prompt,/广角全景.*脚下砖石路的砖块是灰白色。.*鲸鱼[^。；]*浅蓝的身躯/u);
  assert.doesNotMatch(fresh[0].prompt,/垂直俯拍|占满画面|四边都落在/u);
  assert.deepEqual(imageSceneApprovalBinding(level,options),imageSceneApprovalBinding(level,options,buildRetainedDrawingV3Specs));
  const fixture=await isolate(t), store=fixture.openStore();
  // An independent isolated owner. Never open the real operation's ledger.
  const v3Owner={...oldOwner,sceneHash:'f9556bd5b429d27d67f25d9badd37ed2373da643626fcd250409bd6d1d1b7df3'};
  await store.open(v3Owner);
  const checkpoint=await readFile(fixture.file), budget=clock(start,1), before=budget.snapshot();
  const opens=[], watched={async open(owner,args){
    opens.push(owner.sceneHash);
    if(opens.length>1)assert.equal(args.previouslyCharged(),true);
    return store.open(owner,args);
  }};
  await assert.rejects(invoke(watched,budget,{options,sourceCandidates:noSource,readOwnedSlots:async batch=>{
    assert.deepEqual(batch.map(s=>sha(s.prompt)),hashes);
    for(const s of batch)assert.equal(s.assetCacheKey,`owned-shot-v1|${v3Owner.operationHash}|${v3Owner.sceneHash}|${start}|0`);
    throw failure('IMAGE_TEST_MATCHING_V3_INPUT_READ');
  }}),{code:'IMAGE_TEST_MATCHING_V3_INPUT_READ'});
  assert.equal(opens.length,2);assert.notEqual(opens[0],v3Owner.sceneHash);assert.equal(opens[1],v3Owner.sceneHash);
  assert.deepEqual(await readFile(fixture.file),checkpoint);assert.deepEqual(budget.snapshot(),before);
  for(const [at,context,source] of [[start+1,options,level],[start,{...options,narrative:options.narrative+'\n\n我记得以前的日子。'},level],
    [start,{...options,actionText:'原地仔细听'},level],[start,options,{...level,url:'https://example.invalid/different-source'}]]){
    await assert.rejects(invoke(store,clock(at,1),{options:context,source}),{code:'IMAGE_SLOT_INPUT_CONFLICT'});
  }
  assert.deepEqual(await readFile(fixture.file),checkpoint);
});

test('fresh operations select the new drawing projection; a supplied legacy tag is not authority', async t => {
  const fixture = await isolate(t), budget = clock();
  const options = { ...scene, drawingVersion: 'v2', legacyCamera: true };
  const current = specs(buildStableGeneratedPromptSpecs, options).map(s => s.prompt);
  assert.notEqual(sha(current[1]), firstPromptHashes[1]);
  await assert.rejects(invoke(fixture.openStore(), budget, { options, sourceCandidates: noSource, readOwnedSlots: async batch => {
    assert.deepEqual(batch.map(s => s.prompt), current);
    assert.deepEqual(batch.map(s => s.slotAcquisitionRevision), [0, 0, 0]);
    throw failure('IMAGE_TEST_WITNESSED_CURRENT_REQUESTS');
  } }), { code: 'IMAGE_TEST_WITNESSED_CURRENT_REQUESTS' });
  assert.notEqual(JSON.parse(await readFile(fixture.file)).record.sceneHash, oldOwner.sceneHash);
  assert.equal(budget.used.imageHttp, 0);
});

test('a fresh process store recovers all three exact legacy aliases including a corrected slot; no new generation, promotion or charge', async t => {
  const fixture = await isolate(t), seeded = fixture.openStore(), old = specs(buildRetainedDrawingV2Specs);
  assert.deepEqual(old.map(s => sha(s.prompt)), firstPromptHashes);
  assert.equal(sha(applyImageRetryFeedback(old[1], 'unit', oldFeedback).prompt), oldRevisedDetail);
  await seeded.open(oldOwner);
  await seeded.reject(oldOwner, [{ slot: 1, revision: 0, feedback: oldFeedback }]);
  const checkpoint = await readFile(fixture.file), aliases = () => createGeneratedOriginalStore({ directory: path.join(fixture.root, 'aliases'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(fixture.root, 'originals') }) });
  const expectedIds = [];
  for (const s of old) {
    const revision = Number(s.slot === 1), prompt = revision ? applyImageRetryFeedback(s, 'unit', oldFeedback).prompt : s.prompt;
    const key = `owned-shot-v1|${oldOwner.operationHash}|${oldOwner.sceneHash}|${start}|${revision}`;
    const id = sha(`${GENERATED_IMAGE_SANITIZATION_VERSION}|${key}|${s.slot}|${prompt}`, 'sha1');
    const buffer = await readFile(new URL(`../../test/fixtures/source-credit-table-v1/bridge-${[1, 2, 4][s.slot]}.jpg`, import.meta.url));
    await aliases().retain({ id, buffer, meta: { id, model: BIGMODEL_IMAGE_MODEL, sanitizationVersion: GENERATED_IMAGE_SANITIZATION_VERSION,
      watermarkCropped: false, pixelsPreserved: true, providerReceipt: { requestedModel: BIGMODEL_IMAGE_MODEL, requestedSize: '1024x1024',
        requestedQuality: 'standard', promptSha256: sha(prompt), pixelSha256: sha(buffer) } } });
    expectedIds.push(id);
  }
  const budget = clock(start, 5), before = budget.snapshot();
  await assert.rejects(invoke(fixture.openStore(), budget, { sourceCandidates: noSource,
    readOwnedSlots: (batch, options) => readOwnedGeneratedSlots(batch, { ...options, readOriginal: aliases().read }),
    normalizeGenerated: async (images, batch) => {
      assert.deepEqual(images.map(i => i?.id), expectedIds);
      assert.deepEqual(batch.map(s => sha(s.prompt)), [firstPromptHashes[0], oldRevisedDetail, firstPromptHashes[2]]);
      assert.deepEqual(batch.map(s => s.slotAcquisitionRevision), [0, 1, 0]);
      throw failure('IMAGE_TEST_WITNESSED_RETAINED_INPUT_ONLY');
    } }), { code: 'IMAGE_TEST_WITNESSED_RETAINED_INPUT_ONLY' });
  assert.deepEqual(await readFile(fixture.file), checkpoint);
  assert.deepEqual(budget.snapshot(), before);
  for (const id of expectedIds) assert.equal((await aliases().readBinding(id)).grantsQualityApproval, false);
});

test('legacy recovery rejects another body, action, scope, clock, or closed operation before consulting any image', async t => {
  const fixture = await isolate(t); await fixture.openStore().open(oldOwner);
  const saved = await readFile(fixture.file);
  for (const [at, changes] of [
    [start, { options: { ...scene, narrative: scene.narrative + '\n\n我想起从前上班的事。' } }],
    [start, { options: { ...scene, actionText: '只听远处的声音' } }],
    [start, { options: { ...scene, sceneKey: 'another-scene' } }],
    [start, { source: { ...level, summary: ['另一份来源的白色走廊。'] } }], [start + 1, {}],
  ]) {
    const budget = clock(at, 5), before = budget.snapshot();
    await assert.rejects(invoke(fixture.openStore(), budget, changes), { code: 'IMAGE_SLOT_INPUT_CONFLICT' });
    assert.deepEqual(budget.snapshot(), before);
    assert.deepEqual(await readFile(fixture.file), saved);
  }
  const closed = clock(start, 5, 600_000);
  await assert.rejects(invoke({ open: never }, closed), { code: 'GENERATION_BUDGET_EXHAUSTED' });
  assert.deepEqual(await readFile(fixture.file), saved);
});

test('no legacy checkpoint can be newly minted after a conflicting read or when its original budget was already charged', async t => {
  const fixture = await isolate(t), store = fixture.openStore(); await store.open(oldOwner);
  let opens = 0;
  const racing = { async open(owner, args) {
    opens++;
    try { return await store.open(owner, args); }
    catch (error) {
      if (opens === 1 && error.code === 'IMAGE_SLOT_INPUT_CONFLICT') await rename(fixture.file, path.join(fixture.root, 'withdrawn'));
      throw error;
    }
  } };
  await assert.rejects(invoke(racing, clock()), { code: 'IMAGE_SLOT_INPUT_CONFLICT' });
  assert.equal(opens, 2);
  await assert.rejects(readFile(fixture.file), { code: 'ENOENT' });
  const charged = clock(start, 1);
  await assert.rejects(invoke(fixture.openStore(), charged), { code: 'IMAGE_SLOT_LEGACY_HOLD' });
  assert.equal(charged.used.imageHttp, 1);
  await assert.rejects(readFile(fixture.file), { code: 'ENOENT' });
});
