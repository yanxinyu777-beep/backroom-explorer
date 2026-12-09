import test from 'node:test';
import assert from 'node:assert/strict';
import { collectBoundSourceClaimRecords, sourceClaimScopeIdentity,
  isValidSourceClaimRef, isValidSourceClaimScope } from './source-claim-authority.js';

const url = 'https://source.example/level-negative';
function fixture(text = '房间里没有出口。') {
  const ref = { url, entryIndex: 0, text };
  const scope = { version: 1, levelSlug: 'level-negative', sourceUrl: url, archiveVersion: 'test-only',
    archiveHash: 'a'.repeat(64), location: '房间', region: '一层', selectionReason: 'session-choice', sourceRefs: [ref] };
  return { levelSlug: scope.levelSlug, sourceScope: scope,
    levelFacts: { allowedFacts: [text], writingUnits: [{ id: '0:0:0', role: 'observation', text, originalText: text, sourceRef: ref }],
      validationSourceRecords: [{ entryIndex: 0, text, sourceRef: ref }] } };
}

test('共用引用与scope校验保持存在门语义，负命题记录保留准确原文和元数据', () => {
  const card = fixture(); const scope = sourceClaimScopeIdentity(card);
  assert.equal(scope, card.sourceScope);
  assert.equal(isValidSourceClaimScope(scope, card), true);
  assert.equal(isValidSourceClaimRef(card.levelFacts.writingUnits[0].sourceRef, scope, card.levelFacts.validationSourceRecords), true);
  const authority = collectBoundSourceClaimRecords(card);
  assert.equal(authority.typed, true); assert.equal(authority.records.length, 1);
  assert.equal(authority.records[0].text, '房间里没有出口。');
  assert.equal(authority.records[0].sourceRef.text, '房间里没有出口。');
  assert.equal(authority.records[0].unitId, '0:0:0');
});

test('originalText存在不能给被篡改unit.text背书，typed缺源/坏引用不回落字符串', () => {
  for (const mutate of [
    c => { c.levelFacts.writingUnits[0].text = '房间里没有入口。'; },
    c => { c.levelFacts.writingUnits[0].sourceRef = { ...c.levelFacts.writingUnits[0].sourceRef, text: '错误来源原文。' }; },
    c => { c.levelFacts.writingUnits = []; },
    c => { c.sourceScope.archiveHash = 'invalid'; },
    c => { c.levelFacts.sourceScopeAudit = { scopeValid: false }; },
  ]) {
    const card = fixture(); mutate(card);
    const authority = collectBoundSourceClaimRecords(card);
    assert.equal(authority.typed, true); assert.equal(authority.records.length, 0);
  }
});

test('条件/结构activation/远处/异区/传闻均不能成为当前负命题授权', () => {
  for (const extra of [
    { conditions: '按下开关后' }, { activationRefs: { satisfied: true } }, { activationRefs: {} },
    { role: 'reported' }, { role: 'conditional-knowledge' }, { role: 'distance-knowledge' },
    { role: 'unreached-region' }, { role: 'observation', distanceMeters: 500, distanceScopeReached: false },
    { role: 'observation', region: '地下室' }, { role: 'observation', location: '仓库' },
  ]) {
    const card = fixture(); Object.assign(card.levelFacts.writingUnits[0], extra);
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, JSON.stringify(extra));
  }
  const reached = fixture(); Object.assign(reached.levelFacts.writingUnits[0], { distanceMeters: 500, distanceScopeReached: true });
  assert.equal(collectBoundSourceClaimRecords(reached).records.length, 1);
  const known = fixture('整个层级没有出口。'); known.levelFacts.writingUnits[0].role = 'known-rule';
  assert.equal(collectBoundSourceClaimRecords(known).records.length, 1);
});

test('完整原源条件与getter不被短unit或结构值洗成当前事实', () => {
  const qualified = fixture('如果开灯，房间里没有出口。');
  assert.equal(collectBoundSourceClaimRecords(qualified).records.length, 0);
  const card = fixture(); let invoked = 0;
  Object.defineProperty(card.levelFacts.writingUnits[0], 'activationRefs', { enumerable: true,
    get() { invoked++; throw new Error('must not read activation'); } });
  assert.equal(collectBoundSourceClaimRecords(card).records.length, 0); assert.equal(invoked, 0);
});

test('validation bucket与disposition保留限定，不能只凭observation角色覆盖', () => {
  for (const extra of [
    { disposition: 'conditional-not-triggered' }, { validationDisposition: 'other-place-not-current' },
    { disposition: 'unreached-region' }, { validationDisposition: 'archive-only' },
    { disposition: 'current-observation', validationDisposition: 'conditional-not-triggered' },
  ]) {
    const card = fixture(); Object.assign(card.levelFacts.writingUnits[0], extra);
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, JSON.stringify(extra));
  }
  for (const bucket of ['conditionalRules', 'phaseRules', 'otherPlace', 'epistemic', 'archiveOnly', 'unboundDescriptions']) {
    const card = fixture();
    card.levelFacts.validationSourceView = { [bucket]: [card.levelFacts.writingUnits[0]] };
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, bucket);
  }
  for (const [bucket, role, disposition] of [['currentObservations', 'observation', 'current-observation'],
    ['currentRules', 'known-rule', 'known-rule-not-action']]) {
    const card = fixture(); const unit = card.levelFacts.writingUnits[0];
    Object.assign(unit, { role, validationDisposition: disposition });
    card.levelFacts.validationSourceView = { [bucket]: [unit] };
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 1, bucket);
  }
  const mismatched = fixture();
  mismatched.levelFacts.validationSourceView = { currentRules: [mismatched.levelFacts.writingUnits[0]] };
  assert.equal(collectBoundSourceClaimRecords(mismatched).records.length, 0);
});

test('短unit没有条件字段，也不能从原父段的条件、传闻或异地范围洗成当前事实', () => {
  for (const parent of ['如果开灯，房间里没有出口。', '据说房间里没有出口。',
    '在另一间房间里，没有出口。']) {
    const card = fixture(parent); const original = parent.includes('房间里没有') ? '房间里没有出口。' : '没有出口。';
    const unit = card.levelFacts.writingUnits[0];
    unit.text = unit.originalText = original;
    unit.sourceRef = { ...unit.sourceRef, charStart: parent.indexOf(original), charEnd: parent.indexOf(original) + original.length };
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, parent);
  }
  const parent = '房间里没有出口。夜间，墙上会出现入口。';
  const card = fixture(parent); const unit = card.levelFacts.writingUnits[0];
  unit.text = unit.originalText = '房间里没有出口。';
  unit.sourceRef = { ...unit.sourceRef, charStart: 0, charEnd: unit.text.length };
  assert.equal(collectBoundSourceClaimRecords(card).records.length, 1, 'a later condition cannot erase an earlier independent fact');
});

test('前置例外从原parent保留，截掉例外的短unit不能成为无条件否定', () => {
  for (const parent of ['除了东墙，房间里没有入口。', '除去东墙以外，房间里没有入口。']) {
    const card = fixture(parent);
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 1, 'the complete qualified literal remains available');
    const unit = card.levelFacts.writingUnits[0];
    const original = '房间里没有入口。';
    unit.text = unit.originalText = original;
    unit.sourceRef = { ...unit.sourceRef, charStart: parent.indexOf(original), charEnd: parent.indexOf(original) + original.length };
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, parent);
  }
});

test('已知限定字段的坏类型不是空限定，不能按truthy/falsy抹掉后给当前授权', () => {
  for (const extra of [{ conditions: false }, { conditions: 0 }, { region: false }, { region: 0 },
    { location: false }, { location: 0 }, { remoteSubject: false }, { remoteSubject: 0 },
    { distanceScopeReached: 'true' }]) {
    const card = fixture(); Object.assign(card.levelFacts.writingUnits[0], extra);
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 0, JSON.stringify(extra));
  }
  for (const extra of [{ conditions: null }, { conditions: '' }, { region: '' }, { location: '' },
    { remoteSubject: '' }, { distanceScopeReached: false }]) {
    const card = fixture(); Object.assign(card.levelFacts.writingUnits[0], extra);
    assert.equal(collectBoundSourceClaimRecords(card).records.length, 1, JSON.stringify(extra));
  }
});

test('前置未来描述不授当前食物/饮水/出口缺失权，当前规则不因包含未来名词被全删', () => {
  for (const text of ['明天这里没有食物。', '将来这里没有饮用水。', '未来这里没有出口。']) {
    assert.equal(collectBoundSourceClaimRecords(fixture(text)).records.length, 0, text);
  }
  assert.equal(collectBoundSourceClaimRecords(fixture('这里没有出口。')).records.length, 1);
});
