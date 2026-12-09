import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateSceneWithSceneCard } from './scene-generator.js';
import { GenerationBudget, GENERATION_LIMITS, REVIEWED_FOUR_DRAFT_LIMITS,
  spendGenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { completeJson } from '../glm.js';
import { ENTRY_OBSERVATION_ACTION } from '../domain/entry-scene.js';
import { readPrimarySourceFixture } from '../../test/fixtures/primary-source-fixture.js';
import { createSourceSemanticReviewPlan } from './source-semantic-review.js';

// This known historical machine-false-pass is used solely to reach the
// completion boundary. Empty review doubles are not literary acceptance.
// The prose injector is deliberately NOT completeJson, so normal production
// diagnostic persistence remains disabled. Only review transport is exercised,
// with global fetch fully mocked; no credential or real player save is used.
const replay = (async () => {
  const corpus = await readPrimarySourceFixture();
  const level = corpus.entries.find(({ level }) => level.slug === 'level-c-770').level;
  const narrative = (await readFile(new URL('../../artifacts/text-validation/realtime-v23-20261016/best-narrative.txt', import.meta.url), 'utf8')).trim();
  return { level, original: narrative,
    clean: narrative.replace('我记着以前到过这里的人说过', '我知道') };
})();

async function setup(t, { limits = REVIEWED_FOUR_DRAFT_LIMITS, now = Date.now, responses = () => ({ issues: [] }),
  finishReason = 'stop', beforeFrame = null, bodies = null, onProgress = null,
  reviewFrame = null, alterReviewMetadata = null } = {}) {
  const fixture = await replay;
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX'];
  const prior = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-boundary-audit-not-a-real-credential';
  process.env.SPARK_RETRY_MAX = '0';
  t.after(() => names.forEach((name, index) => {
    if (prior[index] === undefined) delete process.env[name]; else process.env[name] = prior[index];
  }));
  const budget = new GenerationBudget({ limits, now });
  const tasks = []; const diagnostics = []; let proseCalls = 0; let mockHttp = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    mockHttp++;
    await beforeFrame?.({ mockHttp, proseCalls });
    const response = responses({ mockHttp, proseCalls, task: tasks.at(-1) });
    const frame = { choices: [{
      ...(finishReason === null ? {} : { finish_reason: finishReason }),
      index: 0, message: { role: 'assistant', content: JSON.stringify(response) },
    }] };
    return new Response(JSON.stringify(reviewFrame ? reviewFrame(frame) : frame));
  });
  const run = () => withGenerationBudget(budget, () => generateSceneWithSceneCard({
    singleDraft: true, shortSentenceReview: true, level: fixture.level,
    actionText: ENTRY_OBSERVATION_ACTION, turnContract: {},
    context: { inventory: [], isContinuation: false, levelTurn: 0,
      player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } },
    onProgress, onDiagnostic: event => diagnostics.push(event),
    modelComplete: async task => {
      tasks.push(task);
      if (!task.reviewStage) {
        spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
        const body = bodies ? bodies[proseCalls] : fixture.clean;
        proseCalls++;
        assert.equal(typeof body, 'string');
        if (task.outputMode === 'prose') return body;
        // The author seam now includes located JSON repairs. Only the
        // review transport below uses mocked fetch in this boundary audit.
        if (task.system.includes('只改指定小说句子')) {
          const rows = JSON.parse(task.user.split('待修句（原句含错误；邻句不改）：\n')[1]);
          const spans = createSourceSemanticReviewPlan({}, body).spans;
          return { replacements: rows.map(({ sentence }) => ({ sentence,
            text: spans.find(span => span.id === sentence).original })) };
        }
        assert.match(task.system, /只修改指定段落/u);
        const targetLine = task.user.split('\n')[0];
        const numbers = [...targetLine.matchAll(/P(\d+)（原/gu)].map(match => Number(match[1]));
        assert.ok(numbers.length > 0);
        const paragraphs = body.split(/\n\s*\n+/u);
        return { replacements: numbers.map(paragraph => ({ paragraph, text: paragraphs[paragraph - 1] })) };
      }
      return completeJson(alterReviewMetadata ? { ...task,
        onResponseMetadata: metadata => task.onResponseMetadata(alterReviewMetadata(metadata)) } : task);
    },
  }));
  return { budget, tasks, diagnostics, fixture, run, proseCalls: () => proseCalls, mockHttp: () => mockHttp };
}

for (const [profile, limits] of [['legacy', GENERATION_LIMITS], ['four-drafts', REVIEWED_FOUR_DRAFT_LIMITS]]) {
  test(`边界独立审计：${profile}正常stop真实封装复核可通过，不把计数用尽当时间到`, async t => {
    const state = await setup(t, { limits });
    const result = await state.run();
    assert.equal(result._sourceSemanticReview.publicationReady, true);
    assert.equal(state.proseCalls(), 1);
    assert.equal(state.mockHttp(), 1);
    assert.ok(state.diagnostics.some(event => event.stage === 'model_response' && event.termination?.finishReason === 'stop'));
  });

  test(`原生契约：${profile}官方非流式完整成功无finish_reason仍可完成复核，unknown不伪造stop`, async t => {
    const state = await setup(t, { limits, finishReason: null,
      reviewFrame: frame => ({ ...frame, code: 0, message: 'Success',
        usage: { prompt_tokens: 3076, completion_tokens: 6, total_tokens: 3082 } }) });
    const result = await state.run();
    assert.equal(result._sourceSemanticReview.publicationReady, true);
    assert.equal(state.proseCalls(), 1);
    assert.equal(state.mockHttp(), 1);
    const completed = state.diagnostics.filter(event => event.stage === 'model_response' && event.termination);
    assert.ok(completed.length > 0);
    assert.ok(completed.every(event => event.termination.finishReason === 'unknown'
      && event.termination.completionEvidence?.basis === 'official-native-nonstream'
      && event.termination.completionEvidence.complete === true));
  });

  test(`原生契约：${profile}缺finish且达到实际token上限，即使JSON闭合也不批准`, async t => {
    const state = await setup(t, { limits, finishReason: null,
      reviewFrame: frame => ({ ...frame, code: 0, message: 'Success',
        usage: { prompt_tokens: 3076, completion_tokens: 3000, total_tokens: 6076 } }) });
    await assert.rejects(state.run(), error => error.code === 'SCENE_TEXT_HARD_FAILURE'
      && error.revisions.at(-1).publicationReady === false);
    assert.equal(state.mockHttp(), 1);
    assert.equal(state.proseCalls(), 1);
  });

  test(`原生契约：${profile}错误completion旁证不能凭外层stop降级放行`, async t => {
    const state = await setup(t, { limits,
      alterReviewMetadata: metadata => ({ ...metadata,
        completionEvidence: { version: 'not-the-real-contract', complete: true, basis: 'explicit-stop' } }) });
    await assert.rejects(state.run(), error => error.code === 'SCENE_TEXT_HARD_FAILURE'
      && error.revisions.at(-1).publicationReady === false);
    assert.equal(state.mockHttp(), 1);
  });

  for (const finishReason of ['length', 'content_filter', 'tool_calls', null]) {
    test(`边界独立审计：${profile}/${finishReason ?? 'missing'}空issues也不得成为完整复核或格式赌空`, async t => {
      const state = await setup(t, { limits, finishReason });
      await assert.rejects(state.run(), error => error.code === 'SCENE_TEXT_HARD_FAILURE'
        && error.revisions.at(-1).publicationReady === false);
      assert.equal(state.mockHttp(), 1, 'do not retry abnormal termination into an empty verdict');
      assert.equal(state.proseCalls(), 1, 'do not rewrite instead of completing review');
      assert.equal(state.budget.used.textCalls, 2);
    });
  }

  test(`边界独立审计：${profile}非stop已有准确T否定仍留存，状态不能变completed`, async t => {
    const reason = '本句存在来源未确认的当前物品断言，需要保留否定。';
    const state = await setup(t, { limits, finishReason: 'length',
      responses: () => ({ issues: [{ kind: 'fact', sentence: 'T1', reason }] }) });
    await assert.rejects(state.run(), error => {
      assert.equal(error.code, 'SCENE_TEXT_HARD_FAILURE');
      const diagnostic = error.revisions.at(-1);
      assert.equal(diagnostic.publicationReady, false);
      assert.ok(JSON.stringify(diagnostic).includes(reason));
      assert.ok(JSON.stringify(diagnostic).includes('incomplete_termination'));
      return true;
    });
    assert.equal(state.mockHttp(), 1);
  });

  test(`边界独立审计：${profile}复核返回时270秒已过，不能借剩余总时限发表`, async t => {
    let clock = 0;
    const state = await setup(t, { limits, now: () => clock,
      beforeFrame: () => { clock = GENERATION_LIMITS.textMs + 1; } });
    await assert.rejects(state.run(), error => error.code === 'GENERATION_BUDGET_EXHAUSTED'
      && error.budgetKind === 'textCalls_deadline');
    assert.equal(state.mockHttp(), 1);
    assert.equal(state.budget.remainingMs('textCalls'), 0);
    assert.ok(state.budget.remainingMs('total') > 0);
  });

  test(`边界独立审计：${profile}复核正常但enrich跨过270秒，最终返回仍须拒绝`, async t => {
    let clock = 0;
    const state = await setup(t, { limits, now: () => clock, onProgress: event => {
      if (event.phase === 'enriching') clock = GENERATION_LIMITS.textMs + 1;
    } });
    await assert.rejects(state.run(), error => error.code === 'GENERATION_BUDGET_EXHAUSTED'
      && error.budgetKind === 'textCalls_deadline');
    assert.equal(state.mockHttp(), 1);
    assert.equal(state.budget.remainingMs('textCalls'), 0);
  });
}

test('边界独立审计：候选0稿首请求前拒绝，不回落旧流程', async t => {
  const state = await setup(t, { limits: { ...REVIEWED_FOUR_DRAFT_LIMITS, maxProseDrafts: 0 } });
  await assert.rejects(state.run(), error => error.code === 'GENERATION_BUDGET_EXHAUSTED' && error.budgetKind === 'proseDrafts');
  assert.equal(state.tasks.length, 0); assert.equal(state.mockHttp(), 0);
});

for (const maxProseDrafts of [2, 3, 4]) test(`边界独立审计：候选${maxProseDrafts}稿按声明逐稿全文复核，不回落旧4调用`, async t => {
  const fixture = await replay;
  const phrases = ['我记着以前到过这里的人说过', '我仍记着以前到过这里的人说过', '我还记着以前到过这里的人说过', '我知道'];
  const bodies = phrases.map(phrase => fixture.original.replace(phrases[0], phrase));
  const state = await setup(t, { limits: { ...REVIEWED_FOUR_DRAFT_LIMITS, maxProseDrafts }, bodies,
    responses: ({ proseCalls, task }) => {
      const round = proseCalls - 1;
      assert.equal(task.reviewStage, 'source-semantic');
      const checkedBody = task.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, '');
      assert.equal(checkedBody, bodies[round]);
      if (round === 3) return { issues: [] };
      const sentence = createSourceSemanticReviewPlan({}, bodies[round]).spans.find(span => span.original.includes('以前到过这里的人说过')).id;
      return { issues: ['fact', 'state', 'action'].slice(round).map(kind => ({ kind, sentence,
        reason: '该句新增了材料未确认的过去证言及人物经历。' })) };
    } });
  if (maxProseDrafts < 4) await assert.rejects(state.run(), error => error.code === 'SCENE_TEXT_HARD_FAILURE'
    && error.proseDraftCount === maxProseDrafts && error.modelCalls === maxProseDrafts * 2);
  else {
    const result = await state.run();
    assert.equal(result._sourceSemanticReview.draftCount, 4);
    assert.equal(result._sourceSemanticReview.publicationReady, true);
    assert.equal(state.budget.used.textCalls, 8);
    assert.equal(state.budget.limits.textCalls - state.budget.used.textCalls, 0);
  }
  assert.equal(state.proseCalls(), maxProseDrafts);
  assert.equal(state.mockHttp(), maxProseDrafts);
  assert.ok(state.tasks.filter(task => task.reviewStage).every(task => task.reviewStage === 'source-semantic'));
});
