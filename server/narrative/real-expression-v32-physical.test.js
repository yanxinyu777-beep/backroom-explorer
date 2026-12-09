import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSurfacePropertyAuthority, findMaterialBindingIssues, findSurfacePropertyBindingIssues, hasSupportedSurfaceProperty } from './material-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

// Immutable real v32 failure: a regression source, never an approved story or
// a new model call. Production validation remains authoritative below.
const directory = new URL('../../artifacts/text-validation/sentence-ids-v32-20261022/failure-evidence-v1/runtime/', import.meta.url);
const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
const narrative = await readFile(new URL('best-narrative.txt', directory), 'utf8');
const physical = (text, source = card) => validateSimplifiedSceneQuality({ narrative: text }, {
  sceneCard: source, actionText: source.action,
}).errors.filter(({ code }) => code === 'unsupported_scene_assertion').flatMap(({ unsupportedDetails }) => unsupportedDetails);

const surfaceSentence = '白得发硬的瓷砖铺满四面墙，光滑得找不出一丝纹路，表面覆着一层稀薄的水雾，不挂水珠，只是让这片白色多了点湿润的柔光。';

test('真实v32同句瓷砖墙—表面水雾—湿润柔光通过生产事实入口，不改写源句', () => {
  const before = JSON.stringify(card);
  assert.deepEqual(findMaterialBindingIssues(surfaceSentence, card), []);
  assert.deepEqual(findSurfacePropertyBindingIssues(surfaceSentence, card), []);
  assert.equal(hasSupportedSurfaceProperty(surfaceSentence, '湿润', card), true);
  assert.deepEqual(physical(surfaceSentence), []);
  assert.equal(JSON.stringify(card), before);
});

test('常驻墙面水雾的未散去是状态延续，不是已经发生的雾事件', () => {
  for (const text of ['墙面的水雾也没有散去。', '墙面的水雾并未飘散。', '墙面的水雾没有落下。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
    assert.equal(hasSupportedSurfaceProperty(text, '墙面的水雾', card), true, text);
    assert.deepEqual(physical(text), [], text);
  }
  for (const text of ['墙面的水雾散去了。', '墙面的水雾慢慢落在地面。']) {
    assert.ok(physical(text).some(({ identity }) => identity === '常驻表面状态未授权新雾汽事件'), text);
  }
});

test('水雾载体延续是局部语法关系，不能把别的载体、空气或饱和状态带过关', () => {
  for (const text of [
    '瓷砖铺满四面墙，地面微湿。',
    '瓷砖铺满四面墙，台面覆着水雾，显得湿润。',
    '墙面旁的空气湿润。',
    '墙面附近的空气很潮湿。',
    '墙面覆着水雾，空气湿润。',
    '墙面覆着水雾，表面已经湿透。',
    '墙面的水雾没有散去，地面也覆着水雾。',
  ]) assert.ok(physical(text).length > 0, text);
  assert.equal(hasSupportedSurfaceProperty('墙面旁的空气湿润。', '湿润', card), false);
  assert.equal(hasSupportedSurfaceProperty('瓷砖铺满四面墙。表面微湿。', '微湿', card), false);
  assert.equal(hasSupportedSurfaceProperty('瓷砖铺满四面墙，灯光很亮，表面微湿。', '微湿', card), false);
  assert.equal(hasSupportedSurfaceProperty('墙面覆着水雾，只是让这件衣服多了点湿润的柔光。', '湿润', card), false);
  assert.equal(hasSupportedSurfaceProperty('墙面覆着水雾，木板铺满地面，只是让这片白色多了点湿润的柔光。', '湿润', card), false);
  assert.equal(hasSupportedSurfaceProperty('墙面旁的石头湿润而墙面仍有水雾。', '湿润', card), false);
});

test('清洁用品能清除的泛指宾语不冒充现场灰尘，实际灰尘和清洁结果仍校验', () => {
  for (const text of ['清洁用品能洗去灰尘，却填不饱肚子。', '沐浴露可以洗去灰尘。', '洗护用品能洗掉灰尘。']) {
    assert.ok(!physical(text).some(({ identity }) => identity === '磨损或污痕'), text);
  }
  for (const text of ['眼前墙面有灰尘。', '清洁用品洗去了灰尘。', '清洁用品能洗去眼前的灰尘。',
    '清洁用品能洗去墙面上的灰尘。', '清洁用品能洗去灰尘，台面上却有灰尘。']) {
    assert.ok(physical(text).some(({ identity }) => identity === '磨损或污痕'), text);
  }
});

test('同一主体和泛功能分类对其他层级同样生效，不从能力句借出现实污物', () => {
  const other = { levelSlug: 'level-generic-archive', levelFacts: { allowedFacts: [
    '瓷砖铺满整面墙，墙面覆着水雾。地面是木板。台面是金属。室内有抹布。抹布可以擦去灰尘。',
  ] } };
  assert.deepEqual(physical('墙面的水雾也没有散去。', other), []);
  assert.deepEqual(physical('瓷砖铺满整面墙，表面微湿。', other), []);
  assert.deepEqual(physical('抹布可以擦去灰尘。', other), []);
  assert.ok(physical('地面覆着水雾。', other).length);
  assert.ok(physical('台面潮湿。', other).length);
  assert.ok(physical('墙面旁的空气潮湿。', other).length);
  assert.ok(physical('墙面有灰尘。', other).some(({ identity }) => identity === '磨损或污痕'));
  assert.ok(findMaterialBindingIssues('木板铺满整面墙。', other).length);
  assert.ok(!buildSurfacePropertyAuthority(other).bindings.some(({ surface }) => surface === '地面'));
});

test('真实坏稿仍因真错拒绝，不降低字数/文学门槛，不修改四次冻结记录', async () => {
  const issues = physical(narrative);
  assert.ok(!issues.some(({ evidence, identity }) => evidence.includes('多了点湿润的柔光') && identity === '湿润或水迹'));
  assert.ok(!issues.some(({ evidence, identity }) => evidence.includes('墙面的水雾也没有散去') && identity === '物体表面的湿润或水迹'));
  assert.ok(!issues.some(({ evidence, identity }) => evidence.includes('清洁用品能洗去灰尘') && identity === '磨损或污痕'));
  assert.ok(issues.some(({ identity, surface }) => identity === '表面属性缺少同主体来源' && surface === '台面'));
  assert.ok(issues.some(({ identity, evidence }) => identity === '冷热气息' && evidence.includes('凉意顺着脚底')));
  assert.ok(issues.some(({ identity, fragment }) => identity === '无依据的物件缺失结论' && fragment.includes('没有别的补给')));
  const checked = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card, actionText: card.action });
  assert.equal(checked.valid, false);
  const closed = JSON.parse(await readFile(new URL('result.json', directory)));
  assert.equal(closed.textContractVersion, 32);
  assert.equal(closed.budget.used.textCalls, 4);
  assert.equal(closed.machinePassed, false);
  assert.equal(closed.bestNarrative.trim(), narrative.trim());
});
