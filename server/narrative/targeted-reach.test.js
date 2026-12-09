import test from 'node:test';
import assert from 'node:assert/strict';
import { findNarrativeActionViolations } from './action-authority.js';

const observe = { actionKind: 'observe', canRelocate: false, capabilityIds: [],
  activeItems: [], inventoryItems: [], sceneObjects: ['海星', '海水', '水池', '扶手'] };
const contact = (text, authority = observe) => findNarrativeActionViolations(text, authority)
  .find(({ code }) => code === 'unchosen_contact_action')?.details ?? [];

test('真实开局反例：没有捧到对象也已经试探，不是观察授权', () => {
  const original = '我试着伸手去捧那只落在砖面上的海星';
  const text = `${original}，手掌合拢的瞬间，哪里有什么海星，只有一手带着咸味的海水。`;
  assert.deepEqual(contact(text), [original]);
  assert.deepEqual(contact(text, { ...observe, actionKind: 'touch', capabilityIds: ['touch-object'] }), []);
});

test('相同动作语法也拦其他物体，不放宽搜寻授权和否定后真实接触', () => {
  for (const text of ['我探手去接栏杆旁滴落的水。', '我舀起一捧池水。', '没有起身，随后伸手去抓扶手。',
    '我没有走动随后伸手去捧那块石头。']) {
    assert.equal(contact(text).length, 1, text);
    assert.equal(contact(text, { ...observe, actionKind: 'search' }).length, 1, text);
  }
});

test('未行动的想法、彻底否认、已知条件、引文、他人和私人姿态不误拦', () => {
  for (const text of ['我想伸手去捧那只海星。', '我没有伸手去捧海星。', '如果伸手去捧海星，手里只会剩海水。',
    '那人伸手去接从雨檐下来的水。', '“我伸手去捧它。”那人说。', '我伸手托住自己的下巴。',
    '我想象自己捧起一捧水。', '现实里，我试着伸手去捧水盆里的鱼。']) {
    assert.deepEqual(contact(text), [], text);
  }
});
