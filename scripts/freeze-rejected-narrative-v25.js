// Fixed offline case only: preserve the failed runtime and exact implementation
// before further repairs. Never calls a model or reopens its unused allowance.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';

const args = process.argv.slice(2);
assert.ok(!args.length || args.length === 1 && ['--case=expression-scope-v26-20261017', '--case=paragraph-review-v27-20261017', '--case=entry-memory-v30-20261019', '--case=compact-repair-v31-20261019'].includes(args[0]), 'FIXED_OFFLINE_CASE_ONLY');
const compactCase = args[0] === '--case=compact-repair-v31-20261019';
const entryMemoryCase = args[0] === '--case=entry-memory-v30-20261019';
const paragraphCase = args[0] === '--case=paragraph-review-v27-20261017';
const expressionCase = args[0] === '--case=expression-scope-v26-20261017';
const caseId = compactCase ? 'compact-repair-v31-20261019' : entryMemoryCase ? 'entry-memory-v30-20261019' : paragraphCase ? 'paragraph-review-v27-20261017' : expressionCase ? 'expression-scope-v26-20261017' : 'progress-source-v25-20261017';
const directory = `artifacts/text-validation/${caseId}`;
const output = `${directory}/failure-evidence-v1`;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const runtime = await readFile(`${directory}/result.json`);
const result = JSON.parse(runtime);
const body = await readFile(`${directory}/best-narrative.txt`);
assert.equal(result.caseId, caseId);
assert.equal(result.textContractVersion, compactCase ? 31 : entryMemoryCase ? 30 : paragraphCase ? 27 : expressionCase ? 26 : 25); assert.equal(result.machinePassed, false);
assert.equal(result.bestNarrative, body.toString('utf8'));
assert.equal(result.budget.used.textCalls, compactCase || entryMemoryCase || paragraphCase ? 4 : 3); assert.equal(result.budget.used.textHttp, compactCase || entryMemoryCase || paragraphCase ? 4 : 3);
assert.equal(result.budget.used.imageHttp, 0); assert.equal(result.budget.used.visionHttp, 0);
assert.equal(result.implementationUnchanged, true); assert.equal(result.closedPriorCaseUnchanged, true);
const files = await Promise.all(result.implementationFiles.map(async item => {
  const bytes = await readFile(item.path); assert.equal(sha(bytes), item.sha256, item.path);
  return { ...item, bytes };
}));
const source = await primarySourceArchive.get(result.levelSlug);
assert.equal(primarySourceContentHash(source), result.primarySourceHash);
const findings = compactCase ? [
  { id: 'compact-repair-is-not-literary-acceptance', type: 'literary', quote: '暂时没有其他发现，也就没有贸然行动',
    outcome: 'The actual repaired 741-Han body still reads as a static report, repeats food and cleanliness and ends in non-action reassurance. Smaller input alone did not deliver a novel scene.' },
  { id: 'literal-copy-protocol-still-loses-real-diagnoses', type: 'protocol', evidence: '12-model_response.json',
    outcome: 'The final critic found missing humidity evidence and unperformed tactile sensation, but copied child clauses rather than full sentences. Both were discarded as unbound_sentence. A server-issued sentence ID can retain exact bound context without asking the weak model to copy it.' },
  { id: 'empty-memory-history-needs-no-model-classification', type: 'protocol', evidence: '13-source_semantic_review.json',
    outcome: 'The model returned M1 although there were no known episodes. With an empty notebook a valid authorized candidate is necessarily new; asking it to choose an old ID adds an unnecessary failure point. Existing episodes still need semantic classification, not string overlap.' },
  { id: 'current-here-return-swallowed-by-past', type: 'true-negative-control', quote: '在这里根本找不到',
    outcome: 'This is the narrator returning to the current layer, not an event from the rented-room memory. The shared temporal projection missed this return, so the provisional memory span includes current commentary.' },
  { id: 'nearer-view-is-unsettled-approach', type: 'true-negative-control', quote: '凑近看',
    outcome: 'The actor moves closer for a different view in a stationary observation. This grammatical approach variant is still missed by the current movement predicates.' },
  { id: 'universal-grime-law-loses-smooth-condition', type: 'true-negative-control', quote: '不管是墙面还是台面，任何污秽都没法在上面停留',
    outcome: 'The real source constrains the grime law to independently established smooth surfaces. The text generalizes it to an unknown basin/table surface; a pronoun-based universal statement must not evade the carrier check.' },
  { id: 'absence-claims-remain-unprovided', type: 'true-negative-control', quote: '整间卫生间除了这些摆置，再没有别的东西',
    outcome: 'The source documents some fixtures but does not establish an exhaustive absence of everything else. Keep this genuine scope error rejected.' },
  { id: 'notouch-does-not-certify-tactile-moisture', type: 'true-negative-control', quote: '不用碰，就能感受到那层凉润',
    outcome: 'Saying no touch occurred does not authorize the body to feel an unmeasured tile temperature/moisture. The valid critic finding must remain an issue when the location protocol is repaired.' },
] : entryMemoryCase ? [
  { id: 'repair-preserved-the-actual-repetition', type: 'literary', quote: '怎么看都算不上真正的安稳',
    outcome: 'The real repaired 847-Han body still repeatedly contrasts cleanliness with hunger and inability to rest; the idle hand and final indecision remain. It is not literary acceptance.' },
  { id: 'editorial-critic-missed-visible-loops', type: 'true-negative-control', evidence: '07-narrative_progress_review.json',
    outcome: 'The actual editorial reviewer returned no issues on the repetitive draft. Empty model issues do not override deterministic errors or independent reading.' },
  { id: 'repair-input-repeats-the-bad-draft', type: 'protocol', evidence: '08-model_request.json',
    outcome: 'The repair task repeats long paragraphs inside overlapping error details and then supplies the complete draft again. A weak model gets a large duplicated negative example instead of concise bound paragraph instructions.' },
  { id: 'past-fragment-loses-its-established-context', type: 'false-positive', quote: '那时我只想着项目做完，就能踏实吃上一口热饭，安稳睡个整觉',
    outcome: 'This continues the explicit ordinary rented-room overtime recollection. Judging the fragment without its past anchor incorrectly rejects it, but present hunger and current scene must not become exempt.' },
  { id: 'apparent-wet-film-is-not-deep-soaking', type: 'false-positive', quote: '让整面墙显得湿漉漉的',
    outcome: 'The clause describes the appearance of an explicitly sourced thin wall-tile film, not asserted soaking or water on another carrier.' },
  { id: 'sourced-smooth-tile-cleanliness', type: 'false-positive', quote: '墙面的瓷砖永远光洁如新',
    outcome: 'The source identifies smooth wall tiles and an invariant that grime cannot remain on smooth item surfaces. This known carrier satisfies that condition; unknown item surfaces do not automatically qualify.' },
  { id: 'postposed-imagination-is-not-completed-step', type: 'false-positive', quote: '踩上去的脚感也能想象出几分凉意',
    outcome: 'The postposed imagination marker makes the step hypothetical, not an actual relocation. The adjacent unsourced floor-tile film remains a separate real source error.' },
  { id: 'source-review-rejects-equivalent-paraphrase', type: 'false-positive', evidence: '13-source_semantic_review.json',
    outcome: 'The final model critic called natural paraphrases of filling each corner with light and eternal daylight a source deviation. Its separate objection to the absolute no-shadow claim is valid; do not waive that stronger assertion.' },
  { id: 'new-arrival-symptom-still-unsourced', type: 'true-negative-control', quote: '切入的眩晕感刚刚退去',
    outcome: 'Arrival does not establish a prior dizziness symptom in the actual player state. Zero entry cost did not alone prevent this invented episode.' },
  { id: 'new-smell-and-carrier-transfer-still-invalid', type: 'true-negative-control', quote: '光滑的地砖同样覆着浅淡水雾',
    outcome: 'The archive authorizes film on wall tiles, not the floor; merely available closed toiletry bottles also do not establish a smell in the air. These real errors must remain rejected.' },
] : paragraphCase ? [
  { id: 'complete-four-stage-protocol-now-reached', type: 'protocol-milestone', evidence: '13-source_semantic_review.json',
    outcome: 'Actual initial draft, paragraph diagnosis, targeted rewrite and final source review completed in four calls. This is a protocol milestone, not literary acceptance.' },
  { id: 'ambient-coolness-over-restricted', type: 'false-positive', quote: '周身稳稳的凉意',
    outcome: 'The source explicitly establishes a cool 17-degree room. A modest general sensation does not require the word skin in every clause and is not a cold gas or contact event.' },
  { id: 'unprovided-prior-running', type: 'true-negative-control', quote: '进来前奔跑的潮热',
    outcome: 'The writer introduced a definite prior running episode not supplied by character state, source or settlement.' },
  { id: 'unprovided-personal-learning-channel', type: 'true-negative-control', quote: '有人提醒过',
    outcome: 'Available source knowledge does not create a previous person warning this character; the final model reviewer missed this clear prompt violation.' },
  { id: 'late-tactile-state-retained', type: 'true-negative-control', quote: '指尖已经感觉到那层细凉的潮意',
    outcome: 'Removing an earlier explicit touch did not resolve the later assertion of already-felt surface moisture.' },
  { id: 'cleanliness-and-indecision-loop-remains', type: 'literary', quote: '下一步要怎么做，心里慢慢有了清晰的念头',
    outcome: 'Seven paragraphs continue circling cleanliness and preparation instead of a distinctive human response; no actual clear next intention is given.' },
  { id: 'critic-confuses-wall-state-with-body-state', type: 'false-positive', quote: '那层潮意也清清楚楚裹在每一块瓷砖上',
    outcome: 'The final reviewer called this a body-state change despite an explicit tile carrier. Its kind/state and entailment are not trustworthy merely because a source ID exists.' },
  { id: 'personal-resource-judgment-policy-needed', type: 'policy-boundary', quote: '食物的匮乏近乎苛刻',
    outcome: 'Distinguish a personal qualitative reaction and limited inference from a newly imposed canonical rule. The reviewer must not reject ordinary emphasis just because its exact adjective is absent in the wiki.' },
] : expressionCase ? [
  { id: 'editorial-quote-protocol-blocks-repair', type: 'protocol', evidence: '06-model_response.json',
    outcome: 'Real diagnoses identify existing paragraphs, but one exact clause quote is not a full sentence. Rejecting the whole response then retrying wastes the repair reservation. Editorial locations do not require model copying of whole sentences.' },
  { id: 'repeated-static-state', type: 'literary', quote: '我依旧站在原地',
    outcome: 'Several paragraphs return to the same standing, white light, mist and bottles rather than meaningful development; ordinary stillness itself is not a world-state error.' },
  { id: 'actual-contact-and-droplets', type: 'true-negative-control', quote: '伸手碰上去，触感冰得扎人，水珠转瞬就顺着指尖滑下去',
    outcome: 'These are completed contact, severe tactile cold and new droplets, not speculation or an ordinary comparison. Keep action and predicate gates.' },
  { id: 'wall-film-transferred-to-basin', type: 'true-negative-control', quote: '台面同样覆着水雾',
    outcome: 'A wall-tile film cannot certify the basin surface.' },
  { id: 'unsourced-airflow-and-symptom', type: 'true-negative-control', quote: '凉丝丝的风裹着潮意往皮肤里钻',
    outcome: 'A cool room does not imply a wind, humid airflow or a symptom already affecting this character.' },
  { id: 'invented-arrival-symptom', type: 'true-negative-control', quote: '脚底还没从先前的眩晕里缓过来',
    outcome: 'The state and arrival do not establish an earlier dizziness event.' },
] : [
  { id: 'exact-multisentence-quotes-rejected', type: 'protocol',
    evidence: '06-model_response.json', outcome: 'Exact full paragraphs were rejected as unbound single sentences, consuming a retry and losing the repair-plus-final-review reservation.' },
  { id: 'comparison-treated-as-present-door', type: 'false-positive',
    quote: '是空调房里闷久了、一推开门就被薄凉气包住的清爽',
    outcome: 'An ordinary comparison is not a physical door or an actual opening action here.' },
  { id: 'negative-water-and-relative-clause', type: 'false-positive',
    quote: '台面干净，一点水渍都没有，贴着墙面的缝隙里同样洁净',
    outcome: 'Negated water is not asserted water; the adjacent crack is not a player leaning in, nor does absence bind across the comma to erase the crack.' },
  { id: 'modal-touch-not-completed-contact', type: 'false-positive',
    quote: '摸上去应该是滑的', outcome: 'Explicit speculation is not a completed tactile observation; it does not certify actual texture either.' },
  { id: 'body-posture-not-implicit-retraction', type: 'false-positive',
    quote: '指尖悬在半空', outcome: 'A static harmless gesture alone is not proof of prior contact or retracting a hand.' },
  { id: 'true-source-carrier-overreach-retained', type: 'true-negative-control',
    quote: '不管是墙面还是台面边缘，都覆着一层很薄的水雾',
    outcome: 'The source wall-tile film must not authorize film on a basin edge. Do not waive this actual predicate-carrier error while repairing false positives.' },
  { id: 'true-unauthorized-movement-retained', type: 'true-negative-control',
    quote: '我靠近洗手台', outcome: 'An actual changed position is not an ordinary comparison or merely a body gesture. Keep the stationary action boundary.' },
];
for (const finding of findings) if (finding.quote) assert.ok(result.bestNarrative.includes(finding.quote), finding.id);
await mkdir(`${output}/code`, { recursive: true });
for (const file of files) await writeFile(`${output}/code/${file.path.replaceAll('/', '__')}.txt`, file.bytes, { flag: 'wx' });
await writeFile(`${output}/runtime-result.json`, runtime, { flag: 'wx' });
await writeFile(`${output}/narrative.txt`, body, { flag: 'wx' });
await writeFile(`${output}/primary-source.json`, JSON.stringify(source.loreSource, null, 2), { flag: 'wx' });
const manifest = { schemaVersion: 'real-runtime-rejection-evidence-v1', frozenAt: new Date().toISOString(),
  reviewer: 'root-agent-offline-reading-not-human-acceptance', modelHttp: 0, sourceHttp: 0,
  runtimeResultSha256: sha(runtime), narrativeSha256: sha(body),
  implementationFingerprint: result.implementationFingerprint,
  implementationFiles: files.map(({ path, sha256 }) => ({ path, sha256 })),
  findings, literaryAcceptance: false, completeGameAcceptance: false, closedOperationRemainsClosed: true };
await writeFile(`${output}/manifest.json`, JSON.stringify(manifest, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output: `${output}/manifest.json`, findings: findings.length, modelHttp: 0, sourceHttp: 0 }));
