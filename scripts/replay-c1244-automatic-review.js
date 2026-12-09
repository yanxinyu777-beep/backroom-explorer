// The actual submitted draft/source/negative review are preserved. We project
// the two known findings onto the initial draft and inject explicit editor
// and reviewer fixtures. This verifies the automatic repair path, never
// declares a successful real Spark generation or publishes to a player.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { startRunStreaming } from '../server/story.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { reviewSentenceSpans } from '../server/narrative/review-findings.js';
import { validateSourceSemanticReviewReceipt } from '../server/narrative/source-semantic-review.js';
import { GenerationBudget, WEB_ADAPTIVE_REVIEW_LIMITS, spendGenerationBudget, withGenerationBudget } from '../server/generation-budget.js';

const evidencePath = 'artifacts/text-validation/replay-2026-11-27T07-23-29-508Z-level-c-1244-e88f13df-4e92-4acb-957a-defaf302063b.json';
const archivePath = 'data/primary-source-archive-v1/level-c-1244/b7a757568dc87b4b09c6dfbedd1720112c9927ca7154f9d82198bda66499c303.json';
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
const protectedPaths = [evidencePath, archivePath, '.cache/generation-ledger.json', '.cache/story-memory.json'];
const snapshot = async () => Promise.all(protectedPaths.map(async file => sha(await readFile(file))));
const originalFiles = await snapshot();
const failed = await json(evidencePath);
const archive = await json(archivePath);
const level = { ...normalizeRuntimeLevel(archive.level), gallery: [] };
const original = failed.drafts[0].paragraphs.join('\n\n');
const last = failed.rejectedNarrative;
const reasons = failed.reviewResponses.at(-1).response.issues;
const historicalTarget = new Map(reviewSentenceSpans(last).map(span => [span.id, span.original]));
assert.deepEqual(reasons.map(({ kind, sentence }) => [kind, sentence]), [['fact', 'T6'], ['fact', 'T8']]);
const factFixes = {
  T6: '烧烤的香气先从就近的摊位上传来，旁边卖的是卷饼，再远一点的低矮店面里是面条和馄饨。单看招牌的颜色，我还真没想到它们卖的东西能有这么多种。',
  T8: '卖日常用品和杏仁水的便利店只有零星几家，在一片吃食的铺面里并不打眼。杏仁水不如晚饭诱人，却让我觉得这条街总算有点可以指望的东西。',
};
const corrected = Object.entries(factFixes).reduce((body, [id, replacement]) => body.replace(historicalTarget.get(id), replacement), last);
const reviewBody = task => task.user.split('待核正文全文：\n').at(-1);
const firstTarget = (wire, snippet) => {
  const matches = [...wire.matchAll(/\[(T\d+)\]([^\u005b]+)/gu)].filter(([, , text]) => text.includes(snippet));
  assert.equal(matches.length, 1, snippet); return matches[0][1];
};
const requestAsEdit = (task, body, retainSecondFact = false) => {
  const sentences = task.user.split('待修句（原句含错误；邻句不改）：\n')[1];
  if (sentences) return { scope: 'sentences', result: { replacements: JSON.parse(sentences).map(({ sentence }) => {
    const text = Object.hasOwn(factFixes, sentence) && body === corrected && !(retainSecondFact && sentence === 'T8')
      ? factFixes[sentence] : historicalTarget.get(sentence);
    assert.ok(text, sentence); return { sentence, text };
  }) } };
  if (task.outputMode === 'prose') return { scope: 'whole-scene', result: body };
  const paragraphs = [...task.user.split('\n')[0].matchAll(/P(\d+)（原/gu)].map(row => Number(row[1]));
  assert.ok(paragraphs.length);
  return { scope: 'paragraphs', result: { replacements: paragraphs.map(paragraph => ({ paragraph,
    text: body.split(/\n\s*\n+/u)[paragraph - 1] })) } };
};
const nativeFetch = globalThis.fetch;
let externalRequests = 0;
globalThis.fetch = async () => { externalRequests++; throw new Error('OFFLINE_C1244_REPLAY'); };
const scenarios = [];
try {
  for (const name of ['corrected', 'old-edit-leaves-facts', 'new-final-negative', 'adaptive-carried-fact']) {
    const adaptive = name === 'adaptive-carried-fact';
    const budget = new GenerationBudget(adaptive ? { limits: WEB_ADAPTIVE_REVIEW_LIMITS } : {});
    const stages = []; const events = []; const diagnostics = [];
    let checked = ''; let editScope = ''; let editTargets = []; let editPromptChars = 0; let generated = null;
    let followupTarget = null;
    const run = () => withGenerationBudget(budget, () => startRunStreaming((event, payload) => {
      if (event === 'complete') events.push({ type: event, level: payload.currentLevel.slug, narrative: payload.currentScene.narrative });
      if (event === 'meta') assert.equal(payload.currentLevel.slug, failed.slug);
    }, { recordMemory: false, openingLevelProvider: async () => level,
      sceneGenerator: async args => {
        generated = await generateSceneWithSceneCard({ ...args, singleDraft: true, shortSentenceReview: true,
          onDiagnostic: entry => diagnostics.push(entry), modelComplete: async task => {
            spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
            const slot = stages.length + 1;
            if (slot === 1) { stages.push('initial-prose'); assert.ok(!task.reviewStage); return original; }
            if (slot === 2) {
              stages.push('early-review'); assert.equal(task.reviewStage, 'source-semantic');
              const sent = reviewBody(task);
              assert.equal(sent.replace(/\[T\d+\]/gu, ''), original);
              // Project exact negative evidence onto the earlier body. T6
              // here still includes an additional unsupported hot vapour.
              const [t6, t8] = ['绝大多数粉红、黄色招牌', '密度远不如卖吃食的摊位高'].map(snippet => firstTarget(sent, snippet));
              return { issues: [{ ...reasons[0], sentence: t6 }, { ...reasons[1], sentence: t8 }] };
            }
            if (slot === 3) {
              stages.push('one-edit'); assert.ok(!task.reviewStage);
              assert.ok(reasons.every(({ reason }) => task.user.includes(reason)), 'both exact source findings must reach the editor');
              assert.match(task.user, /白气|热气|靠在摊边/u, 'the same edit also receives the local errors');
              const response = requestAsEdit(task, name === 'old-edit-leaves-facts' ? last : corrected, adaptive);
              editScope = response.scope;
              editTargets = response.result?.replacements?.map(row => row.sentence || row.paragraph) ?? [];
              editPromptChars = task.system.length + task.user.length;
              return response.result;
            }
            if (adaptive && slot === 5) {
              stages.push('targeted-followup'); assert.ok(!task.reviewStage);
              assert.match(task.user, /密度远不如卖吃食的摊位高/u);
              const payload = task.user.split('待修句（原句含错误；邻句不改）：\n')[1];
              const patch = JSON.parse(payload);
              assert.equal(patch.length, 1, 'only the still-bad, exactly re-bound sentence is edited');
              assert.equal(patch[0].original, historicalTarget.get('T8'));
              followupTarget = patch[0].sentence;
              return { replacements: [{ sentence: followupTarget, text: factFixes.T8 }] };
            }
            assert.ok(slot === 4 || adaptive && slot === 6, 'no new operation or budget');
            if (adaptive && slot === 4) {
              stages.push('checked-improvement'); assert.equal(task.reviewStage, 'source-semantic');
              const sent = reviewBody(task);
              assert.match(sent, /密度远不如/u); assert.doesNotMatch(sent, /绝大多数粉红/u);
              return { issues: [] }; // the old unchanged negative cannot be washed by an empty response
            }
            stages.push('final-review'); assert.equal(task.reviewStage, 'source-semantic');
            checked = reviewBody(task).replace(/\[T\d+\]/gu, '');
            if (name === 'old-edit-leaves-facts') return { issues: [] }; // intentionally over-permissive to test retained negative evidence
            assert.notEqual(checked, original); assert.doesNotMatch(checked, /绝大多数粉红|密度远不如/u);
            return { issues: name === 'new-final-negative' ? [{ kind: 'fact', sentence: 'T1',
              reason: '测试：新一稿仍有明确的来源否定，不得把初稿收据作为发表许可。' }] : [] };
          } });
        return generated;
      } }));
    if (name === 'corrected' || adaptive) {
      await run();
      assert.equal(events.length, 1);
      assert.equal(events[0].narrative, checked);
      assert.equal(validateSourceSemanticReviewReceipt(generated._sourceSemanticReceipt, generated._sceneCard, checked).valid, true);
      assert.equal(validateSourceSemanticReviewReceipt(generated._sourceSemanticReceipt, generated._sceneCard, original).valid, false);
    } else {
      await assert.rejects(run(), error => error.code === 'SCENE_TEXT_HARD_FAILURE' && !error.revisions.at(-1).publicationReady);
      assert.equal(events.length, 0);
    }
    assert.deepEqual(stages, ['initial-prose', 'early-review', 'one-edit',
      ...(adaptive ? ['checked-improvement', 'targeted-followup'] : []), 'final-review']);
    assert.equal(budget.used.textCalls, adaptive ? 6 : 4); assert.equal(budget.used.textHttp, adaptive ? 6 : 4);
    const audits = diagnostics.filter(row => row.stage === 'source_semantic_review');
    assert.deepEqual(audits.map(row => row.reviewStage), ['first_draft_diagnosis', 'draft_final', ...(adaptive ? ['draft_final'] : [])]);
    assert.notEqual(audits[0].receipt.binding.narrativeSha256, audits[1].receipt.binding.narrativeSha256);
    scenarios.push({ name, stages, editScope, editTargets, editPromptChars, followupTarget,
      committedFixture: events.length === 1, finalHan: checked.match(/\p{Script=Han}/gu)?.length,
      initialPromptChars: audits[0].promptCharacters, finalPromptChars: audits.at(-1).promptCharacters });
  }
} finally { globalThis.fetch = nativeFetch; }
assert.equal(externalRequests, 0);
assert.deepEqual(await snapshot(), originalFiles);
const output = `artifacts/text-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-c1244-automatic-review.json`;
await writeFile(output, JSON.stringify({ scenarios, noRemoteRequests: true, originalFilesUnchanged: true,
  historicalCaseReopened: false, realProviderQualityAcceptance: false }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ output, scenarios }));
