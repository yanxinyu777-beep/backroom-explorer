import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { parseSourceItineraryVisualReview, reviewSourceItineraryImageSet,
  SOURCE_ITINERARY_REVIEW_VERSION, VISUAL_REVIEW_MODEL } from './scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { buildCurrentSceneFinalText, currentSceneTextDigest, buildImageSemanticContract } from './semantic-gate.js';
import { sceneTextFingerprint } from '../../src/content-contract.js';
import { createProviderCooldown } from './provider-cooldown.js';

// Protocol fixtures only. These bytes and verdicts are not real photographs
// or a literature/scene acceptance result; no real provider HTTP is made.
function plan(tag = 'fixture') {
  const texts = ['白瓷砖房间内有一根柱子。', '转过来是曲墙，一株盆栽在栏杆边。', '我到了连续圆拱下，左侧是台阶。'];
  return { mode: 'source-itinerary', status: 'pending-pixel-semantic-review', sceneQualified: false,
    routeDigest: crypto.createHash('sha256').update(tag).digest('hex'), finalTextDigest: 'a'.repeat(24),
    groups: texts.map((text, index) => ({ nodeId: `fixture-${index}`, slots: [index],
      evidenceText: text, narrativeText: text, localFacts: [{ id: `fact-${index}`, text }], coreFactIds: [`fact-${index}`] })),
    continuity: { policy: 'ordered-permitted-itinerary', distinctNodeGeometryMayDiffer: true,
      transitions: [{ fromNodeId: 'fixture-0', toNodeId: 'fixture-1', authority: 'program-selected-compatible-layout' },
        { fromNodeId: 'fixture-1', toNodeId: 'fixture-2', authority: 'program-selected-compatible-layout' }] } };
}
function verdict(reviewPlan = plan()) {
  return { images: reviewPlan.groups.map((group, index) => ({ index, observed: group.evidenceText,
    counts: Object.fromEntries(Object.keys(index === 1 ? { 盆栽: 1 } : {}).map((name) => [name, 1])),
    issues: [], uncertain: false,
    checks: { personAbsent: true, watermarkAbsent: true, readableTextAbsent: true, nodeMatch: true, uncertain: false },
    factChecks: group.coreFactIds.map((factId) => ({ factId, observed: group.evidenceText, matched: true, uncertain: false })),
  })), setIssues: [], routeCheck: { nodeOrder: reviewPlan.groups.map((group) => group.nodeId),
    completedTransitions: reviewPlan.continuity.transitions.map((edge) => ({ ...edge, completed: true, uncertain: false })),
    uncertain: false, issues: [] } };
}

test('兼容摘要和浏览器指纹共用同一最终正文状态拼接，不只绑定图片提示', () => {
  const scene = { narrative: '<p>我站在柱子旁。</p>\n\n然后走到拱门。', situation: '到了拱门。', statusText: '还活着。', changed: ['还活着。', '路径已经改变。'] };
  const canonical = buildCurrentSceneFinalText(scene);
  assert.equal(canonical, '我站在柱子旁。 然后走到拱门。；到了拱门。；还活着。；路径已经改变。');
  assert.equal(currentSceneTextDigest(scene), buildImageSemanticContract(scene).finalTextDigest);
  assert.equal(sceneTextFingerprint(scene), sceneTextFingerprint({ narrative: canonical }));
});

test('三个不同已发生节点可有不同几何，每图仍要各自核心像素和整路线证据', () => {
  const fixture = plan(); const result = parseSourceItineraryVisualReview(JSON.stringify(verdict(fixture)), fixture);
  assert.equal(result.valid, true); assert.equal(result.mode, 'source-itinerary');
  assert.equal(result.version, SOURCE_ITINERARY_REVIEW_VERSION);
  assert.equal(result.model, VISUAL_REVIEW_MODEL);
  const omitted = verdict(fixture); omitted.images[1].factChecks = [];
  assert.throws(() => parseSourceItineraryVisualReview(JSON.stringify(omitted), fixture), { code: 'IMAGE_REVIEW_INVALID' });
});

test('别的节点有盆栽不能放行起点的额外盆栽，不能合并三处材料', () => {
  const fixture = plan(); const result = verdict(fixture);
  result.images[0].observed = '白瓷砖房间，柱子边有盆栽。';
  const parsed = parseSourceItineraryVisualReview(JSON.stringify(result), fixture);
  assert.equal(parsed.valid, false);
  assert.ok(parsed.images[0].issues.some((issue) => /植物或盆栽/u.test(issue)));
  assert.equal(parsed.images[1].issues.length, 0);
});

test('空issues/乐观checks不能覆盖实际人物和水印，核心取证不确定也失败', () => {
  const fixture = plan();
  for (const edit of [
    (result) => { result.images[0].observed = '柱子旁有一个人影。'; },
    (result) => { result.images[2].observed = '圆拱下有台阶，右下角有水印。'; },
    (result) => { result.images[1].checks.nodeMatch = false; },
    (result) => { result.images[1].checks.uncertain = true; },
    (result) => { result.images[0].factChecks[0].observed = '无法确认柱体。'; },
    (result) => { result.images[0].factChecks[0].matched = false; },
  ]) {
    const result = verdict(fixture); edit(result);
    assert.equal(parseSourceItineraryVisualReview(JSON.stringify(result), fixture).valid, false);
  }
});

test('每个节点数量独立，其他节点多椅子不能覆盖当前的一把上限', () => {
  const fixture = plan(); fixture.groups[0].evidenceText = '房间内只有一把椅子。';
  fixture.groups[1].evidenceText = '走廊里有三把椅子。';
  const result = verdict(fixture); result.images[0].counts = { 椅子: 2 }; result.images[1].counts = { 椅子: 3 };
  const parsed = parseSourceItineraryVisualReview(JSON.stringify(result), fixture);
  assert.equal(parsed.valid, false);
  assert.ok(parsed.images[0].issues.some((issue) => /可见2件.*最多1件/u.test(issue)));
  assert.equal(parsed.images[1].issues.length, 0);
});

test('到达未来时态、倒序和整段关系不确定拒绝整组，不因单图通过而漏掉路线', () => {
  const fixture = plan();
  for (const edit of [
    (result) => { result.routeCheck.nodeOrder.reverse(); },
    (result) => { result.routeCheck.completedTransitions[0].completed = false; },
    (result) => { result.routeCheck.completedTransitions[1].uncertain = true; },
    (result) => { result.routeCheck.uncertain = true; },
    (result) => { result.routeCheck.issues = ['终点只是计划，不是已经到达']; },
  ]) {
    const result = verdict(fixture); edit(result);
    assert.equal(parseSourceItineraryVisualReview(JSON.stringify(result), fixture).valid, false);
  }
  const missing = verdict(fixture); delete missing.routeCheck;
  assert.throws(() => parseSourceItineraryVisualReview(JSON.stringify(missing), fixture), { code: 'IMAGE_REVIEW_INVALID' });
});

test('三节点一次免费审查请求，共用原动作预算，重绑最终稿后不复用旧视觉证书', async () => {
  const previous = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const fixture = plan('request-cache-fixture'); const budget = new GenerationBudget(); const bodies = [];
    const options = { reviewPlan: fixture, finalText: '协议夹具：先看到柱子，再到曲墙，最后到圆拱。',
      fetchImpl: async (_, request) => {
        bodies.push(JSON.parse(request.body));
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(verdict(fixture)) }, finish_reason: 'stop' }] }) };
      } };
    const buffers = ['start', 'middle', 'end'].map((value) => Buffer.from(`fixture-${value}`));
    const result = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet(buffers, options));
    assert.equal(result.valid, true); assert.equal(budget.used.visionHttp, 1);
    assert.equal(bodies[0].messages[1].content.filter((part) => part.type === 'image_url').length, 3);
    assert.match(bodies[0].messages[1].content[0].text, /只用本节点材料/);
    assert.match(bodies[0].messages[1].content.at(-1).text, /不是同一小房间/);
    await withGenerationBudget(budget, () => reviewSourceItineraryImageSet(buffers, options));
    assert.equal(bodies.length, 1);
    await withGenerationBudget(budget, () => reviewSourceItineraryImageSet(buffers, { ...options,
      finalText: `${options.finalText}最终稿有新的心理变化。` }));
    assert.equal(bodies.length, 2); assert.equal(budget.used.visionHttp, 2);
  } finally { if (previous === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previous; }
});

test('行程审查只有一次协议修正机会，耗尽预算后绝不多发相同请求', async () => {
  const previous = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const budget = new GenerationBudget(); const fixture = plan('one-format-repair-fixture'); let calls = 0;
    const result = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet([0, 1, 2].map((value) => Buffer.from(`repair-${value}`)), {
      reviewPlan: fixture, finalText: '修格式夹具正文', fetchImpl: async () => {
        calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: calls === 1 ? '{}' : JSON.stringify(verdict(fixture)) }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(result.valid, true); assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
    const exhausted = new GenerationBudget(); exhausted.used.visionHttp = 3; let more = 0;
    await assert.rejects(withGenerationBudget(exhausted, () => reviewSourceItineraryImageSet([0, 1, 2].map((value) => Buffer.from(`exhausted-${value}`)), {
      reviewPlan: plan('exhausted-review'), finalText: '只有一次剩余额度夹具', fetchImpl: async () => {
        more++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }) };
      },
    })), { code: 'IMAGE_REVIEW_INVALID', formatAttempts: 1 });
    assert.equal(more, 1); assert.equal(exhausted.used.visionHttp, 4);
  } finally { if (previous === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previous; }
});

test('HTTP200内1305只冷却重试原封存路线；随后格式修正不改变图片或路线材料', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    let now = 0; const waits = []; const bodies = [];
    const cooldown = createProviderCooldown({ now: () => now, wait: async (ms) => { waits.push(ms); now += ms; } });
    const budget = new GenerationBudget({ now: () => now }); const fixture = plan('transport-then-format-fixture');
    const originalPlan = JSON.stringify(fixture); const buffers = [0, 1, 2].map((slot) => Buffer.from(`offline-transport-${slot}`));
    const result = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet(buffers, {
      reviewPlan: fixture, finalText: '协议测试实际依序经过三处，不能改路线', cooldown,
      fetchImpl: async (_, options) => {
        bodies.push(JSON.parse(options.body));
        return { ok: true, status: 200, headers: new Headers({ 'retry-after': '1' }), json: async () => bodies.length === 1
          ? { error: { code: '1305', message: 'fixture overloaded' } }
          : { choices: [{ message: { content: bodies.length === 2 ? '{}' : JSON.stringify(verdict(fixture)) }, finish_reason: 'stop' }] } };
      },
    }));
    assert.equal(result.valid, true); assert.equal(budget.used.visionHttp, 3); assert.deepEqual(waits, [1000]);
    assert.deepEqual(bodies[0], bodies[1]); assert.equal(JSON.stringify(fixture), originalPlan);
    assert.deepEqual(bodies[2].messages[1].content.slice(0, -1), bodies[0].messages[1].content.slice(0, -1));
    assert.match(bodies[2].messages[1].content.at(-1).text, /上次结构无效/);
    assert.equal(result.routeDigest, fixture.routeDigest);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});

test('真实语义拒绝不作传输重试或协议修正，不给坏图换路线', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const fixture = plan('semantic-no-retry-fixture'); const budget = new GenerationBudget(); let calls = 0;
    const response = verdict(fixture); response.images[0].checks.personAbsent = false;
    const result = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet([0, 1, 2].map((slot) => Buffer.from(`offline-semantic-${slot}`)), {
      reviewPlan: fixture, finalText: '语义拒绝夹具正文', fetchImpl: async () => {
        calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(response) }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(result.valid, false); assert.equal(calls, 1); assert.equal(budget.used.visionHttp, 1);
    assert.ok(result.images[0].issues.some((issue) => /无人/u.test(issue)));
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});

test('协议修正只能补结构，不能把前次已说明的水印/核心不确定/未完成连接清成批准', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const fixture = plan('format-negative-verdict-retention'); const budget = new GenerationBudget(); let calls = 0;
    const first = verdict(fixture); first.images[0].checks.watermarkAbsent = false;
    first.images[1].factChecks[0].observed = '无法确认曲墙。';
    first.routeCheck.completedTransitions[0].completed = false;
    delete first.images[2].checks; // Only the malformed protocol triggers repair.
    const result = await withGenerationBudget(budget, () => reviewSourceItineraryImageSet([0, 1, 2].map((slot) => Buffer.from(`offline-retained-verdict-${slot}`)), {
      reviewPlan: fixture, finalText: '协议修正反例，正文路线不变', fetchImpl: async () => {
        calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(calls === 1 ? first : verdict(fixture)) }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(result.valid, false); assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
    assert.ok(result.images[0].issues.some((issue) => /前次.*水印/u.test(issue)));
    assert.ok(result.images[1].issues.some((issue) => /前次.*核心事实/u.test(issue)));
    assert.ok(result.setIssues.some((issue) => /前次.*连接/u.test(issue)));
    assert.equal(result.routeDigest, fixture.routeDigest);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});
