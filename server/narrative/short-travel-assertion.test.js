import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findNarrativeActionViolations } from './action-authority.js';

const observation = { actionKind: 'observe', canRelocate: false, capabilityIds: [],
  activeItems: [], inventoryItems: [], sceneObjects: [] };
const details = (text, authority = observation) => findNarrativeActionViolations(text, authority)
  .find(issue => issue.code === 'unauthorized_relocation')?.details || [];
const caseDir = new URL('../../artifacts/gameplay-validation/located-action-illustrated-v49-20261110/', import.meta.url);

for (const [file, fragment] of [['005-draft_inspection.json', '没走几步就沾了层淡褐色的泥'],
  ['010-repair_inspection.json', '没动几步'], ['017-repair_inspection.json', '没走几步']]) {
  test(`v49 ${file.slice(0, 3)}：短程已发生的移动保留原证据 ${fragment}`, async () => {
    const raw = await readFile(new URL(file, caseDir), 'utf8');
    const { narrative } = JSON.parse(raw);
    const { sceneCard } = JSON.parse(await readFile(new URL('001-scene_card.json', caseDir), 'utf8'));
    assert.ok(narrative.includes(fragment));
    assert.ok(details(narrative, sceneCard.narrativeActionAuthority).includes(fragment));
    assert.equal(await readFile(new URL(file, caseDir), 'utf8'), raw);
  });
}

test('短程量词下的已发生位移不需要显式目的地，已授权移动仍可写', () => {
  for (const [text, fragment] of [['我没走两步就停下了。', '我没走两步就停下了'],
    ['我没走几步，鞋侧就沾了泥。', '我没走几步'],
    ['我没挪几步，裤脚洇出一块深印。', '我没挪几步'],
    ['耳畔先响起一阵低沉的嗡鸣，我没走多远便停下了。', '我没走多远便停下了']]) {
    assert.ok(details(text).includes(fragment), text);
    assert.deepEqual(details(text, { ...observation, actionKind: 'traverse', canRelocate: true }), [], text);
  }
});

test('彻底否认、缺实发结果、设想和他人短程动作不变成主角位移', () => {
  for (const text of ['我一步也没走，鞋侧已经沾着泥。', '我没走一步，鞋侧仍是干的。',
    '我没走几步。', '我没走几步，脚下仍是原来的位置。',
    '如果我没走几步就沾了泥，我会退回原处。',
    '我想象自己没走几步就停下了。', '我想象，没走几步，鞋侧沾了泥。',
    '我没走几步就会沾泥。', '我没走几步就又会沾上泥。',
    '牌上写着：“小心，没走几步，鞋侧就沾了泥。”',
    '他没走几步就停下了。', '那人低头。没走几步，鞋侧就沾了泥。',
    '我看见他没走几步，鞋侧就沾了泥。', '“没走几步就停下了。”那人说。']) {
    assert.deepEqual(details(text), [], text);
  }
});

test('水流和耳畔呈现的声音连续比喻不算走动；回到明确第一人称仍检查', () => {
  const sound = '耳畔先响起一阵低沉的嗡鸣，正是这些电缆发出的声响，轻得像夏夜藏在草丛里的虫鸣，又裹着金属的质感，持续又绵长，稳稳钻进耳朵，挥之不去。';
  assert.deepEqual(details(sound), []);
  assert.deepEqual(details('河水贴着岸边的卵石走，拐弯后流向平原。'), []);
  assert.deepEqual(details(sound + '我没走几步就停住了。'), ['我没走几步就停住了']);
});

test('真实v49首稿的声音主体承接不冒充玩家，后续省略主语的真实迈步仍要检查', async () => {
  const { narrative } = JSON.parse(await readFile(new URL('005-draft_inspection.json', caseDir), 'utf8'));
  const { sceneCard } = JSON.parse(await readFile(new URL('001-scene_card.json', caseDir), 'utf8'));
  const actual = details(narrative, sceneCard.narrativeActionAuthority);
  assert.ok(!actual.includes('稳稳钻进耳朵'));
  assert.ok(actual.includes('我试着往前迈了两步'));
  assert.deepEqual(details('这嗡鸣声很轻，稳稳钻进耳朵，试着往前迈了两步。'), ['试着往前迈了两步']);
});
