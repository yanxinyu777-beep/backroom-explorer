import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { countChineseCharacters } from '../story-quality.js';
import { GenerationBudget, GENERATION_LIMITS } from '../generation-budget.js';
import { createShortSentencePlan, buildShortSentenceReviewTask, decodeShortSentenceReview,
  applyBoundShortSentencePatches, shortSentencePatchSafety, addSentenceReviewIssues,
  runBoundedShortSentenceReview } from './short-sentence-review.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/search-result-20261013.json', import.meta.url), 'utf8'));
const bad = '原本盼望着能找到点充饥霪雨的希望彻底破灭了。';
const correct = '原本盼望着能找到点充饥食物的希望彻底破灭了。';
const reason = '“霪雨”指连绵的雨，与希望找到充饥食物的意思无关。';
const response = { edits: [{ original: bad, reason, replacement: correct }] };
const passing = { passed: true, qualityResult: { valid: true, score: 91, errors: [], warnings: [] } };
const inspect = () => structuredClone(passing); // Protocol fixture, NOT real literary acceptance.

test('固定真实703字语病短审校只需要正文和三字段，模型不承担SHA回传或自报评分', () => {
  const plan = createShortSentencePlan(fixture.narrative);
  assert.equal(plan.narrativeSha256, '384baaf601a0f6f7317c150c6ed5b2954da33a4f5d01d49a1a13e3393e9f26df');
  const task = buildShortSentenceReviewTask(plan);
  assert.ok(task.system.length < 300);
  assert.ok(task.user.length < 1100);
  assert.doesNotMatch(task.user, /sourceHash|narrativeSha256|待修全部来源|库存/u);
  const decoded = decodeShortSentenceReview(plan, response);
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.diagnoses.length, 1);
  const result = applyBoundShortSentencePatches(plan, decoded.patches);
  assert.equal(result, fixture.narrative.replace(bad, correct));
  assert.equal(countChineseCharacters(result), fixture.recordedHan);
});

test('真实一次Spark答复回放：充饥霪雨属于明确语病，白光发散的用词偏好不硬判错误', async () => {
  const real = JSON.parse(await readFile(new URL('./fixtures/short-sentence-real-20261014.json', import.meta.url), 'utf8'));
  assert.equal(real.inputSha256, createShortSentencePlan(fixture.narrative).narrativeSha256);
  assert.equal(real.budget.used.textHttp, 1);
  const decoded = decodeShortSentenceReview(createShortSentencePlan(fixture.narrative), real.response);
  assert.equal(decoded.protocolValid, true);
  assert.equal(decoded.diagnoses.length, 1);
  assert.equal(decoded.diagnoses[0].original, bad);
  assert.equal(decoded.suggestions.length, 1);
  assert.match(decoded.suggestions[0].original, /白光/u);
  const candidate = applyBoundShortSentencePatches(createShortSentencePlan(fixture.narrative), decoded.patches);
  assert.equal(candidate, fixture.narrative.replace(bad, real.response.edits[0].replacement));
  assert.ok(candidate.includes('白光从灯中发散'));
});

test('普通语病改句不得靠缩短篇幅越过既有700文学/620展示保护，损坏补丁不能写入', () => {
  const plan = createShortSentencePlan(fixture.narrative);
  const [patch] = decodeShortSentenceReview(plan, response).patches;
  assert.equal(applyBoundShortSentencePatches(plan, [{ ...patch, replacement: '希望破灭了。' }]), null);
  assert.equal(applyBoundShortSentencePatches(plan, [{ ...patch, replacement: undefined }]), null);
});

test('取消仍返回原取消原因，不吞掉后改成审校成功或再次请求', async () => {
  const controller = new AbortController(); const reason = new Error('explicit_review_cancelled');
  let calls = 0;
  await assert.rejects(runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => calls < 4, signal: controller.signal,
    request: async () => { calls++; controller.abort(reason); throw reason; }, inspect }), (error) => error === reason);
  assert.equal(calls, 1);
});

test('重复句、子句、非原文、理由未指出原词、评分字段、超三项均不能成为补丁', () => {
  const duplicated = createShortSentencePlan(`${fixture.narrative}\n\n${bad}`);
  for (const [plan, value] of [[duplicated, response],
    [createShortSentencePlan(fixture.narrative), { edits: [{ ...response.edits[0], original: '充饥霪雨' }] }],
    [createShortSentencePlan(fixture.narrative), { edits: [{ ...response.edits[0], original: '原稿没有这句话。' }] }],
    [createShortSentencePlan(fixture.narrative), { edits: [{ ...response.edits[0], reason: '这句话还不够有文学性。' }] }],
    [createShortSentencePlan(fixture.narrative), { ...response, score: 100 }],
    [createShortSentencePlan(fixture.narrative), { edits: Array(4).fill(response.edits[0]) }]]) {
    const decoded = decodeShortSentenceReview(plan, value);
    assert.equal(decoded.patches.length, 0);
    assert.equal(decoded.protocolValid, false);
  }
});

test('本稿SHA与精确跨度双绑定，不能复用到改过的正文、篡改位置或另一句', () => {
  const plan = createShortSentencePlan(fixture.narrative);
  const [patch] = decodeShortSentenceReview(plan, response).patches;
  assert.equal(applyBoundShortSentencePatches(plan, [patch], fixture.narrative + '。'), null);
  assert.equal(applyBoundShortSentencePatches(plan, [{ ...patch, start: patch.start - 1 }]), null);
  assert.equal(applyBoundShortSentencePatches(plan, [{ ...patch, narrativeSha256: '0'.repeat(64) }]), null);
  assert.equal(applyBoundShortSentencePatches(plan, [patch, patch]), null);
});

test('错词未改、只改标点或漏给替换不丢弃已绑定的真实语病诊断', () => {
  const plan = createShortSentencePlan(fixture.narrative);
  for (const replacement of [bad, bad.replace('。', '！'), undefined]) {
    const decoded = decodeShortSentenceReview(plan, { edits: [{ original: bad, reason, replacement }] });
    assert.equal(decoded.protocolValid, true);
    assert.equal(decoded.diagnoses.length, 1);
    assert.equal(decoded.patches.length, 0);
    const guarded = addSentenceReviewIssues(passing, decoded.diagnoses);
    assert.equal(guarded.passed, false);
    assert.equal(guarded.qualityResult.valid, false);
    assert.ok(guarded.qualityResult.errors.some(({ code }) => code === 'diagnosed_sentence_error'));
  }
});

test('语病补丁不能借机搜索、移动、饮用、持有新物品，拥有物品不代表本句可新增动作', () => {
  const plan = createShortSentencePlan(fixture.narrative);
  for (const replacement of ['我继续寻找食物，希望暂时不会破灭。', '我向前走了三步，寻找食物。',
    '我喝下杏仁水，已经忘记那点希望。', '我掏出手电筒，照着洗手台。', '我的口袋里多了一瓶杏仁水。']) {
    const decoded = decodeShortSentenceReview(plan, { edits: [{ original: bad, reason, replacement }] });
    assert.equal(decoded.patches.length, 1);
    assert.equal(shortSentencePatchSafety(plan, decoded.patches[0]).safe, false, replacement);
    assert.equal(applyBoundShortSentencePatches(plan, decoded.patches), null);
  }
});

test('完整复验新增事实错误时保留原稿，但不沿用旧91分合格发布；原预算不能第5次', async () => {
  const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS } });
  budget.used.textCalls = 3; budget.used.textHttp = 5;
  const result = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => budget.used.textCalls < 4 && budget.used.textHttp < 6,
    request: async () => { budget.take('textCalls'); budget.take('textHttp'); return response; },
    inspect: () => ({ passed: false, qualityResult: { valid: false, errors: [{ code: 'unsupported_scene_assertion', severity: 'high', details: ['新的事实错误'] }] } }),
  });
  assert.equal(result.narrative, fixture.narrative);
  assert.equal(result.inspection.passed, false);
  assert.equal(result.inspection.qualityResult.valid, false);
  assert.equal(result.diagnostic.calls, 1);
  assert.equal(result.diagnostic.pending.length, 1);
  assert.ok(result.diagnostic.rejections.some(({ reason }) => reason === 'regression'));
  assert.equal(budget.used.textCalls, 4); assert.equal(budget.used.textHttp, 6);
});

test('安全精确替换经完整检查后才清除诊断，其他字节锁定，不能自报分取代复验', async () => {
  let calls = 0; let inspections = 0;
  const result = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => calls < 1, request: async () => { calls++; return response; },
    inspect: (narrative) => { inspections++; assert.equal(narrative, fixture.narrative.replace(bad, correct)); return inspect(); },
  });
  assert.equal(calls, 1); assert.equal(inspections, 1);
  assert.equal(result.diagnostic.status, 'bound_sentences_repaired');
  assert.equal(result.inspection.passed, true);
  assert.equal(result.diagnostic.pending.length, 0);
});

test('无改进后只重试已绑定句子，不能把第二次请求变成全文重写或另加句子', async () => {
  let calls = 0;
  const result = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => calls < 2, request: async (task) => {
      calls++;
      if (calls === 1) return { edits: [{ original: bad, reason, replacement: bad }] };
      assert.match(task.user, /只改这些原句/u);
      assert.doesNotMatch(task.user, /我退回到房间|洗手台就在眼前/u);
      return response;
    }, inspect,
  });
  assert.equal(calls, 2);
  assert.equal(result.diagnostic.reviews[1].targeted, true);
  assert.equal(result.inspection.passed, true);
});

test('已发现问题时空回包不能清空旧诊断；协议失败不把未完成审校当成功', async () => {
  let calls = 0;
  const result = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => calls < 2, request: async () => (++calls === 1 ? { edits: [{ original: bad, reason, replacement: bad }] } : { edits: [] }), inspect,
  });
  assert.equal(result.inspection.passed, false);
  assert.equal(result.diagnostic.pending.length, 1);
  let protocolCalls = 0;
  const invalid = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => protocolCalls < 4, request: async () => { protocolCalls++; return { paragraphs: ['擅自重写正文。'] }; }, inspect,
  });
  assert.equal(protocolCalls, 1); assert.equal(invalid.inspection.passed, false);
});

test('用满四次、HTTP用满、硬门未过均不额外请求；未审状态不能冒充审校通过', async () => {
  let calls = 0;
  const request = async () => { calls++; return { edits: [] }; };
  const full = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing, hasCapacity: () => false, request, inspect });
  assert.equal(full.diagnostic.status, 'not_run_budget');
  assert.equal(full.diagnostic.reviewCompleted, false);
  assert.equal(full.diagnostic.publicationReady, false);
  assert.equal(full.diagnostic.literaryAcceptance, false);
  assert.equal(full.inspection.passed, false);
  assert.equal(full.inspection.qualityResult.valid, false);
  assert.notEqual(full.diagnostic.status, 'reviewed_no_explicit_issue');
  const failed = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: { ...passing, passed: false }, hasCapacity: () => true, request, inspect });
  assert.equal(failed.diagnostic.status, 'not_eligible_hard_failure');
  assert.equal(calls, 0);
});

test('同一已授权物品名只删除诊断范围内一个相邻重字，动作与其他字节不变，不做模糊相似匹配', () => {
  for (const [original, replacement, word, item] of [
    ['我拿出库存里的手电电筒。', '我拿出库存里的手电筒。', '手电电筒', '手电筒'],
    ['我拿起这本笔记记本。', '我拿起这本笔记本。', '笔记记本', '笔记本'],
  ]) {
    const narrative = `${fixture.narrative}\n\n${original}`;
    const plan = createShortSentencePlan(narrative);
    const [patch] = decodeShortSentenceReview(plan, { edits: [{ original, reason: `“${word}”重复一个相邻字，物品名称有误。`, replacement }] }).patches;
    const card = { actionResolution: { authorized: true, actionKind: 'retrieve', target: item },
      narrativeActionAuthority: { activeItems: [item] }, result: `已从库存取出${item}` };
    assert.equal(shortSentencePatchSafety(plan, patch).safe, false); // No authorizing card.
    assert.equal(shortSentencePatchSafety(plan, patch, card).safe, true);
    assert.equal(applyBoundShortSentencePatches(plan, [patch], narrative, card), narrative.replace(original, replacement));
    const unauth = { ...card, actionResolution: { ...card.actionResolution, authorized: false } };
    assert.equal(shortSentencePatchSafety(plan, patch, unauth).safe, false);
    const other = { actionResolution: { authorized: true, actionKind: 'retrieve', target: '钥匙' },
      narrativeActionAuthority: { activeItems: ['钥匙'] }, result: '已取出钥匙' };
    assert.equal(shortSentencePatchSafety(plan, patch, other).safe, false);
    assert.equal(shortSentencePatchSafety(plan, { ...patch, fragments: [] }, card).safe, false);
    for (const changed of [replacement.replace(/拿出|拿起/u, '捡起'), replacement.replace(item, '钥匙'),
      replacement.replace('。', '，按亮手电筒。')]) {
      assert.equal(shortSentencePatchSafety(plan, { ...patch, replacement: changed }, card).safe, false, changed);
    }
  }
});

test('仅HTTP六次耗尽也记未审，创作名额仍有不能另开请求或文学通过证书', async () => {
  const budget = new GenerationBudget(); budget.used.textCalls = 1; budget.used.textHttp = 6;
  let calls = 0;
  const result = await runBoundedShortSentenceReview({ narrative: fixture.narrative, inspection: passing,
    hasCapacity: () => budget.used.textCalls < budget.limits.textCalls && budget.used.textHttp < budget.limits.textHttp,
    request: async () => { calls++; return { edits: [] }; }, inspect });
  assert.equal(calls, 0);
  assert.equal(result.diagnostic.status, 'not_run_budget');
  assert.equal(result.diagnostic.reviewCompleted, false);
  assert.equal(result.diagnostic.publicationReady, false);
  assert.equal(result.diagnostic.literaryAcceptance, false);
  assert.equal(result.inspection.passed, false);
  assert.equal(budget.used.textCalls, 1); assert.equal(budget.used.textHttp, 6);
});
