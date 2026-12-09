import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseNegativeClaims } from './negative-claim-authority.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

const card = { levelFacts: { allowedFacts: ['房间内灯光明亮，墙面是白色的。'] } };

test('否定量化主体的能力，不等于后方宾语不存在；不授予功能或行动', () => {
  for (const text of ['没有一丝阴影藏得住东西。', '没有一只手够得到出口。',
    '没有一根绳子拉得动门锁。', '没有一只手抓不住把手。']) {
    assert.deepEqual(parseNegativeClaims(text), [], text);
  }
  const claims = parseNegativeClaims('没有一丝阴影藏得住东西，但屋里没有出口。');
  assert.equal(claims.some(claim => claim.target === '物件'), false);
  assert.ok(claims.some(claim => claim.target === '出口' && claim.predicate === 'absent'));
  for (const text of ['这里没有任何东西。', '屋里没有能吃的东西。', '这里没有能用来藏东西的物件。']) {
    assert.ok(parseNegativeClaims(text).some(claim => claim.target === '物件'), text);
  }
  assert.ok(parseNegativeClaims('我没有看见出口。').some(claim => claim.predicate === 'not-visible'));
  assert.ok(parseNegativeClaims('我没有找到食物。').some(claim => claim.predicate === 'not-found'));
});

test('往日习惯作名词修饰，不被当成当前灰尘；同句独立当前属性仍检查', () => {
  const historic = '连往日里最容易积灰的角落，此刻都干净得像刚被彻底打扫过。';
  assert.equal(findUnsupportedSceneAssertions(historic, card)
    .some(issue => issue.identity === '磨损或污痕' && issue.fragment === '积灰'), false);
  const current = '连往日里最容易积灰的角落，此刻都有灰尘。';
  assert.ok(findUnsupportedSceneAssertions(current, card)
    .some(issue => issue.identity === '磨损或污痕' && issue.fragment === '灰尘'));
  assert.ok(findUnsupportedSceneAssertions('角落里有积灰。', card)
    .some(issue => issue.identity === '磨损或污痕' && issue.fragment === '积灰'));
  assert.ok(findUnsupportedSceneAssertions('此刻最容易积灰的角落里，有厚厚的灰尘。', card)
    .some(issue => issue.fragment === '灰尘'));
});

test('只读真实927字稿：照明的宾语不被判物件绝无，真的食物绝无不消失', async () => {
  const file = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/005-draft_inspection.json', import.meta.url);
  const bytes = await readFile(file, 'utf8');
  const { narrative } = JSON.parse(bytes);
  const claims = parseNegativeClaims(narrative);
  assert.equal(claims.some(claim => claim.target === '物件' && claim.fragment.includes('阴影藏得住')), false);
  assert.ok(claims.some(claim => claim.target === '食物'));
  assert.equal(await readFile(file, 'utf8'), bytes);
});
