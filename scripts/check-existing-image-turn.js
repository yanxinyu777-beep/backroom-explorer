// A fixed negative replay of the original C-868 incident. No new scene,
// detector/vision run, or mutation. Run under Node's read-only permissions:
// node --permission --allow-fs-read=. --allow-addons scripts/check-existing-image-turn.js
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';

const cache = new URL('../.cache/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = (code) => { throw new Error(code); };
if (process.argv.length !== 2) fail('EXISTING_IMAGE_TURN_OFFLINE_ONLY');
if (!process.permission || process.permission.has('fs.write') || process.permission.has('fs.write', fileURLToPath(cache))
  || process.permission.has('child') || process.permission.has('worker')) fail('EXISTING_IMAGE_TURN_READ_ONLY_PERMISSION_REQUIRED');

const storyId = '1dcecaabce048c078e1e5e8e22deda661c90bcc610794251d60460de356a7698';
const reviewId = '7a21dad47693575262cf40267ff86f6eb1927433670380476a62e2d460cb2a1a';
const finalTextHash = '9330d65587d1fa19838be526daa1f0ea7cc6c264464547729b2e67a73aa41b5b';
// Independent visual observations of these exact local originals. Notes are
// diagnostic evidence only, not an OCR, person detector or vision result.
const originals = [
  ['6ab19556ffa4afdcd7dc3f3f32e35bbdfe681cf3', 'eb262513706a078c0b6ec52bc33559a7ddf64e935130c5f0fdffeb364c57bed3',
    '预定全景主要是湿砖近摄，顶部仅留局部水面；没有交代窄路与开阔海面的整体布局。'],
  ['3cec39716eafece6234d58d83d5333cef4e55eea', 'b60f57f90acbe9cd5e3e3f3e23255c26b44e07d4862ab4cae6a3f61bff54386e',
    '干砖末端有直立墙面状背景，正文未给出这道竖直界面，也与另两张的开放水域不连续。'],
  ['fa7713bed1cf796684eb42430cf5110b56042641', '3de225bd958b36c586da1c800161e005c593930b0827d08ff5f8a841ce761a26',
    '鲸身是深色不透明的实形，不是正文所写的浅蓝透亮；前景大片碎石也未呈现全景对应的路形。'],
];
const paths = { story: `story-completions/${storyId}.json`, job: `image-review-jobs/${reviewId}.job.json`,
  protocol: `image-review-jobs/${reviewId}.protocol-error.json`, verdict: `image-review-jobs/${reviewId}.verdict.json`,
  ledger: 'generation-ledger.json', ledgerPending: 'generation-ledger.json.pending', memory: 'story-memory.json' };
const read = name => readFile(new URL(name, cache));
async function snapshot(names) {
  return Object.fromEntries(await Promise.all(names.map(async name => {
    try { return [name, sha(await read(name))]; }
    catch (error) { if (error.code === 'ENOENT') return [name, null]; throw error; }
  })));
}

const effects = { network: 0, writes: 0, newWork: 0, environment: 0 };
const forbidden = kind => () => { effects[kind]++; fail(`EXISTING_IMAGE_TURN_FORBIDDEN_${kind.toUpperCase()}`); };
// The Node permission model guards JS writes and child processes, not socket
// I/O. Guard application and Node transports before loading product modules.
globalThis.fetch = http.request = http.get = https.request = https.get = http2.connect
  = net.Socket.prototype.connect = tls.connect = dgram.createSocket = dns.lookup = dns.promises.lookup = forbidden('network');
process.loadEnvFile = forbidden('environment');
syncBuiltinESMExports();

const [{ buildSceneImages, buildStableGeneratedPromptSpecs, buildRetainedCameraV1Specs, imageSceneApprovalBinding, replayRetainedSceneImages },
  { buildCurrentSceneFinalText }, { retainedReviewStore }, { sceneImageApprovalStore, stableImageApprovalJson },
  { generatedOriginalStore }, { replayStoredReviewProtocol }, { GenerationBudget, normalizeGenerationLedgerEntries, withGenerationBudget },
  { hasCurrentSceneTextApproval }] = await Promise.all([
  import('../server/backrooms.js'), import('../server/images/semantic-gate.js'), import('../server/images/retained-review-store.js'),
  import('../server/images/scene-image-approval-store.js'), import('../server/images/generated-original-store.js'),
  import('../server/images/scene-visual-review.js'), import('../server/generation-budget.js'), import('../src/gameState.js'),
]);

const evidenceFiles = [...Object.values(paths), ...originals.flatMap(([id, hash]) =>
  [`source-original-assets/${hash}.img`, `generated-original-bindings-v1/${id}.json`])];
const before = await snapshot(evidenceFiles);
assert.equal(before[paths.story], '1afe928cc5bc85b35c40ba92e955adb45d400474e8e008b3173366ee599e6bb6');
assert.equal(before[paths.job], '6cfca033388a2c31134b436c501817660e3a89c1e8497deff580203b2565c1fe');
assert.equal(before[paths.protocol], 'd08b186b307b9550f1b34c3cbe9bc3d81311ced75a4fa5f82df87aad182e2362');
assert.equal(before[paths.verdict], null);

const sealedStory = JSON.parse(await read(paths.story));
const { currentLevel, currentScene, runId, turnCount, levelTurn } = sealedStory.result;
assert.equal(sealedStory.status, 'complete');
assert.equal(sealedStory.key, storyId);
assert.equal(sealedStory.kind, 'start');
assert.equal(currentLevel.slug, 'level-c-868');
assert.equal(sha(currentScene.generationOperationId), storyId);
assert.equal(currentScene.sceneImages.length, 0);
assert.equal(currentScene.textContractVersion, 51);
assert.equal(currentScene.narrative.match(/\p{Script=Han}/gu).length, 721);
assert.equal(hasCurrentSceneTextApproval(currentScene), false, 'never promote the old body to the current text contract');
const finalText = buildCurrentSceneFinalText(currentScene);
assert.equal(sha(finalText), finalTextHash);

const job = await retainedReviewStore.readJob(reviewId);
assert.equal(job.input.finalText, finalText);
assert.deepEqual(job.input.assetHashes, originals.map(([, hash]) => hash));
const images = await Promise.all((await retainedReviewStore.loadBuffers(job)).map(async (bytes, slot) => {
  const [id, hash, independentNegativeNote] = originals[slot];
  const retained = await generatedOriginalStore.read(id);
  assert.equal(sha(bytes), hash);
  assert.equal(retained.assetHash, hash);
  assert.equal(retained.meta.providerReceipt.pixelSha256, hash);
  assert.equal(retained.meta.pixelsPreserved, true);
  assert.equal(retained.meta.watermarkCropped, false);
  assert.deepEqual([retained.width, retained.height, retained.contentType], [1024, 1024, 'image/jpeg']);
  assert.equal(retained.grantsQualityApproval, false);
  return { slot, id, sha256: hash, width: retained.width, height: retained.height, independentNegativeNote };
}));

const protocol = await retainedReviewStore.readProtocolFailure(job);
assert.equal(protocol.history.length, 1);
const [reply] = protocol.history;
assert.deepEqual([reply.phase, reply.finishReason, reply.finalCharacters], ['openings_fields', 'stop', 55]);
assert.deepEqual(JSON.parse(reply.finalContent), { windows: [], mirrors: [], uncertain: [] });
assert.equal(await replayStoredReviewProtocol(protocol, await retainedReviewStore.loadBuffers(job), {
  evidence: job.input.evidence, finalText, shots: job.input.shots, generationLabels: job.input.generationLabels,
  observationStore: { read: forbidden('newWork'), record: forbidden('writes') },
}), null, 'old opening protocol is not an approval or evidence that the whole set was seen');
assert.equal(await retainedReviewStore.readResult(job), null);

// Use the exact regenerate-scene route's identity. Do not call the route,
// which could otherwise acquire the real ledger or open another operation.
const sceneDigest = sha([currentScene.narrative, currentScene.situation, currentScene.statusText, currentScene.transitionHint,
  ...(currentScene.changed ?? [])].filter(Boolean).join('|')).slice(0, 16);
const options = { ...currentScene, runId, turnCount, levelTurn, operationId: currentScene.generationOperationId, retainedSceneImages: currentScene.sceneImages,
  actionText: currentScene.actionText || currentScene.statusText || '',
  sceneKey: `${runId}:${currentLevel.slug}:${turnCount}:${levelTurn}:${sceneDigest}` };
const oldSpecs = buildRetainedCameraV1Specs(currentLevel, options);
assert.equal(oldSpecs[0].visualSpec.evidenceText, job.input.evidence);
assert.deepEqual(oldSpecs.map(spec => spec.visualSpec.focusObject), job.input.shots);
const currentSpecs=buildStableGeneratedPromptSpecs(currentLevel,options);
assert.equal(currentSpecs[0].visualSpec.semanticContract.finalTextDigest,oldSpecs[0].visualSpec.semanticContract.finalTextDigest);
assert.notEqual(currentSpecs[0].visualSpec.semanticContract.digest,oldSpecs[0].visualSpec.semanticContract.digest);
const oldBindingHash=sha(stableImageApprovalJson(imageSceneApprovalBinding(currentLevel,options,()=>oldSpecs)));
const bindingHash = sha(stableImageApprovalJson(imageSceneApprovalBinding(currentLevel, options)));
const approvalPath = `image-review-jobs/scene-bindings-v1/${bindingHash}.json`;
const oldApprovalPath = `image-review-jobs/scene-bindings-v1/${oldBindingHash}.json`;
assert.equal((await snapshot([oldApprovalPath]))[oldApprovalPath],null);
assert.equal((await snapshot([approvalPath]))[approvalPath], null);

const ledger = JSON.parse(await read(paths.ledger));
const closed = normalizeGenerationLedgerEntries(ledger.entries).find(entry => entry.key === storyId);
assert.ok(closed && Date.now() > closed.startedAt + closed.limits.totalMs);
assert.deepEqual(closed.used, { textCalls: 3, textHttp: 3, imageHttp: 4, visionHttp: 1 });
const budget = new GenerationBudget({ now: () => closed.startedAt + closed.limits.totalMs + 1,
  limits: closed.limits, profile: closed.profile, onCharge: forbidden('writes') });
budget.startedAt = closed.startedAt;
budget.used = { ...closed.used };
const preReplayBudget = budget.snapshot();
const approvalStore = { read: binding => sceneImageApprovalStore.read(binding), retain: forbidden('writes') };
const blocked = forbidden('newWork');
let replayCalls = 0;
await assert.rejects(withGenerationBudget(budget, () => buildSceneImages(currentLevel, options, {
  replayRetainedImages: (level, scene) => {
    replayCalls++;
    return replayRetainedSceneImages(level, scene, { approvalStore, loadGeneratedOriginal: blocked,
      loadSourceOriginal: blocked, reviewStore: { readJob: blocked, readResult: blocked, loadBuffers: blocked } });
  },
  sourceCandidates: blocked, verifyCandidates: blocked, ensureDetector: blocked, generateImages: blocked, completedReview: blocked,
})), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
assert.equal(replayCalls, 1);
assert.deepEqual(budget.snapshot(), preReplayBudget);
assert.deepEqual(await snapshot([...evidenceFiles, approvalPath,oldApprovalPath]), { ...before, [approvalPath]: null,[oldApprovalPath]:null });
assert.deepEqual(effects, { network: 0, writes: 0, newWork: 0, environment: 0 });

console.log(JSON.stringify({ scope: 'fixed-historical-C868-production-replay-negative-only', reviewId, finalTextHash,
  textVersion: currentScene.textContractVersion, hanCharacters: 721, currentTextApproval: false, originalImageCount: images.length,
  images, originalProtocol: 'openings_fields', finalImageApproval: false, stoppedAt: 'original-total-deadline',
  didRunNativeOrVisionReview: false, replayCalls, effects, immutableEvidenceUnchanged: true,
  originalBudgetUsed: closed.used, originalDeadlineAt: new Date(closed.startedAt + closed.limits.totalMs).toISOString() }, null, 2));
