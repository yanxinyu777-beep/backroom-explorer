// Offline, immutable real-case replay. No model/source calls, no operation
// allowance, no alternate writer and no mutation of a player save.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { findUnsupportedSceneAssertions } from '../server/narrative/physical-grounding.js';
import { findViewpointEvidenceIssues } from '../server/narrative/viewpoint-evidence.js';
import { findNarrativeActionViolations } from '../server/narrative/action-authority.js';
import { validateSimplifiedSceneQuality } from '../server/narrative/simplified-quality.js';
import { createNarrativeProgressReviewPlan, decodeNarrativeProgressReview } from '../server/narrative/narrative-progress-review.js';
import { runSourceReviewedDraft } from '../server/narrative/source-reviewed-draft.js';
import { SCENE_TEXT_CONTRACT_VERSION } from '../src/content-contract.js';
import { projectLegacyRelationForFixture } from '../test/fixtures/review-protocol-fixture.js';

assert.deepEqual(process.argv.slice(2), [], 'FIXED_OFFLINE_REPLAY_ONLY');
const directory = 'artifacts/text-validation/progress-source-v25-20261017';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const protectedPaths = ['.cache/generation-ledger.json', ...['once.json', 'result.json', 'best-narrative.txt',
  '06-model_response.json', 'failure-evidence-v1/manifest.json'].map(name => `${directory}/${name}`)];
const before = await Promise.all(protectedPaths.map(async path => ({ path, sha256: sha(await readFile(path)) })));
const card = JSON.parse(await readFile(`${directory}/01-scene_card.json`, 'utf8')).sceneCard;
const body = (await readFile(`${directory}/best-narrative.txt`, 'utf8')).trim();
const response = JSON.parse(await readFile(`${directory}/06-model_response.json`, 'utf8')).response;
// Offline migration exercise only, NOT a new real model response. Runtime
// The paragraph-head projection has no power to certify semantic accuracy;
// runtime requires exact T addresses and never imports the fixture adapter.
const sourcePlan = createNarrativeProgressReviewPlan(card, body);
const projected = { issues: response.issues.map(issue => projectLegacyRelationForFixture(sourcePlan, issue)) };
const decoded = decodeNarrativeProgressReview(sourcePlan, projected);
assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues.length, 2);
const checks = [];
const check = (id, okay) => { assert.equal(Boolean(okay), true, id); checks.push({ id, passed: true }); };
const physical = text => findUnsupportedSceneAssertions(text, card);
const action = text => findNarrativeActionViolations(text, card.narrativeActionAuthority);
check('contrast-is-not-current-door', !physical('不是那种刺骨的冷，是空调房里闷久了、一推开门就被薄凉气包住的清爽。').some(issue => /门/u.test(issue.identity)));
check('postfix-negative-is-not-positive-water', !physical('台面干净，一点水渍都没有，贴着墙面的缝隙里同样洁净。').some(issue => /水迹|接缝缺失/u.test(issue.identity)));
check('modal-touch-is-not-completed-sensation', !findViewpointEvidenceIssues('瓷砖上覆着薄水雾，摸上去应该是滑的。', card).length);
check('neutral-hand-is-not-prior-contact', !action('指尖悬在半空。').length);
check('relative-clause-is-not-player-posture', !action('贴着墙面的缝隙里同样洁净。').length);
check('film-retains-source-wall-carrier', !physical('水雾静静贴在墙面。').some(issue => /水迹|水雾/u.test(issue.identity)));
check('actual-door-is-still-unsupported', physical('眼前有一扇门。').some(issue => /门/u.test(issue.identity)));
check('wall-film-does-not-authorize-basin-film', physical('台面边缘都覆着一层水雾。').some(issue => /表面|载体/u.test(issue.identity)));
check('actual-approach-is-still-relocation', action('我靠近洗手台。').some(issue => issue.code === 'unauthorized_relocation'));
check('actual-feeling-is-still-tactile', findViewpointEvidenceIssues('瓷砖摸上去很滑。', card).length > 0);
const quality = validateSimplifiedSceneQuality({ narrative: body, situation: '我已经站稳。墙面仍在眼前。房间尚未改变。' },
  { sceneCard: card, actionText: card.action });
assert.equal(quality.valid, false);
assert.ok(quality.errors.some(issue => issue.code === 'narrative_under_literary_floor'));

// Dry protocol simulation only. Feed the retained diagnosis, capture the
// ORIGINAL complete defects at the repair boundary, return NO new prose.
// No creative-model or HTTP counter is actually charged or reopened.
let simulatedSlots = 1; let handedOff = null;
const replay = await runSourceReviewedDraft({ card, scene: { narrative: body }, inspection: { passed: false, qualityResult: quality },
  remainingCalls: () => 4 - simulatedSlots,
  request: async () => { simulatedSlots++; return projected; },
  repair: async input => { simulatedSlots++; handedOff = input;
    return { scene: input.scene, inspection: input.inspection }; } });
assert.equal(simulatedSlots, 3); assert.equal(replay.diagnostic.status, 'repair_no_change');
assert.equal(handedOff.scene.narrative, body); assert.equal(handedOff.issues.length, 2);
assert.ok(handedOff.inspection.qualityResult.errors.some(issue => issue.code === 'unsupported_scene_assertion'));
assert.equal(replay.inspection.passed, false); assert.equal(replay.receipt.reviewCompleted, false);
for (const item of before) assert.equal(sha(await readFile(item.path)), item.sha256, item.path);
const report = { at: new Date().toISOString(), type: 'retained-v25-expression-offline-replay-v3-explicit-sentence-head-fixture',
  implementationTextContract: SCENE_TEXT_CONTRACT_VERSION, retainedRuntimeContract: 25,
  retainedParagraphIdsBind: decoded.protocolValid, offlineEnvelopeProjectionOnly: true, locatedReviewIssues: decoded.issues.length,
  checks, currentFullDraftQuality: quality, fullDraftStillRejected: true,
  protocolSimulation: { projectedRetainedIdsOnly: true, repairBoundaryReached: true,
    originalDraftAndDefectsPreserved: true, noNewProse: true, simulatedSlots,
    finalReviewCompleted: false, publicationReady: false },
  modelHttp: 0, sourceHttp: 0, protectedFilesUnchanged: true,
  literaryAcceptance: false, completeGameAcceptance: false, actualClosedOperationRemainsClosed: true };
const output = `artifacts/text-validation/${report.at.replace(/[:.]/gu, '-')}-retained-expression-replay.json`;
await writeFile(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, checks: checks.length, retainedParagraphIdsBind: true, offlineEnvelopeProjectionOnly: true,
  modelHttp: 0, sourceHttp: 0, fullDraftStillRejected: true, protectedFilesUnchanged: true }));
