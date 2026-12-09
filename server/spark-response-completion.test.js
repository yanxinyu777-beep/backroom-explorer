import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSparkResponseCompletion, isCompleteSparkResponseCompletion,
  copySparkResponseCompletionEvidence, SPARK_RESPONSE_COMPLETION_VERSION } from './spark-response-completion.js';

// Official HTTP 4.1 non-streaming schema, not an observed replacement for
// any frozen runtime result. No provider requests occur in these tests.
const url = 'https://spark-api-open.xf-yun.com/v1/chat/completions';
const request = () => ({ url, stream: false, httpOk: true, httpStatus: 200, maxTokens: 3000 });
const nativeFrame = () => ({ code: 0, message: 'Success', sid: 'private-provider-id',
  choices: [{ message: { role: 'assistant', content: '{"issues":[]}' }, index: 0 }],
  usage: { prompt_tokens: 112, completion_tokens: 164, total_tokens: 276 } });
const run = (mutateFrame = () => {}, mutateRequest = () => {}) => {
  const frame = nativeFrame(); const context = request(); mutateFrame(frame); mutateRequest(context);
  return inspectSparkResponseCompletion(frame, context);
};

test('官方原生非流式完整成功与explicit stop分开，缺reason保留unknown不伪造stop', () => {
  const evidence = run();
  assert.equal(evidence.version, SPARK_RESPONSE_COMPLETION_VERSION);
  assert.equal(evidence.complete, true); assert.equal(evidence.basis, 'official-native-nonstream');
  assert.equal(evidence.finishReason, 'unknown'); assert.equal(isCompleteSparkResponseCompletion(evidence), true);
  for (const value of [null, '']) {
    const empty = run(frame => { frame.choices[0].finish_reason = value; });
    assert.equal(empty.complete, true); assert.equal(empty.finishReason, 'unknown');
  }
  const explicit = run(frame => { frame.choices[0].finish_reason = 'stop'; delete frame.usage; });
  assert.equal(explicit.complete, true); assert.equal(explicit.basis, 'explicit-stop');
  assert.equal(explicit.finishReason, 'stop'); assert.equal(isCompleteSparkResponseCompletion(explicit), true);
});

test('明确失败或未知非空reason不能靠完整原生shape/usage转为通过', () => {
  for (const value of ['length', 'content_filter', 'tool_calls', 'future-finish', ' ', 0, false, {}, []]) {
    const evidence = run(frame => { frame.choices[0].finish_reason = value; });
    assert.equal(evidence.complete, false, String(value));
    assert.equal(isCompleteSparkResponseCompletion(evidence), false);
  }
});

test('仅完整官方HTTPS endpoint、显式非流式和HTTP成功可产生原生完成证据', () => {
  for (const candidate of ['http://spark-api-open.xf-yun.com/v1/chat/completions',
    'https://proxy.example/v1/chat/completions', 'https://spark-api-open.xf-yun.com.evil.example/v1/chat/completions',
    'https://spark-api-open.xf-yun.com:444/v1/chat/completions',
    'https://private:credential@spark-api-open.xf-yun.com/v1/chat/completions',
    'https://spark-api-open.xf-yun.com/v1/chat/completions?stream=false',
    'https://spark-api-open.xf-yun.com/v1/chat/completions#fragment',
    'https://spark-api-open.xf-yun.com/v1/chat/completions/',
    'https://spark-api-open.xf-yun.com/workflow/v1/chat/completions',
    'https://maas-api.cn-huabei-1.xf-yun.com/v1/chat/completions']) {
    assert.equal(run(() => {}, context => { context.url = candidate; }).complete, false, candidate);
  }
  for (const mutate of [context => { context.stream = true; }, context => { delete context.stream; },
    context => { context.stream = 0; }, context => { context.httpOk = false; },
    context => { context.httpStatus = 500; }, context => { delete context.httpStatus; },
    context => { context.maxTokens = '3000'; }, context => { delete context.maxTokens; }]) {
    assert.equal(run(() => {}, mutate).complete, false);
  }
});

test('单assistant/index0和完整content不是delta、工具调用、错误或代理兼容对象', () => {
  for (const mutate of [frame => { delete frame.code; }, frame => { frame.code = '0'; },
    frame => { frame.code = 10013; }, frame => { delete frame.message; },
    frame => { frame.message = ''; }, frame => { frame.choices.push(structuredClone(frame.choices[0])); },
    frame => { frame.choices = []; }, frame => { delete frame.choices[0].index; },
    frame => { frame.choices[0].index = 1; }, frame => { frame.choices[0].message.role = 'tool'; },
    frame => { delete frame.choices[0].message.role; }, frame => { frame.choices[0].message.content = ''; },
    frame => { frame.choices[0].message.content = ['{"issues":[]}']; },
    frame => { frame.choices[0].delta = { content: 'partial' }; },
    frame => { frame.choices[0].message.tool_calls = []; },
    frame => { frame.choices[0].message.function_call = { name: 'tool' }; },
    frame => { frame.choices[0].message.refusal = 'filtered'; },
    frame => { frame.error = { message: 'failure' }; }, frame => { frame.error = null; },
    frame => { frame.choices[0].error = 'failure'; }, frame => { frame.finish_reason = 'length'; }]) {
    assert.equal(run(mutate).complete, false);
  }
});

test('原生usage须三项安全整数且和一致，缺失/坏类型/达到实际max_tokens均拒绝', () => {
  for (const mutate of [frame => { delete frame.usage; }, frame => { delete frame.usage.total_tokens; },
    frame => { frame.usage.completion_tokens = 0; frame.usage.total_tokens = 112; },
    frame => { frame.usage.prompt_tokens = -1; }, frame => { frame.usage.completion_tokens = '164'; },
    frame => { frame.usage.total_tokens = 277; }, frame => { frame.usage.completion_tokens = 164.5; },
    frame => { frame.usage.total_tokens = Infinity; },
    frame => { frame.usage.completion_tokens = 3000; frame.usage.total_tokens = 3112; },
    frame => { frame.usage.completion_tokens = 3001; frame.usage.total_tokens = 3113; }]) {
    assert.equal(run(mutate).complete, false);
  }
  assert.equal(run(frame => { frame.usage.prompt_tokens = 0; frame.usage.total_tokens = 164; }).complete, true);
});

test('explicit stop仍不能覆盖明确code、delta、tool或error', () => {
  for (const mutate of [frame => { frame.code = 10013; }, frame => { frame.error = {}; },
    frame => { frame.choices[0].delta = {}; }, frame => { frame.choices[0].message.tool_calls = [{ id: 'x' }]; }]) {
    const evidence = run(frame => { frame.choices[0].finish_reason = 'stop'; mutate(frame); });
    assert.equal(evidence.complete, false); assert.equal(isCompleteSparkResponseCompletion(evidence), false);
  }
});

test('completion metadata只含版本、结构旗标和计数；不存content、sid、headers或frame', () => {
  const frame = nativeFrame(); frame.choices[0].message.content = 'private-model-content';
  frame.headers = { Authorization: 'private-authorization' }; frame.apiPassword = 'private-password';
  const context = request(); context.headers = { Authorization: 'private-request-header' };
  const evidence = inspectSparkResponseCompletion(frame, context);
  assert.equal(evidence.complete, true);
  assert.doesNotMatch(JSON.stringify(evidence), /private-|sid|Authorization|headers|apiPassword|content/iu);
  assert.ok(Object.isFrozen(evidence)); assert.ok(Object.isFrozen(evidence.flags)); assert.ok(Object.isFrozen(evidence.counts));
  assert.equal(frame.choices[0].message.content, 'private-model-content');
});

test('元数据内部校核拒绝伪版本、半缺/额外字段、改计数或把unknown硬改stop', () => {
  const evidence = run();
  for (const mutate of [value => { value.version = 'old'; }, value => { value.complete = false; },
    value => { value.finishReason = 'stop'; }, value => { delete value.flags; },
    value => { value.flags.extra = true; }, value => { value.rawFrame = {}; },
    value => { value.counts.completionTokens = 3000; }, value => { value.counts.totalTokens++; },
    value => { value.flags.officialEndpoint = false; }]) {
    const copy = structuredClone(evidence); mutate(copy);
    assert.equal(isCompleteSparkResponseCompletion(copy), false);
  }
});

test('内部旗标必须与计数和完成依据一致，不能删限制再伪装显式stop', () => {
  const native = run();
  for (const mutate of [value => { value.flags.usageConsistent = false; },
    value => { value.flags.outputBelowLimit = false; }, value => { value.flags.absentFinishReason = false; },
    value => { value.flags.reasonUnambiguous = false; }, value => { value.reasonCode = 'complete-explicit-stop'; },
    value => { value.basis = 'explicit-stop'; }, value => { value.counts.requestedMaxTokens = null; },
    value => { value.counts.promptTokens = null; }, value => { value.flags.noErrorOrTool = false; }]) {
    const copy = structuredClone(native); mutate(copy);
    assert.equal(isCompleteSparkResponseCompletion(copy), false);
  }
  const explicit = run(frame => { frame.choices[0].finish_reason = 'stop'; delete frame.usage; });
  assert.equal(isCompleteSparkResponseCompletion(explicit), true);
  const changed = structuredClone(explicit); changed.flags.absentFinishReason = true;
  assert.equal(isCompleteSparkResponseCompletion(changed), false);
});

test('稀疏数组、继承字段和getter不能冒充完整原生响应，不运行getter', () => {
  let reads = 0;
  for (const mutate of [frame => { frame.choices = new Array(1); },
    frame => { frame.choices.extra = true; }, frame => { frame.choices[Symbol('extra')] = true; },
    frame => { frame.choices[0].message = Object.create(frame.choices[0].message); },
    frame => { frame.choices[0] = Object.create(frame.choices[0]); },
    frame => { Object.defineProperty(frame, 'code', { get() { reads++; return 0; } }); },
    frame => { Object.defineProperty(frame, 'choices', { get() { reads++; return []; } }); },
    frame => { Object.defineProperty(frame.choices[0], 'finish_reason', { get() { reads++; return 'stop'; } }); },
    frame => { Object.defineProperty(frame.choices[0].message, 'content', { get() { reads++; return '{"issues":[]}'; } }); },
    frame => { Object.defineProperty(frame.usage, 'completion_tokens', { get() { reads++; return 164; } }); }]) {
    assert.equal(run(mutate).complete, false);
  }
  assert.equal(reads, 0);
});

test('任意层明确失败reason不能由choice stop覆盖，拒绝明确refusal和工具形状', () => {
  for (const location of ['frame', 'message']) {
    for (const reason of ['length', 'content_filter', 'tool_calls', 'future-reason']) {
      assert.equal(run(frame => { frame.choices[0].finish_reason = 'stop';
        const target = location === 'frame' ? frame : frame.choices[0].message;
        target.finish_reason = reason;
      }).complete, false);
    }
  }
  for (const field of ['refusal', 'error', 'function_call', 'tool_calls', 'delta']) {
    assert.equal(run(frame => { frame.choices[0].finish_reason = 'stop'; frame.choices[0].message[field] = null; }).complete, false);
  }
});

test('安全快照保留incomplete的诊断，不接受扩展字段、accessor或旧版本', () => {
  const incomplete = run(frame => { frame.choices[0].finish_reason = 'length'; });
  const snapshot = copySparkResponseCompletionEvidence(incomplete);
  assert.deepEqual(snapshot, incomplete); assert.equal(snapshot.complete, false);
  assert.ok(Object.isFrozen(snapshot)); assert.ok(Object.isFrozen(snapshot.flags)); assert.ok(Object.isFrozen(snapshot.counts));
  assert.equal(copySparkResponseCompletionEvidence({ ...incomplete, rawFrame: 'private' }), null);
  assert.equal(copySparkResponseCompletionEvidence({ ...incomplete, version: 'old' }), null);
  let reads = 0;
  const accessor = structuredClone(incomplete);
  Object.defineProperty(accessor.flags, 'httpSuccess', { get() { reads++; return true; } });
  assert.equal(copySparkResponseCompletionEvidence(accessor), null); assert.equal(reads, 0);
  assert.equal(copySparkResponseCompletionEvidence(null), null);
});
