/**
 * 基于 SceneCard 的场景生成系统
 *
 * 核心改进：
 * 1. 使用 SceneCard 统一驱动图文生成
 * 2. 同一 SceneCard 最多初稿加三次递进修订，退步不覆盖好稿
 * 3. 模型只负责核心创作，服务器负责状态管理
 */

import { buildSceneCardFromContext, buildLLMPromptFromSceneCard } from '../adapters/scene-card-adapter.js';
import { compactOpeningMemory, proposeCharacterMemories, LIVE_CHARACTER_MEMORY_POLICY } from './character-memory.js';
import {
  isSafeNarrativeExcerpt,
  pruneExcessSimiles,
  stripNarrativeInstructionLeaks,
  validateSimplifiedSceneQuality,
  formatSimplifiedQualityReport,
} from './simplified-quality.js';
import { COLD_IRON_SYSTEM_PROMPT } from '../cold-iron-prompt.js';
import { completeJson, completeText } from '../glm.js';
import { isCompleteSparkResponseCompletion } from '../spark-response-completion.js';
import { GenerationBudget, currentGenerationBudget, usesWebAdaptiveReview, usesWebBestDraft, withGenerationBudget } from '../generation-budget.js';
import { comprehensiveCheck } from '../cliche-detector.js';
import { describeNarrativeActionAuthority } from './action-authority.js';
import { buildSceneWritingSystem, sceneWritingPromptCharacters } from './writing-action-system.js';
import { buildNarrativePrompt } from '../domain/scene-card.js';
import { isEntryObservation } from '../domain/entry-scene.js';
import { planParagraphRepairs, prepareParagraphRepairPlan, buildParagraphEditorPrompt, buildParagraphExpansionPrompt, singleParagraphExpansionPlan, buildSingleParagraphExpansionPrompt, paragraphAdditionsToReplacements, applyParagraphReplacements, buildParagraphReplacementVariants, requestedParagraphResponse, mapParagraphEditResponse, PARAGRAPH_EDITOR_SYSTEM, PARAGRAPH_EXPANDER_SYSTEM } from './paragraph-editor.js';
import { buildSceneBlockPrompt, buildSingleScenePrompt, buildSingleSceneMaterials, compileSceneWritingFacts, SCENE_PROSE_SYSTEM, normalizeSceneBlockParagraphs } from './scene-blocks.js';
import { buildChapterPrompt } from './scene-chapters.js';
import { revisionMetrics, compareRevision, rejectedRevisionFeedback, canFinishRejectedRevision } from './revision-progress.js';
import { callWithDeadline } from './model-deadline.js';
import { recordNarrativeAcceptance, recordNarrativeFailure } from './failure-record.js';
import { formatWritingEvidence } from './writing-evidence.js';
import { READABILITY_EDITOR_SYSTEM, buildReadabilityEditorPrompt, verifiedReadabilityEdits } from './readability-editor.js';
import { buildSceneIntention } from './scene-intention.js';
import { isAuthoredMemoryParagraph } from './memory-marker.js';
import { planSentenceRepairs, buildSentenceEditorPrompt, sentenceReplacementVariants, SENTENCE_EDITOR_SYSTEM } from './sentence-editor.js';
import { findBrokenSentenceLinks } from './text-integrity.js';
import { createProvidedSourceMaterial, mergeProvidedMaterialHistory } from './provided-material.js';
import { applySourceItinerary } from './scene-itinerary.js';
import { SCENE_TEXT_VALIDATOR_VERSION } from '../../src/content-contract.js';
import { verifyJourneyNarrativeBindings } from './journey-occurrence.js';
import { buildProseWorkshopTask } from './prose-workshop.js';
import { compileRouteChapterWorkshop, buildRouteChapterTask } from './route-chapter-workshop.js';
import { buildJourneyRepairPlan, buildJourneyRepairRequest, assessJourneyRepairCandidate } from './journey-repair-plan.js';
import { runLocalFirstReviewedDraft } from './local-first-reviewed-draft.js';
import { runIterativeSourceReviewedDraft } from './iterative-source-reviewed-draft.js';
import { validateSourceSemanticReviewReceipt, projectSourceReviewRows } from './source-semantic-review.js';
import { compileRepairPacket, renderRepairNotes, renderRepairDraft, REPAIR_TASK_CHARACTER_LIMIT } from './repair-packet.js';
import { buildLocatedReviewRepairTask, applyLocatedReviewRepair,
  buildLocatedSentenceReviewRepairTask, applyLocatedSentenceReviewRepair } from './located-review-repair.js';
import { createReadableDraftShelf, makeReadingLevel } from './readable-draft.js';

const GENERATION_TIMEOUT_MS = 75000;
const POLISH_TIMEOUT_MS = 60000;
const USE_CLICHE_DETECTION = process.env.USE_CLICHE_DETECTION !== 'false'; // 默认启用
const CLICHE_REJECT_THRESHOLD = process.env.CLICHE_REJECT_THRESHOLD || 'high'; // high或severe会拒绝
const MAX_MODEL_CALLS_PER_SCENE = 4;

const SEMANTIC_REPAIRABLE_CODES = new Set([
  'narrative_too_short', 'narrative_under_literary_floor', 'unsupported_scene_assertion',
  'unsupported_thermal_effect', 'settled_outcome_repetition',
  'unsupported_text_fragment', 'unauthorized_relocation', 'unchosen_contact_action',
  'unchosen_tool_action', 'unchosen_pickup_action', 'unchosen_posture_action',
  'unchosen_placement_action',
  'unchosen_device_operation', 'semantic_stagnation_loop', 'cognitive_reassurance_loop',
  'semantic_conclusion_repetition', 'semantic_evidence_repetition', 'semantic_fact_restatement', 'appearance_restatement_loop',
  'narrative_summary_closure', 'dynamic_phrase_repetition', 'source_verbatim_copy',
  'future_choice_takeover', 'explanatory_overreach', 'non_action_reassurance_loop',
  'restraint_report_loop', 'body_reassurance_report', 'memory_contrast_missing', 'run_on_sentences',
  'opening_report_hook', 'memory_repetition', 'character_memory_scope', 'character_memory_overflow', 'stationary_report_loop',
  'third_person_self_reference',
  'narrative_report_voice', 'embedded_choices_in_narrative', 'simile_overuse',
  'unauthorized_term', 'unsupported_direct_observation',
]);

export function isLocallyRepairableCandidate(nextMetrics = {}, bestMetrics = {}) {
  const nextBurden = Object.values(nextMetrics.defects ?? {}).reduce((sum, amount) => sum + amount, 0);
  const bestBurden = Object.values(bestMetrics.defects ?? {}).reduce((sum, amount) => sum + amount, 0);
  const codes = Object.keys(nextMetrics.defects ?? {});
  // A 42-Han deficit is not 42 factual hallucinations. A shorter, factually
  // repaired draft may be the next unpublished editing base, never the
  // accepted scene. Otherwise the last call repeats the old invented scene.
  const nonLength = (metrics) => Object.entries(metrics.defects ?? {})
    .filter(([code]) => !['narrative_too_short', 'narrative_under_literary_floor'].includes(code))
    .reduce((sum, [, amount]) => sum + amount, 0);
  const protectedCodes = /^(?:unsupported|unauthorized|unchosen|unowned|safe_level|action_not_executed|old_hook|meta_|instruction_|source_verbatim_copy|viewpoint_drift)/u;
  const protectedRegression = Object.entries(nextMetrics.defects ?? {}).some(([code, amount]) =>
    protectedCodes.test(code) && amount > (bestMetrics.defects?.[code] || 0));
  if (protectedRegression || nextMetrics.han < (bestMetrics.han || 0) * 0.6) return false;
  const shorterButCleaner = nextMetrics.han >= 420 && (bestMetrics.han >= 620 || nextMetrics.han >= bestMetrics.han * 0.85)
    && nonLength(nextMetrics) < nonLength(bestMetrics);
  return nextMetrics.han >= 420 && (nextBurden <= bestBurden || shorterButCleaner)
    && codes.length > 0 && codes.every((code) => SEMANTIC_REPAIRABLE_CODES.has(code));
}

/** A factual deletion may cross a word-count boundary while unpublished.
 * Accept that editing progress only when EVERY non-length defect is no worse
 * and at least one is removed. The full validator still owns publication. */
export function isUnpublishedFactualProgress(previous = {}, candidate = {}) {
  if (previous.passed || candidate.han < 420 || candidate.han < (previous.han || 0) * 0.6) return false;
  const lengthCode = (code) => ['narrative_too_short', 'narrative_under_literary_floor'].includes(code);
  const remaining = Object.entries(candidate.defects ?? {}).filter(([code]) => !lengthCode(code));
  if (remaining.some(([code, amount]) => amount > (previous.defects?.[code] || 0))) return false;
  return Object.entries(previous.defects ?? {}).some(([code, amount]) =>
    !lengthCode(code) && (candidate.defects?.[code] || 0) < amount);
}

function compareWorkingRevision(previous, candidate, seen = new Set()) {
  const decision = compareRevision(previous, candidate, seen);
  if (decision.reason !== 'regression' || !isUnpublishedFactualProgress(previous, candidate)) return decision;
  return { ...decision, accepted: true, reason: 'unpublished_factual_progress', publicationReady: false };
}

export function shouldPreferPatchSubset(fullMetrics = {}, subsetMetrics = {}) {
  if (subsetMetrics.passed && !fullMetrics.passed) return true;
  if (Boolean(subsetMetrics.passed) !== Boolean(fullMetrics.passed)) return false;
  const burden = (metrics) => Object.values(metrics.defects ?? {}).reduce((sum, amount) => sum + amount, 0);
  return burden(subsetMetrics) < burden(fullMetrics)
    || burden(subsetMetrics) === burden(fullMetrics) && (subsetMetrics.score ?? 0) > (fullMetrics.score ?? 0);
}

export function ensureNarrativeParagraphs(value = '') {
  const source = String(value ?? '').trim();
  if (!source) return '';
  const existing = source.split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);
  // Authored paragraph boundaries carry scene order and edit identities.
  // A recommended paragraph count is not authority to merge a completed
  // arrival with another location or invalidate a locked-paragraph patch.
  // Only an unbroken response needs this presentation-only fallback.
  if (existing.length >= 2) return existing.join('\n\n');

  const sentences = source
    .replace(/\s*\n+\s*/gu, '')
    .match(/[^。！？；]+[。！？；]?/gu)
    ?.map((sentence) => sentence.trim())
    .filter(Boolean) ?? [];
  if (sentences.length < 5) return source;

  const targetCount = Math.min(sentences.length, Math.min(7, Math.max(6, Math.round(source.length / 150))));
  const targetLength = source.length / targetCount;
  const paragraphs = [];
  let current = '';
  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index];
    const remainingSentences = sentences.length - index;
    const remainingParagraphs = targetCount - paragraphs.length;
    if (
      current
      && current.length + sentence.length > targetLength
      && remainingSentences >= remainingParagraphs - 1
    ) {
      paragraphs.push(current);
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current) paragraphs.push(current);
  while (paragraphs.length > 9) {
    const tail = paragraphs.pop();
    paragraphs[paragraphs.length - 1] += tail;
  }
  return paragraphs.join('\n\n');
}

/**
 * 生成场景（使用 SceneCard 系统）
 * @param {Object} options
 * @returns {Promise<Object>}
 */
export async function generateSceneWithSceneCard(options) {
  if (!usesWebBestDraft(currentGenerationBudget())) return generateSceneCore(options);
  const shelf = createReadableDraftShelf();
  try { return await generateSceneCore({ ...options, onReadingCandidate: shelf.consider }); }
  catch (error) {
    // Cancellation is not a request to publish draft text. An ordinary
    // terminal quality/provider failure can retain a read-only result.
    if (options.signal?.aborted) throw error;
    const failure = error instanceof Error ? error : new Error('story_generation_failed');
    failure.storyReading = { ...makeReadingLevel(options.level), narrative: shelf.best(),
      ...(options.allowPlayableText ? { playableNarrative: shelf.best({ minimumHan: 500 }) } : {}) };
    throw failure;
  }
}

async function generateSceneCore({
  level,
  actionText,
  context,
  turnContract,
  eventConstraint = '',
  signal,
  onProgress = null,
  singleDraft = false,
  chapterDrafting = false,
  modelComplete = completeJson,
  splitDrafting = true,
  sourceRoute = null,
  writingTaskMode = 'standard',
  supportFactIdsByNode = {},
  shortSentenceReview = null,
  onDiagnostic = null,
  onReadingCandidate = null,
}) {
  if (!currentGenerationBudget()) {
    return withGenerationBudget(new GenerationBudget(), () => generateSceneWithSceneCard({
      level, actionText, context, turnContract, eventConstraint, signal, onProgress, modelComplete, splitDrafting, singleDraft, chapterDrafting, sourceRoute, writingTaskMode, supportFactIdsByNode, shortSentenceReview, onDiagnostic,
    }));
  }
  // 第一步：构建 SceneCard
  const operationBudget = currentGenerationBudget();
  const bestEffort = usesWebBestDraft(operationBudget);
  const candidateProfile = operationBudget.profile === 'reviewed-four-drafts-v1';
  if (candidateProfile && operationBudget.limits.maxProseDrafts === 0) throw operationBudget.fail('proseDrafts');
  const captureFailure = modelComplete === completeJson;
  // Real production cannot opt out of final source/action/state/grammar
  // review. Injected offline fixtures explicitly opt in to this same path.
  const shortReviewEnabled = captureFailure || shortSentenceReview === true || candidateProfile;
  const capturedDrafts = [];
  const capturedReviewResponses = [];
  let modelCalls = 0;
  const iterativeReviewEnabled = shortReviewEnabled && candidateProfile;
  const maxModelCalls = iterativeReviewEnabled ? operationBudget.limits.textCalls : MAX_MODEL_CALLS_PER_SCENE;
  const canCreate = () => modelCalls < maxModelCalls
    && operationBudget.used.textCalls < operationBudget.limits.textCalls
    && operationBudget.used.textHttp < operationBudget.limits.textHttp
    && operationBudget.remainingMs('textCalls') > 0;
  const suppliedModelComplete = modelComplete;
  modelComplete = async (options) => {
    const { retainUnpublishedResponse, ...providerOptions } = options;
    if (!canCreate()) throw operationBudget.fail('textCalls');
    const attempt = ++modelCalls;
    onProgress?.({ phase: 'model_call', attempt,
      creativeUsed: operationBudget.used.textCalls, creativeLimit: operationBudget.limits.textCalls,
      message: options.reviewStage === 'initial-draft' ? '正在定位初稿的事实、动作、语病与重复；不会重写全文…'
        : options.reviewStage === 'narrative-progress' ? '正在定位叙事重复与衔接问题；不会重新创作全文…'
        : options.reviewStage === 'source-semantic' ? '正在核对来源、行动与普通语病；不会重新创作全文…'
        : options.writingStage === 'recomposition' ? '正在依据原场景素材重写，不沿用有误的修订稿…'
        : writingTaskMode === 'route-chapters' && attempt <= 3
        ? `正在撰写行程第${attempt}/3处场景（不是重新起稿）…`
        : chapterDrafting && attempt <= 3 ? `正在续写第${attempt}/3个片段（不是重新起稿）…`
        : singleDraft && attempt === 1 ? '正在撰写完整初稿…' : !singleDraft && splitDrafting && attempt <= 2
        ? `正在写初稿${attempt === 1 ? '上半篇' : '下半篇'}（不是重新起稿）…`
        : `正在修订不合格段落（本场面已调用${attempt}/${maxModelCalls}次）…` });
    // Apply this once at the actual model boundary, including paragraph/JSON
    // editors. Never wrap independent diagnosis/final-review instructions.
    let responseMetadata = null;
    let rawResponseContent = null;
    const measuredOptions = { ...providerOptions,
      system: options.reviewStage ? options.system : buildSceneWritingSystem(options.system, sceneCard),
      onResponseEvidence: ({ content }) => { rawResponseContent = content; },
      onResponseMetadata: (metrics) => {
        responseMetadata = { ...metrics };
        if (!options.signal?.aborted) onProgress?.({ phase: 'model_response', attempt, ...metrics });
      } };
    // Local QA may retain the exact writing task and returned draft, without
    // changing the real provider identity, default review, or budget charges.
    // This callback is never part of public streaming progress events.
    await onDiagnostic?.({ stage: 'model_request', attempt,
      task: { system: measuredOptions.system, user: measuredOptions.user, outputMode: measuredOptions.outputMode,
        reviewStage: measuredOptions.reviewStage, maxTokens: measuredOptions.maxTokens, temperature: measuredOptions.temperature } });
    let response;
    try {
      options.signal?.throwIfAborted();
      response = await (captureFailure && options.outputMode === 'prose' ? completeText(measuredOptions) : suppliedModelComplete(measuredOptions));
      options.signal?.throwIfAborted();
    } catch (error) {
      if (options.reviewStage && rawResponseContent !== null) {
        await onDiagnostic?.({ stage: 'model_response_unparsed', attempt,
          reviewStage: options.reviewStage, rawContent: rawResponseContent, termination: responseMetadata });
        if (captureFailure) capturedReviewResponses.push({ attempt, reviewStage: options.reviewStage,
          rawContent: rawResponseContent, termination: responseMetadata, parseStatus: 'unparsed' });
      }
      await onDiagnostic?.({ stage: 'model_error', attempt,
        error: { code: error.code, message: error.message } });
      throw error;
    }
    await onDiagnostic?.({ stage: 'model_response', attempt, response,
      ...(options.reviewStage && rawResponseContent !== null ? { rawContent: rawResponseContent } : {}),
      ...(responseMetadata ? { termination: responseMetadata } : {}) });
    if (captureFailure) {
      if (options.reviewStage) capturedReviewResponses.push({ attempt, reviewStage: options.reviewStage,
        response, termination: responseMetadata, rawContent: rawResponseContent, parseStatus: 'parsed' });
      else capturedDrafts.push(typeof response === 'string' ? { paragraphs: response.split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean) } : response);
    }
    signal?.throwIfAborted();
    if (operationBudget.remainingMs('textCalls') <= 0) {
      // A response already in hand can still be read without authorizing
      // another provider call or using it as a committed scene.
      retainUnpublishedResponse?.(response);
      throw operationBudget.fail('textCalls_deadline');
    }
    // A closed JSON object is not proof of a completed review. Native Spark
    // non-stream success does not require finish_reason: validate the actual
    // transport's evidence, without relabeling unknown as stop. Explicit bad
    // evidence cannot fall back to a convenient outer stop. Deliberate old
    // offline doubles without metadata remain protocol fixtures only.
    const hasCompletionEvidence = responseMetadata != null
      && Object.hasOwn(responseMetadata, 'completionEvidence');
    const completedReview = hasCompletionEvidence
      ? isCompleteSparkResponseCompletion(responseMetadata.completionEvidence)
        && responseMetadata.finishReason === responseMetadata.completionEvidence.finishReason
      : responseMetadata?.finishReason === 'stop';
    if (options.reviewStage && (captureFailure || responseMetadata)
      && !completedReview) throw Object.assign(new Error('Narrative review did not finish normally'), {
      code: 'NARRATIVE_REVIEW_INCOMPLETE_TERMINATION', retryable: false,
      reviewResponse: response, reviewTermination: responseMetadata,
    });
    return response;
  };
  modelComplete.hasCapacity = canCreate;
  onProgress?.({ phase: 'building_scene_card', message: '正在构建场景设计...' });

  let sceneCard = buildSceneCardFromContext({
    level,
    actionText,
    context,
    turnContract,
    eventConstraint,
  });
  if (sourceRoute) {
    sceneCard = applySourceItinerary(sceneCard, { route: sourceRoute,
      currentNodeId: context?.currentSourceNodeId, sourcePage: level.url });
    singleDraft = true;
    chapterDrafting = false;
  } else sceneCard.writingFacts = compileSceneWritingFacts(sceneCard);
  // Explicit experiment: all action/source gates and the original shared
  // budget remain unchanged. The public game default is not switched until
  // real prose and picture paths have independently passed acceptance.
  if (writingTaskMode === 'workshop') {
    const task = buildProseWorkshopTask({ card: sceneCard, route: sourceRoute,
      supportFactIdsByNode });
    sceneCard.proseWorkshopTask = task;
    // Both initial writing and any complete rewrite share this short task.
    if (sourceRoute) sceneCard.journeyWritingTask = { ...sceneCard.journeyWritingTask,
      system: task.system, user: task.user };
    singleDraft = true;
    chapterDrafting = false;
  } else if (writingTaskMode === 'route-chapters') {
    // Not the old one-scene chapter mode. Each job is bound to one real,
    // already-settled node; all three share this operation's four-call ledger.
    const plan = compileRouteChapterWorkshop({ route: sourceRoute, card: sceneCard,
      personalWant: sceneCard.protagonist?.currentNeed,
      supportFactIdsByNode });
    sceneCard.routeChapterWorkshop = plan;
    sceneCard.writingFacts = plan.jobs.flatMap((job) => job.selectedFacts.map(({ text }) => text));
    singleDraft = true;
    chapterDrafting = false;
  } else if (writingTaskMode !== 'standard') throw new Error('UNKNOWN_WRITING_TASK_MODE');
  console.info(`[scene-gen] level=${sceneCard.levelSlug} action=${sceneCard.actionResolution?.actionKind || 'unknown'} validator=${SCENE_TEXT_VALIDATOR_VERSION}`);
  await onDiagnostic?.({ stage: 'scene_card', sceneCard });

  // One draft plus at most three focused revisions. Keep the best accepted
  // version; rejected/stagnant revisions never become the next factual source.
  onProgress?.({ phase: 'generating_narrative', attempt: 1, message: '正在生成正文...' });
  const retainScene = onReadingCandidate && ((candidate) => {
    if (!candidate?.narrative || signal?.aborted) return;
    const available = deterministicallyRepairScene(candidate, sceneCard);
    onReadingCandidate(available, inspectScene(available, level, { actionText, ...context, sceneCard }));
  });
  const retainWholeResponse = retainScene && ((response) => {
    const narrative = typeof response === 'string' ? response.trim() : readModelNarrative(response ?? {});
    if (narrative) retainScene(applySceneCardAuthority({ narrative,
      situation: completeSituationFromNarrative('', narrative) }, sceneCard));
  });
  let scene;
  try {
    scene = await generateInitialScene(sceneCard, level, context, signal, modelComplete,
      { splitDrafting, singleDraft, chapterDrafting, onProgress, retainWholeResponse });
  } catch (error) {
    const malformed = /non-JSON content|模型返回缺少必需字段|模型返回格式/u.test(error.message || '');
    const emptyProviderResponse = error.message === 'Spark Ultra returned empty content.';
    if (signal?.aborted) throw error;
    const partial = error.partialScene || null;
    retainScene?.(partial);
    if (bestEffort && writingTaskMode === 'standard' && !sourceRoute && !chapterDrafting
      && (malformed || emptyProviderResponse || error.code === 'SCENE_MODEL_TIMEOUT') && canCreate()
      && operationBudget.remainingMs('textCalls') >= 50000) {
      const task = buildCleanRecompositionTask(sceneCard, { firstResponseUnavailable: true });
      const response = await callWithDeadline((modelSignal) => modelComplete({ ...task,
        outputMode: 'prose', maxTokens: 4200, temperature: 0.4, signal: modelSignal,
        writingStage: 'recomposition', retainUnpublishedResponse: retainWholeResponse,
      }), { signal, timeoutMs: Math.min(POLISH_TIMEOUT_MS, operationBudget.remainingMs('textCalls')), label: 'initial_prose_recovery_timeout' });
      const narrative = typeof response === 'string' ? response.trim() : readModelNarrative(response);
      scene = narrative ? applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard)
        : partial || applySceneCardAuthority({}, sceneCard);
    } else {
      if (!malformed) throw error;
      console.warn('[scene-gen] 初稿格式不可用');
      scene = partial || applySceneCardAuthority({}, sceneCard);
    }
  }
  scene = deterministicallyRepairScene(scene, sceneCard);
  let inspection = inspectScene(scene, level, { actionText, ...context, sceneCard });
  // The reviewed production path keeps the FULL original and its defects.
  // Pre-deleting factual/repetitive sentences erased the diagnosis and made
  // the next writer see only a word deficit (v24 real counterexample).
  // Legacy injected editing experiments retain their old pruning path.
  const initialNarrativeBeforePrune = scene.narrative;
  if (!shortReviewEnabled) ({ scene, inspection } = applyPreflightPrunes(scene, inspection, sceneCard, level,
    { actionText, ...context, sceneCard }));
  onReadingCandidate?.(scene, inspection);
  await onDiagnostic?.({ stage: 'draft_inspection', narrative: scene.narrative,
    quality: inspection.qualityResult, passed: inspection.passed,
    contentPruningEnabled: !shortReviewEnabled });
  const preflightPruned = scene.narrative !== initialNarrativeBeforePrune;
  let bestMetrics = revisionMetrics(scene, inspection);
  const seen = new Set([bestMetrics.digest]);
  const revisions = [{ attempt: 1, stage: 'draft', accepted: true, creativeCallsUsed: modelCalls,
    ...(preflightPruned ? { deterministicPrune: true } : {}), metrics: bestMetrics }];
  let stagnant = 0;
  let repairableCandidate = null;
  let cleanupCandidate = null;
  let editorialAttempted = false;
  let expansionAttempted = false;
  let continuationAttempted = false;
  const hasEditorialSignals = () => (inspection.qualityResult?.warnings ?? [])
    .some((issue) => issue.category === 'editorial' && issue.severity === 'medium');
  for (let attempt = modelCalls + 1; !shortReviewEnabled && attempt <= MAX_MODEL_CALLS_PER_SCENE && canCreate()
    // Live play stops on the complete hard gate, not on optional pronoun or
    // target-length warnings. A passing chapter must not consume two extra
    // “failed generation” calls that often produce no measurable gain.
    && (!inspection.passed || !shortReviewEnabled && !singleDraft && !editorialAttempted && hasEditorialSignals()); attempt += 1) {
    const editorialOnly = inspection.passed;
    // Once the user's 500-Han hard floor is met, spend the next call on
    // readability, not mechanical padding. Expansion remains available while
    // repairing an unpublished under-500 draft through the normal patch path.
    const belowTargetExpansion = editorialOnly && bestMetrics.han < 680 && !expansionAttempted;
    // A barely-500-character chapter first receives a bounded expansion with
    // all other paragraphs locked.  Only after it reaches the reading target
    // may the remaining call be spent on a whole-chapter readability edit.
    if (belowTargetExpansion) expansionAttempted = true;
    if (editorialOnly && !belowTargetExpansion) editorialAttempted = true;
    // Repair a promising uncommitted candidate immediately. Waiting for slot
    // four wasted slot three repeating the already-fixed factual edit and
    // could hit stagnation before the candidate's small defect was repaired.
    const finishingCandidate = repairableCandidate;
    const revisionScene = finishingCandidate ? repairableCandidate.scene : scene;
    const revisionInspection = finishingCandidate ? repairableCandidate.inspection : inspection;
    // A long draft is not automatically ready for a whole-chapter literary
    // rewrite.  While factual/action gates still fail, patch only the bad
    // paragraphs and lock the rest; otherwise Spark tends to shorten every
    // revision and turns prose into a compliance report.  The full editor is
    // reserved for a chapter that already passes every hard gate.
    const readabilityPass = editorialOnly && !belowTargetExpansion;
    const failureCodes = belowTargetExpansion ? ['narrative_under_literary_floor']
      : editorialOnly ? revisionInspection.qualityResult.warnings.filter((issue) => issue.category === 'editorial').map((issue) => issue.code)
      : collectBlockingFailureCodes(revisionInspection.qualityResult, revisionInspection.clicheCheck);
    console.warn(
      `[scene-gen] ${editorialOnly ? '合格稿可选润色' : finishingCandidate ? '未提交候选' : '当前最佳稿'}待修订：score=${revisionInspection.qualityResult.score} `
      + `narrative=${String(revisionScene.narrative || '').length} `
      + `issues=${failureCodes.join(',') || 'unknown'}`,
    );
    onProgress?.({
      phase: 'polishing',
      attempt,
      message: `正在${attempt === 2 ? '修订事实与段落组织' : attempt === 3 ? '定向修订表达' : '完成最后的定向修订'}；保留此前有效改进。`,
      issues: failureCodes,
    });
    // Every revision must see the complete current defect set.  Hiding a
    // repetition error while focusing on movement made the next call repair
    // one line and amplify the hidden defect across the rest of the chapter.
    const hasLengthDefect = (revisionInspection.qualityResult.errors ?? [])
      .some((issue) => ['narrative_too_short', 'narrative_under_literary_floor'].includes(issue.code));
    const lengthFirstErrors = hasLengthDefect
      ? (revisionInspection.qualityResult.errors ?? []).filter((issue) => issue.code !== 'simile_overuse')
      : revisionInspection.qualityResult.errors ?? [];
    const focusedQuality = belowTargetExpansion ? {
      ...revisionInspection.qualityResult,
      errors: [...lengthFirstErrors, {
        code: 'narrative_under_literary_floor', severity: 'high',
        message: '正文虽已过硬下限，但篇幅尚不足以承载完整场面；只扩写薄弱段落至目标区。',
      }],
    } : hasLengthDefect ? { ...revisionInspection.qualityResult, errors: lengthFirstErrors }
      : revisionInspection.qualityResult;
    const blockingCodes = (focusedQuality.errors ?? [])
      .filter((issue) => ['high', 'critical'].includes(issue.severity))
      .map((issue) => issue.code);
    const revisionParagraphCount = String(revisionScene.narrative || '').split(/\n\s*\n+/u).filter(Boolean).length;
    const revisionHan = countChineseCharacters(revisionScene.narrative);
    const useContinuation = !editorialOnly && !continuationAttempted
      && blockingCodes.length === 1
      && ['narrative_too_short', 'narrative_under_literary_floor'].includes(blockingCodes[0])
      && revisionHan >= 350 && revisionHan < 620
      && revisionParagraphCount >= 5 && revisionParagraphCount < 7;
    if (useContinuation) continuationAttempted = true;
    let candidate;
    try { candidate = useContinuation
      ? await continueScene(revisionScene, sceneCard, signal, modelComplete)
      : await polishScene(
      revisionScene,
      sceneCard,
      signal,
      focusedQuality,
      revisionInspection.clicheCheck,
      modelComplete,
      { attempt, singleDraft, editorialOnly, readabilityPass, preserveDraft: editorialOnly || Boolean(finishingCandidate), previousRejected: finishingCandidate
        ? `当前是尚未通过的候选：只修列出的缺陷，不撤销已完成的改进。${revisions.at(-1)?.reason === 'repeated_candidate' ? '上次没有减少缺陷；本次必须改变问题句的内容，不能重复原补丁。' : ''}`
        : rejectedRevisionFeedback(revisions.at(-1)) },
    ); } catch (error) {
      if (signal?.aborted) throw error;
      if (editorialOnly) {
        revisions.push({ attempt, accepted: false, reason: 'optional_editorial_failed' });
        break; // A valid chapter is not lost when optional polish fails.
      }
      if (error?.code === 'GENERATION_BUDGET_EXHAUSTED') {
        revisions.push({ attempt, accepted: false, reason: 'shared_budget_finished' });
        break;
      }
      if (String(error?.code ?? '').startsWith('GENERATION_') || !/non-JSON content|模型返回格式/u.test(error.message || '')) throw error;
      revisions.push({ attempt, accepted: false, reason: 'invalid_format' });
      if (++stagnant >= 3) break;
      continue;
    }
    const proposedEdits = candidate._readabilityEdits;
    const paragraphRepair = candidate._paragraphRepair;
    candidate = deterministicallyRepairScene(candidate, sceneCard);
    let nextInspection = inspectScene(candidate, level, { actionText, ...context, sceneCard });
    ({ scene: candidate, inspection: nextInspection } = applyPreflightPrunes(candidate, nextInspection,
      sceneCard, level, { actionText, ...context, sceneCard }));
    let nextMetrics = revisionMetrics(candidate, nextInspection);
    const cleanupBlocking = (nextInspection.qualityResult?.errors ?? [])
      .filter((issue) => ['high', 'critical'].includes(issue.severity));
    if (nextMetrics.han >= 500 && cleanupBlocking.length > 0
      && cleanupBlocking.every((issue) => issue.code === 'unsupported_scene_assertion')
      && (!cleanupCandidate || cleanupBlocking.length < cleanupCandidate.blockingCount)) {
      cleanupCandidate = { scene: candidate, inspection: nextInspection, blockingCount: cleanupBlocking.length };
    }
    let decision = compareWorkingRevision(bestMetrics, nextMetrics, seen);
    if (paragraphRepair) {
      const viableSubsets = buildParagraphReplacementVariants(paragraphRepair.plan, paragraphRepair.response)
        .map(({ narrative, indices }) => {
          const subsetScene = deterministicallyRepairScene({
            narrative,
            situation: completeSituationFromNarrative('', narrative),
          }, sceneCard);
          const subsetInspection = inspectScene(subsetScene, level, { actionText, ...context, sceneCard });
          const subsetMetrics = revisionMetrics(subsetScene, subsetInspection);
          return { scene: subsetScene, inspection: subsetInspection, metrics: subsetMetrics, indices,
            decision: compareWorkingRevision(bestMetrics, subsetMetrics, seen) };
        })
        .filter((entry) => entry.decision.accepted)
        .sort((left, right) => {
          const leftBurden = Object.values(left.metrics.defects ?? {}).reduce((sum, amount) => sum + amount, 0);
          const rightBurden = Object.values(right.metrics.defects ?? {}).reduce((sum, amount) => sum + amount, 0);
          return Number(right.metrics.passed) - Number(left.metrics.passed)
            || leftBurden - rightBurden
            || right.metrics.score - left.metrics.score
            || right.indices.length - left.indices.length;
        });
      if (viableSubsets.length > 0 && (!decision.accepted || shouldPreferPatchSubset(nextMetrics, viableSubsets[0].metrics))) {
        const selected = viableSubsets[0];
        candidate = selected.scene;
        nextInspection = selected.inspection;
        nextMetrics = selected.metrics;
        decision = { ...selected.decision, reason: `accepted_patch_subset_${selected.indices.join('_')}` };
      }
    }
    if (readabilityPass && Array.isArray(proposedEdits)) {
      const readabilityVariants = buildReadabilityParagraphVariants(scene.narrative, candidate.narrative, proposedEdits)
        .map((entry) => {
          const variantScene = deterministicallyRepairScene({ narrative: entry.narrative,
            situation: completeSituationFromNarrative('', entry.narrative) }, sceneCard);
          const variantInspection = inspectScene(variantScene, level, { actionText, ...context, sceneCard });
          const metrics = revisionMetrics(variantScene, variantInspection);
          return { ...entry, scene: variantScene, inspection: variantInspection,
            metrics, decision: compareRevision(bestMetrics, metrics, seen),
            checkedEdits: verifiedReadabilityEdits(scene.narrative, variantScene.narrative, proposedEdits) };
        })
        .filter((entry) => entry.inspection.passed && entry.checkedEdits.length > 0
          && entry.metrics.han >= bestMetrics.han && entry.decision.accepted)
        .sort((left, right) => right.checkedEdits.length - left.checkedEdits.length
          || right.indices.length - left.indices.length
          || right.metrics.han - left.metrics.han);
      if (readabilityVariants.length && (!decision.accepted || !nextInspection.passed)) {
        const selected = readabilityVariants[0];
        candidate = selected.scene;
        nextInspection = selected.inspection;
        nextMetrics = selected.metrics;
        decision = { ...selected.decision, reason: 'evidence_based_editorial_subset',
          improved: [...new Set([...(selected.decision.improved ?? []), ...selected.checkedEdits.map(({ kind }) => `readability_${kind}`)])],
          editorialEvidence: selected.checkedEdits, indices: selected.indices };
      }
    }
    seen.add(nextMetrics.digest);
    revisions.push({ attempt, base: finishingCandidate ? 'uncommitted_candidate' : 'best_draft', ...decision, metrics: nextMetrics });
    // A 420-499 Han rewrite has already done most of the creative work. Keep
    // it as an unpublished repair base when every remaining fault is locally
    // addressable; restarting from a 300-character draft wastes the next slot
    // and reliably makes the weak model repeat itself.
    const semanticRepairable = isLocallyRepairableCandidate(nextMetrics, bestMetrics);
    repairableCandidate = canFinishRejectedRevision(decision) || semanticRepairable
      ? { scene: candidate, inspection: nextInspection }
      : finishingCandidate && !decision.accepted
        ? finishingCandidate
        : null;
    onProgress?.({ phase: 'revision_evaluated', attempt, accepted: decision.accepted,
      publicationReady: nextInspection.passed, reason: decision.reason, improved: decision.improved, regressed: decision.regressed });
    if (decision.accepted) {
      scene = candidate;
      inspection = nextInspection;
      bestMetrics = nextMetrics;
      stagnant = 0;
    } else if (editorialOnly && decision.reason === 'regression' && attempt < MAX_MODEL_CALLS_PER_SCENE) {
      // A whole-chapter editor can make one local factual mistake while
      // removing real repetition. Give it one more evidence-backed attempt
      // from the retained valid draft with the precise rejection reason.
      editorialAttempted = false;
      stagnant = 0;
    } else if (repairableCandidate) {
      // Merely having an unpublished candidate is not progress. Previously
      // identical invalid patches reset this counter and wasted every slot.
      if (decision.reason === 'repeated_candidate') {
        if (++stagnant >= 2) break;
      } else stagnant = 0;
    } else if (++stagnant >= 3) break;
  }

  if (!shortReviewEnabled && !inspection.passed
    && (inspection.qualityResult?.errors ?? []).some((issue) => issue.code === 'simile_overuse')) {
    const prunedNarrative = pruneExcessSimiles(scene.narrative, 4);
    if (prunedNarrative && prunedNarrative !== scene.narrative) {
      const prunedScene = deterministicallyRepairScene({ ...scene, narrative: prunedNarrative,
        situation: completeSituationFromNarrative('', prunedNarrative) }, sceneCard);
      const prunedInspection = inspectScene(prunedScene, level, { actionText, ...context, sceneCard });
      const prunedMetrics = revisionMetrics(prunedScene, prunedInspection);
      const decision = compareRevision(bestMetrics, prunedMetrics, seen);
      revisions.push({ attempt: 'simile-prune', ...decision, metrics: prunedMetrics });
      if (decision.accepted) {
        scene = prunedScene;
        inspection = prunedInspection;
        bestMetrics = prunedMetrics;
      }
    }
  }

  // If the entire four-call budget leaves only explicitly located invented
  // scene assertions, removing those complete sentences is safer than a fifth
  // creative rewrite.  Nothing is added or paraphrased, and the full validator
  // (including the 500-character floor) runs again before publication.
  if (!shortReviewEnabled && !inspection.passed) {
    const cleanupBases = [{ scene, inspection, source: 'best_draft' }];
    if (cleanupCandidate && cleanupCandidate.scene.narrative !== scene.narrative) {
      cleanupBases.push({ ...cleanupCandidate, source: 'uncommitted_candidate' });
    }
    for (const base of cleanupBases) {
      const sentencePruned = pruneLocatedUnsupportedSentences(base.scene, base.inspection, sceneCard);
      const cleanupRoot = sentencePruned || base.scene;
      const cleanupRootInspection = sentencePruned
        ? inspectScene(cleanupRoot, level, { actionText, ...context, sceneCard }) : base.inspection;
      const candidates = [
        { scene: cleanupRoot, inspection: cleanupRootInspection, removedParagraphs: [] },
        ...buildLocatedRedundancyPrunes(cleanupRoot, cleanupRootInspection, sceneCard)
          .map((entry) => ({ ...entry, inspection: inspectScene(entry.scene, level, { actionText, ...context, sceneCard }) })),
      ];
      const passed = candidates.find((entry) => entry.inspection.passed);
      revisions.push({ attempt: 'deterministic-prune', accepted: Boolean(passed),
        base: base.source,
        reason: passed ? 'removed_located_unsupported_or_redundant_text' : 'prune_did_not_pass',
        ...(passed?.removedParagraphs?.length ? { removedParagraphs: passed.removedParagraphs } : {}),
        metrics: revisionMetrics(passed?.scene || cleanupRoot, passed?.inspection || cleanupRootInspection) });
      if (passed) {
        scene = passed.scene;
        inspection = passed.inspection;
        bestMetrics = revisionMetrics(scene, inspection);
        break;
      }
    }
  }

  let sourceReviewDiagnostic = null;
  let sourceReviewReceipt = null;
  if (shortReviewEnabled) {
    const remainingCalls = () => canCreate() ? Math.min(maxModelCalls - modelCalls,
      operationBudget.limits.textCalls - operationBudget.used.textCalls,
      operationBudget.limits.textHttp - operationBudget.used.textHttp) : 0;
    // One complete draft has three normal web calls left. Find the semantic
    // defects alongside local ones, then reserve one edit and one review of
    // the edited body. Making a third draft before discovering the defects
    // cannot fix them. A badly incomplete draft still uses local recovery.
    const reserveRepairPair = !iterativeReviewEnabled && writingTaskMode === 'standard' && !sourceRoute
      && !chapterDrafting && countChineseCharacters(scene.narrative) >= 500 && remainingCalls() >= 3;
    const adaptiveReview = iterativeReviewEnabled && (usesWebAdaptiveReview(operationBudget) || bestEffort);
    const runReviewed = iterativeReviewEnabled || reserveRepairPair
      ? runIterativeSourceReviewedDraft : runLocalFirstReviewedDraft;
    const performReviewedEdit = async ({ task, base, inspectShortened, recomposing = false, compact = false }) => {
      await onDiagnostic?.({ stage: 'review_repair_scope', mode: task.editUnit === 'sentence' ? 'located-sentences'
        : task.plan ? 'located-paragraphs' : recomposing ? 'source-recomposition' : 'whole-scene',
        ...(compact ? { recovery: 'short-output-after-timeout' } : {}),
        targets: task.plan?.targets, originalHan: countChineseCharacters(base.narrative),
        promptCharacters: sceneWritingPromptCharacters(task, sceneCard),
        narrativeSha256: task.plan?.narrativeSha256 });
      const response = await callWithDeadline((modelSignal) => modelComplete({
        system: task.system, user: task.user, ...(task.plan ? {} : { outputMode: 'prose' }),
        ...(recomposing ? { writingStage: 'recomposition' } : {}),
        maxTokens: compact ? Math.min(4200, Math.max(760,
          240 + task.plan.spans.reduce((count, span) => count + span.original.length * 3 + 80, 0))) : 4200,
        temperature: task.plan ? 0.28 : 0.4,
        signal: modelSignal,
        // A writer's transport retries cannot consume the independent audit.
        ...(bestEffort ? { reserveFinalReviewHttp: true } : {}),
        retainUnpublishedResponse: onReadingCandidate && ((received) => {
          const result = assembleSourceReviewRepairResponse(task, received ?? {}, sceneCard, { inspectShortened });
          const candidate = result.unpublishedScene ?? result.scene;
          if (candidate?.narrative) onReadingCandidate(candidate,
            inspectScene(candidate, level, { actionText, ...context, sceneCard }));
        }),
      }), { signal, timeoutMs: Math.min(POLISH_TIMEOUT_MS, operationBudget.remainingMs('textCalls')), label: 'source_semantic_repair_timeout' });
      const { scene: assembled, assembly, unpublishedScene } = assembleSourceReviewRepairResponse(task, response, sceneCard,
        { inspectShortened });
      const candidate = unpublishedScene ?? assembled;
      if (assembly) await onDiagnostic?.({ stage: 'located_repair_assembly', valid: assembly.valid,
        reason: assembly.reason, appliedParagraphs: assembly.appliedParagraphs,
        appliedSentences: assembly.appliedSentences,
        minimumHan: task.plan.minimumNarrativeHan, candidateHan: assembly.candidateHan,
        inspectedUnpublished: Boolean(unpublishedScene) });
      const candidateInspection = inspectScene(candidate, level, { actionText, ...context, sceneCard });
      onReadingCandidate?.(candidate, candidateInspection);
      await onDiagnostic?.({ stage: 'repair_inspection', narrative: candidate.narrative,
        quality: candidateInspection.qualityResult, passed: candidateInspection.passed,
        contentPruningEnabled: false });
      return { scene: candidate, inspection: candidateInspection, unpublishedOnly: Boolean(unpublishedScene) };
    };
    const canRecomposeEntry = !iterativeReviewEnabled && !reserveRepairPair && writingTaskMode === 'standard' && !sourceRoute
      && isEntryObservation({ actionText, context });
    const makeRepairTask = ({ scene: base, inspection: baseInspection, issues, sourceIssues, reviewPlan,
      draftAttempt, maxDrafts, previousAttempt }, compact = false) => buildSourceReviewRepairTask(sceneCard, base,
      baseInspection, issues, reviewPlan, sourceIssues,
      iterativeReviewEnabled ? { draftAttempt, maxDrafts, previousAttempt, compact } : null);
    const reviewed = await runReviewed({ card: sceneCard, scene, inspection, signal, onDiagnostic, onProgress,
      maxDrafts: iterativeReviewEnabled ? operationBudget.limits.maxProseDrafts : reserveRepairPair ? 2 : undefined,
      remainingCalls, reserveRepairPair: reserveRepairPair || adaptiveReview, bestEffort, onReadingCandidate,
      request: (task) => callWithDeadline((modelSignal) => modelComplete({ ...task,
        signal: modelSignal }), {
        signal, timeoutMs: Math.min(45000, operationBudget.remainingMs('textCalls')), label: 'source_semantic_review_timeout',
      }),
      repair: input => performReviewedEdit({ base: input.scene, inspectShortened: !input.reviewPlan, task: makeRepairTask(input) }),
      recomposeQuietly: !bestEffort || writingTaskMode !== 'standard' || sourceRoute || chapterDrafting ? null : input => {
        if (operationBudget.remainingMs('textCalls') < 50000) return null;
        const task = buildCleanRecompositionTask(sceneCard, { errors: input.inspection.qualityResult.errors });
        return sceneWritingPromptCharacters(task, sceneCard) <= REPAIR_TASK_CHARACTER_LIMIT
          ? performReviewedEdit({ task, base: input.scene, recomposing: true }) : null;
      },
      recoverTimedRepair: !adaptiveReview || sourceRoute ? null : input => {
        // Leave real time for two provider replies. Don't spend remaining
        // calls on a new full draft or an unreviewable repair at the deadline.
        if (operationBudget.remainingMs('textCalls') < 45000) return null;
        const task = makeRepairTask(input, true);
        if (task?.editUnit === 'sentence') return {
          mode: 'located-sentences', run: () => performReviewedEdit({ base: input.scene, task, compact: true }),
        };
        // A badly mixed scene may have no sound sentence-only patch. On an
        // actual entry with bound facts and time for a whole new response,
        // use the clean material, not a second copy of the interrupted task.
        if (writingTaskMode !== 'standard' || chapterDrafting || !isEntryObservation({ actionText, context })
          || !sceneCard.sourceScope?.location || !sceneCard.writingFacts?.length
          || operationBudget.remainingMs('textCalls') < 90000) return null;
        const replacement = buildEntryRecompositionTask(sceneCard, {
          regressed: input.inspection.qualityResult.errors.map(({ code }) => code),
        });
        if (sceneWritingPromptCharacters(replacement, sceneCard) > REPAIR_TASK_CHARACTER_LIMIT) return null;
        return { mode: 'source-recomposition',
          run: () => performReviewedEdit({ task: replacement, base: input.scene, recomposing: true }) };
      },
      recompose: !canRecomposeEntry ? undefined : ({ scene: base, failedRevision }) => {
        const task = buildEntryRecompositionTask(sceneCard, failedRevision);
        if (sceneWritingPromptCharacters(task, sceneCard) > REPAIR_TASK_CHARACTER_LIMIT) return null;
        return performReviewedEdit({ task, base, recomposing: true });
      },
    });
    scene = reviewed.scene;
    inspection = reviewed.inspection;
    sourceReviewDiagnostic = reviewed.diagnostic;
    sourceReviewReceipt = reviewed.receipt;
    revisions.push({ attempt: 'source-semantic-review', stage: 'progress-repair-final-source-review',
      accepted: inspection.passed && sourceReviewDiagnostic.publicationReady,
      ...sourceReviewDiagnostic });
  }

  const ensureTextDeadline = () => {
    signal?.throwIfAborted();
    if (operationBudget.remainingMs('textCalls') <= 0) throw Object.assign(operationBudget.fail('textCalls_deadline'), {
      modelCalls, maxModelCalls, rejectedNarrative: scene.narrative, revisions,
    });
  };
  ensureTextDeadline();
  if (!inspection.passed) {
    if (captureFailure) await recordNarrativeFailure({ levelSlug: level.slug, actionText, sceneCard, scene,
      revisions, quality: inspection.qualityResult, drafts: capturedDrafts, reviewResponses: capturedReviewResponses });
    console.warn(`[scene-gen] 最终硬门拒绝详情\n${formatSimplifiedQualityReport(inspection.qualityResult)}`);
    const error = new Error('文本在有限修订后仍未达到展示标准');
    error.code = 'SCENE_TEXT_HARD_FAILURE';
    error.qualityResult = inspection.qualityResult;
    error.modelCalls = modelCalls;
    error.maxModelCalls = maxModelCalls;
    if (sourceReviewDiagnostic?.draftCount) error.proseDraftCount = sourceReviewDiagnostic.draftCount;
    error.rejectedNarrative = scene.narrative; // diagnostic scripts only; never published as a turn
    error.revisions = revisions;
    error.budget = operationBudget.snapshot();
    throw error;
  }

  const qualityResult = inspection.qualityResult;
  scene._clicheCheck = inspection.clicheCheck;

  // 第三步：服务器补充其他字段
  onProgress?.({ phase: 'enriching', message: '正在补充场景信息...' });

  const enrichedScene = enrichSceneWithServerFields(scene, sceneCard, level, context);
  if (shortReviewEnabled && !validateSourceSemanticReviewReceipt(sourceReviewReceipt, sceneCard, enrichedScene.narrative).valid) {
    throw Object.assign(new Error('Final narrative changed after source review'), {
      code: 'SCENE_TEXT_HARD_FAILURE', modelCalls, maxModelCalls,
      rejectedNarrative: enrichedScene.narrative, qualityResult, revisions, budget: operationBudget.snapshot(),
    });
  }
  // Injected legacy experiments without final review cannot mint memories.
  const memoryProposal = shortReviewEnabled
    ? proposeCharacterMemories(enrichedScene.narrative, sceneCard.protagonist, sourceReviewReceipt?.memoryDecision) : undefined;
  if (memoryProposal) enrichedScene.characterMemoryProposal = memoryProposal;
  if (captureFailure) await recordNarrativeAcceptance({ levelSlug: level.slug, actionText, sceneCard, scene,
    revisions, quality: qualityResult, drafts: capturedDrafts, reviewResponses: capturedReviewResponses });
  ensureTextDeadline();

  // 返回完整场景
  return {
    ...enrichedScene,
    _sceneCard: sceneCard, // 保留 SceneCard 供图片生成使用
    _qualityResult: qualityResult,
    _revisionHistory: revisions,
    ...(sourceReviewDiagnostic ? { _sourceSemanticReview: sourceReviewDiagnostic, _sourceSemanticReceipt: sourceReviewReceipt } : {}),
  };
}

const SCENE_RESTRUCTURE_CODES = new Set([
  'narrative_report_voice', 'abstract_report_dense', 'restraint_report_loop', 'stationary_report_loop',
  'non_action_reassurance_loop', 'body_reassurance_report', 'body_anatomy_scatter',
  'semantic_stagnation_loop', 'semantic_conclusion_repetition', 'semantic_evidence_repetition',
  'semantic_fact_restatement', 'narrative_summary_closure', 'cognitive_reassurance_loop',
  'memory_repetition', 'dynamic_phrase_repetition', 'action_microloop',
]);

function hasBlockingClicheFinding(check) {
  if (!USE_CLICHE_DETECTION || !check) return false;
  const high = severity => severity === 'high' || severity === 'severe';
  return (CLICHE_REJECT_THRESHOLD === 'high' && high(check.cliches?.severity))
    || (CLICHE_REJECT_THRESHOLD === 'severe' && check.cliches?.severity === 'severe')
    || high(check.mechanical?.severity);
}

export function sourceReviewRepairScope(packet, inspection = {}) {
  const boundRelation = packet.progress.some(issue => ['repeat', 'link'].includes(issue.kind)
    && !issue.unbound && issue.firstParagraphs.length && issue.secondParagraphs.length);
  return boundRelation || hasBlockingClicheFinding(inspection.clicheCheck)
    || packet.program.some(issue => SCENE_RESTRUCTURE_CODES.has(issue.code))
    ? 'scene-restructure' : 'local-repair';
}

// This is a different writing task, not a repetition of the original repair:
// no rejected prose or violations' examples are supplied as inspiration.
export function buildEntryRecompositionTask(card, failedRevision) {
  const regressed = failedRevision?.regressed || [];
  const dangers = regressed.some(code => ['safe_level_forced_threat', 'unauthorized_term'].includes(code));
  const action = regressed.some(code => /^(?:unauthorized_relocation|unchosen_|unowned_)/u.test(code));
  const focus = dangers ? '不以虚构危险、危险已经解除或安全结论制造转折。'
    : action ? '用新的观察推进，不靠人物走动、碰东西来推进。' : '只用所见证据形成主观判断，不把判断写成楼层规则。';
  return { system: SCENE_PROSE_SYSTEM, plan: null,
    user: `按原场景材料另写这次入场。第一人称，目标1000至1400汉字；只交完整正文，段间空行。取两三个不同的有据细节，逐个改变我对眼前的理解；不是巡视或说明哪些事没做。落点停在眼前一个具体细节。${focus}不必写往事。\n${buildSingleSceneMaterials(card).writerText}` };
}

export function buildCleanRecompositionTask(card, { errors = [], firstResponseUnavailable = false } = {}) {
  const flaws = new Set(errors.map(issue => issue.code));
  const fracturedMemory = [...flaws].some(code => /(?:^character_memory_|^memory_repetition$)/u.test(code));
  // When a draft's past keeps bleeding into this level, give this independent
  // rewrite ONE bounded task. Do not simultaneously ask it to invent a better
  // memory elsewhere in its source packet. Existing verified game state is
  // untouched; only optional cues for this prospective output are withheld.
  const memoryRule = fracturedMemory ? '本稿全在眼前，不写往事、不引未在场的人说话。' : '';
  const materialCard = fracturedMemory && card.protagonist ? { ...card, requiresMemoryContrast: false,
    protagonist: { ...card.protagonist, memoryPolicy: '', memoryCueKind: '', memoryCue: '' } } : card;
  const hints = [
    [...flaws].some(code => /^(?:unchosen|unauthorized|unowned|future_choice_takeover)/u.test(code)) ? '只写玩家已执行的行动，不试踩、不替玩家移动或拿取。' : '',
    [...flaws].some(code => /^(?:unsupported|source_|known_review_)/u.test(code)) ? '选有据的现场细节；不为开头或结尾补物件、触感或安全结论。' : '',
    [...flaws].some(code => /memory|repetition|report/u.test(code)) ? '不要换词重说同一个判断。' : '',
  ].join('');
  return { system: SCENE_PROSE_SYSTEM, user: `${firstResponseUnavailable ? '写这一轮完整冒险正文。' : '保留本轮结算，按独立事实另写这一场。'}第一人称；1000至1400汉字，段间空行，无标题或说明。让不同的可见事实改变一次判断，结尾留一个具体印象。${memoryRule}${hints}\n${buildSingleSceneMaterials(materialCard).writerText}` };
}

/** Both production profiles use the same real local-edit boundary. The
 * previous "local repair" prompt still requested a full prose response,
 * which let a weak writer shrink correct paragraphs on every attempt. */
export function buildSourceReviewRepairTask(card, scene, inspection, issues = [], reviewPlan = null, sourceIssues = [], iteration = null) {
  const packet = compileRepairPacket(scene.narrative, inspection, issues);
  if (!packet.progress.length && !hasBlockingClicheFinding(inspection.clicheCheck)) {
    const ids = new Set([...issues, ...sourceIssues].flatMap(issue => issue.sourceIds || []));
    const evidence = (reviewPlan?.sources || []).filter(source => ids.has(source.id));
    const localInput = { narrative: scene.narrative, packet, inspection,
      material: card.proseWorkshopTask || card.journeyWritingTask
        ? buildSingleScenePrompt(card) : buildSingleSceneMaterials(card).writerText,
      evidence: evidence.length ? projectSourceReviewRows(evidence).text : '',
      compact: iteration?.compact === true,
      previous: iteration?.previousAttempt ? `上次修订${iteration.previousAttempt.accepted === true ? '已保留' : '未保留'}：${iteration.previousAttempt.reason}。只修当前保留稿的指定问题，不重做未指定段落。` : '',
    };
    const sentenceTask = buildLocatedSentenceReviewRepairTask(localInput);
    if (sentenceTask && sceneWritingPromptCharacters(sentenceTask, card) <= REPAIR_TASK_CHARACTER_LIMIT) return { ...sentenceTask, editUnit: 'sentence' };
    if (iteration?.compact) return null;
    if (sourceReviewRepairScope(packet, inspection) === 'local-repair') {
      const task = buildLocatedReviewRepairTask(localInput);
      if (task && sceneWritingPromptCharacters(task, card) <= REPAIR_TASK_CHARACTER_LIMIT) return task;
    }
  }
  if (iteration?.compact) return null;
  return { system: SCENE_PROSE_SYSTEM,
    user: buildSourceReviewRepairPrompt(card, scene, inspection, issues, reviewPlan, sourceIssues, iteration), plan: null };
}

export function assembleSourceReviewRepairResponse(task, response, card, { inspectShortened = false } = {}) {
  const assembly = task.editUnit === 'sentence' ? applyLocatedSentenceReviewRepair(task.plan, response, { inspectShortened })
    : task.plan ? applyLocatedReviewRepair(task.plan, response, { inspectShortened }) : null;
  const narrative = assembly ? assembly.narrative
    : typeof response === 'string' ? response.trim() : readModelNarrative(response);
  const draft = { narrative, situation: completeSituationFromNarrative('', narrative) };
  // Global reflow/normalization can move a repaired first paragraph into a
  // locked second paragraph. Inspect the exact locally assembled chapter;
  // invalid instructions or wording stay visible to the existing hard gates.
  return { assembly, scene: task.plan ? applySceneCardAuthority(draft, card)
    : deterministicallyRepairScene(draft, card),
    ...(assembly?.unpublishedNarrative ? { unpublishedScene: applySceneCardAuthority({
      narrative: assembly.unpublishedNarrative,
      situation: completeSituationFromNarrative('', assembly.unpublishedNarrative),
    }, card) } : {}) };
}

export function buildSourceReviewRepairPrompt(card, scene, inspection, issues = [], reviewPlan = null, sourceIssues = [], iteration = null) {
  const ids = new Set([...issues, ...sourceIssues].flatMap((issue) => issue.sourceIds || []));
  const evidence = (reviewPlan?.sources || []).filter((source) => ids.has(source.id));
  const packet = compileRepairPacket(scene.narrative, inspection, issues);
  const mechanical = inspection.clicheCheck && !inspection.passed
    && (inspection.clicheCheck.cliches?.count > 0 || inspection.clicheCheck.mechanical?.count > 0)
    ? { cliches: inspection.clicheCheck.cliches, mechanical: inspection.clicheCheck.mechanical } : null;
  const scope = sourceReviewRepairScope(packet, inspection);
  const responsibility = scope === 'scene-restructure'
    ? '这是同一场面的结构性修订，可重排、合并或重写全篇，不要求保留原段序、句式或没有依据的旧判断。先修关系与重复，不只补字。明确宣称的心理因果须在文中站得住，不靠“反而”等词充当转折。回忆可留可删，留下须照亮当下，不为凑字增往事。不强迫静景转危，也不替玩家继续行动。'
    : '这是同一篇正文的局部修订，不另起故事。修正已定位的错误或不足，保留其余有效叙述；不凭空增加剧情或心理转折，也不以换同义词冒充修复。';
  // Standard writing and editing share authoritative DATA, not another
  // copy of the first-draft organization brief. Private experiments retain
  // their original complete task instead of silently losing special scope.
  const material = card.proseWorkshopTask || card.journeyWritingTask
    ? buildSingleScenePrompt(card) : buildSingleSceneMaterials(card).writerText;
  const previous = iteration?.previousAttempt;
  const short = packet.program.some(issue => issue.code === 'narrative_under_literary_floor')
    ? `上稿${countChineseCharacters(scene.narrative)}汉字；补足不同的有据观察和人物反应，不重复原来的结论。\n` : '';
  const iterationNote = previous ? `上次修订的实测结果：${JSON.stringify({ reason: previous.reason,
    improved: previous.improved, regressed: previous.regressed,
    consecutiveNoImprovement: previous.consecutiveNoImprovement })}。这是本次所保留稿的完整问题，不重复上一失败改法；仅换词不算减少缺陷。\n` : '';
  const prompt = `${responsibility}\n保持1000至1400汉字目标，第一人称，自然分段。一次返回完整正文，不写标题、选项或修改解释，不输出段号。结尾留一个此刻有分量的细节，不再巡视全景，不用守规说明或下一步决定收口。\n`
    + short
    + iterationNote
    + `以下是本次事实、结算和人物材料，不是段落顺序：\n${material}\n`
    + `需同时修复的完整问题清单（P为下方原稿段号，原始details仅定位、不反复抄正文）：\n${renderRepairNotes(packet)}\n`
    + (mechanical ? `机械叙述诊断：${JSON.stringify(mechanical)}\n` : '')
    + (evidence.length ? `这些问题对应的原始来源：\n${projectSourceReviewRows(evidence).text}\n` : '')
    + `待修完整原稿（仅此一份；含上述缺陷，不是事实来源；段号不属于正文）：\n${renderRepairDraft(packet)}`;
  if (sceneWritingPromptCharacters({ system: SCENE_PROSE_SYSTEM, user: prompt }, card) > REPAIR_TASK_CHARACTER_LIMIT) throw Object.assign(new Error('修订输入超过单次可用长度，已保留原稿并停止；不会截断缺陷或反复重写。'), {
    code: 'SCENE_TEXT_HARD_FAILURE', retryable: false, rejectedNarrative: scene.narrative,
    qualityResult: { ...inspection.qualityResult, valid: false, errors: [...(inspection.qualityResult?.errors || []),
      { code: 'repair_task_capacity', severity: 'high', message: '修订资料超过有界输入，未请求模型。' }] },
  });
  return prompt;
}

export function buildSceneContinuationPrompt(scene, sceneCard, paragraphsToAdd = 2) {
  const facts = (sceneCard.writingFacts ?? sceneCard.developmentFacts ?? []).filter(Boolean).slice(0, 8);
  const paragraphs = String(scene.narrative || '').split(/\n\s*\n+/u).filter(Boolean);
  return `续写同一场面，只写后续${paragraphsToAdd}个自然段，合计220至340个汉字。不要重写或概述前文。第一人称“我”；玩家本轮动作已经完成，不再让人物移动、触碰或使用物品。让一项尚未写透的现场事实改变人物的感受，以一幅具体画面收尾。
确知材料：${facts.join('；') || '沿用前文已确知的现场'}
前文：${paragraphs.join('\n\n')}
只返回JSON：{"paragraphs":["新段一","新段二"]}。`;
}

async function continueScene(scene, sceneCard, signal, modelComplete) {
  const paragraphs = String(scene.narrative || '').split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);
  const paragraphsToAdd = Math.min(2, 7 - paragraphs.length);
  if (paragraphsToAdd < 1) return scene;
  const response = await callWithDeadline((modelSignal) => modelComplete({
    system: '你写第一人称中文生存小说的后续段落。内容具体，有事件和人物判断。只输出指定的JSON，不重复已有段落。',
    user: buildSceneContinuationPrompt(scene, sceneCard, paragraphsToAdd),
    maxTokens: 1800, temperature: 0.48, signal: modelSignal,
  }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'scene_continuation_timeout' });
  const additions = response?.paragraphs;
  if (!Array.isArray(additions) || additions.length < 1 || additions.length > paragraphsToAdd
    || additions.some((part) => typeof part !== 'string' || !part.trim() || /\n\s*\n/u.test(part))) return scene;
  const additionText = additions.map((part) => part.trim()).join('\n\n');
  if (countChineseCharacters(additionText) < 120 || countChineseCharacters(additionText) > 420) return scene;
  const narrative = [...paragraphs, ...additions.map((part) => part.trim())].join('\n\n');
  return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
}

export function buildReadabilityParagraphVariants(before = '', after = '', edits = []) {
  const original = String(before).split(/\n\s*\n+/u).map((text) => text.trim()).filter(Boolean);
  const revised = String(after).split(/\n\s*\n+/u).map((text) => text.trim()).filter(Boolean);
  if (original.length < 6 || original.length !== revised.length || !Array.isArray(edits)) return [];
  const eligible = original.map((text, index) => ({ index, text }))
    .filter(({ index, text }) => text !== revised[index]
      && edits.some((edit) => typeof edit?.quote === 'string' && text.includes(edit.quote)
        && !revised[index].includes(edit.quote)))
    .map(({ index }) => index)
    .slice(0, 6);
  const minimumHan = Math.max(500, Math.floor(countChineseCharacters(before) * 0.9));
  const variants = [];
  const masks = [];
  for (let position = 0; position < eligible.length; position += 1) masks.push(1 << position);
  for (let left = 0; left < eligible.length; left += 1) {
    for (let right = left + 1; right < eligible.length; right += 1) masks.push((1 << left) | (1 << right));
  }
  for (const mask of masks) {
    const paragraphs = [...original];
    const indices = [];
    eligible.forEach((index, position) => {
      if (!(mask & (1 << position))) return;
      paragraphs[index] = revised[index];
      indices.push(index);
    });
    const narrative = paragraphs.join('\n\n');
    if (countChineseCharacters(narrative) >= minimumHan) variants.push({ narrative, indices });
  }
  return variants.sort((left, right) => right.indices.length - left.indices.length);
}

export function pruneLocatedUnsupportedSentences(scene, inspection, sceneCard = {}, { allowPartial = false } = {}) {
  const blocking = (inspection?.qualityResult?.errors ?? [])
    .filter((issue) => ['high', 'critical'].includes(issue.severity));
  const prunableCodes = new Set([
    'unsupported_scene_assertion', 'unauthorized_relocation', 'future_choice_takeover',
    'unchosen_contact_action', 'unchosen_tool_action', 'unchosen_pickup_action',
    'unchosen_posture_action', 'unchosen_device_operation',
    'non_action_reassurance_loop', 'restraint_report_loop', 'awkward_prose',
    'narrative_report_voice',
  ]);
  const prunable = blocking.filter((issue) => prunableCodes.has(issue.code));
  const safeCompanions = new Set([...prunableCodes, 'semantic_evidence_repetition', 'semantic_fact_restatement',
    'narrative_too_short', 'narrative_under_literary_floor']);
  if (!prunable.length || !allowPartial && blocking.some((issue) => !safeCompanions.has(issue.code))) return null;
  const located = prunable.flatMap((issue) => issue.details ?? []).filter((detail) => typeof detail === 'string' && detail.length >= 4);
  const locatedFragments = blocking.filter((issue) => issue.code === 'unsupported_scene_assertion')
    .flatMap((issue) => issue.unsupportedDetails ?? [])
    .filter((detail) => detail?.pruneMode === 'clause' && typeof detail.evidence === 'string'
      && typeof detail.fragment === 'string' && detail.fragment.length >= 2);
  if (!located.length) return null;
  let removed = 0;
  const sourceParagraphs = String(scene?.narrative || '').split(/\n\s*\n+/u);
  const paragraphs = sourceParagraphs.map((paragraph) => {
    const sentences = paragraph.match(/[^。！？!?]+[。！？!?]?/gu) ?? [paragraph];
    const cleaned = sentences.map((sentence) => {
      const plain = sentence.replace(/[。！？!?]+$/u, '').trim();
      const reject = located.some((detail) => plain.includes(detail) || detail.includes(plain));
      if (!reject) return sentence;
      const clauseDetails = locatedFragments.filter((detail) => plain.includes(detail.evidence)
        || detail.evidence.includes(plain));
      let repaired = sentence;
      for (const detail of clauseDetails) {
        const ending = repaired.match(/[。！？!?]$/u)?.[0] || '。';
        const clauses = repaired.replace(/[。！？!?]$/u, '').split(/[，；]/u).map((part) => part.trim()).filter(Boolean);
        const kept = clauses.filter((clause) => !clause.includes(detail.fragment));
        repaired = kept.length ? `${kept.join('，')}${ending}` : '';
      }
      repaired = repaired.replace(/，{2,}/gu, '，').replace(/^，|(?:，)(?=[。！？!?]?$)/gu, '').trim();
      if (clauseDetails.length && countChineseCharacters(repaired) >= 8 && repaired !== sentence
        && !findBrokenSentenceLinks(repaired).length) {
        removed += 1;
        return repaired;
      }
      removed += 1;
      return '';
    }).filter(Boolean).join('').trim();
    // A completely unsupported paragraph has no truthful text to lock.
    // Removing it is not publication: the caller rechecks the WHOLE scene,
    // including length, links, action execution and factual scope.
    return cleaned;
  }).filter(Boolean);
  if (!removed) return null;
  const narrative = paragraphs.join('\n\n');
  return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
}

export function buildLocatedRedundancyPrunes(scene, inspection, sceneCard = {}, { allowPartial = false } = {}) {
  const blocking = (inspection?.qualityResult?.errors ?? [])
    .filter((issue) => ['high', 'critical'].includes(issue.severity));
  if (!blocking.length || !allowPartial
    && blocking.some((issue) => !['semantic_evidence_repetition', 'semantic_fact_restatement', 'stationary_report_loop'].includes(issue.code))) return [];
  const paragraphs = String(scene?.narrative || '').split(/\n\s*\n+/u).map((text) => text.trim()).filter(Boolean);
  const implicated = new Set();
  const withinParagraph = [];
  const results = [];
  if (blocking.some((issue) => issue.code === 'stationary_report_loop')) {
    let retained = false;
    const shortened = paragraphs.map((paragraph) => paragraph.replace(/(^|[。！？])我(?:仍)?(?:停在|站在|留在|站定在)[^。！？；，]{0,12}，/gu, (clause, boundary) => {
      if (!retained) { retained = true; return clause; }
      return boundary;
    }));
    const narrative = shortened.join('\n\n');
    if (narrative !== scene.narrative && countChineseCharacters(narrative) >= 620) {
      results.push({ removedSentences: [], scene: applySceneCardAuthority({ narrative,
        situation: completeSituationFromNarrative('', narrative) }, sceneCard) });
    }
  }
  for (const issue of blocking) {
    if (!['semantic_evidence_repetition', 'semantic_fact_restatement'].includes(issue.code)) continue;
    for (const detail of issue.details ?? []) {
      const indices = Array.isArray(detail?.paragraphIndices) ? detail.paragraphIndices : [];
      if (indices.length >= 2 && indices[0] === indices[1] && Number.isInteger(indices[0])) {
        withinParagraph.push({ index: indices[0], terms: [...new Set((detail.commonTerms ?? []).flat().filter(Boolean))] });
        continue;
      }
      // The first occurrence carries the source fact; only later repetitions
      // are deletion candidates. Memory paragraphs are never pruned.
      indices.slice(1).forEach((index) => {
        if (Number.isInteger(index) && index > 0 && index < paragraphs.length
          && !isAuthoredMemoryParagraph(paragraphs[index], sceneCard.protagonist?.memoryCue)) implicated.add(index);
      });
      // Prefer deleting only the later sentence that restates the earlier
      // paragraph. Whole-paragraph deletion is a fallback and often throws a
      // sound 550-character chapter below the public floor.
      const laterIndices = [...new Set(indices.slice(1))];
      const repeatedTerms = [...new Set((detail.commonTerms ?? []).flat().filter(Boolean))];
      for (const index of laterIndices) {
        const paragraph = paragraphs[index];
        if (!paragraph || !repeatedTerms.length) continue;
        const sentences = paragraph.match(/[^。！？!?]+[。！？!?]?/gu)?.map((text) => text.trim()).filter(Boolean) ?? [];
        const ranked = sentences.map((text, position) => ({ position,
          hits: repeatedTerms.filter((term) => text.includes(term)).length }))
          .filter(({ position, hits }) => hits >= Math.min(2, repeatedTerms.length)
            && !isAuthoredMemoryParagraph(sentences[position], sceneCard.protagonist?.memoryCue))
          .sort((left, right) => right.hits - left.hits || right.position - left.position);
        if (!ranked.length || sentences.length < 2) continue;
        const shortened = sentences.filter((_, position) => position !== ranked[0].position).join('');
        if (countChineseCharacters(shortened) < 20) continue;
        const next = [...paragraphs];
        next[index] = shortened;
        const narrative = next.join('\n\n');
        if (countChineseCharacters(narrative) < 500) continue;
        results.push({ removedSentences: [{ paragraphIndex: index, sentenceIndex: ranked[0].position }],
          scene: applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard) });
      }
    }
  }
  const indices = [...implicated].sort((left, right) => right - left);
  // At most two whole redundant paragraphs may be removed. Every candidate
  // still has to retain six paragraphs, 500 Han characters, the chosen
  // action, source grounding and all other quality gates.
  const combinations = [];
  indices.forEach((index) => combinations.push([index]));
  for (let left = 0; left < indices.length; left += 1) {
    for (let right = left + 1; right < indices.length; right += 1) combinations.push([indices[left], indices[right]]);
  }
  for (const removedParagraphs of combinations) {
    const removed = new Set(removedParagraphs);
    const kept = paragraphs.filter((_, index) => !removed.has(index));
    const narrative = kept.join('\n\n');
    if (kept.length < 6 || countChineseCharacters(narrative) < 500) continue;
    results.push({ removedParagraphs: [...removedParagraphs].sort((a, b) => a - b),
      scene: applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard) });
  }
  // A single paragraph may circle the same fact for four sentences. Remove
  // only the last sentence that carries the repeated vocabulary; never throw
  // away the whole paragraph or synthesize replacement prose.
  for (const { index, terms } of withinParagraph) {
    const paragraph = paragraphs[index];
    if (!paragraph || !terms.length) continue;
    const sentences = paragraph.match(/[^。！？!?]+[。！？!?]?/gu)?.map((text) => text.trim()).filter(Boolean) ?? [];
    const matching = sentences.map((text, position) => ({ text, position,
      hits: terms.filter((term) => text.includes(term)).length }))
      .filter(({ hits }) => hits > 0);
    if (matching.length < 2) continue;
    const removePosition = matching.at(-1).position;
    const shortened = sentences.filter((_, position) => position !== removePosition).join('');
    if (countChineseCharacters(shortened) < 35) continue;
    const next = [...paragraphs];
    next[index] = shortened;
    const narrative = next.join('\n\n');
    if (countChineseCharacters(narrative) < 500) continue;
    results.push({ removedSentences: [{ paragraphIndex: index, sentenceIndex: removePosition }],
      scene: applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard) });
  }
  return results;
}

function blockingBurden(inspection) {
  return (inspection?.qualityResult?.errors ?? [])
    .filter((issue) => ['high', 'critical'].includes(issue.severity))
    .reduce((sum, issue) => sum + Math.max(1, issue.details?.length || 1), 0);
}

// Removing invalid prose is not useful convergence if it enlarges an already
// missing chapter. A complete but invalid draft may shed located errors down
// to the user's hard floor, then be expanded while unpublished. Requiring the
// display floor while editing kept hallucinations in each next prompt.
// The display gate remains 620; this helper never authorizes publication.
export function canPruneWithoutLengthRegression(before = '', after = '') {
  return countChineseCharacters(after) >= Math.min(500, countChineseCharacters(before));
}

function nonLengthBlocking(inspection) {
  return (inspection?.qualityResult?.errors ?? []).filter((issue) =>
    ['high', 'critical'].includes(issue.severity)
    && !['narrative_too_short', 'narrative_under_literary_floor'].includes(issue.code));
}

export function isPreflightRepairImprovement(before, after) {
  const prior = nonLengthBlocking(before);
  const next = nonLengthBlocking(after);
  const amounts = (issues) => {
    const result = new Map();
    for (const issue of issues) result.set(issue.code,
      (result.get(issue.code) || 0) + Math.max(1, issue.details?.length || 1));
    return result;
  };
  const priorAmounts = amounts(prior);
  const nextAmounts = amounts(next);
  const burden = (issues) => issues.reduce((sum, issue) => sum + Math.max(1, issue.details?.length || 1), 0);
  // Inspect the whole candidate: deleting an error must not create a new
  // action, grammatical or factual failure. Length is repaired, not waived.
  return [...nextAmounts].every(([code, amount]) => amount <= (priorAmounts.get(code) || 0))
    && burden(next) < burden(prior);
}

function applyPreflightPrunes(scene, inspection, sceneCard, level, context) {
  let currentScene = scene;
  let currentInspection = inspection;
  const initialCodes = new Set((currentInspection.qualityResult?.errors ?? []).map((issue) => issue.code));
  if ((initialCodes.has('narrative_too_short') || initialCodes.has('narrative_under_literary_floor'))
    && initialCodes.has('simile_overuse')) {
    // Keep a small image budget for the expansion call. When excess similes
    // remain in locked paragraphs, every longer candidate is rejected before
    // its new material can be considered and the short draft wins repeatedly.
    const pruned = pruneExcessSimiles(currentScene.narrative, 2);
    if (pruned && pruned !== currentScene.narrative) {
      const candidate = deterministicallyRepairScene({ ...currentScene, narrative: pruned,
        situation: completeSituationFromNarrative('', pruned) }, sceneCard);
      const candidateInspection = inspectScene(candidate, level, context);
      if (canPruneWithoutLengthRegression(currentScene.narrative, candidate.narrative)
        && isPreflightRepairImprovement(currentInspection, candidateInspection)) {
        currentScene = candidate;
        currentInspection = candidateInspection;
      }
    }
  }
  for (let pass = 0; pass < 3; pass += 1) {
    const direct = pruneLocatedUnsupportedSentences(currentScene, currentInspection, sceneCard, { allowPartial: true });
    if (direct && canPruneWithoutLengthRegression(currentScene.narrative, direct.narrative)) {
      const directInspection = inspectScene(direct, level, context);
      if (isPreflightRepairImprovement(currentInspection, directInspection)) {
        currentScene = direct;
        currentInspection = directInspection;
      }
    }
    const candidates = buildLocatedRedundancyPrunes(currentScene, currentInspection, sceneCard, { allowPartial: true })
      .map((entry) => ({ ...entry, inspection: inspectScene(entry.scene, level, context) }))
      .filter((entry) => canPruneWithoutLengthRegression(currentScene.narrative, entry.scene.narrative)
        && isPreflightRepairImprovement(currentInspection, entry.inspection))
      .sort((left, right) => blockingBurden(left.inspection) - blockingBurden(right.inspection)
        || countChineseCharacters(right.scene.narrative) - countChineseCharacters(left.scene.narrative));
    if (!candidates.length) break;
    currentScene = candidates[0].scene;
    currentInspection = candidates[0].inspection;
  }
  return { scene: currentScene, inspection: currentInspection };
}

/** Compatibility hook: a cue authorizes an optional memory; it does not
 * authorize the server to invent prose, replace a scene paragraph or move
 * the memory into a permanent slot. Authored errors go to the located editor. */
export function normalizePrescribedMemoryParagraphs(value = '') {
  return String(value || '').trim();
}

function inspectScene(scene, level, context) {
  const qualityResult = validateSimplifiedSceneQuality(scene, context);
  if (context.sceneCard?.imageItinerary) {
    const occurrence = verifyJourneyNarrativeBindings({ route: context.sceneCard.imageItinerary,
      finalScene: scene, memoryCue: context.sceneCard.protagonist?.memoryCue });
    qualityResult.errors.push(...occurrence.errors);
    if (!occurrence.valid) {
      qualityResult.valid = false;
      qualityResult.score = Math.max(0, qualityResult.score - 20 * occurrence.errors.length);
    }
  }
  const clicheCheck = USE_CLICHE_DETECTION && scene.narrative
    ? comprehensiveCheck(scene.narrative, level?.slug || '')
    : null;
  const clicheRejected = hasBlockingClicheFinding(clicheCheck);
  const blocking = qualityResult.errors.some((issue) =>
    issue.severity === 'critical' || issue.severity === 'high');
  return { passed: !blocking && !clicheRejected, qualityResult, clicheCheck };
}

function narrativeEvidenceCard(sceneCard = {}) {
  const validationFacts = sceneCard.validationFacts ?? sceneCard.levelFacts?.validationFacts ?? sceneCard.levelFacts?.allowedFacts;
  if (Array.isArray(sceneCard.writingFacts)) return { ...sceneCard,
    validationFacts,
    levelFacts: { ...(sceneCard.levelFacts ?? {}), allowedFacts: sceneCard.writingFacts } };
  return Array.isArray(sceneCard.developmentFacts) && sceneCard.developmentFacts.length
    ? { ...sceneCard, validationFacts, levelFacts: { ...(sceneCard.levelFacts ?? {}), allowedFacts: sceneCard.developmentFacts } }
    : sceneCard;
}

/**
 * 最后的确定性处理只会删去幕后句和重新分段；不会补写
 * 环境、实体、物品或经历。处理后仍不足500字或越过授权边界，就由硬门拒绝。
 */
export function deterministicallyRepairScene(scene, sceneCard) {
  // A comma does not delimit an independent fact. Deleting body/simile
  // clauses could remove a subject or condition and silently change an
  // action; dropping 我 also corrupts 我们. Preserve authored sentences and
  // let the editor repair prose instead of making counters pass by deletion.
  const cleaned = ensureNarrativeParagraphs(stripNarrativeInstructionLeaks(scene?.narrative));
  const reflowed = reflowFirstEntryOpening(cleaned, sceneCard?.isFirstEntry);
  const narrative = normalizePrescribedMemoryParagraphs(compactOpeningMemory(reflowed, sceneCard), sceneCard);
  return applySceneCardAuthority({
    narrative,
    situation: completeSituationFromNarrative(scene?.situation, narrative),
  }, sceneCard);
}

export function reflowFirstEntryOpening(value = '', isFirstEntry = false) {
  const paragraphs = String(value || '').split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);
  if (!isFirstEntry || paragraphs.length < 2 || countChineseCharacters(paragraphs[0]) <= 50) return String(value || '').trim();
  // The paragraph break also marks a change of time. Never splice an
  // authored flashback into the current scene, or vice versa, for pacing.
  if (paragraphs.slice(0, 2).some(part => isAuthoredMemoryParagraph(part))) return String(value || '').trim();
  const sentences = paragraphs[0].match(/[^。！？]+[。！？]?/gu)?.map((sentence) => sentence.trim()).filter(Boolean) ?? [];
  if (sentences.length < 2) return String(value || '').trim();
  let kept = '';
  let splitAt = 0;
  for (let index = 0; index < sentences.length; index += 1) {
    const candidate = `${kept}${sentences[index]}`;
    if (countChineseCharacters(candidate) > 40) break;
    kept = candidate;
    splitAt = index + 1;
  }
  if (!kept || splitAt >= sentences.length) return String(value || '').trim();
  const remainder = sentences.slice(splitAt).join('');
  paragraphs[0] = kept;
  paragraphs[1] = `${remainder}${paragraphs[1]}`;
  return paragraphs.join('\n\n');
}

export function diversifyFirstPersonParagraphLeads(value = '') {
  const paragraphs = String(value ?? '').split(/\n\s*\n+/u).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length < 2) return String(value ?? '').trim();
  const allowed = Math.max(1, Math.floor(paragraphs.length * 0.4));
  let firstPersonLeads = 0;
  return paragraphs.map((paragraph) => {
    if (!paragraph.startsWith('我')) return paragraph;
    firstPersonLeads += 1;
    return firstPersonLeads > allowed ? paragraph.slice(1) : paragraph;
  }).join('\n\n');
}

function collectBlockingFailureCodes(qualityResult, clicheCheck) {
  const codes = (qualityResult?.errors ?? [])
    .filter((issue) => issue.severity === 'critical' || issue.severity === 'high')
    .map((issue) => issue.code);
  if (clicheCheck?.cliches?.severity === 'high' || clicheCheck?.cliches?.severity === 'severe') {
    codes.push('cliche_overflow');
  }
  if (clicheCheck?.mechanical?.severity === 'high') {
    codes.push(...clicheCheck.mechanical.issues.map((issue) => `mechanical_${issue.type}`));
  }
  return [...new Set(codes)];
}

function collectRepairFailureCodes(qualityResult, clicheCheck) {
  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
  const qualityCodes = [...(qualityResult?.errors ?? []), ...(qualityResult?.warnings ?? [])]
    .sort((left, right) => (
      (severityOrder[left.severity] ?? 4) - (severityOrder[right.severity] ?? 4)
    ))
    .map((issue) => issue.code);
  return [...new Set([...qualityCodes, ...collectBlockingFailureCodes({ errors: [] }, clicheCheck)])];
}

export function buildFreshDraftGuidance(codes = [], sceneCard = {}, qualityResult = null) {
  const unauthorizedTerms = (qualityResult?.errors ?? [])
    .find((issue) => issue.code === 'unauthorized_term')
    ?.details ?? [];
  const repetitions = (qualityResult?.errors ?? [])
    .find((issue) => issue.code === 'dynamic_phrase_repetition')?.details ?? [];
  const repeatedNames = repetitions.map((entry) => entry.phrase).filter((phrase, index, names) =>
    phrase && !names.some((longer, otherIndex) => otherIndex !== index && longer.length > phrase.length && longer.includes(phrase)));
  // Revision must keep the same memory permission as the original writer.
  // An empty authored cue is normal in realtime-memory mode, not a ban on
  // the already permitted ordinary-life episode. Never force a new episode
  // merely to repair its connection to the current scene.
  const liveMemories = sceneCard.protagonist?.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY;
  const suppliedMemory = typeof sceneCard.protagonist?.memoryCue === 'string'
    && Boolean(sceneCard.protagonist.memoryCue.trim());
  const guidance = {
    narrative_too_short: '正文必须超过500个汉字。只因篇幅不足不重写正确段；用已知事实的关系或人物反应补足，结构有错可重建，不靠重复动作或新增事件凑字。',
    narrative_under_literary_floor: '正文超过500字仍未到620字展示线；只补足不同的具体内容，不复述动作。',
    narrative_too_long: '正文删去冗余，回到1000至1400汉字创作目标；不删掉真实推进或改成短摘要。',
    action_not_executed: `开头直接结算“${sceneCard.action}”，不要只写观察过程。`,
    old_hook_unanswered: `前三分之一用现场证据回答“${sceneCard.oldHook}”。`,
    old_hook_displaced: '旧声音必须查明来源，不得搬到远处。',
    journey_paragraph_ranges_invalid: '从起点开始讲，按起点、途中、终点顺序，各处用独立自然段；不要开篇已在终点再倒叙。写实际到达，不只列出三个地点。',
    journey_node_unvisited: '补明确但自然的已完成到达，不能只有遥望或打算；路线仍不变。',
    journey_node_fact_missing: '在对应已到达地点写清其给定核心特征，不只提物名，也不把它搬到另一处。',
    journey_mixed_local_scene: '把每处物体与属性还给对应场景，不将三处的物件拼成同一房间。',
    unauthorized_term: unauthorizedTerms.length > 0
      ? `删除这些未授权对象：${unauthorizedTerms.slice(0, 8).join('、')}；不要寻找同类替代品。`
      : '只写场景卡允许的对象。',
    first_person_missing: '全文改为固定主人公用第一人称“我”讲述。',
    viewpoint_drift: '删除把主人公改写成第二人称“你”的句子；泛指生存格言最多保留一处。',
    archive_identity_in_narrative: '正文不出现层级编号和档案身份。',
    archive_source_voice: '删除资料出处、协会名称、调查记录和章节题注，只写主人公在现场能感知的物理事实。',
    compliance_report_leak: '删除“库存没有增减、所有状态稳定”等合规汇报；未使用的物品不必盘点。',
    non_action_reassurance_loop: '不反复说未移动、未触碰、仍在原处；这些没有发生的动作不写，改写发现对人物打算的影响。',
    future_choice_takeover: '删除替玩家安排的下一步，正文停在本轮已经得到的具体结果上；候选行动由界面给出。',
    explanatory_overreach: '删除把猜测包装成承重机制、空间规则或物件职责的解释；只写可见结果和带有保留的个人判断。',
    unsupported_scene_assertion: '只写事实中已有的空间和材质；未提供镜面、地毯、水池、楼梯等结构时，不能为了画面感加上去。',
    unsupported_thermal_effect: '保留材料中的当前温度；正常凉感不是汗水结冰，不把过去冻伤当成本轮新冻结。',
    settled_outcome_repetition: '本次行动结果只写一次；后段保留独有事实和不同的心里话，不重新宣布同一次失败。',
    unsupported_direct_observation: '仅从口述得知的内部陈设不能写成亲眼所见；允许间接转述，不虚构当场对话或登楼经历。',
    unsupported_text_fragment: '损坏字符所在句子需重新表达完整原意，不拼接残句。',
    embedded_choices_in_narrative: '正文不罗列下一步选择。',
    internet_slang_voice: '删除“纯纯、打工人、社畜”等网络热梗，保持疲惫、克制而有重量的幸存者声线。',
    focal_word_repetition: '同一核心名词最多出现四次。',
    action_microloop: '玩家动作只按已结算结果写一次，后文写已有后果与人物反应。',
    dynamic_phrase_repetition: repeatedNames.length > 0
      ? `不要继续围绕${repeatedNames.slice(0, 3).join('、')}盘旋；相关发现集中在一两段，后文转到别的具体事物及其意义，不换词复述。`
      : '各段增加有效内容：已知事实的关系或人物反应，不能换词复述。',
    unauthorized_relocation: '观察类行动不得擅自移动位置。',
    unchosen_tool_action: '只执行本轮行动。即使随身有笔，也不能自行书写、画图或留下记号。',
    unchosen_pickup_action: '本回合没有拿取物品；用已经可见的事实展开，不要通过擅自拿起商品演示异常。',
    unchosen_device_operation: '删除未结算的设备操作、拆卸或洗浴及其新产生的结果；只完成本轮所选动作，来源里的功能或条件不是本轮已触发的事实。',
    unchosen_contact_action: '本轮是纯视觉观察；删除触摸、敲击、按压、摩擦和试探物体的动作，不换成另一种接触。',
    unchosen_posture_action: '本轮是纯视觉观察；删除蹲下、弯腰、贴近或伏低等未选择的姿态变化，保持原观察位置。',
    unowned_held_item: '未获得的现场物件仍在原处，不能写成手里或口袋里已经持有。',
    unsupported_scene_assertion: '删除来源未提供的空间、材质、物件与无结算的身体症状；保留自然感知，不另换一种不适。',
    appearance_restatement_loop: '共同外观只写一次，保留不同个体和动作；总括句改写不同的现场关系或人物反应，不换词复述。',
    unsupported_thermal_effect: '只改冻结断言那一句，按当前真实温度保留普通冷感，不删除整个场面。',
    settled_outcome_repetition: '保留第一次行动结果，只改后续重复段；不同事实带来不同的期待，不重新搜索或换身体部位凑字。',
    non_action_reassurance_loop: '不再反复声明没移动、没触碰；让不同的具体发现改变判断，不用动作禁令凑段落。',
    restraint_report_loop: '删掉各段“只看、不猜、不碰、没有变化”的守规声明；未发生的事完全不写，每段只留下现场与人物反应。',
    stationary_report_loop: '站位交代一次即可；后文改写已发生后果或人物理解，不再反复站定或巡视全景。',
    awkward_prose: '改正主谓搭配生硬的病句，用具体名词和动作直写；不要保留“在存在”“没有静止”等表达。',
    third_person_self_reference: '全文保持第一人称，不用“这个人、此人、叙述者”评价主人公；需要判断时直接写“我”。',
    body_reassurance_report: '删除体力正常、没有虚脱或没有受伤的证明；身体没有实际变化时完全不写身体。',
    style_example_copy: '示范不是正文，换成由本轮具体事物引出的想法，不改几个词继续套用。',
    abstract_report_dense: '删掉结构、依据、反馈、机制等报告词，写眼前事物与人物的具体关系。',
    narrative_report_voice: '删除“完成核对、可观察状态、固定参照、没有新异动”等勘察报告句，改成主人公眼前实际发生的事。',
    cognitive_reassurance_loop: '把反复谨慎和等待答案的段落合并；从尚未展开的事实关系得到一个具体认识，不重新推翻已得到的认识。',
    memory_repetition: liveMemories
      ? '同一现实往事只留一段，已记住的事实须保持一致；删掉重复怀旧，勿再增加第二件往事，也可删去回忆。'
      : suppliedMemory
      ? '同一给定回忆只留一处；用当前具体内容替换重复怀旧，不增加新经历，也可以不写回忆。'
      : '不补具体过去经历；删除无依据的怀旧，保留普通上班者既有背景，也可以不写回忆。',
    memory_contrast_missing: liveMemories
      ? '回忆可删；若留下，让已有片段影响当下的注意或期待，不另编后室经历或把往事搬到眼前。'
      : suppliedMemory
      ? '回忆可删；若留下，只取已知细节影响当下的注意或期待，不增加新经历。'
      : '没有已授权的具体往事时可以不写回忆；只写当前事物与人物反应，不补具体过去经历。',
    semantic_stagnation_loop: '只保留一次“无法判断/没有新线索”；从已知事物关系或人物反应推进，不以再次怀疑已知结论撑段落。',
    semantic_conclusion_repetition: '稳定、牢固或安心的判断全篇只说一次；删掉其他段的同义结论，材料不足时宁可缩写而不复述。',
    semantic_evidence_repetition: '将重复铺写的物件和属性合并，腾出篇幅写已知事物关系或人物反应，不新增世界事实。',
    semantic_fact_restatement: '删掉同义重述和结尾摘要；已知事实可以形成有新作用的回响，不再解释同一结论，用具体人物态度承接。',
    narrative_summary_closure: '末段不再汇报“看清、确认、清晰、不再纠结”；以一个具体画面和一次有人物性格的判断结束。',
    run_on_sentences: '把超过110字的逗号长链拆成二至四个完整句；每句只承担一个观察、一个反应或一个判断，删掉解释性尾巴。',
    body_anatomy_scatter: `身体描写只保留这条通道：${sceneCard.protagonist?.embodiedAnchor || '一种身体负担'}，不要轮换罗列部位。`,
    body_channel_overuse: `全篇身体感受不超过六处，只保留这条负担：${sceneCard.protagonist?.embodiedAnchor || '一种身体负担'}。`,
    simile_overuse: '“像、仿佛、如同、宛如”等比喻词合计最多四处，多余的直接删掉，不换同义词。',
    paragraph_first_person_overuse: '不超过四成段落以“我”开头；改用声音、光线、物体或动作后果起段。',
    first_person_pronoun_overuse: '保持第一人称，“我”字全篇1至14次；主语明确处自然省略，不要把所有代词全部删去。',
    paragraph_lead_repetition: '相邻段落不得用相同词语开头。',
    meta_style_instruction_leak: '删除“身体焦点、感官锚定、编辑标记、出现次数”等提示词指令，只保留自然的身体感受。',
    opening_report_hook: '开头不复述任务交付或动作结算模板；保留具体所见与人物感受，长短自然。',
    meta_contract_leak: '正文只能写现场结果，不得出现授权、程序、场景卡或规则等幕后措辞。',
    action_execution_report: '直接写主人公做了什么，删除“兑现、执行、完成这次动作”等写作任务汇报。',
    source_verbatim_copy: '保留事实但彻底改写句法，不得连续照抄材料十二个字。',
    unauthorized_consumption_memory: '删除未由本轮行动或前情提供的喝水、进食和容器记忆。',
    cliche_overflow: '删除抽象套话，改写为具体物理反馈。',
    mechanical_absoluteWords: '不用“完全、没有任何、每一处”等绝对化词。',
    mechanical_longSentences: '只拆超过一百四十字的失控长句，保留长短句交替。',
    mechanical_overMeasurement: '最多保留三个有依据的数字。',
    mechanical_systemLanguageInProse: '正文不出现数值、状态条或系统术语。',
    over_measurement: '最多保留三个有来源依据的数字，删除测量报告式计数。',
    pseudo_scientific_precision: '删除无仪器依据的重合度、概率、精确偏差等伪测量。',
    situation_too_short: '摘要恰好三句、120至200字，每句都写动作结果或现场变化。',
    situation_too_long: '摘要压到恰好三句、120至200字。',
    situation_sentence_count: '摘要必须恰好三个完整句子。',
    report_heading_in_narrative: '删除“当前场景、异常细节、探索方向”等栏目标题。',
    system_language: '删除状态条、数值扣减和游戏系统用语。',
  };
  const hardFacts = /^(?:unauthorized_|unchosen_|unowned_|unsupported_|meta_|system_language|source_verbatim_copy|style_example_copy)/u;
  const ordered = [...new Set(codes)].sort((a, b) => Number(hardFacts.test(b)) - Number(hardFacts.test(a)));
  const selected = ordered.map((code) => guidance[code]).filter(Boolean).slice(0, 4);
  return selected.length > 0
    ? `\n\n上轮失败后重新起稿，只额外注意以下几点：\n${selected.map((item) => `- ${item}`).join('\n')}`
    : '';
}

export function normalizeMechanicalProse(value = '') {
  let text = String(value || '').trim();
  const replacements = [
    [/没有任何/gu, '没有'],
    [/没有半点/gu, '不见'],
    [/分毫不差|一模一样|完全一致|毫无二致/gu, '近乎相同'],
    [/完全/gu, ''],
    [/每一块/gu, '各块'],
    [/每一个/gu, '各个'],
    [/每一处/gu, '各处'],
    [/每一道/gu, '各道'],
    [/每一寸/gu, '各处'],
  ];
  for (const [pattern, replacement] of replacements) {
    text = text.replace(pattern, replacement);
  }
  return splitOverlongSentences(text);
}

function countChineseCharacters(value = '') {
  return String(value).match(/[\p{Script=Han}]/gu)?.length ?? 0;
}

/**
 * Spark often returns a useful three-sentence summary that is only slightly
 * short. Extend it with complete clauses already present in the narrative;
 * this creates no new scene fact and does not require another model call.
 */
export function completeSituationFromNarrative(value = '', narrative = '') {
  const splitSentences = (source) => (
    String(source ?? '').match(/[^。！？]+[。！？]?/gu) ?? []
  )
    .map((sentence) => sentence.replace(/[。！？]+$/u, '').trim())
    .filter(Boolean);
  const cleanedInput = stripNarrativeInstructionLeaks(value);
  const base = splitSentences(cleanedInput);
  if (base.length > 3) return cleanedInput;

  const narrativeCandidates = splitSentences(narrative)
    .filter((sentence) => sentence.length >= 18 && sentence.length <= 90)
    .filter((sentence) => isSafeNarrativeExcerpt(sentence))
    .filter((sentence) => !base.some((existing) => (
      existing.includes(sentence.slice(0, 12)) || sentence.includes(existing.slice(0, 12))
    )));
  while (base.length < 3 && narrativeCandidates.length > 0) {
    base.push(narrativeCandidates.shift());
  }
  if (base.length !== 3) return cleanedInput;

  let cursor = 0;
  while (countChineseCharacters(base.join('')) < 120 && narrativeCandidates.length > 0) {
    const addition = narrativeCandidates.shift();
    const target = cursor % 3;
    const next = [...base];
    next[target] = `${next[target]}；${addition}`;
    if (countChineseCharacters(next.join('')) <= 200) {
      base[target] = next[target];
      cursor += 1;
    }
  }
  return base.map((sentence) => `${sentence.replace(/[。！？；，]+$/u, '')}。`).join('');
}

function splitOverlongSentences(value = '') {
  const sentences = String(value).match(/[^。！？；]+[。！？；]?/gu) ?? [];
  return sentences.map((sentence) => {
    if (sentence.length <= 140) return sentence;
    const ending = sentence.match(/[。！？；]$/u)?.[0] || '。';
    const body = sentence.replace(/[。！？；]$/u, '');
    const clauses = body.split(/[，,]/u).map((part) => part.trim()).filter(Boolean);
    if (clauses.length < 2) return sentence;
    const rebuilt = [];
    let current = '';
    for (const clause of clauses) {
      if (current && current.length + clause.length > 110) {
        rebuilt.push(`${current}。`);
        current = clause;
      } else {
        current = current ? `${current}，${clause}` : clause;
      }
    }
    if (current) rebuilt.push(`${current}${ending}`);
    return rebuilt.join('');
  }).join('');
}

/**
 * 初次生成场景
 */
async function generateInitialScene(sceneCard, level, context, signal, modelComplete,
  { splitDrafting = true, singleDraft = false, chapterDrafting = false, onProgress = null, retainWholeResponse = null } = {}) {
  if (sceneCard.routeChapterWorkshop) {
    const plan = sceneCard.routeChapterWorkshop;
    const parts = [];
    let safePreviousProse = '';
    for (const job of plan.jobs) {
      if (!modelComplete.hasCapacity()) break;
      const task = buildRouteChapterTask(plan, job.slot, {
        previousProse: safePreviousProse,
        previousNodeId: job.slot > 0 ? plan.jobs[job.slot - 1].nodeId : '',
        previousRouteDigest: plan.routeDigest,
      });
      onProgress?.({ phase: 'route_fragment', slot: job.slot, nodeId: job.nodeId,
        promptCharacters: task.promptCharacters, message: `正在撰写行程第${job.slot + 1}/3处场景，不重新起稿…` });
      const response = await callWithDeadline((modelSignal) => modelComplete({
        system: task.system, user: task.user, outputMode: 'prose',
        maxTokens: 2200, temperature: 0.5, signal: modelSignal,
      }), { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: `route_fragment_${job.slot}_timeout` });
      const part = typeof response === 'string' ? response.trim() : readModelNarrative(response);
      if (!part) break;
      parts.push(part);
      // A partial text is not a chapter or an occurrence certificate. Check
      // factual/action/expression defects without applying the whole-text
      // length, summary or three-node completeness gates to this one fragment.
      const partial = inspectRouteChapterFragment(part, sceneCard, context, job);
      safePreviousProse = partial.safeForVoice ? part : '';
      onProgress?.({ phase: 'route_fragment_checked', slot: job.slot, nodeId: job.nodeId,
        han: countChineseCharacters(part), safeForVoice: partial.safeForVoice,
        issues: partial.errors.map(({ code }) => code), publicationReady: false });
    }
    const narrative = parts.join('\n\n');
    if (!narrative) throw new Error('模型返回缺少必需字段');
    // Full hard gates and verifyJourneyNarrativeBindings run on this result;
    // no part gets a fake "arrived" or image certificate from its slot number.
    return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
  }
  if (chapterDrafting) {
    const parts = [];
    for (let stage = 1; stage <= 3 && modelComplete.hasCapacity(); stage += 1) {
      const response = await callWithDeadline((modelSignal) => modelComplete({
        system: SCENE_PROSE_SYSTEM, user: buildChapterPrompt(sceneCard, stage, parts.join('\n\n')),
        outputMode: 'prose', maxTokens: 2200, temperature: 0.55, signal: modelSignal,
      }), { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: `chapter_${stage}_timeout` });
      const part = typeof response === 'string' ? response.trim() : readModelNarrative(response);
      if (!part) break;
      parts.push(part);
    }
    const narrative = parts.join('\n\n');
    if (!narrative) throw new Error('模型返回缺少必需字段');
    return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
  }
  if (singleDraft) {
    const response = await callWithDeadline((modelSignal) => modelComplete({
      system: sceneCard.proseWorkshopTask?.system || sceneCard.journeyWritingTask?.system || SCENE_PROSE_SYSTEM,
      user: buildSingleScenePrompt(sceneCard), outputMode: 'prose',
      maxTokens: 4200, temperature: 0.5, signal: modelSignal,
      retainUnpublishedResponse: retainWholeResponse,
    }), { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: 'single_draft_timeout' });
    const narrative = typeof response === 'string' ? response.trim() : readModelNarrative(response);
    if (!narrative) throw new Error('模型返回缺少必需字段');
    return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
  }
  if (splitDrafting) {
    const blockSystem = '写第一人称中文生存冒险小说。外部事实只用提供的材料；让人物的感受由眼前细节改变。只写正文，三段之间空一行。';
    const firstPrompt = buildSceneBlockPrompt(sceneCard, 1, '', { prose: true });
    const first = await callWithDeadline((modelSignal) => modelComplete({
      system: blockSystem, user: firstPrompt.prompt,
      maxTokens: 3000, temperature: 0.58, signal: modelSignal, outputMode: 'prose',
    }), { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: 'initial_block_one_timeout' });
    const firstParagraphs = normalizeSceneBlockParagraphs(first);
    if (!firstParagraphs.length) throw new Error('模型返回缺少必需字段');
    if (!modelComplete.hasCapacity()) {
      const narrative = firstParagraphs.join('\n\n');
      return applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
    }
    onProgress?.({ phase: 'generating_narrative', attempt: 2,
      message: '正在承接前半场面，生成后半正文...' });
    const secondPrompt = buildSceneBlockPrompt(sceneCard, 2, firstParagraphs.join('\n\n'), { prose: true });
    let second;
    try {
      second = await callWithDeadline((modelSignal) => modelComplete({
        system: blockSystem, user: secondPrompt.prompt,
        maxTokens: 3000, temperature: 0.58, signal: modelSignal, outputMode: 'prose',
      }), { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: 'initial_block_two_timeout' });
    } catch (error) {
      if (/non-JSON content|模型返回缺少必需字段|模型返回格式/u.test(error.message || '')) {
        const narrative = firstParagraphs.join('\n\n');
        error.partialScene = applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard);
      }
      throw error;
    }
    const paragraphs = [...firstParagraphs, ...normalizeSceneBlockParagraphs(second)];
    const narrative = paragraphs.join('\n\n');
    return applySceneCardAuthority({ narrative,
      situation: readModelSituation(second) || completeSituationFromNarrative('', narrative) }, sceneCard);
  }
  const basePrompt = buildLLMPromptFromSceneCard(sceneCard, level);

  const response = await callWithDeadline(
    (modelSignal) => modelComplete({
      system: COLD_IRON_SYSTEM_PROMPT,
      user: basePrompt,
      // 正文外还有 JSON 转义和三句摘要；给弱模型留足闭合 JSON 的余量。
      maxTokens: 5200,
      temperature: 0.55,
      signal: modelSignal,
    }),
    { signal, timeoutMs: GENERATION_TIMEOUT_MS, label: 'initial_generation_timeout' },
  );

  if (!response || typeof response !== 'object') {
    throw new Error('模型返回了非 JSON 响应');
  }

  // 模型只负责正文和摘要；选择、效果由服务器结算。
  const narrative = readModelNarrative(response);
  if (!narrative) {
    throw new Error('模型返回缺少必需字段');
  }

  const situation = readModelSituation(response) || completeSituationFromNarrative('', narrative);
  return applySceneCardAuthority({ ...response, situation }, sceneCard);
}

export function applySceneCardAuthority(response, sceneCard) {
  return {
    narrative: readModelNarrative(response),
    situation: readModelSituation(response),
    suggestedActions: (sceneCard?.choiceSeeds ?? []).map((choice) => choice.label),
    effects: normalizeEffects(sceneCard?.authorizedEffects),
  };
}

/**
 * Spark occasionally uses the common `summary` key even when the requested
 * schema says `situation`.  That is a harmless envelope variation: rejecting
 * an otherwise complete chapter wastes the scarce creative-call budget and
 * makes later revisions start from an empty draft.  Only accept a string so a
 * level's source `summary` array can never be mistaken for a model synopsis.
 */
export function inspectRouteChapterFragment(narrative, card, context = {}, job = null) {
  let scopedCard = card;
  if (job) {
    const step = card.imageItinerary?.steps?.find(({ nodeId, assetHash }) => nodeId === job.nodeId && assetHash === job.assetHash);
    if (!step) throw Object.assign(new Error('ROUTE_CHAPTER_FRAGMENT_SCOPE_UNBOUND'), { code: 'ROUTE_CHAPTER_FRAGMENT_SCOPE_UNBOUND' });
    const localValidationFacts = [...step.localFacts.map(({ text }) => text),
      ...(card.levelFacts?.knowledgeFacts ?? []).map((fact) => typeof fact === 'string' ? fact : fact.text),
      ...(card.invariantFacts ?? [])].filter(Boolean);
    scopedCard = { ...card, narrativeSourceNodeId: step.nodeId, validationFacts: localValidationFacts,
      newFact: job.selectedFacts.find(({ role }) => role === 'observation')?.text || '',
      entryPosition: step.programSettled.positionText, currentPosition: step.programSettled.positionText,
      levelFacts: { ...card.levelFacts,
        allowedFacts: [...step.localFacts.map(({ text }) => text), ...step.knowledgeRules.map(({ text }) => text)],
        observationFacts: step.localFacts.map(({ text }) => text),
        sourceImageWritingUnits: step.localFacts,
        validationFacts: localValidationFacts,
        knowledgeFacts: step.knowledgeRules,
      } };
  }
  const ignored = /^(?:narrative_(?:too_short|under_literary_floor)|situation_.+|action_not_executed|journey_.+)$/u;
  const scene = applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, scopedCard);
  const quality = validateSimplifiedSceneQuality(scene, { ...context, sceneCard: scopedCard, actionText: scopedCard.action });
  const errors = quality.errors.filter((issue) => ['high', 'critical'].includes(issue.severity) && !ignored.test(issue.code));
  return { safeForVoice: errors.length === 0, errors, publicationReady: false };
}

export function readModelSituation(response = {}) {
  if (typeof response.situation === 'string') return response.situation.trim();
  if (typeof response.summary === 'string') return response.summary.trim();
  return '';
}

export function readModelNarrative(response = {}) {
  if (Array.isArray(response.paragraphs)) {
    if (!response.paragraphs.every((paragraph) => typeof paragraph === 'string')) return '';
    return response.paragraphs.map((paragraph) => paragraph.trim()).filter(Boolean).join('\n\n');
  }
  // Keep compatibility with existing stored/mocked responses. Runtime prompts
  // use paragraph arrays so boundaries survive JSON escaping and editing.
  return typeof response.narrative === 'string' ? response.narrative.trim() : '';
}

/**
 * 编辑润色场景
 */
async function polishScene(originalScene, sceneCard, signal, qualityResult = null, clicheCheck = null, modelComplete, revision = {}) {
  if (sceneCard.imageItinerary && (qualityResult?.errors ?? []).some(({ code }) => code.startsWith('journey_'))) {
    const plan = buildJourneyRepairPlan({ route: sceneCard.imageItinerary, finalScene: originalScene,
      memoryCue: sceneCard.protagonist?.memoryCue });
    if (plan?.targets?.length) {
      const task = buildJourneyRepairRequest(plan);
      const response = await callWithDeadline((modelSignal) => modelComplete({
        system: task.system, user: task.user, maxTokens: 2500, temperature: 0.28, signal: modelSignal,
      }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'located_journey_edit_timeout' });
      const mapped = mapParagraphEditResponse(task.plan, response);
      const narrative = applyParagraphReplacements(task.plan, mapped);
      if (!narrative) return originalScene;
      const candidate = applySceneCardAuthority({ narrative,
        situation: completeSituationFromNarrative('', narrative) }, sceneCard);
      const assessed = assessJourneyRepairCandidate({ plan: task.plan, route: sceneCard.imageItinerary,
        baseScene: originalScene, candidateScene: candidate });
      // This is editing progress only. The caller still runs ALL factual,
      // action, length, literary and final occurrence gates before display.
      if (!assessed.acceptedForWholeSceneValidation) return originalScene;
      return { ...candidate, _paragraphRepair: { plan: task.plan, response: mapped } };
    }
  }
  if (revision.readabilityPass) {
    const response = await callWithDeadline((modelSignal) => modelComplete({
      system: READABILITY_EDITOR_SYSTEM,
      user: `${buildReadabilityEditorPrompt(originalScene, sceneCard)}\n必须同时修复：${(qualityResult?.errors ?? []).filter((issue) => ['high', 'critical'].includes(issue.severity)).slice(0, 4).map((issue) => `${issue.message}${issue.details ? `（${JSON.stringify(issue.details).slice(0, 240)}）` : ''}`).join('；') || '无额外硬错误'}`,
      maxTokens: 4000, temperature: 0.45, signal: modelSignal,
    }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'readability_edit_timeout' });
    return { ...applySceneCardAuthority(response, sceneCard), _readabilityEdits: response?.edits };
  }
  const failureCodes = collectRepairFailureCodes(qualityResult, clicheCheck);
  // Focused diagnostics may temporarily hide the length code behind a more
  // urgent action violation.  Length is objective, so do not rely on the
  // focused subset: a sub-420-character chapter always needs a clean rebuild,
  // never a one-paragraph patch that leaves the main deficit untouched.
  const originalHan = countChineseCharacters(originalScene.narrative);
  const paragraphCount = String(originalScene.narrative || '').split(/\n\s*\n+/u).filter(Boolean).length;
  const sentencePlan = originalHan >= 500
    ? planSentenceRepairs(originalScene.narrative, qualityResult?.errors ?? []) : null;
  if (sentencePlan) {
    const response = await callWithDeadline((modelSignal) => modelComplete({
      system: SENTENCE_EDITOR_SYSTEM, user: `${buildSentenceEditorPrompt(sentencePlan, sceneCard)}${revision.previousRejected ? `\n${revision.previousRejected}` : ''}`,
      maxTokens: 1800, temperature: 0.25, signal: modelSignal,
    }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'sentence_edit_timeout' });
    const variants = sentenceReplacementVariants(sentencePlan, response);
    // Every variant still receives complete fact/action/length/repetition
    // inspection. The model cannot authorize its own factual repair.
    let chosen = originalScene.narrative;
    const inspectContext = { sceneCard, actionText: sceneCard.action };
    const inspectLevel = { slug: sceneCard.levelSlug };
    let metrics = revisionMetrics(originalScene, inspectScene(originalScene, inspectLevel, inspectContext));
    for (const variant of variants) {
      const scene = applySceneCardAuthority({ narrative: variant.narrative,
        situation: completeSituationFromNarrative('', variant.narrative) }, sceneCard);
      const nextMetrics = revisionMetrics(scene, inspectScene(scene, inspectLevel, inspectContext));
      if (compareWorkingRevision(metrics, nextMetrics).accepted || isLocallyRepairableCandidate(nextMetrics, metrics)) {
        chosen = variant.narrative; metrics = nextMetrics;
      }
    }
    return applySceneCardAuthority({ narrative: chosen, situation: completeSituationFromNarrative('', chosen) }, sceneCard);
  }
  const retryStagnated = /上次没有减少缺陷/u.test(revision.previousRejected || '');
  // Never hand a failing chapter to a whole-chapter style rewrite. Spark can
  // repair one repeated paragraph while silently damaging several correct
  // ones. Located defects are patched below; unlocatable failures rebuild
  // from the authoritative scene card rather than from the rejected prose.
  // Under the public 500-Han floor, patching only half the paragraphs spends
  // all remaining calls on tiny additions and routinely stalls around 420.
  // Rebuild the whole scene from the authoritative card until it clears the
  // floor; paragraph locking begins only after there is a complete chapter.
  const severelyShort = originalHan > 0 && (originalHan < 180 || paragraphCount < 2);
  // If a locked-paragraph edit returns the identical candidate while several
  // structural defects remain, repeating that same edit cannot change the
  // chapter. Spend the next bounded call on a new fact-grounded composition.
  const wholeChapterRepair = severelyShort || failureCodes.includes('narrative_missing')
    || (retryStagnated && (originalHan < 500 || failureCodes.length >= 3));
  const rawPatchPlan = wholeChapterRepair ? null : planParagraphRepairs(originalScene.narrative, qualityResult?.errors ?? [], (paragraph, code) =>
    validateSimplifiedSceneQuality({ ...originalScene, narrative: paragraph }, { sceneCard, actionText: sceneCard.action })
      .errors.some((issue) => issue.code === code), { memoryCue: sceneCard.protagonist?.memoryCue });
  let patchPlan = rawPatchPlan ? prepareParagraphRepairPlan(rawPatchPlan, sceneCard) : null;
  const paragraphRequest = (plan) => {
    const appendOnly = plan.targets.every((target) => target.appendOnly);
    return { system: appendOnly ? PARAGRAPH_EXPANDER_SYSTEM : PARAGRAPH_EDITOR_SYSTEM,
      user: `${appendOnly ? buildParagraphExpansionPrompt(plan, { ...sceneCard, sceneIntention: buildSceneIntention(sceneCard).intention }, { localIndices: true }) : buildParagraphEditorPrompt(plan, sceneCard, { localIndices: true })}${revision.previousRejected ? `\n${revision.previousRejected}` : ''}` };
  };
  // A small initial writing task must not turn into a huge multi-paragraph
  // repair task. Take the largest fitting prefix of this explicit edit scope;
  // remaining defects are named by the next complete validation, not hidden.
  if (patchPlan && (sceneCard.proseWorkshopTask || sceneCard.routeChapterWorkshop)) {
    while (patchPlan.targets.length > 1
      && sceneWritingPromptCharacters(paragraphRequest(patchPlan), sceneCard) > 1600) {
      patchPlan = { ...patchPlan, targets: patchPlan.targets.slice(0, -1) };
    }
  }
  if (patchPlan) {
    console.info(`[scene-gen] 局部修订 ${patchPlan.targets.length}/${patchPlan.paragraphs.length} 段；其余段落锁定`);
    const appendOnly = patchPlan.targets.every((target) => target.appendOnly);
    if (appendOnly && revision.singleDraft) {
      const singlePlan = singleParagraphExpansionPlan(patchPlan);
      const response = await callWithDeadline((modelSignal) => modelComplete({
        system: SCENE_PROSE_SYSTEM,
        user: buildSingleParagraphExpansionPrompt(singlePlan, sceneCard),
        outputMode: 'prose', maxTokens: 900, temperature: 0.5, signal: modelSignal,
      }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'single_region_expansion_timeout' });
      const text = typeof response === 'string' ? response.trim() : readModelNarrative(response);
      const patches = paragraphAdditionsToReplacements(singlePlan, { additions: [{ index: singlePlan.targets[0].index, text }] });
      const narrative = applyParagraphReplacements(singlePlan, patches);
      return { ...applySceneCardAuthority({ narrative: narrative || originalScene.narrative,
        situation: completeSituationFromNarrative('', narrative || originalScene.narrative) }, sceneCard),
        _paragraphRepair: { plan: singlePlan, response: patches } };
    }
    const rawResponse = await callWithDeadline((modelSignal) => modelComplete({
      ...paragraphRequest(patchPlan),
      maxTokens: 3800, temperature: revision.attempt >= 4 ? 0.42 : 0.25,
      frequencyPenalty: revision.attempt >= 4 ? 0.45 : 0.25, signal: modelSignal,
    }), { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'polish_timeout' });
    const mappedResponse = mapParagraphEditResponse(patchPlan, rawResponse, appendOnly ? 'additions' : 'replacements');
    const response = appendOnly ? paragraphAdditionsToReplacements(patchPlan, mappedResponse)
      : requestedParagraphResponse(patchPlan, mappedResponse);
    const responseIndices = new Set((response?.replacements ?? []).map(({ index }) => index));
    const effectivePlan = appendOnly && responseIndices.size > 0 && responseIndices.size < patchPlan.targets.length
      ? { ...patchPlan, targets: patchPlan.targets.filter(({ index }) => responseIndices.has(index)) }
      : patchPlan;
    let narrative = applyParagraphReplacements(effectivePlan, response);
    // Removing invented sentences may shorten an UNPUBLISHED draft. Retain
    // the actual repair for full validation/progress comparison instead of
    // returning the old hallucination. This never bypasses the display gate.
    if (!narrative && (qualityResult?.errors ?? []).some((issue) => ['high', 'critical'].includes(issue.severity))) {
      narrative = applyParagraphReplacements({ ...effectivePlan,
        minimumNarrativeHan: Math.max(500, Math.floor(originalHan * 0.65)) }, response);
    }
    // An invalid patch cannot overwrite a valid region; the shared budget
    // and stagnation guard decide whether another attempt is justified.
    if (!narrative) return { ...originalScene, _paragraphRepair: { plan: effectivePlan, response } };
    return { ...applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, sceneCard),
      _paragraphRepair: { plan: effectivePlan, response } };
  }
  const repairNotes = buildFreshDraftGuidance(failureCodes, sceneCard, qualityResult)
    .replace(/^\s*上轮失败后重新起稿，只额外注意以下几点：\s*/u, '')
    .trim() || '- 删除重复和幕后话语；保持事实不变。';
  const allowedFacts = formatWritingEvidence(narrativeEvidenceCard(sceneCard)) || '没有额外材料；不把原稿新增内容当作事实';
  const structuralFailure = retryStagnated || !revision.preserveDraft && failureCodes.some((code) => [
    'action_microloop', 'dynamic_phrase_repetition', 'focal_word_repetition',
    'body_anatomy_scatter', 'body_channel_overuse', 'source_verbatim_copy',
    'narrative_report_voice', 'unchosen_tool_action', 'unchosen_pickup_action', 'unchosen_contact_action', 'unchosen_posture_action',
    'unauthorized_relocation', 'narrative_under_literary_floor', 'narrative_too_short',
    'unchosen_device_operation', 'unauthorized_term',
    'simile_overuse', 'first_person_pronoun_overuse', 'non_action_reassurance_loop', 'future_choice_takeover', 'explanatory_overreach',
    'cognitive_reassurance_loop', 'memory_repetition', 'memory_contrast_missing', 'semantic_stagnation_loop', 'semantic_conclusion_repetition', 'semantic_evidence_repetition', 'semantic_fact_restatement', 'narrative_summary_closure', 'restraint_report_loop', 'stationary_report_loop', 'third_person_self_reference', 'body_reassurance_report', 'run_on_sentences',
    'unsupported_scene_assertion', 'unsupported_thermal_effect', 'settled_outcome_repetition', 'unowned_held_item', 'style_example_copy',
    'journey_paragraph_ranges_invalid', 'journey_node_unvisited', 'journey_node_fact_missing', 'journey_mixed_local_scene',
  ].includes(code));
  // A failed draft is not a factual source. Echoing a repetitive 1,400-word
  // draft at low temperature caused the "repair" to repeat its entire arc.
  // Structural failures rebuild from the same server-authorized facts; small
  // local defects still preserve the draft for normal editing.
  const polishPrompt = structuralFailure
    ? revision.singleDraft ? `${buildSingleScenePrompt(sceneCard)}\n本次修正：${repairNotes}` : buildGroundedRewritePrompt(sceneCard, repairNotes)
    : `重写任务：保持事件与结算不变，只修下面列出的问题。
${repairNotes}
可用事实：${allowedFacts}
本轮行动：${sceneCard.action}；结果：${sceneCard.result}
动作范围：${describeNarrativeActionAuthority(sceneCard.narrativeActionAuthority)}
不要沿用触发问题的句式。

原稿：
${originalScene.narrative}

原摘要：${originalScene.situation}
返回paragraphs和situation。`;

  const response = await callWithDeadline(
    (modelSignal) => modelComplete({
      system: revision.singleDraft && structuralFailure
        ? SCENE_PROSE_SYSTEM
        : `${COLD_IRON_SYSTEM_PROMPT}\n这是第${revision.attempt || 2}/4次生成：优先修列出的问题，不改变已正确的事实。`,
      user: `${polishPrompt}${revision.previousRejected ? `\n${revision.previousRejected}` : ''}`,
      ...(revision.singleDraft && structuralFailure ? { outputMode: 'prose' } : {}),
      maxTokens: 3800,
      // 润色应稳定执行定向修改，不需要初稿级别的随机性。
      temperature: structuralFailure ? 0.55 : 0.28,
      signal: modelSignal,
    }),
    { signal, timeoutMs: POLISH_TIMEOUT_MS, label: 'polish_timeout' },
  );

  if (revision.singleDraft && structuralFailure && typeof response === 'string' && response.trim()) {
    return applySceneCardAuthority({ narrative: response.trim(),
      situation: completeSituationFromNarrative('', response.trim()) }, sceneCard);
  }

  if (!response || typeof response !== 'object') {
    console.warn('[polish] 润色失败，返回原文');
    return originalScene;
  }

  return applySceneCardAuthority({
    narrative: readModelNarrative(response) || originalScene.narrative,
    situation: response.situation || originalScene.situation,
  }, sceneCard);
}

export function buildGroundedRewritePrompt(sceneCard, repairNotes = '') {
  return `${buildNarrativePrompt(sceneCard, sceneCard.levelFacts ?? {})}

上一稿结构失效；依据上面的真实材料重新构思，不复用旧稿。
${repairNotes}
写本轮已经历的场面，不写层级说明书。围绕重点事物与人物的关系展开，不依次巡视所有物件；同一结论只写一次。身体描写可省略，未选的行动不写成主人公在等待指令。返回paragraphs和situation。`;
}

/**
 * 服务器补充其他字段
 */
function enrichSceneWithServerFields(scene, sceneCard, level, context) {
  const enriched = { ...scene };

  // 补充服务器管理的字段
  enriched.sceneTitle = deriveSceneTitle(scene.narrative, sceneCard);
  enriched.statusText = deriveStatusText(scene, sceneCard);
  enriched.primaryAnomaly = sceneCard.newQuestion || sceneCard.newFact || '';
  enriched.temporaryAnchor = deriveTemporaryAnchor(sceneCard, context);
  enriched.providedSourceMaterial = createProvidedSourceMaterial(level, sceneCard.writingFacts ?? []);
  enriched.sourceMaterialHistory = mergeProvidedMaterialHistory(level, context.sourceMaterialHistory,
    enriched.providedSourceMaterial);
  enriched.sourceScope = sceneCard.sourceScope;
  if (sceneCard.imageItinerary) {
    enriched.imageItinerary = sceneCard.imageItinerary;
  }
  enriched.feedbackSummary = deriveFeedbackSummary(scene, sceneCard);
  enriched.unresolvedHook = sceneCard.newQuestion || '';
  enriched.impressionQuote = deriveImpressionQuote(scene.narrative);

  // 图片提示词由 sceneCard.visualBeats 生成
  enriched.imagePrompts = sceneCard.visualBeats.map((beat) => beat.subject);

  // 状态变化
  enriched.changed = deriveChanged(scene, sceneCard);
  enriched.stateDelta = deriveStateDelta(scene.effects);
  enriched.evidenceLoop = deriveEvidenceLoop(scene, sceneCard);

  // 物品和发现
  enriched.inventoryChanges = Array.isArray(sceneCard?.actionResolution?.inventoryChanges)
    ? sceneCard.actionResolution.inventoryChanges.map((change) => ({ ...change }))
    : [];
  enriched.discoveries = {
    entities: [],
    organizations: [],
    items: enriched.inventoryChanges
      .filter((change) => change?.type === 'add' && change?.name)
      .map((change) => ({ name: change.name, detail: change.detail || '' })),
  };

  if (sceneCard.imageItinerary) enriched.journeyNodeBindings = verifyJourneyNarrativeBindings({
    route: sceneCard.imageItinerary, finalScene: enriched, memoryCue: sceneCard.protagonist?.memoryCue });
  return enriched;
}

/**
 * 从正文中提取场景标题
 */
function deriveSceneTitle(narrative, sceneCard) {
  // 提取第一句话作为标题
  const firstSentence = narrative.split(/[。！？]/)[0];
  if (firstSentence && firstSentence.length <= 30) {
    return firstSentence;
  }

  // 使用 SceneCard 的意象
  return sceneCard.motif || '探索中';
}

/**
 * 生成状态文本
 */
function deriveStatusText(scene, sceneCard) {
  return `${sceneCard.action}：${sceneCard.result}`;
}

/**
 * 临时位置来自程序结算，不从小说的方位或比喻推断。
 */
export function deriveTemporaryAnchor(sceneCard = {}, context = {}) {
  if (sceneCard.imageItinerary) return sceneCard.currentPosition;
  const resolution = sceneCard.actionResolution;
  const target = String(resolution?.target || '').trim();
  if (resolution?.authorized === true && sceneCard.narrativeActionAuthority?.canRelocate === true && target) {
    return sceneCard.sourceScope?.selectionReason === 'settled-move' ? sceneCard.sourceScope.location : target;
  }
  if (sceneCard.isFirstEntry !== true && context.isContinuation === true) {
    return String(context.previousPosition || context.previousAnchor || sceneCard.currentPosition || '当前位置').trim();
  }
  return String(sceneCard.entryPosition || '当前位置').trim();
}

/**
 * 生成反馈摘要
 */
function deriveFeedbackSummary(scene, sceneCard) {
  const parts = [];

  parts.push(sceneCard.result);

  if (sceneCard.cost) {
    parts.push(sceneCard.cost);
  }

  if (sceneCard.newPressure) {
    parts.push(sceneCard.newPressure);
  }

  return parts.join('；');
}

/**
 * 从正文中提取印象性引语
 */
export function deriveImpressionQuote(narrative) {
  // 从后往前选安全句，绝不让最后一句里的提示、档案或系统话语进入引语卡。
  const sentences = String(narrative || '').split(/[。！？!?]/u).map((item) => item.trim()).filter(Boolean);
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const sentence = sentences[index];
    if (sentence.length >= 10 && sentence.length <= 60 && isSafeNarrativeExcerpt(sentence)) {
      return sentence;
    }
  }

  return '';
}

/**
 * 生成变化列表
 */
function deriveChanged(scene, sceneCard) {
  const changes = [];

  changes.push(sceneCard.result);

  if (sceneCard.cost) {
    changes.push(sceneCard.cost);
  }

  if (sceneCard.newPressure) {
    changes.push(sceneCard.newPressure);
  }

  return changes;
}

/**
 * 生成状态增量
 */
function deriveStateDelta(effects) {
  const delta = {};

  if (effects.hp !== 0) {
    delta.health = effects.hp > 0 ? '恢复' : '受损';
  }

  if (effects.energy !== 0) {
    delta.stamina = effects.energy > 0 ? '恢复' : '消耗';
  }

  if (effects.sanity !== 0) {
    delta.sanity = effects.sanity > 0 ? '平静' : '紧张';
  }

  if (effects.hydration !== 0) {
    delta.resources = effects.hydration > 0 ? '补充' : '消耗';
  }

  delta.risk = '按本回合结算更新';
  delta.clues = '获得一条可利用事实';

  return delta;
}

/**
 * 生成证据循环
 */
function deriveEvidenceLoop(scene, sceneCard) {
  return {
    fact: sceneCard.result,
    sensation: `${sceneCard.motif}`,
    inference: sceneCard.newQuestion ? `仍需验证：${sceneCard.newQuestion}` : '本回合没有新增未解问题',
    actionSpace: scene.suggestedActions.join('；'),
  };
}

/**
 * 标准化效果对象
 */
function normalizeEffects(effects) {
  if (!effects || typeof effects !== 'object') {
    return { hp: 0, sanity: 0, energy: 0, hydration: 0 };
  }

  return {
    hp: clampEffect(effects.hp),
    sanity: clampEffect(effects.sanity),
    energy: clampEffect(effects.energy),
    hydration: clampEffect(effects.hydration),
  };
}

/**
 * 限制效果值范围
 */
function clampEffect(value) {
  const num = Number(value) || 0;
  return Math.max(-50, Math.min(50, Math.round(num)));
}
