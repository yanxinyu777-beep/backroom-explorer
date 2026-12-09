import test from 'node:test';
import assert from 'node:assert/strict';
import { clearGenerationHold, generationHoldForError, loadGenerationHold, repeatsOperationError,
  storeGenerationHold } from '../src/operation-errors.js';

test('回滚主提示已含相同图像错误时只解释一次，不同原因和短泛称不被隐藏', () => {
  const cause = '本地文字与水印检测未完成，已保留原图和原进度。';
  assert.equal(repeatsOperationError(`重新开始失败，原进度已保留：${cause}`, cause), true);
  assert.equal(repeatsOperationError(cause, cause), true);
  assert.equal(repeatsOperationError(`${cause}  `, ` ${cause}`), true);
  assert.equal(repeatsOperationError('正文生成超时。', cause), false);
  assert.equal(repeatsOperationError('失败', cause), false);
  assert.equal(repeatsOperationError('', cause), false);
  assert.equal(repeatsOperationError(cause, ''), false);
});

test('内容审核拒绝只让本次操作进入只读找回，不影响其他行动的原额度',()=>{
  const error={code:'image_generation_content_blocked',reason:'content_policy_blocked',retryable:false};
  const mem=new Map(),storage={getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v)};
  const expected={stage:'read-only',code:error.code};
  for(const options of [{},{hasCandidate:true},{readOnly:true}])assert.deepEqual(generationHoldForError(error,options),expected);
  storeGenerationHold('mock-op',expected,storage);assert.deepEqual(loadGenerationHold('mock-op',storage),expected);
  assert.equal(loadGenerationHold('another-op',storage),null);
  assert.equal(generationHoldForError({code:'image_generation_unavailable',reason:'provider_rejected'}),null);
});

test('断网、暂忙、检测证据损坏和未分类异常不封账，明确关闭只允许原结果取回', () => {
  for (const code of ['IMAGE_TRANSPORT_INTERRUPTED', 'IMAGE_TRANSPORT_TIMEOUT', 'image_detector_busy',
    'image_detector_unavailable', 'image_text_detector_unavailable', 'image_pipeline_interrupted',
    'image_generation_cache_unavailable', 'image_review_evidence_invalid', 'IMAGE_CERTIFICATE_INVALID', 'unknown_error']) {
    assert.equal(generationHoldForError({ code, retryable: false }, { hasCandidate: true }), null, code);
    assert.equal(generationHoldForError({ code, retryable: false }, { hasCandidate: true, readOnly: true }), null, code);
  }
  const exhausted = { code: 'generation_budget_exhausted', budgetKind: 'visionHttp' };
  assert.deepEqual(generationHoldForError(exhausted, { hasCandidate: true }), { stage: 'read-only', code: exhausted.code });
  assert.equal(generationHoldForError(exhausted, { hasCandidate: true, readOnly: true }).stage, 'closed');
  assert.equal(generationHoldForError({ code: exhausted.code, budgetKind: 'total_deadline' }).stage, 'read-only');
  assert.equal(generationHoldForError({ code: 'image_retained_result_unavailable' }, { readOnly: true }).stage, 'closed');
  assert.equal(generationHoldForError({ code: 'generation_original_unavailable' }).stage, 'closed');
  assert.equal(generationHoldForError({ code: 'image_review_stage_budget' }, { hasCandidate: true }).stage, 'read-only');
});

test('关闭标记单独绑定到原操作，刷新可读但不覆盖存档、其他操作或已确定关闭', () => {
  const values = new Map([['backrooms-save-v1', 'original bytes']]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key) };
  const readOnly = { stage: 'read-only', code: 'generation_budget_exhausted' };
  const closed = { stage: 'closed', code: 'image_retained_result_unavailable' };
  storeGenerationHold('opening/A', readOnly, storage);
  assert.deepEqual(loadGenerationHold('opening/A', storage), readOnly);
  assert.equal(loadGenerationHold('opening/B', storage), null);
  storeGenerationHold('opening/A', closed, storage);
  storeGenerationHold('opening/A', readOnly, storage);
  assert.deepEqual(loadGenerationHold('opening/A', storage), closed);
  assert.equal(values.get('backrooms-save-v1'), 'original bytes');
  clearGenerationHold('opening/A', storage);
  assert.equal(loadGenerationHold('opening/A', storage), null);
  assert.equal(values.get('backrooms-save-v1'), 'original bytes');
});
