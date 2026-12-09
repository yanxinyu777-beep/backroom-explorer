import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { currentNarrativeText, projectNarrativeMemorySpans } from './memory-marker.js';
import { inspectCharacterMemories } from './character-memory.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { findViewpointEvidenceIssues } from './viewpoint-evidence.js';
import { findSurfacePropertyBindingIssues, hasSupportedSurfaceProperty } from './material-evidence.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

const directory = new URL('../../artifacts/text-validation/entry-memory-v30-20261019/', import.meta.url);
const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
const repaired = JSON.parse(await readFile(new URL('10-repair_inspection.json', directory))).narrative;
const actionCodes = text => findNarrativeActionViolations(text, card.narrativeActionAuthority).map(({ code }) => code);

test('真实往事只提取以前出租屋至现在之前，不能吞掉前置洗手台观察或当前饥饿', () => {
  const result = inspectCharacterMemories(repaired, card.protagonist);
  assert.deepEqual(result.errors, []); assert.equal(result.episodes.length, 1);
  const episode = result.episodes[0]; assert.ok(episode.text.startsWith('以前在出租屋'));
  assert.ok(episode.text.includes('那时我只想着项目做完'));
  assert.equal(repaired.slice(episode.start, episode.end), episode.text);
  assert.ok(!episode.text.includes('瓶身')); assert.ok(!episode.text.includes('现在困得'));
  const current = currentNarrativeText(repaired);
  assert.ok(current.includes('瓶身被雾气裹着')); assert.ok(current.includes('现在困得要命'));
  assert.ok(!current.includes('以前在出租屋'));
  const mixed = '我拿起美工刀才想起小时候，父亲把刀锁在柜里。现在我扶着墙。';
  assert.ok(currentNarrativeText(mixed).includes('我拿起美工刀'));
  assert.ok(currentNarrativeText(mixed).includes('现在我扶着墙'));
  assert.ok(actionCodes(mixed).includes('unchosen_pickup_action'));
  assert.ok(actionCodes(mixed).includes('unchosen_contact_action'));
  assert.ok(projectNarrativeMemorySpans(mixed).past.every(span => !span.text.includes('现在')));
});

test('后置想象、估计与温度主语不变成玩家接触；已接触后再猜仍必须拒绝', () => {
  for (const text of ['踩上去的脚感也能想象出几分凉意。', '摸上去估计很凉。',
    '十七摄氏度的室内温度裹着凉意，贴在皮肤上。', '17摄氏度的室内温度裹着凉意，贴在皮肤上。']) {
    assert.deepEqual(actionCodes(text), [], text);
  }
  assert.deepEqual(findViewpointEvidenceIssues('瓷砖摸上去估计很凉。', card), []);
  for (const text of ['我踩上去，才想象母亲的叮嘱。', '我摸上去，估计这种瓷砖很贵。',
    '指尖贴在墙面上，我想应该没事。', '十七摄氏度的室内温度裹着我，我把手贴在墙面。']) {
    assert.ok(actionCodes(text).length > 0, text);
  }
  assert.ok(findViewpointEvidenceIssues('墙面的手感很凉，摸上去估计还很滑。', card).length > 0);
});

test('源中同载体薄雾的湿润外观与永久光滑洁净成立，地面、水滴和未知物品不借用', () => {
  for (const text of ['让整面墙显得湿漉漉的。', '墙面的瓷砖永远光洁如新。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
    assert.equal(hasSupportedSurfaceProperty(text, text, card), true, text);
  }
  for (const text of ['地面显得湿漉漉的。', '墙面已经湿透。', '墙面看起来浸透了水。',
    '墙面湿淋淋，水珠滴下来。', '光滑的地砖同样覆着浅淡水雾。', '所有物品都保持着干净的模样。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, card).length > 0, text);
  }
  const other = { levelFacts: { allowedFacts: ['木门覆着薄水雾。墙面粗糙。'] } };
  assert.deepEqual(findSurfacePropertyBindingIssues('木门看起来湿漉漉的。', other), []);
  assert.ok(findSurfacePropertyBindingIssues('墙面显得湿漉漉的。', other).length > 0);
});

test('修正局部误判不等于真实坏稿过关，重复与地面借雾仍拒绝', () => {
  const quality = validateSimplifiedSceneQuality({ narrative: repaired }, { sceneCard: card, actionText: card.action });
  assert.equal(quality.valid, false);
  assert.ok(quality.errors.some(({ code }) => code === 'semantic_conclusion_repetition'));
  assert.ok(quality.errors.some(({ code, unsupportedDetails }) => code === 'unsupported_scene_assertion'
    && unsupportedDetails.some(({ surface, property }) => surface === '地面' && property === 'film')));
  assert.ok(!quality.errors.some(({ code }) => code === 'character_memory_scope'));
});

test('入场本身不提供眩晕等症状；原人物状态或明确结算已有同症状才可承接', () => {
  for (const text of ['切入的眩晕感刚刚退去。', '切入造成的耳鸣还在。', '掉入后我感到恶心。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '新增的切入身体症状'), text);
  }
  const established = { ...card, previousContext: '人物原有耳鸣，保持清醒。' };
  assert.ok(!findUnsupportedSceneAssertions('切入造成的耳鸣还在。', established)
    .some(({ identity }) => identity === '新增的切入身体症状'));
  for (const text of ['我没有切入后的眩晕感。', '如果切入之后仍有眩晕，就先观察。',
    '我想起切入前，在出租屋生病时感到恶心。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '新增的切入身体症状'), text);
  }
});
