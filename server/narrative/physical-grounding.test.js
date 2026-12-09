import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('v43真实雾载体：typed022原段的水雾和否定污渍不误报，真正无缝断言仍拒', async () => {
  const directory = new URL('../../artifacts/gameplay-validation/focused-illustrated-v42-20261030/', import.meta.url);
  const { sceneCard: card } = JSON.parse(await readFile(new URL('001-scene_card.json', directory), 'utf8'));
  const { response } = JSON.parse(await readFile(new URL('022-model_response.json', directory), 'utf8'));
  const issues = findUnsupportedSceneAssertions(response.split(/\n\s*\n/u)[1], card);
  assert.ok(!issues.some(issue => issue.identity === '新增的水雾'));
  assert.ok(!issues.some(issue => issue.identity === '磨损或污痕'));
  assert.ok(issues.some(issue => issue.identity === '无依据的接缝缺失结论'));
  for (const text of ['房间的空气里有湿气。', '掌心覆着一层薄薄的水迹。', '地面表面覆着水雾。', '瓶身上覆着水雾。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).length > 0, text);
  }
});

test('v43真实雾载体：影子都寻不到是否定，污渍没有洗干净及后段真污痕仍检查', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着洁白的瓷砖。'] } };
  for (const text of ['墙面连一点污渍的影子都寻不到。', '墙面上污渍的踪迹也看不见。', '墙面水雾的影子都没有。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(issue => /磨损或污痕|新增的水雾/u.test(issue.identity)), text);
  }
  for (const text of ['墙面上的污渍没有洗干净。', '墙面连一点污渍的影子都寻不到，可地面留着污渍。', '墙面的污渍的影子清晰可见。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '磨损或污痕'), text);
  }
});

const negativeFamilyBefore = [
  ['构件缺失', '左侧的门没有把手。', '右侧的门没有合页。'],
  ['路线缺失', '房间里没有出口。', '房间里没有入口。'],
  ['物件缺失', '视野中没有任何物件。', '我的背包没有资源。'],
  ['陈设或标记缺失', '台面上没有摆设。', '墙上没有记号。'],
  ['落脚或支撑缺失', '左侧没有落脚点。', '右侧没有支点。'],
  ['防护结构缺失', '桥边没有栏杆。', '整个层级没有安全绳。'],
  ['安全缺失', '附近没有人影。', '整个层级没有危险。'],
  ['水体纯净', '水池里没有杂质。', '杯里的温水没有沉淀。'],
  ['结构缺失', '这条道路没有弯折。', '房间里没有台阶。'],
  ['接缝缺失', '墙面没有缝隙。', '地面没有接缝。'],
  ['表面差异缺失', '左墙没有粗糙处。', '右墙没有表面差异。'],
  ['高低差缺失', '地面没有落差。', '桥面没有坡度变化。'],
];
for (const [family, source, narrative] of negativeFamilyBefore) test(`负命题${family}必须逐对象而非同族放行`, () => {
  const issues = findUnsupportedSceneAssertions(narrative, { levelFacts: { allowedFacts: [source] } });
  assert.ok(issues.some(({ identity }) => identity.includes(family)), `${source}/${narrative}`);
});

test('typed负命题校核不从裸allowedFacts绕开触发、距离、区域、来源和unit正文绑定', () => {
  const text = '房间里没有出口。'; const url = 'https://source.example/level-negative';
  const ref = { url, entryIndex: 0, text };
  const sourceScope = { version: 1, levelSlug: 'level-negative', sourceUrl: url, archiveVersion: 'test-only',
    archiveHash: 'a'.repeat(64), location: '房间', region: '一层', selectionReason: 'session-choice', sourceRefs: [ref] };
  for (const extra of [{ role: 'distance-knowledge' }, { role: 'reported' }, { conditions: '按下开关后' },
    { activationRefs: { satisfied: true } }, { distanceMeters: 500, distanceScopeReached: false }, { region: '地下室' },
    { sourceRef: { ...ref, text: '不存在的原文。' } }, { text: '房间里没有入口。' }]) {
    const card = { levelSlug: 'level-negative', sourceScope, levelFacts: { allowedFacts: [text],
      writingUnits: [{ id: '0:0:0', role: 'observation', text, originalText: text, sourceRef: ref, ...extra }],
      validationSourceRecords: [{ entryIndex: 0, text, sourceRef: ref }] } };
    const narrative = extra.text || text;
    assert.ok(findUnsupportedSceneAssertions(narrative, card).some(({ identity }) => identity === '无依据的路线缺失结论'), JSON.stringify(extra));
  }
});

test('比较依赖不发明现场风，独立当前风与真正否定结论继续受检', () => {
  const card = { levelFacts: { allowedFacts: ['房间墙面铺着白色瓷砖。'] } };
  for (const text of ['我感到凉意，像盛夏清晨里刚推开窗，恰好有一缕风停在了后颈上。',
    '我感到凉意，如同深秋清晨里刚推开门，正好有一阵风吹到脸上。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '风或气流'), text);
  }
  for (const text of ['光线像旧影院一样，墙角现在有风吹过。',
    '我感到凉意，像清晨推开窗，但这里有风吹过。', '风从门口吹来。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '风或气流'), text);
  }
  for (const text of ['墙面没有一道裂纹，像刚出厂没碰过的物件。',
    '路面没有积灰,如同刚清扫过的道路。', '墙上没有划痕，仿佛没有东西的空屋。']) {
    const issues = findUnsupportedSceneAssertions(text, card);
    assert.ok(!issues.some(({ identity }) => /物件缺失|路线缺失/u.test(identity)), text);
  }
  for (const text of ['这里没有物件，也找不到补给。', '没有任何东西，门后没有出口。',
    '四周没有栏杆,也没有落脚点。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => /缺失结论/u.test(identity)), text);
  }
  const physical = findUnsupportedSceneAssertions('这里没有物件，门后没有出口。', card);
  assert.ok(physical.some(({ identity }) => identity === '无依据的物件缺失结论'));
  assert.ok(physical.some(({ identity }) => identity === '无依据的路线缺失结论'));
  assert.ok(physical.every(({ evidence }) => evidence === '这里没有物件，门后没有出口'));
  const badSource = { levelFacts: { allowedFacts: ['墙面没有裂纹，像空无物件的仓库。'] } };
  assert.ok(findUnsupportedSceneAssertions('屋里没有物件。', badSource).some(({ identity }) => identity === '无依据的物件缺失结论'));
});
import { findUnsupportedSceneAssertions, findWaterBodyExtentIssues } from './physical-grounding.js';

test('真实v39复合修饰与指示量词不将同源既有膜误报为新增膜', async () => {
  const { readFile } = await import('node:fs/promises');
  const retained = new URL('../../artifacts/text-validation/bound-materials-v39-20261026/01-scene_card.json', import.meta.url);
  const raw = await readFile(retained, 'utf8'); const card = JSON.parse(raw).sceneCard;
  for (const text of ['瓷砖表面覆着一层稀薄均匀的水雾。', '这片瓷砖上的水雾仍未散去。',
    '这些瓷砖表面覆着一层均匀稀薄的水雾。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '新增的水雾'), text);
  }
  for (const text of ['这个洗发水瓶身上覆着一层稀薄均匀的水雾。', '这片地面上的水雾仍未散去。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => /水雾|表面属性/u.test(issue.identity)), text);
  }
  assert.equal(await readFile(retained, 'utf8'), raw);
});

test('共享膜绑定保持完整来源限定与边缘子集，不经先行属性捷径捐赠', () => {
  const text = '这面墙表面覆着一层稀薄均匀的水雾。';
  for (const source of ['过去在另一间房间里，墙面上覆有水雾。', '另一间房间里，墙面上覆有水雾。',
    '如果开灯，墙面上覆有水雾。', '墙面边缘覆有水雾。']) {
    const card = { levelFacts: { allowedFacts: [source] } };
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => /水雾|表面属性/u.test(issue.identity)), source);
  }
  const edge = { levelFacts: { allowedFacts: ['墙面边缘覆有水雾。'] } };
  assert.ok(!findUnsupportedSceneAssertions('这面墙边沿上的水雾仍未散去。', edge)
    .some(issue => /水雾|表面属性/u.test(issue.identity)));
});

test('完整typed来源的同一未解析材料可复述，但不能冒充具体载体或化解多映射', () => {
  const typed = facts => {
    const text = facts.join('');
    const url = 'https://example.invalid/typed-film-literal';
    const sourceRef = { entryIndex: 0, text, url };
    let offset = 0;
    return { levelSlug: 'typed-film-literal', sourceScope: { version: 1, levelSlug: 'typed-film-literal',
      sourceUrl: url, archiveVersion: 'isolated-fixture', archiveHash: 'a'.repeat(64), selectionReason: 'session-choice',
      location: '房间', sourceRefs: [sourceRef] }, levelFacts: { allowedFacts: facts, observationFacts: facts,
      validationSourceRecords: [{ entryIndex: 0, text }], sourceScopeAudit: { scopeValid: true },
      writingUnits: facts.map((fact, index) => {
        const ref = { ...sourceRef, charStart: offset, charEnd: offset + fact.length }; offset += fact.length;
        return { id: `0:${index}`, role: 'observation', text: fact, originalText: fact, sourceRef: ref, conditions: '', activationRefs: [] };
      }) } };
  };
  const fogIssues = (text, card) => findUnsupportedSceneAssertions(text, card).filter(issue => /水雾|表面属性/u.test(issue.identity));
  const unknownCarrier = typed(['瓷砖上覆有水雾。']);
  for (const text of ['瓷砖上覆着稀薄的水雾。', '这片瓷砖上的水雾仍未散去。']) {
    assert.deepEqual(fogIssues(text, unknownCarrier), [], text);
  }
  for (const text of ['墙面上覆有水雾。', '地面上覆有水雾。', '瓶身上覆有水雾。', '木板上覆有水雾。']) {
    assert.ok(fogIssues(text, unknownCarrier).length, text);
  }
  for (const facts of [['这里只有房间。'], ['墙面和地面均铺着瓷砖。', '瓷砖上覆有水雾。'],
    ['过去在房间里，瓷砖上覆有水雾。'], ['另一间房间里，瓷砖上覆有水雾。'], ['如果开灯，瓷砖上覆有水雾。']]) {
    assert.ok(fogIssues('瓷砖上覆着稀薄的水雾。', typed(facts)).length, facts.join(''));
  }
  const edge = typed(['瓷砖边缘上覆有水雾。']);
  assert.deepEqual(fogIssues('这片瓷砖边沿上的水雾仍未散去。', edge), []);
  assert.ok(fogIssues('瓷砖上覆着水雾。', edge).length);
  const wrongRole = structuredClone(unknownCarrier);
  wrongRole.levelFacts.writingUnits[0].role = 'known-rule';
  assert.ok(fogIssues('瓷砖上覆着水雾。', wrongRole).length);
});

test('膜的名词和静态附着不吞掉正向流动凝结，后半省略膜主语仍检查', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆有水雾。'] } };
  for (const text of ['这片瓷砖上的水雾正在凝结。', '这片瓷砖表面覆着一层缓缓流动的水雾。',
    '这片瓷砖上覆着水雾，随后缓缓流动。', '这片瓷砖上覆着水雾，忽然向旁边蔓延。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => /雾汽事件|新增的水雾/u.test(issue.identity)), text);
  }
  assert.ok(!findUnsupportedSceneAssertions('这片瓷砖上的水雾没有开始凝结。', card)
    .some(issue => /水雾|雾汽事件/u.test(issue.identity)));
});

test('真实保留卡的墙面水雾不授权台面边缘，正文自然换词仍可核对', async () => {
  const { readFile } = await import('node:fs/promises');
  const retained = new URL('../../artifacts/text-validation/progress-source-v25-20261017/01-scene_card.json', import.meta.url);
  const card = JSON.parse(await readFile(retained, 'utf8')).sceneCard;
  const before = JSON.stringify(card);
  for (const text of ['台面边缘都覆着一层水雾。', '地面的边沿覆有薄雾。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card)
      .some(issue => /表面|载体/u.test(issue.identity)), text);
  }
  for (const text of ['墙面覆有一层薄水雾。', '墙面的边沿覆有薄雾。', '水雾静静贴在墙面。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card)
      .some(issue => /水雾|表面属性/u.test(issue.identity)), text);
  }
  assert.equal(JSON.stringify(card), before);
});

test('真实v38及其他层级的墙膜不能经全族同词捷径授权瓶身、台面和地面', async () => {
  const { readFile } = await import('node:fs/promises');
  const path = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/01-scene_card.json', import.meta.url);
  const raw = await readFile(path, 'utf8'); const actual = JSON.parse(raw).sceneCard;
  const cards = [actual, { levelSlug: 'independent-source-wall-film', levelFacts: {
    allowedFacts: ['墙面铺着白色瓷砖。瓷砖上始终覆有薄水雾。'],
  } }];
  for (const card of cards) {
    const before = structuredClone(card);
    for (const body of ['瓶身覆有水雾，雾气均匀地贴在瓷砖上。',
      '洗发水瓶身覆有水雾。', '台面覆有水雾。', '地面覆有水雾。']) {
      assert.ok(findUnsupportedSceneAssertions(body, card).some(issue => /水雾|表面属性/u.test(issue.identity)), body);
    }
    assert.deepEqual(card, before);
  }
  assert.equal(await readFile(path, 'utf8'), raw);
});

test('当前来源明示的空气或房间水雾可自然描述，不能反向授予任何物体表面', () => {
  for (const source of ['空气中弥漫着水雾。', '房间里弥漫着水雾。']) {
    const card = { levelSlug: 'independent-source-room-fog', levelFacts: { allowedFacts: [source] } };
    for (const body of ['空气中弥漫着水雾。', '房间里有水雾。']) {
      assert.ok(!findUnsupportedSceneAssertions(body, card).some(issue => /水雾|表面属性/u.test(issue.identity)), `${source} => ${body}`);
    }
    for (const body of ['瓶身覆有水雾。', '墙面覆有水雾。', '台面上有水雾。', '地面覆着水雾。',
      '房间里有水雾，瓶身上也覆有水雾。']) {
      assert.ok(findUnsupportedSceneAssertions(body, card).some(issue => /水雾|表面属性/u.test(issue.identity)), `${source} !=> ${body}`);
    }
  }
});

test('空气水雾必须来自当前同场所的肯定来源，过去、传闻、条件和别处不捐赠', () => {
  for (const source of ['如果打开浴缸，房间里会有水雾。', '据说房间里弥漫着水雾。',
    '过去房间里弥漫着水雾。', '另一间房间里弥漫着水雾。',
    '空气中没有水雾。', '墙面上覆有水雾。']) {
    const card = { levelFacts: { allowedFacts: ['这里是一间房间。', source] } };
    assert.ok(findUnsupportedSceneAssertions('空气中弥漫着水雾。', card)
      .some(issue => /水雾|表面属性/u.test(issue.identity)), source);
  }
});

test('物体水雾只支持来源明确的同一个命名物体，不合并不同瓶子', () => {
  const card = { levelFacts: { allowedFacts: ['洗发水瓶身上覆有水雾。'] } };
  assert.ok(!findUnsupportedSceneAssertions('洗发水瓶身上覆有水雾。', card).some(issue => /水雾/u.test(issue.identity)));
  for (const body of ['杏仁水瓶身上覆有水雾。', '瓶身上覆有水雾。', '空气中弥漫着水雾。']) {
    assert.ok(findUnsupportedSceneAssertions(body, card).some(issue => /水雾/u.test(issue.identity)), body);
  }
});

test('水雾逐个使用真实位置判定，同句合法瓶或环境不掩护后半另一载体', () => {
  const card = { levelFacts: { allowedFacts: ['空气中弥漫着水雾。', '洗发水瓶身上覆有水雾。'] } };
  const fogIssues = body => findUnsupportedSceneAssertions(body, card).filter(issue => issue.identity === '新增的水雾');
  for (const body of ['空气中弥漫着水雾，洗发水瓶身上覆有水雾。',
    '洗发水瓶身上覆有水雾，洗发水瓶身上依旧覆着水雾。',
    '这里的空气中弥漫着水雾。这间房间里有水雾。']) {
    assert.deepEqual(fogIssues(body), [], body);
  }
  for (const body of ['洗发水瓶身上覆有水雾，杏仁水瓶身上覆有水雾。',
    '杏仁水瓶身上覆有水雾，洗发水瓶身上覆有水雾。',
    '空气中弥漫着水雾，瓶身覆有水雾。']) {
    assert.equal(fogIssues(body).length, 1, body);
  }
});

test('静态环境水雾不授权凝结、新流动或伤势，别处和过去前缀仍管到逗号后', () => {
  const card = { levelFacts: { allowedFacts: ['空气中弥漫着水雾。'] } };
  for (const body of ['水雾在房间里开始凝结。', '水雾从地板不断涌出。',
    '空气中弥漫着水雾，水雾开始向我蔓延。']) {
    assert.ok(findUnsupportedSceneAssertions(body, card).length, body);
  }
  assert.ok(findUnsupportedSceneAssertions('空气中弥漫着水雾，我因此浑身痉挛。', card)
    .some(issue => issue.identity === '未经结算的身体症状'));
  for (const source of ['另一间房间里，空气中弥漫着水雾。', '过去在房间里，空气中弥漫着水雾。']) {
    assert.ok(findUnsupportedSceneAssertions('空气中弥漫着水雾。', { levelFacts: { allowedFacts: [source] } })
      .some(issue => issue.identity === '新增的水雾'), source);
  }
});

test('裸瓷砖复述只用唯一同源载体，多主体同材质时不选择墙面或地面', () => {
  const unique = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。无论何时，瓷砖上覆有水雾。', '空气中弥漫着水雾。'] } };
  assert.ok(!findUnsupportedSceneAssertions('空气中有水雾，墙面上覆有水雾。', unique)
    .some(issue => issue.identity === '新增的水雾'));
  const ambiguous = { levelFacts: { allowedFacts: ['墙面和地面均铺着瓷砖。', '墙面上覆有水雾。'] } };
  assert.ok(findUnsupportedSceneAssertions('瓷砖上覆有水雾。', ambiguous)
    .some(issue => issue.identity === '新增的水雾'));
});

test('typed当前观察还须有合法来源角色和引用，空scope或仅档案不能被observationFacts自证', () => {
  const text = '空气中弥漫着水雾。';
  const sourceRef = { entryIndex: 0, text, url: 'https://example.invalid/typed-fog', charStart: 0, charEnd: text.length };
  const card = { levelSlug: 'typed-fog', sourceScope: { version: 1, levelSlug: 'typed-fog',
    sourceUrl: sourceRef.url, archiveVersion: 'isolated-fixture', archiveHash: 'a'.repeat(64),
    location: '房间', selectionReason: 'session-choice', sourceRefs: [sourceRef] },
  levelFacts: { allowedFacts: [text], observationFacts: [text], validationSourceRecords: [{ entryIndex: 0, text }],
    sourceScopeAudit: { scopeValid: true }, writingUnits: [{ id: '0:0', role: 'observation', text,
      originalText: text, sourceRef, conditions: '', activationRefs: [] }] } };
  const fogIssues = value => findUnsupportedSceneAssertions(text, value).filter(issue => issue.identity === '新增的水雾');
  assert.deepEqual(fogIssues(card), []);
  for (const mutate of [
    value => { value.sourceScope = null; },
    value => { value.levelFacts.writingUnits = []; },
    value => { value.levelFacts.writingUnits[0].role = 'conditional-knowledge'; },
    value => { value.levelFacts.writingUnits[0].conditions = '打开浴缸后'; },
    value => { value.levelFacts.writingUnits[0].sourceRef.text = '另一条伪造引用。'; },
  ]) {
    const variant = structuredClone(card); mutate(variant);
    assert.ok(fogIssues(variant).length);
  }
  for (const qualified of ['另一间房间里，空气中弥漫着水雾。', '过去在房间里，空气中弥漫着水雾。']) {
    const variant = structuredClone(card);
    const ref = { ...sourceRef, text: qualified, charEnd: qualified.length };
    variant.sourceScope.sourceRefs = [ref];
    variant.levelFacts.allowedFacts = [qualified]; variant.levelFacts.observationFacts = [qualified];
    variant.levelFacts.validationSourceRecords = [{ entryIndex: 0, text: qualified }];
    variant.levelFacts.writingUnits = [{ ...variant.levelFacts.writingUnits[0], text: qualified, originalText: qualified, sourceRef: ref }];
    assert.ok(fogIssues(variant).length, qualified);
  }
});

test('表面薄雾、雾气和薄水膜均逐载体检查，不能绕过墙膜来源', () => {
  const wall = { levelFacts: { allowedFacts: ['墙面铺着瓷砖，瓷砖上覆有薄水雾。'] } };
  const bottle = { levelFacts: { allowedFacts: ['洗发水瓶身上覆有水雾。'] } };
  for (const predicate of ['覆有薄雾', '覆着一层雾气', '挂着薄水膜']) {
    const unknown = `瓶身${predicate}。`;
    assert.ok(findUnsupportedSceneAssertions(unknown, wall).some(issue => issue.identity === '新增的水雾'), unknown);
    assert.ok(!findUnsupportedSceneAssertions(`洗发水瓶身上${predicate}。`, bottle)
      .some(issue => issue.identity === '新增的水雾'), predicate);
    assert.ok(findUnsupportedSceneAssertions(`杏仁水瓶身上${predicate}。`, bottle)
      .some(issue => issue.identity === '新增的水雾'), predicate);
    const mixed = `洗发水瓶身上${predicate}，杏仁水瓶身上${predicate}。`;
    assert.equal(findUnsupportedSceneAssertions(mixed, bottle).filter(issue => issue.identity === '新增的水雾').length, 1, mixed);
  }
});

test('空气薄雾与雾气保留相同当前源，不能借给表面或从过去异地推来', () => {
  for (const term of ['薄雾', '雾气', '雾汽']) {
    const fact = `空气中弥漫着${term}。`;
    const card = { levelFacts: { allowedFacts: [fact] } };
    assert.ok(!findUnsupportedSceneAssertions(fact, card).some(issue => issue.identity === '新增的水雾'), term);
    assert.ok(findUnsupportedSceneAssertions(`瓶身上覆有${term}。`, card)
      .some(issue => issue.identity === '新增的水雾'), term);
    for (const prefix of ['过去在另一间房间里，', '据说，', '如果开灯，']) {
      assert.ok(findUnsupportedSceneAssertions(fact, { levelFacts: { allowedFacts: [`${prefix}${fact}`] } })
        .some(issue => issue.identity === '新增的水雾'), prefix + term);
    }
  }
  const generic = { levelFacts: { allowedFacts: ['空气中弥漫着雾气。'] } };
  for (const body of ['空气中有薄水膜。', '空气中有水雾。']) {
    assert.ok(findUnsupportedSceneAssertions(body, generic).some(issue => issue.identity === '新增的水雾'), body);
  }
});

test('同源唯一材质可指回既有薄膜，光学修饰不把它误报为新造水雾', async () => {
  const source = { levelFacts: { allowedFacts: ['墙面铺着瓷砖。瓷砖上覆有薄水雾。'] } };
  const fogIssues = (body, card = source) => findUnsupportedSceneAssertions(body, card)
    .filter(issue => issue.identity === '新增的水雾');
  for (const body of ['白光落在瓶身上，瓷砖上的水雾泛着银白的光。',
    '瓷砖上的薄雾在灯光下显得发白。', '瓷砖上的水雾没有开始凝结。']) {
    assert.deepEqual(fogIssues(body), [], body);
  }
  for (const body of ['瓶身上的水雾泛着银白的光。', '地面上的水雾在灯光下显得发白。']) {
    assert.ok(fogIssues(body).length, body);
  }
  const ambiguous = { levelFacts: { allowedFacts: ['墙面和地面均铺着瓷砖。', '墙面覆有水雾。'] } };
  assert.ok(fogIssues('瓷砖上的水雾泛着银白的光。', ambiguous).length);
  for (const qualified of ['过去在另一间房间里，墙面上覆有水雾。',
    '另一间房间里，墙面上覆有水雾。', '如果开灯，墙面上会出现水雾。']) {
    const elsewhere = { levelFacts: { allowedFacts: [`墙面铺着瓷砖。${qualified}`] } };
    assert.ok(fogIssues('瓷砖上的水雾泛着银白的光。', elsewhere).length, qualified);
  }
  for (const body of ['瓷砖上的水雾开始凝结。', '瓷砖上的水雾缓缓流动。',
    '瓷砖上的水雾向我蔓延。']) assert.ok(findUnsupportedSceneAssertions(body, source).length, body);
  const { readFile } = await import('node:fs/promises');
  const root = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const cardBytes = await readFile(new URL('01-scene_card.json', root));
  const card = JSON.parse(cardBytes).sceneCard;
  const final = await readFile(new URL('best-narrative.txt', root), 'utf8');
  assert.deepEqual(fogIssues(final, card), [], '实际旧稿仍有其他问题，但其同源瓷砖薄膜不是新造雾');
  assert.equal((await readFile(new URL('01-scene_card.json', root))).equals(cardBytes), true);
});

test('否定水渍不是新增水迹，逗号前的没有不抹掉后一个缝隙，正向断言仍检查', () => {
  const card = { levelFacts: { allowedFacts: ['房间有洗手台，墙面铺着瓷砖。'], documentedObjects: ['洗手台', '墙面', '瓷砖'] } };
  const text = '台面干净，一点水渍都没有，贴着墙面的缝隙里同样洁净。';
  const issues = findUnsupportedSceneAssertions(text, card);
  assert.ok(!issues.some(issue => /水迹|接缝缺失/u.test(issue.identity)), JSON.stringify(issues));
  for (const bad of ['台面上的水渍都没有洗干净。', '台面有水渍。']) {
    assert.ok(findUnsupportedSceneAssertions(bad, card).some(issue => /水迹/u.test(issue.identity)), bad);
  }
  assert.ok(findUnsupportedSceneAssertions('墙面没有一条缝隙。', card).some(issue => /接缝缺失/u.test(issue.identity)));
});

test('日常感官比较不造出真实门；后一句亲眼出现的门仍被当前来源拦截', () => {
  const card = { levelFacts: { allowedFacts: ['室内温度保持凉爽。墙面是白色的。'] } };
  const comparison = '不是那种刺骨的冷，是空调房里闷久了、一推开门就被薄凉气包住的清爽。';
  assert.ok(!findUnsupportedSceneAssertions(comparison, card).some(issue => /门/u.test(issue.identity)));
  // Typed presence validation is covered independently; this old plain card
  // still checks high-impact identities without a fabricated source grant.
  assert.ok(findUnsupportedSceneAssertions(`${comparison}眼前有一面镜子。`, card).some(issue => /镜面/u.test(issue.identity)));
});

test('普通看得见及其名词修饰语不是设备功能，但同句真实性能仍须证据', () => {
  const card = { levelFacts: { allowedFacts: ['墙面是白色的，室内有光线。'] } };
  const functional = text => findUnsupportedSceneAssertions(text, card)
    .filter(issue => issue.identity === '未验证的功能或安全结论');
  for (const text of ['先将眼前所有看得见的细节记在心里。', '我看得见面前的墙。',
    '绳子看得见，但我没有靠近。', '墙上看得见的纹路没有改变。',
    '这份安静让我看清自己的处境。', '白光让我看清眼前的墙面。']) {
    assert.deepEqual(functional(text), [], text);
  }
  for (const text of ['眼前所有看得见的细节都已记住，这条路可以安全通行。',
    '墙面看得见，但那块板子能托住我的身体。', '绳子看得见也够得着。']) {
    assert.ok(functional(text).length, text);
  }
});

test('明确增强视力、暗中视物与照明功能仍是需要来源的实际能力断言', () => {
  const card = { levelFacts: { allowedFacts: ['墙面是白色的，室内有光线。'] } };
  for (const text of ['这件东西能让人在黑暗里看得见。', '它能让我看清十米外的字迹。',
    '戴上以后，视力提高了一倍。', '它能在漆黑中看清细节。', '黑暗中仍能看清所有文字。',
    '这盏灯可以照亮前面的通道。', '这片玻璃增强了我的视力。',
    '那件让我看得见的工具就在面前。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), text);
  }
  const sourced = { levelFacts: { allowedFacts: ['这里的装置能让人看清远处的字迹。'] } };
  assert.ok(!findUnsupportedSceneAssertions('这件装置让我看清远处的字迹。', sourced)
    .some(issue => issue.identity === '未验证的功能或安全结论'));
});

test('工具的已发生视物效果不因省略能字漏查，普通白光与心理比喻仍不算赋能', () => {
  const card = { levelFacts: { allowedFacts: ['墙面是白色的，室内有光线。'] } };
  for (const body of ['这片玻璃让我看清十米外的字迹。', '这片玻璃让我看见百米外的文字。',
    '这个工具帮我看清了黑暗中的字迹。', '这件装置令我看见黑暗里的细节。']) {
    assert.ok(findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
  for (const body of ['白光让我看清眼前的墙面。', '这份安静让我看清自己的处境。',
    '我看得见墙面上白色的瓷砖。']) {
    assert.ok(!findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
});

test('照明、视力增强和黑暗视物的来源不互相捐赠，功能主体不能换成另一物件', () => {
  for (const [fact, body] of [
    ['这盏灯可以照亮房间。', '这片玻璃增强了我的视力。'],
    ['这片玻璃能增强人的视力。', '这盏灯可以照亮房间。'],
    ['这盏灯可以照亮房间。', '这个工具能在漆黑中看清细节。'],
    ['这片玻璃可以照亮黑暗的房间。', '这片玻璃能在黑暗里看清字迹。'],
    ['这件装置能在黑暗里看清细节。', '这片玻璃增强了我的视力。'],
    ['这盏灯可以照亮房间。', '这片玻璃可以照亮房间。'],
    ['这片玻璃增强了人的视力。', '墙面增强了我的视力。'],
    ['这里的装置能让人看清远处的字迹。', '这片玻璃让我看清远处的字迹。'],
  ]) {
    const card = { levelFacts: { allowedFacts: ['墙面是白色的。', fact] } };
    assert.ok(findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), `${fact} -> ${body}`);
  }
  for (const [fact, body] of [
    ['这盏灯可以照亮房间。', '这盏灯可以照亮房间。'],
    ['这片玻璃能增强人的视力。', '这片玻璃增强了我的视力。'],
    ['这件装置能在黑暗里看清细节。', '这件装置可以在黑暗里看清细节。'],
    ['这里的装置能让人看清远处的字迹。', '这件装置让我看清远处的字迹。'],
  ]) {
    const card = { levelFacts: { allowedFacts: ['墙面是白色的。', fact] } };
    assert.ok(!findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), `${fact} -> ${body}`);
  }
});

test('同句的普通明视或心理比喻不覆盖另一项真实工具效果，间接来源不给功能', () => {
  const base = ['墙面是白色的，室内有光线。'];
  for (const body of ['这份安静让我看清自己的处境，这片玻璃增强了我的视力。',
    '白光让我看清墙面，并且这片玻璃让我看清十米外的字迹。',
    '白光托住视线，这片玻璃增强了我的视力。']) {
    assert.ok(findUnsupportedSceneAssertions(body, { levelFacts: { allowedFacts: base } })
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
  for (const source of ['如果这盏灯可以照亮房间，我就走进去。',
    '也许这盏灯可以照亮房间。', '我记得切入前，那盏灯可以照亮房间。']) {
    assert.ok(findUnsupportedSceneAssertions('这盏灯可以照亮房间。', { levelFacts: { allowedFacts: [...base, source] } })
      .some(issue => issue.identity === '未验证的功能或安全结论'), source);
  }
});

test('同主体的普通指示称呼不要求机械复述来源', () => {
  for (const [source, body] of [
    ['该镜片可以增强视力。', '镜片可以增强视力。'],
    ['此镜片可以增强视力。', '这块镜片可以增强视力。'],
    ['这些镜片可以增强视力。', '这些镜片可以增强视力。'],
  ]) {
    const card = { levelFacts: { allowedFacts: ['墙面是白色的。', source] } };
    assert.ok(!findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), `${source} -> ${body}`);
  }
});

test('同句单一感知宾语指代不要求机械复述来源', () => {
  for (const [source, body] of [
    ['这块镜片可以增强视力。', '我看着这块镜片，它可以增强视力。'],
    ['那件装置可以在黑暗中看清字迹。', '我望着这件装置，它可以在黑暗中看清字迹。'],
  ]) {
    const card = { levelFacts: { allowedFacts: ['墙面是白色的。', source] } };
    assert.ok(!findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), `${source} -> ${body}`);
  }
});

test('代词没有同句单一前件或有另一工具时不猜，单一前件也不能跨功能捐赠', () => {
  const source = '这块镜片可以增强视力。';
  for (const body of ['它可以增强视力。', '我看着这块镜片和那块玻璃，它可以增强视力。',
    '我看着镜片和旁边的玻璃，它可以增强视力。', '我看着这块镜片，旁边还有玻璃，它可以增强视力。',
    '我看着那块玻璃，它可以增强视力。', '我看着这块镜片。它可以增强视力。',
    '我看着这块镜片，它可以照亮房间。', '我看着这块镜片，它能在黑暗里看清字迹。']) {
    const card = { levelFacts: { allowedFacts: ['墙面是白色的。', source] } };
    assert.ok(findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
  const two = { levelFacts: { allowedFacts: ['镜片和玻璃都在墙边。',
    '该镜片可以增强视力。', '玻璃可以照亮房间。'] } };
  assert.ok(findUnsupportedSceneAssertions('我看着这块镜片和玻璃，它可以增强视力。', two)
    .some(issue => issue.identity === '未验证的功能或安全结论'));
});

test('有据的空间明暗可见性与拟人措辞不是工具赋能，不豁免黑暗视物或无名前件', () => {
  const facts = ['墙面与柱面有狭长矩形亮斑。', '大厅左侧空间明显较暗。'];
  const card = { entryPosition: '大厅', levelFacts: { allowedFacts: facts, observationFacts: facts } };
  for (const body of ['同一间厅，一半肯让我看清，一半不肯。', '这间大厅肯让我看清眼前的墙面。',
    '明亮的那一侧让我看清眼前的柱面。']) {
    assert.ok(!findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
  for (const body of ['一半肯让我看清，一半不肯。', '同一间厅，这片玻璃让我看清十米外的字迹。',
    '同一间厅，一半肯让我看清黑暗中的字迹，一半不肯。',
    '同一间厅，一半肯让我看清千米外的字迹，一半不肯。',
    '这间大厅增强了我的视力。', '这间大厅能在漆黑中看清字迹。']) {
    assert.ok(findUnsupportedSceneAssertions(body, card)
      .some(issue => issue.identity === '未验证的功能或安全结论'), body);
  }
  const unconfirmed = { levelFacts: { allowedFacts: ['墙面是白色的。'] } };
  assert.ok(findUnsupportedSceneAssertions('同一间厅，一半肯让我看清，一半不肯。', unconfirmed)
    .some(issue => issue.identity === '未验证的功能或安全结论'));
});

test('v37原稿的普通可见性误报消除不洗掉同稿真实空气水汽与无源缺失结论', async () => {
  const { readFile } = await import('node:fs/promises');
  const directory = new URL('../../artifacts/text-validation/unified-findings-v37-20261024/', import.meta.url);
  const raw = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const card = JSON.parse(raw).sceneCard;
  const body = await readFile(new URL('best-narrative.txt', directory), 'utf8');
  const before = JSON.stringify(card);
  const issues = findUnsupportedSceneAssertions(body, card);
  assert.ok(!issues.some(issue => issue.identity === '未验证的功能或安全结论'
    && issue.fragment === '看得见'));
  assert.ok(issues.some(issue => issue.identity === '湿润或水迹' && issue.fragment === '水汽'));
  assert.ok(issues.some(issue => /无依据.*缺失结论/u.test(issue.identity)));
  assert.equal(JSON.stringify(card), before);
});

test('光线的缺口不是材料缺损，不会因此授权同句或后句真实门板墙面的缺口', () => {
  const card = { levelFacts: { allowedFacts: ['温和白光照亮整个房间。墙面是白色瓷砖。'],
    documentedObjects: ['墙面', '瓷砖'] } };
  for (const body of ['温和的白光填满角落，也没有忽明忽暗的缺口。', '照明没有间断的缺口。']) {
    assert.ok(!findUnsupportedSceneAssertions(body, card).some(issue => issue.identity === '磨损或污痕'), body);
  }
  for (const body of ['光线照亮了墙面的缺口。', '灯罩上有一个缺口。',
    '也没有忽明忽暗的缺口，墙面却有一道新缺口。']) {
    assert.ok(findUnsupportedSceneAssertions(body, card).some(issue => issue.identity === '磨损或污痕'), body);
  }
  const sourcedLight = { levelFacts: { allowedFacts: [...card.levelFacts.allowedFacts, '照明没有间断的缺口。'] } };
  assert.ok(findUnsupportedSceneAssertions('墙面有一道缺口。', sourcedLight).some(issue => issue.identity === '磨损或污痕'));
});

test('永久洁净的真实表面不能被轻微新增斑驳和残渣改写，人物污衣和否定不误拦', () => {
  const card = { levelFacts: { allowedFacts: ['墙面铺着光滑的白色瓷砖。任何形式的污秽在光滑的物品表面永无驻足之地。'], documentedObjects: ['瓷砖', '洗手台'] } };
  for (const text of ['我靠着斑驳的瓷砖墙。', '污垢贴在墙面。', '墙面留着污垢。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity.includes('永久洁净')), text);
  }
  for (const text of ['墙角没有污垢。', '我的衣服上仍有污渍。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity.includes('永久洁净')), text);
  }
});

test('永久洁净反向检查不把仅光滑表面的法则扩大到粗糙、未知或另一载体', () => {
  const law = '任何形式的污秽在光滑的物品表面永无驻足之地。';
  const card = { levelFacts: { allowedFacts: ['墙面光滑。地面粗糙。洗手台光滑。', law] } };
  const contradiction = (text, source = card) => findUnsupportedSceneAssertions(text, source)
    .some(({ identity }) => identity.includes('永久洁净'));
  for (const text of ['地面留着污垢。', '台面留着残渣。', '残渣贴在缝隙里。', '浴缸留着积灰。',
    '墙边的石头留着污垢。', '墙角留着污垢。']) assert.equal(contradiction(text), false, text);
  for (const text of ['墙面留着污垢。', '洗手台留着残渣。']) assert.equal(contradiction(text), true, text);
  const direct = { levelFacts: { allowedFacts: ['墙面永远光洁如新。地面很粗糙。'] } };
  assert.equal(contradiction('墙面留着污垢。', direct), true);
  assert.equal(contradiction('地面留着污垢。', direct), false);
  for (const description of ['墙面不光滑。', '某流浪者报告称，墙面光滑。', '如果灯亮，墙面光滑。']) {
    assert.equal(contradiction('墙面留着污垢。', { levelFacts: { allowedFacts: [description, law] } }), false, description);
  }
});

test('反义物性不共享授权：光滑不授权粗糙，硬实不授权松软，真正同义词仍成立', () => {
  const card = { levelFacts: { allowedFacts: ['房间铺着光滑洁白的瓷砖。地面硬实。'], documentedObjects: ['瓷砖', '地面'] } };
  assert.ok(findUnsupportedSceneAssertions('瓷砖的粗糙触感确凿无疑。', card).some((issue) => /粗糙/u.test(issue.identity)));
  assert.ok(findUnsupportedSceneAssertions('地面显得松软。', card).some((issue) => /松软/u.test(issue.identity)));
  assert.ok(!findUnsupportedSceneAssertions('瓷砖平滑光洁。', card).some((issue) => /光滑/u.test(issue.identity)));
});

test('水到身体部位是比例事实，照片有水和深水危险规则不能授权齐腿水位', () => {
  const card = { levelFacts: { allowedFacts: ['水体呈蓝绿色。', '未经相应装备，在深水中容易迷失或溺死。'],
    observationFacts: ['水体呈蓝绿色。'] }, actionResolution: { authorized: true }, result: '经过两处相连区域，停在终点' };
  for (const value of ['水只到小腿。', '池水没过膝盖。', '水位已经抵到我的腰。', '水只有脚踝深。']) {
    assert.ok(findWaterBodyExtentIssues(value, card).length, value);
    assert.ok(findUnsupportedSceneAssertions(value, card).some(({ identity }) => identity === '未经确认的水深与身体位置关系'), value);
  }
  for (const value of ['如果水漫过膝盖，我就退回去。', '我希望水只有脚踝深。', '若水高过腰部，就需要装备。',
    '我记得手册说水到腰部时不能前进。', '我想起那年雨水浸到我的小腿。', '水没有漫过膝盖。', '水面像一件齐腰的衣服。']) {
    assert.deepEqual(findWaterBodyExtentIssues(value, card), [], value);
  }
  const source = { ...card, levelFacts: { ...card.levelFacts, observationFacts: ['眼前的水只到小腿。'] } };
  assert.deepEqual(findWaterBodyExtentIssues('池水浸到我的腿肚。', source), []);
  assert.ok(findWaterBodyExtentIssues('池水没过小腿。', source).length);
  assert.ok(findWaterBodyExtentIssues('水最多到小腿。', source).length);
  const settled = { ...card, authorizedConsequence: '本轮行走处的水只到小腿。' };
  assert.deepEqual(findWaterBodyExtentIssues('水只到小腿。', settled), []);
  const conditional = { ...card, levelFacts: { ...card.levelFacts, observationFacts: ['如果水到小腿，就会变冷。'] } };
  assert.ok(findWaterBodyExtentIssues('水只到小腿。', conditional).length);
  const history = { ...card, previousContext: '刚才水只到小腿。' };
  assert.ok(findWaterBodyExtentIssues('水只到小腿。', history).length);
});

test('知识回想后接当前风和水汽不能被个人回忆作用域漏过', () => {
  const card = { levelFacts: { allowedFacts: ['圆形拱洞沿水道延伸。', '水温不冷不热。'] } };
  const text = '我忽然想起没人说过水底什么最杀人。凉风从拱洞吹来，水汽扑到鼻端。';
  assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '风或气流'));
});

test('规则里存在楼梯不证明此刻眼前有楼梯，回想知识不隐藏后续真实断言', () => {
  const card = { levelFacts: { allowedFacts: ['白瓷砖房间中有温水。', '深水入口通常为螺旋阶梯。'],
    observationFacts: ['白瓷砖房间中有温水。'] } };
  assert.ok(findUnsupportedSceneAssertions('眼前有一座螺旋阶梯。', card).some(({ identity }) => identity === '楼梯'));
  assert.ok(!findUnsupportedSceneAssertions('我记得书上说过，深水入口通常为螺旋阶梯。', card).some(({ identity }) => identity === '楼梯'));
  assert.ok(findUnsupportedSceneAssertions('我记得书上说过，深水入口通常为螺旋阶梯。眼前有一座螺旋阶梯。', card).some(({ identity }) => identity === '楼梯'));
  assert.ok(!findUnsupportedSceneAssertions('眼前有一座螺旋阶梯。', { levelFacts: { ...card.levelFacts,
    observationFacts: ['房间中有螺旋阶梯。'] } }).some(({ identity }) => identity === '楼梯'));
});

test('未知旋涡形态和水位逼近需要实际来源或结算，普通涟漪与假想不误杀', () => {
  const card = { levelFacts: { allowedFacts: ['水面有轻微涟漪。'], observationFacts: ['水面有轻微涟漪。'] } };
  assert.ok(findUnsupportedSceneAssertions('水面中央有一处旋涡似的浅凹。', card).some(({ identity }) => identity === '未经确认的局部形态'));
  assert.ok(findUnsupportedSceneAssertions('水一寸一寸地贴近鞋尖。', card).some(({ identity }) => identity === '未经结算的场景范围变化'));
  assert.ok(!findUnsupportedSceneAssertions('水面有轻微涟漪。', card).some(({ identity }) => identity === '未经结算的场景范围变化'));
  assert.ok(!findUnsupportedSceneAssertions('假如水一寸一寸地贴近鞋尖，我该怎么办？', card).some(({ identity }) => identity === '未经结算的场景范围变化'));
  assert.ok(!findUnsupportedSceneAssertions('水一寸一寸地贴近鞋尖。', { ...card, result: '水一寸一寸地贴近鞋尖。' })
    .some(({ identity }) => identity === '未经结算的场景范围变化'));
});

test('持续轻微涟漪不能被叙述抹成无波镜面，静止主体的否定仍正常', () => {
  const card = { levelFacts: { allowedFacts: ['液体表面均荡漾着轻微而永不停歇的涟漪。'] } };
  for (const text of ['水面没有任何涟漪。', '水面平得像一块玻璃。', '水面静止无波。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(({ identity }) => identity === '抹去永不停歇的水面涟漪'), text);
  }
  assert.ok(!findUnsupportedSceneAssertions('水面不是静止无波的。', card).some(({ identity }) => identity === '抹去永不停歇的水面涟漪'));
});

test('同句后半无关否定不能豁免水面肯定无波，否定先例不隐藏后来肯定', () => {
  const card = { levelFacts: { allowedFacts: ['液体表面均荡漾着轻微而永不停歇的涟漪。'] } };
  const denied = (text) => findUnsupportedSceneAssertions(text, card)
    .some(({ identity }) => identity === '抹去永不停歇的水面涟漪');
  for (const text of ['水面平得像一块玻璃，可我知道它下面不是空的。',
    '水面静止无波，可这不是我熟悉的泳池。',
    '水面不是静止无波的，但另一处水面没有任何涟漪。']) assert.equal(denied(text), true, text);
  for (const text of ['水面并非平滑玻璃，还在荡涟漪。',
    '水面并不是静止无波的，细小涟漪一直在。',
    '水面并不平得像一块玻璃。', '水面不是没有涟漪。',
    '水面保持平静，但细小水波仍在起伏。']) assert.equal(denied(text), false, text);
});

test('完整现场约束不能因写作卡上限丢失，不反射屏障不能照出脸', () => {
  const allowedFacts = Array.from({ length: 24 }, (_, i) => `第${i}面墙覆盖白瓷砖。`);
  allowedFacts.push('这道透明屏障不吸收与反射任何波长的光束。');
  const card = { levelFacts: { allowedFacts } };
  assert.ok(findUnsupportedSceneAssertions('透明屏障上隐约映出我的脸。', card).some(({ identity }) => identity === '把不反射的屏障写成镜面'));
  assert.ok(!findUnsupportedSceneAssertions('透明屏障没有映出我的脸。', card).some(({ identity }) => identity === '把不反射的屏障写成镜面'));
});

test('承托心情是意象不是承重测试，真实身体承重仍需证据', () => {
  const card = { levelFacts: { allowedFacts: ['海面平静。'] } };
  assert.equal(findUnsupportedSceneAssertions('平静能托住视线，也托住我的迟疑。', card).length, 0);
  assert.ok(findUnsupportedSceneAssertions('这片水能托住我的身体。', card).some((issue) => issue.identity === '未验证的功能或安全结论'));
});

test('明确空无一物的视野允许同义描述，但不推导背包或整个层级没有补给', () => {
  const card = { levelFacts: { allowedFacts: ['周围视野可见范围内不存在其他物体。'] } };
  assert.equal(findUnsupportedSceneAssertions('远处没有任何东西。', card).length, 0);
  for (const text of ['我的背包没有任何东西。', '整个层级没有补给。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some((issue) => issue.identity === '无依据的物件缺失结论'));
  }
});

test('无波规则不能被写成触岸浪花，反向否定不被误伤', () => {
  const card = { levelFacts: { allowedFacts: ['海面始终保持平静，无论物体落入或人跳入均无法激起任何波浪。'] } };
  assert.ok(findUnsupportedSceneAssertions('浪花触岸，海水拍在靴尖。', card).some((issue) => issue.identity === '把无波水面写成浪潮'));
  assert.equal(findUnsupportedSceneAssertions('没有浪花触岸。', card).length, 0);
});

test('崭新房间不能推导出门没有把手门轴或严丝合缝', () => {
  const card = { levelFacts: { allowedFacts: ['门连接房间与走廊，砖墙与水泥地完全崭新。'] } };
  const text = '每一扇门都严丝合缝，既无把手也无门轴。';
  const errors = findUnsupportedSceneAssertions(text, card);
  assert.ok(errors.some(({ identity }) => identity === '新增的严密接合结论'));
  assert.ok(errors.some(({ identity }) => identity === '无依据的构件缺失结论'));
  assert.deepEqual(findUnsupportedSceneAssertions(text, { levelFacts: { allowedFacts: [text] } }), []);
});

test('严重身体症状须来自角色实际结算，危险资料不授权已经受伤', () => {
  const card = { levelFacts: { allowedFacts: ['白色水池连接着走道，低温可能引发痉挛。'] },
    protagonist: { condition: '状态正常' } };
  assert.ok(findUnsupportedSceneAssertions('我站在刚结束的痉挛里。', card)
    .some(({ identity }) => identity === '未经结算的身体症状'));
  assert.equal(findUnsupportedSceneAssertions('我并没有痉挛。', card).length, 0);
  assert.equal(findUnsupportedSceneAssertions('痉挛使我无法站稳。',
    { ...card, authorizedConsequence: '低温引发痉挛' }).length, 0);
});

test('真实自动评分96分的失败稿：未提供镜墙，不能靠意象凭空添加', () => {
  const card = { levelFacts: { allowedFacts: ['入口收银门厅内有自动售货机、收银机和手持扫描器。'] } };
  assert.equal(findUnsupportedSceneAssertions('镶满镜面的墙面将四周杂乱的光影无限折叠，像一张被反复揉搓的地图。', card)[0].identity, '镜面结构');
});

test('空间身份检查适用所有层级，保留有依据的结构、否定与回忆', () => {
  const card = { levelFacts: { allowedFacts: ['室内房间有瓷砖地面。'] } };
  for (const noun of ['地毯', '水池', '楼梯', '管道', '吊灯', '积雪']) {
    assert.equal(findUnsupportedSceneAssertions(`眼前的${noun}很清楚。`, card).length, 1);
    assert.equal(findUnsupportedSceneAssertions(`这里没有${noun}。`, card).length, 0);
    assert.equal(findUnsupportedSceneAssertions(`我想起家里的${noun}。`, card).length, 0);
    assert.equal(findUnsupportedSceneAssertions(`眼前的${noun}很清楚。`, { levelFacts: { allowedFacts: [`房间有${noun}。`] } }).length, 0);
  }
});

test('不能把未记载的防护设施缺失写成现场事实', () => {
  const card = { levelFacts: { allowedFacts: ['白色水池连接着走道，部分水池较深。'] } };
  assert.ok(findUnsupportedSceneAssertions('水池边缘没有多余的扶手。', card)
    .some(({ identity }) => identity === '无依据的防护结构缺失结论'));
  assert.equal(findUnsupportedSceneAssertions('水池边缘没有扶手。',
    { levelFacts: { allowedFacts: ['水池边缘没有扶手。'] } }).length, 0);
});

test('只按本轮事实校核微观属性，拒绝凭空补湿气、磨痕、绳结与晃动', () => {
  const card = { levelFacts: { allowedFacts: ['木柱上钉着铁环，绳子从环中穿过。'] } };
  const text = '木板边缘带着湿气。铁环口有磨痕，绳头打着绳结。风一过，绳身轻轻晃动。';
  const labels = findUnsupportedSceneAssertions(text, card).map(({ identity }) => identity);
  assert.ok(labels.includes('风或气流'));
  assert.ok(labels.includes('湿润或水迹'));
  assert.ok(labels.includes('磨损或污痕'));
  assert.ok(labels.includes('新增的连接细节'));
  assert.ok(labels.includes('物体晃动或震动'));
});

test('材料明确给出的微观属性可以进入正文，否定句不被当作新增事实', () => {
  const card = { levelFacts: { allowedFacts: ['冷风吹过潮湿木板，旧绳结会轻轻晃动。'] } };
  assert.deepEqual(findUnsupportedSceneAssertions('冷风吹过潮湿木板，旧绳结轻轻晃动。', card), []);
  assert.deepEqual(findUnsupportedSceneAssertions('木板没有湿气，绳子没有晃动。', { levelFacts: { allowedFacts: ['木板和绳子都在眼前。'] } }), []);
});

test('只看见外形不能发明风化成因、借力功能或未来安全结论', () => {
  const card = { levelFacts: { allowedFacts: ['木柱上钉着铁环，绳子从环中穿过，另一端松松系在木桩上。'] } };
  const text = '木纹被风和潮啮出浅坑。这截绳能让人随时扣住借力。就算有人踏过，连接处也不会突然脱位。';
  const labels = findUnsupportedSceneAssertions(text, card).map(({ identity }) => identity);
  assert.ok(labels.includes('风化或老化成因'));
  assert.ok(labels.includes('未验证的功能或安全结论'));
});

test('连接与运动的常见变体仍须有来源，不能靠拆开词形漏检', () => {
  const card = { levelFacts: { allowedFacts: ['木柱上钉着铁环，绳子从环中穿过。环境里有微风。'] } };
  const text = '绳尾绕了两圈，打个不易松开的结。环口一点不放滑，铁环钉得很牢。风穿过时，绳身轻轻晃。';
  const labels = findUnsupportedSceneAssertions(text, card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的连接细节'));
  assert.ok(labels.includes('物体晃动或震动'));
});

test('别的物体会动或绳子仅仅系着，不能授权绳索运动和牢固结论', () => {
  const card = { levelFacts: { allowedFacts: ['云层缓慢移动。木桩上系着绳子。最外层的草会被风吹动。'] } };
  const text = '绳头被牢牢缚紧，绑扎的位置不动。风一来绳子跟着轻晃，因此不至于绊住脚步。';
  const labels = findUnsupportedSceneAssertions(text, card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的连接牢固结论'));
  assert.ok(labels.includes('绳索自行运动'));
  assert.ok(labels.includes('未验证的功能或安全结论'));
});

test('空气有湿意不授权铁环水雾，未抵达时段的声响也不能挪到当前', () => {
  const card = { action: '观察铁环', narrativeActionAuthority: { canRelocate: false }, levelFacts: { allowedFacts: [
    '微风略带湿意。铁环表面是暗沉的铁灰色。',
    '天色昏下去后，木板会发出闷响。',
  ] } };
  const labels = findUnsupportedSceneAssertions('铁环经年受潮，表面蒙着一层水雾。脚下木板发出闷响。', card).map(({ identity }) => identity);
  assert.ok(labels.includes('物体表面的湿润或水迹'));
  assert.ok(labels.includes('物体发出声响'));
});

test('来源的湿意可以写成微风湿润，但不能扩张为承重功能', () => {
  const card = { levelFacts: { allowedFacts: ['和煦的微风略带湿意。木板纵向拼接。'] } };
  const issues = findUnsupportedSceneAssertions('微风湿润，吹过脸侧。木板足以托住渡口日常的重量。', card);
  assert.equal(issues.some(({ identity }) => identity === '湿润或水迹'), false);
  assert.ok(issues.some(({ identity }) => identity === '未验证的功能或安全结论'));
});

test('贴紧、够得着和云压低声音都不是连接资料自动授权的事实', () => {
  const card = { levelFacts: { allowedFacts: ['铁环钉在木柱上，绳子从环内穿过。云层围着渡口。'] } };
  const labels = findUnsupportedSceneAssertions('铁环与木柱贴得紧密，没有错位。绳子看得见也够得着。声响被云压低。', card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的连接牢固结论'));
  assert.ok(labels.includes('未验证的功能或安全结论'));
  assert.ok(labels.includes('新增的声学因果'));
});

test('搜索不能凭空宣布没有岔路、藏物、落脚点或危险', () => {
  const card = { levelFacts: { allowedFacts: ['栈桥由木板拼接，四周有云。'] } };
  const labels = findUnsupportedSceneAssertions(
    '桥边没有岔路，也没有额外藏物。云里没有可供落脚的边，附近没有危险。', card,
  ).map(({ identity }) => identity);
  assert.ok(labels.includes('无依据的路线缺失结论'));
  assert.ok(labels.includes('无依据的物件缺失结论'));
  assert.ok(labels.includes('无依据的落脚或支撑缺失结论'));
  assert.ok(labels.includes('无依据的安全缺失结论'));
});

test('没有路通向别处也是无依据的路线缺失结论', () => {
  const issues = findUnsupportedSceneAssertions('渡口四面都是云，没有路通向别处。', {
    levelFacts: { allowedFacts: ['渡口四面都是云。'] },
  });
  assert.ok(issues.some((issue) => issue.identity === '无依据的路线缺失结论'));
});

test('没有阴影与脚边分属不同描述时不误判成没有落脚处', () => {
  const issues = findUnsupportedSceneAssertions(
    '冷白灯把入口照得没有一丝阴影，我站在门厅里，脚边映着收银台的轮廓。',
    { levelFacts: { allowedFacts: ['入口门厅内有冷白灯和收银台。'] } },
  );
  assert.equal(issues.some((issue) => issue.identity === '无依据的落脚或支撑缺失结论'), false);
});

test('来源只有水声不等于水声正在主动靠近', () => {
  const card = { levelFacts: { allowedFacts: ['相连走道深处能听见细微水声。'] } };
  assert.ok(findUnsupportedSceneAssertions('细微水声沿走道缓慢靠近。', card)
    .some((issue) => issue.identity === '声音自行接近'));
  assert.equal(findUnsupportedSceneAssertions('走道深处有细微水声。', card).length, 0);
});

test('来源只有水波时不能凭空增加气泡', () => {
  const issues = findUnsupportedSceneAssertions('一串气泡贴着水面破了。', {
    levelFacts: { allowedFacts: ['温水表面有轻微波纹。'] },
  });
  assert.ok(issues.some((issue) => issue.identity === '新增气泡'));
});

test('后半句的想起或可能不能掩护前半句凭空断言水体气味', () => {
  const card = { levelFacts: { allowedFacts: ['水面一直荡着轻微涟漪。', '深水区域容易迷路。'] } };
  const issues = findUnsupportedSceneAssertions('近处的水没有气味，却让我想起几个可能拐错的路口。', card);
  assert.ok(issues.some((issue) => issue.identity === '新增的气味或气息'));
});

test('数量很多不授权虚构柱子的疏密分布、水下深度或水体气味', () => {
  const card = { levelFacts: { allowedFacts: ['许多柱子从温水下伸出，数量难以统计。'] } };
  const issues = findUnsupportedSceneAssertions(
    '温水的气息围绕鼻端。柱子有些密集成束，有些稀疏散落，水下部分一直延伸得极深。', card,
  );
  const labels = issues.map(({ identity }) => identity);
  assert.ok(labels.includes('新增的气味或气息'));
  assert.ok(labels.includes('新增的疏密分布'));
  assert.ok(labels.includes('新增的水下延伸结论'));
});

test('现实记忆里的杯壁水汽不冒充当前场景湿气', () => {
  const issues = findUnsupportedSceneAssertions('我记得杯壁上那层水汽，当时无人需要提防它。', {
    levelFacts: { allowedFacts: ['房间铺着白色瓷砖。'] },
  });
  assert.equal(issues.some(({ identity }) => identity === '湿润或水迹'), false);
});

test('水温恒定不授权阴冷气体或水面白气', () => {
  const card = { levelFacts: { allowedFacts: ['水体的温度恒定在不冷不热的程度。', '水面有轻微涟漪。'] } };
  const issues = findUnsupportedSceneAssertions('阴冷的气体在四下弥漫。\n\n温水拍上岸沿，带出一缕白气。', card);
  assert.ok(issues.some(({ identity }) => identity === '新增的阴冷环境'));
  assert.ok(issues.some(({ identity }) => identity === '新增的水面蒸汽'));
});

test('恒常瓷砖薄水雾不授权水面热蒸汽或高湿凝珠', () => {
  const card = { levelFacts: {
    allowedFacts: ['房间里有浴缸。', '无论何时，瓷砖上都覆满一层稀薄的水雾。',
      '倘若房间湿度过大，雾汽则以小水珠的形式凝结。'],
    observationFacts: ['房间里有浴缸。', '无论何时，瓷砖上都覆满一层稀薄的水雾。'],
  } };
  const labels = findUnsupportedSceneAssertions('浴缸水面冒着蒸汽和一缕白气。瓷砖上凝出了水珠。', card)
    .map(({ identity }) => identity);
  assert.ok(labels.includes('新增的水面蒸汽'));
  assert.ok(labels.includes('湿润或水迹'));
  assert.ok(!findUnsupportedSceneAssertions('瓷砖上覆着稀薄的水雾。', card)
    .some(({ identity }) => identity === '新增的水雾'));
});

test('水池资料不授权无缝接合、沿走道延伸、水下温流成因或纯净结论', () => {
  const card = { levelFacts: { allowedFacts: ['房间里流淌着微波起伏的温水，墙面铺着白色瓷砖。'] } };
  const narrative = '温水没有杂质。池面与走道边沿无缝接合，水面的弧度顺着走道方向延伸。温流在下方轻轻推涌，才形成一圈圈起伏。';
  const labels = findUnsupportedSceneAssertions(narrative, card).map(({ identity }) => identity);
  assert.ok(labels.includes('无依据的水体纯净结论'));
  assert.ok(labels.includes('新增的无缝连接'));
  assert.ok(labels.includes('新增的路径几何关系'));
  assert.ok(labels.includes('新增的水下流动成因'));
});

test('切入刚结束不等于主人公自动获得眩晕或滞钝症状', () => {
  const card = { previousContext: '切入刚刚结束', levelFacts: { allowedFacts: ['脚下是温水。'] } };
  const labels = findUnsupportedSceneAssertions('温水让我甩掉切入后的滞钝。', card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的切入身体症状'));
});

test('轻微水波不能升级为会推动人物的浪潮', () => {
  const card = { levelFacts: { allowedFacts: ['温水表面只有轻微涟漪。'] } };
  const labels = findUnsupportedSceneAssertions('浪潮推我站稳脚跟，又把慌乱压回脚底。', card).map(({ identity }) => identity);
  assert.ok(labels.includes('把轻微水波夸成浪潮'));
  assert.ok(labels.includes('新增的水体施力'));
});

test('房间简单整洁不等于无台阶无接缝或走起来不受阻', () => {
  const card = { levelFacts: { allowedFacts: ['房间构造简单，设计平滑整洁。'] } };
  const labels = findUnsupportedSceneAssertions('这里没有突兀的台阶，也看不到接缝，走起来不会绊脚。', card).map(({ identity }) => identity);
  assert.ok(labels.includes('无依据的结构缺失结论'));
  assert.ok(labels.includes('无依据的接缝缺失结论'));
  assert.ok(labels.includes('新增的通行体验或结果'));
});

test('房间简单整洁不授权方形、空摆设、无标记或墙面回声', () => {
  const card = { levelFacts: { allowedFacts: ['小房间构造简单，表面平滑整洁。', '环境噪音会突然变小。'] } };
  const narrative = '小房间呈方形，没有多余摆设，也没有可辨认的标记。水声在墙面回敲。';
  const labels = findUnsupportedSceneAssertions(narrative, card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的空间形状'));
  assert.ok(labels.includes('无依据的陈设或标记缺失结论'));
  assert.ok(labels.includes('新增的墙面回声'));
});

test('无依据的否定结论保留精确坏短语，供最终收口只删该从句', () => {
  const [issue] = findUnsupportedSceneAssertions(
    '较小的房间构造简单，没有多余的装饰，只有平滑整齐的线条。',
    { levelFacts: { allowedFacts: ['较小的房间构造简单，设计平滑整洁。'] } },
  );
  assert.equal(issue.identity, '无依据的陈设或标记缺失结论');
  assert.equal(issue.fragment, '没有多余的装饰');
  assert.equal(issue.pruneMode, 'clause');
});

test('水波让蓝绿色倒影轻晃不是物体凭空自行晃动', () => {
  const issues = findUnsupportedSceneAssertions('水波缓起，蓝绿色的倒影在水面轻轻晃动。', {
    levelFacts: { allowedFacts: ['水体呈蓝绿色，液体表面始终有轻微涟漪。'] },
  });
  assert.ok(!issues.some(({ identity }) => identity === '物体晃动或震动'));
});

test('观察不能虚构走进去后的通行体验，也不能把无声水波写成唯一声响', () => {
  const card = { levelFacts: { allowedFacts: ['小房间设计平滑整洁。', '水波不再发出应有的荡漾声。', '水体是白色瓷砖之外唯一的颜色，呈蓝绿色。'] } };
  const narrative = '走进去时脚步不会被任何粗糙打断。满池微波泛起的细小动静，成了耳边唯一声响。阴沉水底暗藏着模糊的轮廓，视线又被无形屏障挡住。除了白色，再也寻不到其他颜色。';
  const labels = findUnsupportedSceneAssertions(narrative, card).map(({ identity }) => identity);
  assert.ok(labels.includes('新增的通行体验或结果'));
  assert.ok(labels.includes('把无声水波改写成有声水波'));
  assert.ok(labels.includes('新增的不明轮廓'));
  assert.ok(labels.includes('无形屏障'));
  assert.ok(labels.includes('抹去水体颜色例外'));
});

test('有水不等于潮气扑脸，声音变小也不授权白瓷是成因', () => {
  const card = { levelFacts: { allowedFacts: ['房间中有温水。', '环境噪音会突然减小，原因尚不清楚。'] } };
  const issues = findUnsupportedSceneAssertions('温水的潮气扑在脸上。\n\n远处声响被这里的白压到极低。', card);
  assert.ok(issues.some(({ identity }) => identity === '湿润或水迹'));
  assert.ok(issues.some(({ identity }) => identity === '新增的声学成因'));
});

test('声音异常的原因不明时，不能改写成墙面收拢脚步声', () => {
  const card = { levelFacts: { allowedFacts: ['环境噪音会突然减小，原因尚不清楚。', '墙面铺着瓷砖。'] } };
  const issues = findUnsupportedSceneAssertions('脚步声像被厚实的墙面轻轻收拢。', card);
  assert.ok(issues.some(({ identity }) => identity === '新增的声学成因'));
});

test('环境噪音不授权人声脚步声，整洁走道不自动适合通行或解决迷路', () => {
  const card = { levelFacts: { allowedFacts: ['环境噪音会突然变小。', '小房间构造简单，表面平滑整洁。'] } };
  const labels = findUnsupportedSceneAssertions('原本的人声与脚步声被吸走。走道适合走路，解决了近处的迷路风险，水面就在手边，浅池底下还有暗沟。', card)
    .map(({ identity }) => identity);
  assert.ok(labels.includes('新增的人声'));
  assert.ok(labels.includes('新增的脚步声'));
  assert.ok(labels.includes('未验证的功能或安全结论'));
  assert.ok(labels.includes('沟渠结构'));
});

test('观察不能凭空宣布没有落差、据点、终点或绕行路径', () => {
  const card = { levelFacts: { allowedFacts: ['白色瓷砖之间有水池与相连走道。'] } };
  const labels = findUnsupportedSceneAssertions('池边没有明显落差。这里没有可停留的据点。走道没有清晰终点，我确认没有路径能绕过去。', card)
    .map(({ identity }) => identity);
  assert.ok(labels.includes('无依据的高低差缺失结论'));
  assert.ok(labels.includes('无依据的陈设或标记缺失结论'));
  assert.ok(labels.includes('无依据的路线缺失结论'));
});

test('不冷不热不能写成热水，部分小房间不能扩成所有房间走廊', () => {
  const card = { levelFacts: { allowedFacts: [
    '水体的温度恒定在不冷不热的程度。',
    '一些较小的房间构造简单，设计平滑整洁。',
  ] } };
  const labels = findUnsupportedSceneAssertions('水是热的。无数房间与走廊的表面都构造简单、平滑整洁。', card)
    .map(({ identity }) => identity);
  assert.ok(labels.includes('把恒定温水夸成热水'));
  assert.ok(labels.includes('把部分小房间扩大成全部空间'));
});

test('蓝绿色水体不能被白瓷环境同化成白水', () => {
  const card = { levelFacts: { allowedFacts: ['墙、顶与地面均铺白瓷砖，水体是唯一的蓝绿色。'] } };
  for (const text of ['我盯着那池白水。', '白色的水面还在起伏。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card)
      .some(({ identity }) => identity === '把蓝绿色水体写成白水'));
  }
  assert.equal(findUnsupportedSceneAssertions('蓝绿色水面贴着白瓷砖。', card).length, 0);
});

test('真实凉爽室温授权普通裸露皮肤凉感，不授权物体导冷、冷热气流或伤害', () => {
  const card = { levelFacts: { allowedFacts: ['室内温度保持在令人凉爽的十七摄氏度。', '房间里有瓷砖。'] } };
  for (const text of ['十七摄氏度的凉意贴在皮肤上。', '凉意掠过裸露的手臂。', '后颈感到一丝凉意。',
    '呼吸被周身稳稳的凉意拢住。', '连空气里的凉意都保持着同样的温度。']) {
    assert.ok(!findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '冷热气息'), text);
  }
  for (const text of ['凉意从地砖沿脚底透到皮肤上。', '我摸到瓷砖，指尖的凉意窜上皮肤。',
    '凉意令皮肤刺痛发麻。', '寒气裹住皮肤。', '热意贴在皮肤上。', '热气从墙边冒出来。', '风裹着凉意吹来。']) {
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '冷热气息'), text);
  }
});

test('局部凉水、未来凉爽、否定凉爽和回忆不能授权当前室内皮肤凉感', () => {
  const text = '凉意贴在皮肤上。';
  for (const fact of ['池水十分凉爽。', '如果空气变得凉爽，灯就会熄灭。', '屋内并不凉爽。', '我记得家里空气微凉。']) {
    const card = { levelFacts: { allowedFacts: [fact] } };
    assert.ok(findUnsupportedSceneAssertions(text, card).some(issue => issue.identity === '冷热气息'), fact);
  }
});

test('已记录凉意或寒气不授权新增热流，热流也不能把普通凉意当当前事实', () => {
  for (const [fact, sentence] of [['空气里有一丝凉意。', '墙边的暖流裹住我。'],
    ['房间内冒着寒气。', '热气从水面涌出。'], ['空气中有热气。', '凉意贴在皮肤上。']]) {
    assert.ok(findUnsupportedSceneAssertions(sentence, { levelFacts: { allowedFacts: [fact] } })
      .some(issue => issue.identity === '冷热气息'));
  }
});
