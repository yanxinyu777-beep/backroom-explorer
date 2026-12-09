/** Bounded editing: failed regions may change; all other paragraphs are immutable. */
import { formatWritingEvidence, selectWritingEvidence } from './writing-evidence.js';
import { atomizeDevelopmentFacts, consolidateWritingFacts } from './development-plan.js';
import { isAuthoredMemoryParagraph, isPrescribedMemoryParagraph } from './memory-marker.js';
const SIMILES = /(?:(?<![图画影神雕塑肖摄录])像|仿佛|如同|宛如|好似|仿若|俨然|似的)/gu;
const BODY = /指尖|指腹|指节|手指|手腕|掌心|手掌|后颈|脖颈|额头|胸口|胸腔|肋骨|心脏|呼吸|喉咙|舌头|胃里|膝盖|小腿|脚踝|肩背|后背/u;
const hanLength = (value) => String(value).match(/\p{Script=Han}/gu)?.length ?? 0;
const EXPANSION_TARGET_HAN = 720;
const normalizeForSourceMatch = (value) => String(value)
  .replace(/[\s\p{P}\p{S}]+/gu, '')
  .toLowerCase();
const contentTerms = (value = '') => [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(String(value))]
  .filter(({ isWordLike, segment }) => isWordLike && segment.length >= 2
    && !/^(?:这里|此处|一个|没有|什么|已经|仍然|只是|当前|位置|方向)$/u.test(segment))
  .map(({ segment }) => segment);

export function attachUnusedFactsToTargets(plan, card) {
  const preparedFacts = Array.isArray(card.writingFacts) ? card.writingFacts : Array.isArray(card.developmentFacts) && card.developmentFacts.length
    ? card.developmentFacts
    : atomizeDevelopmentFacts(selectWritingEvidence(card.levelFacts?.allowedFacts ?? [], card).facts).map(({ text }) => text);
  const facts = consolidateWritingFacts(selectWritingEvidence(preparedFacts, card).facts.filter((fact) =>
    !/请做好求生准备|建议流浪者时刻注意心理状况/u.test(fact)), { limit: 8, maxChars: 1300 });
  const claimedFacts = new Set();
  return plan.targets.map((target) => {
    // An append must not rename its OWN existing fact as unused material.
    // Use the whole current draft for freshness, not only locked paragraphs.
    const locked = plan.paragraphs.join('\n');
    const ranked = facts.map((fact, index) => {
      const factText = String(fact || '').trim();
      const terms = [...new Set(contentTerms(factText))];
      const used = terms.filter((term) => locked.includes(term)).length;
      return { fact: factText, index, used, total: terms.length };
    }).filter(({ fact, total }) => fact && total >= 2)
      .sort((left, right) => left.used - right.used || right.total - left.total || left.index - right.index);
    // Allocate fresh material across the whole repair batch. Previously every
    // target independently chose the same top-ranked fact, so four requested
    // expansions became four paraphrases of the same white tile or rope.
    const unusedFact = ranked.find(({ fact, used, total }) => !claimedFacts.has(fact)
      && used <= Math.max(0, Math.floor(total * 0.25)))?.fact || '';
    if (unusedFact) claimedFacts.add(unusedFact);
    return unusedFact ? { ...target, unusedFact } : target;
  });
}

export function prepareParagraphRepairPlan(plan, card) {
  const hasMemoryCue = Boolean(String(card.protagonist?.memoryCue || '').trim());
  const targets = attachUnusedFactsToTargets(plan, card).map((target) => {
    const repairsMemory = hasMemoryCue && (isPrescribedMemoryParagraph(target.original || '', card.protagonist.memoryCue)
      || target.reasons.some((reason) => /现实记忆|我想起/u.test(reason)));
    const appendOnly = !repairsMemory && target.reasons.length > 0
      && target.reasons.every((reason) => /(?:只增加一句|围绕本段尚未展开的现场事实和人物判断补足内容|增加具体人物反应或处境影响，补足)/u.test(reason));
    const preciseDeletion = target.reasons.some((reason) => /删除无依据|完整删除|首段压缩|即时感官落点/u.test(reason));
    const replacingRepetition = target.reasons.some((reason) => /反复|重复|复述|不再出现/u.test(reason));
    return {
    ...target,
    // A lone repeat repair has no competing continuity duties: it must turn
    // to its allocated fresh evidence. In a multi-paragraph factual repair,
    // forcing every target onto an arbitrary new fact can break its local job.
    // The small model often assigns the right three fresh facts to the wrong
    // three requested indices. Multi-paragraph batches are therefore judged
    // by the complete scene validator; a single-target repair remains bound
    // to its allocated fact so it cannot paraphrase the same evidence again.
    unusedFact: repairsMemory ? '' : target.unusedFact,
    requireUnusedFact: !repairsMemory && !preciseDeletion && Boolean(target.unusedFact)
      && (appendOnly || replacingRepetition && plan.targets.length === 1),
    enforcePlanTerms: (!repairsMemory && Boolean(target.unusedFact)
      && (appendOnly || replacingRepetition && plan.targets.length === 1)) || explicitForbiddenTerms(target).length > 0,
    requireMemoryCue: repairsMemory,
    appendOnly,
  };
  });
  return { ...plan, targets };
}

function explicitForbiddenTerms(target = {}) {
  return target.reasons.flatMap((reason) => {
    const quoted = [...String(reason).matchAll(/不再出现[“"]([^”"]+)[”"]/gu)];
    return quoted.flatMap((match) => match[1].split(/[、，,；;]+/u));
  }).map((term) => term.trim()).filter((term) => term.length >= 2);
}

export function paragraphReplacementFollowsPlan(target = {}, replacement = '') {
  const text = String(replacement || '').trim();
  if (!text) return false;
  const forbidden = explicitForbiddenTerms(target);
  if (target.enforcePlanTerms && forbidden.some((term) => text.includes(term))) return false;
  if (target.requireMemoryCue && !isAuthoredMemoryParagraph(text)) return false;
  if (!target.requireUnusedFact || !target.unusedFact) return true;
  const terms = [...new Set(contentTerms(target.unusedFact))];
  // A patch that ignores its allocated fresh evidence almost always returns
  // to the same object under new wording. One distinctive shared term is
  // enough for short facts; richer facts must leave two concrete anchors.
  const required = Math.min(2, terms.length);
  return terms.filter((term) => text.includes(term)).length >= required;
}

function locateSourceCopyParagraphs(paragraphs, details = []) {
  const normalizedParagraphs = paragraphs.map(normalizeForSourceMatch);
  const found = new Set();
  for (const detail of details) {
    const fragment = normalizeForSourceMatch(typeof detail === 'string'
      ? detail : detail?.phrase || detail?.fragment || detail?.text || '');
    if (fragment.length < 8) continue;
    const exact = normalizedParagraphs.findIndex((paragraph) => paragraph.includes(fragment));
    if (exact >= 0) {
      found.add(exact);
      continue;
    }
    // Validator excerpts omit punctuation and can cross sentence boundaries.
    // Select the paragraph containing the most distinctive excerpt windows;
    // do not turn one copied phrase into an unnecessary whole-scene rewrite.
    const windows = [];
    for (let offset = 0; offset <= Math.max(0, fragment.length - 12); offset += 6) {
      windows.push(fragment.slice(offset, offset + 12));
    }
    if (!windows.length) windows.push(fragment);
    const ranked = normalizedParagraphs.map((paragraph, index) => ({
      index,
      score: windows.filter((window) => window.length >= 8 && paragraph.includes(window)).length,
    })).sort((a, b) => b.score - a.score);
    if (ranked[0]?.score > 0) found.add(ranked[0].index);
  }
  return [...found];
}

export const PARAGRAPH_EDITOR_SYSTEM = `你是中文小说编辑，只改指定段落。保留第一人称、真实内容与动作结果，精确改掉问题句；不擅自使用物品、改变地点或制造异常。不解释编辑过程，不把动作边界写成守规声明。保持原文口吻与自然句子节奏，不为换词而重写正确内容。只回JSON：{"replacements":[{"index":0,"text":"完整替换段落"}]}。不返回未指定段落。`;
export const PARAGRAPH_EXPANDER_SYSTEM = `你为指定小说段落续写，不改动原段。每项续写3至4个完整句子，展开尚未写尽的具体细节，让“我”有自然的心里话，不讲解生存策略。安全或平静的场面可以平静，不强造危险。不得写“这个人、此人、叙述者”。物理事实取自材料。只回JSON：{"additions":[{"index":0,"text":"续写内容"}]}。`;

export function planParagraphRepairs(narrative = '', issues = [], locateIssue = null, { memoryCue } = {}) {
  const paragraphs = String(narrative).split(/\n\s*\n+/u).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length < 2 || paragraphs.length > 12) return null;
  const targets = new Map();
  const deletionTargets = new Set();
  const openingCompensationTargets = new Set();
  const memoryTargets = new Set();
  const add = (index, reason) => {
    if (!targets.has(index)) targets.set(index, new Set());
    targets.get(index).add(reason);
  };
  // Plan expansion last so it can share existing edit targets, instead of
  // selecting four unrelated paragraphs and forcing a full rewrite.
  const lengthIssue = (issue) => /narrative_(?:too_short|under_literary_floor)/u.test(issue.code);
  for (const issue of [...issues].sort((a, b) => Number(lengthIssue(a)) - Number(lengthIssue(b)))) {
    if (!['high', 'critical'].includes(issue.severity)) continue;
    if (issue.code.startsWith('situation_')) continue; // Summary is rebuilt from final prose.
    if (issue.code === 'action_microloop') {
      let located = false;
      for (const detail of issue.details ?? []) {
        const indices = detail.paragraphIndices;
        if (!Array.isArray(indices) || indices.length < 2) continue;
        located = true;
        // Preserve the original action/result. Rewrite only its later echoes,
        // with explicit positions, rather than retrying a whole chapter.
        for (const index of indices.slice(1)) {
          if (Number.isInteger(index) && paragraphs[index]) add(index, `前文已经完成${detail.family}；本段删除再次执行/重新确认它的内容，用尚未展开的现场事实及它对打算的影响承接，不换身体部位继续测试`);
        }
      }
      if (!located) return null;
      continue;
    }
    if (issue.code === 'simile_overuse') {
      let kept = 0;
      paragraphs.forEach((p, i) => {
        const count = p.match(SIMILES)?.length ?? 0;
        if (count && kept + count > 2) add(i, '把比喻改成直接的具体描写，不使用像、仿佛等比较词；不是只删比较词');
        else kept += count;
      });
      continue;
    }
    if (issue.code === 'semantic_conclusion_repetition') {
      const indices = (issue.details ?? []).map((detail) => typeof detail === 'string'
        ? paragraphs.findIndex((paragraph) => paragraph.includes(detail) || detail.includes(paragraph)) : -1)
        .filter((index, position, list) => index >= 0 && list.indexOf(index) === position);
      if (indices.length < 2) return null;
      indices.slice(1).forEach((index) => add(index, '前文已经写过稳定、牢固或安心的结论；本段删除同义结论，只保留本段独有事实和一次不同的人物反应'));
      continue;
    }
    if (issue.code === 'settled_outcome_repetition') {
      let located = false;
      for (const detail of issue.details ?? []) {
        const indices = detail?.paragraphIndices;
        if (!Array.isArray(indices) || indices.length < 3) continue;
        located = true;
        indices.slice(1).forEach((index) => {
          if (Number.isInteger(index) && paragraphs[index]) add(index,
            `第${indices[0] + 1}段已写过${detail.family}；删除本段同义复述，保留独有事实和不同的心里话。不要再搜索，不禁止必要的物品名称。`);
        });
      }
      if (!located) return null;
      continue;
    }
    if (/^semantic_(?:evidence_repetition|fact_restatement)$/u.test(issue.code)) {
      let located = false;
      for (const detail of issue.details ?? []) {
        const indices = detail?.paragraphIndices;
        if (!Array.isArray(indices) || indices.length < 2) continue;
        located = true;
        const forbidden = Array.isArray(detail.commonTerms)
          ? [...new Set(detail.commonTerms.flat().filter(Boolean))].slice(0, 8)
          : [];
        indices.slice(1).filter((index) => !isAuthoredMemoryParagraph(paragraphs[index] || '')).forEach((index) => {
          if (Number.isInteger(index) && paragraphs[index]) add(index,
            `前面的段落已经使用这条事实；本段删除换词复述${forbidden.length ? `，不再出现“${forbidden.join('、')}”这组旧内容` : ''}。只写尚未展开的来源事实或一次人物反应`);
        });
      }
      if (!located) return null;
      continue;
    }
    if (issue.code === 'memory_contrast_missing') {
      const index = paragraphs.length - 2;
      const cue = String(issue.details?.[0] || '').replace(/^记忆底稿[：:]?/u, '').replace(/；(?:只取(?:其中)?(?:这个|一个)?细节(?:自行成句|成句)?|只用这些细节成段)$/u, '');
      add(index, `整段必须用“我想起”开出这一个现实记忆细节：“${cue}”。不得照抄提示标签，不添加亲友、姓名或新的经历；末句只写人物心情，不再列举当前路线、物件和前文发现`);
      memoryTargets.add(index);
      continue;
    }
    if (issue.code === 'memory_repetition') {
      const detail = String(issue.details?.[0] || '');
      if (!detail) return null; // An empty excerpt matches every paragraph.
      const index = paragraphs.findIndex((paragraph) => paragraph === detail || paragraph.includes(detail) || detail.includes(paragraph));
      if (index < 0) return null;
      if (memoryCue === '') {
        add(index, '完整删除这段未经提供的具体往事及其虚构后果，保留本段当下真实内容与心情，不另编经历，也不写我没有回忆');
        deletionTargets.add(index);
      } else {
        add(index, '现实记忆只保留给定的一个具体物件或声音，不列举整组提示；末句只写人物心情，不复述当前现场的声音、光、路线或物件');
        memoryTargets.add(index);
      }
      continue;
    }
    if (issue.code === 'opening_report_hook') {
      add(0, '把首段压缩成20至40个汉字、1至2句的即时感官落点；空间全貌留给后文，不复述行动任务');
      deletionTargets.add(0);
      continue;
    }
    if (issue.code === 'source_verbatim_copy') {
      const indices = locateSourceCopyParagraphs(paragraphs, issue.details);
      if (!indices.length) return null;
      indices.forEach((index) => add(index,
        '保留本段必要事实，但彻底重组叙述顺序、句法和人物感受，不连续照搬事实依据的措辞；不得删除事实后用空泛气氛填充'));
      continue;
    }
    if (/first_person_missing|literary_image_missing|embodied_stakes_missing/u.test(issue.code)) {
      add(0, issue.message);
      continue;
    }
    if (issue.code === 'first_person_pronoun_overuse') {
      let excess = Math.max(0, (narrative.match(/我/gu)?.length || 0) - Math.max(14, Math.ceil(hanLength(narrative) / 80)));
      const ranked = paragraphs.map((p, i) => ({ i, count: p.match(/我/gu)?.length || 0 }))
        .sort((a, b) => Number(targets.has(b.i)) - Number(targets.has(a.i)) || b.count - a.count);
      for (const { i, count } of ranked) {
        if (excess <= 0) break;
        const reduction = Math.min(excess, Math.max(0, count - 1));
        if (!reduction) continue;
        add(i, `保留第一人称，主语明确处省略多余代词；本段“我”最多${count - reduction}次，不减少具体内容`);
        excess -= reduction;
      }
      continue;
    }
    if (/paragraph_first_person_overuse|paragraph_lead_repetition/u.test(issue.code)) {
      const leads = paragraphs.map((p, i) => ({ p, i })).filter(({ p }) => p.startsWith('我'));
      const excess = Math.max(1, leads.length - Math.floor(paragraphs.length * 0.4));
      leads.filter(({ i }) => i > 0).sort((a, b) => Number(targets.has(b.i)) - Number(targets.has(a.i)))
        .slice(0, excess).forEach(({ i }) => add(i, '用具体事物或后果开段，保留主人公第一人称视角'));
      continue;
    }
    if (/narrative_(?:too_short|under_literary_floor)/u.test(issue.code)) {
      // Correctness and padding are different editing jobs. When a located
      // action/fact must be deleted, let this call perform that repair first;
      // the next full validation can allocate fresh material for expansion.
      if (deletionTargets.size) continue;
      const deficit = Math.max(0, EXPANSION_TARGET_HAN - hanLength(narrative));
      paragraphs.map((p, i) => ({ i, length: hanLength(p) })).filter(({ i }) => i > 0 && i < paragraphs.length - 1
          && !memoryTargets.has(i) && !isAuthoredMemoryParagraph(paragraphs[i]))
        .sort((a, b) => Number(targets.has(b.i)) - Number(targets.has(a.i)) || a.length - b.length)
        .slice(0, Math.min(4, Math.floor(paragraphs.length / 2)))
        .forEach(({ i }) => add(i, deficit <= 40
          ? '只增加一句主人公对本段已有事实的直接感受或判断；不增加新物理属性、用途、安全结论或其他段的事实'
          : '围绕本段尚未展开的现场事实和人物判断补足内容，不重复其他段落'));
      continue;
    }
    if (issue.code.startsWith('body_')) {
      // Retain the first embodied consequence instead of forcing its rewrite
      // too. Later overlaps share the microloop repair targets.
      let retained = false;
      paragraphs.forEach((p, i) => {
        if (!BODY.test(p)) return;
        if (!retained && !targets.has(i)) { retained = true; return; }
        add(i, '删除重复的身体痛痒疲劳主线，改写现场事物的意义；不换一个身体部位继续写');
      });
      continue;
    }
    let located = false;
    for (const detail of issue.details ?? []) {
      const phrase = typeof detail === 'string' ? detail : detail.phrase || detail.term || '';
      if (!phrase) continue;
      let occurrences = 0;
      paragraphs.forEach((p, i) => {
        if (!p.includes(phrase)) return;
        located = true;
        if (issue.code === 'dynamic_phrase_repetition' && occurrences++ === 0) return;
        add(i, issue.code === 'dynamic_phrase_repetition'
          ? `不再重复围绕“${phrase}”的旧发现，转向未展开的事物关系或判断，不以别名复述`
            : issue.code === 'unauthorized_relocation'
              ? `完整删除越权位移“${phrase}”及其后果，人物仍在原位置；不得改成退回、退出、回到、移到、走到、靠近、迈步等同义移动，只改写原地能感知的内容`
            : issue.code === 'future_choice_takeover'
              ? `完整删除未来行动计划“${phrase}”所在的句子；本段改为一个当下正在发生的具体画面和此刻情绪，不出现下一步、接下来、继续、决定、准备、打算、界面或选择`
            : issue.code === 'unchosen_tool_action'
              ? `完整删除未授权的书写或标记“${phrase}”；心理上的记住可以自然表达，但不出现纸、笔、刻划或实体痕迹`
              : issue.code === 'unsupported_scene_assertion'
                ? `删除无依据的原句“${phrase}”。不换词保留该断言；用本段有来源的事实和人物感受承接`
                : issue.message);
        if (/^(?:unsupported_scene_assertion|unauthorized_relocation|future_choice_takeover|unchosen_)/u.test(issue.code)) deletionTargets.add(i);
      });
    }
    // Unknown/global defects are not guessed into a local patch. The caller
    // can explicitly rebuild the scene instead of silently leaving a defect.
    if (!located && locateIssue) {
      paragraphs.forEach((paragraph, index) => {
        if (locateIssue(paragraph, issue.code)) {
          located = true;
          add(index, issue.message);
        }
      });
    }
    if (!located) return null;
  }
  if (!targets.size) return null;
  // Compressing an overlong first-entry hook can make an otherwise publishable
  // 500-character chapter fall back below the hard floor. Pair that edit with
  // bounded expansion of up to two short body paragraphs in the same call;
  // otherwise the only correct opening patch is rejected by whole-scene length.
  const openingLength = hanLength(paragraphs[0] || '');
  const projectedAfterOpening = hanLength(narrative) - Math.max(0, openingLength - 40);
  const openingCompensation = deletionTargets.has(0) ? Math.max(0, 520 - projectedAfterOpening) : 0;
  if (openingCompensation > 0) {
    paragraphs.map((paragraph, index) => ({ index, length: hanLength(paragraph) }))
      .filter(({ index }) => index > 0 && index < paragraphs.length - 1)
      .sort((left, right) => left.length - right.length)
      .slice(0, 2)
      .forEach(({ index }) => {
        add(index, '保留本段主事实与事件顺序，增加具体人物反应或处境影响，补足压缩开篇后所需篇幅；不复述其他段');
        openingCompensationTargets.add(index);
      });
  }
  // Repair at most half the chapter per call. When independently located
  // hard defects cover most paragraphs, take a bounded first batch and let
  // the next full validation pass name what remains. This preserves good
  // paragraphs instead of restarting the entire chapter on every attempt.
  const hasLengthIssue = issues.some((issue) => lengthIssue(issue) && ['high', 'critical'].includes(issue.severity));
  const maximumTargets = Math.max(1, hasLengthIssue ? Math.ceil(paragraphs.length / 2) : Math.floor(paragraphs.length / 2));
  const batchable = issues.filter((issue) => ['high', 'critical'].includes(issue.severity) && !issue.code.startsWith('situation_')).every((issue) => /^(?:narrative_(?:too_short|under_literary_floor|report_voice)|opening_report_hook|memory_(?:contrast_missing|repetition)|unsupported_scene_assertion|unsupported_thermal_effect|settled_outcome_repetition|source_verbatim_copy|unauthorized_relocation|unchosen_.+|semantic_(?:conclusion_repetition|evidence_repetition|fact_restatement)|narrative_summary_closure|restraint_report_loop|stationary_report_loop|third_person_self_reference|non_action_reassurance_loop|future_choice_takeover|embedded_choices_in_narrative|simile_overuse|run_on_sentences)$/u.test(issue.code));
  if (targets.size > maximumTargets && !batchable) return null;
  const needsExpansion = hasLengthIssue && deletionTargets.size === 0;
  // The weak model routinely undershoots requested Han counts by 10-20%.
  // Target 680 so the weak model can undershoot a bounded expansion and still
  // clear the 500 hard floor after factual deletions.
  const extra = needsExpansion ? Math.max(0, EXPANSION_TARGET_HAN - hanLength(narrative)) : 0;
  const originalNarrativeHan = hanLength(narrative);
  const selectedTargets = [...targets].slice(0, maximumTargets).sort(([a], [b]) => a - b);
  const expansionTargetCount = Math.max(1, selectedTargets.filter(([index]) => !memoryTargets.has(index)
    && !isAuthoredMemoryParagraph(paragraphs[index])).length);
  return {
    paragraphs,
    // A 300-499 Han unpublished draft may need two bounded expansions. Do not
    // discard a real first improvement merely because one edit call did not
    // clear the public 500-Han gate; the scene validator still forbids display
    // until the final draft clears it. Already-long prose can never shrink.
    minimumNarrativeHan: originalNarrativeHan >= 500
      ? deletionTargets.size ? Math.max(420, Math.floor(originalNarrativeHan * 0.6)) : originalNarrativeHan
      : needsExpansion ? originalNarrativeHan + 1 : 0,
    targets: selectedTargets.map(([index, reasons]) => ({
      index, original: paragraphs[index], reasons: [...reasons],
      minimumHan: memoryTargets.has(index) || isAuthoredMemoryParagraph(paragraphs[index])
        ? Math.min(80, Math.max(45, Math.floor(hanLength(paragraphs[index]) * 0.7)))
        : deletionTargets.has(index)
        ? index === 0 && [...reasons].some((reason) => /首段压缩|即时感官落点/u.test(reason))
          ? 20
          : Math.max(20, Math.floor(hanLength(paragraphs[index]) * 0.35))
        : Math.max(20, hanLength(paragraphs[index])
          + Math.ceil(extra / expansionTargetCount)
          + (openingCompensationTargets.has(index) ? Math.ceil(openingCompensation / openingCompensationTargets.size) : 0)),
    })),
  };
}

export function buildParagraphEditorPrompt(plan, card, { localIndices = false } = {}) {
  const memoryCue = String(card.protagonist?.memoryCue || '').replace(/^记忆底稿[：:]?/u, '').replace(/；(?:只取(?:其中)?(?:这个|一个)?细节(?:自行成句|成句)?|只用这些细节成段)$/u, '').trim();
  const promptTargets = plan.targets.some((target) => target.unusedFact)
    ? plan.targets : attachUnusedFactsToTargets(plan, card);
  const compactTargets = promptTargets.map((target, requestIndex) => ({
    index: localIndices ? requestIndex : target.index,
    original: target.original,
    fixes: target.reasons,
    minimumHan: target.minimumHan,
    material: target.requireMemoryCue ? memoryCue : target.unusedFact || '只用事实依据中与本段位置相符的一条事实',
    avoid: explicitForbiddenTerms(target).slice(0, 16),
    task: target.requireMemoryCue ? '用“我想起”引出唯一记忆；只写这项记忆和失落感，不添加地点或经历，不复述当前场景，不写危险、怪物或安全判断'
      : target.reasons.some((reason) => /首段压缩|即时感官落点/u.test(reason))
        ? '压缩成20至40个汉字、1至2句，只留即时感官落点'
      : target.reasons.some((reason) => /补足压缩开篇/u.test(reason))
        ? '保留本段主事实，增加人物反应或处境影响以补足篇幅'
      : target.reasons.some((reason) => /删除无依据|完整删除/u.test(reason))
        ? '删除问题句及其虚构后果；保留本段其余真实内容，不必强塞新材料'
        : target.reasons.some((reason) => /反复|重复|复述/u.test(reason))
          ? '删除旧事实的换词复述，只展开新材料'
          : '保留本段真实内容，改掉修订理由指出的报告口吻；用具体画面和此刻心情表达，不写成我明白、我意识到的解释',
  }));
  const evidenceCard = Array.isArray(card.writingFacts)
    ? { ...card, levelFacts: { ...(card.levelFacts ?? {}), allowedFacts: card.writingFacts } }
    : Array.isArray(card.developmentFacts) && card.developmentFacts.length
    ? { ...card, levelFacts: { ...(card.levelFacts ?? {}), allowedFacts: card.developmentFacts } }
    : card;
  const continuity = promptTargets.map(({ index }, requestIndex) => ({
    index: localIndices ? requestIndex : index,
    before: (plan.paragraphs[index - 1] || '').slice(-100),
    after: (plan.paragraphs[index + 1] || '').slice(0, 100),
  }));
  const routePlan = card.routeChapterWorkshop;
  const compactContext = typeof card.proseWorkshopTask?.editContext === 'string'
    ? card.proseWorkshopTask.editContext
    : routePlan ? `人物：${routePlan.person.background.join('；')}。眼下期待：${routePlan.person.currentNeed}。\n${routePlan.jobs.map((job) => `${job.positionText}：${job.selectedFacts.map((fact) => `${fact.role === 'knowledge' ? '知识而非事件：' : ''}${fact.text}`).join('；')}`).join('\n')}\n已依次走过这三处，停在${routePlan.jobs[2].positionText}。\n` : '';
  if (compactContext) {
    // Exactly the same small, role-separated material as the initial writer.
    // Do not reintroduce the archive or a second generic rules prompt here.
    return `${compactContext}相邻文字（仅衔接，不作事实）：${JSON.stringify(continuity)}
待改段落：${JSON.stringify(compactTargets)}
每段至少保留minimumHan汉字。只修改给定原段，精确改掉fixes；其余段由程序锁定。让人物的自然心里话承接真实画面，不解释守规。只返回replacements。`;
  }
  return `事实依据：${formatWritingEvidence(evidenceCard)}
玩家所选：${card.action}。已发生结果：${card.result}。
本次已用物品：${card.narrativeActionAuthority?.activeItems?.join('、') || '无'}。其余物品未使用，设备功能不等于已验证。
${memoryCue ? `若待改原段已有回忆，只可沿用这件往事：${memoryCue}；不新增地点或经历，不往其他段插入回忆。` : '不插入新回忆或身世。'}身体状态：${card.protagonist?.condition || '正常'}，无需每段描写身体。
相邻文字（只作衔接，不是事实来源，不能重写）：${JSON.stringify(continuity)}
待改段落：${JSON.stringify(compactTargets)}
每段至少达到minimumHan个汉字；纠错可删掉编造，但不要把剩余真实内容压成摘要。material仅是可用材料，不必逐条播报。具体直写所见，让“我”有自然的心里话；不把边界写成没动、没碰的自我证明。avoid是本段重复内容，不换同义词复述。不新增行动或物理效果。返回replacements，不返全文或摘要。`;
}

export function buildParagraphExpansionPrompt(plan, card, { localIndices = false } = {}) {
  const additionHan = paragraphAdditionQuota(plan);
  const targets = plan.targets.map((target, requestIndex) => ({
    index: localIndices ? requestIndex : target.index,
    original: target.original,
    material: target.unusedFact || '沿用原段的现场事实，只深化它与人物处境的关系',
    additionHan,
    task: '追加3至4句，把material中的具体细节融进原段，让“我”有一次朴素的心里话；不反复论证危险或讲生存策略，不复述原段发现',
  }));
  return `玩家所选：${card.action}。保留原段口吻，平静的场面可以平静，不强造危险。
待扩写段落：${JSON.stringify(targets)}
additionHan是追加文字的目标汉字数，至少完成其中六成。原段由程序保留，不要在text里重抄。新物理细节仅来自分配的material，条件未结算不写成已经发生；不新增行动、异常或下一步计划。`;
}

/** The writer sees only 0..N-1 of the requested batch, never sparse full-text
 * indices. Code maps the reply back to the frozen edit scope. Duplicates and
 * out-of-scope addresses cannot modify any other paragraph. */
export function mapParagraphEditResponse(plan, response, field = 'replacements') {
  const items = response?.[field];
  if (!['replacements', 'additions'].includes(field) || !Array.isArray(items)
    || items.length < 1 || items.length > plan.targets.length) return null;
  const seen = new Set();
  const mapped = [];
  for (const item of items) {
    if (!Number.isInteger(item?.index) || !plan.targets[item.index] || seen.has(item.index)
      || typeof item.text !== 'string' || !item.text.trim()) return null;
    seen.add(item.index);
    mapped.push({ index: plan.targets[item.index].index, text: item.text });
  }
  return { [field]: mapped };
}

/** A plain-text, single-region task for a weak model. Code owns the index and
 * append operation; the writer need not serialize four tiny JSON patches. */
export function singleParagraphExpansionPlan(plan) {
  const target = [...plan.targets].filter(({ appendOnly, requireMemoryCue }) => appendOnly && !requireMemoryCue)
    .sort((a, b) => hanLength(a.original) - hanLength(b.original) || a.index - b.index)[0];
  return target ? { ...plan, targets: [target] } : null;
}

export function buildSingleParagraphExpansionPrompt(plan, card) {
  const target = plan.targets[0];
  return `接在这一段后面续写100至150汉字、4至6句，不重抄原段，不输出JSON或编号。\n原段：${target.original}\n可用事实：${formatWritingEvidence({ ...card, levelFacts: { ...(card.levelFacts || {}), allowedFacts: card.writingFacts || card.levelFacts?.allowedFacts || [] } })}\n${target.unusedFact ? `只展开这条未用素材：${target.unusedFact}\n` : ''}写事物与此刻需要之间的一次具体联系，让人物说句自然的心里话，不补新异常、回忆或动作，不列举活路和方法，不汇报不动、不碰，不总结全文。`;
}

function paragraphAdditionQuota(plan) {
  const currentHan = hanLength((plan.paragraphs || []).join('\n\n'));
  // Unpublished drafts only need a safe margin over the 500-Han hard gate.
  // Drafts that already pass it are expanded toward a compact literary floor,
  // rather than inheriting the old 680-Han per-paragraph rewrite target.
  const targetHan = currentHan < 500 ? 650 : 720;
  const targetCount = Math.max(1, plan.targets?.length || 0);
  return Math.max(45, Math.min(140, Math.ceil((targetHan - currentHan) / targetCount)));
}

export function paragraphAdditionsToReplacements(plan, response) {
  const additions = response?.additions;
  if (!Array.isArray(additions) || additions.length < 1 || additions.length > plan.targets.length) return null;
  const additionHan = paragraphAdditionQuota(plan);
  const minimumAdditionHan = Math.max(45, Math.ceil(additionHan * 0.6));
  const targets = new Map(plan.targets.map((target) => [target.index, target]));
  const seen = new Set();
  const replacements = [];
  for (const item of additions) {
    const target = targets.get(item?.index);
    const addition = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!target || seen.has(item.index) || !addition || /\n\s*\n/u.test(addition)
      || hanLength(addition) < minimumAdditionHan
      || !paragraphReplacementFollowsPlan(target, addition)) return null;
    seen.add(item.index);
    replacements.push({ index: item.index, text: `${target.original}${addition}` });
  }
  return { replacements };
}

export function applyParagraphReplacements(plan, response) {
  const replacements = response?.replacements;
  if (!Array.isArray(replacements) || replacements.length !== plan.targets.length) return null;
  const allowed = new Map(plan.targets.map((target) => [target.index, target]));
  const seen = new Set();
  const result = [...plan.paragraphs];
  for (const item of replacements) {
    if (!Number.isInteger(item?.index) || !allowed.has(item.index) || seen.has(item.index)
      || typeof item.text !== 'string' || !item.text.trim() || /\n\s*\n/u.test(item.text)
      || !paragraphReplacementFollowsPlan(allowed.get(item.index), item.text)) return null;
    seen.add(item.index);
    result[item.index] = item.text.trim();
  }
  const narrative = result.join('\n\n');
  if (hanLength(narrative) < (plan.minimumNarrativeHan || 0)) return null;
  return narrative;
}

/** Ignore out-of-scope suggestions without granting them write authority.
 * A weak editor may answer for six regions when four were requested. Keeping
 * only explicitly addressed targets is safe; ambiguous duplicate target IDs
 * are not. Each retained patch still passes local and full-scene checks. */
export function requestedParagraphResponse(plan, response) {
  if (!Array.isArray(response?.replacements) || response.replacements.length > 16) return null;
  const allowed = new Set(plan.targets.map(({ index }) => index));
  const seen = new Set();
  const replacements = [];
  for (const item of response.replacements) {
    if (!Number.isInteger(item?.index) || !allowed.has(item.index)) continue;
    if (seen.has(item.index)) return null;
    seen.add(item.index);
    replacements.push(item);
  }
  return replacements.length ? { replacements } : null;
}

export function buildParagraphReplacementVariants(plan, response) {
  const replacements = requestedParagraphResponse(plan, response)?.replacements;
  if (!Array.isArray(replacements) || replacements.length === 0 || replacements.length > 6) return [];
  const allowed = new Map(plan.targets.map((target) => [target.index, target]));
  const seen = new Set();
  const valid = [];
  for (const item of replacements) {
    // Ambiguous or unauthorized indices invalidate the envelope. A malformed
    // or off-plan TEXT invalidates that patch alone, not unrelated good work.
    if (!Number.isInteger(item?.index) || !allowed.has(item.index) || seen.has(item.index)) return [];
    seen.add(item.index);
    if (typeof item.text !== 'string' || !item.text.trim() || /\n\s*\n/u.test(item.text)
      || !paragraphReplacementFollowsPlan(allowed.get(item.index), item.text)) continue;
    valid.push(item);
  }
  const variants = [];
  // Prefer larger subsets first. The caller still runs the complete validator
  // and accepts only measurable progress with no protected regression.
  for (let mask = 1; mask < (1 << valid.length); mask += 1) {
    const paragraphs = [...plan.paragraphs];
    const indices = [];
    valid.forEach((item, position) => {
      if (!(mask & (1 << position))) return;
      paragraphs[item.index] = item.text.trim();
      indices.push(item.index);
    });
    const narrative = paragraphs.join('\n\n');
    if (hanLength(narrative) < (plan.minimumNarrativeHan || 0)) continue;
    variants.push({ narrative, indices });
  }
  return variants.sort((left, right) => right.indices.length - left.indices.length);
}
