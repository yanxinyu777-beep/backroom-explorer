import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildProseWorkshopTask, PROSE_WORKSHOP_MAX_CHARS } from './prose-workshop.js';
import { buildSceneWritingSystem } from './writing-action-system.js';

const card = { action: '观察水厅', result: '看清立柱和亮斑',
  writingFacts: ['圆柱下部位于水中。', '墙面和柱面有狭长矩形亮斑。'],
  protagonist: { background: ['切入前是普通上班者'], currentNeed: '想找到一处可喘息的去处',
    voiceBeat: '只可一句很轻的自嘲', condition: '体力尚可', continuity: '上一回合停在厅中' },
  narrativeActionAuthority: { inventoryItems: [], canRelocate: false }, entryPosition: '水厅' };

test('结构activation的电话、设备与墙属性只能作完整知识，不能放进所见', () => {
  for (const fact of ['墙上装有电话。', '墙上安装着一台电子设备。', '墙面覆着一层薄水雾。']) {
    for (const activationRefs of [{}, { requires: '开灯' }, { satisfied: true }, ['开灯'], '', false, 0]) {
      const input = { ...card, writingFacts: [fact], levelFacts: { writingUnits: [{ id: 'activation', text: fact,
        role: 'observation', activationRefs, unknownQualifier: { keep: true } }] } };
      const before = structuredClone(input);
      const task = buildProseWorkshopTask({ card: input });
      const knowledgeAt = task.editContext.indexOf('知识，不是新事件');
      assert.ok(knowledgeAt >= 0, `${fact}/${JSON.stringify(activationRefs)}`);
      assert.ok(!task.editContext.slice(0, knowledgeAt).includes(fact));
      assert.ok(task.editContext.slice(knowledgeAt).includes(fact));
      assert.deepEqual(input, before);
    }
  }
});

test('workshop无前置条件的旧空数组仍在所见，activation getter不被复制或当前门执行', () => {
  const fact = '墙上装有电话。';
  for (const extra of [{}, { activationRefs: undefined }, { activationRefs: null }, { activationRefs: [] }]) {
    const task = buildProseWorkshopTask({ card: { ...card, writingFacts: [fact],
      levelFacts: { writingUnits: [{ id: 'plain', text: fact, role: 'observation', ...extra }] } } });
    assert.match(task.editContext, /所见（每项只展开一次）：\n墙上装有电话/u);
    assert.doesNotMatch(task.editContext, /知识，不是新事件/u);
  }
  let reads = 0;
  const unit = { id: 'getter', text: fact, role: 'observation' };
  Object.defineProperty(unit, 'activationRefs', { enumerable: true,
    get() { reads++; throw new Error('workshop must not execute activation getter'); } });
  const task = buildProseWorkshopTask({ card: { ...card, writingFacts: [fact], levelFacts: { writingUnits: [unit] } } });
  assert.ok(task.editContext.includes('知识，不是新事件'));
  assert.equal(reads, 0);
});

test('short workshop retains existing person and factual settlement, not a paragraph template', () => {
  const task = buildProseWorkshopTask({ card });
  assert.ok(task.promptCharacters <= PROSE_WORKSHOP_MAX_CHARS);
  assert.match(task.user, /普通上班者/u);
  assert.match(task.user, /想找到一处可喘息的去处/u);
  assert.match(task.user, /只可一句很轻的自嘲/u);
  assert.match(task.user, /上一回合停在厅中/u);
  assert.match(task.user, /看清立柱和亮斑/u);
  assert.match(task.user, /始终在水厅观察，不行走/u);
  assert.doesNotMatch(task.user, /八段|8段|第[一二三四五六七八]段|各.{0,10}汉字|JSON/u);
  assert.equal(task.publicationReady, false);
  assert.equal(task.runtimeEnabled, false);
  assert.ok(task.user.includes(task.editContext));
  assert.match(task.editContext, /所见/u);
  assert.doesNotMatch(task.editContext, /写1000|回合、结算等任务词/u);
});

test('known conditional fact stays knowledge and is not shortened into occurrence', () => {
  const rule = '倘若未佩戴相应装备，在深水中很容易迷失或溺死。';
  const task = buildProseWorkshopTask({ card: { ...card,
    writingFacts: [...card.writingFacts, rule], levelFacts: { knowledgeFacts: [{ text: rule }] } } });
  assert.equal(task.user.split(rule).length - 1, 1);
  assert.ok(task.user.indexOf(rule) > task.user.indexOf('知识，不是新事件'));
});

test('没有已确认的眼下需要时不补愿望，保留实际身体与所见', () => {
  const noWant = { ...card, protagonist: { ...card.protagonist, currentNeed: '' } };
  const task = buildProseWorkshopTask({ card: noWant });
  assert.doesNotMatch(task.user, /眼下最想要|希望找到一处能喘息|希望这段路|希望回到普通生活/u);
  assert.match(task.user, /体力尚可/u);
  assert.match(task.user, /圆柱下部位于水中/u);
  assert.match(task.user, /墙面和柱面有狭长矩形亮斑/u);
  assert.equal(noWant.protagonist.currentNeed, '');
  assert.equal(task.publicationReady, false);
});

test('workshop容量与实发系统职责一致，中央接线再次包装不增长', () => {
  const scopedCard = { ...card, narrativeActionAuthority: { ...card.narrativeActionAuthority, actionKind: 'observe' } };
  const task = buildProseWorkshopTask({ card: scopedCard });
  const sentSystem = buildSceneWritingSystem(task.system, scopedCard);
  assert.equal(task.system, sentSystem, 'the compiled system already contains the single responsibility');
  assert.equal(task.promptCharacters, sentSystem.length + task.user.length);
  assert.ok(task.promptCharacters <= PROSE_WORKSHOP_MAX_CHARS);
  // Keep a complete fact at the old base-task boundary: the actual expanded
  // system must reject it, never trim a source condition to manufacture a fit.
  const baseSystem = '写原创第一人称中文冒险小说。话语来自一个普通人的具体欲望，不替读者总结道理。只输出正文。';
  const extra = PROSE_WORKSHOP_MAX_CHARS - (baseSystem.length + task.user.length);
  const boundary = { ...scopedCard, writingFacts: [scopedCard.writingFacts[0] + '甲'.repeat(Math.max(0, extra - 3)), scopedCard.writingFacts[1]] };
  assert.throws(() => buildProseWorkshopTask({ card: boundary }), /PROSE_WORKSHOP_PACKET_TOO_LARGE/u);
});

test('whole retained archive is never reintroduced behind the small selected scene packet', () => {
  const task = buildProseWorkshopTask({ card: { ...card, levelFacts: {
    knowledgeFacts: Array.from({ length: 50 }, (_, i) => ({ text: `远方第${i}处的旧实验记录` + '旧资料'.repeat(80) })),
  } } });
  assert.ok(task.promptCharacters <= 1100);
  assert.doesNotMatch(task.user, /远方第/u);
});

test('derived string mismatch does not mislabel the real room surfaces as unseen knowledge', () => {
  const real = '房间墙面泛黄，地毯潮湿，荧光灯不规则安装。';
  const task = buildProseWorkshopTask({ card: { ...card,
    writingFacts: ['墙面泛黄，地毯潮湿，荧光灯不规则安装。'],
    levelFacts: { writingUnits: [{ role: 'observation', text: real, sourceRef: { entryIndex: 1 } }] } } });
  const section = task.user.slice(task.user.indexOf('所见'), task.user.indexOf('没有回忆素材'));
  assert.match(section, /房间墙面泛黄/u);
  assert.doesNotMatch(section, /知识，不是新事件/u);
});

test('memory remains optional and comes only from the existing controlled cue', () => {
  const task = buildProseWorkshopTask({ card: { ...card, protagonist: { ...card.protagonist,
    memoryCue: '记忆底稿：雨夜站台，鞋袜湿透；只用这些细节成段' } } });
  assert.match(task.user, /可用也可不用的既有往事：雨夜站台，鞋袜湿透/u);
  assert.doesNotMatch(task.user, /必须回忆|记忆底稿|只用这些细节成段/u);
});

test('oversize inputs fail rather than cutting source conditions or hiding missing settlement', () => {
  assert.throws(() => buildProseWorkshopTask({ card: { ...card, result: '' } }), /PROSE_WORKSHOP_SETTLEMENT_MISSING/u);
  assert.throws(() => buildProseWorkshopTask({ card: { ...card,
    writingFacts: ['若' + '未知'.repeat(600) + '，才可能改变。'] } }), /PROSE_WORKSHOP_PACKET_TOO_LARGE/u);
});

test('validated three-node plan retains all core facts and explicit source-bound support', async () => {
  // Development artifact only: this fixture does not certify photos or prose.
  const path = new URL('../../artifacts/gameplay-validation/2026-10-08T14-24-45-077Z-source-itinerary.json', import.meta.url);
  const { routePlan } = JSON.parse(await readFile(path, 'utf8'));
  const supplement = routePlan.steps.map((step) => step.localFacts.find((fact) => !step.coreFactIds.includes(fact.id)));
  const task = buildProseWorkshopTask({ card: { ...card, action: '经过水道前往圆拱通道',
    result: '依次走过三处，停在圆拱通道' }, route: routePlan,
    supportFactIdsByNode: Object.fromEntries(routePlan.steps.map((step, index) => [step.nodeId, [supplement[index].id]])) });
  assert.ok(task.promptCharacters <= PROSE_WORKSHOP_MAX_CHARS);
  assert.match(task.user, /当前停在圆拱通道/u);
  assert.equal(task.nodeRequirements.length, 3);
  for (const step of routePlan.steps) {
    for (const id of step.coreFactIds) assert.ok(task.user.includes(step.localFacts.find((fact) => fact.id === id).text));
    assert.equal(task.nodeRequirements.find((node) => node.nodeId === step.nodeId).imageHash, step.assetHash);
  }
  assert.throws(() => buildProseWorkshopTask({ card, route: routePlan,
    supportFactIdsByNode: { [routePlan.steps[0].nodeId]: ['a-new-invented-depth'] } }), /PROSE_WORKSHOP_SUPPORT_FACT_UNBOUND/u);
  const cloned = structuredClone(routePlan);
  cloned.steps[0].localFacts[0].text = '柱脚在水里，水深两米。';
  assert.throws(() => buildProseWorkshopTask({ card, route: cloned }), /SOURCE_ROUTE_PLAN_CHANGED/u);
});

test('reference is bounded in length with distinct source cores, not a quality certificate', async () => {
  const reference = await readFile(new URL('../../docs/PROSE_REFERENCE_2026-10-09.md', import.meta.url), 'utf8');
  const prose = reference.match(/```text\r?\n([\s\S]*?)\r?\n```/u)?.[1]?.trim() ?? '';
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  assert.ok(han >= 1000 && han <= 1400, `reference Han count ${han}`);
  for (const phrase of ['圆柱', '矩形亮斑', '扶手水道', '两侧', '右侧墙体', '圆形拱洞', '左侧', '短台阶']) assert.ok(prose.includes(phrase));
});
