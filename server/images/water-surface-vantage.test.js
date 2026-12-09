import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findAboveWaterVantage, WATER_SURFACE_VANTAGE_MARKER } from './current-scene-evidence.js';
import { buildEmergencyGeneratedPromptSpecs, buildStableGeneratedPromptSpecs } from '../backrooms.js';
import { enforceObservedObjectAuthority } from './scene-visual-review.js';

test('真实海面回合：全景、脚下表面和临水近景保留同一水上站位', async () => {
  const { state } = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/observation-material-illustrated-v53-20261111/018-text_qualified_before_images.json', import.meta.url), 'utf8'));
  const frames = buildStableGeneratedPromptSpecs(state.currentLevel, { ...state.currentScene });
  assert.equal(frames.length, 3);
  assert.match(frames[0].prompt, /^广角全景，同时交代砖石路与周边水面/u);
  assert.match(frames[1].prompt, /^砖石表面特写/u);
  assert.match(frames[2].prompt, /^砖石路临水一侧的近景/u);
  assert.match(frames[0].prompt, /巨鲸/u);
  assert.match(frames[1].prompt, /阳光/u);
  assert.match(frames[2].prompt, /水痕擦着石砖路的边缘/u);
  for (const frame of frames.slice(1)) assert.doesNotMatch(frame.prompt, /巨鲸|海豚|海星|生灵|浅蓝|跨水线/u);
  for (const frame of frames) {
    if (frame.slot===1) {
      assert.match(frame.prompt, /垂直俯拍.*四边/u);
      assert.doesNotMatch(frame.prompt,/砖石路|水上站位/u);
    } else assert.match(frame.prompt, /机位固定于砖石路的水上站位/u);
    assert.ok(frame.visualSpec.evidenceText.includes(WATER_SURFACE_VANTAGE_MARKER+'，站位是砖石路'));
    assert.match(frame.visualSpec.evidenceText, /巨鲸/u);
    assert.equal(frame.visualSpec.evidenceText, frames[0].visualSpec.evidenceText);
    assert.equal(frame.visualSpec.semanticContract.digest, frames[0].visualSpec.semanticContract.digest);
  }
  assert.equal(new Set(frames.map(frame => frame.prompt)).size, 3);
});

test('临水异层：只给窄镜头各自可见的属性，远物与它的颜色只留在全景和终审', () => {
  const level = { slug: 'any-walkway-fixture', label: '异层' };
  const context = { actionText: '原地观察水面', narrative: '我站在一座栈桥上。脚下是灰色木板。栈桥一侧贴着水面。'
    + '近处的水面呈淡绿色。柔和的天光洒在桥面上。远处有一座红色砖塔。塔身映在水面上。岸上立着一颗棕榈。' };
  for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
    const [wide, surface, edge] = build(level, context);
    assert.match(wide.prompt, /红色砖塔/u);
    assert.match(wide.prompt, /棕榈全场最多1个/u);
    assert.equal(surface.visualSpec.focusObject, '木板');
    assert.equal(edge.visualSpec.focusObject, '栈桥');
    for (const narrow of [surface, edge]) {
      assert.match(narrow.prompt, /灰色木板.*柔和的天光/u);
      assert.doesNotMatch(narrow.prompt, /红色|砖塔|棕榈/u);
      assert.match(narrow.visualSpec.evidenceText, /砖塔.*棕榈/u);
    }
    assert.doesNotMatch(surface.prompt, /淡绿|贴着水面/u);
    assert.match(edge.prompt, /栈桥一侧贴着水面；近处的水面呈淡绿色/u);
  }
});

test('从桥上远望不等于桥边贴水；材质不明不借用水面或远处设施', () => {
  const [, surface, near] = buildStableGeneratedPromptSpecs({ slug: 'any-distant-water', label: '异层' }, {
    actionText: '原地观察水面', narrative: '我站在桥面上。远处的海面平静。水面没有波浪。远处的窗户亮着红光。',
  });
  assert.match(surface.prompt, /桥面脚下表面特写/u);
  assert.match(near.prompt, /桥面的近景，水面按正文所述位置/u);
  assert.match(near.prompt, /水面静止平整/u);
  for (const shot of [surface, near]) assert.doesNotMatch(shot.prompt, /可见材质：水面|临水一侧|窗户|红光/u);
});

test('不是层号规则：一般临水桥面可取景，往事、愿望、其他人和本轮真实下潜不给水上机位', () => {
  const action = '原地观察水面'; const water = '近处是一片海面。';
  assert.deepEqual(findAboveWaterVantage('我站在一座栈桥上，望着海面。', action, water), { support: '栈桥', material: '' });
  for (const narrative of ['现实里，我站在栈桥上，看着海面。\n\n眼前却是海底。', '如果我站在栈桥上，便能看到这片海面。',
    '那人站在栈桥上。', '我站在栈桥上，随后我潜入了水里。', '我站在栈桥上，随后潜入了水里。',
    '我站在栈桥上。随后，我从桥上跃进了海里。']) {
    assert.equal(findAboveWaterVantage(narrative, action, water), null, narrative);
  }
  for (const narrative of ['我站在栈桥上，我并没潜入水里。', '我站在栈桥上，随后我看见别人潜入水里。',
    '我站在栈桥上，如果我潜入水里，会失去方向。', '我站在栈桥上，岸边的游客看着水面，随后潜入水里。']) {
    assert.deepEqual(findAboveWaterVantage(narrative, action, water), { support: '栈桥', material: '' }, narrative);
  }
  assert.equal(findAboveWaterVantage('我站在栈桥上。', '走到桥边下潜', water), null);
});

test('原像素已见跨水线就拒绝；水上机位能看到水里物体不等于跨水线', () => {
  const review = observed => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  const source = `${WATER_SURFACE_VANTAGE_MARKER}，站位是桥面；平静水面。`;
  assert.equal(enforceObservedObjectAuthority(review('半水下视角，水上与水下同时入镜。'), source).valid, false);
  assert.equal(enforceObservedObjectAuthority(review('画面是水上和水下分屏。'), source).valid, false);
  assert.equal(enforceObservedObjectAuthority(review('从上向下，水里可看见一条鱼。'), source).valid, true);
  assert.equal(enforceObservedObjectAuthority(review('从桥上俯视，水上与水下同时可见一块半水下的木板。'), source).valid, true);
  assert.equal(enforceObservedObjectAuthority(review('并非水下镜头，从桥上俯视。'), source).valid, true);
  assert.equal(enforceObservedObjectAuthority(review('水下视角。'), '本次已实际下潜。').valid, true);
});

test('已完成的收脚动作可定机位；三图分别交代整体、表面和接水处，远物属性不跨镜头', () => {
  const actionText='原地观察四周';
  const narrative='面前是一条窄窄的砖石路。我把脚往砖石路上收了收，鞋底踩在砖面上。灰白砖块间还嵌着细细的水泥缝。几块碎砖半浮在海面上。'
    +'一头巨大的鲸鱼缓缓浮出水面，浅蓝的身躯在太阳底下泛着透亮的光。';
  const shots=buildStableGeneratedPromptSpecs({slug:'independent-coastal-passage',label:'取景样本'},{narrative,actionText});
  assert.match(shots[0].prompt,/鲸鱼[^。；]*浅蓝[^。；]*透亮/u);
  assert.doesNotMatch(shots[0].prompt,/鞋底|水泥缝/u);
  assert.match(shots[1].prompt,/砖石表面特写.*垂直俯拍.*灰白砖块/u);
  assert.doesNotMatch(shots[1].prompt,/砖石路|水上站位/u);
  assert.match(shots[1].visualSpec.evidenceText,/站位是砖石路/u);
  assert.match(shots[2].prompt,/临水一侧.*碎砖半浮在海面上/u);
  for(const s of shots.slice(1)) assert.doesNotMatch(s.prompt,/鲸鱼|浅蓝的身躯/u);
  for(const n of ['我打算把脚往砖石路上收了收。','如果我把脚往砖石路上收了收。','那人把脚往砖石路上收了收。',
    '现实里，我把脚往砖石路上收了收。','我把脚往砖石路上收了收，随后我跳入了水中。'])
    assert.equal(findAboveWaterVantage(n,actionText,'近处有海面'),null,n);
});
