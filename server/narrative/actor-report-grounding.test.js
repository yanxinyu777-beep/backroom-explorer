import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { findNarrativeActionViolations } from './action-authority.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [],
  inventoryItems: [], sceneObjects: ['铜铃', '石灯', '绳圈'] };
const errors = text => validateSimplifiedSceneQuality({ narrative: text }, {
  sceneCard: { narrativeActionAuthority: authority },
}).errors;
const restraint = text => errors(text).filter(({ code }) => code === 'restraint_report_loop');

test('真实657字稿：按自己的胃和物件立在边缘不冒充设备操作或第二次主人公站位', () => {
  const root = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/', import.meta.url);
  const cardFile = new URL('001-scene_card.json', root), draftFile = new URL('025-repair_inspection.json', root);
  const cardBytes = readFileSync(cardFile), draftBytes = readFileSync(draftFile);
  const card = JSON.parse(cardBytes).sceneCard, narrative = JSON.parse(draftBytes).narrative;
  assert.ok(narrative.includes('我下意识抬手按了按自己的胃'));
  assert.ok(narrative.includes('沐浴露和洗发水安静地立在边缘'));
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card });
  assert.ok(!result.errors.some(({ code }) => code === 'unchosen_device_operation'));
  assert.ok(!result.errors.some(({ code }) => code === 'restraint_report_loop'));
  for (const [file, bytes] of [[cardFile, cardBytes], [draftFile, draftBytes]]) {
    assert.equal(crypto.createHash('sha256').update(readFileSync(file)).digest('hex'),
      crypto.createHash('sha256').update(bytes).digest('hex'));
  }
});

test('身体目标胃与胃部一致，不能借胃字放过真正按键、附属开关或瓶盖操作', () => {
  for (const text of ['我下意识抬手按了按自己的胃。', '我按了按自己的胃。',
    '我抬手按了按胃部。', '我按着自己的胃。']) {
    assert.ok(!findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_device_operation'), text);
  }
  for (const text of ['我下意识抬手按了按自己的胃，随后按下按钮。',
    '我下意识抬手按了按自己的胃然后按下开关。',
    '我按了按自己的胃的开关。', '我按了按自己的胃，然后拧开瓶盖。',
    '我按了按自己的胃又拧开瓶盖。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_device_operation'), text);
  }
});

test('一条主人公站位与多个已知物件位置不能凑成守规循环', () => {
  for (const text of ['我站在边缘。\n\n铜铃安静地立在边缘。\n\n石灯立在池边。',
    '我仍旧站在原地，没有挪动脚步。\n\n铜铃停在原地。',
    '我站在边缘。\n\n铜铃立在边缘，没有移动。\n\n石灯停在原地，没有前进。']) {
    assert.deepEqual(restraint(text), [], text);
  }
});

test('真正跨段的主人公否定行动与重复站位仍拒绝，物件主语后明确我仍独立检查', () => {
  for (const text of ['我仍旧站在原地，没有挪动脚步。\n\n我停在边缘，不敢前进。',
    '我没有移动。\n\n我没有触碰。',
    '铜铃立在边缘，我不敢前进。\n\n石灯停在池边，我没有移动。']) {
    assert.ok(restraint(text).length, text);
  }
});

test('物件和他人的否定动作不算主人公，明确回到我之后的重复仍拒绝', () => {
  assert.deepEqual(restraint('铜铃停在边缘，没有移动。\n\n石灯立在原地，没有前进。'), []);
  assert.deepEqual(restraint('店员不敢前进。\n\n他没有触碰墙面。'), []);
  assert.ok(restraint('铜铃没有移动，我只看。\n\n店员不敢前进，我不再猜。').length);
});
