import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import {
  applySceneCardAuthority,
  canPruneWithoutLengthRegression,
  isPreflightRepairImprovement,
  buildLocatedRedundancyPrunes,
  buildReadabilityParagraphVariants,
  buildFreshDraftGuidance,
  buildGroundedRewritePrompt,
  completeSituationFromNarrative,
  diversifyFirstPersonParagraphLeads,
  deriveImpressionQuote,
  deriveTemporaryAnchor,
  deterministicallyRepairScene,
  normalizePrescribedMemoryParagraphs,
  ensureNarrativeParagraphs,
  generateSceneWithSceneCard,
  isLocallyRepairableCandidate,
  isUnpublishedFactualProgress,
  shouldPreferPatchSubset,
  normalizeMechanicalProse,
  pruneLocatedUnsupportedSentences,
  reflowFirstEntryOpening,
  readModelNarrative,
  readModelSituation,
  buildSourceReviewRepairPrompt,
} from './scene-generator.js';
import { pruneExcessBodyClauses, pruneExcessSimiles } from './simplified-quality.js';
import { GenerationBudget, REVIEWED_FOUR_DRAFT_LIMITS, withGenerationBudget, spendGenerationBudget } from '../generation-budget.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { ENTRY_OBSERVATION_ACTION } from '../domain/entry-scene.js';

test('v42文学：短稿与复读修订不催造新事实或环境变化，结构问题不强锁原骨架', () => {
  const guidance = buildFreshDraftGuidance(['narrative_too_short', 'dynamic_phrase_repetition', 'stationary_report_loop']);
  assert.doesNotMatch(guidance, /保留现有段落骨架|每段必须增加新事实|改写环境变化/u);
  assert.match(guidance, /已知事实的关系或人物反应/u);
  assert.match(guidance, /已发生后果或人物理解/u);
  assert.match(guidance, /结构有错可重建/u);
  assert.ok(guidance.split('\n').filter(line => line.startsWith('- ')).length <= 4);
});

test('v42文学：修订沿用已授权的实时往事政策，不再以没有底稿为由删掉具体旧事', () => {
  const card = { protagonist: { memoryPolicy: 'realtime-ordinary-life-v1', personalMemories: [] } };
  const guidance = buildFreshDraftGuidance(['memory_repetition', 'memory_contrast_missing'], card);
  assert.doesNotMatch(guidance, /没有给定回忆|不编住所|只取程序提供|不得发明地点/u);
  assert.match(guidance, /已确认往事|已记住的事实/u);
  assert.match(guidance, /可删|可以不写/u);
  assert.match(guidance, /当下.*(?:注意|期待)|(?:注意|期待).*当下/u);
  assert.match(guidance, /一段|第二件往事/u);
  assert.ok(guidance.length < 240);
});

test('v42文学：未授权的新往事仍不能由修订补入，有底稿时仅取已知细节且允许不写', () => {
  const unknown = buildFreshDraftGuidance(['memory_repetition', 'memory_contrast_missing']);
  assert.match(unknown, /不补具体过去经历/u);
  assert.match(unknown, /可以不写|可删/u);
  const supplied = buildFreshDraftGuidance(['memory_repetition', 'memory_contrast_missing'],
    { protagonist: { memoryCue: '切入前整理过旧书。' } });
  assert.match(supplied, /给定回忆|已知细节/u);
  assert.match(supplied, /不增加新经历|不编新经历/u);
  assert.doesNotMatch(supplied, /可实时创作|允许新往事/u);
});

test('v42文学：复读修订不以材料耗尽为由催生新世界事实，也不禁有新作用的回响', () => {
  const guidance = buildFreshDraftGuidance(['semantic_evidence_repetition', 'semantic_fact_restatement', 'semantic_stagnation_loop']);
  assert.doesNotMatch(guidance, /改用未写过的事实|每条来源事实只能展开一次|各写一项不同的现场事实/u);
  assert.match(guidance, /已知.*关系|事物关系/u);
  assert.match(guidance, /人物反应|人物态度/u);
  assert.match(guidance, /新作用的回响/u);
  assert.ok(guidance.split('\n').filter(line => line.startsWith('- ')).length <= 4);
  assert.ok(guidance.length < 260);
});

test('v42文学：完整编辑和初稿沿用同一真实取材重点，不重复制订剧情', async () => {
  const directory = new URL('../../artifacts/text-validation/reviewed-four-drafts-v40-20261026/', import.meta.url);
  const rawCard = await readFile(new URL('01-scene_card.json', directory), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  const narrative = (await readFile(new URL('best-narrative.txt', directory), 'utf8')).trim();
  const prompt = buildSourceReviewRepairPrompt(card, { narrative }, { passed: false,
    qualityResult: { errors: [{ code: 'narrative_report_voice', severity: 'high', message: '当前正文按资料列举。' }] } });
  assert.match(prompt, /本稿主写第2条/u);
  assert.match(prompt, /条件与边界（非现场）/u);
  for (const fact of card.writingFacts) assert.equal(prompt.split(fact).length - 1, 1, fact);
  assert.equal(await readFile(new URL('01-scene_card.json', directory), 'utf8'), rawCard);
});
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { readPrimarySourceFixture } from '../../test/fixtures/primary-source-fixture.js';
import { validateSourceSemanticReviewReceipt, createSourceSemanticReviewPlan } from './source-semantic-review.js';
import { createNarrativeProgressReviewPlan } from './narrative-progress-review.js';
import { completeJson } from '../glm.js';

// A frozen, known machine-false-pass is useful for the publication protocol.
// Mock empty reviews here prove budget/binding only, never literary quality.
async function sourceReviewReplay() {
  const corpus = await readPrimarySourceFixture();
  const level = corpus.entries.find(({ level }) => level.slug === 'level-c-770').level;
  const narrative = (await readFile(new URL('../../artifacts/text-validation/realtime-v23-20261016/best-narrative.txt', import.meta.url), 'utf8')).trim();
  return { narrative, options: { singleDraft: true, shortSentenceReview: true, level,
    actionText: ENTRY_OBSERVATION_ACTION, turnContract: {}, context: { inventory: [], isContinuation: false, levelTurn: 0,
      player: { hp: 100, sanity: 100, energy: 80, hydration: 80 } } } };
}

test('显式新profile才走逐稿完整复核，首稿通过两调用即停且不虚构初审', async () => {
  const replay = await sourceReviewReplay(); const budget = new GenerationBudget({ limits: REVIEWED_FOUR_DRAFT_LIMITS });
  let calls = 0;
  const body = replay.narrative.replace('我记着以前到过这里的人说过', '我知道');
  const result = await withGenerationBudget(budget, () => generateSceneWithSceneCard({ ...replay.options,
    modelComplete: async task => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++;
      if (calls === 1) return body;
      assert.equal(calls, 2); assert.equal(task.reviewStage, 'source-semantic');
      return { issues: [] };
    } }));
  assert.equal(calls, 2); assert.equal(budget.used.textCalls, 2);
  assert.equal(result._sourceSemanticReview.draftCount, 1);
  assert.equal(result._sourceSemanticReview.progressSharesFullReviewResponse, true);
  assert.equal(result._sourceSemanticReview.initialReview, undefined);
  assert.equal(result._sourceSemanticReview.literaryAcceptance, false);
  assert.equal(validateSourceSemanticReviewReceipt(result._sourceSemanticReceipt, result._sceneCard, body).valid, true);
});

test('候选稿数可减额禁用，零稿限制在首个写作请求前拒绝而不回退旧模式', async () => {
  const budget = new GenerationBudget({ limits: { ...REVIEWED_FOUR_DRAFT_LIMITS, maxProseDrafts: 0 } });
  let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    modelComplete: async () => { calls++; return ''; },
  })), error => error.code === 'GENERATION_BUDGET_EXHAUSTED' && error.budgetKind === 'proseDrafts');
  assert.equal(calls, 0);
});

test('审稿JSON解析失败前完整留存中段原答复，不进入公开进度或另开请求', async t => {
  const replay = await sourceReviewReplay();
  const names = ['SPARK_API_PASSWORD', 'SPARK_RETRY_MAX']; const prior = names.map(name => process.env[name]);
  process.env.SPARK_API_PASSWORD = 'offline-unparsed-review-fixture'; process.env.SPARK_RETRY_MAX = '0';
  t.after(() => names.forEach((name, index) => { if (prior[index] === undefined) delete process.env[name]; else process.env[name] = prior[index]; }));
  const sentinel = '完整中段的未解析否定不能丢失';
  const raw = '{"issues":[{"kind":"fact","sentence":"T1","reason":"' + '甲'.repeat(300) + sentinel + '乙'.repeat(300);
  let mocked = 0;
  t.mock.method(globalThis, 'fetch', async () => { mocked++;
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: raw } }] })); });
  const diagnostics = []; const progress = [];
  const budget = new GenerationBudget({ limits: REVIEWED_FOUR_DRAFT_LIMITS });
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({ ...replay.options,
    onDiagnostic: event => diagnostics.push(event), onProgress: event => progress.push(event),
    modelComplete: async task => {
      if (task.outputMode !== 'prose') return completeJson(task);
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp');
      return replay.narrative.replace('我记着以前到过这里的人说过', '我知道');
    } })), error => error.code === 'SCENE_TEXT_HARD_FAILURE');
  assert.equal(mocked, 1); assert.equal(budget.used.textCalls, 2); assert.equal(budget.used.textHttp, 2);
  const unparsed = diagnostics.find(event => event.stage === 'model_response_unparsed');
  assert.equal(unparsed.rawContent, raw); assert.equal(unparsed.termination.finishReason, 'stop');
  assert.ok(unparsed.rawContent.includes(sentinel));
  assert.doesNotMatch(JSON.stringify(progress), /完整中段|offline-unparsed-review-fixture|issues/u);
  assert.doesNotMatch(JSON.stringify(diagnostics), /offline-unparsed-review-fixture|Authorization/u);
});

test('显式四稿profile在正式场景接线可过原第四调用，8次上限含每稿真实复核', async () => {
  const replay = await sourceReviewReplay(); const budget = new GenerationBudget({ limits: REVIEWED_FOUR_DRAFT_LIMITS });
  const originals = ['我记着以前到过这里的人说过', '我仍记着以前到过这里的人说过',
    '我还记着以前到过这里的人说过', '我知道'];
  const bodies = originals.map(phrase => replay.narrative.replace(originals[0], phrase));
  let calls = 0; const sent = [];
  const result = await withGenerationBudget(budget, () => generateSceneWithSceneCard({ ...replay.options,
    modelComplete: async task => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++; sent.push(task);
      const round = Math.floor((calls - 1) / 2);
      if (calls % 2) {
        if (round === 0) { assert.equal(task.outputMode, 'prose'); return bodies[round]; }
        // Located repairs return only the actual selected sentence;
        // the program keeps every other sentence verbatim. These remain
        // offline budget/receipt fixtures, not authored quality evidence.
        assert.equal(task.outputMode, undefined);
        assert.match(task.system, /只改指定小说句子/u);
        const span = createSourceSemanticReviewPlan({}, bodies[round]).spans.find(row => row.original.includes(originals[round]));
        assert.ok(span);
        const targets = JSON.parse(task.user.split('待修句（原句含错误；邻句不改）：\n')[1]);
        assert.deepEqual(targets.map(row => row.sentence), [span.id]);
        return { replacements: [{ sentence: span.id, text: span.original }] };
      }
      assert.equal(task.reviewStage, 'source-semantic');
      const checkedBody = task.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, '');
      assert.equal(checkedBody, bodies[round]);
      if (round === 3) return { issues: [] };
      const sentence = createSourceSemanticReviewPlan({}, bodies[round]).spans.find(span => span.original.includes('以前到过这里的人说过')).id;
      // Known machine-false-pass fixture and bound mock negatives: proves the
      // complete application call path, not semantic or literary correctness.
      return { issues: ['fact', 'state', 'action'].slice(round).map(kind => ({ kind, sentence,
        reason: '该句新增了材料未确认的过去证言及人物经历。' })) };
    } }));
  assert.equal(calls, 8); assert.equal(budget.used.textHttp, 8);
  assert.equal(result._sourceSemanticReview.draftCount, 4); assert.equal(result._sourceSemanticReview.repairCalls, 3);
  assert.equal(result.narrative, bodies[3]);
  assert.match(sent[4].user, /上次修订已保留/u);
  assert.equal(validateSourceSemanticReviewReceipt(result._sourceSemanticReceipt, result._sceneCard, bodies[0]).valid, false);
});

test('历史机器放行的625字稿用最新动作契约回放，三处接触不能再漏放', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-04T12-44-16-567Z-level-37.json', import.meta.url), 'utf8'));
  const state = recorded.state;
  const card = buildSceneCardFromContext({ level: state.currentLevel, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: state.inventory, player: state.player, isContinuation: false, levelTurn: 0 }, turnContract: {} });
  const quality = validateSimplifiedSceneQuality(state.currentScene, { sceneCard: card, actionText: ENTRY_OBSERVATION_ACTION });
  const violation = quality.errors.find(({ code }) => code === 'unchosen_contact_action');
  assert.ok(violation);
  for (const fragment of ['手心贴在瓷砖上', '把脚探出去半寸', '手指抠紧白瓷砖的缝']) {
    assert.ok(violation.details.some((detail) => detail.includes(fragment)), fragment);
  }
  assert.ok(!quality.errors.some(({ code }) => code === 'action_not_executed'));
});

test('正式单稿全管线回放旧625字坏稿，不因为旧标签已完成就发布或增加预算', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-04T12-44-16-567Z-level-37.json', import.meta.url), 'utf8'));
  const state = recorded.state;
  const budget = new GenerationBudget();
  budget.limits = { ...budget.limits, textCalls: 1 };
  let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    singleDraft: true, level: state.currentLevel, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: state.inventory, player: state.player, isContinuation: false, levelTurn: 0 }, turnContract: {},
    modelComplete: async (options) => {
      calls += 1; budget.take('textCalls');
      assert.match(options.user, /也可以不写回忆/u);
      assert.doesNotMatch(options.user, /八段|倒数第二|中间五段/u);
      return state.currentScene.narrative;
    },
  })), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 1
    && error.qualityResult.errors.some(({ code }) => code === 'unchosen_contact_action'
      || code === 'narrative_under_literary_floor'));
  assert.equal(calls, 1);
  assert.equal(budget.used.textCalls, 1);
  assert.equal(budget.used.imageHttp, 0);
  assert.equal(recorded.completed, true); // historical flag is not quality authority
});

test('三图返回过的旧坏稿仍拒绝平静玻璃水面和脚边触摸，不能以旧通过记录验收', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-04T12-15-47-440Z-level-37.json', import.meta.url), 'utf8'));
  const state = recorded.state;
  const card = buildSceneCardFromContext({ level: state.currentLevel, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: state.inventory, player: state.player, isContinuation: false, levelTurn: 0 }, turnContract: {} });
  const quality = validateSimplifiedSceneQuality(state.currentScene, { sceneCard: card, actionText: ENTRY_OBSERVATION_ACTION });
  assert.ok(quality.errors.some(({ code, details }) => code === 'unchosen_contact_action'
    && details.some((detail) => detail.includes('脚边摸了一下'))));
  assert.ok(quality.errors.some(({ code, details }) => code === 'unsupported_scene_assertion'
    && details.some((detail) => detail.includes('水面平得像一块玻璃'))));
});

test('观察与未授权行动沿用程序位置，不让正文远处或深处成为新位置', () => {
  const context = { isContinuation: true, previousPosition: '入口浅滩', previousAnchor: '入口边缘' };
  assert.equal(deriveTemporaryAnchor({ isFirstEntry: false,
    actionResolution: { authorized: true, target: '远处的柱子' },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false } }, context), '入口浅滩');
  assert.equal(deriveTemporaryAnchor({ isFirstEntry: false,
    actionResolution: { authorized: false, target: '深处走廊' },
    narrativeActionAuthority: { canRelocate: true } }, context), '入口浅滩');
  assert.equal(deriveTemporaryAnchor({ isFirstEntry: true }, context), '当前位置');
  assert.equal(deriveTemporaryAnchor({ isFirstEntry: false,
    actionResolution: { authorized: true, target: '右侧门口' },
    narrativeActionAuthority: { actionKind: 'approach', canRelocate: true } }, context), '右侧门口');
});

test('短而正确的修订可作未发布底稿，不能用错误总数下降交换任何新硬错', () => {
  const before = { han: 650, passed: false, defects: { unsupported_scene_assertion: 4, unchosen_contact_action: 2 } };
  const cleaner = { han: 475, passed: false, defects: { narrative_too_short: 25, unsupported_scene_assertion: 1 } };
  assert.equal(isUnpublishedFactualProgress(before, cleaner), true);
  assert.equal(isUnpublishedFactualProgress(before, { ...cleaner,
    defects: { ...cleaner.defects, unauthorized_term: 1 } }), false);
  assert.equal(isUnpublishedFactualProgress(before, { ...cleaner,
    defects: { ...cleaner.defects, unchosen_contact_action: 3 } }), false);
  assert.equal(isUnpublishedFactualProgress({ ...before, passed: true }, cleaner), false);
  assert.equal(isUnpublishedFactualProgress(before, { ...cleaner, han: 419 }), false);
});

test('确定性预清理也必须逐项不退步，不允许删十处事实错换三处新动作', () => {
  const inspection = (errors) => ({ qualityResult: { errors } });
  const before = inspection([{ code: 'unsupported_scene_assertion', severity: 'high', details: ['错一', '错二', '错三'] },
    { code: 'unchosen_contact_action', severity: 'high', details: ['动作一'] }]);
  const after = inspection([{ code: 'unchosen_contact_action', severity: 'high', details: ['动作一', '动作二'] }]);
  assert.equal(isPreflightRepairImprovement(before, after), false);
});

test('全部无依据的段落可以从未发布底稿移除，不能因为保护段数把幻觉锁回正文', () => {
  const safe = '白色墙面仍在眼前。';
  const invented = '一台没有来源的收音机开始播放女人的声音。';
  const scene = { narrative: [safe, invented, '蓝绿水面留着细小涟漪。'].join('\n\n') };
  const cleaned = pruneLocatedUnsupportedSentences(scene, { qualityResult: { errors: [{
    code: 'unsupported_scene_assertion', severity: 'high', details: [invented],
  }] } }, { choiceSeeds: [], authorizedEffects: {} }, { allowPartial: true });
  assert.doesNotMatch(cleaned.narrative, /收音机|女人/u);
  assert.match(cleaned.narrative, /白色墙面/u);
});

test('字数缺口不与幻觉次数相加：已修事实的短候选只能作为未发布编辑底稿', () => {
  const before = { han: 740, defects: { unsupported_scene_assertion: 4, unauthorized_term: 1 } };
  assert.equal(isLocallyRepairableCandidate({ han: 578, defects: { narrative_under_literary_floor: 42, semantic_evidence_repetition: 1 } }, before), true);
  assert.equal(isLocallyRepairableCandidate({ han: 578, defects: { narrative_under_literary_floor: 42, unsupported_scene_assertion: 6 } }, before), false);
  assert.equal(isLocallyRepairableCandidate({ han: 410, defects: { narrative_too_short: 90 } }, before), false);
});

test('修掉报告口吻后略短且少量比喻待修的候选不再被丢弃', () => {
  const before = { han: 701, defects: { unsupported_scene_assertion: 4, narrative_report_voice: 3, restraint_report_loop: 3, future_choice_takeover: 2 } };
  assert.equal(isLocallyRepairableCandidate({ han: 570, defects: { narrative_under_literary_floor: 50, unsupported_scene_assertion: 1, third_person_self_reference: 1, simile_overuse: 2 } }, before), true);
});

test('已过500字但未过展示线的稿子，修掉事实错误后也能作为未发布编辑底稿', () => {
  const before = { han: 527, defects: { narrative_under_literary_floor: 93, unsupported_scene_assertion: 2 } };
  assert.equal(isLocallyRepairableCandidate({ han: 510, defects: { narrative_under_literary_floor: 110 } }, before), true);
  assert.equal(isLocallyRepairableCandidate({ han: 399, defects: { narrative_too_short: 101 } }, before), false);
});

test('单次完整初稿的纯文本不会被误当成缺字段而丢掉', async () => {
  const budget = new GenerationBudget(); budget.limits = { ...budget.limits, textCalls: 1 };
  const prose = ['我望向铁门。', '混凝土走廊连接铁门。', '灯光落在门边。', '门仍关着。', '远处走廊延伸。', '独特的文字哨兵仍在。'].join('\n\n');
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    singleDraft: true, level: { slug: 'level-single-prose', summary: ['混凝土走廊连接铁门。'], entities: [] },
    actionText: '观察铁门', context: { inventory: [] }, turnContract: {},
    modelComplete: async (options) => { assert.equal(options.outputMode, 'prose'); budget.take('textCalls'); return prose; },
  })), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 1 && error.rejectedNarrative.includes('独特的文字哨兵'));
});

test('重复的纯站位前缀可做确定性精简，不删除后面的现场描写', () => {
  const text = ['沙砾贴着脚下。', `我停在岛边，${'海面平静。'.repeat(90)}`, `我停在岛边不往前迈，${'阳光仍在。'.repeat(90)}`].join('\n\n');
  const candidates = buildLocatedRedundancyPrunes({ narrative: text }, { qualityResult: { errors: [{ code: 'stationary_report_loop', severity: 'high' }] } });
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].scene.narrative, /我停在岛边，/u);
  assert.doesNotMatch(candidates[0].scene.narrative, /我停在岛边不往前迈/u);
  assert.ok(candidates[0].scene.narrative.endsWith('阳光仍在。'.repeat(90)));
});

test('后半块格式坏掉时首块仍保留为未发布底稿，而非重置为空', async () => {
  let calls = 0;
  const prose = ['铁门关闭，混凝土走廊没有转弯。', '灯光落在铁门边缘。', '走廊的混凝土一直延伸。'];
  await assert.rejects(generateSceneWithSceneCard({
    level: { slug: 'level-partial-block', summary: ['混凝土走廊连接铁门。'], blocks: ['铁门关闭。'], entities: [] },
    actionText: '观察铁门', context: { inventory: [], isContinuation: false }, turnContract: {},
    modelComplete: async () => { calls++; if (calls === 2) throw new Error('Spark returned non-JSON content');
      return calls === 1 ? { paragraphs: prose } : { paragraphs: ['短稿。'] }; },
  }), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 4 && error.rejectedNarrative.includes('混凝土走廊没有转弯'));
  assert.equal(calls, 4);
});

test('修订按实际总账的剩余额度执行，不因局部计数不同请求第五次', async () => {
  const budget = new GenerationBudget(); budget.take('textCalls'); // Earlier work in the same operation.
  let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level: { slug: 'level-budget-reconcile', summary: ['混凝土走廊连接铁门。'], blocks: ['铁门关闭。'], entities: [] },
    actionText: '观察铁门', context: { inventory: [], isContinuation: false }, turnContract: {},
    modelComplete: async () => { spendGenerationBudget('textCalls'); calls++; return { paragraphs: ['铁门。', '走廊。', '灯光。'] }; },
  })), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 3 && error.budget.used.textCalls === 4);
  assert.equal(calls, 3);
});

test('仅剩一个实际额度时保留第一块用于最终验收，不丢弃它或请求第二块', async () => {
  const budget = new GenerationBudget(); for (let i = 0; i < 3; i++) budget.take('textCalls');
  let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level: { slug: 'level-budget-one', summary: ['混凝土走廊连接铁门。'], blocks: ['铁门关闭。'], entities: [] },
    actionText: '观察铁门', context: { inventory: [], isContinuation: false }, turnContract: {},
    modelComplete: async () => { spendGenerationBudget('textCalls'); calls++; return { paragraphs: ['铁门关闭。', '走廊是混凝土。', '灯光仍然亮着。'] }; },
  })), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 1 && error.rejectedNarrative.includes('铁门'));
  assert.equal(calls, 1);
});

test('预修订只为完整未发布稿删错句，可暂低于展示线但不低于500硬下限', () => {
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(467), '文'.repeat(335)), false);
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(590), '文'.repeat(510)), true);
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(780), '文'.repeat(619)), true);
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(780), '文'.repeat(499)), false);
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(780), '文'.repeat(680)), true);
  assert.equal(canPruneWithoutLengthRegression('文'.repeat(420), '文'.repeat(420)), true);
});

test('临时缩短只有确实减少非篇幅缺陷且未新增错误时可成为修订底稿', () => {
  const inspection = (errors) => ({ qualityResult: { errors } });
  const before = inspection([{ code: 'unsupported_scene_assertion', severity: 'high', details: ['错句'] }]);
  assert.equal(isPreflightRepairImprovement(before, inspection([{ code: 'narrative_under_literary_floor', severity: 'high' }])), true);
  assert.equal(isPreflightRepairImprovement(before, inspection([{ code: 'unauthorized_relocation', severity: 'high' }])), false);
  assert.equal(isPreflightRepairImprovement(before, before), false);
});

test('模型明确返回的四段短稿不被机械重排成七段假完整场面', () => {
  const paragraphs = Array.from({ length: 4 }, (_, index) => `第${index}段。${'一条现场事实。'.repeat(6)}`);
  const narrative = paragraphs.join('\n\n');
  assert.equal(ensureNarrativeParagraphs(narrative), narrative);
  assert.equal(ensureNarrativeParagraphs(narrative).split(/\n\n/u).length, 4);
});

test('润色上游数值错误码原样传播，不被startsWith类型错误覆盖', async () => {
  let calls = 0;
  const upstream = Object.assign(new Error('provider unavailable'), { code: 1305 });
  await assert.rejects(generateSceneWithSceneCard({
    level: { slug: 'level-error-code-fixture', summary: ['混凝土走廊连接铁门。'], blocks: ['铁门关闭。'], entities: [] },
    actionText: '观察铁门', context: { inventory: [], isContinuation: false }, turnContract: {},
    modelComplete: async () => {
      calls += 1;
      if (calls <= 2) return { paragraphs: ['铁门。', '走廊。', '我望着它。'] };
      throw upstream;
    },
  }), (error) => error === upstream && error.code === 1305);
  assert.equal(calls, 3);
});

function expandRecordedPatch(recorded) {
  const paragraphs = [...recorded.drafts[0].paragraphs];
  for (const { index, text } of recorded.drafts[1].replacements) paragraphs[index] = text;
  const oldPlan = paragraphs[4];
  const oldDecision = paragraphs[9];
  paragraphs[0] = '冷白灯落在收银台的玻璃边缘，门厅里只有冷饮柜的低鸣。';
  paragraphs[4] = '售货机毫无响动。冷白灯压在玻璃门上，里面的瓶罐排得整齐；免费和自动补货都是已经写明的规则，眼前并没有额外价签。';
  paragraphs[9] = '扫描器仍搁在台面，收银机与冷饮柜各守着自己的位置。冷柜的低鸣填满门厅，除此之外没有别的声音。';
  paragraphs[3] = '手持扫描器躺在收银台旁，磨砂灰外壳接住一线冷白灯光。它的玻璃窗正对货架，收银机与冷饮柜隔着台面分立两侧；三件设备没有挤成一团，各自占着门厅的一块地方。';
  paragraphs[7] = '售货机的双开门后排着瓶罐，货架上的包装泛着油光。收银台则横在出口一侧，扫描器留在台面中央；免费货物与离店前必须扫描的规则，在这几步距离里显出一种刻意的矛盾。';
  paragraphs[8] = '冷柜的低鸣压住了门厅里其余细声。灯光落在收银机的空按键位与扫描器的玻璃窗上，两种设备都朝向出口，仿佛这家店真正关心的不是钱，而是每样离开的东西都曾被它看见。';
  for (let index = 0; index < paragraphs.length; index += 1) {
    if (/把扫描器.{0,30}(?:比划|对准)|指尖按在/u.test(paragraphs[index])) {
      paragraphs[index] = '扫描器仍放在收银台旁，磨砂外壳接着冷白灯光；它与收银机、冷饮柜之间隔着一段清楚的台面。';
    }
  }
  const normalized = ensureNarrativeParagraphs(paragraphs.join('\n\n')).split(/\n\s*\n+/u);
  normalized[0] = '冷白灯落在收银台的玻璃边缘，门厅里只有冷饮柜的低鸣。';
  normalized[2] += '从前我最厌烦排队，轮到自己时还会嫌收银员动作太慢。此刻那点厌烦却显得奢侈；至少队伍会向前挪，柜台后也有人抬头看你。空门厅把这些寻常的不耐烦都收走了，只剩一种无人作证的礼貌。人若在寂静里待得太久，连一句催促也会变成值得怀念的声音。';
  return { ...recorded.drafts[0], paragraphs: normalized, edits: [
    { kind: 'verbosity', quote: oldPlan, reason: '用下一步打算代替当前设备的具体状态。' },
    { kind: 'logic', quote: oldDecision, reason: '替玩家决定了尚未选择的扫描与拿取动作。' },
  ] };
}

test('全文编辑失败时可只采用有修改证据且不致缩水的单段改进', () => {
  const beforeParagraphs = Array.from({ length: 6 }, (_, index) => `第${index}段${'原'.repeat(90)}。`);
  const afterParagraphs = [...beforeParagraphs];
  const quote = `第2段${'原'.repeat(12)}`;
  afterParagraphs[2] = `第2段${'改'.repeat(90)}。`;
  const variants = buildReadabilityParagraphVariants(beforeParagraphs.join('\n\n'), afterParagraphs.join('\n\n'), [
    { kind: 'verbosity', quote, reason: '原句反复解释同一件事，需要直接改写。' },
  ]);
  assert.equal(variants.length, 1);
  assert.deepEqual(variants[0].indices, [2]);
  assert.equal(variants[0].narrative.split(/\n\n/u)[1], beforeParagraphs[1]);
  assert.equal(variants[0].narrative.split(/\n\n/u)[2], afterParagraphs[2]);
});

test('首回合长开头无损移入第二段，不删字也不增加段数', () => {
  const opening = '冷。水面下的深处毫无光，瓷砖轮廓只剩一条蓝绿色的边，远处走道也失去了边界，连墙根与地面的转折都被黑暗吞没。微弱照明只够留下近处的一圈水色。';
  const source = [opening, '第二段保留原有空间。', '第三段。', '第四段。', '第五段。', '第六段。', '第七段。'].join('\n\n');
  const result = reflowFirstEntryOpening(source, true);
  const paragraphs = result.split(/\n\s*\n+/u);
  assert.equal(paragraphs.length, 7);
  assert.equal(paragraphs[0], '冷。');
  assert.match(paragraphs[1], /水面下的深处毫无光.*第二段保留原有空间/u);
  assert.equal(result.replace(/\s/gu, ''), source.replace(/\s/gu, ''));
});

test('已过硬门但低于目标线时只尝试一次可放弃的局部扩写', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-14T00-03-58-777Z-level-189.json', import.meta.url), 'utf8'));
  let calls = 0;
  const attempts = [];
  const result = await generateSceneWithSceneCard({
    splitDrafting: false,
    level: { slug: 'level-repair-fixture', label: '场景修订夹具',
      summary: ['入口门厅内有一台自动售货机、一台收银机和一台手持扫描器。'],
      blocks: ['收银区位于入口门厅。', '货物免费，但离开前必须扫描结算所有物品。', '衣物同样需要结算。'], entities: [] },
    actionText: '观察收银区的设备', context: { inventory: [], isContinuation: true, levelTurn: 1 }, turnContract: {},
    onProgress: (event) => { if (event.phase === 'polishing') attempts.push(event.attempt); },
    modelComplete: async (options) => {
      calls += 1;
      if (calls === 1) return expandRecordedPatch(recorded);
      if (/只改指定段落/u.test(options.system)) {
        assert.doesNotMatch(options.system, /先找原稿的具体问题/u);
        const targets = JSON.parse(options.user.match(/待改段落：(\[[\s\S]*?\])\n每段至少/u)[1]);
        const good = expandRecordedPatch(recorded).paragraphs;
        return { replacements: targets.map(({ index }) => ({ index, text: good[index] })) };
      } else {
        assert.match(options.system, /先找原稿的具体问题/u);
        assert.match(options.user, /必须同时修复/u);
      }
      return expandRecordedPatch(recorded);
    },
  });
  assert.equal(result._qualityResult.valid, true);
  assert.equal(calls, 2);
  assert.deepEqual(attempts, [2]);
  assert.equal(result._qualityResult.errors.length, 0);
});

test('四次后只剩精确定位的虚构句时可只删整句，不改写其他内容', () => {
  const safe = '我看见木柱上的铁环和绳子，其余物件仍留在原来的位置。';
  const invented = '绳结内藏着一枚没有来源的铜钉。';
  const scene = { narrative: `${safe}\n\n${invented}\n\n${safe}`, situation: '旧摘要。' };
  const inspection = { qualityResult: { errors: [{ code: 'unsupported_scene_assertion', severity: 'high', details: [invented.replace(/。$/u, '')] }] } };
  const result = pruneLocatedUnsupportedSentences(scene, inspection, { choiceSeeds: [], authorizedEffects: {} });
  assert.ok(result);
  assert.doesNotMatch(result.narrative, /铜钉/u);
  assert.equal(result.narrative, `${safe}\n\n${safe}`);
  const movementPruned = pruneLocatedUnsupportedSentences(
    { narrative: `${safe}\n\n我走过去。\n\n${'保留现场事实。'.repeat(90)}`, situation: '旧摘要。' },
    { qualityResult: { errors: [{ code: 'unauthorized_relocation', severity: 'high', details: ['我走过去'] }] } },
    { choiceSeeds: [], authorizedEffects: {} },
  );
  assert.ok(movementPruned);
  assert.doesNotMatch(movementPruned.narrative, /我走过去/u);
});

test('结构否定只删无依据的短语，不牺牲同句中有依据的内容', () => {
  const sentence = '较小的房间构造简单，没有多余的装饰，只有平滑整齐的线条。';
  const filler = Array.from({ length: 6 }, (_, index) => `第${index}段${'保'.repeat(82)}。`);
  const scene = { narrative: [sentence, ...filler].join('\n\n'), situation: '旧摘要。' };
  const inspection = { qualityResult: { errors: [{ code: 'unsupported_scene_assertion', severity: 'high',
    details: [sentence.replace(/。$/u, '')], unsupportedDetails: [{ evidence: sentence.replace(/。$/u, ''), fragment: '没有多余的装饰', pruneMode: 'clause' }] }] } };
  const result = pruneLocatedUnsupportedSentences(scene, inspection, { choiceSeeds: [], authorizedEffects: {} });
  assert.ok(result);
  assert.match(result.narrative, /较小的房间构造简单，只有平滑整齐/u);
  assert.doesNotMatch(result.narrative, /没有多余的装饰/u);
});

test('局部删句若切断既也关系则删整句，不制造不完整的合格稿', () => {
  const sentence = '既不急着往前，也没有任何出口。';
  const scene = { narrative: `墙面是白色的。${sentence}地板是水泥。`, situation: '' };
  const inspection = { qualityResult: { errors: [{ code: 'unsupported_scene_assertion', severity: 'high',
    details: [sentence.replace(/。$/u, '')], unsupportedDetails: [{ evidence: sentence.replace(/。$/u, ''), fragment: '也没有任何出口', pruneMode: 'clause' }] }] } };
  const result = pruneLocatedUnsupportedSentences(scene, inspection, { choiceSeeds: [], authorizedEffects: {} });
  assert.ok(result);
  assert.doesNotMatch(result.narrative, /既不/u);
  assert.match(result.narrative, /墙面是白色的/u);
});

test('有明确段号的事实复读可枚举删除后段，但不越过六段和500字底线', () => {
  const paragraphs = Array.from({ length: 7 }, (_, index) => `第${index}段保留不同的现场事实与人物反应${'正'.repeat(90)}。`);
  const scene = { narrative: paragraphs.join('\n\n'), situation: '旧摘要。' };
  const inspection = { qualityResult: { errors: [{ code: 'semantic_evidence_repetition', severity: 'high', details: [{ paragraphIndices: [1, 4, 6] }] }] } };
  const candidates = buildLocatedRedundancyPrunes(scene, inspection, { choiceSeeds: [], authorizedEffects: {} });
  assert.ok(candidates.some(({ removedParagraphs }) => removedParagraphs.length === 1 && removedParagraphs[0] === 4));
  assert.ok(candidates.every(({ removedParagraphs }) => removedParagraphs.length < 2));
  const tooShort = { narrative: Array.from({ length: 6 }, (_, index) => `第${index}段${'短'.repeat(75)}。`).join('\n\n') };
  assert.deepEqual(buildLocatedRedundancyPrunes(tooShort, inspection, {}), []);
});

test('超过420字的局部修订仍不能用字数增长交换新的事实错误', () => {
  const best = { han: 290, defects: { narrative_too_short: 210, unsupported_scene_assertion: 1 } };
  assert.equal(isLocallyRepairableCandidate({ han: 485, defects: {
    narrative_too_short: 15, unsupported_scene_assertion: 2, semantic_fact_restatement: 2,
  } }, best), false);
  assert.equal(isLocallyRepairableCandidate({ han: 485, defects: {
    narrative_too_short: 15, unsupported_scene_assertion: 1, semantic_fact_restatement: 2,
  } }, best), true);
  assert.equal(isLocallyRepairableCandidate({ han: 419, defects: { narrative_too_short: 81 } }, best), false);
  assert.equal(isLocallyRepairableCandidate({ han: 485, defects: { unknown_global_failure: 1 } }, best), false);
});

test('整批补丁虽有进步但仍有错时优先采用通过或负担更低的安全子集', () => {
  assert.equal(shouldPreferPatchSubset(
    { passed: false, score: 58, defects: { semantic_evidence_repetition: 1 } },
    { passed: true, score: 96, defects: {} },
  ), true);
  assert.equal(shouldPreferPatchSubset(
    { passed: false, score: 58, defects: { semantic_evidence_repetition: 1, semantic_fact_restatement: 2 } },
    { passed: false, score: 70, defects: { semantic_fact_restatement: 1 } },
  ), true);
});

test('唯一修订先修事实和未获物品，不能被四条文风建议挤掉', () => {
  const guidance = buildFreshDraftGuidance(['simile_overuse', 'dynamic_phrase_repetition', 'paragraph_first_person_overuse', 'first_person_pronoun_overuse', 'unsupported_scene_assertion', 'unowned_held_item']);
  const lines = guidance.split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 4);
  assert.match(lines[0], /来源未提供/u);
  assert.match(lines[1], /未获得的现场物件/u);
  assert.match(buildFreshDraftGuidance(['first_person_pronoun_overuse']), /1至14次/u);
  assert.doesNotMatch(buildGroundedRewritePrompt({ levelFacts: {} }), /身体反应只占一小段/u);
});

test('可选局部扩写上游失败时保留已通过硬门的正文', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-14T00-03-58-777Z-level-189.json', import.meta.url), 'utf8'));
  let calls = 0;
  const result = await generateSceneWithSceneCard({
    splitDrafting: false,
    level: { slug: 'level-repair-fixture', label: '场景修订夹具', summary: ['入口门厅内有一台自动售货机、一台收银机和一台手持扫描器。'], blocks: ['收银区位于入口门厅。', '货物免费，但离开前必须扫描结算所有物品。', '衣物同样需要结算。'], entities: [] },
    // This case isolates optional-editor failure. A continuation turn does not
    // require the separate first-entry memory beat, so the supplied fixture is
    // already a valid chapter before the optional call is attempted.
    actionText: '观察收银区的设备', context: { inventory: [], isContinuation: true, levelTurn: 1 }, turnContract: {},
    modelComplete: async () => { if (++calls > 1) throw new Error('optional_polish_upstream_failed'); return expandRecordedPatch(recorded); },
  });
  assert.equal(calls, 2);
  assert.equal(result._qualityResult.valid, true);
  assert.ok(result.narrative.match(/\p{Script=Han}/gu).length >= 500);
  assert.equal(result._revisionHistory.at(-1).reason, 'optional_editorial_failed');
});

test('正式单稿模式通过硬门立即停，不为可选提醒请求第二次', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-14T00-03-58-777Z-level-189.json', import.meta.url), 'utf8'));
  let calls = 0;
  const result = await generateSceneWithSceneCard({
    singleDraft: true,
    level: { slug: 'level-repair-fixture', label: '场景修订夹具', summary: ['入口门厅内有一台自动售货机、一台收银机和一台手持扫描器。'], blocks: ['收银区位于入口门厅。', '货物免费，但离开前必须扫描结算所有物品。', '衣物同样需要结算。'], entities: [] },
    actionText: '观察收银区的设备', context: { inventory: [], isContinuation: true, levelTurn: 1 }, turnContract: {},
    modelComplete: async () => { if (++calls > 1) throw new Error('must_not_request_optional_polish'); return expandRecordedPatch(recorded); },
  });
  assert.equal(calls, 1);
  assert.equal(result._qualityResult.valid, true);
  assert.ok(result._qualityResult.warnings.some(({ category }) => category === 'editorial'));
});

test('本地诊断回调不注入模型、不绕过预算，也不把任务内容混入公开进度', async () => {
  const diagnostics = [];
  const progress = [];
  const budget = new GenerationBudget({ limits: { textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0, textMs: 270000, totalMs: 420000 } });
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    level: { slug: 'level-diagnostic', summary: ['墙面覆盖白色瓷砖。'], entities: [] },
    actionText: '观察墙面', context: { inventory: [], isContinuation: true, levelTurn: 1 },
    singleDraft: true, onDiagnostic: (event) => diagnostics.push(event), onProgress: (event) => progress.push(event),
    modelComplete: async () => { budget.take('textCalls'); budget.take('textHttp');
      throw Object.assign(new Error('provider_failed_without_response'), { code: 'PROVIDER_FAILED' }); },
  })), (error) => error.code === 'PROVIDER_FAILED');
  assert.deepEqual(diagnostics.map(({ stage }) => stage), ['scene_card', 'model_request', 'model_error']);
  assert.equal(diagnostics[2].error.message, 'provider_failed_without_response');
  assert.equal(diagnostics[1].attempt, 1);
  assert.match(diagnostics[1].task.user, /墙面覆盖白色瓷砖/u);
  assert.ok(progress.every((event) => !('task' in event) && !('response' in event)));
  assert.deepEqual(budget.used, { textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0 });
});

test('离线入口对同一干净全文只审一次，六类视图共享同一答复，空列表不声称文学验收', async () => {
  const replay = await sourceReviewReplay();
  const budget = new GenerationBudget(); let calls = 0;
  const result = await withGenerationBudget(budget, () => generateSceneWithSceneCard({
    ...replay.options,
    modelComplete: async (options) => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++;
      if (calls === 1) return replay.narrative;
      assert.equal(calls, 2);
      assert.match(options.system, /不数同词/u);
      assert.match(options.system, /变义回响不算重复/u);
      assert.equal(options.reviewStage, 'source-semantic');
      assert.match(options.user, /已选行动与叙述职责（不是身体能力或世界禁令，不写入人物意识）/u);
      assert.equal(options.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, ''), replay.narrative);
      return { issues: [] };
    },
  }));
  assert.equal(calls, 2); assert.equal(budget.used.textCalls, 2); assert.equal(budget.used.textHttp, 2);
  assert.equal(result._qualityResult.valid, true);
  assert.equal(result._sourceSemanticReview.status, 'completed');
  assert.equal(result._sourceSemanticReview.literaryAcceptance, false);
  assert.equal(result._sourceSemanticReview.factualProof, false);
  assert.equal(result._sourceSemanticReceipt.reviewCompleted, true);
  assert.equal(result._sourceSemanticReview.progressReviewCalls, 0);
  assert.equal(result._sourceSemanticReview.sourceReviewCalls, 1);
  assert.equal(result._sourceSemanticReview.progressSharesFullReviewResponse, true);
  assert.equal(result._revisionHistory.at(-1).accepted, true);
});

test('最后名额的联合审校查出虚构亲历时保留原稿并拒绝旧高分发布', async () => {
  const replay = await sourceReviewReplay();
  const budget = new GenerationBudget(); for (let i = 0; i < 2; i++) { budget.take('textCalls'); budget.take('textHttp'); } let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    ...replay.options,
    modelComplete: async () => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++;
      if (calls === 1) return replay.narrative;
      const original = replay.narrative.match(/我记着以前到过这里的人说过[^。！？]+[。！？]/u)[0];
      const sentence = createSourceSemanticReviewPlan({}, replay.narrative).spans.find(span => span.original === original).id;
      return { issues: [{ kind: 'state', sentence, sourceIds: [],
        reason: '“以前到过这里的人说过”新增了给定状态中没有的过去交谈经历。' }] };
    },
  })), (error) => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 2
    && error.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_issue')
    && error.rejectedNarrative.includes('以前到过这里的人说过'));
  assert.equal(calls, 2); assert.equal(budget.used.textCalls, 4); assert.equal(budget.used.textHttp, 4);
});

test('第四次才形成完整稿时没有第五次审校，也不能把未审正文发布', async () => {
  const replay = await sourceReviewReplay();
  const budget = new GenerationBudget(); for (let i = 0; i < 3; i++) { budget.take('textCalls'); budget.take('textHttp'); } let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    ...replay.options,
    modelComplete: async () => { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++; return replay.narrative; },
  })), error => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 1
    && error.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_incomplete'));
  assert.equal(calls, 1); assert.equal(budget.used.textCalls, 4);
});

test('用满六次文字HTTP后即使仍有创作名额也不得发布未审稿', async () => {
  const replay = await sourceReviewReplay();
  const budget = new GenerationBudget(); for (let i = 0; i < 5; i++) budget.take('textHttp'); let calls = 0;
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    ...replay.options,
    modelComplete: async () => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++;
      assert.equal(calls, 1, 'cannot request review after the sixth HTTP');
      return replay.narrative;
    },
  })), error => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.modelCalls === 1
    && error.qualityResult.errors.some(({ code }) => code === 'source_semantic_review_incomplete'));
  assert.equal(calls, 1); assert.equal(budget.used.textCalls, 1); assert.equal(budget.used.textHttp, 6);
});

test('生成入口真实接线保留第三次改稿与第四次最终全文审校，不沿用第二次收据', async () => {
  const replay = await sourceReviewReplay();
  const corrected = replay.narrative.replace('我记着以前到过这里的人说过', '我知道');
  const original = replay.narrative.match(/我记着以前到过这里的人说过[^。！？]+[。！？]/u)[0];
  const progress = createNarrativeProgressReviewPlan({}, replay.narrative);
  const firstPart = progress.spans.find(part => part.original.includes(original));
  const secondPart = progress.spans.find(part => part.original.includes('多待一刻都是拖累'));
  const budget = new GenerationBudget(); let calls = 0; const diagnostics = []; const sentSystems = [];
  const result = await withGenerationBudget(budget, () => generateSceneWithSceneCard({
    ...replay.options, onDiagnostic: event => diagnostics.push(event),
    modelComplete: async options => {
      spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); calls++;
      sentSystems.push(options.system);
      if (calls === 1 || calls === 3) {
        assert.equal(options.system.match(/行动由玩家选择。/gu)?.length, 1);
        assert.match(options.system, /本次动作范围：感知眼前环境/u);
        assert.doesNotMatch(options.user, /操作范围：|原站位|未行走、触碰/u);
      } else assert.doesNotMatch(options.system, /行动由玩家选择。|本次动作范围：/u);
      if (calls === 1) return replay.narrative;
      // This mock verifies relation handoff and SHA only, not literary merit.
      if (calls === 2) return { issues: [{ kind: 'link', related: firstPart.id,
        sentence: secondPart.id,
        reason: '前段把清洁用品作为当前关注，后段却突然把离开视为唯一结论，关系需要重新衔接。' }] };
      if (calls === 3) { assert.equal(options.outputMode, 'prose'); assert.ok(options.user.includes(original)); return corrected; }
      assert.equal(calls, 4); assert.equal(options.reviewStage, 'source-semantic');
      assert.equal(options.user.split('待核正文全文：\n')[1].replace(/\[T\d+\]/gu, ''), corrected); return { issues: [] };
    },
  }));
  assert.equal(calls, 4); assert.equal(budget.used.textCalls, 4); assert.equal(budget.used.textHttp, 4);
  assert.deepEqual(diagnostics.filter(({ stage }) => stage === 'model_request').map(({ task }) => task.system), sentSystems);
  assert.equal(result.narrative, corrected);
  assert.equal(validateSourceSemanticReviewReceipt(result._sourceSemanticReceipt, result._sceneCard, corrected).valid, true);
  assert.equal(validateSourceSemanticReviewReceipt(result._sourceSemanticReceipt, result._sceneCard, replay.narrative).valid, false);
  const audits = diagnostics.filter(event => event.stage === 'source_semantic_review');
  assert.equal(audits.length, 2);
  const diagnoses = diagnostics.filter(event => event.stage === 'initial_draft_review');
  assert.equal(diagnoses.length, 0);
  assert.notEqual(audits[0].receipt.binding.narrativeSha256, audits[1].receipt.binding.narrativeSha256);
  assert.equal(result._sourceSemanticReview.literaryAcceptance, false);
});

test('严格生成入口不先删625字坏稿的接触错误，拒绝结果仍保留完整句和缺陷', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-04T12-44-16-567Z-level-37.json', import.meta.url), 'utf8'));
  const state = recorded.state; const budget = new GenerationBudget();
  budget.limits = { ...budget.limits, textCalls: 1 };
  const diagnostics = [];
  await assert.rejects(withGenerationBudget(budget, () => generateSceneWithSceneCard({
    singleDraft: true, shortSentenceReview: true, level: state.currentLevel, actionText: ENTRY_OBSERVATION_ACTION,
    context: { inventory: state.inventory, player: state.player, isContinuation: false, levelTurn: 0 }, turnContract: {},
    onDiagnostic: event => diagnostics.push(event),
    modelComplete: async () => { budget.take('textCalls'); return state.currentScene.narrative; },
  })), error => error.code === 'SCENE_TEXT_HARD_FAILURE'
    && ['手心贴在瓷砖上', '把脚探出去半寸', '手指抠紧白瓷砖的缝'].every(part => error.rejectedNarrative.includes(part))
    && error.qualityResult.errors.some(({ code }) => code === 'unchosen_contact_action'));
  const draft = diagnostics.find(event => event.stage === 'draft_inspection');
  assert.equal(draft.contentPruningEnabled, false);
  assert.ok(draft.quality.errors.some(({ code }) => code === 'unchosen_contact_action'));
});

test('修订提示完整保留缺陷与原文，但details和关联句只用段号指向同一份原稿', () => {
  const body = '我把纸片塞进没有依据的口袋里。\n\n我再次把纸片塞进口袋。';
  const prompt = buildSourceReviewRepairPrompt({ action: '观察墙面', result: '看清墙面', writingFacts: ['墙面覆有薄雾。'] },
    { narrative: body }, { passed: false, qualityResult: { errors: [{ code: 'unchosen_tool_action',
      severity: 'high', message: '没有已结算使用物品。', details: [body.split('\n\n')[0]] },
    { code: 'narrative_under_literary_floor', severity: 'high', message: '篇幅不足。' }] } },
    [{ kind: 'repeat', first: { original: body.split('\n\n')[0] }, second: { original: body.split('\n\n')[1] },
      reason: '前后重做同一动作，没有新的结果。' }]);
  assert.ok(prompt.endsWith(body.split('\n\n')[1]));
  for (const paragraph of body.split('\n\n')) assert.equal(prompt.split(paragraph).length - 1, 1);
  assert.match(prompt, /\[P1\]/u); assert.match(prompt, /\[P2\]/u);
  assert.match(prompt, /unchosen_tool_action/u); assert.match(prompt, /narrative_under_literary_floor/u);
  assert.match(prompt, /details/u); assert.match(prompt, /关联两段/u);
  assert.match(prompt, /先修关系与重复，不只补字/u);
  assert.doesNotMatch(prompt, /只需补足|已删去问题/u);
});

test('段落数组无损合并，错误结构不转成 object Object 或覆盖为短稿', () => {
  assert.equal(readModelNarrative({ paragraphs: ['冷。', '我看清门后的光。'] }), '冷。\n\n我看清门后的光。');
  assert.equal(readModelNarrative({ paragraphs: [{ text: '不合法' }] }), '');
  assert.equal(readModelNarrative({ narrative: '已有正文。' }), '已有正文。');
  assert.equal(readModelSituation({ situation: '三句摘要。' }), '三句摘要。');
  assert.equal(readModelSituation({ summary: '星火模型改用了常见字段名。' }), '星火模型改用了常见字段名。');
  assert.equal(readModelSituation({ summary: ['层级资料数组不能当摘要'] }), '');
});

test('结构性失败从服务端事实重建，不把重复旧稿作为续写锚点', () => {
  const prompt = buildGroundedRewritePrompt({
    action: '观察扫描器', result: '看清台面设备',
    levelFacts: { allowedFacts: ['台面上放着手持扫描器。'] },
    narrativeActionAuthority: { canRelocate: false, capabilityIds: [], activeItems: [] },
    authorizedConsequence: '耗去少量时间',
  }, '- 不反复写相同物件');
  assert.match(prompt, /台面上放着手持扫描器/u);
  assert.match(prompt, /看清台面设备/u);
  assert.match(prompt, /不复用旧稿/u);
  assert.doesNotMatch(prompt, /原稿：/u);
});

test('最终清理不靠删除条件、身体动作或代词让文学计数通过', () => {
  const narrative = '我看到两条通道完全一致。\n\n我们没有走进房间。\n\n如果手掌不再流血，才能移动。';
  const result = deterministicallyRepairScene({ narrative }, { choiceSeeds: [], authorizedEffects: {} });
  assert.equal(result.narrative, narrative);
});

test('修订携带真正重复的完整短语，排除扫描器的子串碎片', () => {
  const prompt = buildFreshDraftGuidance(['dynamic_phrase_repetition'], {}, { errors: [{
    code: 'dynamic_phrase_repetition', details: [{ phrase: '扫描' }, { phrase: '扫描器' }, { phrase: '描器' }],
  }] });
  assert.match(prompt, /围绕扫描器盘旋/u);
  assert.doesNotMatch(prompt, /扫描、|、描器/u);
});

test('模型不能修改服务器效果或候选行动', () => {
  const scene = applySceneCardAuthority({
    narrative: '正文',
    situation: '摘要。摘要。摘要。',
    suggestedActions: ['擅自攻击怪物'],
    effects: { hp: -50, sanity: -50, energy: 50, hydration: 50 },
  }, {
    choiceSeeds: [
      { label: '比对墙面变化' },
      { label: '沿通道继续前进' },
      { label: '整理已经确认的线索' },
      { label: '退回上一处位置' },
    ],
    authorizedEffects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  });

  assert.deepEqual(scene.suggestedActions, ['比对墙面变化', '沿通道继续前进', '整理已经确认的线索', '退回上一处位置']);
  assert.deepEqual(scene.effects, { hp: 0, sanity: 0, energy: -1, hydration: 0 });
});

test('弱模型返回单段长文时只重排段落，不改写正文', () => {
  const source = '第一句写清动作。第二句交代空间。第三句补充来源事实。第四句写出代价。第五句留下局面。第六句补足路线。';
  const formatted = ensureNarrativeParagraphs(source);

  assert.equal(formatted.replace(/\n/gu, ''), source);
  assert.ok(formatted.split(/\n\n+/u).length >= 5);
});

test('服务器机械清理绝对化词并只拆开失控长句，不删减场景事实', () => {
  const source = `墙面完全一致，没有任何裂口，每一处覆层都贴着冷白色底材，走廊另一端没有半点光，
  但门洞、楼梯和日光灯仍在原位，机器传来的震动沿地板扩散，方向与玩家刚才检查到的结果相同，
  所有路径关系都保持可见，退路没有被新结构遮断。`;
  const normalized = normalizeMechanicalProse(source);

  assert.doesNotMatch(normalized, /完全|没有任何|没有半点|每一处/u);
  assert.match(normalized, /墙面|门洞|楼梯|日光灯|机器|退路/u);
  assert.ok(normalized.split(/[。！？；]/u).filter(Boolean).every((sentence) => sentence.length <= 140));
});

test('定向修订提示覆盖真实高频失败而不扩成长规则清单', () => {
  const guidance = buildFreshDraftGuidance([
    'narrative_report_voice',
    'body_channel_overuse',
    'simile_overuse',
    'paragraph_first_person_overuse',
    'situation_too_short',
  ], {
    protagonist: { embodiedAnchor: '寒冷造成的肌肉僵硬' },
  });

  assert.match(guidance, /勘察报告句/u);
  assert.match(guidance, /身体感受不超过六处/u);
  assert.match(guidance, /比喻词合计最多四处/u);
  assert.match(guidance, /不超过四成段落/u);
  assert.ok(guidance.split('\n').filter((line) => line.startsWith('- ')).length <= 4);
});

test('三句摘要略短时只复用正文现有事实补足', () => {
  const narrative = [
    '我停在橙色瓷砖长廊入口，荧光灯从地面接缝透出，光沿着棕灰条纹地毯向前延伸。',
    '相邻走廊在前方垂直重叠，原本笔直的路线被切成两个方向，墙角仍留在视线里。',
    '地毯无法揭开，鞋底带来的阻力没有改变，但灯光闪烁的先后次序给出了新的方向差异。',
  ].join('\n\n');
  const extractSource = `${narrative}\n\n门框的边缘保持原来的高度，照进来的亮处仍然覆盖台阶，后方没有新增岔路，来时经过的墙角还在原位。`;
  const extracted = completeSituationFromNarrative('', extractSource);
  assert.equal(extracted.match(/。/gu)?.length, 3);
  assert.ok((extracted.match(/\p{Script=Han}/gu)?.length ?? 0) >= 120);
  const completed = completeSituationFromNarrative(
    '我已经检查入口处的瓷砖。长廊仍向前延伸。两个方向都能看见荧光灯。',
    narrative,
  );

  assert.equal(completed.match(/[。！？]/gu)?.length, 3);
  assert.ok((completed.match(/[\p{Script=Han}]/gu)?.length ?? 0) >= 120);
  assert.match(completed, /橙色瓷砖|垂直重叠|地毯/u);
});

test('确定性收敛只保留四处比喻并打散段首代词', () => {
  const prose = [
    '我看见灯像冰。墙像纸。',
    '我听见风仿佛哭声。门如同伤口。',
    '我停在神像旁，地毯宛如河流。',
    '我没有移动，瓷砖好似旧骨。',
    '光线仍在，影像没有变化。',
  ].join('\n\n');
  const pruned = pruneExcessSimiles(prose, 4);
  const diversified = diversifyFirstPersonParagraphLeads(pruned);

  assert.equal(pruned.match(/(?:(?<![图画影神雕塑肖摄录])像|仿佛|如同|宛如|好似|仿若|俨然|似的)/gu)?.length, 4);
  assert.match(pruned, /神像/u);
  assert.match(pruned, /影像/u);
  const paragraphs = diversified.split(/\n\n+/u);
  assert.ok(paragraphs.filter((paragraph) => paragraph.startsWith('我')).length <= Math.floor(paragraphs.length * 0.4));
});

test('确定性收敛保留身体代价但删去同一部位的反复盘旋', () => {
  const prose = [
    '冷气先钻进手指，指尖在金属上停了一瞬。',
    '掌心贴近门板，手掌只用来确认一次震动。',
    '手腕已经发酸，后面的判断必须交给声音。',
    '另一段又写指尖和手掌，却没有提供新信息。',
    '最后仍回到掌心、手腕和手指，动作在原地打转。',
    '走廊尽头的灯随即熄灭，真正的变化来自远处。',
  ].join('\n\n');
  const pruned = pruneExcessBodyClauses(prose, { maxPerChannel: 5, maxTotal: 14 });
  const handMentions = pruned.match(/(?:指尖|手指|手掌|掌心|手腕)/gu)?.length ?? 0;

  assert.ok(handMentions <= 5);
  assert.match(pruned, /走廊尽头的灯随即熄灭/u);
});

test('四次是上限，连续坏稿仍把最后一次留给不同的重建策略', async () => {
  let calls = 0;
  const modelComplete = async () => {
    calls += 1;
    return { narrative: '太短。', situation: '太短。' };
  };

  await assert.rejects(
    generateSceneWithSceneCard({
      level: {
        slug: 'level-bounded-calls',
        label: '调用上限测试层',
        summary: ['一条混凝土走廊连接一扇铁门，顶灯持续闪烁。'],
        blocks: ['混凝土墙面潮湿，铁门下方有一股冷风。'],
        entities: [],
      },
      actionText: '观察铁门',
      context: { isContinuation: false, inventory: [] },
      turnContract: { actionObjects: ['铁门', '走廊'], primaryAnchor: '铁门' },
      modelComplete,
    }),
    (error) => error?.code === 'SCENE_TEXT_HARD_FAILURE'
      && error?.modelCalls === 4
      && error?.maxModelCalls === 4
      && error?.revisions.some((revision) => revision.reason === 'repeated_candidate')
      && error?.revisions.at(-1).reason === 'prune_did_not_pass',
  );
  assert.equal(calls, 4);
});

test('确定性清理和印象摘句都不会传播编辑指令', () => {
  const repaired = deterministicallyRepairScene({
    narrative: '冷风从铁门下钻出来。程序给出旧世界记忆时才允许写闪回。切入刚结束，我必须兑现检查铁门的动作，于是抬手推了推门板。走廊尽头的灯暗了一盏。',
    situation: '系统提示要求返回JSON。铁门仍然关闭。',
  }, {
    choiceSeeds: [],
    authorizedEffects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  });

  assert.doesNotMatch(repaired.narrative, /程序给出|才允许|系统提示|JSON/u);
  assert.doesNotMatch(repaired.narrative, /必须兑现|检查铁门的动作/u);
  assert.match(repaired.narrative, /抬手推了推门板/u);
  assert.doesNotMatch(repaired.situation, /系统提示|JSON/u);
  assert.equal(
    deriveImpressionQuote('灯影退到门后。程序给出记忆时才允许闪回。冷风仍从封死的铁门下钻出来'),
    '冷风仍从封死的铁门下钻出来',
  );
});

test('程序不再合成或移位回忆，不覆写原场面，回忆错误留给真实编辑与校验', () => {
  const card = {
    isFirstEntry: true,
    protagonist: {
      memoryCue: '记忆底稿：公司茶水间里，饮水机迟钝地加热，玻璃杯壁慢慢凝起水汽。红灯迟迟不肯变绿，隔壁同事抱怨加班，我只盼接满水就回到工位；只用这些细节成段',
    },
  };
  const narrative = [
    '白光落进水池。',
    '相连的走道伸向几处小房间，池水把瓷砖的轮廓托得很清楚。',
    '我想起茶水间那只杯子，随后又编出一段很长的感慨。',
    '更远处的门洞被阴影压暗，空间在水面倒影里显得更深。',
    '我记起茶水间迟迟不灭的红灯，便重新判断眼前的道路。池边仍有一道清楚的亮线。',
    '水面忽然收住最后一圈涟漪。',
  ].join('\n\n');
  const normalized = normalizePrescribedMemoryParagraphs(narrative, card);
  assert.equal(normalized, narrative);
  const withoutMemory = ['白光落进水池。', '相连走道伸向小房间。', '水面仍在眼前。'].join('\n\n');
  assert.equal(normalizePrescribedMemoryParagraphs(withoutMemory, card), withoutMemory);
  const authoredMemory = '我记起公司茶水间里迟钝的饮水机。玻璃杯壁慢慢凝起水汽，红灯迟迟不肯变绿；隔壁同事抱怨加班，我只盼接满水就回到工位。当时我讨厌那段等待，如今那一点不耐烦竟显得遥远。';
  const authored = ['白光。', '房间相连。', '柱子在水里。', '远处很暗。', authoredMemory, '水面仍在眼前。'].join('\n\n');
  const retained = normalizePrescribedMemoryParagraphs(authored, card);
  assert.equal(retained, authored);
  const eight = ['白光。', '房间相连。', '柱子在水里。', '远处很暗。', '门洞在前方。', '瓷砖延伸。', authoredMemory, '水面仍在眼前。'].join('\n\n');
  assert.equal(normalizePrescribedMemoryParagraphs(eight, { ...card, preserveAuthoredMemory: true }).split(/\n\n/u)[6], authoredMemory);
});
