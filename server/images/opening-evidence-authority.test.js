import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPixelObservationStore } from './pixel-observation-store.js';
import { createPixelObservationAmendmentStore } from './pixel-observation-amendments.js';
import { observeSingleOpenings, parseSingleOpeningObservation, LEGACY_SINGLE_OPENING_VERSION,
  SINGLE_OPENING_VERSION } from './single-opening-observation.js';
import { inspectPixelPresenceAmendments, reviewSceneImageSet, VISUAL_REVIEW_MODEL, VISUAL_REVIEW_VERSION,
  PIXEL_OBSERVATION_VERSION, reviewPixelGroundedSceneImageSet, reviewSourceItineraryImageSet } from './scene-visual-review.js';
import { checkImageQuality } from './quality-filter.js';
import { verifyImageCandidates, reviewVerifiedSceneImageSet } from './verified-candidates.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fixture = async () => {
  const buffer = await readFile(new URL('../../test/fixtures/ambiguous-opening-original-v1.img', import.meta.url));
  const report = JSON.parse(await readFile(new URL('../../test/fixtures/ambiguous-opening-receipt-v1.json', import.meta.url), 'utf8'));
  assert.equal(hash(buffer), report.assetHash);
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-authority-observation-')) });
  const amendmentStore = createPixelObservationAmendmentStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'opening-authority-facts-')) });
  await observationStore.record({ buffers: [buffer], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION }, report.retainedObservation);
  return { buffer, report, observationStore, amendmentStore, finalText: '封闭白瓷砖卫生间，浴缸与洗手台。' };
};

test('fixed actual ambiguous original retains model claim and raw certainty, but is pending rather than a confirmed window or approval', async () => {
  const sample = await fixture();
  for (const evidence of ['封闭的白瓷砖卫生间，浴缸和洗手台。', '带窗户的白瓷砖卫生间，浴缸和洗手台。']) {
    const checked = await inspectPixelPresenceAmendments([sample.buffer], evidence, sample);
    assert.equal(checked.valid, false); assert.equal(checked.pendingPresenceReview, true);
    assert.equal(checked.incompletePixelReview, true); assert.equal(checked.grantsQualityApproval, false);
    assert.equal(checked.images[0].uncertain, true);
    assert.match(checked.images[0].issues.join('；'), /待复核/u);
    assert.doesNotMatch(checked.images[0].issues.join('；'), /观测到无依据窗户/u);
    assert.deepEqual(checked.images[0].presenceEvidence.independent, []);
    assert.deepEqual(checked.images[0].presenceEvidence.model.claims.map(({ object, position, independentFact }) =>
      ({ object, position, independentFact })), [{ object: 'window', position: '后墙', independentFact: false }]);
    assert.equal(checked.images[0].presenceEvidence.model.reportedUncertain, false);
  }
  assert.deepEqual(await sample.observationStore.read({ buffers: [sample.buffer], labels: [], model: VISUAL_REVIEW_MODEL,
    version: LEGACY_SINGLE_OPENING_VERSION }), sample.report.retainedObservation);
  assert.equal(hash(sample.buffer), sample.report.assetHash);
});

test('raw legacy position response cannot authorize any image or demand a new provider request during closed offline use', async () => {
  const sample = await fixture(); let requests = 0;
  const observation = await observeSingleOpenings(sample.buffer, { model: VISUAL_REVIEW_MODEL,
    observationStore: sample.observationStore, request: () => { requests++; assert.fail('Offline evidence cannot reopen a request'); } });
  assert.equal(observation.pendingPresenceReview, true); assert.equal(observation.grantsQualityApproval, false);
  const checked = await reviewSceneImageSet([sample.buffer], { evidence: '封闭白墙卫生间',
    amendmentStore: sample.amendmentStore, observationStore: sample.observationStore,
    fetchImpl: () => { requests++; assert.fail('Pending evidence cannot be silently approved or charged again'); } });
  assert.equal(checked.valid, false); assert.equal(checked.pendingPresenceReview, true); assert.equal(requests, 0);
});

test('fixed actual independently seen window and blinds remain a conclusive source veto even with a weak machine receipt', async () => {
  const sample = await fixture();
  const buffer = await readFile(new URL('../../test/fixtures/window-presence-original-v1.img', import.meta.url));
  const fact = JSON.parse(await readFile(new URL('../../test/fixtures/window-presence-original-v1.json', import.meta.url), 'utf8'));
  assert.equal(hash(buffer), fact.assetHash);
  await sample.amendmentStore.record({ buffer, ...fact });
  await sample.observationStore.record({ buffers: [buffer], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION },
    { ...sample.report.retainedObservation, assetHash: fact.assetHash, windows: ['左墙上方'] });
  const conflict = await inspectPixelPresenceAmendments([buffer], '封闭白瓷砖卫生间', sample);
  assert.equal(conflict.valid, false); assert.equal(conflict.pendingPresenceReview, false);
  assert.equal(conflict.images[0].uncertain, false); assert.match(conflict.images[0].issues.join('；'), /无依据窗户/u);
  assert.equal(conflict.images[0].presenceEvidence.independent[0].id, fact.id);
  const authorized = await inspectPixelPresenceAmendments([buffer], '带窗户和百叶帘的卫生间', sample);
  assert.equal(authorized.valid, true); assert.equal(authorized.pendingPresenceReview, false);
  assert.equal(authorized.grantsQualityApproval, false);
});

test('frozen actual f0f framed window stays source-inconsistent without promoting its malformed short machine answer', async () => {
  const sample = await fixture();
  const buffer = await readFile(new URL('../../test/fixtures/window-presence-f0f-original-v1.img', import.meta.url));
  const fact = JSON.parse(await readFile(new URL('../../test/fixtures/window-presence-f0f-original-v1.json', import.meta.url), 'utf8'));
  assert.equal(hash(buffer), fact.assetHash);
  await sample.amendmentStore.record({ buffer, ...fact });
  const checked = await inspectPixelPresenceAmendments([buffer], '封闭的白瓷砖卫生间，洗手台与浴缸，灯光。', sample);
  assert.equal(checked.valid, false); assert.equal(checked.knownSourceConflict, true);
  assert.equal(checked.pendingPresenceReview, false); assert.equal(checked.images[0].uncertain, false);
  assert.match(checked.images[0].issues.join('；'), /无依据窗户/u);
  assert.equal(checked.images[0].presenceEvidence.model, null);
  assert.equal(checked.grantsQualityApproval, false);
});

test('simple visible-cue protocol preserves machine provenance; uncertainty and unsupported positions never become independent facts', () => {
  const checked = parseSingleOpeningObservation(JSON.stringify({ windows: [{ position: '左墙', present: true,
    visible: '矩形窗框内有多条平行百叶横条' }], mirrors: [], uncertain: false }));
  assert.equal(checked.pendingPresenceReview, false); assert.match(checked.authorityObserved, /百叶/u);
  assert.equal(checked.presenceClaims[0].source, 'vision-model-original-pixels');
  assert.equal(checked.presenceClaims[0].independentFact, false);
  assert.equal(checked.grantsQualityApproval, false);
  for (const visible of ['', '窗户', '可能是玻璃窗框，形态看不清']) {
    const pending = parseSingleOpeningObservation(JSON.stringify({ windows: [{ position: '后墙', present: true, visible }], mirrors: [], uncertain: false }));
    assert.equal(pending.pendingPresenceReview, true); assert.equal(pending.authorityObserved, '');
  }
  assert.equal(parseSingleOpeningObservation(JSON.stringify({ windows: [{ position: '左墙', present: true,
    visible: '窗框和百叶横条清晰可见' }], mirrors: [], uncertain: true })).pendingPresenceReview, true);
  assert.notEqual(SINGLE_OPENING_VERSION, LEGACY_SINGLE_OPENING_VERSION);
});

test('closed original budget retains ambiguous pixels as pending without OCR, candidate discard, a new scan or an old optimistic approval', async () => {
  const sample = await fixture(); const budget = new GenerationBudget(); budget.used.visionHttp = budget.limits.visionHttp;
  const presenceInspector = (buffers, evidence) => inspectPixelPresenceAmendments(buffers, evidence, sample);
  const options = { visualSpec: { evidenceText: '封闭白瓷砖卫生间', semanticContract: { evidencePresent: true } },
    semanticReview: 'joint', presenceInspector,
    textDetector: () => assert.fail('Pending identity cannot restart OCR'),
    personDetector: () => assert.fail('Pending identity cannot restart slow inference') };
  await assert.rejects(withGenerationBudget(budget, () => checkImageQuality(sample.buffer, options)),
    { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING', pendingPresenceReview: true, retryable: false });
  await assert.rejects(withGenerationBudget(budget, () => verifyImageCandidates([{ id: 'retained-pixels' }], {
    visualSpecs: [options.visualSpec], loadAsset: async () => ({ buffer: sample.buffer }),
    qualityCheck: (buffer) => checkImageQuality(buffer, options),
    onRejected: () => assert.fail('Pending evidence must not discard the image or ask for a replacement') })),
  { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING' });
  const buffers = [sample.buffer, Buffer.from('second-synthetic-protocol'), Buffer.from('third-synthetic-protocol')];
  const images = buffers.map((_, index) => ({ id: index, qualityVerified: true }));
  await assert.rejects(withGenerationBudget(budget, () => reviewVerifiedSceneImageSet(images, { ...sample,
    evidence: '封闭白瓷砖卫生间', loadAsset: async ({ id }) => ({ buffer: buffers[id] }),
    fetchImpl: () => assert.fail('Closed budget cannot acquire another free request'),
    reviewStore: { retain: () => assert.fail('Old naked approval must not bypass unresolved pixels') } })),
  { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING' });
  assert.equal(budget.used.visionHttp, 4); assert.equal(budget.requests.length, 0);
  assert.equal(hash(sample.buffer), sample.report.assetHash);
});

test('an expired original deadline with unused HTTP allowance still cannot reopen pending presence review', async () => {
  const sample = await fixture(); const budget = new GenerationBudget();
  budget.startedAt -= budget.limits.totalMs + 1000;
  await assert.rejects(withGenerationBudget(budget, () => checkImageQuality(sample.buffer, { semanticReview: 'joint',
    visualSpec: { evidenceText: '封闭白瓷砖卫生间' },
    presenceInspector: (buffers, evidence) => inspectPixelPresenceAmendments(buffers, evidence, sample),
    textDetector: () => assert.fail('Unused HTTP counts do not reopen an expired action') })),
  { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING' });
  assert.equal(budget.used.visionHttp, 0); assert.deepEqual(budget.requests, []);
});

test('active original budget uses its opening stage to supplement a legacy claim, then requires physical, three-frame and full-source stages within four calls', async () => {
  // Synthetic protocol fixtures prove request ownership and evidence flow,
  // never a real picture's visual quality or a recovered player save.
  const sample = await fixture();
  const buffers = [0, 1, 2].map((index) => Buffer.from(`opening-authority-protocol-${crypto.randomUUID()}-${index}`));
  const legacy = { ...sample.report.retainedObservation, assetHash: hash(buffers[0]), windows: ['左墙'] };
  await sample.observationStore.record({ buffers: [buffers[0]], labels: [], model: VISUAL_REVIEW_MODEL,
    version: LEGACY_SINGLE_OPENING_VERSION }, legacy);
  const evidence = '卫生间白瓷砖、白光，左墙窗户有百叶帘；洗手台与浴缸。';
  const shots = ['', '瓷砖', '洗手台'];
  const images = buffers.map((_, index) => ({ id: index, qualityVerified: true, visualFocus: shots[index] }));
  const pixels = { images: [
    { index: 0, observed: '浴室全景，有洗手台和浴缸；左墙有窗框与平行百叶横条；白瓷砖和白光。', framing: 'wide', issues: [], uncertain: false },
    { index: 1, observed: '白瓷砖和拼缝表面细节，白光。', framing: 'detail', issues: [], uncertain: false },
    { index: 2, observed: '洗手台和金属水龙头近景，背景白瓷砖和白光。', framing: 'closeup', issues: [], uncertain: false },
  ], setIssues: [] };
  const old = { valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION,
    images: pixels.images, setIssues: [], pixelObservation: { version: 'pixel-first-v5-single-frame-openings' } };
  const oldBytes = JSON.stringify(old); const bodies = [];
  const budget = new GenerationBudget();
  const previousKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-fixture-no-live-provider';
  try {
    const checked = await withGenerationBudget(budget, () => reviewVerifiedSceneImageSet(images, { ...sample, evidence, finalText: evidence,
      loadAsset: async ({ id }) => ({ buffer: buffers[id] }), cooldown: { ready: async () => {}, defer: () => 0 },
      reviewStore: { retain: async () => ({ id: 'synthetic-protocol-job' }), readResult: async () => structuredClone(old),
        readProtocolFailure: async () => null, recordResult: () => assert.fail('Do not overwrite the old approval or pretend it was independent') },
      fetchImpl: async (_, options) => {
        const body = JSON.parse(options.body); bodies.push(body);
        const content = bodies.length === 1 ? { windows: [{ position: '左墙', present: true,
          visible: '矩形窗框内有清楚的平行百叶横条' }], mirrors: [], uncertain: false }
          : bodies.length === 2 ? { observed: pixels.images[2].observed, framing: 'closeup', issues: [], uncertain: false }
            : pixels;
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }) };
      } }));
    assert.equal(checked.valid, true); assert.equal(bodies.length, 4); assert.equal(budget.used.visionHttp, 4);
    assert.match(JSON.stringify(bodies[0]), /实际可见.*形态/u); assert.match(JSON.stringify(bodies[1]), /不输出images数组/u);
    assert.equal(bodies[2].messages[1].content.filter((item) => item.type === 'image_url').length, 3);
    assert.match(JSON.stringify(bodies[3]), /唯一场景材料/u);
    assert.equal(JSON.stringify(old), oldBytes);
    assert.deepEqual(await sample.observationStore.read({ buffers: [buffers[0]], labels: [], model: VISUAL_REVIEW_MODEL,
      version: LEGACY_SINGLE_OPENING_VERSION }), legacy);
    const current = await sample.observationStore.read({ buffers: [buffers[0]], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION });
    assert.equal(current.presenceClaims[0].independentFact, false); assert.equal(current.grantsQualityApproval, false);
    assert.match(PIXEL_OBSERVATION_VERSION, /v6/u);
  } finally { if (previousKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previousKey; }
});

test('a new empty model answer does not erase a frozen positive location claim or consume a fifth request', async () => {
  const sample = await fixture(); let requests = 0;
  const result = await observeSingleOpenings(sample.buffer, { model: VISUAL_REVIEW_MODEL, observationStore: sample.observationStore,
    allowPendingReinspection: true, request: async () => { requests++; return { choices: [{ message: {
      content: '{"windows":[],"mirrors":[],"uncertain":false}' }, finish_reason: 'stop' }] }; } });
  assert.equal(result.pendingPresenceReview, true); assert.equal(requests, 1);
  assert.deepEqual(result.presenceClaims.map((claim) => claim.position), ['后墙']);
  await observeSingleOpenings(sample.buffer, { model: VISUAL_REVIEW_MODEL, observationStore: sample.observationStore,
    allowPendingReinspection: true, request: () => assert.fail('Current pending response cannot be mechanically rerolled') });
  assert.deepEqual(await sample.observationStore.read({ buffers: [sample.buffer], labels: [], model: VISUAL_REVIEW_MODEL,
    version: LEGACY_SINGLE_OPENING_VERSION }), sample.report.retainedObservation);
});

test('conflicting bilingual presence or visible-feature aliases cannot become stronger evidence', () => {
  for (const extra of [{ '位置': '右墙' }, { '存在': false }, { '可见特征': '未見窗框，只有灯' }]) {
    assert.throws(() => parseSingleOpeningObservation(JSON.stringify({ windows: [{ position: '左墙', present: true,
      visible: '矩形窗框和玻璃区域清晰可见', ...extra }], mirrors: [], uncertain: false })),
    { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'openings_conflicting_alias' });
  }
});

test('visible cues with actual model uncertainty remain pending, not a conclusive source conflict', async () => {
  const sample = await fixture(); const rawFinal = JSON.stringify({ windows: [{ position: '后墙', present: true,
    visible: '矩形窗框和玻璃区域边缘可以辨认' }], mirrors: [], uncertain: true });
  await sample.observationStore.record({ buffers: [sample.buffer], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION },
    { version: SINGLE_OPENING_VERSION, model: VISUAL_REVIEW_MODEL, assetHash: sample.report.assetHash,
      rawFinal, ...parseSingleOpeningObservation(rawFinal) });
  const checked = await inspectPixelPresenceAmendments([sample.buffer], '封闭白瓷砖卫生间', sample);
  assert.equal(checked.valid, false); assert.equal(checked.knownSourceConflict, false);
  assert.equal(checked.pendingPresenceReview, true); assert.equal(checked.images[0].uncertain, true);
  assert.doesNotMatch(checked.images[0].issues.join('；'), /观测到无依据窗户/u);
});

test('a separate wall cannot borrow an independent window fact or a newer machine visible-cue observation', async () => {
  const sample = await fixture();
  await sample.amendmentStore.record({ buffer: sample.buffer, object: 'window', observed: '左墙上方有明确窗框和百叶帘。',
    inspector: 'synthetic-fact-protocol-not-actual-acceptance', evidenceRef: 'test/fixtures/authority-protocol.json' });
  const initial = await inspectPixelPresenceAmendments([sample.buffer], '窗户支持的白瓷砖卫生间', sample);
  assert.equal(initial.pendingPresenceReview, true);
  const current = await observeSingleOpenings(sample.buffer, { model: VISUAL_REVIEW_MODEL, observationStore: sample.observationStore,
    allowPendingReinspection: true, request: async () => ({ choices: [{ message: { content: JSON.stringify({
      windows: [{ position: '左墙上方', present: true, visible: '可见矩形窗框和横向百叶帘条' }], mirrors: [], uncertain: false }) }, finish_reason: 'stop' }] }) });
  assert.equal(current.pendingPresenceReview, true);
  assert.ok(current.presenceClaims.some((claim) => claim.position === '后墙' && claim.evidenceState === 'location-only'));
});

test('a legacy wide moved into a different slot cannot be forgotten; its known five-stage shortage holds before first HTTP', async () => {
  const sample = await fixture(); const buffers = [0, 1, 2].map((index) => Buffer.from(`opening-regroup-${crypto.randomUUID()}-${index}`));
  await sample.observationStore.record({ buffers: [buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION },
    { ...sample.report.retainedObservation, assetHash: hash(buffers[1]), windows: ['左墙'] });
  const budget = new GenerationBudget(); let requests = 0;
  const legacy = await sample.observationStore.read({ buffers: [buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION });
  const previousKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-regroup-fixture';
  try {
    await assert.rejects(withGenerationBudget(budget, () => reviewPixelGroundedSceneImageSet(buffers, { ...sample,
      evidence: '浴室有白瓷砖、白光、洗手台、浴缸和左墙百叶帘窗户。', cooldown: { ready: async () => {}, defer: () => 0 },
      fetchImpl: async () => {
        requests++;
        const content = requests === 1 ? { windows: [], mirrors: [], uncertain: false }
          : requests === 2 ? { windows: [{ position: '左墙', present: true, visible: '矩形窗框内可见平行百叶横条' }], mirrors: [], uncertain: false }
            : requests === 3 ? { observed: '洗手台与金属龙头近景，白瓷砖背景。', framing: 'closeup', issues: [], uncertain: false }
              : { images: [{ index: 0, observed: '洗手台和浴缸、白瓷砖浴室全景。', framing: 'wide', issues: [], uncertain: false },
                { index: 1, observed: '白瓷砖墙和百叶帘窗户。', framing: 'detail', issues: [], uncertain: false },
                { index: 2, observed: '洗手台与金属龙头近景。', framing: 'closeup', issues: [], uncertain: false }], setIssues: [] };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }) };
      } })), { code: 'IMAGE_REVIEW_HOLD_STAGE_BUDGET', requiredRequests: 5, remainingRequests: 4 });
    assert.equal(requests, 0); assert.equal(budget.used.visionHttp, 0); assert.deepEqual(budget.requests, []);
    const upgraded = await sample.observationStore.read({ buffers: [buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: SINGLE_OPENING_VERSION });
    assert.equal(upgraded, null);
    assert.deepEqual(await sample.observationStore.read({ buffers: [buffers[1]], labels: [], model: VISUAL_REVIEW_MODEL, version: LEGACY_SINGLE_OPENING_VERSION }), legacy);
  } finally { if (previousKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previousKey; }
});

test('three itinerary pending originals can earn machine visible cues and then full node/route review inside the same four-call budget', async () => {
  const sample = await fixture(); const buffers = [0, 1, 2].map((index) => Buffer.from(`opening-route-${crypto.randomUUID()}-${index}`));
  for (const buffer of buffers) await sample.observationStore.record({ buffers: [buffer], labels: [], model: VISUAL_REVIEW_MODEL,
    version: LEGACY_SINGLE_OPENING_VERSION }, { ...sample.report.retainedObservation, assetHash: hash(buffer), windows: ['左墙'] });
  const texts = buffers.map((_, index) => `节点${index}房间有白瓷砖和左墙百叶帘窗户。`);
  const reviewPlan = { mode: 'source-itinerary', status: 'pending-pixel-semantic-review', sceneQualified: false,
    routeDigest: hash(Buffer.from('opening-itinerary-test')), finalTextDigest: 'a'.repeat(24),
    groups: texts.map((text, index) => ({ nodeId: `opening-node-${index}`, slots: [index], evidenceText: text,
      narrativeText: text, localFacts: [{ id: `opening-fact-${index}`, text }], coreFactIds: [`opening-fact-${index}`] })),
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true,
      transitions: [{ fromNodeId: 'opening-node-0', toNodeId: 'opening-node-1', authority: 'program-selected-compatible-layout' },
        { fromNodeId: 'opening-node-1', toNodeId: 'opening-node-2', authority: 'program-selected-compatible-layout' }] } };
  const final = { images: texts.map((text, index) => ({ index, observed: text, counts: {}, issues: [], uncertain: false,
    checks: { personAbsent: true, watermarkAbsent: true, readableTextAbsent: true, nodeMatch: true, uncertain: false },
    factChecks: [{ factId: `opening-fact-${index}`, observed: text, matched: true, uncertain: false }] })), setIssues: [],
    routeCheck: { nodeOrder: reviewPlan.groups.map((group) => group.nodeId), completedTransitions: reviewPlan.continuity.transitions.map((edge) =>
      ({ ...edge, completed: true, uncertain: false })), uncertain: false, issues: [] } };
  const budget = new GenerationBudget(); let requests = 0;
  const previousKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-itinerary-fixture';
  try {
    const checked = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet(buffers, { ...sample, reviewPlan,
      finalText: '已依次经过节点0、节点1、节点2三个房间。', cooldown: { ready: async () => {}, defer: () => 0 }, fetchImpl: async () => {
        requests++;
        const content = requests <= 3 ? { windows: [{ position: '左墙', present: true, visible: '矩形窗框与多条平行百叶横条' }], mirrors: [], uncertain: false } : final;
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }) };
      } }));
    assert.equal(checked.valid, true); assert.equal(requests, 4); assert.equal(budget.used.visionHttp, 4);
  } finally { if (previousKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previousKey; }
});
