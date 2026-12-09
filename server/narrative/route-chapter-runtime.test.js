import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { applySourceItinerary } from './scene-itinerary.js';
import { compileRouteChapterWorkshop } from './route-chapter-workshop.js';
import { generateSceneWithSceneCard, inspectRouteChapterFragment } from './scene-generator.js';
import { GenerationBudget, withGenerationBudget, spendGenerationBudget } from '../generation-budget.js';

const fixture = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-09T01-56-46-169Z-source-itinerary.json', import.meta.url), 'utf8'));
const route = fixture.routePlan;
const level = { slug: route.sourceIdentity.levelSlug, url: route.sourceIdentity.sourcePage,
  label: 'Level 37', summary: route.steps[0].localFacts.map(({ text }) => text), blocks: [], entities: [] };
const actionText = '沿已确认的局部路径前进，经过扶手水道，到圆拱通道';
const context = { isContinuation: true, levelTurn: 1, inventory: [],
  currentSourceNodeId: route.currentNodeId, previousPosition: '圆柱水厅',
  player: { hp: 100, energy: 94, hydration: 94, sanity: 92 } };
const turnContract = { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } };
const card = applySourceItinerary(buildSceneCardFromContext({ level, actionText, context, turnContract }), {
  route, currentNodeId: route.currentNodeId, sourcePage: level.url });
const plan = compileRouteChapterWorkshop({ route, card, personalWant: '希望这段路给我一处能喘息的去处' });

test('350字分片不是完整500字章节，但事实和动作错误仍阻止它污染下一片语气', () => {
  const valid = '我站在圆柱水厅里，圆柱的下半截浸在水中，墙面和柱面有狭长的矩形亮斑。';
  const checked = inspectRouteChapterFragment(valid, card, context, plan.jobs[0]);
  assert.equal(checked.safeForVoice, true);
  assert.equal(checked.publicationReady, false);
  assert.ok(!checked.errors.some(({ code }) => code === 'narrative_too_short'));
  for (const wrong of ['水淹到我的小腿，我仍在圆柱水厅。', '我扶着台阶，手贴上去冰凉。']) {
    const rejected = inspectRouteChapterFragment(wrong, card, context, plan.jobs[0]);
    assert.equal(rejected.safeForVoice, false);
    assert.ok(rejected.errors.some(({ code }) => /unsupported|unchosen/u.test(code)));
  }
});

test('原有人工控制只作为mock回放，三片仍共一个四次预算，不把边界冒充发生证书', async () => {
  const document = await readFile(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const prose = document.match(/```text\r?\n([\s\S]*?)\r?\n```/u)[1].trim();
  const start2 = prose.indexOf('我沿这段路离开水厅'); const start3 = prose.indexOf('接着，我走到圆拱通道');
  const parts = [prose.slice(0, start2).trim(), prose.slice(start2, start3).trim(), prose.slice(start3).trim()];
  const budget = new GenerationBudget(); const seen = []; const progress = [];
  // This private experiment requires a CONFIRMED need. A healthy synthetic
  // actor no longer receives the removed, invented "hope to rest" fallback.
  // The saved prose/reference/route remain unmodified protocol fixtures.
  const restContext = { ...context, player: { ...context.player, energy: 60 } };
  const scene = await withGenerationBudget(budget, () => generateSceneWithSceneCard({ level, actionText, context: restContext, turnContract,
    sourceRoute: route, writingTaskMode: 'route-chapters',
    onProgress: (event) => progress.push(event), modelComplete: async (options) => {
      spendGenerationBudget('textCalls'); seen.push(options); return parts[seen.length - 1];
    } }));
  assert.equal(seen.length, 3);
  assert.equal(budget.used.textCalls, 3);
  assert.equal(budget.used.textHttp, 0);
  assert.ok(seen.every(({ system, user }) => system.length + user.length <= 800));
  const fragments = progress.filter(({ phase }) => phase === 'route_fragment');
  assert.equal(fragments.length, seen.length);
  for (const [slot, event] of fragments.entries()) {
    assert.equal(event.slot, slot);
    assert.equal(event.promptCharacters, seen[slot].system.length + seen[slot].user.length);
    assert.equal((seen[slot].system.match(/行动由玩家选择。/g) || []).length, 1);
  }
  assert.doesNotMatch(seen[0].user, /圆拱通道|扶手水道/u);
  assert.match(seen[1].user, /圆柱水厅来到扶手水道/u);
  assert.match(seen[2].user, /扶手水道来到圆拱通道/u);
  assert.equal(scene._qualityResult.valid, true);
  assert.equal(scene.narrative, prose, 'mock reference must not be silently pruned to pass');
  assert.equal(progress.filter(({ phase }) => phase === 'route_fragment_checked').length, 3);
  assert.ok(progress.filter(({ phase }) => phase === 'route_fragment_checked').every(({ publicationReady }) => publicationReady === false));
});

test('健康且无确认诉求的实验路线不能靠默认愿望开启创作或消耗预算', async () => {
  const budget = new GenerationBudget(); let calls = 0;
  const before = structuredClone(context);
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level, actionText, context, turnContract, sourceRoute: route, writingTaskMode: 'route-chapters',
    modelComplete: async () => { calls++; assert.fail('No confirmed need: no creative request'); },
  })), { code: 'ROUTE_CHAPTER_PERSON_WANT_MISSING' });
  assert.equal(calls, 0);
  assert.equal(budget.used.textCalls, 0);
  assert.equal(budget.used.textHttp, 0);
  assert.deepEqual(context, before);
});
