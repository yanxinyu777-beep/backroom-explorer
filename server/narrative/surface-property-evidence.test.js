import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { findSurfacePropertyBindingIssues, buildSurfacePropertyAuthority, sourceSurfaceSubjectNotes, hasSupportedSurfaceProperty } from './material-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { buildSingleScenePrompt } from './scene-blocks.js';
import { readPrimarySourceFixture } from '../../test/fixtures/primary-source-fixture.js';
import { createInitialSourceScope, projectSourceTurn } from '../source-turn-scope.js';

const card = (facts, extra = {}) => ({ levelFacts: { allowedFacts: facts }, ...extra });

test('墙面薄水雾、潮湿和洁净不能凭全局同词族授权地面或台面', () => {
  const source = card(['墙面覆着水雾，墙砖湿润而干净。地面是木板。台面是金属。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙砖覆着水雾，墙面湿润而干净。', source), []);
  for (const text of ['地砖覆着水雾。', '台面上覆着水雾。', '湿润的地面在脚下。', '台面很干净。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, source).length > 0, text);
  }
});

test('同名墙砖和地砖按不同主体/属性分别保留，共享明文才共享', () => {
  const separate = card(['墙砖覆着水雾。地砖湿润。台面很干净。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙砖有一层水雾。湿润的地砖旁是干净的台面。', separate), []);
  assert.ok(findSurfacePropertyBindingIssues('地砖也覆着水雾。', separate).length);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙砖湿润。', separate), []); // same-surface film implies mild moisture
  assert.ok(findSurfacePropertyBindingIssues('地砖覆着水雾。', card(['地砖湿润。'])).length); // not reversible
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面与地面都很湿润。', card(['墙面与地面都很湿润。'])), []);
});

test('同一原段省略的瓷砖主体继承最近明确材质关系，不跨来源事实继承', () => {
  const source = card(['墙面均铺上光滑、洁白的瓷砖。瓷砖上覆着稀薄水雾。地面铺木板。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面有稀薄水雾。', source), []);
  assert.ok(findSurfacePropertyBindingIssues('地面有稀薄水雾。', source).length);
  const independent = card(['墙面铺瓷砖。', '瓷砖覆着水雾。']);
  assert.ok(findSurfacePropertyBindingIssues('墙砖覆着水雾。', independent).length);
});

test('否定/比较/回忆/未触发条件不被误算成当前肯定，双重否定不能藏新增属性', () => {
  const source = card(['墙面覆着水雾。地面为木板。']);
  for (const text of ['地面没有水雾。', '地面并不湿润。', '不是地面有水雾。', '不是所有地面都很干净。', '地面像湿润的墙面。',
    '我想起家里湿润的地面。', '倘若地砖上覆着水雾，我就看不清地面。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, source), [], text);
  }
  assert.ok(findSurfacePropertyBindingIssues('地面不是没有水雾。', source).length);
  assert.ok(findSurfacePropertyBindingIssues('我想起家里的木地板。眼前地面覆着水雾。', source).length);
});

test('来源中的否定、旧案例和未触发高湿规则不授权新表面状态', () => {
  for (const facts of [['墙面没有水雾。'], ['某流浪者报告称，墙面覆着水雾。'],
    ['倘若房间湿度过大，墙面会凝出水珠。'], ['在沐浴时，地面会变得潮湿。']]) {
    const text = facts[0].includes('水珠') ? '墙面挂着水珠。' : facts[0].includes('潮湿') ? '地面潮湿。' : '墙面覆着水雾。';
    assert.ok(findSurfacePropertyBindingIssues(text, card(facts)).length > 0, facts[0]);
  }
  assert.ok(findSurfacePropertyBindingIssues('地面潮湿。', card(['墙面是白色的，如果房间湿度增加，地面潮湿。'])).length);
});

test('常驻膜状态不授权下落/飘散/蔓延事件，真实当前事件按事件和表面分别支持', () => {
  const permanent = card(['墙面覆着稀薄水雾。地面是木板，台面是金属。']);
  for (const text of ['墙面的水雾落在地面上。', '墙面的雾汽落了下来。', '墙面的水雾慢慢飘散。',
    '墙面的水雾泛着微光，一点点落在台面和地砖上。', '墙面的水雾开始蔓延。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, permanent).some((issue) => issue.event), text);
  }
  const falling = card(['墙面水雾滴落到地面。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面的水雾落在地面。', falling), []);
  assert.ok(findSurfacePropertyBindingIssues('墙面的水雾落在台面。', falling).length);
  assert.ok(findSurfacePropertyBindingIssues('墙面的水雾飘散。', falling).length);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面的水雾慢慢飘散。', card(['墙面水雾缓缓飘散。'])), []);
});

test('未发生的雾事件不拦为已发生，光线落下不能被前句水雾冒名', () => {
  const source = card(['墙面覆着水雾。']);
  for (const text of ['墙面的水雾没有落下。', '倘若墙面水雾落下，地面会湿。',
    '我想起家里落下的水雾。', '墙面覆着水雾，灯光落在台面上。']) {
    assert.deepEqual(findSurfacePropertyBindingIssues(text, source), [], text);
  }
});

test('只有程序实际授权的明确状态/事件能补充来源，动作文本或旧上下文不能授权', () => {
  const facts = ['墙面覆着水雾。台面是金属，地面为木板。'];
  const settled = card(facts, { actionResolution: { authorized: true }, result: '台面已经湿润。',
    authorizedConsequence: '墙面的水雾落在地面。' });
  assert.deepEqual(findSurfacePropertyBindingIssues('台面湿润。墙面的水雾落在地面。', settled), []);
  assert.ok(!findUnsupportedSceneAssertions('台面湿润。', settled).some((issue) => /湿润|属性/u.test(issue.identity)));
  assert.ok(findSurfacePropertyBindingIssues('台面湿润。', { ...settled, actionResolution: { authorized: false } }).length);
  assert.ok(findSurfacePropertyBindingIssues('台面湿润。', card(facts, { action: '让台面湿润', previousContext: '台面湿润。' })).length);
});

test('薄水膜/水雾只向同主体的微湿单向蕴含，不推出饱和、凝珠、空气或接触', () => {
  for (const fact of ['墙面覆着稀薄水雾。', '墙砖上覆着薄薄的水膜。']) {
    const source = card([fact]);
    assert.deepEqual(findSurfacePropertyBindingIssues('墙面微湿。墙砖湿润。', source), []);
    assert.deepEqual(findUnsupportedSceneAssertions('墙面微湿。墙砖湿润。', source), []);
    assert.ok(findSurfacePropertyBindingIssues('地砖微湿。', source).length);
    assert.ok(findSurfacePropertyBindingIssues('台面湿润。', source).length);
    assert.ok(findSurfacePropertyBindingIssues('墙砖湿淋淋。', source).length);
    assert.ok(findSurfacePropertyBindingIssues('墙面挂着水珠。', source).length);
    assert.ok(findUnsupportedSceneAssertions('空气里潮气扑面。', source).length);
    assert.ok(findUnsupportedSceneAssertions('墙面有热蒸汽。', source).length);
    assert.ok(findUnsupportedSceneAssertions('湿润的空气里是微湿的墙面。', source).length);
  }
  assert.ok(findSurfacePropertyBindingIssues('墙面覆着水雾。', card(['墙面潮湿。'])).length);
});

test('全称洁净法则保留光滑载体限定，真正无载体限制的全称仍保留', () => {
  const limited = card(['墙面光滑。', '光洁如新是这里的内核，任何形式的污秽在光滑的物品表面永无驻足之地。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面很干净。', limited), []);
  assert.ok(findSurfacePropertyBindingIssues('所有物件都光洁如新，地面和台面也很干净。', limited).length);
  const universal = card(['所有物品表面都很干净。']);
  assert.deepEqual(findSurfacePropertyBindingIssues('所有物件都光洁如新，地面和台面也很干净。', universal), []);
  assert.ok(findSurfacePropertyBindingIssues('地面很干净。', card(['地面上堆着干净的衣服。'])).length);
  assert.ok(findSurfacePropertyBindingIssues('地面很干净。', card(['并不是任何形式的污秽在光滑的物品表面永无驻足之地。'])).length);
});

test('光滑洁净规则仅用源中同载体证据，不从粗糙、干净、材质或正文自证取得光滑许可', () => {
  const law = '任何形式的污秽在光滑的物品表面永无驻足之地。';
  const source = card(['墙面光滑。地面粗糙。洗手台光滑。', law]);
  for (const text of ['墙面很干净。', '洗手台很干净。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, source), true, text);
    assert.deepEqual(findSurfacePropertyBindingIssues(text, source), [], text);
  }
  for (const text of ['粗糙的地面很干净。', '天花板很干净。', '桌面很干净。', '柜面很干净。',
    '光滑的地面很干净。', '粗糙的墙面很干净。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, source), false, text);
    assert.ok(findSurfacePropertyBindingIssues(text, source).length, text);
  }
  for (const description of ['墙面是玻璃。', '墙面铺瓷砖。', '墙面干净。', '墙面不光滑。', '墙面粗糙。']) {
    const authority = buildSurfacePropertyAuthority(card([description, law]));
    assert.ok(!authority.carrierTraits?.some(({ surface, predicate, value }) => surface === '墙面' && predicate === 'smooth' && value === true), description);
  }
  assert.equal(hasSupportedSurfaceProperty('天花板干净。', '天花板干净', card(['墙面干净。', law])), false);
  assert.equal(hasSupportedSurfaceProperty('墙面干净。', '墙面干净', card(['墙面不光滑。', law])), false);
});

test('光滑载体条件和传闻不满足洁净规则，独立明文的洁净状态不被误删', () => {
  const law = '任何形式的污秽在光滑的物品表面永无驻足之地。';
  for (const description of ['如果灯亮，墙面光滑。', '某流浪者报告称，墙面光滑。', '墙面可能光滑。']) {
    const source = card([description, law]);
    assert.equal(hasSupportedSurfaceProperty('墙面干净。', '墙面干净', source), false, description);
    assert.ok(findSurfacePropertyBindingIssues('墙面干净。', source).length, description);
  }
  const explicit = card(['地面粗糙而干净。', law]);
  assert.equal(hasSupportedSurfaceProperty('地面干净。', '地面干净', explicit), true);
  assert.deepEqual(findSurfacePropertyBindingIssues('地面干净。', explicit), []);
});

test('附近物品的光滑不借给洗手台，未知物品也不能借墙面取得洁净许可', () => {
  const law = '任何形式的污秽在光滑的物品表面永无驻足之地。';
  for (const description of ['洗手台旁的石头很光滑。', '洗手台上放着光滑的石头。', '墙面旁边的椅子很光滑。']) {
    const source = card([description, law]);
    assert.equal(hasSupportedSurfaceProperty('洗手台干净。', '洗手台干净', source), false, description);
    assert.equal(hasSupportedSurfaceProperty('墙面干净。', '墙面干净', source), false, description);
    assert.ok(!buildSurfacePropertyAuthority(source).carrierTraits.some(({ value }) => value === true), description);
  }
  const source = card(['墙面很光滑。', law]);
  assert.equal(hasSupportedSurfaceProperty('墙边的石头很干净。', '墙边的石头很干净', source), false);
  assert.equal(hasSupportedSurfaceProperty('墙面很干净。', '墙面很干净', source), true);
});

test('真实C770光滑墙面与洁净法则不伪造其他主体来源；中性观感另行授权，水雾关系不变', async () => {
  const corpus = await readPrimarySourceFixture();
  const level = corpus.entries.find(({ level }) => level.slug === 'level-c-770').level;
  const before = JSON.stringify(level);
  const projection = projectSourceTurn(level, createInitialSourceScope(level));
  const source = { levelSlug: level.slug, sourceScope: projection.scope, levelFacts: {
    writingUnits: projection.writingUnits, sourceScopeAudit: projection.audit, validationSourceRecords: projection.validationEntries } };
  const graph = buildSurfacePropertyAuthority(source);
  const rule = graph.bindings.find(({ surface, predicate }) => surface === '*' && predicate === 'clean');
  assert.deepEqual(rule.carrierConstraint, { predicate: 'smooth' });
  assert.equal(rule.sourceRef.text.slice(rule.sourceRef.charStart, rule.sourceRef.charEnd),
    '光洁如新是此层级的内核，任何形式的污秽在光滑的物品表面永无驻足之地。');
  const wall = graph.carrierTraits.find(({ surface, predicate, value }) => surface === '墙面' && predicate === 'smooth' && value === true);
  assert.ok(wall.sourceRef.text.slice(wall.sourceRef.charStart, wall.sourceRef.charEnd).includes('卫生间的墙面均铺上光滑、洁白的瓷砖'));
  assert.notDeepEqual(rule.sourceRef, wall.sourceRef);
  for (const text of ['墙面干净。', '墙面微微湿润。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, source), true, text);
    assert.deepEqual(findSurfacePropertyBindingIssues(text, source), [], text);
  }
  for (const text of ['地面干净。', '洗手台干净。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, source), false, 'authorial latitude is not a source relation');
    assert.deepEqual(findSurfacePropertyBindingIssues(text, source), [], text);
  }
  for (const text of ['地面微微湿润。', '墙面挂着水珠。']) {
    assert.equal(hasSupportedSurfaceProperty(text, text, source), false, text);
    assert.ok(findSurfacePropertyBindingIssues(text, source).length, text);
  }
  assert.equal(hasSupportedSurfaceProperty('粗糙的墙面干净。', '粗糙的墙面干净', source), false);
  const physicalSource = { ...source, levelFacts: { ...source.levelFacts,
    allowedFacts: projection.writingUnits.map(unit => unit.text) } };
  assert.ok(findUnsupportedSceneAssertions('粗糙的墙面干净。', physicalSource)
    .some(issue => issue.identity === '新增的粗糙表面'), 'neutral clean does not authorize a conflicting material/texture');
  assert.deepEqual(buildSurfacePropertyAuthority(source), graph, 'no source binding was installed by the new permission');
  const film = graph.bindings.find(({ surface, predicate }) => surface === '墙面' && predicate === 'film');
  const moisture = graph.bindings.find(({ surface, predicate }) => surface === '墙面' && predicate === 'moisture');
  assert.deepEqual(moisture.sourceRef, film.sourceRef);
  assert.equal(moisture.derivation.rule, 'surface-water-film-implies-moisture-v1');
  assert.equal(JSON.stringify(level), before);
  const phaseOnly = structuredClone(source);
  phaseOnly.levelFacts.writingUnits = phaseOnly.levelFacts.writingUnits.map(unit => unit.sourceRef.charStart === wall.sourceRef.charStart
    ? { ...unit, role: 'phase-knowledge', activationRefs: [{ text: '未结算的阶段触发' }] } : unit);
  assert.equal(hasSupportedSurfaceProperty('墙面干净。', '墙面干净', phaseOnly), false);
});

test('冻结的648字真实机器漏放稿现在必须拒绝，旧93分/4次请求记录不变', async () => {
  const root = new URL('../../artifacts/text-validation/post-fix-v22-20261016/counterexample-v1/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  const bytes = await readFile(new URL('runtime-result.json', root));
  const original = JSON.parse(bytes.toString('utf8'));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.originalRuntimeResultSha256);
  assert.equal(original.machinePassed, true);
  assert.equal(original.scene._qualityResult.score, 93);
  assert.equal(original.budget.used.textCalls, 4);
  const authority = original.scene._sceneCard;
  assert.deepEqual(findSurfacePropertyBindingIssues('墙面瓷砖上覆着稀薄水雾。', authority), []);
  const issues = findUnsupportedSceneAssertions(original.bestNarrative, authority);
  assert.ok(issues.some((issue) => issue.identity === '表面属性缺少同主体来源' && issue.surface === '地面'));
  assert.ok(issues.some((issue) => issue.identity === '常驻表面状态未授权新雾汽事件' && issue.event === 'fall'));
  const checked = validateSimplifiedSceneQuality(original.scene, { sceneCard: authority, actionText: authority.action });
  assert.equal(checked.valid, false);
  assert.ok(checked.errors.some((issue) => issue.code === 'unsupported_scene_assertion'));
  assert.equal(original.machinePassed, true); // historical execution is never edited
});

test('同一来源关系给writer裸瓷砖消歧，不重排原句、不发明属性，不超过两条短标注', async () => {
  const bytes = await readFile(new URL('../../artifacts/text-validation/post-fix-v22-20261016/counterexample-v1/runtime-result.json', import.meta.url));
  const original = JSON.parse(bytes.toString('utf8'));
  const authority = original.scene._sceneCard;
  const before = JSON.stringify(authority);
  const packet = authority.writingFacts;
  const index = packet.findIndex((fact) => fact.includes('瓷砖上都覆满一层稀薄的水雾'));
  assert.ok(index >= 0);
  const notes = sourceSurfaceSubjectNotes(packet, authority);
  assert.equal(notes[index], '主体：墙面');
  assert.ok(notes.filter(Boolean).length <= 2);
  assert.ok(notes.filter(Boolean).join('').length <= 32);
  const graph = buildSurfacePropertyAuthority(authority);
  const binding = graph.bindings.find((entry) => entry.surface === '墙面' && entry.predicate === 'film');
  assert.ok(binding?.sourceRef && binding.sourceText.includes('瓷砖上都覆满'));
  assert.ok(!graph.bindings.some((entry) => entry.surface === '地面' && entry.predicate === 'film'));
  const prompt = buildSingleScenePrompt(authority);
  assert.match(prompt, /主体：墙面\] 无论何时，瓷砖上都覆满一层稀薄的水雾/u);
  assert.ok(prompt.length < 1300);
  assert.doesNotMatch(prompt, /湿度过大|小水珠/u);
  const fake = '瓷砖上的水雾已经落在台面。';
  assert.deepEqual(sourceSurfaceSubjectNotes([fake], authority), []);
  assert.equal(JSON.stringify(authority), before);
});
