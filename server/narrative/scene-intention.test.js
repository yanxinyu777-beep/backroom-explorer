import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSceneIntention, RETIRED_STYLE_EXAMPLES } from './scene-intention.js';
import { buildNarrativePrompt } from '../domain/scene-card.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('愿望跟随当前行动，不因身在商店永远只写补给', () => {
  const card = { action: '观察通道连接的方向', levelFacts: { allowedFacts: ['商店入口有售货机。'] } };
  assert.match(buildSceneIntention(card).intention, /路线/u);
  assert.doesNotMatch(buildSceneIntention(card).intention, /补给/u);
  assert.match(buildSceneIntention({ ...card, action: '休息' }).intention, /片刻喘息/u);
});

test('连续回合不再次注入固定示范，初稿照抄示范必须被查出', () => {
  const card = { action: '观察设备', isFirstEntry: true, levelFacts: { allowedFacts: ['商店入口有售货机。'] } };
  const example = RETIRED_STYLE_EXAMPLES[0];
  const result = validateSimplifiedSceneQuality({ narrative: example }, { sceneCard: card });
  assert.ok(result.errors.some((issue) => issue.code === 'style_example_copy'));
  const continued = { ...card, isFirstEntry: false };
  assert.equal(buildSceneIntention(continued).example, '');
  assert.equal(buildSceneIntention(card).example, '');
  assert.doesNotMatch(buildNarrativePrompt(card, card.levelFacts), /原创语气示范|最初吸引我的是便利/u);
  assert.doesNotMatch(buildNarrativePrompt(continued, continued.levelFacts), /原创语气示范|最初吸引我的是便利/u);
  assert.doesNotMatch(buildNarrativePrompt(card, card.levelFacts), /人物立足点/u);
  const confirmedNeed = { ...card, protagonist: { currentNeed: '想有个能稍歇一会儿的地方' } };
  assert.match(buildNarrativePrompt(confirmedNeed, card.levelFacts), /人物立足点.*想有个能稍歇一会儿的地方/u);
  assert.doesNotMatch(buildNarrativePrompt(card, card.levelFacts), /六段推进|恰好六段|第5段必须/u);
});

test('不因水、商店或森林关键词强制美景有危险、熟悉变陌生或反复犹豫', () => {
  const intents = ['白瓷砖上覆着薄水雾。', '商店有货架。', '森林里有草地。', '室内有桌子。'].map(fact =>
    buildSceneIntention({ action: '观察周围', levelFacts: { allowedFacts: [fact] } }));
  assert.equal(new Set(intents.map(value => value.intention)).size, 1);
  assert.ok(intents.every(value => value.example === ''));
  assert.ok(intents.every(value => !/深处的风险|既亲切又疏离|愿意相信|份谨慎/u.test(value.intention)));
  assert.match(intents[0].intention, /实际结算|来源/u);
});
