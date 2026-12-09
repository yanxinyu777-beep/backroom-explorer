import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { buildSceneImages, normalizeVerifiedGeneratedImages, reviewCompletedSceneImages } from '../backrooms.js';
import { createCogViewAssetGenerator, generateCogViewImageSet, imageProviderReceipt, readOwnedGeneratedSlots, resolvePromptSlot } from '../cogview.js';
import { createGenerationLedger } from '../generation-ledger.js';
import { GenerationBudget, spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { createGeneratedOriginalStore } from './generated-original-store.js';
import { createProviderInflight } from './provider-inflight.js';
import { createSceneImageSlotStore } from './scene-image-slots.js';

// New Node processes share ONLY sealed fixture files. Provider replies and
// quality verdicts are test doubles, not actual image-quality acceptance.
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const op = 'owned-image-restart-unit';
const startedAt = 10_000;
const level = { slug: 'level-owned-image-test', label: '离线镜头测试', gallery: [],
  summary: ['房间里有洗手台，墙面铺着白色瓷砖。'], blocks: [] };
const scene = { operationId: op, runId: 'offline-run', sceneKey: 'offline-run:0',
  narrative: '白光照着洗手台和白色瓷砖。我留在眼前这间房里。', actionText: '原地观察' };
const marker = '--owned-image-resume-fixture';
const fixtureFile = root => path.join(root, 'slots', `${sha(op)}.json`);
const fixtureLedger = root => path.join(root, 'ledger.json');
const snapshot = async root => JSON.parse(await readFile(fixtureFile(root), 'utf8')).record;
const offlineOnly = what => async () => assert.fail(`unexpected real operation: ${what}`);

async function child(root, phase) {
  let externalRequests = 0;
  globalThis.fetch = async () => { externalRequests++; throw new Error('network forbidden'); };
  const backendLedger = createGenerationLedger(fixtureLedger(root));
  const [saved] = backendLedger.load();
  const budget = new GenerationBudget({ now: () => startedAt + 1, onCharge: () => backendLedger.save([{
    key: sha(op), startedAt: budget.startedAt, used: budget.used, profile: budget.profile, limits: budget.limits,
  }]) });
  budget.startedAt = saved?.startedAt ?? startedAt;
  if (saved) budget.used = saved.used;
  if (phase === 'legacy') budget.take('imageHttp');
  const slotStore = createSceneImageSlotStore({ directory: path.join(root, 'slots') });
  const originals = createGeneratedOriginalStore({ directory: path.join(root, 'aliases'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(root, 'originals') }) });
  const requests = []; const lookedUp = []; const checks = []; const joint = []; const primed = [];
  const byPrompt = new Map(); const inflight = createProviderInflight();
  const generateAsset = createCogViewAssetGenerator({ initializeCache: async () => {},
    readRetainedOriginal: originals.read, readMetadata: async () => null,
    readBlob: offlineOnly('old image cache'), materialize: offlineOnly('old image download'),
    downloadImage: offlineOnly('provider download'), storeAsset: (id, buffer, meta, signal) => originals.retain({ id, buffer, meta }, { signal }),
    requestImage: async ({ prompt, signal }) => {
      const spec = byPrompt.get(prompt);
      assert.ok(spec, 'the actual provider slot uses an assigned prompt');
      spendGenerationBudget('imageHttp', signal);
      requests.push([spec.slot, spec.slotAcquisitionRevision, spec.assetCacheKey, /本镜头定向修正/u.test(prompt)]);
      if (phase === 'seed' && spec.slot !== 0) throw Object.assign(new Error('synthetic transient transport'), { retryable: true });
      const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3,
        background: { r: 60 + 50 * spec.slot, g: 90 + 12 * spec.slotAcquisitionRevision, b: 120 } } }).png().toBuffer();
      return { buffer, sourceUrl: '', contentType: 'image/png', providerReceipt: imageProviderReceipt({}, prompt) };
    } });
  const leaveSource = ['changed-body', 'changed-source', 'changed-action', 'legacy'].includes(phase);
  const deps = { slotStore, replayRetainedImages: async () => null,
    approvalStore: { retain: offlineOnly('synthetic approval') }, reviewStore: { readJob: async () => null },
    loadGeneratedOriginal: originals.read,
    sourceCandidates: leaveSource ? offlineOnly('source acquisition after conflict')
      : async () => ({ candidates: [], heldIdentities: [] }),
    ensureDetector: async () => {}, verifyCandidates: async images => { assert.deepEqual(images, []); return []; },
    readOwnedSlots: async (specs, options) => {
      const values = await readOwnedGeneratedSlots(specs, { ...options, readOriginal: originals.read });
      lookedUp.push(...specs.map((spec, index) => [spec.slot, spec.slotAcquisitionRevision, values[index]?.id ?? null]));
      return values;
    },
    generateImages: (options) => {
      for (const spec of options.promptSpecs) byPrompt.set(spec.prompt.trim(), spec);
      return generateCogViewImageSet(options, { resolveSlot: request => resolvePromptSlot(request, { generateAsset, inflight }) });
    },
    primeGenerated: async ({ image, slot }, { signal }) => {
      const asset = await originals.read(image.id, { signal });
      assert.ok(asset?.buffer, 'inspection overlap only receives durable originals in this fixture');
      primed.push([slot, image.id, sha(asset.buffer)]);
    },
    normalizeGenerated: (...args) => {
      const options = args.pop();
      return normalizeVerifiedGeneratedImages(...args, { ...options,
        loadAsset: async (id, request) => { assert.equal(request.localOnly, true); return originals.read(id, request); },
        qualityCheck: async (buffer, { visualSpec, minWidth, minHeight, checkText, semanticReview }) => {
          checks.push([visualSpec.shot, sha(buffer)]);
          assert.deepEqual([minWidth, minHeight, checkText, semanticReview], [1024, 932, true, 'joint']);
          if (phase === 'seed' || phase === 'busy') throw Object.assign(new Error('synthetic busy detector'), { code: 'IMAGE_DETECTOR_BUSY' });
          if (phase === 'interrupted') throw new Error('synthetic unclassified detector interruption');
          if (phase === 'reject' && visualSpec.shot === 2) return { valid: false, score: 0, issues: ['unauthorized_person_detected'] };
          const { digest, finalTextDigest, finalTextFingerprint } = visualSpec.semanticContract;
          const hashes = ['0000000000000000', '000000000000ffff', 'ffffffffffffffff'];
          return { valid: true, score: 100, metrics: { perceptualHash: hashes[visualSpec.shot],
            semanticContractDigest: digest, finalTextDigest, finalTextFingerprint } };
        } });
    },
    completedReview: (images, key, evidence, signal, options) => reviewCompletedSceneImages(images, key, evidence, signal, {
      ...options, jointReview: async items => {
        joint.push(items.map(image => [image.promptSlot, image.id]));
        if(phase==='wide-and-near'){
          spendGenerationBudget('visionHttp',signal);
          const rejected=[items[0],items[2]];return {valid:false,rejected,rejections:rejected.map(image=>({image,issues:['scene_core_missing']})),
            issues:['scene_core_missing']};
        }
        if(phase==='near-needs-three'||phase==='wide-missing-core'){
          spendGenerationBudget('visionHttp',signal);spendGenerationBudget('visionHttp',signal);
          if(phase==='wide-missing-core')return {valid:false,rejected:[items[0]],rejections:[{image:items[0],issues:['scene_core_missing']}],
            issues:['scene_core_missing']};
          return {valid:false,rejected:[items[2]],rejections:[{image:items[2],issues:['shot_focus_missing']}],
            issues:['shot_focus_missing'],minimumReviewForNewNear:3};
        }
        return { valid: true };
      },
    }),
  };
  const current = { ...scene, generationAttempt: phase === 'seed' ? 0 : phase === 'reject' ? 8 : 11 };
  if (phase === 'changed-body') current.narrative += '\n\n我记起一只老旧的钟。';
  if (phase === 'changed-action') current.actionText = '只听声音';
  const source = phase === 'changed-source' ? { ...level, summary: [...level.summary, '现实中的物资受到限制。'] } : level;
  let failure; let result;
  try { result = await withGenerationBudget(budget, () => buildSceneImages(source, current, deps)); }
  catch (error) {
    failure = { code: error.code, reason: error.reason, count: error.verifiedCount,
      stage:error.reviewStage,required:error.requiredRequests,remaining:error.remainingRequests };
    if (!failure.code) throw error;
  }
  assert.equal(externalRequests, 0);
  return { requests: requests.sort((a, b) => a[0] - b[0]), lookedUp, checks, joint, failure,
    primed: primed.sort((a, b) => a[0] - b[0]), published: result?.map(image => [image.promptSlot, image.id, image.slotAcquisitionRevision]),
    used: budget.used, at: budget.startedAt };
}

if (process.argv[2] === marker) {
  console.log(JSON.stringify(await child(process.argv[3], process.argv[4])));
} else {
  async function isolated(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'owned-image-resume-unit-'));
    t.after(async () => {
      assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
      assert.match(path.basename(root), /^owned-image-resume-unit-/u);
      await rm(root, { recursive: true });
    });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|TEMP|TMP|Path)$/iu.test(key)));
    const run = async phase => {
      const { stdout } = await promisify(execFile)(process.execPath,
        [fileURLToPath(import.meta.url), marker, root, phase], { env, cwd: root, timeout: 25000, windowsHide: true });
      return JSON.parse(stdout.trim().split(/\r?\n/u).at(-1));
    };
    return { root, run };
  }

  test('镜头原件跨真实进程重连、检测忙和改批次仍以原号只补缺位；仅有独立拒绝才换对应镜头', async t => {
    const { root, run } = await isolated(t);
    const seed = await run('seed');
    assert.equal(seed.failure.code, 'IMAGE_DETECTOR_BUSY');
    assert.deepEqual(seed.requests.map(([slot, revision]) => [slot, revision]), [[0, 0], [1, 0], [2, 0]]);
    const [firstId] = await readdir(path.join(root, 'aliases'));
    const firstBinding = await readFile(path.join(root, 'aliases', firstId));
    assert.deepEqual(seed.primed, [[0, firstId.slice(0, 40), JSON.parse(firstBinding).record.assetHash]]);
    const originalLedger = await readFile(fixtureLedger(root));
    const originalState = await readFile(fixtureFile(root));
    assert.deepEqual((await snapshot(root)).slots.map(slot => slot.revision), [0, 0, 0]);
    for (const [phase, code] of [['busy', 'IMAGE_DETECTOR_BUSY'], ['interrupted', 'IMAGE_PIPELINE_INTERRUPTED']]) {
      const resumed = await run(phase);
      assert.equal(resumed.failure.code, code);
      assert.deepEqual(resumed.requests, [], 'when an already acquired original is unchecked, do not spend on missing slots');
      assert.deepEqual(resumed.primed, [], 'retained originals use the normal verification path');
      assert.deepEqual(resumed.lookedUp, [[0, 0, firstId.slice(0, 40)], [1, 0, null], [2, 0, null]]);
      assert.deepEqual(resumed.checks, seed.checks);
      assert.deepEqual(await readFile(fixtureLedger(root)), originalLedger);
      assert.deepEqual(await readFile(fixtureFile(root)), originalState);
    }
    for (const phase of ['changed-body', 'changed-source', 'changed-action']) {
      const changed = await run(phase);
      assert.equal(changed.failure.code, 'IMAGE_SLOT_INPUT_CONFLICT');
      assert.deepEqual(changed.lookedUp, []); assert.deepEqual(changed.requests, []);
      assert.deepEqual(await readFile(fixtureFile(root)), originalState);
      assert.deepEqual(await readFile(fixtureLedger(root)), originalLedger);
    }
    const rejected = await run('reject');
    assert.deepEqual(rejected.failure, { code: 'SCENE_IMAGES_INCOMPLETE', count: 2 });
    assert.deepEqual(rejected.requests, seed.requests.slice(1), 'the surviving missed batch preserves original IDs and prompts');
    assert.deepEqual((await snapshot(root)).slots, [{ revision: 0, feedback: [] }, { revision: 0, feedback: [] },
      { revision: 1, feedback: ['unauthorized_person_detected'] }]);
    assert.deepEqual(rejected.joint, []);
    const complete = await run('complete');
    assert.equal(complete.failure, undefined);
    assert.equal(complete.at, startedAt);
    assert.deepEqual(complete.used, { textCalls: 0, textHttp: 0, imageHttp: 6, visionHttp: 0 });
    assert.deepEqual(complete.requests.map(([slot, revision, , changed]) => [slot, revision, changed]), [[2, 1, true]]);
    assert.deepEqual(complete.primed.map(([slot]) => slot), [2]);
    assert.deepEqual(complete.published.map(([slot, , revision]) => [slot, revision]), [[0, 0], [1, 0], [2, 1]]);
    assert.deepEqual(complete.joint, [complete.published.map(([slot, id]) => [slot, id])]);
    assert.deepEqual(complete.published.slice(0, 2).map(([, id]) => id), complete.lookedUp.slice(0, 2).map(([, , id]) => id));
    assert.deepEqual(await readFile(path.join(root, 'aliases', firstId)), firstBinding);
  });

  test('旧账已扣费但没有可靠的镜头记录：不补写记录、不同槽或不花新额度', async t => {
    const { root, run } = await isolated(t);
    const result = await run('legacy');
    assert.equal(result.failure.code, 'IMAGE_SLOT_LEGACY_HOLD');
    assert.deepEqual(result.requests, []);
    assert.equal(result.used.imageHttp, 1);
    await assert.rejects(readFile(fixtureFile(root)), { code: 'ENOENT' });
  });
  test('a genuinely rejected closeup requiring three reviews does not issue a replacement when only two remain, including after restart',async t=>{
    const {root,run}=await isolated(t);
    const rejected=await run('near-needs-three');
    assert.equal(rejected.failure.code,'SCENE_IMAGES_INCOMPLETE');
    assert.deepEqual(rejected.used,{textCalls:0,textHttp:0,imageHttp:3,visionHttp:2});
    assert.equal((await snapshot(root)).slots[2].minimumReview,3);
    const before=await readFile(fixtureLedger(root));
    const resumed=await run('complete');
    assert.deepEqual(resumed.failure,{code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET',stage:'before-replacement-generation',required:3,remaining:2});
    assert.deepEqual(resumed.requests,[]);assert.deepEqual(resumed.joint,[]);
    assert.deepEqual(resumed.used,rejected.used);assert.deepEqual(await readFile(fixtureLedger(root)),before);
  });
  test('a rejected wide shot cannot consume another generation before accounting for its three mandatory reviews',async t=>{
    const {root,run}=await isolated(t);
    const first=await run('wide-missing-core');
    assert.equal(first.failure.code,'SCENE_IMAGES_INCOMPLETE');
    const before=await readFile(fixtureLedger(root));
    const next=await run('complete');assert.deepEqual(next.requests,[]);
    assert.deepEqual(next.failure,{code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET',stage:'before-replacement-generation',required:3,remaining:2});
    assert.deepEqual(next.used,first.used);assert.deepEqual(await readFile(fixtureLedger(root)),before);
  });
  test('replacing wide plus near needs four distinct checks even when either slot alone could fit the remaining three',async t=>{
    const {root,run}=await isolated(t);
    const first=await run('wide-and-near');const before=await readFile(fixtureLedger(root));
    assert.equal(first.failure.code,'SCENE_IMAGES_INCOMPLETE');
    const next=await run('complete');
    assert.deepEqual(next.failure,{code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET',stage:'before-replacement-generation',required:4,remaining:3});
    assert.deepEqual(next.requests,[]);assert.deepEqual(next.used,first.used);assert.deepEqual(await readFile(fixtureLedger(root)),before);
  });
}
