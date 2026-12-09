import { formatWritingEvidence } from './writing-evidence.js';
import { describeNarrativeActionAuthority } from './action-authority.js';
import { isAuthoredMemoryParagraph } from './memory-marker.js';

export const READABILITY_EDITOR_SYSTEM = `你是小说编辑。先找原稿的具体问题，再给完整改稿。优先查：前后矛盾、把猜测写成事实、几段重复同一结论、兜圈解释。比喻、好恶和主观感受不是外部事实，不要以“无依据”为由把它们删成报告。保留事件、段数、事实和人的脾气，改稿不得短于原稿。不发明新事件、伤势或物品。准确直写优于硬凑比喻；不要每段感慨或结尾说教。末段停在一个具体画面或声音上。每个问题必须引用原句并说明理由；找不到就保留原稿。只回JSON：{"edits":[{"kind":"logic|repetition|verbosity|reference","quote":"原文完整短句","reason":"具体问题"}],"paragraphs":["完整改稿各段"],"situation":"三句摘要"}。`;

export function buildReadabilityEditorPrompt(scene, card) {
  const evidenceCard = Array.isArray(card.writingFacts)
    ? { ...card, levelFacts: { ...(card.levelFacts ?? {}), allowedFacts: card.writingFacts } }
    : Array.isArray(card.developmentFacts) && card.developmentFacts.length
    ? { ...card, levelFacts: { ...(card.levelFacts ?? {}), allowedFacts: card.developmentFacts } }
    : card;
  const memoryCue = String(card.protagonist?.memoryCue || '')
    .replace(/^记忆底稿[：:]?/u, '')
    .replace(/；(?:只取(?:其中)?(?:这个|一个)?细节(?:自行成句|成句)?|只用这些细节成段)$/u, '')
    .trim();
  const hasAuthoredMemory = String(scene.narrative || '').split(/\n\s*\n+/u)
    .some((paragraph) => isAuthoredMemoryParagraph(paragraph, card.protagonist?.memoryCue));
  return `行动：${card.action}。结果：${card.result}。后果：${card.authorizedConsequence || '无'}。
前情：${card.previousContext || '无'}。身体状态：${card.protagonist?.condition || '正常'}。
动作范围：${describeNarrativeActionAuthority(card.narrativeActionAuthority)}
本轮使用物品：${card.narrativeActionAuthority?.activeItems?.join('、') || '无'}。
${memoryCue && hasAuthoredMemory ? `原稿已有的回忆可保留其自然口吻与位置；事实仅来自这件往事：${memoryCue}。不添加地点、经历，不在其他段重复或扩写怀旧；不强行改成“我想起”的固定开头。` : '原稿没有受控回忆时不插入新回忆或身世。'}
事实依据：${formatWritingEvidence(evidenceCard)}
原稿中没有依据的事物、时段变化和因果解释都不能当素材。不能用“规则让它稳定”“因为这里是后室”解释未知机制。可见现象与主观猜测要分清。不强加往事、危险和新谜团。
篇幅：保留原稿的段数和段落顺序，句子长短自然；绝不能少于500个汉字，改稿汉字数不得少于原稿的95%。不能用逗号串成百字长句。靠不同的具体内容承载篇幅，不靠重复。删掉守规声明、正常体力证明和替玩家安排的下一步。不机械数代词或给物体换别名。只报告最多6处真正改掉的问题。
原稿：
${scene.narrative}`;
}

// Check that an editorial proposal has inspectable evidence, not a claimed
// score. This is NOT a literary oracle; factual/repetition gates still run on
// the entire candidate, and actual quality needs human reading of live runs.
export function verifiedReadabilityEdits(before, after, edits) {
  if (!Array.isArray(edits) || before === after) return [];
  return edits.slice(0, 6).filter((edit) =>
    ['logic', 'repetition', 'verbosity', 'reference'].includes(edit?.kind)
    && typeof edit.quote === 'string' && edit.quote.length >= 6 && edit.quote.length <= 180
    && typeof edit.reason === 'string' && edit.reason.trim().length >= 6
    && before.includes(edit.quote) && !after.includes(edit.quote))
    .map(({ kind, quote, reason }) => ({ kind, quote, reason: reason.slice(0, 200) }));
}
