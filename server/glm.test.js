import assert from 'node:assert/strict';
import test from 'node:test';

import { parseJsonContent, buildHttpPayload, isRetryableSparkError, sparkResponseMetrics, completeJson, completeText } from './glm.js';
import { GenerationBudget, WEB_ADAPTIVE_REVIEW_LIMITS, WEB_BEST_DRAFT_LIMITS, withGenerationBudget } from './generation-budget.js';

test('长度诊断只保留结束原因及用量，不记录服务凭据和原始响应', () => {
  assert.deepEqual(sparkResponseMetrics({ choices: [{ finish_reason: 'stop', message: { content: '隐私' } }], usage: { completion_tokens: 780, prompt_tokens: 620 }, secret: '不要输出' }, '三字文'),
    { finishReason: 'stop', promptTokens: 620, completionTokens: 780, returnedHan: 3 });
  assert.equal(sparkResponseMetrics({ choices: [{ finish_reason: 'length' }] }).finishReason, 'length');
  assert.equal(sparkResponseMetrics({ choices: [{ finish_reason: '不可信文本' }] }).finishReason, 'unknown');
});

test('短稿诊断记录实际输出上限，缺少停止原因不能假定被截断', () => {
  const metrics = sparkResponseMetrics({ choices: [{}], usage: { completion_tokens: 530 },
    authorization: 'do-not-log', sid: 'do-not-log' }, '自然结束的短稿', { maxTokens: 4200 });
  assert.equal(metrics.finishReason, 'unknown');
  assert.equal(metrics.requestedMaxTokens, 4200);
  assert.equal(metrics.tokenLimitReached, false);
  assert.equal(JSON.stringify(metrics).includes('do-not-log'), false);
  assert.equal(sparkResponseMetrics({ choices: [{ finish_reason: 'length' }] }, '', { maxTokens: 2200 }).tokenLimitReached, true);
  assert.equal(sparkResponseMetrics({ choices: [{}] }, '', { maxTokens: 2200 }).tokenLimitReached, null);
  assert.equal(sparkResponseMetrics({ usage: { completion_tokens: 2200 } }, '', { maxTokens: 2200 }).tokenLimitReached, true);
});

test('真实HTTP边界按官方非流式schema附原生完成证据，unknown不改stop且不泄露frame', async t => {
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX'];
  const old = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-test-private-password'; process.env.SPARK_RETRY_MAX = '0';
  t.after(() => names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; }));
  let metadata; let evidence; let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests++;
    assert.equal(url, 'https://spark-api-open.xf-yun.com/v1/chat/completions');
    const payload = JSON.parse(options.body);
    assert.equal(payload.stream, false); assert.equal(payload.model, '4.0Ultra'); assert.equal(payload.max_tokens, 3000);
    return new Response(JSON.stringify({ code: 0, message: 'Success', sid: 'private-provider-sid',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"issues":[]}' } }],
      usage: { prompt_tokens: 112, completion_tokens: 164, total_tokens: 276 } }));
  });
  const value = await completeJson({ system: 'offline', user: 'offline', maxTokens: 3000,
    onResponseMetadata: metrics => { metadata = metrics; }, onResponseEvidence: item => { evidence = item; } });
  assert.deepEqual(value, { issues: [] }); assert.equal(requests, 1);
  assert.equal(metadata.finishReason, 'unknown'); assert.equal(metadata.completionEvidence.complete, true);
  assert.equal(metadata.completionEvidence.basis, 'official-native-nonstream');
  assert.equal(metadata.completionEvidence.counts.requestedMaxTokens, 3000);
  assert.equal(evidence.content, '{"issues":[]}');
  assert.deepEqual(evidence.metrics, metadata);
  assert.doesNotMatch(JSON.stringify(metadata), /private-|Authorization|headers|sid|\{"issues"/u);
});

test('实际限制先clamp再绑定；普通schema缺usage或明确length不能靠unknown原生补通过', async t => {
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX'];
  const old = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-only'; process.env.SPARK_RETRY_MAX = '0';
  t.after(() => names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; }));
  let frame = { code: 0, message: 'Success', choices: [{ index: 0, message: { role: 'assistant', content: '{"issues":[]}' } }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(frame)));
  const invoke = async () => { let metadata;
    await completeJson({ system: 'offline', user: 'offline', maxTokens: 1, onResponseMetadata: value => { metadata = value; } });
    return metadata;
  };
  const valid = await invoke();
  assert.equal(valid.requestedMaxTokens, 64); assert.equal(valid.completionEvidence.counts.requestedMaxTokens, 64);
  assert.equal(valid.completionEvidence.complete, true);
  delete frame.usage;
  assert.equal((await invoke()).completionEvidence.complete, false);
  frame.choices[0].finish_reason = 'length';
  assert.equal((await invoke()).completionEvidence.complete, false);
});

test('实际HTTP虽有合法JSON也不能给混入delta/tool/未知reason的答复发完成证明', async t => {
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX'];
  const old = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-only'; process.env.SPARK_RETRY_MAX = '0';
  t.after(() => names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; }));
  const make = () => ({ code: 0, message: 'Success', choices: [{ index: 0,
    message: { role: 'assistant', content: '{"issues":[]}' } }],
    usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } });
  let frame = make(); let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; return new Response(JSON.stringify(frame)); });
  const variants = [value => { value.choices[0].finish_reason = 'future-reason'; },
    value => { value.choices[0].finish_reason = 'stop'; value.choices[0].delta = {}; },
    value => { value.choices[0].finish_reason = 'stop'; value.choices[0].message.tool_calls = []; },
    value => { value.choices[0].finish_reason = 'stop'; value.finish_reason = 'length'; },
    value => { value.choices[0].message.role = 'user'; }, value => { delete value.choices[0].index; }];
  for (const mutate of variants) {
    frame = make(); mutate(frame); let metadata; let privateEvidence;
    assert.deepEqual(await completeJson({ system: 'offline', user: 'offline', maxTokens: 3000,
      onResponseMetadata: value => { metadata = value; }, onResponseEvidence: value => { privateEvidence = value; } }), { issues: [] });
    assert.equal(metadata.completionEvidence.complete, false);
    assert.deepEqual(privateEvidence.metrics, metadata);
    assert.equal(privateEvidence.content, '{"issues":[]}');
  }
  assert.equal(requests, variants.length);
});

test('只修复完整段落数组最后一个错误的中文闭引号，不猜测缺失正文', () => {
  assert.deepEqual(parseJsonContent('{"paragraphs":["第一段。","第二段——”]}'), { paragraphs: ['第一段。', '第二段——'] });
  assert.throws(() => parseJsonContent('{"paragraphs":["第一段。","第二段——”]'), /non-JSON content/u);
  assert.deepEqual(parseJsonContent('{"paragraphs":["他说“再见”，门关了。"]}'), { paragraphs: ['他说“再见”，门关了。'] });
});

test('认证失败的 HTML 响应不重试，临时网络和服务器故障允许同模型重试', () => {
  assert.equal(isRetryableSparkError(new Error('Spark Ultra returned non-JSON response status=401.')), false);
  assert.equal(isRetryableSparkError(new Error('Spark Ultra returned non-JSON response status=403.')), false);
  assert.equal(isRetryableSparkError(new Error('Spark Ultra returned non-JSON response status=502.')), true);
  assert.equal(isRetryableSparkError(new Error('Spark Ultra error status=429')), true);
  assert.equal(isRetryableSparkError(new Error('fetch failed', { cause: { code: 'ECONNRESET' } })), true);
  assert.equal(isRetryableSparkError(new Error('unexpected local error')), false);
});

test('新六次规则的修稿保留一次真实HTTP给终审，旧账仍按原重试规则', async t => {
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX', 'SPARK_RETRY_BASE_MS'];
  const old = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-only';
  process.env.SPARK_RETRY_MAX = '1'; process.env.SPARK_RETRY_BASE_MS = '100';
  t.after(() => names.forEach((name, index) => { if (old[index] === undefined) delete process.env[name]; else process.env[name] = old[index]; }));
  const task = { system: 'offline', user: 'edit', reserveFinalReviewHttp: true };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const user = JSON.parse(options.body).messages.at(-1).content;
    requests.push(user);
    if (requests.length === 1) return new Response('simulated offline gateway', { status: 502 });
    return new Response(JSON.stringify({ code: 0, choices: [{ message: { content: '{"issues":[]}' } }] }));
  });
  for (const write of [completeText, completeJson]) {
    requests.length = 0;
    const budget = new GenerationBudget({ limits: WEB_BEST_DRAFT_LIMITS });
    for (let n = 0; n < 4; n++) budget.take('textHttp');
    await withGenerationBudget(budget, async () => {
      await assert.rejects(write(task), /status=502/u);
      assert.equal(budget.used.textHttp, 5);
      await assert.rejects(write(task), { budgetKind: 'textHttp_reserved_for_final_review' });
      assert.equal(budget.used.textCalls, 1);
      assert.deepEqual(await completeJson({ ...task, user: 'audit', reserveFinalReviewHttp: false }), { issues: [] });
    });
    assert.deepEqual(requests, ['edit', 'audit']);
    assert.equal(budget.used.textHttp, 6);
  }
  requests.length = 0;
  const prior = new GenerationBudget({ limits: WEB_ADAPTIVE_REVIEW_LIMITS });
  for (let n = 0; n < prior.limits.textHttp - 2; n++) prior.take('textHttp');
  assert.equal(await withGenerationBudget(prior, () => completeText(task)), '{"issues":[]}');
  assert.deepEqual(requests, ['edit', 'edit']);
  assert.equal(prior.used.textHttp, prior.limits.textHttp);
});

test('Spark请求显式关闭模型自行检索，JSON与纯文本调用保持各自格式', () => {
  const args = { model: '4.0Ultra', system: '返回JSON', user: '材料', maxTokens: 3600, temperature: 0.55 };
  const json = buildHttpPayload({ ...args, parseJson: true });
  assert.deepEqual(json.tools, [{ type: 'web_search', web_search: { enable: false } }]);
  assert.deepEqual(json.response_format, { type: 'json_object' });
  assert.equal(json.model, '4.0Ultra');
  assert.equal(json.max_tokens, 3600);
  assert.equal(buildHttpPayload(args).response_format, undefined);
  assert.equal(buildHttpPayload(args).frequency_penalty, undefined);
  assert.equal(buildHttpPayload({ ...args, frequencyPenalty: 0.25 }).frequency_penalty, 0.25);
  assert.equal(buildHttpPayload({ ...args, frequencyPenalty: 9 }).frequency_penalty, 1);
  assert.equal(buildHttpPayload({ ...args, frequencyPenalty: -2 }).frequency_penalty, 0);
});

test('repairs raw paragraph breaks inside otherwise valid model JSON', () => {
  const raw = `{"narrative":"第一段。

第二段。","situation":"第一句。第二句。第三句。"}`;
  const parsed = parseJsonContent(raw, 'test');

  assert.equal(parsed.narrative, '第一段。\n\n第二段。');
  assert.equal(parsed.situation, '第一句。第二句。第三句。');
});

test('keeps already valid escaped JSON unchanged', () => {
  const parsed = parseJsonContent('{"narrative":"第一段。\\n\\n第二段。","situation":"三句摘要。"}', 'test');
  assert.equal(parsed.narrative, '第一段。\n\n第二段。');
});

test('repairs Spark backslash followed by raw paragraph breaks', () => {
  const raw = `{
    "narrative": "第一段。\\

第二段。",
    "situation": "第一句。第二句。第三句。"
  }`;
  const parsed = parseJsonContent(raw, 'test');

  assert.equal(parsed.narrative, '第一段。\n\n第二段。');
  assert.equal(parsed.situation, '第一句。第二句。第三句。');
});

test('strict parse fails时只按完整字段边界恢复 narrative 和 situation', () => {
  const raw = `模型说明：{
    "narrative": "我看见墙上写着未经转义的"旧字"，但门仍然关闭。",
    "situation": "铁门没有开启。冷风仍在流动。当前位置没有改变。"
  }`;
  const parsed = parseJsonContent(raw, 'test');

  assert.match(parsed.narrative, /"旧字"/u);
  assert.match(parsed.situation, /铁门没有开启/u);
});

test('七段正文和摘要完整时，容忍 Spark 在对象尾部多输出逗号与引号', () => {
  const raw = '{"paragraphs":["第一段。","第二段。"],"situation":"第一句。第二句。第三句。"},"}';
  const parsed = parseJsonContent(raw, 'test');
  assert.deepEqual(parsed.paragraphs, ['第一段。', '第二段。']);
  assert.equal(parsed.situation, '第一句。第二句。第三句。');
});

test('段落内未转义的直引号不导致完整正文报废', () => {
  const raw = '{"paragraphs":["第一段有"旧字"。","第二段仍完整。"],"situation":"第一句。第二句。第三句。"}';
  const parsed = parseJsonContent(raw, 'test');
  assert.deepEqual(parsed.paragraphs, ['第一段有"旧字"。', '第二段仍完整。']);
  assert.equal(parsed.situation, '第一句。第二句。第三句。');
});

test('段落数组被截断时拒绝猜测，只有摘要截断时保住完整正文', () => {
  assert.throws(() => parseJsonContent('{"paragraphs":["第一段。","第二段', 'test'), /non-JSON content/u);
  assert.deepEqual(parseJsonContent('{"paragraphs":["第一段。","第二段。"],"situation":"摘要未闭合', 'test'), {
    paragraphs: ['第一段。', '第二段。'],
  });
});
