import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assessNeutralCleanClaims } from './neutral-appearance.js';
import { findSurfacePropertyBindingIssues, buildSurfacePropertyAuthority } from './material-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';
import { NEUTRAL_APPEARANCE_POLICY_VERSION } from './creative-detail-policy.js';

const url = 'https://source.example/level-neutral';
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
function fixture(facts = ['房间里摆着洗手台。']) {
  const refs = facts.map((text, entryIndex) => ({ url, entryIndex, text }));
  return { levelSlug: 'level-neutral', sourceScope: { version: 1, levelSlug: 'level-neutral', sourceUrl: url,
    archiveHash: 'a'.repeat(64), archiveVersion: 'test-only', location: '房间', region: '当前区',
    selectionReason: 'session-choice', sourceRefs: refs },
    actionResolution: { authorized: true, actionKind: 'observe', target: '观察周围' },
    narrativeActionAuthority: { inventoryItems: [], activeItems: [] },
    levelFacts: { allowedFacts: facts, writingUnits: refs.map((ref, index) => ({ id: `unit-${index}`,
      text: ref.text, originalText: ref.text, role: 'observation', sourceRef: ref })),
      validationSourceRecords: refs.map(ref => ({ entryIndex: ref.entryIndex, text: ref.text, sourceRef: ref })) } };
}
const candidate = (carrier, fragment, surface = carrier) => ({ predicate: 'clean', carrier, surface,
  carrierBound: true, fragment, evidence: fragment + '。' });
const cleanIssues = (narrative, card) => findSurfacePropertyBindingIssues(narrative, card).filter(issue => issue.property === 'clean');

test('已存在当前物件的可选洁净观感不是新来源绑定，也不改卡或原正文', () => {
  const card = fixture(); const before = JSON.stringify(card);
  const narrative = '洗手台看起来很干净。'; const fragment = narrative.slice(0, -1);
  const result = assessNeutralCleanClaims(narrative, card, [candidate('洗手台', fragment, '台面')]);
  assert.equal(result.allowed.length, 1); assert.equal(result.issues.length, 0);
  const [detail] = result.allowed;
  assert.equal(detail.policyVersion, NEUTRAL_APPEARANCE_POLICY_VERSION);
  assert.equal(narrative.slice(detail.start, detail.end), fragment);
  assert.equal(narrative.slice(detail.paragraphStart, detail.paragraphEnd), fragment + '。');
  assert.equal(detail.narrativeSha256, sha(narrative));
  assert.equal(detail.originalSha256, sha(fragment));
  assert.equal(detail.paragraphSha256, sha(fragment + '。'));
  assert.equal(detail.presenceEvidence.kind, 'source-observation');
  for (const key of ['grantsPresence', 'grantsSourceAuthority', 'grantsPersistence', 'grantsImageApproval']) assert.equal(detail[key], false);
  assert.equal(detail.sourceRef, undefined);
  assert.deepEqual(cleanIssues(narrative, card), []);
  assert.ok(!buildSurfacePropertyAuthority(card).bindings.some(binding => binding.predicate === 'clean'));
  assert.equal(JSON.stringify(card), before);
});

test('真实当前洗手台可以显得干净，但不为关闭旧case改数据或补文学/图片批准', async () => {
  const filename = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/001-scene_card.json', import.meta.url);
  const raw = await readFile(filename, 'utf8'); const { sceneCard: card } = JSON.parse(raw);
  assert.deepEqual(cleanIssues('洗手台看起来很干净。', card), []);
  assert.ok(!findUnsupportedSceneAssertions('洗手台看起来很干净。', card).some(issue => issue.property === 'clean'));
  assert.ok(cleanIssues('桌面看起来很干净。', card).length);
  assert.equal(await readFile(filename, 'utf8'), raw);
});

test('旧正文、库存、action target、仅房间站位及legacy字符串不建立可装饰的当前物件', () => {
  for (const mutate of [
    card => { card.levelFacts.writingUnits = []; card.previousContext = '洗手台就在眼前。'; },
    card => { card.levelFacts.writingUnits = []; card.narrativeActionAuthority.inventoryItems = ['洗手台']; },
    card => { card.levelFacts.writingUnits = []; card.actionResolution.target = '洗手台'; },
    card => { card.levelFacts.writingUnits = []; card.sourceScope.location = '洗手台'; },
  ]) {
    const card = fixture(); mutate(card);
    assert.ok(cleanIssues('洗手台看起来干净。', card).length);
  }
  assert.ok(cleanIssues('洗手台看起来干净。', { levelFacts: { allowedFacts: ['房间里摆着洗手台。'] } }).length);
});

test('observation角色不洗掉完整父条件、异区距离、错误桶或变造文字', () => {
  for (const mutate of [
    unit => { unit.role = 'known-rule'; }, unit => { unit.conditions = '开灯后'; },
    unit => { unit.region = '另一地区'; }, unit => { unit.location = '别的房间'; },
    unit => { unit.distanceMeters = 20; unit.distanceScopeReached = false; },
    unit => { unit.activationRefs = { satisfied: true }; },
    unit => { unit.text = '房间里摆着洗手台和桌面。'; },
  ]) {
    const card = fixture(); mutate(card.levelFacts.writingUnits[0]);
    assert.ok(cleanIssues('洗手台看起来干净。', card).length);
  }
  const condition = fixture(['如果开灯，房间里摆着洗手台。']);
  Object.assign(condition.levelFacts.writingUnits[0], { text: '房间里摆着洗手台。', originalText: '房间里摆着洗手台。' });
  assert.ok(cleanIssues('洗手台看起来干净。', condition).length);
  const bucket = fixture(); bucket.levelFacts.validationSourceView = { archiveOnly: [bucket.levelFacts.writingUnits[0]] };
  assert.ok(cleanIssues('洗手台看起来干净。', bucket).length);
});

test('台面不把洗手台、桌面、柜面互借，只有当前明确唯一指代才可解析', () => {
  const card = fixture(['房间里摆着洗手台。', '柜面就在眼前。']);
  for (const text of ['台面看起来干净。', '桌面看起来干净。',
    '我看着洗手台和柜面，台面看起来干净。', '我看着洗手台。\n\n台面看起来干净。']) assert.ok(cleanIssues(text, card).length, text);
  for (const text of ['洗手台看起来干净。', '洗手台的台面看起来干净。',
    '我看着洗手台，台面看起来干净。']) assert.deepEqual(cleanIssues(text, card), [], text);
});

test('当前来源明确脏污或不干净不可被新观感覆盖，旁边对象的污渍不能串主体', () => {
  for (const fact of ['洗手台上有污渍。', '洗手台布满灰尘。', '洗手台并不干净。']) {
    assert.ok(cleanIssues('洗手台看起来干净。', fixture([fact])).length, fact);
  }
  const neighbor = fixture(['地面有污渍，洗手台在旁边。']);
  assert.deepEqual(cleanIssues('洗手台看起来干净。', neighbor), []);
  const relation = fixture(['洗手台旁边的柜面有污渍。']);
  assert.deepEqual(cleanIssues('洗手台看起来干净。', relation), []);
  assert.ok(cleanIssues('柜面看起来干净。', relation).length);
  for (const fact of ['洗手台不脏。', '洗手台没有污渍。', '洗手台上污渍无法附着。']) {
    assert.deepEqual(cleanIssues('洗手台看起来干净。', fixture([fact])), [], fact);
  }
  const known = fixture(['房间里有洗手台。', '所有洗手台都布满污渍。']);
  known.levelFacts.writingUnits[1].role = 'known-rule';
  assert.ok(cleanIssues('洗手台看起来干净。', known).length);
});

test('同一脏污谓词约束完整并列主体，不只保护最后一个名词', () => {
  const card = fixture(['墙面和洗手台都很脏。']);
  for (const narrative of ['墙面看起来干净。', '洗手台看起来干净。']) assert.ok(cleanIssues(narrative, card).length, narrative);
  for (const link of ['与', '及', '、', '以及']) {
    const linked = fixture([`墙面${link}洗手台都有灰尘。`]);
    assert.ok(cleanIssues('墙面看起来干净。', linked).length, link);
  }
});

test('关系修饰和不同谓词不把地面或另一主体的脏污迁移给墙面及洗手台', () => {
  const between = fixture(['墙面和洗手台之间的地面有灰尘。']);
  assert.deepEqual(cleanIssues('墙面看起来干净。', between), []);
  assert.deepEqual(cleanIssues('洗手台看起来干净。', between), []);
  assert.ok(cleanIssues('地面看起来干净。', between).length);
  const predicates = fixture(['墙面很白而洗手台很脏。']);
  assert.deepEqual(cleanIssues('墙面看起来干净。', predicates), []);
  assert.ok(cleanIssues('洗手台看起来干净。', predicates).length);
});

test('无额外限定的全称脏污只反驳独立已存在主体，绝不安装新的物件', () => {
  const card = fixture(['房间里有洗手台。', '所有物体表面都很脏。']);
  card.levelFacts.writingUnits[1].role = 'known-rule';
  assert.ok(cleanIssues('洗手台看起来干净。', card).length);
  const ruleOnly = fixture(['所有物体表面都很脏。']);
  ruleOnly.levelFacts.writingUnits[0].role = 'known-rule';
  const fragment = '洗手台看起来干净';
  const result = assessNeutralCleanClaims(fragment + '。', ruleOnly, [candidate('洗手台', fragment)]);
  assert.equal(result.allowed.length, 0);
  assert.equal(result.denied[0].reason, 'no_current_visible_carrier');
});

test('限定类、例外及否定全称不能升级为所有当前物件的脏污', () => {
  for (const text of ['只有光滑的物品表面脏污。', '所有光滑的物品表面都很脏。',
    '并非所有物体表面都很脏。', '所有物体表面都不脏。',
    '除了洗手台，所有物体表面都很脏。', '并非所有洗手台都很脏。']) {
    const card = fixture(['房间里有洗手台。', text]); card.levelFacts.writingUnits[1].role = 'known-rule';
    assert.deepEqual(cleanIssues('洗手台看起来干净。', card), [], text);
  }
});

test('脏污谓词的正常量词和颜色描述不被收紧成干净作者权限', () => {
  for (const text of ['洗手台上有一片暗褐色的污渍。', '洗手台布满了一层厚厚的灰尘。', '洗手台上有很多污渍。']) {
    assert.ok(cleanIssues('洗手台看起来干净。', fixture([text])).length, text);
  }
  assert.ok(cleanIssues('墙面看起来干净。', fixture(['墙面有大量灰尘。'])).length);
});

test('全称规则的明确例外只保护例外主体，不清空其他已知物件的脏污约束', () => {
  const card = fixture(['房间有墙面和洗手台。', '除了洗手台，所有物体表面都很脏。']);
  card.levelFacts.writingUnits[1].role = 'known-rule';
  assert.deepEqual(cleanIssues('洗手台看起来干净。', card), []);
  assert.ok(cleanIssues('墙面看起来干净。', card).length);
  const unknownClass = fixture(['房间有墙面和洗手台。', '除了光滑的物品，所有物体表面都很脏。']);
  unknownClass.levelFacts.writingUnits[1].role = 'known-rule';
  assert.deepEqual(cleanIssues('洗手台看起来干净。', unknownClass), []);
});

test('想象、传闻、未触发条件和未到距离不反驳独立当前物件的中性观感', () => {
  for (const text of ['我想象所有物体表面都很脏。', '据说所有物体表面都很脏。',
    '如果开灯，所有物体表面都很脏。']) {
    const card = fixture(['房间里有洗手台。', text]); card.levelFacts.writingUnits[1].role = 'known-rule';
    assert.deepEqual(cleanIssues('洗手台看起来干净。', card), [], text);
  }
  for (const extra of [{ distanceMeters: 100, distanceScopeReached: false }, { region: '别的地区' },
    { remoteSubject: '远处', distanceScopeReached: false }]) {
    const card = fixture(['房间里有洗手台。', '所有物体表面都很脏。']);
    Object.assign(card.levelFacts.writingUnits[1], { role: 'known-rule', ...extra });
    assert.deepEqual(cleanIssues('洗手台看起来干净。', card), [], JSON.stringify(extra));
  }
});

test('永久/全称/自动清洁、触觉、功能安全不属于中性静态许可', () => {
  const card = fixture();
  for (const text of ['洗手台永远干净。', '所有洗手台都很干净。', '洗手台会自动保持干净。',
    '洗手台摸起来很干净。', '洗手台干净所以安全。', '洗手台是安全的而且很干净。',
    '洗手台干净得可以直接饮用。']) {
    assert.ok(cleanIssues(text, card).length, text);
  }
  for (const text of ['洗手台上有水珠。', '洗手台潮湿。', '洗手台上有水渍。']) {
    assert.ok(findSurfacePropertyBindingIssues(text, card).length, text);
  }
});

test('第四个新增clean有明确限额诊断，前三个不伪装成图像或来源批准', () => {
  const card = fixture(['房间里有洗手台。', '桌面就在眼前。', '柜面就在眼前。', '墙面铺着砖。']);
  const pieces = ['洗手台', '桌面', '柜面', '墙面'].map(name => `${name}看起来干净`);
  const narrative = pieces.join('。\n\n') + '。';
  const result = assessNeutralCleanClaims(narrative, card, pieces.map((fragment, index) =>
    candidate(['洗手台', '桌面', '柜面', '墙面'][index], fragment)));
  assert.equal(result.allowed.length, 3); assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].code, 'neutral_appearance_limit');
  assert.equal(result.issues[0].paragraph, 4); assert.equal(result.issues[0].maxDetails, 3);
  const issues = cleanIssues(narrative, card);
  assert.equal(issues.length, 1); assert.equal(issues[0].code, 'neutral_appearance_limit');
  assert.equal(narrative.slice(issues[0].start, issues[0].end), pieces[3]);
});

test('相同细节的四次重复仍按精确四处计限额，不能复用第一处授权覆盖第四处', () => {
  const card = fixture(), fragment = '洗手台看起来干净';
  const narrative = Array(4).fill(fragment + '。').join('\n\n');
  const result = assessNeutralCleanClaims(narrative, card, Array.from({ length: 4 }, () => candidate('洗手台', fragment)));
  assert.equal(result.allowed.length, 3); assert.equal(result.issues.length, 1);
  assert.deepEqual(result.allowed.map(detail => detail.paragraph), [1, 2, 3]);
  assert.equal(result.issues[0].paragraph, 4);
});

test('本来已有来源的洁净不是新增装饰，不耗三项作者额度', () => {
  const card = fixture(['洗手台很干净。', '桌面就在眼前。', '柜面就在眼前。', '墙面铺着砖。']);
  assert.deepEqual(cleanIssues('洗手台很干净。\n\n桌面看起来干净。\n\n柜面看起来干净。\n\n墙面看起来干净。', card), []);
});

test('个人往事、想象、伪造的片段和未绑定对象不获得当前外观权限', () => {
  const card = fixture(), fragment = '洗手台看起来干净';
  for (const narrative of ['切入前，现实里我的洗手台看起来干净。', '我想象洗手台看起来干净。',
    '我摸到洗手台看起来干净。', '触感告诉我洗手台看起来干净。', '墙面就在眼前。']) {
    assert.equal(assessNeutralCleanClaims(narrative, card, [candidate('洗手台', fragment)]).allowed.length, 0);
  }
  const claim = candidate('洗手台', fragment); delete claim.carrierBound;
  assert.equal(assessNeutralCleanClaims(fragment + '。', card, [claim]).allowed.length, 0);
  const two = fixture(['房间里有洗手台。', '房间里有桌面。']);
  assert.equal(assessNeutralCleanClaims(fragment + '。', two, [candidate('桌面', fragment)]).allowed.length, 0);
  assert.equal(assessNeutralCleanClaims(fragment + '。', card, [{ predicate: 'clean', carrierBound: true, fragment }]).allowed.length, 0);
});

// Contract-only route, not acquired pictures or pixel/quality approval.
function routeFixture() {
  const sourceIdentity = { sourceId: 'contract-test', canon: 'contract-test', levelSlug: 'level-neutral', sourcePage: url };
  const ref = { id: 'connection', text: '来源允许房间和走廊连接', authority: 'source-text', sourceIdentity,
    textDigest: sha('来源允许房间和走廊连接') };
  const steps = ['房间', '走廊', '前厅'].map((positionText, slot) => ({ slot, nodeId: `node-${slot}`, frameId: `frame-${slot}`,
    assetHash: String(slot).repeat(64), sourceIdentity, programSettled: { status: 'settled', authorized: true, positionText },
    localFacts: [{ id: `fact-${slot}`, text: ['房间有洗手台。', '走廊边有桌面。', '前厅有柜面。'][slot],
      authority: 'source-image-observation', observationStatus: 'confirmed', imageHash: String(slot).repeat(64), regionId: `node-${slot}`, sourceIdentity }],
    coreFactIds: [`fact-${slot}`], sourceFactRefs: [ref], knowledgeRules: [] }));
  const payload = { version: 'source-image-route-v1', mode: 'source-itinerary', planningStage: 'before-prose', operationId: 'test-only',
    sourceIdentity, currentNodeId: 'node-0', actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true }, steps,
    transitions: [0, 1].map(slot => ({ fromNodeId: `node-${slot}`, toNodeId: `node-${slot + 1}`, passability: 'settled-safe',
      entersUnknownDeepWater: false, programSettled: { traversed: true }, authority: 'program-selected-compatible-layout',
      localInstanceAuthority: { kind: 'program-local-instance' }, connectivityRefs: [ref] })), status: 'planned-unreviewed',
    validation: { sourceBound: true, actualPixelsDecoded: true, imageLicenseTraceVerified: true, passabilityProgramProvided: true, sceneQualified: false } };
  const digest = sha(JSON.stringify(payload));
  return { ...payload, digest, routeId: `source-route-${digest.slice(0, 24)}`, reviewGroups: [] };
}

test('来源图路线只有绑定的当前节点可建立主体，不借未来节点、裸图片文字或篡改路线', () => {
  const card = fixture(['房间就是当前位置。']); card.levelFacts.writingUnits = [];
  card.imageItinerary = routeFixture(); card.actionResolution.actionKind = 'traverse';
  card.narrativeActionAuthority.canRelocate = true;
  card.narrativeSourceNodeId = 'node-0';
  assert.deepEqual(cleanIssues('洗手台看起来干净。', card), []);
  assert.ok(cleanIssues('桌面看起来干净。', card).length);
  delete card.narrativeSourceNodeId;
  assert.ok(cleanIssues('洗手台看起来干净。', card).length);
  card.narrativeSourceNodeId = 'node-0'; card.imageItinerary.steps[0].localFacts[0].text = '房间有桌面。';
  assert.ok(cleanIssues('桌面看起来干净。', card).length);
});

test('真正独立结算的实例可用，planned或不符原引用的名字不能借到实例', () => {
  for (const [status, name, expected] of [['settled', '洗手台', true], ['planned', '洗手台', false], ['settled', '桌面', false]]) {
    const card = fixture(); card.levelFacts.writingUnits = [];
    card.settledSceneInstances = [{ authority: 'program-settlement', authorized: true, status, resolutionId: 'fixture-only',
      name, sourceRefs: card.sourceScope.sourceRefs }];
    assert.equal(cleanIssues(`${name}看起来干净。`, card).length === 0, expected);
  }
});
