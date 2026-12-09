import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSingleSceneMaterials, buildSingleScenePrompt } from './scene-blocks.js';

const cardUrl = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/001-scene_card.json', import.meta.url);
const bytes = await readFile(cardUrl, 'utf8');
const card = JSON.parse(bytes).sceneCard;

test('初入纯观察不因来源整段含资源限制就把它强推为正文主线，八事实仍完整各一次', async () => {
  assert.equal(card.isFirstEntry, true);
  assert.equal(card.protagonist.currentNeed, '');
  assert.match(card.newFact, /食物资源的匮乏/u);
  const materials = buildSingleSceneMaterials(card);
  assert.deepEqual(materials.relevantFactIndices, [1]);
  assert.ok(materials.worldConstraintFactIndices.includes(7));
  assert.match(materials.text, /本稿主写第2条/u);
  assert.doesNotMatch(materials.text, /本稿主写第2、8条/u);
  assert.deepEqual(materials.facts, card.writingFacts);
  for (const fact of card.writingFacts) {
    assert.equal(materials.text.split(fact).length - 1, 1, fact);
    assert.equal(buildSingleScenePrompt(card).split(fact).length - 1, 1, fact);
  }
  assert.equal(await readFile(cardUrl, 'utf8'), bytes);
});

test('显式资源观察、搜索和后续回合仍可聚焦资源，优先级不改变来源真假或玩家需求', () => {
  for (const override of [
    { isFirstEntry: false },
    { actionResolution: { ...card.actionResolution, actionKind: 'search' },
      narrativeActionAuthority: { ...card.narrativeActionAuthority, actionKind: 'search' } },
    { actionResolution: { ...card.actionResolution, target: '食物资源' } },
  ]) {
    const modified = { ...card, ...override };
    const result = buildSingleSceneMaterials(modified);
    assert.ok(result.relevantFactIndices.includes(7), JSON.stringify(override));
    assert.deepEqual(result.facts, card.writingFacts);
    assert.equal(modified.protagonist.currentNeed, '');
  }
});
