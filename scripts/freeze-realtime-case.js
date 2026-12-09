// Offline, append-only evidence for a fixed closed diagnostic. No request or
// budget mutation; preserve the implementation before changing its behavior.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';

const cases = { 'sentence-ids-v32-20261022': 32, 'initial-joint-v33-20261022': 33,
  'writing-authority-v34-20261023': 34, 'control-data-v35-20261024': 35,
  'explicit-observe-v36-20261024': 36, 'unified-findings-v37-20261024': 37,
  'grounded-voice-v38-20261026': 38, 'bound-materials-v39-20261026': 39,
  'reviewed-four-drafts-v40-20261026': 40 };
const expectedCalls = caseId => ['writing-authority-v34-20261023', 'control-data-v35-20261024',
  'explicit-observe-v36-20261024'].includes(caseId) ? 3 : 4;
const args = process.argv.slice(2);
assert.equal(args.length, 1);
assert.ok(args[0].startsWith('--case='));
const caseId = args[0].slice('--case='.length);
assert.ok(Object.hasOwn(cases, caseId));
const directory = `artifacts/text-validation/${caseId}`;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const raw = await readFile(`${directory}/result.json`);
const result = JSON.parse(raw);
assert.equal(result.caseId, caseId);
assert.equal(result.textContractVersion, cases[caseId]);
const flexibleCallsCase = ['unified-findings-v37-20261024', 'grounded-voice-v38-20261026',
  'bound-materials-v39-20261026', 'reviewed-four-drafts-v40-20261026'].includes(caseId);
const prospectiveFourDrafts = caseId === 'reviewed-four-drafts-v40-20261026';
if (flexibleCallsCase) {
  assert.equal(typeof result.machinePassed, 'boolean');
  assert.equal(result.literaryAcceptance, false, 'machine pass is never a human literary verdict');
  assert.ok(Number.isInteger(result.budget.used.textCalls) && result.budget.used.textCalls >= 1 && result.budget.used.textCalls <= (prospectiveFourDrafts ? 8 : 4));
  assert.ok(Number.isInteger(result.budget.used.textHttp) && result.budget.used.textHttp >= result.budget.used.textCalls
    && result.budget.used.textHttp <= (prospectiveFourDrafts ? 10 : 6));
  if (prospectiveFourDrafts) {
    assert.equal(result.budget.profile, 'reviewed-four-drafts-v1');
    assert.equal(result.budget.limits.maxProseDrafts, 4);
    assert.equal(result.budget.limits.textMs, 270000);
    assert.equal(result.budget.limits.totalMs, 420000);
  }
} else {
  assert.equal(result.machinePassed, false);
  assert.equal(result.budget.used.textCalls, expectedCalls(caseId));
  assert.equal(result.budget.used.textHttp, expectedCalls(caseId));
}
const output = `${directory}/${result.machinePassed ? 'verification-evidence-v1' : 'failure-evidence-v1'}`;
assert.equal(result.budget.used.imageHttp, 0);
assert.equal(result.budget.used.visionHttp, 0);
assert.equal(result.implementationUnchanged, true);
assert.equal(result.closedPriorCaseUnchanged, true);
assert.equal(await readFile(`${directory}/best-narrative.txt`, 'utf8'), result.bestNarrative);
const implementation = await Promise.all(result.implementationFiles.map(async item => {
  assert.match(item.path, /^(?:server|src|scripts)\/[\w./-]+\.js$/u);
  assert.ok(!item.path.split('/').includes('..'));
  const bytes = await readFile(item.path);
  assert.equal(sha(bytes), item.sha256, item.path);
  return { ...item, bytes };
}));
// The v40 runner's original fingerprint omitted this newly introduced base
// dependency. Do not rewrite its result/fingerprint or pretend it was listed.
// Its SHA was independently measured before the live call and after closure;
// retain that exact dependency as an explicit supplemental evidence record.
const supplementalDependencies = prospectiveFourDrafts ? [{
  path: 'server/source-unit-conditions.js',
  sha256: 'feb07ad688f7bd908f598b0720fe6f8d98bfa5652200697cc3de69c53e9416b6',
  provenance: 'independent-root-pre-request-and-post-closure-sha-check-not-in-original-runtime-fingerprint',
}] : [];
const supplementalImplementation = await Promise.all(supplementalDependencies.map(async item => {
  const bytes = await readFile(item.path); assert.equal(sha(bytes), item.sha256, item.path);
  return { ...item, bytes };
}));
const level = await primarySourceArchive.get(result.levelSlug);
assert.equal(primarySourceContentHash(level), result.primarySourceHash);
await mkdir(output, { recursive: false });
const preserved = [];
const retain = async (name, bytes) => {
  const target = `${output}/${name}`;
  await mkdir(target.slice(0, target.lastIndexOf('/')), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
  preserved.push({ path: name, sha256: sha(bytes) });
};
for (const item of implementation) await retain(`implementation/${item.path}`, item.bytes);
for (const item of supplementalImplementation) await retain(`supplemental-implementation/${item.path}`, item.bytes);
if (supplementalDependencies.length) await retain('supplemental-implementation-provenance.json',
  Buffer.from(JSON.stringify(supplementalDependencies, null, 2)));
for (const name of (await readdir(directory)).filter(name => /\.(?:json|txt)$/u.test(name)).sort()) {
  await retain(`runtime/${name}`, await readFile(`${directory}/${name}`));
}
await retain('primary-source.json', Buffer.from(JSON.stringify(level, null, 2)));
const findings = ['writing-authority-v34-20261023', 'control-data-v35-20261024', 'explicit-observe-v36-20261024',
  'unified-findings-v37-20261024', 'grounded-voice-v38-20261026', 'bound-materials-v39-20261026',
  'reviewed-four-drafts-v40-20261026'].includes(caseId)
  ? JSON.parse(await readFile(`${directory}/manual-findings.json`, 'utf8'))
  : caseId === 'sentence-ids-v32-20261022' ? [
  { id: 'repetition-not-caught', kind: 'literary', note: 'Progress critic returned empty issues while food/cleanliness and standing still recur; final 816-Han body remains a report, not accepted prose.' },
  { id: 'instruction-leak-is-not-life-memory', kind: 'prompt', quote: '想起这一轮不取用随身物品', note: 'Writer copied an operational restriction into the character voice. A memory-scope error is not a helpful diagnosis for this meta instruction.' },
  { id: 'same-wall-and-capability-context', kind: 'false-positive', quote: '墙面的水雾也没有散去', note: 'Review actual sourced wall film, moist appearance in the same sentence, and generic cleaning capability; do not promote these to new droplets or dust present in the room.' },
  { id: 'absolute-shortage-and-carrier-transfer', kind: 'true-error', quote: '没有别的补给', note: 'Scarce food is not universal absence; basin cleanliness cannot borrow a condition only established for smooth wall tiles. Keep these errors rejected.' },
  { id: 'cold-contact-direction', kind: 'true-error', quote: '凉意顺着脚底慢慢往上爬', note: 'A cool room does not establish cold conducted from a floor. Keep contact/conduction separate from ambient sensation.' },
  { id: 'invalid-final-contradiction', kind: 'review-false-positive', note: 'Limited turning and a wall within arm reach are not contradictory. The real source problem is inferring either geometric measurement from area alone.' },
  { id: 'diagnosis-too-late', kind: 'pipeline', note: 'Final source/action/grammar findings arrive after the only repair slot. Retain complete final binding but make initial repair feedback useful earlier, without adding calls.' },
] : [
  { id: 'initial-diagnosis-now-reaches-repair', kind: 'protocol-improvement', note: 'The new combined diagnosis retained actual source/action findings and paragraph relations before the repair. This does not prove their correctness or prose improvement.' },
  { id: 'optional-fact-treated-as-required', kind: 'review-false-positive', evidence: '07-initial_draft_review.json', quote: '缺失给定来源的范围事实', note: 'Calling a small room small does not become false because an optional 11-square-metre measurement is omitted. Diagnosis must distinguish selection from lost qualifiers of an actually asserted proposition.' },
  { id: 'exception-not-a-grammatical-contradiction', kind: 'review-false-positive', note: 'Except-food-versus-other-supplies is not a logical contradiction by itself. The actual source issue is asserting all other supplies exist; retain that real scope error, not a false grammar explanation.' },
  { id: 'unsettled-actions-in-initial-draft', kind: 'writer-failure', evidence: '03-model_response.json', note: 'The compact operation block did not keep this initial draft inside observation: approaching, touching, picking up and running water were invented. One sample does not prove the prompt alone caused this, but it clearly did not solve it.' },
  { id: 'repair-keeps-canonical-errors', kind: 'true-error', quote: '洗得发亮的物件都浸在这层湿润里', note: 'Wall film was spread to other fixtures; broad cleanliness, water purity, missing seams/exits and film flowing remain unsupported. No image requests were spent on this rejected story.' },
  { id: 'repaired-voice-still-not-novel', kind: 'literary', note: 'The repaired 691-Han text repeats standing, not acting and reassurance, then chooses washing as the next action. It is not accepted literary/gameplay prose despite valid four-call machinery.' },
  { id: 'no-repeat-allowance', kind: 'budget', note: 'All four text calls are closed. No fifth call, image generation, source download or player-state write is authorized by this failed diagnostic.' },
];
await retain('findings.json', Buffer.from(JSON.stringify(findings, null, 2)));
await writeFile(`${output}/manifest.json`, JSON.stringify({ caseId, closed: true,
  textContractVersion: cases[caseId], implementationFingerprint: result.implementationFingerprint,
  primarySourceHash: result.primarySourceHash, han: result.han, modelHttp: result.budget.used.textHttp,
  newlyRequestedModelHttp: 0, sourceHttp: 0, playerWrites: 0,
  literaryAcceptance: false, completedAt: result.completedAt, preserved }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, files: preserved.length, modelHttp: 0, sourceHttp: 0, closed: true }));
