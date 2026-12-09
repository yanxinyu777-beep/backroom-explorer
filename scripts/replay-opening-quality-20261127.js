// Two real rejected openings, fed back to the current checker against the
// archived level sources. A deliberately permissive early review cannot
// waive local faults that still survive both retained writer responses.
// No provider, browser profile, production ledger or story-memory writes.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { startRunStreaming } from '../server/story.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { GenerationBudget, spendGenerationBudget, withGenerationBudget } from '../server/generation-budget.js';

const roots = ['replay-2026-11-27T06-57-16-038Z-level-c-82-c0010f23-1476-4c24-8e07-7a4a962f1339.json',
  'replay-2026-11-27T06-58-29-541Z-level-922-4489475a-931e-4ca5-bbb3-d7d3d5d36b86.json'];
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const diagnosticsRoot = 'artifacts/text-validation/';
const protectedPaths = [...roots.map(name => diagnosticsRoot + name), '.cache/generation-ledger.json', '.cache/story-memory.json'];
const before = await Promise.all(protectedPaths.map(async file => sha(await readFile(file))));
const attemptedNetwork = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { attemptedNetwork.push('blocked'); throw new Error('OFFLINE_REPLAY_ONLY'); };
const cases = [];
try {
  for (const root of roots) {
    const input = await json(diagnosticsRoot + root);
    const folder = `data/primary-source-archive-v1/${input.slug}/`;
    const pointer = await json(folder + 'current.json');
    const archive = await json(folder + pointer.sourceHash + '.json');
    assert.equal(archive.level.slug, input.slug);
    const level = { ...normalizeRuntimeLevel(archive.level), gallery: [] };
    const observed = []; const calls = []; const decisions = [];
    const budget = new GenerationBudget();
    let failure;
    await assert.rejects(withGenerationBudget(budget, () => startRunStreaming((event, data) => {
      if (event === 'meta') assert.equal(data.currentLevel.slug, level.slug);
      if (event === 'progress') observed.push(data.phase);
      assert.notEqual(event, 'complete', 'the retained bad prose must never be published');
    }, { recordMemory: false, openingLevelProvider: async () => level,
      sceneGenerator: args => generateSceneWithSceneCard({ ...args, singleDraft: true, shortSentenceReview: true,
        onDiagnostic: row => {
          if (['source_semantic_review', 'edited_draft_local_hold'].includes(row.stage)) decisions.push(row);
        },
        modelComplete: async task => {
          spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
          const slot = calls.length + 1;
          calls.push({ mode: task.reviewStage || (slot === 1 ? 'initial-prose' : 'one-edit'),
            promptChars: task.system.length + task.user.length });
          if (slot === 2) {
            assert.equal(task.reviewStage, 'source-semantic');
            return { issues: [] }; // deliberate fixture, not a clean-source finding
          }
          assert.ok(slot === 1 || slot === 3, 'a draft still rejected locally cannot spend the final slot');
          const replay = input.drafts[slot === 1 ? 0 : 1];
          return task.outputMode === 'prose' ? replay.paragraphs.join('\n\n') : replay;
        } }) })), error => { failure = error; return error.code === 'SCENE_TEXT_HARD_FAILURE'; });
    assert.ok(observed.includes('source_review_repair'), JSON.stringify({ slug: input.slug, calls }));
    assert.deepEqual(calls.map(row => row.mode), ['initial-prose', 'source-semantic', 'one-edit']);
    assert.equal(decisions[0].reviewStage, 'first_draft_diagnosis');
    assert.equal(decisions[1].stage, 'edited_draft_local_hold');
    assert.equal(failure.revisions.at(-1).publicationReady, false);
    assert.equal(budget.used.textHttp, 3);
    if (input.slug === 'level-922') assert.ok(!failure.qualityResult.errors.some(row => row.details?.includes('整座螺旋阶梯的走向算不上诡异')));
    cases.push({ level: input.slug, historicalDrafts: input.drafts.length,
      remainingEditDefects: decisions[1].defects,
      currentCalls: calls, noPublication: true });
  }
} finally { globalThis.fetch = originalFetch; }
assert.deepEqual(attemptedNetwork, []);
assert.deepEqual(await Promise.all(protectedPaths.map(async file => sha(await readFile(file)))), before);
const output = diagnosticsRoot + new Date().toISOString().replace(/[:.]/gu, '-') + '-opening-early-review-replay.json';
await writeFile(output, JSON.stringify({ cases, actualRemoteCalls: 0, productionRecordsUnchanged: true,
  knownBadBodyStillRejected: true }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, cases }));
