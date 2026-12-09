// A single new diagnostic under the user's GLM-review-only authorization.
// The old operation remains closed. No prose, images, save or approval is made.
import crypto from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvironment } from '../server/config.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask,
  decodeSourceSemanticReview } from '../server/narrative/source-semantic-review.js';
import { completeGroundedCritic } from '../server/narrative/free-glm-critic.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cases = Object.freeze({
  'free-glm-critic-v41-20261027': { oldCase: 'reviewed-four-drafts-v40-20261026', group: 'text-validation',
    expectedPacket: '92c68d85a4ba5df3a4282981d4fef5a17839593702b92ae47de7593c655a0aa2',
    levelSlug: 'level-c-770', cardFile: '01-scene_card.json', narrativeFile: 'best-narrative.txt',
    requestFile: '05-model_request.json', responseFile: '06-model_response.json', sourceCount: 24, han: 609, textHttp: 2 },
  'free-glm-critic-v47-20261110': { oldCase: 'grounded-visit-illustrated-v47-20261110', group: 'gameplay-validation',
    expectedPacket: '7a72f9bfc079430f70d8903744fdcc21484b4f6219e07348c63729686c11681a',
    levelSlug: 'level-603', cardFile: '001-scene_card.json', narrativeFile: '014-repair_inspection.json',
    requestFile: '015-model_request.json', responseFile: '017-model_response.json', sourceCount: 53, han: 688, textHttp: 4 },
});
const args = process.argv.slice(2);
const selected = args.find(arg => arg.startsWith('--diagnostic='))?.slice('--diagnostic='.length);
const caseId = selected || 'free-glm-critic-v41-20261027';
if (!Object.hasOwn(cases, caseId)) throw new Error('UNSUPPORTED_CRITIC_DIAGNOSTIC_ARGUMENT');
const definition = cases[caseId];
const { oldCase, expectedPacket, levelSlug, sourceCount } = definition;
const model = 'glm-4.1v-thinking-flash';
const output = path.join(root, 'artifacts/text-validation', caseId);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const json = async relative => JSON.parse(await readFile(path.join(root, relative), 'utf8'));
if (args.some(arg => arg !== '--live' && arg !== `--diagnostic=${caseId}`)
  || new Set(args).size !== args.length) throw new Error('UNSUPPORTED_CRITIC_DIAGNOSTIC_ARGUMENT');
const limits = Object.freeze({ ...GENERATION_LIMITS,
  textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0,
  ...(definition.group === 'gameplay-validation' ? { textMs: 45000, totalMs: 45000 } : {}) });
if (!args.includes('--live')) {
  console.log(JSON.stringify({ diagnosticOnly: true, model, modelHttp: 0, caseId,
    requires: `--live --diagnostic=${caseId}`, grantsQualityApproval: false, limits,
    levelSlug, sourceCount, packetSha256: expectedPacket }));
  process.exit(0);
}
if (args.length !== 2 || !args.includes(`--diagnostic=${caseId}`)) throw new Error('EXPLICIT_FIXED_CRITIC_DIAGNOSTIC_REQUIRED');

const oldDirectory = `artifacts/${definition.group}/${oldCase}`;
const original = await json(`${oldDirectory}/result.json`);
const sceneCard = (await json(`${oldDirectory}/${definition.cardFile}`)).sceneCard;
const narrative = definition.narrativeFile.endsWith('.json')
  ? (await json(`${oldDirectory}/${definition.narrativeFile}`)).narrative
  : (await readFile(path.join(root, oldDirectory, definition.narrativeFile), 'utf8')).trim();
const oldRequest = (await json(`${oldDirectory}/${definition.requestFile}`)).task;
const oldResponse = await json(`${oldDirectory}/${definition.responseFile}`);
const plan = createSourceSemanticReviewPlan(sceneCard, narrative);
const task = buildSourceSemanticReviewTask(plan);
if (!task || plan.packetSha256 !== expectedPacket || task.system !== oldRequest.system
  || task.user !== oldRequest.user || task.maxTokens !== oldRequest.maxTokens
  || task.temperature !== oldRequest.temperature || plan.sources.length !== sourceCount
  || (narrative.match(/\p{Script=Han}/gu) || []).length !== definition.han
  || original.budget.used.textHttp !== definition.textHttp) throw new Error('FIXED_FULL_REVIEW_PACKET_CHANGED');
const sourceHash = original.primarySourceHash || original.sourceHash;
const source = await primarySourceArchive.get(levelSlug);
if (!source || primarySourceContentHash(source) !== sourceHash) throw new Error('FIXED_PRIMARY_SOURCE_CHANGED');
loadEnvironment();
if (!String(process.env.BIGMODEL_API_KEY || '').trim()) throw new Error('FREE_CRITIC_CREDENTIAL_MISSING');

async function treeFiles(directory) {
  const entries = await readdir(path.join(root, directory), { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const relative = `${directory}/${entry.name}`;
    return entry.isDirectory() ? treeFiles(relative) : entry.isFile() ? [relative] : [];
  }));
  return nested.flat();
}
const implementationPaths = async () => [...await treeFiles('server'), ...await treeFiles('src'),
  'scripts/compare-free-critic-once.js']
  .filter(relative => /\.(?:js|jsx)$/u.test(relative) && !relative.endsWith('.test.js')).sort();
const closedDirectories = [];
for (const group of ['text-validation', 'gameplay-validation']) {
for (const entry of await readdir(path.join(root, `artifacts/${group}`), { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === caseId) continue;
  try {
    await readFile(path.join(root, `artifacts/${group}`, entry.name, 'once.json'));
    await readFile(path.join(root, `artifacts/${group}`, entry.name, 'result.json'));
    closedDirectories.push(`artifacts/${group}/${entry.name}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
}
const protectedPaths = async () => ['.cache/generation-ledger.json', '.cache/story-memory.json',
  ...(await Promise.all(closedDirectories.sort().map(name => treeFiles(name)))).flat(),
  ...await treeFiles('artifacts/text-validation/player-c603-20261109-before-review-transport')];
const hashes = async paths => Promise.all([...new Set(paths)].sort().map(async relative => ({
  path: relative, sha256: digest(await readFile(path.join(root, relative))),
})));
const implementationBefore = await hashes(await implementationPaths());
const protectedBefore = await hashes(await protectedPaths());
const implementationFingerprint = digest(JSON.stringify(implementationBefore));
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'once.json'), JSON.stringify({ caseId, pid: process.pid,
  startedAt: new Date().toISOString(), implementationFingerprint,
  packetSha256: expectedPacket, maximumActualHttp: 1,
  purpose: 'user-authorized-review-only-contrast-not-old-operation-resumption' }, null, 2), { flag: 'wx' });

const budget = new GenerationBudget({ limits });
const report = { schemaVersion: 'free-critic-full-packet-contrast-v1', caseId, oldCase,
  diagnosticOnly: true, grantsQualityApproval: false, literaryAcceptance: false,
  productionReviewerChanged: false, oldOperationResumed: false, authorCalled: false,
  model, packetSha256: expectedPacket, sourceCount,
  implementationFingerprint, implementationFiles: implementationBefore, protectedFiles: protectedBefore,
  sparkBaseline: { response: oldResponse.response, termination: oldResponse.termination,
    missingNativeEvidenceNotReconstructed: true },
  startedAt: new Date().toISOString() };
let actualHttp = 0;
try {
  await writeFile(path.join(output, 'input.json'), JSON.stringify({ task, plan,
    narrativeSha256: digest(narrative), primarySourceHash: sourceHash }, null, 2), { flag: 'wx' });
  // Freeze all directly participating implementation sources before HTTP,
  // including base helpers omitted by the historical v40 runner.
  for (const item of implementationBefore) {
    const destination = path.join(output, 'implementation', item.path);
    await mkdir(path.dirname(destination), { recursive: true });
    const bytes = await readFile(path.join(root, item.path));
    if (digest(bytes) !== item.sha256) throw new Error('IMPLEMENTATION_CHANGED_BEFORE_CRITIC');
    await writeFile(destination, bytes, { flag: 'wx' });
  }
  const response = await withGenerationBudget(budget, () => completeGroundedCritic({
    ...task, reviewStage: 'source-semantic', signal: budget.signal('textCalls'),
    onResponseEvidence: async evidence => {
      report.responseEvidence = evidence;
      await writeFile(path.join(output, 'provider-response.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
    },
    onResponseMetadata: metadata => { report.metadata = metadata; },
  }, { fetchImpl: async (url, options) => {
    if (url !== 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
      || options?.method !== 'POST' || JSON.parse(options.body)?.model !== model
      || ++actualHttp > 1) throw new Error('CRITIC_CONTRAST_HTTP_FORBIDDEN');
    return fetch(url, { ...options, redirect: 'error' });
  } }));
  report.response = response;
  report.decoded = decodeSourceSemanticReview(plan, response);
  report.protocolValid = report.decoded.protocolValid;
  report.transportCompleted = true;
  // Diagnosis only. In particular, no call to createSourceSemanticReviewReceipt.
} catch (error) {
  report.transportCompleted = false;
  report.error = { code: typeof error.code === 'string' ? error.code : 'FREE_CRITIC_DIAGNOSTIC_FAILED',
    retryable: error.retryable === true, status: Number.isInteger(error.status) ? error.status : null,
    providerCode: typeof error.providerCode === 'string' ? error.providerCode : null };
} finally {
  report.budget = budget.snapshot();
  report.transport = { criticHttp: actualHttp, authorHttp: 0, imageHttp: 0, sourceHttp: 0 };
  // Re-enumeration also detects additions/deletions inside every closed case,
  // not just a changed once/result pair or a stale list of root-level paths.
  const verify = async (name, check) => {
    try { report[name] = await check(); }
    catch (error) {
      report[name] = false;
      (report.verificationErrors ??= []).push({ stage: name,
        code: /^[A-Z_]+$/u.test(error.code || '') ? error.code : 'DIAGNOSTIC_RECHECK_FAILED' });
    }
  };
  await verify('protectedFilesUnchanged', async () => JSON.stringify(protectedBefore)
    === JSON.stringify(await hashes(await protectedPaths())));
  await verify('implementationUnchanged', async () => implementationFingerprint
    === digest(JSON.stringify(await hashes(await implementationPaths()))));
  await verify('permanentSourceUnchanged', async () => primarySourceContentHash(await primarySourceArchive.get(levelSlug))
    === sourceHash);
  report.completedAt = new Date().toISOString();
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
}
console.log(JSON.stringify({ output: path.relative(root, path.join(output, 'result.json')),
  transportCompleted: report.transportCompleted, protocolValid: report.protocolValid ?? false,
  findings: report.decoded?.issues.length ?? 0, holds: report.decoded?.protocolHolds ?? [],
  grantsQualityApproval: false, error: report.error ?? null,
  used: report.budget.used, elapsedMs: report.budget.elapsedMs,
  protectedFilesUnchanged: report.protectedFilesUnchanged,
  implementationUnchanged: report.implementationUnchanged,
  permanentSourceUnchanged: report.permanentSourceUnchanged }));
if (!report.transportCompleted || !report.protocolValid || !report.protectedFilesUnchanged
  || !report.implementationUnchanged || !report.permanentSourceUnchanged) process.exitCode = 1;
