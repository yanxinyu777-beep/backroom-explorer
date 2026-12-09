import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNarrativeActionAuthority, findNarrativeActionViolations, protagonistActionClauses, normalizeNarrativeActionClause } from './action-authority.js';
import { currentNarrativeText } from './memory-marker.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const authority = (inventoryItems = []) => ({ actionKind: 'observe', canRelocate: false,
  capabilityIds: [], activeItems: [], inventoryItems, sceneObjects: [] });

test('时间副词位于我前后及身体主语后，都不能绕过已选动作；报错保留逐字原句', () => {
  for (const adverb of ['现在', '如今', '此刻', '眼下', '目前', '当前']) {
    for (const clause of [`我${adverb}拿起一把美工刀`, `${adverb}我拿起一把美工刀`, `我${adverb}才拿起一把美工刀`]) {
      const issues = findNarrativeActionViolations(clause + '。', authority());
      assert.ok(issues.some(({ code, details }) => code === 'unchosen_pickup_action' && details.includes(clause)), clause);
    }
    const contact = `我的手${adverb}按在墙上`;
    assert.ok(findNarrativeActionViolations(contact + '。', authority()).some(({ code, details }) =>
      code === 'unchosen_contact_action' && details.includes(contact)), contact);
  }
  assert.equal(normalizeNarrativeActionClause('如今的我拿起美工刀'), '我拿起美工刀');
});

test('否定、愿望、假设、过往、其他人物不因移除时态副词变成我的已执行动作', () => {
  for (const text of ['我现在没有拿起美工刀。', '我此刻打算拿起美工刀。', '如果我如今拿起美工刀，会怎样？',
    '现在店员拿起美工刀，放在台面上。', '此刻他拿起美工刀，随后轻轻触碰墙面。',
    '我想起切入前，同事说，现在拿起刀，把苹果切开。']) {
    assert.deepEqual(findNarrativeActionViolations(text, authority()), [], text);
  }
  const passage = '现在店员拿起美工刀，而我此刻拿起一支铅笔。';
  assert.ok(findNarrativeActionViolations(passage, authority()).some(({ details }) => details.some(value => value.includes('铅笔'))));
  assert.ok(protagonistActionClauses('我现在没有拿起刀。').length === 0);
});

test('回忆物品的指代可识别但不授予所有权，明确当前持有报状态越权而非虚构pickup', () => {
  for (const [past, current, owned] of [
    ['我想起切入前，同事送过我一把美工刀。', '那把刀现在就在我手里。', '美工刀'],
    ['我想起切入前，父亲把一张地图递给我。', '那张图如今就在我的口袋里。', '地图'],
    ['我想起切入前，下班路上常用一把手电筒。', '我此刻拿着手电筒。', '手电筒'],
  ]) {
    const body = past + current;
    assert.equal(currentNarrativeText(body), current);
    const rejected = findNarrativeActionViolations(body, authority());
    assert.ok(rejected.some(({ code }) => code === 'unowned_held_item'), body);
    assert.ok(!rejected.some(({ code }) => code === 'unchosen_pickup_action'), 'holding does not prove pickup');
    assert.ok(!findNarrativeActionViolations(body, authority([owned])).some(({ code }) => code === 'unowned_held_item'), owned);
  }
});

test('否定持物、他人物品和纯比喻不被断言为我的当前物品', () => {
  const past = '我想起切入前，同事送过我一把美工刀。';
  for (const current of ['那把刀现在不在我手里。', '那把刀如今在他手里。', '我想象那把刀现在就在我手里。',
    '我手里没有美工刀。', '那把刀仿佛就在我的掌心里。']) {
    assert.ok(!findNarrativeActionViolations(past + current, authority()).some(({ code }) => code === 'unowned_held_item'), current);
  }
});

test('直接声明手中物品同样须有现在库存，现场可见不等于已经拿到', () => {
  for (const value of ['我手里有一把美工刀。', '我现在握着美工刀。', '美工刀如今在我手中。']) {
    assert.ok(findNarrativeActionViolations(value, authority()).some(({ code }) => code === 'unowned_held_item'), value);
    assert.ok(!findNarrativeActionViolations(value, authority(['美工刀'])).some(({ code }) => code === 'unowned_held_item'), value);
  }
  const sourceObject = { ...authority(), sceneObjects: ['扫描器'] };
  assert.ok(findNarrativeActionViolations('那只扫描器现在在我手中。', sourceObject).some(({ code }) => code === 'unowned_held_item'));
});

test('原始持物反例进入完整程序质量门，不能只正确分时态却继续放过空库存声明', () => {
  const narrative = '我想起切入前，同事送过我一把美工刀。那把刀现在就在我手里。';
  const scene = { narrative, situation: '我仍在原地。墙上铺着白砖。没有行动。',
    suggestedActions: ['观察墙面', '原地等待', '查看光线'], effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } };
  const card = { action: '观察墙面', result: '看清墙面',
    protagonist: { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories: [], memoryCue: '' },
    narrativeActionAuthority: authority(), levelFacts: { allowedFacts: ['墙面铺着白砖。'] } };
  const checked = validateSimplifiedSceneQuality(scene, { sceneCard: card, actionText: '观察墙面', inventory: [] });
  assert.ok(checked.errors.some(({ code, details }) => code === 'unowned_held_item'
    && details.some((item) => item.includes('那把刀现在就在我手里'))));
  assert.equal(checked.valid, false);
});

test('本轮真实已结算拾取的新增物可持有，未授权或另一件物品不能借此出现', () => {
  const resolution = { authorized: true, actionKind: 'pickup', capabilityIds: ['pickup-item'],
    inventoryChanges: [{ type: 'add', name: '杏仁水', qty: 1 }] };
  const settled = buildNarrativeActionAuthority(resolution, { inventory: [], sceneObjects: ['杏仁水'] });
  assert.deepEqual(settled.receivedItems, ['杏仁水']);
  for (const body of ['我手里有一瓶杏仁水。', '手中的杏仁水仍是封口的。']) {
    assert.ok(!findNarrativeActionViolations(body, settled).some(({ code }) => code === 'unowned_held_item'), body);
  }
  assert.ok(findNarrativeActionViolations('我手里有一把美工刀。', settled).some(({ code }) => code === 'unowned_held_item'));
  const denied = buildNarrativeActionAuthority({ ...resolution, authorized: false }, { inventory: [], sceneObjects: ['杏仁水'] });
  assert.ok(findNarrativeActionViolations('我手里有一瓶杏仁水。', denied).some(({ code }) => code === 'unowned_held_item'));
});
