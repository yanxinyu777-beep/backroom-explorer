import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildReferentAuthority, currentSourcePresenceFacts, isReferentClassKnowledge } from './referent-authority.js';
import { findPresenceEvidenceIssues } from './presence-evidence.js';
import { buildSurfacePropertyAuthority } from './material-evidence.js';
import { findUnsupportedSceneAssertions } from './physical-grounding.js';

const url = 'https://source.example/level-referent';
function fixture({ fact = '房间里摆着电话。', role = 'observation' } = {}) {
  const ref = { url, entryIndex: 0, text: fact };
  const scope = { version: 1, levelSlug: 'level-referent', sourceUrl: url, archiveVersion: 'test-only',
    archiveHash: 'a'.repeat(64), location: '房间', region: '', selectionReason: 'session-choice', sourceRefs: [ref] };
  return { levelSlug: 'level-referent', sourceScope: scope, action: '观察电话',
    actionResolution: { authorized: true, target: '电话', actionKind: 'observe' },
    narrativeActionAuthority: { inventoryItems: [], activeItems: ['电话'] },
    levelFacts: { allowedFacts: [fact], observationFacts: [fact], writingUnits: [{ id: '0:0:0', text: fact, originalText: fact, role, sourceRef: ref }],
      validationSourceRecords: [{ entryIndex: 0, text: fact, sourceRef: ref }] } };
}

test('结构activation不是结算：电话、设备和墙属性统一拒绝当前来源授权', () => {
  for (const fact of ['房间里摆着电话。', '墙上安装着一台电子设备。', '墙面覆着一层薄水雾。']) {
    for (const activationRefs of [{}, { requires: '开灯' }, { satisfied: true }, ['开灯'], '', false, 0]) {
      const card = fixture({ fact });
      card.levelFacts.writingUnits[0].activationRefs = activationRefs;
      const authority = buildReferentAuthority(card);
      assert.ok(!authority.records.some(({ kind }) => kind === 'source-observation'), `${fact}/${JSON.stringify(activationRefs)}`);
      if (fact.includes('电话')) assert.ok(findPresenceEvidenceIssues('电话就在眼前。', card).length);
    }
  }
});

test('旧空数组和无条件引用仍授权当前实例，独立settled-instance不被source前置条件取代', () => {
  for (const extra of [{}, { activationRefs: undefined }, { activationRefs: null }, { activationRefs: [] }]) {
    const card = fixture(); Object.assign(card.levelFacts.writingUnits[0], extra);
    assert.ok(buildReferentAuthority(card).records.some(({ kind }) => kind === 'source-observation'));
    assert.deepEqual(findPresenceEvidenceIssues('电话就在眼前。', card), []);
  }
  const card = fixture();
  card.levelFacts.writingUnits[0].activationRefs = { requires: '开灯', satisfied: true };
  card.settledSceneInstances = [{ name: '电话', authority: 'program-settlement', status: 'settled', authorized: true,
    resolutionId: 'independently-settled', sourceRefs: [card.levelFacts.writingUnits[0].sourceRef] }];
  const authority = buildReferentAuthority(card);
  assert.ok(!authority.records.some(({ kind }) => kind === 'source-observation'));
  assert.ok(authority.records.some(({ kind }) => kind === 'settled-instance'));
  assert.deepEqual(findPresenceEvidenceIssues('电话就在眼前。', card), []);
});

test('typed source实例门不执行activation getter，也不改变独立role/condition/source引用门', () => {
  const card = fixture(); let reads = 0;
  Object.defineProperty(card.levelFacts.writingUnits[0], 'activationRefs', { enumerable: true,
    get() { reads++; throw new Error('must not execute activation getter'); } });
  assert.ok(!buildReferentAuthority(card).records.some(({ kind }) => kind === 'source-observation'));
  assert.equal(reads, 0);
  for (const mutate of [unit => { unit.role = 'known-rule'; }, unit => { unit.conditions = '开灯后'; },
    unit => { unit.sourceRef = { ...unit.sourceRef, text: '不存在的来源原文。' }; }]) {
    const copy = fixture(); copy.levelFacts.writingUnits[0].activationRefs = []; mutate(copy.levelFacts.writingUnits[0]);
    assert.ok(!buildReferentAuthority(copy).records.some(({ kind }) => kind === 'source-observation'));
  }
});

test('真实v39卡仅内存附加结构activation，既有墙膜不能仍作为当前物性', async () => {
  const saved = JSON.parse(await readFile(new URL('../../artifacts/text-validation/bound-materials-v39-20261026/01-scene_card.json', import.meta.url), 'utf8'));
  const card = structuredClone(saved.sceneCard);
  const unit = card.levelFacts.writingUnits.find(unit => unit.id === '9:0:3');
  assert.ok(unit); assert.match(unit.text, /水雾/u);
  unit.activationRefs = { requires: '开灯' };
  const bindings = buildSurfacePropertyAuthority(card).bindings;
  assert.ok(!bindings.some(binding => binding.predicate === 'film' && binding.unitId === unit.id));
  assert.ok(findUnsupportedSceneAssertions('瓷砖表面覆着一层稀薄的水雾。', card)
    .some(issue => issue.identity === '新增的水雾'));
  assert.equal(saved.sceneCard.levelFacts.writingUnits.find(unit => unit.id === '9:0:3').activationRefs, undefined);
});

test('presence来源按命题保留：独立真实安装不被后续能力、条件或旧案例覆盖', () => {
  const present = currentSourcePresenceFacts(['墙上挂着一只时钟。夜间任何时钟都会停止工作。']);
  assert.ok(present.some((value) => value.includes('挂着一只时钟')));
  assert.ok(!present.some((value) => value.includes('停止工作')));
  assert.deepEqual(currentSourcePresenceFacts(['如果我携带相机，就能拍摄墙面。']), []);
  assert.deepEqual(currentSourcePresenceFacts(['只要打开某扇门，就会看见电话。']), []);
  assert.deepEqual(currentSourcePresenceFacts(['某流浪者声称墙上挂着一只时钟。']), []);
  assert.equal(isReferentClassKnowledge('任何电子设备都无法正常工作'), true);
  assert.equal(isReferentClassKnowledge('墙上安装着一台电子设备'), false);
});

test('typed unbound或者伪造scope引用不能把归档整体当当前所见', () => {
  const card = fixture();
  for (const edit of [
    (input) => { input.sourceScope.selectionReason = 'unbound'; input.sourceScope.location = ''; input.sourceScope.sourceRefs = []; },
    (input) => { input.sourceScope.sourceRefs[0].text = '房间里摆着一台定位仪。'; },
    (input) => { input.levelFacts.sourceScopeAudit = { scopeValid: false }; },
  ]) {
    const copy = structuredClone(card); edit(copy);
    const authority = buildReferentAuthority(copy);
    assert.equal(authority.typed, true);
    assert.equal(authority.records.length, 0);
    assert.ok(findPresenceEvidenceIssues('电话就在眼前。', copy).length);
  }
});

test('activeItems和操作授权不是物权证明；库存数量为零不授权持有', () => {
  const card = fixture();
  assert.ok(findPresenceEvidenceIssues('我手里拿着电话。', card).some(({ identity }) => identity.includes('库存')));
  card.currentInventory = [{ name: '电话', qty: 0 }];
  delete card.narrativeActionAuthority.inventoryItems;
  assert.ok(findPresenceEvidenceIssues('我手里拿着电话。', card).length);
  card.currentInventory[0].qty = 1;
  assert.deepEqual(findPresenceEvidenceIssues('我手里拿着电话。', card), []);
});

test('结构化程序结算须引用真实存在命题，动作target和规则不能替它生成实例', () => {
  const card = fixture();
  card.settledSceneInstances = [{ name: '电话', authority: 'program-settlement', status: 'settled', authorized: true,
    resolutionId: 'server-resolution', sourceRefs: [card.levelFacts.writingUnits[0].sourceRef] }];
  assert.ok(buildReferentAuthority(card).records.some(({ kind }) => kind === 'settled-instance'));
  const rule = fixture({ fact: '房间内任何电话都无法正常工作。', role: 'known-rule' });
  rule.settledSceneInstances = [{ ...card.settledSceneInstances[0], sourceRefs: [rule.levelFacts.writingUnits[0].sourceRef] }];
  assert.ok(!buildReferentAuthority(rule).records.some(({ kind }) => kind === 'settled-instance'));
  assert.ok(findPresenceEvidenceIssues('我看见电话就放在眼前。', rule).length);
});

// Contract-only fixture. These test hashes are not acquired/approved images.
function routeFixture() {
  const sourceIdentity = { sourceId: 'contract-test', canon: 'contract-test', levelSlug: 'level-referent', sourcePage: url };
  const ref = { id: 'connection', text: '来源允许房间和走廊连接', authority: 'source-text', sourceIdentity,
    textDigest: crypto.createHash('sha256').update('来源允许房间和走廊连接').digest('hex') };
  const steps = ['房间', '走廊', '前厅'].map((positionText, slot) => ({ slot, nodeId: `node-${slot}`, frameId: `frame-${slot}`,
    assetHash: String(slot).repeat(64), sourceIdentity, programSettled: { status: 'settled', authorized: true, positionText },
    localFacts: [{ id: `fact-${slot}`, text: ['房间内有电话。', '走廊边有一扇门。', '前厅摆着一张椅子。'][slot],
      authority: 'source-image-observation', observationStatus: 'confirmed', imageHash: String(slot).repeat(64), regionId: `node-${slot}`, sourceIdentity }],
    coreFactIds: [`fact-${slot}`], sourceFactRefs: [ref], knowledgeRules: [] }));
  const payload = { version: 'source-image-route-v1', mode: 'source-itinerary', planningStage: 'before-prose', operationId: 'test-only',
    sourceIdentity, currentNodeId: 'node-0', actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true }, steps,
    transitions: [0, 1].map((slot) => ({ fromNodeId: `node-${slot}`, toNodeId: `node-${slot + 1}`, passability: 'settled-safe',
      entersUnknownDeepWater: false, programSettled: { traversed: true }, authority: 'program-selected-compatible-layout',
      localInstanceAuthority: { kind: 'program-local-instance' }, connectivityRefs: [ref] })), status: 'planned-unreviewed',
    validation: { sourceBound: true, actualPixelsDecoded: true, imageLicenseTraceVerified: true, passabilityProgramProvided: true, sceneQualified: false } };
  const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { ...payload, digest, routeId: `source-route-${digest.slice(0, 24)}`, reviewGroups: [] };
}

test('路线观察须绑定未被修改的已结算route，单独图片文字和后改图像hash不能补证', () => {
  const card = fixture({ fact: '房间墙壁是黄色的。' });
  card.levelFacts.writingUnits = null;
  card.levelFacts.sourceImageWritingUnits = [{ text: '房间内有电话。', authority: 'source-image-observation' }];
  assert.ok(findPresenceEvidenceIssues('电话摆在眼前。', card).length);
  card.imageItinerary = routeFixture();
  card.actionResolution.actionKind = 'traverse'; card.narrativeActionAuthority.canRelocate = true;
  assert.deepEqual(findPresenceEvidenceIssues('我经过走廊那扇门，到达摆着椅子的前厅。', card), []);
  card.imageItinerary.steps[1].localFacts[0].text = '走廊边有一台GPS定位器。';
  assert.ok(findPresenceEvidenceIssues('门就在眼前。', card).length);
  assert.ok(findPresenceEvidenceIssues('GPS定位器就在眼前。', card).length);
});
