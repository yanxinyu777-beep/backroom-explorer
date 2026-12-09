import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { findDevelopmentIssues } from './development-quality.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { assembleSourceReviewRepairResponse, buildSourceReviewRepairTask } from './scene-generator.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const report = name => JSON.parse(readFileSync(new URL(
  '../../artifacts/gameplay-validation/observation-material-illustrated-v53-20261111/' + name, import.meta.url), 'utf8'));
const han = value => value.match(/\p{Script=Han}/gu)?.length ?? 0;

test('真实 v53 短章回放：先前通过的缺陷只定位四句，修订不重写其他句和段', () => {
  const { sceneCard, narrative, quality: recorded } = report('017-generated_scene_result.json');
  const { state: { currentScene } } = report('018-text_qualified_before_images.json');
  assert.equal(currentScene.narrative, narrative);
  assert.equal(han(narrative), 663);
  assert.equal(narrative.split(/\n\s*\n/u).length, 4);
  assert.equal(recorded.valid, true);
  assert.deepEqual(recorded.errors, []);

  const validate = scene => validateSimplifiedSceneQuality(scene, { sceneCard, actionText: sceneCard.action });
  const qualityResult = validate(currentScene);
  assert.deepEqual(qualityResult.errors.map(({ code }) => code), ['unsupported_scene_assertion', 'appearance_restatement_loop']);
  assert.equal(qualityResult.errors[0].unsupportedDetails[0].fragment, '胸口的不适感');
  assert.deepEqual(new Set(qualityResult.errors[1].details.map(({ fragment }) => fragment)), new Set(['半透明', '庞大']));
  const task = buildSourceReviewRepairTask(sceneCard, currentScene, { qualityResult });
  assert.equal(task.editUnit, 'sentence');
  assert.deepEqual(task.plan.targets, ['T1', 'T9', 'T10', 'T11']);
  assert.equal(task.plan.minimumNarrativeHan, 620);
  assert.match(task.user, /改写材料中不同的现场关系或人物反应/u);

  // A test double for the editor, never a runtime story or a model receipt.
  const changes = {
    T1: '我睁开眼，蓝色铺满了视野。我一时竟辨不出哪里算近，哪里算远，直到视线落回脚下，才看清自己站在什么地方。',
    T9: '跟着又有几颗海星慢悠悠地浮在海面上。一只螃蟹从不远处爬过，它们动得那样慢，我才看清这不是海浪带来的几点碎光。',
    T10: '巨鲸也缓缓浮出水面。我在海豚跃起时还能一眼收住它的身形，等鲸浮在海面上，目光却得从它的一端扫到另一端。',
    T11: '我差点把那些离开海面的动物也当成水面的一部分。可有的已经跃上砖石路，有的还在海上，陆续把海与路的界线显了出来。',
  };
  const response = { replacements: Object.entries(changes).map(([sentence, text]) => ({ sentence, text })) };
  const { assembly, scene } = assembleSourceReviewRepairResponse(task, response, sceneCard);
  assert.equal(assembly.valid, true);
  const expected = task.plan.spans.toReversed().reduce((body, span) =>
    body.slice(0, span.start) + changes[span.id] + body.slice(span.end), narrative);
  assert.equal(scene.narrative, expected);
  assert.equal(han(scene.narrative), 669);
  assert.deepEqual(validate(scene).errors, []);
});

test('外观重复看同一组命题，不把同词的新发现和对照当重复', () => {
  const source = ['杯子、玻璃碗和玻璃瓶均为半透明。', '储藏室的塑料工具均为半透明。'];
  const observed = [
    '桌上的杯子半透明，我看见了杯沿。',
    '旁边的玻璃碗也半透明，碗口却离我更远。',
    '玻璃瓶是半透明的，背后还是一面空墙。',
  ];
  const repeated = tail => findDevelopmentIssues([...observed, tail].join('\n\n'), source)
    .some(({ code }) => code === 'appearance_restatement_loop');
  assert.equal(repeated('它们全都是半透明状态。'), true);
  assert.equal(repeated('那些储藏室的塑料工具都是半透明的。'), false);
  assert.equal(repeated('它们全都是灯光变暗后才变得半透明的样子。'), false);
  assert.equal(repeated('它们都是半透明的，可是灯灭以后连轮廓也不剩。'), false);
});

test('身体判断只核对当前第一人称的部位和症状，来源、旧事和相邻部位不互借', () => {
  const found = (narrative, result = '') => findUnsupportedSceneAssertions(narrative, {
    result,
    levelFacts: { allowedFacts: ['停留过久的人有时会出现胸口不适。'] },
  }).filter(({ identity }) => identity === '未经结算的身体症状');
  const persistent = '我望向前方，胸口的不适感还没褪尽。';
  assert.equal(found(persistent).length, 1);
  assert.equal(found(persistent, '胃里不适；没有胸口不适。').length, 1);
  assert.equal(found(persistent, '胸部有些不适。').length, 0);
  assert.equal(found(persistent, '胸口刺痛。').length, 1);
  assert.equal(found('我望向前方，胸口一紧，心里又没有底了。').length, 0);
  assert.equal(found('那人胸口不适。我站在原地。').length, 0);
  assert.equal(found('假如那只是旧梦，胸口不适也说得通。').length, 0);
  assert.equal(found('我想起从前加班的某一晚，胸口刺痛，我却还盯着工位上的钟。').length, 0);
});
