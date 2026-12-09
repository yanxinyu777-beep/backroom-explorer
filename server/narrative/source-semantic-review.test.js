import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GenerationBudget } from '../generation-budget.js';
import { countChineseCharacters } from '../story-quality.js';
import { matchSourceWritingUnits } from '../source-turn-scope.js';
import { SOURCE_SEMANTIC_REVIEW_LIMITS, createSourceSemanticReviewPlan,
  buildSourceSemanticReviewTask, decodeSourceSemanticReview, numberedSourceReviewNarrative,
  createSourceSemanticReviewReceipt, validateSourceSemanticReviewReceipt } from './source-semantic-review.js';
import { REVIEW_SOURCE_PROJECTION_VERSION, restoreReviewSources } from './review-source-projection.js';
import { createInitialDraftReviewPlan, createInitialDraftReviewReceipt, validateInitialDraftReviewReceipt } from './initial-draft-review.js';

const recorded = async (name) => ({
  card: JSON.parse(await readFile(new URL(`../../artifacts/text-validation/${name}/01-scene_card.json`, import.meta.url), 'utf8')).sceneCard,
  narrative: (await readFile(new URL(`../../artifacts/text-validation/${name}/best-narrative.txt`, import.meta.url), 'utf8')).trim(),
});
const real692 = await recorded('realtime-v23-20261016');
const real648 = await recorded('post-fix-v22-20261016');

test('真实复核失误回归：关系需要另一句正文，现实往事不要求层级来源', () => {
  const task = buildSourceSemanticReviewTask(createSourceSemanticReviewPlan(cardFixture(), narrativeFixture));
  assert.match(task.system, /可新编现实日常[^。]*无层级出处不算错/u);
  assert.match(task.system, /repeat\/link必须再填不同的正文T号related，单句或对照来源不是link/u);
  assert.match(task.system, /观感可并存也可变化/u);
  assert.match(task.system, /不补后室经历或知识来历/u);
});

test('真实v38审稿材料无损压紧，不改完整权威/行动/状态/正文或扩大原始容量', async () => {
  const directory = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const cardBytes = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const card = JSON.parse(cardBytes).sceneCard;
  const body = (await readFile(new URL('best-narrative.txt', directory), 'utf8'));
  const oldTask = JSON.parse(await readFile(new URL('11-model_request.json', directory), 'utf8')).task;
  const oldReceipt = JSON.parse(await readFile(new URL('13-source_semantic_review.json', directory), 'utf8')).receipt;
  const originalRows = JSON.parse(oldTask.user.split('\n')[1]);
  const plan = createSourceSemanticReviewPlan(card, body);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  const task = buildSourceSemanticReviewTask(plan);
  const material = task.user.slice(task.user.indexOf('\n') + 1, task.user.indexOf('\n审查范围：'));
  const restored = restoreReviewSources({ version: REVIEW_SOURCE_PROJECTION_VERSION,
    text: material, sourceIds: plan.sources.map(({ id }) => id) });
  assert.deepEqual(restored, originalRows);
  assert.equal(restored.length, 24);
  assert.equal(plan.sizing.sourceCharacters, JSON.stringify(originalRows).length);
  assert.equal(plan.sizing.submittedSourceCharacters, material.length);
  assert.ok(material.length < plan.sizing.sourceCharacters * 0.5);
  assert.ok(task.user.includes(`已选行动与叙述职责（不是身体能力或世界禁令，不写入人物意识）：${JSON.stringify(plan.action)}`));
  assert.ok(task.user.includes(`已有角色状态：${JSON.stringify(plan.state)}`));
  assert.ok(task.user.endsWith(numberedSourceReviewNarrative(plan)));
  for (const name of ['sourceSha256', 'actionSha256', 'stateSha256', 'narrativeSha256']) {
    assert.equal(plan.binding[name], oldReceipt.binding[name], name);
  }
  assert.equal(plan.binding.sourceProjectionVersion, REVIEW_SOURCE_PROJECTION_VERSION);
  assert.doesNotMatch(material, /"id":"S\d+"/u);
  const relations = task.user.split('未列出不代表不存在）：')[1].split('\n')[0];
  assert.doesNotMatch(relations, /"sourceIds"/u);
  assert.ok(plan.subjectRelations.every(row => Array.isArray(row.sourceIds)), 'server bindings remain intact');
  assert.equal(JSON.stringify(card), JSON.stringify(JSON.parse(cardBytes).sceneCard));
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), cardBytes);
});

test('真实S编号原文字样不从输入删除，不能无损投影的限定不发空审稿任务', () => {
  const card = cardFixture(); const index = 19; const text = '房间里的标记原文写着S11，不是服务器来源编号。';
  card.levelFacts.writingUnits.push({ id: `${index}:0:0`, role: 'observation', text, originalText: text,
    sourceRef: { entryIndex: index, text, charStart: 0, charEnd: text.length } });
  card.levelFacts.validationSourceRecords.push({ entryIndex: index, text });
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.eligible, true);
  assert.ok(buildSourceSemanticReviewTask(plan).user.includes(text));
  card.levelFacts.writingUnits[0].distanceMeters = -0;
  const invalid = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(invalid.eligible, false);
  assert.ok(invalid.blockedReasons.includes('source_projection_invalid'));
  assert.equal(buildSourceSemanticReviewTask(invalid), null);
});

test('已确认到达但没有数字距离时仍完整传达到达状态，不由缺测值撤销或伪造到达', () => {
  const card = cardFixture();
  card.levelFacts.writingUnits[0].distanceScopeReached = true;
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.eligible, true);
  const task = buildSourceSemanticReviewTask(plan);
  const material = task.user.slice(task.user.indexOf('\n') + 1, task.user.indexOf('\n审查范围：'));
  const rows = restoreReviewSources({ version: REVIEW_SOURCE_PROJECTION_VERSION,
    text: material, sourceIds: plan.sources.map(({ id }) => id) });
  assert.equal(rows[0].distanceScopeReached, true);
  assert.equal(Object.hasOwn(rows[0], 'distanceMeters'), false);
  assert.equal(card.levelFacts.writingUnits[0].distanceMeters, undefined);
  assert.equal(card.levelFacts.writingUnits[0].distanceScopeReached, true);
});

function cardFixture() {
  const rows = [
    { text: '墙面铺有白色瓷砖，瓷砖上始终覆有一层薄水雾。', role: 'observation' },
    { text: '如果打开柜子，就会看见两条毛巾。', role: 'conditional-knowledge', conditions: '如果打开柜子' },
    { text: '有人报告在远处门厅见过一盏红灯。', role: 'reported', distanceMeters: 300, location: '远处门厅' },
  ].map((row, entryIndex) => ({ ...row, id: `${entryIndex}:0:0`, entryIndex,
    originalText: row.text,
    sourceRef: { entryIndex, text: row.text, url: 'https://example.invalid/source',
      section: ['描述'], charStart: 0, charEnd: row.text.length } }));
  return { action: '观察墙面', result: '看清墙面瓷砖',
    actionResolution: { authorized: true, actionKind: 'observe', target: '墙面', inventoryChanges: [] },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [], activeItems: [] },
    sourceScope: { location: '房间', region: '', selectionReason: 'session-choice', archiveHash: 'old-source' },
    protagonist: { currentNeed: '找一处可以休息的地方', memoryCue: '' },
    levelFacts: { writingUnits: rows,
      validationFacts: rows.map(({ text }) => text),
      validationSourceRecords: rows.map(({ text, entryIndex }) => ({ text, entryIndex, section: ['描述'] })),
      sourceScopeAudit: { scopeBound: true, scopeValid: true } } };
}
const narrativeFixture = '白色瓷砖像一排没有写字的纸页。\n\n我并没有打开柜子，只在心里想象那里会有什么。';
const emptyReceipt = (card, narrative) => {
  const plan = createSourceSemanticReviewPlan(card, narrative);
  return createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan,
    { issues: [], ...(plan.characterMemory?.known.length ? { memory: 'new' } : {}) }));
};

function longSourceCard() {
  const card = cardFixture();
  const lastIndex = SOURCE_SEMANTIC_REVIEW_LIMITS.sourceUnits + 12;
  for (let index = 3; index < lastIndex; index++) {
    const text = `未到达的第${index}间房间里摆着木柜，柜内存有其他物品。`;
    card.levelFacts.writingUnits.push({ id: `${index}:0:0`, role: 'unreached-region', text, originalText: text,
      sourceRef: { entryIndex: index, text, charStart: 0, charEnd: text.length } });
    card.levelFacts.validationSourceRecords.push({ entryIndex: index, text });
  }
  const text = '禁止接触裸露的高压电线。';
  card.levelFacts.writingUnits.push({ id: `${lastIndex}:0:0`, role: 'known-rule', text, originalText: text,
    sourceRef: { entryIndex: lastIndex, text, charStart: 0, charEnd: text.length } });
  card.levelFacts.validationSourceRecords.push({ entryIndex: lastIndex, text });
  card.writingFacts = [card.levelFacts.writingUnits[0].text];
  return card;
}

test('真实692/648字旧稿全文送审，原始source角色保留，不注入另一个小说示范', () => {
  assert.equal(countChineseCharacters(real692.narrative), 692);
  assert.equal(countChineseCharacters(real648.narrative), 648);
  for (const { card, narrative } of [real692, real648]) {
    const before = JSON.stringify(card);
    const plan = createSourceSemanticReviewPlan(card, narrative);
    assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
    const task = buildSourceSemanticReviewTask(plan);
    assert.ok(task.user.endsWith(numberedSourceReviewNarrative(plan)));
    assert.equal(numberedSourceReviewNarrative(plan).replace(/\[T\d+\]/gu, ''), narrative);
    assert.equal(task.user.split('待核正文全文：').length, 2);
    assert.ok(task.system.length < 500);
    assert.match(task.system, /区分断言\/想法\/假设\/比喻/u);
    assert.match(task.system, /建议非禁令，匮乏非绝无/u);
    assert.match(task.system, /不补后室经历或知识来历/u);
    assert.match(task.system, /普通感觉不自动算伤病/u);
    assert.match(task.system, /一次观感非全层规则/u);
    assert.match(task.system, /物湿非触感/u);
    assert.match(task.system, /往事依权限，可新编现实日常，须合身世且不悖旧事/u);
    assert.match(task.system, /未写非否定，不查覆盖率/u);
    assert.match(task.system, /矛盾须不能并存/u);
    assert.match(task.system, /因果须由正文明确宣称/u);
    assert.doesNotMatch(task.system, /马丁|评分为|我站稳|十七摄氏度/u);
    assert.equal(JSON.stringify(card), before);
    assert.ok(Object.isFrozen(plan.sources));
    assert.ok(plan.sources.every(({ sourceRef, text }) => sourceRef.text && text));
  }
});

test('物体水雾关系只来自当前源条目的准确引用，不转成人物潮湿或触碰授权', () => {
  const card = structuredClone(real692.card);
  const before = JSON.stringify(card);
  const plan = createSourceSemanticReviewPlan(card, real692.narrative);
  assert.equal(plan.eligible, true);
  const films = plan.subjectRelations.filter(({ predicate }) => predicate === '常驻表面薄水雾');
  assert.ok(films.some(({ subject }) => subject === '墙面'));
  assert.ok(plan.subjectRelations.some(({ subject, predicate, derivation }) => subject === '墙面'
    && predicate === '轻微湿润' && derivation === 'surface-water-film-implies-moisture-v1'));
  assert.ok(plan.subjectRelations.every(({ sourceIds, grantsContact }) => sourceIds.length
    && sourceIds.every(id => plan.sources.some(row => row.id === id)) && grantsContact === false));
  assert.ok(!plan.subjectRelations.some(({ subject }) => /人物|皮肤|指尖|手掌|地面|台面/u.test(subject)));
  const cleanRule = plan.subjectRelations.find(({ subject, predicate }) => subject === '原文限定的表面集合' && predicate === '洁净');
  assert.deepEqual(cleanRule.carrierConstraint, { predicate: 'smooth' });
  assert.equal(JSON.stringify(card), before);
  card.levelFacts.allowedFacts.push('地面和台面覆着水珠。'); // Not an archived, current observation.
  assert.deepEqual(createSourceSemanticReviewPlan(card, real692.narrative).subjectRelations, plan.subjectRelations);
});

test('全部已记住人物往事参与全文复核绑定；新增权限不变成现场物品授权', () => {
  const card = cardFixture();
  card.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1',
    backgroundFacts: ['切入前是普通城市上班者'], personalMemories: [{ id: 'M1', text: '我想起切入前，我是家里唯一的孩子。' }] };
  const body = '我记得现实里，我的亲弟弟总在周末找我。';
  const plan = createSourceSemanticReviewPlan(card, body);
  const task = buildSourceSemanticReviewTask(plan);
  assert.ok(task.user.includes(card.protagonist.personalMemories[0].text));
  const decoded = decodeSourceSemanticReview(plan, { memory: 'new', issues: [{ kind: 'state', sentence: plan.spans[0].id,
    reason: '“亲弟弟”与已记住的家里唯一孩子的身世矛盾，不能覆盖旧事实。', sourceIds: [] }] });
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues.length, 1); // Protocol evidence, not a real-model judgement.
  const receipt = emptyReceipt(card, body);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, body).valid, true); // Mechanical binding only, not a real review.
  const changed = structuredClone(card); changed.protagonist.personalMemories[0].text = '我想起切入前，我住在旅馆。';
  assert.equal(validateSourceSemanticReviewReceipt(receipt, changed, body).valid, false);
  changed.protagonist.personalMemories = [];
  assert.equal(validateSourceSemanticReviewReceipt(receipt, changed, body).valid, false);
});

test('现实往事分类使用同一最终审校而不另发请求，改述引用真实M编号且绑定原文范围和全部旧事', () => {
  const card = cardFixture();
  card.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories:
    Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`, text: `我想起切入前，下班的地铁总很挤。第${index}次。` })) };
  const body = '我想起切入前，下班时地铁车厢里总挤满了人。';
  const plan = createSourceSemanticReviewPlan(card, body);
  assert.equal(plan.characterMemory.mayAddEpisode, false);
  const task = buildSourceSemanticReviewTask(plan);
  assert.match(task.user, /若有任何新事实填new/u);
  const decoded = decodeSourceSemanticReview(plan, { issues: [], memory: 'M1' });
  assert.equal(decoded.protocolValid, true);
  const receipt = createSourceSemanticReviewReceipt(plan, decoded);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, body).valid, true);
  for (const response of [{ issues: [] }, { issues: [], memory: 'M99' }, { issues: [], memory: { id: 'M1' } }]) {
    assert.equal(decodeSourceSemanticReview(plan, response).protocolValid, false);
  }
  const newEpisodeReceipt = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [], memory: 'new' }));
  const newCheck = validateSourceSemanticReviewReceipt(newEpisodeReceipt, card, body);
  assert.equal(newEpisodeReceipt.reviewCompleted, true);
  assert.equal(newCheck.valid, false);
  assert.ok(newCheck.rejected.includes('character_memory_capacity'));
  const altered = structuredClone(card); altered.protagonist.personalMemories[7].text = '我记得现实里，午休时同事常开着灯睡觉。';
  assert.equal(validateSourceSemanticReviewReceipt(receipt, altered, body).valid, false);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, `${body}那把刀现在就在我手里。`).valid, false);
});

test('692字稿中水雾滑动、虚构亲历出处及掌心尘土，均绑定完整原句和实际来源ID', () => {
  const { card, narrative } = real692;
  const plan = createSourceSemanticReviewPlan(card, narrative);
  const mist = plan.sources.find(({ text }) => /无论何时.*水雾/u.test(text));
  const resources = plan.sources.find(({ text }) => /总能在洗手台和浴缸边缘找到/u.test(text));
  assert.ok(mist); assert.ok(resources);
  const sliding = plan.spans.find(({ original }) => original.startsWith('它们顺着砖面慢慢滑动'));
  const provenance = plan.spans.find(({ original }) => original.startsWith('我记着以前到过这里的人说过'));
  const dust = plan.spans.find(({ original }) => original.startsWith('手掌上还沾着之前一路带来的尘'));
  assert.ok(sliding); assert.ok(provenance); assert.ok(dust);
  const decoded = decodeSourceSemanticReview(plan, { issues: [
    { kind: 'fact', sentence: sliding.id, reason: '“慢慢滑动”把常在的墙面薄雾改成了这次发生的移动事件，原材料未记载。', sourceIds: [mist.id] },
    { kind: 'state', sentence: provenance.id, reason: '“以前到过这里的人说过”新增了主人公曾听人转述的经历，给定状态没有这段往事。', sourceIds: [resources.id] },
    { kind: 'state', sentence: dust.id, reason: '“一路带来的尘”新增了掌心已有尘土的状态，本轮来源和既有角色状态并未提供。', sourceIds: [] },
  ] });
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues.length, 3);
  for (const issue of decoded.issues) {
    assert.equal(narrative.slice(issue.start, issue.end), issue.original);
    assert.equal(issue.narrativeSha256, plan.binding.narrativeSha256);
  }
  const receipt = createSourceSemanticReviewReceipt(plan, decoded);
  assert.equal(receipt.reviewCompleted, true);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, false);
  assert.equal(narrative, real692.narrative, 'diagnosis never replaces prose');
});

test('648字稿中墙雾落到地面和新增风险的真实原句可定位，来源不是仅凭同名词认定', () => {
  const { card, narrative } = real648;
  const plan = createSourceSemanticReviewPlan(card, narrative);
  const mist = plan.sources.find(({ text }) => /无论何时.*水雾/u.test(text));
  const sentence = plan.spans.find(({ original }) => /水雾.*落在台面和地砖上/u.test(original));
  assert.ok(mist); assert.ok(sentence);
  const decoded = decodeSourceSemanticReview(plan, { issues: [{ kind: 'fact', sentence: sentence.id,
    reason: '“落在台面和地砖上”把瓷砖表面薄水雾扩写成空中落雾，载体和事件均没有来源。', sourceIds: [mist.id] }] });
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.issues[0].start, narrative.indexOf(sentence.original));
  assert.ok(buildSourceSemanticReviewTask(plan).user.includes(mist.text));
});

test('未触发柜门、传闻和300米异地限定原样保留；审校模块不提升为当前可取库存', () => {
  const card = cardFixture();
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.sources[1].role, 'conditional-knowledge');
  assert.equal(plan.sources[1].conditions, '如果打开柜子');
  assert.equal(plan.sources[2].role, 'reported');
  assert.equal(plan.sources[2].distanceMeters, 300);
  assert.equal(plan.sources[2].location, '远处门厅');
  assert.deepEqual(plan.action.narrativeActionAuthority.inventoryItems, []);
  const user = buildSourceSemanticReviewTask(plan).user;
  for (const value of ['conditional-knowledge', '如果打开柜子', 'reported', '远处门厅', '300']) assert.ok(user.includes(value));
});

test('比喻、假设和角色念头不是字面现场新增；空问题只记录已审、不颁文学或事实真值证书', () => {
  const card = cardFixture();
  const receipt = emptyReceipt(card, narrativeFixture);
  const checked = validateSourceSemanticReviewReceipt(receipt, card, narrativeFixture);
  assert.equal(checked.valid, true);
  assert.equal(checked.factualProof, false);
  assert.equal(checked.literaryAcceptance, false);
  assert.equal(receipt.factualProof, false);
  assert.equal(receipt.literaryAcceptance, false);
  assert.doesNotMatch(buildSourceSemanticReviewTask(createSourceSemanticReviewPlan(card, narrativeFixture)).system, /没有来源的任何名词.*错误/u);
});

test('全文或分段改动、行动、库存、源归因/条件/距离改变均使原复核作废', () => {
  const card = cardFixture();
  const receipt = emptyReceipt(card, narrativeFixture);
  for (const changed of [narrativeFixture + '\n', narrativeFixture.replace('纸页', '书页'), narrativeFixture.replace('\n\n', '\n')]) {
    assert.equal(validateSourceSemanticReviewReceipt(receipt, card, changed).valid, false);
  }
  const mutations = [
    (value) => { value.action = '打开柜门'; },
    (value) => { value.result = '已经拿到毛巾'; },
    (value) => { value.narrativeActionAuthority.inventoryItems = ['毛巾']; },
    (value) => { value.levelFacts.writingUnits[2].role = 'observation'; },
    (value) => { value.levelFacts.writingUnits[1].conditions = ''; },
    (value) => { value.levelFacts.writingUnits[2].distanceMeters = 0; },
    (value) => { value.sourceScope.location = '远处门厅'; },
    (value) => { value.protagonist.memoryCue = '曾在门厅见过红灯'; },
    (value) => { value.previousContext = '手掌上原来沾有尘土'; },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(card); mutate(changed);
    assert.equal(validateSourceSemanticReviewReceipt(receipt, changed, narrativeFixture).valid, false);
  }
});

test('源全集未在短包展示的档案记录变动也使旧复核作废，不只绑定八条写作材料', () => {
  const card = cardFixture();
  card.levelFacts.validationSourceRecords.push({ entryIndex: 99, section: ['附录'], text: '远处的历史记录。' });
  const receipt = emptyReceipt(card, narrativeFixture);
  const changed = structuredClone(card);
  changed.levelFacts.validationSourceRecords[3].text = '变更后的历史记录。';
  assert.equal(validateSourceSemanticReviewReceipt(receipt, changed, narrativeFixture).valid, false);
});

test('引用真实父段也不能夹带伪造子句或越界字符范围', () => {
  for (const mutate of [
    card => { card.levelFacts.writingUnits[0].originalText = '墙上新出现了一扇门。'; },
    card => { card.levelFacts.writingUnits[0].sourceRef.charStart = -1; },
    card => { card.levelFacts.writingUnits[0].sourceRef.charEnd += 1; },
  ]) {
    const card = cardFixture(); mutate(card);
    const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
    assert.equal(plan.eligible, false);
    assert.ok(plan.blockedReasons.includes('source_reference_mismatch'));
    assert.equal(buildSourceSemanticReviewTask(plan), null);
  }
});

test('长档案按本轮依据取完整原始上下文和所有当前规则，不截文本或伪称全档已审', () => {
  const card = longSourceCard(); const before = JSON.stringify(card);
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.equal(plan.sourceCoverage.mode, 'bound-writing-context');
  assert.equal(plan.sourceCoverage.fullSourceInPrompt, false);
  assert.equal(plan.sourceCoverage.rawSourceUnits, SOURCE_SEMANTIC_REVIEW_LIMITS.sourceUnits + 13);
  assert.ok(plan.sources.length < SOURCE_SEMANTIC_REVIEW_LIMITS.sourceUnits);
  assert.ok(plan.sources.some(({ text }) => text === card.writingFacts[0]));
  assert.ok(plan.sources.some(({ text, role }) => text === '禁止接触裸露的高压电线。' && role === 'known-rule'));
  assert.ok(plan.sources.every(({ text, sourceRef }) => text === sourceRef.text));
  assert.match(buildSourceSemanticReviewTask(plan).user, /未列出的档案不代表没有此事/u);
  assert.equal(JSON.stringify(card), before);
  const receipt = emptyReceipt(card, narrativeFixture);
  assert.equal(receipt.sourceCoverage.fullSourceInPrompt, false);
  const changed = structuredClone(card);
  changed.levelFacts.writingUnits[50].text += '变化。';
  changed.levelFacts.writingUnits[50].originalText += '变化。';
  changed.levelFacts.writingUnits[50].sourceRef.text += '变化。';
  changed.levelFacts.writingUnits[50].sourceRef.charEnd += 3;
  changed.levelFacts.validationSourceRecords[50].text += '变化。';
  assert.equal(validateSourceSemanticReviewReceipt(receipt, changed, narrativeFixture).valid, false);
});

test('长档案选择保留同一来源父段全部角色，不能只抽走柜内后件', () => {
  const card = longSourceCard();
  const first = card.levelFacts.writingUnits[0].text;
  const conditional = '如果打开柜子，就会看到两条毛巾。';
  const parent = first + conditional;
  card.levelFacts.validationSourceRecords[0].text = parent;
  card.levelFacts.writingUnits[0].sourceRef.text = parent;
  card.levelFacts.writingUnits.push({ id: '0:0:1', role: 'conditional-knowledge', text: conditional,
    originalText: conditional, conditions: '如果打开柜子',
    sourceRef: { entryIndex: 0, text: parent, charStart: first.length, charEnd: parent.length } });
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.ok(plan.sources.some(({ text, conditions, role }) => text === conditional
    && conditions === '如果打开柜子' && role === 'conditional-knowledge'));
});

test('诊断用的字面片段可取回完整条件父项，但不因此获准当作现场观察', () => {
  const card = longSourceCard();
  const source = card.levelFacts.writingUnits[1];
  const fragment = source.text.split('，')[1];
  assert.equal(matchSourceWritingUnits(fragment, card.levelFacts.writingUnits).fullyCovered, false);
  assert.equal(matchSourceWritingUnits(fragment, card.levelFacts.writingUnits).observationOnly, false);
  card.writingFacts = [fragment];
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.ok(plan.sources.some(({ text, role, conditions }) => text === source.text
    && role === 'conditional-knowledge' && conditions === '如果打开柜子'));
  assert.deepEqual(plan.action.narrativeActionAuthority.inventoryItems, []);
});

test('长档案无法绑定的写作依据或装不下的当前规则不能静默省略', () => {
  const unbound = longSourceCard(); unbound.writingFacts = ['柜内绝对有三箱食物。'];
  const missing = createSourceSemanticReviewPlan(unbound, narrativeFixture);
  assert.equal(missing.eligible, false);
  assert.ok(missing.blockedReasons.includes('unbound_writing_context'));
  assert.deepEqual(missing.sourceCoverage.unboundWritingFacts, unbound.writingFacts);
  const tooManyRules = longSourceCard();
  for (const row of tooManyRules.levelFacts.writingUnits.slice(3)) row.role = 'known-rule';
  const held = createSourceSemanticReviewPlan(tooManyRules, narrativeFixture);
  assert.equal(held.eligible, false);
  assert.ok(held.blockedReasons.includes('source_packet_capacity'));
  assert.ok(held.sources.length > SOURCE_SEMANTIC_REVIEW_LIMITS.sourceUnits);
});

test('普通语病由T编号绑定完整原句，不接受旧子句格式、未知编号、替换正文、评分或字段缺漏', () => {
  const card = cardFixture();
  const narrative = '我盼望着能找到点充饥霪雨。';
  const plan = createSourceSemanticReviewPlan(card, narrative);
  const issue = { kind: 'grammar', sentence: 'T1', reason: '“霪雨”指连绵的雨，不能在此表达充饥食物。', sourceIds: [] };
  assert.equal(decodeSourceSemanticReview(plan, { issues: [issue] }).protocolValid, true);
  const numeric = decodeSourceSemanticReview(plan, { issues: [{ ...issue, sentence: 1 }] });
  assert.equal(numeric.protocolValid, true);
  assert.equal(numeric.issues[0].original, plan.spans[0].original);
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, numeric), card, narrative).valid, false);
  for (const response of [null, {}, { issues: undefined }, { issues: [], score: 100 },
    { issues: [{ ...issue, original: '充饥霪雨' }] },
    { issues: [{ ...issue, sentence: 'T999' }] },
    { issues: [{ ...issue, sentence: 1.5 }] },
    { issues: [{ ...issue, reason: '这句话不够好，有待改善。' }] },
    { issues: [{ ...issue, sourceIds: ['S999'] }] },
    { issues: [{ ...issue, sourceIds: ['S1', 'S1'] }] },
    { issues: [{ ...issue, replacement: '我想找到食物。' }] },
    { issues: [{ ...issue, kind: 'style' }] },
    { issues: Array(SOURCE_SEMANTIC_REVIEW_LIMITS.issues + 1).fill(issue) }]) {
    const decoded = decodeSourceSemanticReview(plan, response);
    assert.equal(decoded.protocolValid, false);
    assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, decoded), card, narrative).valid, false);
  }
  const minimal = decodeSourceSemanticReview(plan, { issues: [{ kind: 'grammar', sentence: 'T1', reason: issue.reason }] });
  assert.equal(minimal.protocolValid, true); assert.equal(minimal.issues.length, 1);
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, minimal), card, narrative).valid, false);
  const duplicated = createSourceSemanticReviewPlan(card, `${narrative}\n\n${narrative}`);
  const second = decodeSourceSemanticReview(duplicated, { issues: [{ ...issue, sentence: 'T2' }] });
  assert.equal(second.protocolValid, true);
  assert.equal(second.issues[0].start, narrative.length + 2, '相同原句用不同T编号精确定位，不再猜第几处');
});

test('另一种用词更自然不是明确语病，不让偏好触发强制修订；明确错误仍保留', () => {
  const card = cardFixture();
  const narrative = '温和的白光从灯中发散。\n\n我盼望着能找到点充饥霪雨。';
  const plan = createSourceSemanticReviewPlan(card, narrative);
  const decoded = decodeSourceSemanticReview(plan, { issues: [
    { kind: 'grammar', sentence: 'T1', reason: '“发散”通常用于思维，用照射表达会更自然。', sourceIds: [] },
    { kind: 'grammar', sentence: 'T2', reason: '“霪雨”指连绵的雨，意思与充饥食物无关。', sourceIds: [] },
  ] });
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.suggestions.length, 1);
  assert.equal(decoded.issues.length, 1);
  assert.match(decoded.issues[0].original, /霪雨/u);
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, decoded), card, narrative).valid, false);
});

test('错误来源ID和拼接另一稿复核拒绝，同句重复合并仍为未解决问题', () => {
  const card = cardFixture();
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  const issue = { kind: 'fact', sentence: plan.spans[0].id, reason: '“白色瓷砖”此处是协议错误引用测试，不是实际语义结论。', sourceIds: ['S1'] };
  const merged = decodeSourceSemanticReview(plan, { issues: [issue, issue] });
  assert.equal(merged.protocolValid, true); assert.equal(merged.issues.length, 1);
  assert.equal(merged.issues[0].mergedReports, 1);
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, merged), card, narrativeFixture).valid, false);
  assert.equal(decodeSourceSemanticReview(plan, { issues: [{ ...issue, sourceIds: ['S999'] }] }).protocolValid, false);
  const noSource = decodeSourceSemanticReview(plan, { issues: [{ ...issue, sourceIds: [] }] });
  assert.equal(noSource.protocolValid, true);
  assert.equal(noSource.issues[0].sourceReferenceMode, 'no-provided-support-alleged');
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, noSource), card, narrativeFixture).valid, false);
  const otherPlan = createSourceSemanticReviewPlan(card, narrativeFixture + '我想到了一些别的事。');
  const wrong = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(otherPlan, { issues: [] }));
  assert.equal(wrong.reviewCompleted, false);
  assert.equal(validateSourceSemanticReviewReceipt(wrong, card, narrativeFixture).valid, false);
});

test('正整数只绑定同号服务器句，不猜模糊引用/零基/越界，归一化重复仍是否定', () => {
  const card = cardFixture(); const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  const issue = { kind: 'fact', sentence: 1, reason: '该句出现来源没有提供的“清洁气味”，需先整改。', sourceIds: [] };
  const decoded = decodeSourceSemanticReview(plan, { issues: [issue] });
  assert.equal(decoded.protocolValid, true); assert.equal(decoded.issues[0].original, plan.spans[0].original);
  assert.deepEqual(decoded.normalizations, [{ field: 'sentence', from: 1, to: 'T1' }]);
  const receipt = createSourceSemanticReviewReceipt(plan, decoded);
  assert.deepEqual(receipt.protocolNormalizations, decoded.normalizations);
  assert.equal(receipt.reviewCompleted, true);
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrativeFixture).valid, false, 'an allegation never grants approval');
  for (const sentence of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, '1', 'T0', 'T01', 'S1', '正文第一句']) {
    assert.equal(decodeSourceSemanticReview(plan, { issues: [{ ...issue, sentence }] }).protocolValid, false, String(sentence));
  }
  const merged = decodeSourceSemanticReview(plan, { issues: [issue, { ...issue, sentence: 'T1' }] });
  assert.equal(merged.protocolValid, true); assert.equal(merged.issues.length, 1);
  assert.equal(validateSourceSemanticReviewReceipt(createSourceSemanticReviewReceipt(plan, merged), card, narrativeFixture).valid, false);
  assert.equal(issue.sentence, 1, 'raw model evidence remains unchanged');
});

test('无剩余容量、请求失败或格式未完成均无合格复核；不请求模型、不借新预算', () => {
  const budget = new GenerationBudget();
  budget.used.textCalls = 4; budget.used.textHttp = 6;
  const before = budget.snapshot();
  const card = cardFixture();
  const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
  for (const status of ['not_run_budget', 'request_failed', 'cancelled', 'not_run']) {
    const receipt = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { status });
    assert.equal(receipt.reviewCompleted, false);
    assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrativeFixture).valid, false);
  }
  assert.deepEqual(budget.used, before.used);
  assert.deepEqual(budget.requests, before.requests);
});

test('源包和全文超固定边界时不截断送审，缺完整来源引用也不能获得空issues通行', () => {
  const card = cardFixture();
  card.levelFacts.writingUnits[0].originalText = '甲'.repeat(SOURCE_SEMANTIC_REVIEW_LIMITS.sourceCharacters + 1);
  const overflow = createSourceSemanticReviewPlan(card, narrativeFixture);
  assert.equal(overflow.eligible, false);
  assert.ok(overflow.blockedReasons.includes('source_packet_capacity'));
  assert.equal(buildSourceSemanticReviewTask(overflow), null);
  assert.equal(overflow.sources[0].text.length, SOURCE_SEMANTIC_REVIEW_LIMITS.sourceCharacters + 1);
  const largeNarrative = createSourceSemanticReviewPlan(cardFixture(), '乙'.repeat(SOURCE_SEMANTIC_REVIEW_LIMITS.narrativeCharacters + 1));
  assert.equal(buildSourceSemanticReviewTask(largeNarrative), null);
  const incompleteCard = cardFixture(); delete incompleteCard.levelFacts.writingUnits[0].sourceRef;
  const incomplete = createSourceSemanticReviewPlan(incompleteCard, narrativeFixture);
  assert.equal(incomplete.eligible, false);
  assert.equal(decodeSourceSemanticReview(incomplete, { issues: [] }).protocolValid, false);
});

test('完整送审容量包括系统指令，用户包未超限也不能漏算系统后继续请求', () => {
  const card = cardFixture();
  const text = '墙面有水雾。';
  card.previousContext = '';
  const base = createSourceSemanticReviewPlan(card, text);
  const remaining = SOURCE_SEMANTIC_REVIEW_LIMITS.taskCharacters - base.sizing.taskCharacters;
  assert.ok(remaining > 0);
  card.previousContext = '甲'.repeat(remaining);
  const boundary = createSourceSemanticReviewPlan(card, text);
  assert.equal(boundary.sizing.taskCharacters, SOURCE_SEMANTIC_REVIEW_LIMITS.taskCharacters);
  assert.equal(boundary.eligible, true, boundary.blockedReasons.join(','));
  assert.equal(buildSourceSemanticReviewTask(boundary).system.length
    + buildSourceSemanticReviewTask(boundary).user.length, boundary.sizing.taskCharacters);
  const originalContext = `${card.previousContext}乙`;
  card.previousContext = originalContext;
  const overflow = createSourceSemanticReviewPlan(card, text);
  assert.equal(overflow.sizing.taskCharacters, SOURCE_SEMANTIC_REVIEW_LIMITS.taskCharacters + 1);
  assert.equal(overflow.eligible, false);
  assert.ok(overflow.blockedReasons.includes('task_capacity'));
  assert.equal(buildSourceSemanticReviewTask(overflow), null);
  assert.equal(card.previousContext, originalContext, '不删前情、来源或正文换取容量通过');
});

test('实际源ID还须关联档案中相同父段落，错误条目号或篡改引文不能获得可送审计划', () => {
  for (const mutate of [
    (card) => { card.levelFacts.writingUnits[0].sourceRef.entryIndex = 99; },
    (card) => { card.levelFacts.writingUnits[0].sourceRef.text = '来源里不存在的引文。'; },
    (card) => { card.levelFacts.validationSourceRecords = []; },
  ]) {
    const card = cardFixture(); mutate(card);
    const plan = createSourceSemanticReviewPlan(card, narrativeFixture);
    assert.equal(plan.eligible, false);
    assert.equal(buildSourceSemanticReviewTask(plan), null);
    assert.equal(decodeSourceSemanticReview(plan, { issues: [] }).protocolValid, false);
  }
});

test('篡改复核摘要或擅改文学通过/事实证明标志，不能绕过receipt内容校核', () => {
  const card = cardFixture();
  const receipt = emptyReceipt(card, narrativeFixture);
  for (const changed of [
    { ...receipt, factualProof: true }, { ...receipt, literaryAcceptance: true },
    { ...receipt, bindingSha256: '0'.repeat(64) }, { ...receipt, status: 'not_run_budget' },
  ]) assert.equal(validateSourceSemanticReviewReceipt(changed, card, narrativeFixture).valid, false);
});

test('真实GLM错号诊断只读回放成为unbound hold，空同包末审不能洗掉或误改普通往事', async () => {
  const current = await recorded('reviewed-four-drafts-v40-20261026');
  const path = new URL('../../artifacts/text-validation/free-glm-critic-v41-20261027/result.json', import.meta.url);
  const original = await readFile(path, 'utf8'); const raw = JSON.parse(original).response;
  const plan = createSourceSemanticReviewPlan(current.card, current.narrative);
  const decoded = decodeSourceSemanticReview(plan, raw);
  assert.equal(decoded.protocolValid, false); assert.deepEqual(decoded.issues, []);
  assert.deepEqual(decoded.unboundFindings[0].rawFinding, raw.issues[0]);
  assert.equal(decoded.unboundFindings[0].rawFinding.sentence, 8);
  assert.deepEqual(decoded.unboundFindings[0].targetConflict.conflicts.map(value => value.id), ['T6']);
  const first = createSourceSemanticReviewReceipt(plan, decoded);
  const later = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: first });
  assert.equal(later.reviewCompleted, false); assert.equal(later.protocolValid, false);
  assert.deepEqual(later.unboundFindings, first.unboundFindings); assert.deepEqual(later.protocolHolds, first.protocolHolds);
  assert.equal(validateSourceSemanticReviewReceipt(later, current.card, current.narrative).valid, false);
  assert.match(buildSourceSemanticReviewTask(plan).system, /sentence填原T号不带括号/u);
  assert.match(buildSourceSemanticReviewTask(plan).system, /fact核来源不符，link只核两句正文间关系/u);
  assert.ok(buildSourceSemanticReviewTask(plan).system.length < 500);
  assert.equal(await readFile(path, 'utf8'), original, 'do not rewrite historical result with today’s interpretation');
});

test('初审实际封套完整保留source与progress错号原文，后续空回复仍不完成', () => {
  const card = cardFixture(); const body = '墙面有薄雾。灯光稳定。';
  const raw = { issues: [{ kind: 'fact', sentence: 'T2', reason: 'T1表述超出当前完整来源的依据。' }] };
  const plan = createInitialDraftReviewPlan(card, body); assert.equal(plan.eligible, true);
  const first = createInitialDraftReviewReceipt(plan, raw);
  assert.equal(first.reviewCompleted, false); assert.equal(first.sourceIssues.length, 0);
  assert.deepEqual(first.sourceReceipt.unboundFindings[0].rawFinding, raw.issues[0]);
  assert.deepEqual(first.progressReceipt.unboundFindings, first.sourceReceipt.unboundFindings);
  const later = createInitialDraftReviewReceipt(plan, { issues: [] }, { priorReceipt: first });
  assert.equal(later.reviewCompleted, false); assert.equal(later.protocolValid, false);
  assert.deepEqual(later.sourceReceipt.unboundFindings, first.sourceReceipt.unboundFindings);
  assert.deepEqual(later.progressReceipt.unboundFindings, first.progressReceipt.unboundFindings);
  assert.equal(validateInitialDraftReviewReceipt(later, card, body), false);
});
