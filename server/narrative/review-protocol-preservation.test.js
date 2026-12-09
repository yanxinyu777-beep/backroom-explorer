import test from 'node:test';
import assert from 'node:assert/strict';
import { runSourceReviewedDraft } from './source-reviewed-draft.js';
import { createSourceSemanticReviewPlan, decodeSourceSemanticReview, createSourceSemanticReviewReceipt,
  validateSourceSemanticReviewReceipt } from './source-semantic-review.js';

const body = '墙面有水雾。\n\n墙上还挂着一只时钟。';
const card = () => {
  const text = '墙面常驻一层薄水雾。';
  return { action: '观察墙面', result: '看清墙面', protagonist: { personalMemories: [] },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false },
    levelFacts: { validationSourceRecords: [{ entryIndex: 0, text }], writingUnits: [{
      id: 'wall', role: 'observation', text, originalText: text,
      sourceRef: { entryIndex: 0, text, charStart: 0, charEnd: text.length },
    }] } };
};
const negative = () => ({ kind: 'fact', sentence: 'T2', related: null,
  reason: '该时钟属于本轮资料从未提供的新增物件，原句仍然没有改动。' });

for (const stage of ['initial-draft', 'source-semantic']) {
  test(`${stage}部分否定加无效项之后的空答复不洗掉同稿已绑定否定`, async () => {
    let calls = 1; let stageCalls = 0; let repairs = 0;
    const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
      inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
      remainingCalls: () => 4 - calls,
      request: async task => {
        calls++;
        if (task.reviewStage === stage && ++stageCalls === 1) return { issues: [negative(), { ...negative(), sentence: 'T999' }] };
        return { issues: [] };
      }, repair: async () => { repairs++; assert.fail('same unchanged body has no repair allowance after a protocol retry'); },
    });
    assert.equal(result.diagnostic.publicationReady, false);
    assert.equal(result.inspection.passed, false); assert.equal(repairs, 0); assert.ok(calls <= 4);
    assert.ok(result.inspection.qualityResult.errors.some(issue => /时钟/u.test(issue.message)));
  });
}

test('未知非授权元数据仍使该次协议未完成，但不丢已准确绑定的否定', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  for (const extra of [{ sourceIds: ['S999'] }, { score: 99 }]) {
    const decoded = decodeSourceSemanticReview(plan, { issues: [{ ...negative(), ...extra }] });
    assert.equal(decoded.protocolValid, false); assert.equal(decoded.issues.length, 1);
    assert.equal(decoded.issues[0].original, '墙上还挂着一只时钟。');
    assert.deepEqual(decoded.issues[0].sourceIds, []);
  }
});

test('末次收据格式重试保留前次准确否定、原引用错误与same binding；换稿不能冒用它', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  const partial = createSourceSemanticReviewReceipt(plan,
    decodeSourceSemanticReview(plan, { issues: [negative(), { ...negative(), sentence: 'T999' }] }));
  assert.equal(partial.reviewCompleted, false);
  const latest = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: partial });
  assert.equal(latest.reviewCompleted, false, 'an unbound nonempty earlier finding remains uninspected after an empty retry');
  assert.ok(latest.protocolHolds.length);
  assert.equal(latest.issues.length, 1);
  assert.equal(validateSourceSemanticReviewReceipt(latest, context, body).valid, false);
  const changed = createSourceSemanticReviewPlan(context, `${body}新句。`);
  const cross = createSourceSemanticReviewReceipt(changed, decodeSourceSemanticReview(changed, { issues: [] }), { priorReceipt: partial });
  assert.equal(cross.reviewCompleted, false);
});

test('超容量尾部未经检查保持hold，同稿重试空数组不能抹掉尾部风险', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  const partial = createSourceSemanticReviewReceipt(plan,
    decodeSourceSemanticReview(plan, { issues: Array.from({ length: 10 }, negative) }));
  assert.equal(partial.reviewCompleted, false);
  assert.deepEqual(partial.protocolHolds, ['uninspected_finding_tail']);
  const retry = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: partial });
  assert.equal(retry.reviewCompleted, false);
  assert.equal(validateSourceSemanticReviewReceipt(retry, context, body).valid, false);
});

test('非标准非空容器的hold跨收据重试保留，原始payload不被程序转写或篡改', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  const response = { issues: [], relations: [{ kind: 'repeat', related: 'T1', sentence: 'T2',
    reason: '后句把湿润状态再次当新认识，没有新增证据。' }] };
  const before = JSON.stringify(response);
  const partial = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, response));
  assert.deepEqual(partial.protocolHolds, ['uninspected_response_field:relations']);
  assert.equal(partial.issues.length, 0, 'no guessing a second field into canonical findings');
  const retried = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: partial });
  assert.equal(retried.reviewCompleted, false);
  assert.equal(validateSourceSemanticReviewReceipt(retried, context, body).valid, false);
  assert.equal(JSON.stringify(response), before);
});

test('已满往事的明确新增否定不能借格式重试改称M1而消失', () => {
  const context = card();
  context.protagonist = { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories:
    Array.from({ length: 8 }, (_, i) => ({ id: `M${i + 1}`, text: `我记得切入前，下班等车的第${i}次。` })) };
  const text = '我想起切入前，同事午休时会给家里打电话。';
  const plan = createSourceSemanticReviewPlan(context, text);
  assert.ok(plan.characterMemory);
  const partial = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, {
    issues: [{ ...negative(), sentence: 'T999' }], memory: 'new' }));
  assert.equal(partial.reviewCompleted, false); assert.equal(partial.memoryHolds.length, 1);
  const retry = createSourceSemanticReviewReceipt(plan,
    decodeSourceSemanticReview(plan, { issues: [], memory: 'M1' }), { priorReceipt: partial });
  assert.equal(retry.reviewCompleted, false, 'the old nonempty T999 finding remains incomplete as well as the memory rejection');
  assert.ok(validateSourceSemanticReviewReceipt(retry, context, text).rejected.includes('character_memory_capacity'));
  assert.equal(context.protagonist.personalMemories.length, 8);
});

test('缺失或非法kind、未绑定T的非空理由不能借同包空答复完成', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  const variants = [
    { reason: '墙上新增的时钟没有任何当前来源支持，需核对。' },
    { ...negative(), kind: 'unsupported-kind' }, { ...negative(), sentence: 'T999' },
  ];
  for (const finding of variants) {
    const response = { issues: [finding] }; const before = JSON.stringify(response);
    const partial = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, response));
    assert.equal(partial.reviewCompleted, false); assert.ok(partial.protocolHolds.length);
    assert.deepEqual(partial.issues, [], 'unbound text is a protocol hold, never a guessed hard finding');
    const retried = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: partial });
    assert.equal(retried.reviewCompleted, false);
    assert.equal(validateSourceSemanticReviewReceipt(retried, context, body).valid, false);
    assert.equal(JSON.stringify(response), before);
  }
});

test('空占位finding仍可同包修正，合法纯词句偏好不升级成硬否定或hold', () => {
  const context = card(); const plan = createSourceSemanticReviewPlan(context, body);
  for (const item of [null, '', {}, []]) {
    const initial = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [item] }));
    assert.equal(initial.reviewCompleted, false); assert.deepEqual(initial.protocolHolds, []);
    const retried = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }), { priorReceipt: initial });
    assert.equal(retried.reviewCompleted, true); assert.equal(validateSourceSemanticReviewReceipt(retried, context, body).valid, true);
  }
  const preferred = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [{
    kind: 'grammar', sentence: 'T1', reason: '“水雾”这个词换成“薄雾”或许更自然，建议换一下。',
  }] }));
  assert.equal(preferred.reviewCompleted, true); assert.equal(preferred.issues.length, 0);
  assert.equal(preferred.suggestions.length, 1); assert.deepEqual(preferred.protocolHolds, []);
  assert.equal(validateSourceSemanticReviewReceipt(preferred, context, body).valid, true);
});

for (const stage of ['initial-draft', 'source-semantic']) {
  test(`${stage}单项缺kind的原始否定不触发空格式重试或展示`, async () => {
    let calls = 1; let stageCalls = 0;
    const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
      inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
      remainingCalls: () => 4 - calls,
      request: async task => {
        calls++;
        return task.reviewStage === stage && ++stageCalls === 1
          ? { issues: [{ reason: '墙上新增的时钟没有当前来源支持，不能当作已核对。' }] } : { issues: [] };
      }, repair: async () => assert.fail('unknown findings must not be guessed into an edit'),
    });
    assert.equal(result.diagnostic.publicationReady, false);
    assert.equal(result.inspection.passed, false); assert.equal(stageCalls, 1, 'no empty retry can clear the uninspected reason');
    assert.ok(calls <= 4);
  });
}

for (const kind of ['repeat', 'link']) {
  test(`第四次终审仍检查改稿新产生的${kind}，不能靠初稿的空关系获得批准`, async () => {
    let calls = 1;
    const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
      inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
      remainingCalls: () => 4 - calls,
      request: async task => {
        calls++;
        return task.reviewStage === 'initial-draft' ? { issues: [negative()] }
          : { issues: [{ kind, related: 'T1', sentence: 'T2',
            reason: '修订后的第二句再次把墙面有水雾当作刚得到的认识，前后没有新证据。' }] };
      }, repair: async () => { calls++; return { scene: { narrative: '墙面有水雾。我这才发现墙面不干燥。' },
        inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } } }; },
    });
    assert.equal(calls, 4); assert.equal(result.receipt.issues[0].kind, kind);
    assert.equal(result.diagnostic.publicationReady, false);
    assert.ok(result.inspection.qualityResult.errors.some(issue => issue.code === 'narrative_progress_issue_unresolved'));
  });
}

for (const stage of ['initial-draft', 'source-semantic']) {
  test(`${stage}非标准字段中的明确否定不被空格式重试当成已检查`, async () => {
    const relation = { kind: 'repeat', related: 'T1', sentence: 'T2',
      reason: '后句把墙面湿润再次作为刚得到的认识，没有新增证据。' };
    for (const field of ['relations', 'findings', 'review']) {
      let calls = 1; let seen = 0;
      const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
        inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
        remainingCalls: () => 4 - calls,
        request: async task => {
          calls++;
          return task.reviewStage === stage && ++seen === 1 ? { issues: [], [field]: [relation] } : { issues: [] };
        }, repair: async () => assert.fail('unbound findings cannot silently become edits'),
      });
      assert.equal(result.diagnostic.publicationReady, false, field);
      assert.ok(calls <= 4);
    }
  });
}

for (const stage of ['initial-draft', 'source-semantic']) {
  test(`${stage}非空错误issues容器中的未检查内容不被空格式重试抹掉`, async () => {
    for (const value of [negative(), JSON.stringify(negative())]) {
      let calls = 1; let seen = 0;
      const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
        inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
        remainingCalls: () => 4 - calls,
        request: async task => {
          calls++;
          return task.reviewStage === stage && ++seen === 1 ? { issues: value } : { issues: [] };
        }, repair: async () => assert.fail('uninspected content cannot become an approval'),
      });
      assert.equal(result.diagnostic.publicationReady, false);
      assert.ok(calls <= 4);
    }
  });
}

for (const stage of ['initial-draft', 'source-semantic']) {
  test(`${stage}单句错误related不能丢掉已绑定否定再靠空答复通过`, async () => {
    for (const related of ['S1', 'T2', ['T2'], { sentence: 'T2' }]) {
      let calls = 1; let seen = 0;
      const result = await runSourceReviewedDraft({ card: card(), scene: { narrative: body },
        inspection: { passed: true, qualityResult: { valid: true, score: 93, errors: [] } },
        remainingCalls: () => 4 - calls,
        request: async task => {
          calls++;
          return task.reviewStage === stage && ++seen === 1
            ? { issues: [{ ...negative(), related }] } : { issues: [] };
        }, repair: async () => assert.fail('incomplete diagnostics cannot silently become an edit'),
      });
      assert.equal(result.diagnostic.publicationReady, false, JSON.stringify(related));
      assert.ok(calls <= 4);
    }
  });
}
