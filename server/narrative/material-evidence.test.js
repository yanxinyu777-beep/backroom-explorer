import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findMaterialBindingIssues, findSurfacePropertyBindingIssues, hasSupportedSurfaceProperty } from './material-evidence.js';
import * as materialEvidence from './material-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

test('v44真实台面同样干净按直接属性连接进入既有可见主体权限，不改原稿原卡', async () => {
  const directory = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/', import.meta.url);
  const rawCard = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const rawDraft = await readFile(new URL('005-draft_inspection.json', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(rawCard);
  const { narrative } = JSON.parse(rawDraft);
  assert.ok(narrative.includes('我的目光扫过洗手台，台面同样干净得发亮'));
  assert.ok(!findSurfacePropertyBindingIssues(narrative, card)
    .some(issue => issue.property === 'clean' && issue.fragment === '台面同样干净得发亮'));
  assert.ok(!materialEvidence.buildSurfacePropertyAuthority(card).bindings.some(binding =>
    binding.predicate === 'clean' && binding.carrier === '洗手台'));
  for (const value of ['我的目光扫过洗手台，桌面同样干净得发亮。',
    '洗手台旁边的纸箱同样干净得发亮。']) {
    assert.ok(findSurfacePropertyBindingIssues(value, card).some(issue => issue.property === 'clean'), value);
  }
  const otherPredicate = '洗手台照着干净的镜子。';
  assert.equal(hasSupportedSurfaceProperty(otherPredicate, otherPredicate, card), false);
  assert.ok(!materialEvidence.buildSurfacePropertyAuthority({ levelFacts: { allowedFacts: [otherPredicate] } })
    .bindings.some(binding => binding.predicate === 'clean' && binding.carrier === '洗手台'));
  const absent = '洗手台同样并不干净。';
  assert.ok(!materialEvidence.buildSurfacePropertyAuthority({ levelFacts: { allowedFacts: [absent] } })
    .bindings.some(binding => binding.predicate === 'clean'));
  assert.equal(hasSupportedSurfaceProperty(absent, absent, card), false);
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('005-draft_inspection.json', directory), 'utf8'), rawDraft);
});

test('v43真实雾载体：013的感知和数量修饰不变成物名，022保持同段墙面指代', async () => {
  const directory = new URL('../../artifacts/gameplay-validation/focused-illustrated-v42-20261030/', import.meta.url);
  const raw = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(raw);
  const before = JSON.stringify(card);
  const authority = materialEvidence.buildSurfacePropertyAuthority(card);
  assert.ok(authority.bindings.some(b => b.predicate === 'film' && b.carrier === '墙面' && b.kind === 'source-observation'));
  for (const file of ['013-model_response.json', '022-model_response.json']) {
    const { response } = JSON.parse(await readFile(new URL(file, directory), 'utf8'));
    const paragraph = response.split(/\n\s*\n/u)[1];
    const claim = materialEvidence.parseSurfaceFilmCarrier({ evidence: paragraph,
      index: paragraph.indexOf('水雾'), fragment: '水雾' }, { materialBindings: authority.materialBindings });
    assert.equal(claim?.name, '墙面', file);
    assert.equal(paragraph.slice(claim.carrierStart, claim.carrierEnd), claim.carrierText);
    assert.equal(hasSupportedSurfaceProperty(paragraph, '水雾', card), true, file);
    assert.ok(!findSurfacePropertyBindingIssues(paragraph, card).some(issue => issue.property === 'film'), file);
  }
  assert.equal(JSON.stringify(card), before);
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), raw);
});

test('v43真实雾载体：只继承相邻同段唯一的当前载体，不穿越新段、过去、异区和竞争主体', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆有水雾。'] } };
  for (const narrative of ['墙面铺着瓷砖。表面蒙着一层水雾。',
    '我用目光沿着墙面扫过去，表面蒙着一层水雾。']) {
    assert.equal(hasSupportedSurfaceProperty(narrative, '水雾', card), true, narrative);
    assert.ok(!findUnsupportedSceneAssertions(narrative, card).some(issue => issue.identity === '新增的水雾'), narrative);
  }
  for (const narrative of ['墙面铺着瓷砖。\n\n表面蒙着一层水雾。',
    '从前墙面铺着瓷砖。表面蒙着一层水雾。',
    '过去墙面铺着瓷砖。表面蒙着一层水雾。',
    '以前墙面铺着瓷砖。表面蒙着一层水雾。',
    '另一间房的墙面铺着瓷砖。表面蒙着一层水雾。',
    '隔壁房间的墙面铺着瓷砖。表面蒙着一层水雾。',
    '墙面铺着瓷砖。地面清晰可见，表面蒙着一层水雾。',
    '墙面铺着瓷砖。瓶子放在台边，表面蒙着一层水雾。',
    '墙面和地面都铺着瓷砖，表面蒙着一层水雾。']) {
    assert.equal(hasSupportedSurfaceProperty(narrative, '水雾', card), false, narrative);
  }
  for (const evidence of ['能感到一层稀薄的水雾覆在表面。', '一层稀薄的水雾覆在表面。']) {
    assert.equal(materialEvidence.parseSurfaceFilmCarrier({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }), null, evidence);
  }
});

test('膜载体纯解析仅绑定精确名词与修饰跨度，不给修饰语真实性授权', () => {
  assert.equal(typeof materialEvidence.parseSurfaceFilmCarrier, 'function');
  const materialBindings = [{ surface: '墙面', material: '瓷砖', sourceText: '墙面铺着瓷砖。', kind: 'legacy-source' }];
  const before = structuredClone(materialBindings);
  for (const modifier of ['一层稀薄均匀的', '一层均匀稀薄的', '一层看不出厚薄的', '一层有毒的']) {
    const evidence = `这片瓷砖表面覆着${modifier}水雾`;
    const index = evidence.indexOf('水雾');
    const claim = materialEvidence.parseSurfaceFilmCarrier({ evidence, index, fragment: '水雾' }, { materialBindings });
    assert.equal(claim.name, '墙面');
    assert.equal(claim.role, 'static-predicate');
    assert.equal(evidence.slice(claim.carrierStart, claim.carrierEnd), claim.carrierText);
    assert.equal(claim.carrierText, '这片瓷砖表面');
    assert.equal(evidence.slice(claim.modifierStart, claim.modifierEnd), modifier);
    assert.equal(claim.modifierText, modifier);
    assert.equal(claim.bindingOnly, true);
    assert.equal(claim.grantsModifierAuthority, false);
  }
  assert.deepEqual(materialBindings, before);
});

test('膜名词指代只剥语法指示词，完整产品载体与边沿范围不合并', () => {
  assert.equal(typeof materialEvidence.parseSurfaceFilmCarrier, 'function');
  for (const [evidence, expected, part] of [
    ['这面墙边沿上的水雾仍未散去', '墙面', 'edge'],
    ['这个洗发水瓶身上的水雾仍未散去', '洗发水瓶身', undefined],
    ['那片瓷砖上的水雾仍未散去', '墙面', undefined],
    ['墙面瓷砖上的水雾仍未散去', '墙面', undefined],
    ['墙面的瓷砖上的水雾仍未散去', '墙面', undefined],
  ]) {
    const materialBindings = [{ surface: '墙面', material: '瓷砖', sourceText: '墙面铺着瓷砖。', kind: 'legacy-source' }];
    const claim = materialEvidence.parseSurfaceFilmCarrier({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }, { materialBindings });
    assert.equal(claim.name, expected, evidence);
    assert.equal(claim.surfacePart, part, evidence);
    assert.equal(claim.role, 'nominal-reference');
    assert.equal(evidence.slice(claim.carrierStart, claim.carrierEnd), claim.carrierText);
  }
  for (const evidence of ['墙边的瓶身上的水雾', '墙面的瓶身上的水雾', '墙边的瓷砖上的水雾']) {
    const claim = materialEvidence.parseSurfaceFilmCarrier({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' });
    assert.notEqual(claim?.name, '墙面', evidence);
  }
});

test('裸材料多载体或无当前材料依据时保持未知，关系修饰中的另一载体不能被抹掉', () => {
  assert.equal(typeof materialEvidence.parseSurfaceFilmCarrier, 'function');
  const evidence = '这片瓷砖上覆着一层稀薄均匀的水雾';
  for (const materialBindings of [[], [
    { surface: '墙面', material: '瓷砖', sourceText: '墙面铺着瓷砖。', kind: 'legacy-source' },
    { surface: '地面', material: '瓷砖', sourceText: '地面铺着瓷砖。', kind: 'legacy-source' },
  ], [{ surface: '墙面', material: '瓷砖', sourceText: '过去在另一间房间里，墙面铺着瓷砖。', kind: 'legacy-source' }]]) {
    const claim = materialEvidence.parseSurfaceFilmCarrier({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }, { materialBindings });
    assert.equal(claim.name, null);
  }
  const nested = '墙面覆着一层瓶身上的水雾';
  assert.equal(materialEvidence.parseSurfaceFilmCarrier({ evidence: nested, index: nested.indexOf('水雾'), fragment: '水雾' }), null);
});

test('膜共享载体绑定实际进入物性门，但不替其他属性建立全图裸材料别名', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆着稀薄的水雾。'] } };
  for (const text of ['这片瓷砖表面覆着一层稀薄均匀的水雾。', '这片瓷砖上的水雾仍未散去。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, card), true, text);
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
  }
  assert.equal(hasSupportedSurfaceProperty('这片瓷砖表面挂着水珠。', '这片瓷砖表面挂着水珠。', card), false);
});

test('膜事件局部负词链保留偶奇性，不把不确定性或后半真实事件洗掉', () => {
  for (const tail of ['没有不开始凝结', '不是没有开始凝结', '并非没有凝结', '没有不再流动']) {
    const evidence = `这片瓷砖上的水雾${tail}`;
    assert.equal(materialEvidence.hasPositiveFilmEvent({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }), true, tail);
  }
  for (const tail of ['没有开始凝结', '不会继续流动', '并非没有不凝结', '未必不凝结', '不一定没有流动', '并非不可能凝结']) {
    const evidence = `这片瓷砖上的水雾${tail}`;
    assert.equal(materialEvidence.hasPositiveFilmEvent({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }), false, tail);
  }
  const card = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆有水雾。'] } };
  for (const text of ['这片瓷砖上的水雾没有不开始凝结。', '这片瓷砖上的水雾没有凝结，却缓缓流动。',
    '这片瓷砖上的水雾未必会流动，但它已经凝结。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => /雾汽事件|新增的水雾/u.test(issue.identity)), text);
  }
});

test('句首第一人称明确感知职责不变为物名，不剥他人动作或不确定职责', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆有水雾。'] } };
  for (const text of ['我看见瓷砖上的水雾仍未散去。', '我看到这片瓷砖表面覆着薄雾。',
    '我注意到这片瓷砖表面覆着一层稀薄均匀的水雾。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, card), true, text);
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '新增的水雾'), text);
  }
  for (const text of ['我看见这个洗发水瓶身上的水雾。', '我看到这片地面表面覆着水雾。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => /水雾|表面属性/u.test(issue.identity)), text);
  }
  const materialBindings = materialEvidence.buildSurfacePropertyAuthority(card).materialBindings;
  for (const evidence of ['他看见瓷砖上的水雾', '我没看见瓷砖上的水雾', '我希望看到瓷砖上的水雾',
    '我看见他拿起瓷砖上的水雾']) {
    const parsed = materialEvidence.parseSurfaceFilmCarrier({ evidence, index: evidence.indexOf('水雾'), fragment: '水雾' }, { materialBindings });
    assert.notEqual(parsed?.name, '墙面', evidence);
  }
});

test('film运动支持保留完整当前来源、命名载体和部位，不由空surfaces互证', () => {
  const current = { levelFacts: { allowedFacts: ['墙面上覆有水雾。墙面上的水雾正在流动。'] } };
  const text = '墙面上覆有水雾，墙面上的水雾正在流动。';
  assert.equal(hasSupportedSurfaceProperty(text, text, current), true);
  assert.ok(!findUnsupportedSceneAssertions(text, current).some(issue => /水雾|雾汽事件/u.test(issue.identity)));
  const authority = materialEvidence.buildSurfacePropertyAuthority(current);
  const [flow] = authority.motions.filter(motion => motion.predicate === 'flow');
  assert.ok(flow.sourceText.includes('墙面上的水雾正在流动'));
  assert.equal(flow.kind, 'legacy-source');
  assert.deepEqual(flow.carriers, [{ surface: '墙面', carrier: '墙面' }]);
  for (const fact of ['墙面上覆有水雾。过去在墙面上的水雾正在流动。',
    '墙面上覆有水雾。另一间房间里，墙面上的水雾正在流动。',
    '墙面上覆有水雾。如果开灯，墙面上的水雾开始流动。',
    '墙面上覆有水雾。墙面上的水雾正在凝结。',
    '墙面上覆有水雾。墙面边缘上的水雾正在流动。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, { levelFacts: { allowedFacts: [fact] } }), false, fact);
  }
  const bottles = { levelFacts: { allowedFacts: ['洗发水瓶身上覆有水雾。杏仁水瓶身上覆有水雾。洗发水瓶身上的水雾正在流动。'] } };
  const other = '杏仁水瓶身上覆有水雾，杏仁水瓶身上的水雾正在流动。';
  assert.equal(hasSupportedSurfaceProperty(other, other, bottles), false);
  assert.ok(findUnsupportedSceneAssertions(other, bottles).some(issue => /水雾|雾汽事件/u.test(issue.identity)));
});

test('v38真实同句墙面薄雾及白瓷砖复述保留同载体支持，不改原卡或已失败正文', async () => {
  const directory = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const rawCard = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const rawBody = await readFile(new URL('best-narrative.txt', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(rawCard);
  const before = structuredClone(card);
  const sentence = rawBody.match(/墙面上覆着[^。]+。/u)?.[0];
  assert.equal(sentence, '墙面上覆着一层薄薄的水雾，雾气匀匀地贴在瓷砖上，在灯光下泛着淡银的光，干净得挑不出一丝瑕疵。');
  const fragment = '墙面上覆着一层薄薄的水雾';
  assert.equal(hasSupportedSurfaceProperty(sentence, fragment, card), true);
  assert.deepEqual(findSurfacePropertyBindingIssues(sentence, card), []);
  assert.ok(!findUnsupportedSceneAssertions(sentence, card).some(issue => /湿润|水迹|水雾/u.test(issue.identity)));
  assert.deepEqual(card, before);
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('best-narrative.txt', directory), 'utf8'), rawBody);
});

test('同句薄雾材质复述必须先有本句同载体和独立来源材质，不能借雾或载体名捐赠', () => {
  const card = { levelFacts: { allowedFacts: ['墙面均铺着白色瓷砖。瓷砖上始终覆有水雾。'] } };
  const text = '墙面覆有水雾，雾气均匀地贴在瓷砖上。';
  assert.equal(hasSupportedSurfaceProperty(text, '墙面覆有水雾', card), true);
  for (const other of ['台面', '地面', '瓶身']) {
    const moved = `${other}覆有水雾，雾气均匀地贴在瓷砖上。`;
    assert.equal(hasSupportedSurfaceProperty(moved, `${other}覆有水雾`, card), false, other);
  }
  for (const text of ['墙面覆有水雾，雾气均匀地贴在地面上。',
    '墙面覆有水雾，雾气均匀地贴在木板上。',
    '墙面覆有水雾，瓶身的水雾泛着白光。',
    '墙面覆有水雾。雾气均匀地贴在瓷砖上。']) {
    assert.equal(hasSupportedSurfaceProperty(text, '墙面覆有水雾', card), false, text);
  }
  for (const source of ['如果墙面铺着瓷砖，瓷砖上才有水雾。',
    '某流浪者报告，墙面铺着瓷砖，瓷砖上有水雾。',
    '墙面不是瓷砖，只有台面覆有水雾。']) {
    assert.equal(hasSupportedSurfaceProperty(text, '墙面覆有水雾', { levelFacts: { allowedFacts: [source] } }), false, source);
  }
});

test('薄雾复述保留局部边缘限制，凝珠、过去材质与同句后件不捐赠', () => {
  const card = { levelFacts: { allowedFacts: ['墙面均铺着瓷砖。墙面边缘始终覆有水雾。'] } };
  const edge = '墙面边沿覆有水雾，雾气均匀地贴在瓷砖边缘。';
  assert.equal(hasSupportedSurfaceProperty(edge, edge, card), true);
  for (const text of ['墙面边沿覆有水雾，雾气均匀地贴在瓷砖上。',
    '墙面覆有水雾，雾气均匀地贴在瓷砖上。',
    '墙面边沿覆有水雾，瓷砖上凝出水珠。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, card), false, text);
  }
  const text = '墙面覆有水雾，雾气均匀地贴在瓷砖上。';
  for (const source of ['曾经墙面铺着瓷砖。墙面始终覆有水雾。',
    '过去墙面铺着瓷砖。墙面始终覆有水雾。',
    '我想起办公室墙面铺着瓷砖。墙面始终覆有水雾。',
    '墙面没有铺瓷砖。墙面始终覆有水雾。',
    '墙面始终覆有水雾，如果关闭灯，墙面才会铺上瓷砖。']) {
    assert.equal(hasSupportedSurfaceProperty(text, '墙面覆有水雾', { levelFacts: { allowedFacts: [source] } }), false, source);
  }
});

test('水雾静静贴在墙面保留原载体，不能靠副词把同一属性迁移给地面或台面', () => {
  const card = { levelFacts: { allowedFacts: ['水雾始终覆在墙面。'] } };
  assert.equal(hasSupportedSurfaceProperty('水雾静静贴在墙面。', '水雾静静贴在墙面', card), true);
  for (const other of ['地面', '台面']) {
    assert.equal(hasSupportedSurfaceProperty(`水雾静静贴在${other}。`, `水雾静静贴在${other}`, card), false);
  }
});

test('表面边缘仍绑定原载体，不能靠局部名词绕过水雾来源检查', () => {
  const card = { levelFacts: { allowedFacts: ['墙面始终覆有一层薄水雾。'] } };
  for (const text of ['台面边缘都覆着一层水雾。', '地面的边沿覆有薄雾。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, card)
      .some(issue => issue.identity === '表面属性缺少同主体来源'), text);
    assert.equal(hasSupportedSurfaceProperty(text, text, card), false, text);
  }
  for (const text of ['墙面边缘都覆着一层水雾。', '墙面的边沿覆有薄雾。',
    '水雾静静贴在墙面。', '墙面覆有一层薄水雾。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, card), [], text);
    assert.equal(hasSupportedSurfaceProperty(text, text, card), true, text);
  }
});

test('来源仅有边缘水雾不扩大成全表面，同义边沿与反向载体叙述仍成立', () => {
  for (const source of ['台面的边缘覆有水雾。', '水雾静静贴在台面边沿。']) {
    const card = { levelFacts: { allowedFacts: [source] } };
    for (const text of ['台面边沿覆有一层薄水雾。', '水雾静静贴在台面边缘。', '台面边缘略微潮湿。']) {
      assert.equal(hasSupportedSurfaceProperty(text, text, card), true, `${source} => ${text}`);
    }
    for (const text of ['台面都覆着水雾。', '台面潮湿。', '地面边缘有水雾。']) {
      assert.ok(findSurfacePropertyBindingIssues(text, card).length, `${source} !=> ${text}`);
    }
  }
});

test('同段的砖墙和水泥地必须各自绑定，不能凭全段有水泥便放行水泥墙', () => {
  const card = { levelFacts: { allowedFacts: ['房间的墙壁与地板均为砖墙与水泥地且完全崭新。'] } };
  const issues = findMaterialBindingIssues('眼前是水泥墙，脚下是砖地面。', card);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map(({ surface, material }) => [surface, material]), [['墙面', '混凝土'], ['地面', '砖']]);
  assert.deepEqual(findMaterialBindingIssues('眼前是砖墙，脚下是混凝土地面。', card), []);
  assert.ok(findUnsupportedSceneAssertions('眼前是水泥墙。', card).some(({ identity }) => identity === '材质归属不符合来源'));
});

test('一项明确共享的材质同时支持墙、顶、地，模态和比喻不迁移', () => {
  const card = { levelFacts: { allowedFacts: ['墙壁、天花板与地面皆铺有相同的白色瓷砖。'] } };
  assert.deepEqual(findMaterialBindingIssues('墙面铺着瓷砖，天花板覆盖着瓷砖，地面也是瓷砖。', card), []);
  assert.ok(findMaterialBindingIssues('墙面是木质墙面。', card).length);
  assert.deepEqual(findMaterialBindingIssues('我想起家里的木质墙面。现在的墙面铺着瓷砖。', card), []);
  assert.deepEqual(findMaterialBindingIssues('墙面不是木质墙面。', card), []);
  assert.deepEqual(findMaterialBindingIssues('墙面像木质墙面。', card), []);
});

test('材料欠缺或含糊时不声称完成语义核验，旧案例也不授权现场材质', () => {
  assert.deepEqual(findMaterialBindingIssues('水泥墙在眼前。', { levelFacts: { allowedFacts: ['这里有墙。'] } }), []);
  assert.deepEqual(findMaterialBindingIssues('水泥墙在眼前。', { levelFacts: { allowedFacts: ['某流浪者报告称，他曾在木质墙面前停下。'] } }), []);
});

test('来源有光线不代表眼前有新增照明设施，已有灯管仍可描写', () => {
  assert.ok(findUnsupportedSceneAssertions('顶灯照着墙面。', { levelFacts: { allowedFacts: ['墙面白色，光线柔和。'] } }).length);
  assert.deepEqual(findUnsupportedSceneAssertions('灯管照着墙面。', { levelFacts: { allowedFacts: ['墙面白色，灯管照着墙面。'] } }), []);
});
