import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { applySourceItinerary } from './scene-itinerary.js';
import { currentNarrativeText, isAuthoredMemoryParagraph } from './memory-marker.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

async function replayContext() {
  // A dated replay must not silently become the most recent, unrelated
  // failure after another live diagnostic overwrites latest-runtime-failure.
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-09T01-56-46-169Z-source-itinerary.json', import.meta.url), 'utf8'));
  const routePlan = recorded.routePlan;
  const failure = { actionText: '沿已确认的局部路径前进，经过扶手水道，到圆拱通道',
    rejectedNarrative: recorded.error.rejectedNarrative };
  const level = { slug: routePlan.sourceIdentity.levelSlug, url: routePlan.sourceIdentity.sourcePage,
    summary: routePlan.steps[0].localFacts.map(({ text }) => text), blocks: [], entities: [], hazards: [] };
  const initial = buildSceneCardFromContext({ level, actionText: failure.actionText,
    context: { isContinuation: true, levelTurn: 1, previousPosition: '圆柱水厅', inventory: [] },
    turnContract: { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } } });
  const card = applySourceItinerary(initial, { route: routePlan, currentNodeId: routePlan.currentNodeId,
    sourcePage: routePlan.sourceIdentity.sourcePage });
  card.protagonist = { ...card.protagonist, memoryCue: '' };
  return { failure, card };
}

test('Oct9真实workshop错稿不只报路线：比例、扶物、手貼和知识回想后的当前风均检出', async () => {
  const { failure, card } = await replayContext();
  const narrative = failure.rejectedNarrative;
  assert.ok(narrative.includes('水只到小腿'));
  const physical = findUnsupportedSceneAssertions(narrative, card);
  const actions = findNarrativeActionViolations(narrative, card.narrativeActionAuthority);
  assert.ok(physical.some(({ identity, fragment }) => identity === '未经确认的水深与身体位置关系' && fragment.includes('小腿')));
  for (const fragment of ['我扶着左侧那些露出水面的短台阶', '手贴上去冰凉而滑']) {
    assert.ok(actions.some(({ code, details }) => code === 'unchosen_contact_action'
      && details.some((detail) => detail.includes(fragment))), fragment);
  }
  assert.ok(currentNarrativeText(narrative).includes('被凉风一吹'));
  assert.ok(physical.some(({ identity }) => identity === '风或气流'));
  assert.equal(isAuthoredMemoryParagraph('我忽然想起没人说过水底和拱洞里什么最杀人。'), false);
  assert.equal(isAuthoredMemoryParagraph('我竟然觉得这里像极了我从前住过的公寓楼道。'), true);
});

test('1130字原创参照的原有心理、合法行程、未触物和明确可见结构仍过事实及动作门', async () => {
  const { card } = await replayContext();
  const reference = await readFile(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const prose = reference.match(/```text\r?\n([\s\S]*?)\r?\n```/u)?.[1]?.trim() ?? '';
  assert.ok((prose.match(/\p{Script=Han}/gu) || []).length >= 1000);
  assert.deepEqual(findUnsupportedSceneAssertions(prose, card), []);
  assert.deepEqual(findNarrativeActionViolations(prose, card.narrativeActionAuthority), []);
  // Shared ordinary-worker background is not a newly narrated old episode.
  assert.ok(!prose.split(/\n\s*\n/u).some((paragraph) => isAuthoredMemoryParagraph(paragraph)));
});
