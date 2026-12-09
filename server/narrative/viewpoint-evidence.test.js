import test from 'node:test';
import assert from 'node:assert/strict';
import { findViewpointEvidenceIssues } from './viewpoint-evidence.js';

test('报告中的流浪者不能成为现场NPC，原样转述与已存在居民不误拦', () => {
  const card = { levelFacts: { allowedFacts: ['某流浪者用绳子悬挂杏仁水并站在瓶底上。'] } };
  assert.ok(findViewpointEvidenceIssues('我的目光捕捉到那里正有一位流浪者，用绳子悬挂瓶子。', card)
    .some((issue) => issue.code === 'unsupported_direct_observation'));
  assert.deepEqual(findViewpointEvidenceIssues('据报告，某流浪者曾用绳子悬挂杏仁水。', card), []);
  assert.ok(findViewpointEvidenceIssues('旁边，一个流浪者正在用绳子悬挂瓶子。', card).length);
  assert.ok(findViewpointEvidenceIssues('桌子就在中央，我看过去时，一个流浪者正弓着腰。', card).length);
  assert.deepEqual(findViewpointEvidenceIssues('我看到一名流浪者。', { levelFacts: { allowedFacts: [...card.levelFacts.allowedFacts, '这里可以遇见流浪者与居民。'] } }), []);
});
import { formatKnowledgeFrame } from './knowledge-frame.js';
import { buildParagraphEditorPrompt } from './paragraph-editor.js';
import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';

test('内部陈设口述不变成直接观察，外观与无此限制的其他层级不误拦', () => {
  const card = { levelFacts: { allowedFacts: ['望楼四面开敞，顶楼地板内嵌圆形铜板。普通流浪者仅能通过原住民口述得知望楼上的陈设。'], documentedObjects: ['望楼', '铜板', '圆形铜板'] } };
  assert.equal(findViewpointEvidenceIssues('我从巷口看见顶楼那块圆形铜板。', card).length, 1);
  assert.equal(findViewpointEvidenceIssues('望楼立在屋顶之上。据原住民口述，顶楼地板内嵌铜板。', card).length, 0);
  assert.equal(findViewpointEvidenceIssues('我看到铜板。', { levelFacts: { ...card.levelFacts, allowedFacts: ['广场地面嵌着铜板。'] } }).length, 0);
  assert.doesNotMatch(JSON.stringify(extractCurrentVisualEvidence('据原住民口述，顶楼地板内嵌铜板。')), /铜板/u);
  assert.match(formatKnowledgeFrame(card.levelFacts.allowedFacts), /间接材料/u);
  assert.match(buildParagraphEditorPrompt({ targets: [], paragraphs: [] }, card), /间接材料/u);
});

test('纯视觉观察不能把墙地触感写成已经感觉到的事实', () => {
  const card = {
    levelFacts: { allowedFacts: ['墙面与地面铺着白色瓷砖。'], documentedObjects: ['墙面', '地面', '瓷砖'] },
    narrativeActionAuthority: { actionKind: 'observe', capabilityIds: [] },
  };
  assert.ok(findViewpointEvidenceIssues('墙、顶、地色泽一致，触感上也感觉不到差异。', card)
    .some(({ code }) => code === 'unsupported_direct_observation'));
  assert.equal(findViewpointEvidenceIssues('墙、顶、地色泽一致。', card).length, 0);
  assert.equal(findViewpointEvidenceIssues('瓷砖上覆着水雾，摸上去应该是滑的。', card).length, 0);
  assert.ok(findViewpointEvidenceIssues('瓷砖摸上去是滑的。', card).length);
  assert.ok(findViewpointEvidenceIssues('墙面的手感很凉，摸上去应该是滑的。', card).length);
});

test('会字触摸预测没有建立当前触感，不借预测遮掉前后真正触感', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺白色瓷砖。'] },
    narrativeActionAuthority: { actionKind: 'observe', capabilityIds: [] } };
  for (const text of ['瓷砖摸上去会滑。', '瓷砖摸上去可能很滑。']) {
    assert.equal(findViewpointEvidenceIssues(text, card).length, 0, text);
  }
  for (const text of ['瓷砖摸上去很滑。', '墙面的触感很凉，摸上去会滑。',
    '瓷砖摸上去会滑但摸上去很凉。', '瓷砖摸上去可能很滑，墙面的手感很凉。']) {
    assert.ok(findViewpointEvidenceIssues(text, card).length, text);
  }
});
