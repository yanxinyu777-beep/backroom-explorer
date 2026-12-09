import { describeNarrativeActionAuthority } from './action-authority.js';
import { compileSceneWritingFacts, sceneInvariantFacts } from './scene-blocks.js';
import { LIVE_CHARACTER_MEMORY_POLICY, liveCharacterMemoryPrompt } from './character-memory.js';

/** Three small writing jobs, not three attempts at the same chapter. The
 * archive remains authoritative. Previous prose provides rhythm only. */
export function allocateChapterFacts(card = {}) {
  const facts = [...new Set(card.writingFacts ?? compileSceneWritingFacts(card))];
  const physical = /墙|顶|地面|建筑|房间|走廊|通道|街道|海|岛|沙|树|柱|平台|楼梯|阶梯|门|窗|瓷砖|方砖|地毯/u;
  const rule = /危险|风险|溺|迷路|必须|不得|禁止|一旦|如果|若|免费|结算|扫描|只有/u;
  const foreground = facts.filter((fact) => physical.test(fact) && !rule.test(fact));
  const ordered = [...foreground, ...facts.filter((fact) => !foreground.includes(fact))];
  const firstCount = Math.max(1, Math.ceil(ordered.length / 3));
  const secondCount = Math.ceil((ordered.length - firstCount) / 2);
  return [ordered.slice(0, firstCount), ordered.slice(firstCount, firstCount + secondCount), ordered.slice(firstCount + secondCount)];
}

function cleanCue(card) {
  return String(card.protagonist?.memoryCue || '').replace(/^记忆底稿[：:]?/u, '')
    .replace(/；(?:只用这些细节成段|只取其中一个细节(?:自行成句)?|只用这些细节)$/u, '').trim();
}

function tailOf(narrative) {
  const sentences = String(narrative || '').match(/[^。！？]+[。！？]?/gu) ?? [];
  return sentences.slice(-2).join('').slice(-160);
}

export function buildChapterPrompt(card = {}, stage = 1, previousProse = '') {
  if (!Number.isInteger(stage) || stage < 1 || stage > 3) throw new RangeError('stage must be 1..3');
  const allocation = allocateChapterFacts(card);
  const cue = stage === 3 ? cleanCue(card) : '';
  const liveMemory = card.protagonist?.memoryPolicy === LIVE_CHARACTER_MEMORY_POLICY;
  const facts = allocation[stage - 1];
  const used = allocation.slice(0, stage - 1).flat();
  const authority = describeNarrativeActionAuthority(card.narrativeActionAuthority) || '仅结算玩家所选行动';
  const task = stage === 1
    ? '写这个场面的开头，共400至500汉字，自然分段。首句进入现场，不从身世开始。让视线遇到不同事物；描述中带出人物的期待，不解释世界设定。'
    : stage === 2
      ? '写同一场面的中段，共400至500汉字，自然分段。新细节可以改变刚才的期待，让人物产生一个具体念头；不强制转成犹疑，描述不要复述前文。不回顾或总结。'
      : `写同一场面的末段，共300至400汉字，自然分段。写新细节怎样牵动主人公想要的东西。${liveMemory ? liveCharacterMemoryPrompt(card.protagonist) : cue ? `如果现场自然牵起，可短暂回忆这个已知瞬间，也可不写回忆：${cue}。不固定回忆段号或起句。` : '只写当下念头，不编过去经历。'}最后用眼前一个具体画面收住，不决定下一步，也不总结道理。`;
  return `${task}\n第一人称。写清楚、克制的小说：事物先出现，人的心思随后改变；长短句相间，允许自嘲和迟疑，别反复解释怕死、想回家。只输出正文，段间空行。
玩家所选：${card.action}。已经发生：${card.result}。${stage === 1 ? '开头兑现这一次行动。' : '行动已在开头兑现，不再执行一次。'}
前情：${card.previousContext || '切入刚刚结束'}。${authority}不自行触摸、探脚、移动或操作别的东西；尝试也算动作。
${previousProse ? `上一片段最后一句（只接语气，不当事实）：${tailOf(previousProse)}\n` : ''}${used.length ? `已展开、不再铺写：${used.join('；')}\n` : ''}本片段素材：${facts.join('；') || '只写人物当下反应，不补新事件'}
边界：${sceneInvariantFacts(card).join('') || '场景不自行产生新异常'}
规则是知识，旧案例不在现场；只使用给定事实，保留条件。身体状态沿用前情，不增加伤病。${stage === 3 && liveMemory ? '' : stage !== 3 || !cue ? '不写过去经历。' : '不编另一段回忆。'}不要汇报自己只看、不动、不碰。`;
}
