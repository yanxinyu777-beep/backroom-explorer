// Offline evidence only. Never invokes a provider, reopens a generation
// budget, rewrites the retained runtime result, or changes a player save.
import crypto from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { findUnsupportedSceneAssertions } from '../server/narrative/physical-grounding.js';
import { validateSimplifiedSceneQuality } from '../server/narrative/simplified-quality.js';

const args = process.argv.slice(2);
if (args.length > 1 || args.length === 1 && !['--case=realtime-v23-20261016', '--case=source-review-v24-20261017'].includes(args[0])) throw new Error('OFFLINE_FIXED_CASE_ONLY');
const realtime = args.length === 1;
const sourceReview = args[0] === '--case=source-review-v24-20261017';
const caseId = sourceReview ? 'source-review-v24-20261017' : realtime ? 'realtime-v23-20261016' : 'post-fix-v22-20261016';
const directory = `artifacts/text-validation/${caseId}`;
const output = `${directory}/counterexample-v1`;
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const resultBytes = await readFile(`${directory}/result.json`);
const result = JSON.parse(resultBytes.toString('utf8'));
const bestBytes = await readFile(`${directory}/best-narrative.txt`);
if (result.caseId !== caseId || result.textContractVersion !== (sourceReview ? 24 : realtime ? 23 : 22)
  || result.machinePassed !== true || result.bestNarrative !== bestBytes.toString('utf8')
  || result.budget.used.textCalls !== (sourceReview ? 4 : realtime ? 2 : 4) || result.budget.used.textHttp !== (sourceReview ? 4 : realtime ? 2 : 4)
  || result.budget.used.imageHttp !== 0 || result.budget.used.visionHttp !== 0) throw new Error('ACTUAL_COUNTEREXAMPLE_REQUIRED');
const level = await primarySourceArchive.get(result.levelSlug);
if (primarySourceContentHash(level) !== result.primarySourceHash) throw new Error('SOURCE_CHANGED');
const currentFiles = await Promise.all(result.implementationFiles.map(async (file) => {
  const bytes = await readFile(file.path);
  if (digest(bytes) !== file.sha256) throw new Error(`IMPLEMENTATION_CHANGED:${file.path}`);
  return { ...file, bytes };
}));
if (digest(JSON.stringify(currentFiles.map(({ path, sha256 }) => ({ path, sha256 })))) !== result.implementationFingerprint) {
  throw new Error('IMPLEMENTATION_FINGERPRINT_INVALID');
}
const findings = sourceReview ? [
  { id: 'unprovided-external-weather', paragraphs: [1], quote: '比外头闷热的世界清爽许多',
    expected: 'A generic comparison is allowed, but a definite earlier-world weather state needs an established character/context basis.' },
  { id: 'shadow-absence-overreach', paragraphs: [1], quote: '没有阴影，没有死角',
    expected: 'Distinguish rhetorical comparison from a literal shadow-free scene. Uniform light does not by itself prove absolute shadow absence.' },
  { id: 'invented-knowledge-provenance', paragraphs: [5], quote: '这是早就听过的提醒',
    expected: 'Source knowledge must not acquire an invented prior hearing or conversation history.' },
  { id: 'advice-becomes-rule', paragraphs: [5], quote: '我清楚这个规矩',
    expected: 'Food scarcity and an author recommendation to leave are not a mandatory departure rule.' },
  { id: 'repeated-food-need-and-consequence', paragraphs: [3, 4, 5], quote: '没有食物，就意味着没法久留',
    relatedQuotes: ['我没看见任何能填肚子的东西', '肚子依旧空着'],
    expected: 'Several long paragraphs recirculate the same need and constraint without a different discovery or meaningful change. Diagnose full assertions, not a food-word quota.' },
  { id: 'actor-hunger-basis-undecided', paragraphs: [4], quote: '哪怕这份好受底下藏着饥饿',
    expected: 'The program must define which character needs are authorized flavor/state. Source resource scarcity alone must not silently set a bodily condition or consequence.' },
  { id: 'length-only-repair-retains-old-pattern', paragraphs: [2], quote: '指尖刚靠近，又收了回来',
    expected: 'Do not ban gestures. Retaining this old draft pattern while repairing only a length deficit fails to address narrative progression; preserve and diagnose the pre-prune defects.' },
] : realtime ? [
  { id: 'unsettled-surface-motion', paragraphs: [3], quote: '它们顺着砖面慢慢滑动',
    expected: 'A sourced surface film does not authorize sliding or changing shape.' },
  { id: 'unsourced-painful-cold', paragraphs: [3], quote: '那层雾冷得扎人',
    expected: 'A 17-degree room and surface film do not establish painful cold without contact.' },
  { id: 'unsettled-player-dirt', paragraphs: [7], quote: '手掌上还沾着之前一路带来的尘',
    expected: 'Arrival does not establish this current body condition or a prior dusty journey.' },
  { id: 'absolute-shadow-absence', paragraphs: [1], quote: '没有阴影敢躲',
    expected: 'Uniform illumination is not evidence that the whole scene has no shadows.' },
  { id: 'unsupported-floor-detail', paragraphs: [4], quote: '脚下没有任何粗糙的颗粒',
    expected: 'The known wall-tile and cleanliness properties do not certify all floor texture.' },
  { id: 'invented-knowledge-provenance', paragraphs: [5], quote: '我记着以前到过这里的人说过',
    expected: 'Provided level knowledge is not evidence of a prior conversation or encounter.' },
  { id: 'repeated-restraint', paragraphs: [3, 6], quote: '不敢急着动任何东西',
    expected: 'The later paragraph repeats the earlier hesitation rather than adding a different supported development.' },
] : [
  { id: 'surface-carrier-transfer', paragraphs: [2], quote: '地砖上覆着一层稀薄的水雾',
    expected: 'A wall-tile property does not establish the same property on a floor.' },
  { id: 'unsettled-film-motion', paragraphs: [6], quote: '一点点落在台面和地砖上',
    expected: 'A permanent surface film does not authorize a new falling or spreading event.' },
  { id: 'unsourced-odor', paragraphs: [3], quote: '熟悉的香味飘来',
    expected: 'The existence of washing products does not prove an observed smell.' },
  { id: 'unsettled-player-dirt', paragraphs: [3], quote: '身上沾着外面的尘土',
    expected: 'An ordinary arrival does not establish this player clothing condition.' },
  { id: 'visual-functional-certification', paragraphs: [5], quote: '一眼就能看出还能正常使用',
    expected: 'Clean appearance is not a completed function test.' },
  { id: 'unsourced-gap-absence', paragraphs: [1], quote: '找不到一丝缝隙',
    expected: 'Unbreakability and white tiles do not prove no seams exist.' },
  { id: 'repeated-undecided-wish', paragraphs: [4, 6], quote: '我反复权衡',
    expected: 'Later paragraphs repeat the same wash-versus-fear hesitation without a different supported development.' },
];
if (findings.some(({ quote, relatedQuotes = [] }) => ![quote, ...relatedQuotes].every(value => result.bestNarrative.includes(value)))) throw new Error('REVIEW_QUOTE_CHANGED');
const card = result.scene._sceneCard;
const automaticAtFreeze = {
  physicalIssues: findUnsupportedSceneAssertions(result.bestNarrative, card),
  quality: validateSimplifiedSceneQuality(result.scene, { sceneCard: card, actionText: card.action }),
};
await mkdir(`${output}/code`, { recursive: true });
// Snapshot complete code bytes now, before a fix changes the implementation.
// No environment/configuration secrets or request headers are read.
for (const file of currentFiles) await writeFile(`${output}/code/${file.path.replaceAll('/', '__')}.txt`, file.bytes, { flag: 'wx' });
await writeFile(`${output}/runtime-result.json`, resultBytes, { flag: 'wx' });
await writeFile(`${output}/narrative.txt`, bestBytes, { flag: 'wx' });
await writeFile(`${output}/primary-source.json`, JSON.stringify(level.loreSource, null, 2), { flag: 'wx' });
const manifest = { schemaVersion: 'real-runtime-counterexample-v1', frozenAt: new Date().toISOString(),
  originalRuntimeResultSha256: digest(resultBytes), narrativeSha256: digest(bestBytes),
  implementationFingerprint: result.implementationFingerprint, implementationFiles: result.implementationFiles,
  levelSlug: result.levelSlug, sourcePage: result.sourcePage, primarySourceHash: result.primarySourceHash,
  textContractVersion: result.textContractVersion, validatorVersion: result.validatorVersion,
  sourceProjectionVersion: result.sourceProjectionVersion, operationId: result.operationId,
  budget: result.budget, providerUsage: result.providerUsage, automaticAtFreeze,
  ...(realtime ? { editorialFindings: findings, reviewer: 'root-agent-independent-reading-not-human-acceptance' }
    : { humanFindings: findings }),
  machineGateInsufficient: true, literaryAcceptance: false,
  modelCallsInFreeze: 0, playerSaveWritesInFreeze: 0 };
await writeFile(`${output}/manifest.json`, JSON.stringify(manifest, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output: `${output}/manifest.json`, originalMachinePassed: result.machinePassed,
  freezeRecheckPassed: automaticAtFreeze.quality.valid, physicalIssues: automaticAtFreeze.physicalIssues.length,
  editorialFindings: findings.length, modelCalls: 0 }));
