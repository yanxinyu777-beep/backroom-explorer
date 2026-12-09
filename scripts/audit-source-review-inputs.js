// Read-only offline preflight. A frozen generated text sizes the protocol;
// it is never submitted, published, or treated as valid in another level.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { primarySourceArchive, primarySourceContentHash } from '../server/primary-source-archive.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { compileSceneWritingFacts, buildSingleScenePrompt, SCENE_PROSE_SYSTEM } from '../server/narrative/scene-blocks.js';
import { buildSceneWritingSystem } from '../server/narrative/writing-action-system.js';
import { ENTRY_OBSERVATION_ACTION } from '../server/domain/entry-scene.js';
import { createSourceSemanticReviewPlan, SOURCE_SEMANTIC_REVIEW_LIMITS } from '../server/narrative/source-semantic-review.js';
import { createNarrativeProgressReviewPlan, NARRATIVE_PROGRESS_REVIEW_LIMITS } from '../server/narrative/narrative-progress-review.js';
import { SOURCE_TURN_PROJECTION_VERSION } from '../server/source-turn-scope.js';
import { createInitialDraftReviewPlan, INITIAL_DRAFT_REVIEW_VERSION } from '../server/narrative/initial-draft-review.js';

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const ledgerBefore = sha(await readFile('.cache/generation-ledger.json'));
const levels = await primarySourceArchive.list();
const identity = entries => entries.map(level => ({ slug: level.slug, sha256: primarySourceContentHash(level) }));
const sourceBefore = identity(levels);
const sizingOnlyText = (await readFile('artifacts/text-validation/realtime-v23-20261016/best-narrative.txt', 'utf8')).trim();
const realFetch = globalThis.fetch;
let networkAttempts = 0;
globalThis.fetch = async () => { networkAttempts++; throw new Error('OFFLINE_AUDIT_NETWORK_FORBIDDEN'); };
const rows = [];
try {
  for (const level of levels) {
    const card = buildSceneCardFromContext({ level, actionText: ENTRY_OBSERVATION_ACTION, turnContract: {},
      context: { inventory: [], isContinuation: false, levelTurn: 0,
        player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } } });
    card.writingFacts = compileSceneWritingFacts(card);
    const writingSystem = buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card);
    const writingUser = buildSingleScenePrompt(card);
    const plan = createSourceSemanticReviewPlan(card, sizingOnlyText);
    const progress = createNarrativeProgressReviewPlan(card, sizingOnlyText);
    const initial = createInitialDraftReviewPlan(card, sizingOnlyText);
    rows.push({ slug: level.slug, primarySourceHash: primarySourceContentHash(level),
      scopeBound: card.levelFacts?.sourceScopeAudit?.scopeBound === true,
      writingPacket: { systemCharacters: writingSystem.length, userCharacters: writingUser.length,
        totalCharacters: writingSystem.length + writingUser.length,
        sourceCharacters: card.writingFacts.join('\n').length,
        writingFacts: card.writingFacts.length },
      writingFacts: card.writingFacts.length, eligible: plan.eligible, blockedReasons: plan.blockedReasons,
      sourceCoverage: plan.sourceCoverage,
      ...plan.sizing, sourceBindingSha256: plan.binding.sourceSha256,
      progressReview: { eligible: progress.eligible, blockedReasons: progress.blockedReasons, ...progress.sizing },
      initialReview: { eligible: initial.eligible, blockedReasons: initial.blockedReasons,
        taskCharacters: initial.task ? initial.task.user.length + initial.task.system.length : null } });
  }
} finally { globalThis.fetch = realFetch; }
const ledgerUnchanged = ledgerBefore === sha(await readFile('.cache/generation-ledger.json'));
const sourcesUnchanged = JSON.stringify(sourceBefore) === JSON.stringify(identity(await primarySourceArchive.list()));
assert.equal(networkAttempts, 0); assert.equal(ledgerUnchanged, true); assert.equal(sourcesUnchanged, true);
const report = { at: new Date().toISOString(), type: 'source-and-progress-review-offline-input-audit-v3',
  sourceProjectionVersion: SOURCE_TURN_PROJECTION_VERSION, sourceCount: rows.length,
  limits: SOURCE_SEMANTIC_REVIEW_LIMITS, eligible: rows.filter(row => row.eligible).length,
  progressLimits: NARRATIVE_PROGRESS_REVIEW_LIMITS,
  progressEligible: rows.filter(row => row.progressReview.eligible).length,
  initialReviewVersion: INITIAL_DRAFT_REVIEW_VERSION,
  initialEligible: rows.filter(row => row.initialReview.eligible).length,
  initialBlocked: rows.filter(row => !row.initialReview.eligible).map(row => ({ slug: row.slug, reasons: row.initialReview.blockedReasons })),
  blocked: rows.filter(row => !row.eligible).length,
  blockedByReason: Object.fromEntries([...new Set(rows.flatMap(row => row.blockedReasons))]
    .map(reason => [reason, rows.filter(row => row.blockedReasons.includes(reason)).length])),
  sizingNarrativeSha256: sha(sizingOnlyText), sizingOnly: true, literaryAcceptance: false,
  writingPacketSizing: { actualFirstObservationInput: true,
    minCharacters: Math.min(...rows.map(row => row.writingPacket.totalCharacters)),
    maxCharacters: Math.max(...rows.map(row => row.writingPacket.totalCharacters)),
    noWritingFacts: rows.filter(row => row.writingPacket.writingFacts === 0).map(row => row.slug) },
  gameAcceptance: false, modelHttp: 0, sourceHttp: 0, networkAttempts,
  playerLedgerUnchanged: ledgerUnchanged, permanentSourcesUnchanged: sourcesUnchanged, rows };
await mkdir('artifacts/text-validation', { recursive: true });
const output = `artifacts/text-validation/${report.at.replace(/[:.]/gu, '-')}-source-review-inputs.json`;
await writeFile(output, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, sourceCount: report.sourceCount, eligible: report.eligible,
  progressEligible: report.progressEligible,
  initialEligible: report.initialEligible, initialBlocked: report.initialBlocked,
  writingPacketSizing: report.writingPacketSizing,
  blocked: report.blocked, blockedByReason: report.blockedByReason, modelHttp: 0, sourceHttp: 0,
  playerLedgerUnchanged: ledgerUnchanged, permanentSourcesUnchanged: sourcesUnchanged }));
