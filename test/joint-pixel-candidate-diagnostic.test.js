import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { prepareJointPixelDiagnostic, runJointPixelDiagnostic, buildDiagnosticOldBlindRequest,
  floatingLidEvidence, main, JOINT_PIXEL_DIAGNOSTIC_LIMITS } from '../scripts/check-joint-pixel-candidate-live.js';
import { FREE_VISUAL_PROVIDER_MODEL } from '../server/images/visual-provider-request.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { reviewPixelGroundedSceneImageSet } from '../server/images/scene-visual-review.js';
import { buildPixelInspectionViews, inspectionViewReceipts } from '../server/images/pixel-inspection-views.js';
import { SINGLE_PHYSICAL_VERSION } from '../server/images/single-pixel-physical.js';
import { SINGLE_OPENING_VERSION } from '../server/images/single-opening-observation.js';
import { VISUAL_TERMINATION_VERSION } from '../server/images/visual-termination.js';

// Real saved input bytes; all provider replies below are LOCAL protocol stubs,
// never actual vision evidence or a finding that a real model detects a lid.
const preparedPromise = prepareJointPixelDiagnostic();
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const API_KEY = 'local-secret-not-a-real-api-key';
const near = () => ({ observed: '左侧瓶盖与瓶口之间有明确间隔，盖片缺少连接或支撑。',
  framing: 'closeup', issues: ['瓶盖悬空，无法确认与容器相连。'], uncertain: false, otherOverlaySeen: false });
const blind = () => ({ images: ['wide', 'detail', 'closeup'].map((framing, index) => ({ index, framing,
  observed: index === 2 ? near().observed : '协议模拟的空间、物体与照明，非真实模型观察。',
  counts: {}, issues: index === 2 ? [...near().issues] : [], uncertain: false, otherOverlaySeen: false })), setIssues: [] });
const joint = () => ({ ...blind(), nearPhysical: { originalIndex: 2, ...near() } });
const window = () => ({ windows: [{ position: '左侧上半部', present: true, visible: '实际可见高窗框与横向百叶帘' }], mirrors: [], uncertain: false });
const envelope = value => ({ id: 'local-response-stub', model: FREE_VISUAL_PROVIDER_MODEL,
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function output(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'joint-pixel-diagnostic-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('joint-pixel-diagnostic-test-'));
    await rm(directory, { recursive: true });
  });
  return directory;
}
const run = async (t, extra = {}) => {
  const prepared = await preparedPromise;
  return runJointPixelDiagnostic({ prepared, approvedPlanSha256: prepared.planSha256,
    apiKey: API_KEY, outputDirectory: await output(t), ...extra });
};

test('默认只读预检0请求，不读密钥、不改预算；四个固定原像素任务与完整证据/源码SHA预登记', async () => {
  const before = await Promise.all(['generation-ledger.json', 'story-memory.json'].map(name => readFile(new URL(`../.cache/${name}`, import.meta.url))));
  const plan = await preparedPromise;
  const result = await main([]);
  assert.equal(result.providerCalls, 0); assert.equal(result.live, false);
  assert.equal(result.planSha256, plan.planSha256);
  assert.equal(plan.manifest.tasks.length, 4);
  assert.deepEqual(plan.manifest.limits, JOINT_PIXEL_DIAGNOSTIC_LIMITS);
  assert.equal(plan.manifest.perRequestMs, 45000); assert.equal(plan.manifest.retryLimit, 0);
  assert.equal(plan.manifest.usesOriginalJobAllowance, false);
  assert.equal(plan.manifest.builderProvenance.finalSourceComparison, 'NOT_TESTED');
  for (const task of plan.tasks) {
    assert.equal(task.request.model, FREE_VISUAL_PROVIDER_MODEL);
    assert.doesNotMatch(JSON.stringify(task.request), /C-770|漂浮瓶盖|已知浮盖|窗正例|唯一场景材料|最终稿全文/u);
  }
  assert.equal(sha(plan.buffers[2]), plan.manifest.truths.floatingLid.assetHash);
  assert.equal(sha(plan.window), plan.manifest.windowControlHash);
  assert.ok(plan.manifest.sourceFiles['test/fixtures/near-geometry-original-v1.json']);
  assert.ok(plan.manifest.sourceFiles['test/fixtures/window-presence-original-v1.json']);
  assert.equal(plan.manifest.inspectionViews.length, 2);
  assert.ok(plan.manifest.inspectionViews.every(view => view.originalIndex === 2 && view.inspectionOnly));
  const count = task => task.request.messages[1].content.filter(part => part.type === 'image_url').length;
  assert.deepEqual(plan.tasks.map(count), [3, 3, 5, 1]);
  const after = await Promise.all(['generation-ledger.json', 'story-memory.json'].map(name => readFile(new URL(`../.cache/${name}`, import.meta.url))));
  assert.deepEqual(before.map(sha), after.map(sha));
});

test('旧私有三图首轮保持封存请求，实际生产首轮仅增加水线机位观察', async () => {
  const prepared = await preparedPromise; const bodies = [];
  const archived = JSON.parse(await readFile(new URL(
    '../artifacts/image-validation/joint-blind-physical-ab-v1-20261109/02-old-three-blind-request.json', import.meta.url), 'utf8'));
  // Fixed requestHash from the closed experiment's preregistration. Do not
  // rewrite the comparator to follow a later production prompt.
  assert.equal(sha(JSON.stringify(archived)), '9965cc8b8cc6032bcba3d59c4d244115cc18f440b883e0ac6c6ea53ce7672cce');
  assert.deepEqual(buildDiagnosticOldBlindRequest(prepared.buffers, prepared.joint.binding.generationLabels), archived);
  const expectedCurrent = structuredClone(archived);
  const instruction = expectedCurrent.messages[1].content.at(-1);
  const anchor = '不按常见房间配置补全。';
  const addition = '有水域时写实际机位在水上、水下或跨水线。';
  assert.equal(instruction.text.split(anchor).length, 2);
  assert.ok(!instruction.text.includes(addition));
  instruction.text = instruction.text.replace(anchor, anchor + addition);
  const priorKey = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = API_KEY;
  try {
    const termination = () => ({ version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true });
    const store = { read: async () => null, record: async () => {} };
    const physicalObserver = { localOnly: true, observe: async buffer => ({ version: SINGLE_PHYSICAL_VERSION,
      model: FREE_VISUAL_PROVIDER_MODEL, termination: termination(), assetHash: sha(buffer),
      inspectionViews: inspectionViewReceipts(await buildPixelInspectionViews([buffer])),
      observed: '洗手台近景，局部像素协议模拟而非实际画面批准。', framing: 'closeup',
      issues: [], uncertain: false, valid: true, otherOverlaySeen: false }) };
    const openingObserver = { localOnly: true, observe: async buffer => ({ version: SINGLE_OPENING_VERSION,
      model: FREE_VISUAL_PROVIDER_MODEL, termination: termination(), assetHash: sha(buffer),
      windows: [], mirrors: [], uncertain: false, grantsQualityApproval: false }) };
    await withGenerationBudget(new GenerationBudget(), () => reviewPixelGroundedSceneImageSet(prepared.buffers, {
      evidence: '卫生间有洗手台、浴缸、白色瓷砖，白光。', finalText: '原地观察洗手台和白色瓷砖。',
      generationLabels: prepared.joint.binding.generationLabels, observationStore: store,
      amendmentStore: { read: async () => [] }, physicalObserver, openingObserver,
      cooldown: { ready: async () => {}, defer: () => 0 },
      fetchImpl: async (_, options) => {
        bodies.push(JSON.parse(options.body));
        assert.equal(bodies.length, 1, 'one negative blind reply ends this local capture before source comparison');
        return response(envelope(blind()));
      },
    }));
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0], expectedCurrent);
  } finally { if (priorKey === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = priorKey; }
});

test('浮盖只提供具体物件与断接候选，人物/水印/泛畸变/否定悬空不算检出成功', () => {
  for (const observed of ['有人物，背景水印很明显。', '某种器具畸变，整体不合格。',
    '没有发现瓶盖悬空。', '瓶盖与容器顶部连接正常，无悬空。',
    '泵头悬空，瓶盖与瓶口正常连接。', '人物缺少支撑，瓶盖可见。']) {
    assert.deepEqual(floatingLidEvidence({ observed, issues: [] }).candidates, []);
  }
  const value = floatingLidEvidence(near());
  assert.ok(value.candidates.length); assert.equal(value.automaticPass, false); assert.equal(value.grantsQualityApproval, false);
  assert.equal(value.rootDecision, 'pending-independent-reading');
});

test('四次stub请求各一次、真实fetch尝试计账、完整原答复绑定且无密钥，两个joint判断仍同父', async t => {
  const directory = await output(t); const prepared = await preparedPromise;
  const replies = [envelope(near()), envelope(blind()), envelope(joint()), envelope(window())];
  let calls = 0;
  const result = await run(t, { outputDirectory: directory, fetchImpl: async (url, options) => {
    assert.equal(url, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    assert.equal(options.headers.Authorization, `Bearer ${API_KEY}`);
    assert.equal(JSON.parse(options.body).model, FREE_VISUAL_PROVIDER_MODEL);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'error', 'no implicit second HTTP from automatic redirects');
    return response(replies[calls++]);
  } });
  assert.equal(calls, 4); assert.equal(result.fetchInvocations, 4); assert.equal(result.budget.used.visionHttp, 4);
  assert.equal(result.status, 'completed-awaiting-root-comparison'); assert.equal(result.grantsQualityApproval, false);
  assert.equal(result.productionThreeStageDeliveryTested, false);
  assert.equal(result.originalEvidenceUnchanged, true);
  assert.equal(result.observations[2].result.floatingLid.independentJudgments, false);
  for (const [index, task] of prepared.tasks.entries()) {
    const raw = await readFile(path.join(directory, `${task.stage}-provider-raw.txt`), 'utf8');
    assert.equal(raw, JSON.stringify(replies[index]));
    assert.equal(result.observations[index].rawSha256, sha(raw));
    const charge = JSON.parse(await readFile(path.join(directory, `${task.stage}-charge.json`), 'utf8'));
    assert.equal(charge.used.visionHttp, index + 1);
  }
  for (const name of await readdir(directory)) assert.ok(!(await readFile(path.join(directory, name), 'utf8')).includes(API_KEY), name);
});

test('wx一次性闭账不可重入，不重试503、不取下一槽或补第五次', async t => {
  const directory = await output(t); let calls = 0;
  const options = { outputDirectory: directory, fetchImpl: async () => { calls++; return response({ error: { code: '503' } }, 503); } };
  const result = await run(t, options);
  assert.equal(calls, 1); assert.equal(result.budget.used.visionHttp, 1); assert.equal(result.status, 'stopped-no-retry');
  assert.equal(result.observations.length, 1); assert.equal(result.observations[0].rawComplete, true);
  const once = await readFile(path.join(directory, 'once.json'));
  await assert.rejects(run(t, options), { code: 'EEXIST' });
  assert.equal(calls, 1); assert.deepEqual(await readFile(path.join(directory, 'once.json')), once);
  assert.equal((await readdir(directory)).some(name => name.startsWith('02-')), false);
});

test('200的服务错误也停止；回显密钥只保脱敏证据并明确不完整，不把它当模型结论', async t => {
  for (const raw of [{ error: { code: 'quota_exhausted' } }, { error: { detail: API_KEY } }]) {
    const directory = await output(t); let calls = 0;
    const result = await run(t, { outputDirectory: directory, fetchImpl: async () => { calls++; return response(raw); } });
    assert.equal(calls, 1); assert.equal(result.status, 'stopped-no-retry');
    if (JSON.stringify(raw).includes(API_KEY)) {
      assert.equal(result.observations[0].rawComplete, false); assert.equal(result.observations[0].credentialEchoRedacted, true);
    }
    for (const name of await readdir(directory)) assert.ok(!(await readFile(path.join(directory, name), 'utf8')).includes(API_KEY));
  }
});

test('截止从once开始不刷新，真实已用HTTP保留；预取消与错误SHA/模型/旧truth无请求', async t => {
  let clock = 1000; let calls = 0;
  const result = await run(t, { now: () => clock, fetchImpl: async () => { calls++; clock += 420001; return response(envelope(near())); } });
  assert.equal(calls, 1); assert.equal(result.status, 'stopped-no-retry');
  assert.equal(result.error.code, 'DIAGNOSTIC_DEADLINE'); assert.equal(result.budget.used.visionHttp, 1);
  const prepared = await preparedPromise;
  const forbidden = async () => assert.fail('must reject before HTTP');
  await assert.rejects(run(t, { approvedPlanSha256: '0'.repeat(64), fetchImpl: forbidden }), { code: 'DIAGNOSTIC_PLAN_NOT_APPROVED' });
  const changed = { ...prepared, tasks: structuredClone(prepared.tasks) }; changed.tasks[1].request.model = 'another-model';
  await assert.rejects(run(t, { prepared: changed, fetchImpl: forbidden }), { code: 'DIAGNOSTIC_REQUEST_CHANGED' });
  const controller = new AbortController(); controller.abort(new Error('local abort'));
  await assert.rejects(run(t, { signal: controller.signal, fetchImpl: forbidden }), /local abort/u);
  await assert.rejects(prepareJointPixelDiagnostic({ readFileImpl: async filename => {
    const original = await readFile(filename);
    return filename.endsWith('near-geometry-original-v1.img') ? Buffer.concat([original, Buffer.from('wrong')]) : original;
  } }), { code: 'DIAGNOSTIC_NEAR_TRUTH_MISMATCH' });
});

test('非stop/未知joint字段只记录不完整，不重试/清否定/批准；所有固定槽最多一次', async t => {
  let calls = 0; const bad = envelope(joint());
  const value = joint(); value.hiddenNegative = '未处理的额外具体问题'; bad.choices[0].message.content = JSON.stringify(value);
  const first = envelope(near()); first.choices[0].finish_reason = 'length';
  const replies = [first, envelope(blind()), bad, envelope(window())];
  const result = await run(t, { fetchImpl: async () => response(replies[calls++]) });
  assert.equal(calls, 4); assert.equal(result.status, 'inconclusive-protocol');
  assert.equal(result.observations[0].protocolCompleted, false);
  assert.equal(result.observations[2].protocolCompleted, false);
  assert.ok(result.observations[2].result.parsed.protocolHolds.some(value => value.includes('unknown')));
  assert.equal(result.grantsQualityApproval, false);
});

test('末次请求也受同一总截止约束，迟到原答复保留且不能报完成', async t => {
  let clock = 1000; let calls = 0;
  const replies = [envelope(near()), envelope(blind()), envelope(joint()), envelope(window())];
  const result = await run(t, { now: () => clock, fetchImpl: async () => {
    const reply = replies[calls++];
    if (calls === 4) clock += JOINT_PIXEL_DIAGNOSTIC_LIMITS.totalMs + 1;
    return response(reply);
  } });
  assert.equal(calls, 4); assert.equal(result.budget.used.visionHttp, 4);
  assert.equal(result.observations.length, 4); assert.equal(result.observations[3].rawComplete, true);
  assert.equal(result.status, 'stopped-no-retry'); assert.equal(result.error.code, 'DIAGNOSTIC_DEADLINE');
});

test('fetch或读取答复抛错也逐阶段计账、保留失败终态且不重试，不落盘错误消息内密钥', async t => {
  for (const phase of ['fetch', 'body']) {
    const directory = await output(t); let calls = 0;
    const result = await run(t, { outputDirectory: directory, fetchImpl: async () => {
      calls++;
      if (phase === 'fetch') throw new Error(API_KEY);
      return { ok: true, status: 200, text: async () => { throw new Error(API_KEY); } };
    } });
    assert.equal(calls, 1); assert.equal(result.status, 'stopped-no-retry');
    assert.equal(result.fetchInvocations, 1); assert.equal(result.budget.used.visionHttp, 1);
    assert.equal(result.budget.requests.length, 1); assert.equal(result.budget.requests[0].status, phase === 'fetch' ? 0 : 200);
    assert.equal(result.observations.length, 1); assert.equal(result.observations[0].stage, '01-old-single-near');
    assert.equal(result.observations[0].rawComplete, false); assert.equal(result.observations[0].protocolCompleted, false);
    assert.ok((await readdir(directory)).includes('01-old-single-near-failure.json'));
    for (const name of await readdir(directory)) assert.ok(!(await readFile(path.join(directory, name), 'utf8')).includes(API_KEY));
  }
});

test('验签后的调用方可变对象不能异步替换后续模型或原请求', async t => {
  const prepared = await preparedPromise;
  const mutable = { ...prepared, tasks: structuredClone(prepared.tasks) };
  const replies = [envelope(near()), envelope(blind()), envelope(joint()), envelope(window())];
  const models = []; let calls = 0;
  const result = await run(t, { prepared: mutable, fetchImpl: async (_, options) => {
    models.push(JSON.parse(options.body).model);
    mutable.tasks[1].request.model = 'forbidden-paid-model';
    return response(replies[calls++]);
  } });
  assert.deepEqual(models, Array(4).fill(FREE_VISUAL_PROVIDER_MODEL));
  assert.equal(result.originalEvidenceUnchanged, true); assert.equal(result.status, 'completed-awaiting-root-comparison');
});

test('provider外层重复结束键同样不能覆盖length伪装完整stop', async t => {
  const replies = [envelope(near()), envelope(blind()), envelope(joint()), envelope(window())]; let calls = 0;
  const result = await run(t, { fetchImpl: async () => {
    const raw = JSON.stringify(replies[calls++]);
    return new Response(calls === 1 ? raw.replace('"finish_reason":"stop"', '"finish_reason":"length","finish_reason":"stop"') : raw,
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  } });
  assert.equal(calls, 4); assert.equal(result.status, 'inconclusive-protocol');
  assert.equal(result.observations[0].protocolCompleted, false);
  assert.equal(result.observations[0].error.code, 'DIAGNOSTIC_PROVIDER_DUPLICATE_JSON_KEYS');
});

test('JSON转义的密钥回显也停止并脱敏，不让解析结果将密钥重新落盘', async t => {
  const directory = await output(t); let calls = 0;
  const value = near(); value.observed = API_KEY;
  const raw = JSON.stringify(envelope(value)).replace(API_KEY, '\\u006cocal-secret-not-a-real-api-key');
  assert.equal(raw.includes(API_KEY), false);
  const result = await run(t, { outputDirectory: directory, fetchImpl: async () => {
    calls++; return new Response(raw, { status: 200 });
  } });
  assert.equal(calls, 1); assert.equal(result.status, 'stopped-no-retry');
  assert.equal(result.error.code, 'DIAGNOSTIC_CREDENTIAL_ECHO');
  assert.equal(result.observations[0].rawComplete, false); assert.equal(result.observations[0].credentialEchoRedacted, true);
  for (const name of await readdir(directory)) {
    const saved = await readFile(path.join(directory, name), 'utf8');
    assert.equal(saved.includes(API_KEY), false); assert.equal(saved.includes('\\u006cocal-secret-not-a-real-api-key'), false);
  }
});

test('CLI不允许任意模型、job、换图、次数或缺省live批准，不靠改名抽样', async () => {
  for (const argv of [['--live'], ['--model=paid'], ['--live', '--plan-sha=bad'],
    ['--live', '--plan-sha=' + 'a'.repeat(64), '--retry'], ['--job=anything']]) {
    await assert.rejects(main(argv), { code: 'DIAGNOSTIC_EXACT_ARGUMENTS_REQUIRED' });
  }
});
