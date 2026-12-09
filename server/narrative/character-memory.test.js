import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCharacterMemories, proposeCharacterMemories as proposeReviewedMemories, liveCharacterMemoryPrompt,
  LIVE_CHARACTER_MEMORY_POLICY, characterMemoryReviewInput, decodeCharacterMemoryDecision } from './character-memory.js';
import { normalizeCharacterMemories, applyCharacterMemoryProposal, CHARACTER_MEMORY_LIMITS } from '../../src/character-memory.js';
import { buildProtagonistVoice } from './protagonist-voice.js';
import { buildSingleScenePrompt } from './scene-blocks.js';
import { currentNarrativeText } from './memory-marker.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { validateSimplifiedSceneQuality as validateSimplifiedScene } from './simplified-quality.js';

const episode = '我想起切入前的一个雨夜，下班后我把伞靠在出租屋门边，便当已经凉了。我那时只嫌回家的路太长。';
const person = (memories = []) => ({ memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: memories, memoryCue: '' });

test('v42文学：现实往事仍可不写，若写须影响当下注意或期待，不增加记忆额度', () => {
  for (const memories of [[], [{ id: 'M1', text: episode }]]) {
    const protagonist = person(memories); const before = structuredClone(protagonist);
    const prompt = liveCharacterMemoryPrompt(protagonist);
    assert.match(prompt, /也可以不写回忆/u);
    assert.match(prompt, /影响当下的注意或期待/u);
    assert.match(prompt, /最多一段、140汉字/u);
    assert.match(prompt, /不编后室经历、知识来历/u);
    assert.deepEqual(protagonist, before);
  }
});
// Synthetic protocol classification for deterministic tests, not a claim
// that a model actually checked the fixture's semantic correctness.
const proposeCharacterMemories = (narrative, protagonist, choice = 'new') => proposeReviewedMemories(narrative, protagonist,
  decodeCharacterMemoryDecision(characterMemoryReviewInput(narrative, protagonist), choice));

test('实时生活片段仅提议精确正文片段，不生成预写正文、不额外调用模型', () => {
  const narrative = `白砖没有变。\n\n${episode}\n\n眼前的白色仍让人陌生。`;
  const before = structuredClone(person());
  const proposal = proposeCharacterMemories(narrative, before);
  assert.deepEqual(before, person());
  assert.equal(proposal.additions.length, 1);
  const [{ start, end, text }] = proposal.additions;
  assert.equal(narrative.slice(start, end), text);
  assert.equal(text, episode);
  assert.deepEqual(applyCharacterMemoryProposal([], { narrative, characterMemoryProposal: proposal }), [{ id: 'M1', text: episode }]);
  assert.equal(proposeCharacterMemories(narrative, {}), undefined);
});

test('承接事实跨层跨回合，真实人物愿望送到主提示词，不再投放预写微小说', () => {
  const known = [{ id: 'M1', text: episode }];
  const protagonist = buildProtagonistVoice({ context: { levelTurn: 6, characterMemories: known, player: { hydration: 35 } } });
  assert.deepEqual(protagonist.personalMemories, known);
  assert.equal(protagonist.memoryCue, '');
  const prompt = buildSingleScenePrompt({ protagonist });
  assert.match(prompt, /眼下想喝一口能放心咽下的水/u);
  assert.ok(prompt.includes(episode));
  assert.match(prompt, /事实须沿用/u);
  assert.match(prompt, /实时创作/u);
  assert.doesNotMatch(prompt, /不补写过去经历|不补具体旧事|记忆底稿/u);
  assert.match(prompt, /普通城市上班者/u);
});

test('回忆中的水杯和刀具不生成现场实物；明确回到现场后仍检查实际动作', () => {
  const past = '我想起切入前，母亲在厨房洗水杯，我把美工刀留在办公室的抽屉里。';
  const scene = `${past}\n\n眼前的瓷砖发白。我拿起美工刀，扶住水杯。`;
  const inspected = inspectCharacterMemories(scene, person());
  assert.equal(inspected.errors.length, 0);
  assert.equal(inspected.episodes.length, 1);
  assert.ok(!currentNarrativeText(past).trim());
  const present = currentNarrativeText(scene);
  assert.match(present, /我拿起美工刀/u);
  assert.match(present, /扶住水杯/u);
  assert.doesNotMatch(extractCurrentVisualEvidence(past).join('；'), /美工刀|水杯/u);
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [], inventoryItems: [] };
  assert.ok(findNarrativeActionViolations(scene, authority).some(({ code }) => code === 'unchosen_pickup_action'));
});

test('同段回到现场后，不将当前触碰写进旧事记录，也不隐藏当前断言', () => {
  const narrative = `${episode}现在我摸到墙上的水珠。`;
  const result = inspectCharacterMemories(narrative, person());
  assert.equal(result.errors.length, 0);
  assert.equal(result.episodes[0].text, episode);
  assert.match(currentNarrativeText(narrative), /现在我摸到墙上的水珠/u);
});

test('普通生活授权不扩展为后室履历、虚构知识渠道或当前状态记忆', () => {
  for (const text of ['我想起现实里，同事告诉我Level 37的水可以喝。',
    '我想起在后室的第七层救过一个流浪者。', '我记得我曾经在层级里找到杏仁水。']) {
    const inspected = inspectCharacterMemories(text, person());
    assert.ok(inspected.errors.some(({ code }) => code === 'character_memory_scope'), text);
    assert.throws(() => proposeCharacterMemories(text, person()));
  }
  assert.equal(inspectCharacterMemories('我想起自己没带水杯。', person()).episodes.length, 0);
});

test('一段上限、记录总量上限，不静默截断、不遗忘已确认事实', () => {
  assert.ok(inspectCharacterMemories(`${episode}\n\n我记得现实里，同事总在午休时给家里打电话。`, person()).errors
    .some(({ code }) => code === 'character_memory_overflow'));
  const known = Array.from({ length: CHARACTER_MEMORY_LIMITS.episodes }, (_, index) => ({ id: `M${index + 1}`, text: `${episode}第${index}次。` }));
  assert.equal(normalizeCharacterMemories(known).length, 8);
  assert.equal(inspectCharacterMemories(episode, person(known)).errors.length, 0);
  assert.throws(() => proposeCharacterMemories(episode, person(known), 'new'), /REVIEW_NOT_QUALIFIED/u);
  assert.match(liveCharacterMemoryPrompt(person(known)), /不再新增/u);
  assert.throws(() => normalizeCharacterMemories([...known, { id: 'M9', text: episode }]));
  assert.throws(() => normalizeCharacterMemories([{ id: 'M1', text: '我想起切入前。'.repeat(60) }]));
});

test('已满时沿用旧事的改述不会被算成第九条，原记录不覆盖；未知或漏分类不入档', () => {
  const known = Array.from({ length: 8 }, (_, index) => ({ id: `M${index + 1}`, text: `我想起切入前，下班的地铁总很挤。第${index}次。` }));
  const body = '我想起切入前，下班时地铁车厢里总挤满了人。';
  const before = structuredClone(known);
  const proposal = proposeCharacterMemories(body, person(known), 'M1');
  assert.deepEqual(proposal.additions, []);
  assert.deepEqual(proposal.base, before);
  assert.deepEqual(applyCharacterMemoryProposal(known, { narrative: body, characterMemoryProposal: proposal }), before);
  assert.throws(() => proposeReviewedMemories(body, person(known)));
  assert.throws(() => proposeCharacterMemories(body, person(known), 'M99'));
  assert.deepEqual(known, before);
});

test('原句篡改、基线丢失和记忆ID覆盖均不能入档', () => {
  const proposal = proposeCharacterMemories(episode, person());
  assert.throws(() => applyCharacterMemoryProposal([], { narrative: episode.replace('雨夜', '冬夜'), characterMemoryProposal: proposal }));
  assert.throws(() => applyCharacterMemoryProposal([{ id: 'M1', text: '既有的普通生活往事。' }], { narrative: episode, characterMemoryProposal: proposal }));
  const bad = structuredClone(proposal); bad.additions[0].id = 'M2';
  assert.throws(() => applyCharacterMemoryProposal([], { narrative: episode, characterMemoryProposal: bad }));
  const missingBase = structuredClone(proposal); delete missingBase.base;
  assert.throws(() => applyCharacterMemoryProposal([], { narrative: episode, characterMemoryProposal: missingBase }));
});

test('授权回忆不再被旧给定底稿门槛拒绝，未授权调用仍保留原硬规则', () => {
  const narrative = `我曾经住在普通的城市出租屋里。${episode}`;
  const scene = { narrative, situation: '我看着墙面。白光仍在。位置不变。', suggestedActions: ['观察墙面', '原地等待', '查看地面'], effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } };
  assert.ok(!validateSimplifiedScene(scene, { sceneCard: { protagonist: person() } }).errors
    .some(({ message }) => message.includes('普通上班者背景不授权')));
  assert.ok(validateSimplifiedScene(scene, { sceneCard: { protagonist: { memoryCue: '' } } }).errors
    .some(({ message }) => message.includes('普通上班者背景不授权')));
});

test('清楚的普通生活习惯不必机械照抄切入前起句，也不要求写回忆', () => {
  const past = '从前我最厌烦排队，轮到自己时还会嫌收银员动作太慢。';
  const body = `${past}此刻那点厌烦却显得奢侈。`;
  const inspected = inspectCharacterMemories(body, person());
  assert.equal(inspected.errors.length, 0);
  assert.equal(inspected.episodes[0].text, past);
  assert.equal(inspectCharacterMemories('我只想要一顿热饭。', person()).episodes.length, 0);
});
