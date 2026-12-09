import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAuthoredMemoryParagraph, isKnowledgeRecallSentence, isPrescribedMemoryParagraph, MEMORY_MARKER, currentNarrativeText, projectNarrativeMemorySpans } from './memory-marker.js';
import { inspectCharacterMemories, LIVE_CHARACTER_MEMORY_POLICY } from './character-memory.js';
import { findNarrativeActionViolations } from './action-authority.js';
import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

test('比起或相比于的普通现实参照不占往事，后续当前行动与水汽仍完整检查', () => {
  for (const connector of ['比起', '相比于']) {
    const comparison = `${connector}在现实里为了赶时间用冷水随便冲一把脸，`;
    const present = '此刻墙面上有水汽，我拿起一把美工刀。';
    const value = comparison + present;
    assert.equal(isAuthoredMemoryParagraph(value), false, connector);
    assert.deepEqual(projectNarrativeMemorySpans(value).past, [], connector);
    assert.deepEqual(projectNarrativeMemorySpans(value).comparisons.map(span => span.text), [comparison]);
    assert.equal(currentNarrativeText(value), present);
    assert.ok(findNarrativeActionViolations(value, { actionKind: 'observe', canRelocate: false,
      inventoryItems: [], activeItems: [], capabilityIds: [] }).some(issue => issue.code === 'unchosen_pickup_action'));
  }
  for (const value of ['比起在后室层级里洗漱的生活，眼前的房间更亮。',
    '相比于在Level 37遇见实体的生活，眼前更亮。',
    '比起在现实里某次下班后我在公司洗脸的那天，此刻更冷。',
    '相比于在现实里那次加班的晚上，眼前的墙很亮。',
    '比起眼前这间房间的光线，现实里的灯更亮。']) {
    assert.deepEqual(projectNarrativeMemorySpans(value).comparisons, [], value);
  }
});

test('把将的宾语来源属格不是时间锚点，当前手势留下，确切以前仍是真往事', () => {
  for (const value of ['我把现实里的疲惫暂时隔在外面，我伸手摸墙面。',
    '我将现实中的惶恐暂时压下，墙面上有水汽。']) {
    assert.equal(isAuthoredMemoryParagraph(value), false, value);
    assert.deepEqual(projectNarrativeMemorySpans(value).past, [], value);
    assert.equal(currentNarrativeText(value), value);
  }
  const current = '我把现实里的疲惫暂时隔在外面，我伸手摸墙面。';
  assert.ok(findNarrativeActionViolations(current, { actionKind: 'observe', canRelocate: false,
    sceneObjects: ['墙面'], inventoryItems: [], activeItems: [], capabilityIds: [] }).some(issue => issue.code === 'unchosen_contact_action'));
  const past = '以前我把现实里的旧照片放进公司的抽屉。';
  assert.equal(isAuthoredMemoryParagraph(past), true);
  assert.equal(currentNarrativeText(past), '');
  const prefix = '我把现实里的疲惫暂时隔在外面，';
  const mixed = prefix + '才想起切入前母亲在厨房等我的那天。';
  assert.ok(currentNarrativeText(mixed).includes(prefix));
});

test('v44完整927稿只识别一段真实出租屋往事，不抹去当前水汽及食物绝无', async () => {
  const directory = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/', import.meta.url);
  const rawCard = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const rawDraft = await readFile(new URL('005-draft_inspection.json', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(rawCard); const { narrative } = JSON.parse(rawDraft);
  const inspection = inspectCharacterMemories(narrative, card.protagonist);
  assert.equal(inspection.episodes.length, 1);
  assert.match(inspection.episodes[0].text, /^以往在出租屋/u);
  assert.ok(!inspection.errors.some(issue => issue.code === 'character_memory_overflow'));
  const current = currentNarrativeText(narrative);
  assert.ok(current.includes('裹着微凉的水汽'));
  assert.ok(current.includes('没有食物'));
  assert.ok(current.includes('我攥紧的指尖慢慢松开'));
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), rawCard);
  assert.equal(await readFile(new URL('005-draft_inspection.json', directory), 'utf8'), rawDraft);
});

test('历史习惯仅作名词修饰时不占往事槽，当前头名词和触摸动作仍完整可查', () => {
  const text = '😀我摸那面往日里最容易积灰的墙，此刻墙上有灰尘。';
  const projection = projectNarrativeMemorySpans(text);
  assert.deepEqual(projection.past, []);
  assert.equal(currentNarrativeText(text), '😀我摸那面墙，此刻墙上有灰尘。');
  assert.equal(projection.historicalModifiers?.length, 1);
  const [modifier] = projection.historicalModifiers;
  assert.equal(modifier.text, '往日里最容易积灰的');
  assert.equal(text.slice(modifier.start, modifier.end), modifier.text);
  assert.equal(modifier.kind, 'historical-property-modifier');
  assert.deepEqual(inspectCharacterMemories(text, { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] }).episodes, []);
  assert.ok(findNarrativeActionViolations(currentNarrativeText(text).replace(/^😀/u, ''), { actionKind: 'observe', canRelocate: false,
    sceneObjects: ['墙面'], activeItems: [], inventoryItems: [], capabilityIds: [] }).length);
  assert.equal(currentNarrativeText('以往容易积灰的墙，此刻亮着。'), '墙，此刻亮着。');
  for (const span of [...projection.current, ...projection.historicalModifiers]) assert.equal(text.slice(span.start, span.end), span.text);
});

test('历史属性名词修饰不吞真实往事，也不替引语、假设或比较安装新投影', () => {
  const past = '我想起切入前，在出租屋里，我摸着往日里容易积灰的墙。';
  const projection = projectNarrativeMemorySpans(past);
  assert.equal(currentNarrativeText(past), '');
  assert.deepEqual(projection.past.map(span => span.text), [past]);
  assert.deepEqual(projection.historicalModifiers, []);
  for (const text of ['如果往日里容易积灰的墙此刻有灰尘，我也许会看见。',
    '墙上写着：“往日里容易积灰的墙，此刻有灰尘。”',
    '墙面像往日里容易积灰的旧墙，眼前的墙仍然光亮。',
    '往日里墙面容易积灰，此刻墙上有灰尘。',
    '此刻最容易积灰的墙面上有灰尘。']) {
    assert.deepEqual(projectNarrativeMemorySpans(text).historicalModifiers, [], text);
  }
});

test('v44真实想起后当前房间仍是当前认知，不把资源断言藏进往事', async () => {
  const filename = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/005-draft_inspection.json', import.meta.url);
  const raw = await readFile(filename, 'utf8');
  const { narrative } = JSON.parse(raw);
  const paragraph = narrative.split(/\n\s*\n/u)[4];
  const recognition = paragraph.split('。')[0] + '。';
  assert.ok(recognition.startsWith('只是我很快想起，这间屋里没有'));
  assert.equal(isAuthoredMemoryParagraph(recognition), false);
  assert.equal(currentNarrativeText(recognition), recognition);
  assert.ok(currentNarrativeText(paragraph).includes('想起，这间屋里没有能填饱肚子的食物'));
  assert.ok(!projectNarrativeMemorySpans(paragraph).past.some(span => span.text.includes('空空的储物处')));
  assert.equal(await readFile(filename, 'utf8'), raw);
});

test('v44真实以往出租屋是过去，后续在这里返回当前且不回吞前面的可见台面', async () => {
  const filename = new URL('../../artifacts/gameplay-validation/neutral-illustrated-v44-20261107/005-draft_inspection.json', import.meta.url);
  const raw = await readFile(filename, 'utf8');
  const { narrative } = JSON.parse(raw);
  const paragraph = narrative.split(/\n\s*\n/u)[3];
  const projection = projectNarrativeMemorySpans(paragraph);
  assert.ok(projection.past.some(span => span.text.startsWith('以往在出租屋，') && span.text.includes('生怕半路用空')));
  assert.ok(currentNarrativeText(paragraph).includes('台面同样干净得发亮'));
  assert.ok(!currentNarrativeText(paragraph).includes('每个月都要精打细算着用'));
  assert.ok(currentNarrativeText(paragraph).includes('在这里不用算计，只要伸手就能拿到'));
  for (const span of [...projection.current, ...projection.past]) assert.equal(paragraph.slice(span.start, span.end), span.text);
  assert.equal(await readFile(filename, 'utf8'), raw);
});

test('逗号后的当前回想保持动作检查，确切过去与过去说话人的这里不获当前豁免', () => {
  const current = '我忽然记起，这间房间里还有东西，我拿起一把美工刀。';
  assert.equal(currentNarrativeText(current), current);
  assert.ok(findNarrativeActionViolations(current, { actionKind: 'observe', canRelocate: false,
    activeItems: [], inventoryItems: [], capabilityIds: [] }).some(issue => issue.code === 'unchosen_pickup_action'));
  for (const past of ['我想起，这间屋里去年还住着我的母亲。',
    '以往在出租屋，同事说：“在这里，我总算能睡好一觉。”']) {
    assert.equal(isAuthoredMemoryParagraph(past), true, past);
    assert.equal(currentNarrativeText(past), '', past);
  }
  for (const value of ['如果我想起，这间房间里可能出现一扇门。',
    '我说：“我想起，这间房间里还有一扇门。”']) {
    assert.deepEqual(projectNarrativeMemorySpans(value).past, [], value);
    assert.deepEqual(extractCurrentVisualEvidence(value), [], value);
  }
});

test('共用比较投影：真实841稿的日常气味/饼干比较不成为当前世界物品', async () => {
  const directory = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/', import.meta.url);
  const cardRaw = await readFile(new URL('001-scene_card.json', directory), 'utf8');
  const bodyRaw = await readFile(new URL('004-model_response.json', directory), 'utf8');
  const { sceneCard: card } = JSON.parse(cardRaw);
  const { response: narrative } = JSON.parse(bodyRaw);
  const projection = projectNarrativeMemorySpans(narrative);
  const current = currentNarrativeText(narrative);
  assert.ok(!current.includes('混杂着外卖和打印墨水气味的午后'));
  assert.ok(!current.includes('抽屉里常年放着饼干的日子比起来'));
  assert.ok(current.includes('没有水'));
  assert.ok(current.includes('下意识按了按自己的胃'));
  assert.ok(projection.comparisons.some(span => span.text.includes('打印墨水')));
  assert.ok(projection.comparisons.some(span => span.text.includes('饼干')));
  for (const span of projection.comparisons) {
    assert.equal(narrative.slice(span.start, span.end), span.text);
    assert.ok(!projection.past.some(past => span.start < past.end && span.end > past.start));
  }
  const quality = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card, actionText: card.action });
  assert.ok(!quality.errors.some(issue => issue.code === 'unauthorized_term' && issue.details.includes('饼干')));
  assert.ok(!quality.errors.filter(issue => issue.code === 'unsupported_scene_assertion')
    .flatMap(issue => issue.unsupportedDetails).some(issue => issue.identity === '新增的气味或气息' && issue.fragment === '水气味'));
  assert.equal(await readFile(new URL('001-scene_card.json', directory), 'utf8'), cardRaw);
  assert.equal(await readFile(new URL('004-model_response.json', directory), 'utf8'), bodyRaw);
});

test('共用比较投影：精确比较不占往事槽，同段当前事实、取物和同词另现仍检查', () => {
  const comparison = '和写字楼里随时能点到外卖、抽屉里常年放着饼干的日子比起来，';
  const value = `房间里没有水，${comparison}这里的食物太少。我拿起饼干，放入口袋。`;
  const current = currentNarrativeText(value);
  assert.ok(current.includes('房间里没有水'));
  assert.ok(current.includes('这里的食物太少'));
  assert.ok(current.includes('我拿起饼干，放入口袋'));
  assert.ok(!current.includes('抽屉里常年放着饼干'));
  const protagonist = { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] };
  assert.deepEqual(inspectCharacterMemories(comparison, protagonist).episodes, []);
  const card = { forbiddenTerms: ['饼干'], protagonist,
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, inventoryItems: [], activeItems: [], capabilityIds: [] } };
  const quality = validateSimplifiedSceneQuality({ narrative: value }, { sceneCard: card });
  assert.ok(quality.errors.some(issue => issue.code === 'unauthorized_term' && issue.details.includes('饼干')));
  assert.ok(findNarrativeActionViolations(value, card.narrativeActionAuthority).some(issue => issue.code === 'unchosen_pickup_action'));
});

test('共用比较投影：不把同物比较、当前指示或旧后室经历一概遮成日常参照', () => {
  for (const value of ['我拿着和写字楼里一样的饼干。',
    '和眼前写字楼里刚拿起饼干的日子比起来，我很平静。',
    '和上一个后室层级里放着饼干的日子比起来，这里更冷。',
    '和Level11写字楼里有饼干的日子比起来，这里更冷。',
    '和写字楼里靠杏仁水和饼干生活的日子比起来，这里更冷。',
    '这里过去是一间办公室，现在我拿起饼干。',
    '墙上写着：“和写字楼里有饼干的日子比起来，这里更冷。”']) {
    assert.deepEqual(projectNarrativeMemorySpans(value).comparisons, [], value);
    assert.ok(currentNarrativeText(value).includes('饼干'), value);
  }
  const episode = '和昨天下班时在写字楼拿起饼干的那次相比，我现在没有食物。';
  const projected = projectNarrativeMemorySpans(episode);
  assert.deepEqual(projected.comparisons, []);
  assert.ok(projected.past.some(span => span.text.includes('饼干')));
  assert.ok(currentNarrativeText(episode).includes('现在没有食物'));
});

test('光线、走廊与出口不能把现场段误判为咖啡记忆', () => {
  const office = '凌晨的写字楼里，售货机蓝光混在顶灯下，我把凉透的纸杯咖啡喝完。清洁车从走廊另一端慢慢推来，那片光再冷，也照得见出口牌';
  const current = '我望着走廊里的冷光，出口在远处，方向仍然没有变化。';
  assert.equal(isPrescribedMemoryParagraph(current, office), false);
  assert.equal(isAuthoredMemoryParagraph(current, office), false);
  const past = '凌晨的写字楼里，我喝完纸杯咖啡，清洁车从走廊另一端推来。';
  assert.equal(isPrescribedMemoryParagraph(past, office), true);
  assert.equal(currentNarrativeText(`${past}\n\n眼前只有一座岛。`, office), '眼前只有一座岛。');
});

const cue = '记忆底稿：公司茶水间里，饮水机迟钝地加热，玻璃杯壁慢慢凝起水汽。红灯迟迟不肯变绿，隔壁同事抱怨加班，我只盼接满水就回到工位；只用这些细节成段';

test('无人告知的危险和无署名规律回想是知识，不遮蔽后续当前现场', () => {
  for (const value of ['我忽然想起没人说过水底和拱洞里什么最杀人。',
    '我想起一个规律：仪器在本层不能正常工作。', '我记得无人知道这水底有什么。']) {
    assert.equal(isKnowledgeRecallSentence(value), true, value);
    assert.equal(isAuthoredMemoryParagraph(value), false, value);
    assert.equal(currentNarrativeText(`${value}凉风从墙边吹来，我扶着栏杆。`), `${value}凉风从墙边吹来，我扶着栏杆。`);
  }
  const mixed = '我想起没人说明水里有什么，我扶着旁边的栏杆。';
  assert.equal(isKnowledgeRecallSentence(mixed), false);
  assert.equal(isAuthoredMemoryParagraph(mixed), false);
  assert.equal(currentNarrativeText(mixed), mixed);
  assert.equal(isAuthoredMemoryParagraph('我想起去年母亲在厨房告诉我别游泳。'), true);
  assert.equal(isAuthoredMemoryParagraph('我想起杯壁水汽，它意味着温度刚好能入口。'), true);
});

test('当前装备回想不隐藏后文现场与越权动作，明确往事仍属记忆', () => {
  for (const value of ['我想起没带任何装备。再往前，我走进了水池。',
    '我记得背包里只剩半瓶水。柱子旁的水面泛着涟漪。',
    '我想起自己没有带潜水装备，目光仍然停在水边。']) {
    assert.equal(isAuthoredMemoryParagraph(value, cue), false, value);
    assert.equal(currentNarrativeText(value, cue), value);
  }
  assert.equal(isAuthoredMemoryParagraph('我想起没带钥匙的那天，母亲站在门口等我。', cue), true);
  assert.equal(isAuthoredMemoryParagraph('我记得昨天背包里还有水。', cue), true);
  const knowledge = '我记得书上说过，深水入口通常是螺旋阶梯。眼下有一枚旋涡，我走了过去。';
  assert.equal(isAuthoredMemoryParagraph(knowledge, cue), false);
  assert.equal(currentNarrativeText(knowledge, cue), knowledge);
});

test('分词器产生的我把不是既定记忆锚点，资料引用不能凭语法片段进入往事', () => {
  const officeCue = '记忆底稿：办公楼保洁间里，我把湿手套搭在电暖器旁的纸箱上，门外还有人抱怨空调太热。那点抱怨听来烦人，却证明整栋楼里还有许多活人；只用这些细节成段';
  const knowledge = '我记得书上说过，通往深水的入口通常是阶梯。眼下这个确实像阶梯。我把手从兜边悄悄收回。';
  assert.equal(isPrescribedMemoryParagraph(knowledge, officeCue), false);
  assert.equal(isAuthoredMemoryParagraph(knowledge, officeCue), false);
  assert.equal(currentNarrativeText(knowledge, officeCue), knowledge);
});

test('当下任务与资料回想不抢占现实记忆槽', () => {
  for (const text of [
    '它们像沉默的标识，让我想起仍需辨认路线。',
    '我记起本轮只要观察池边，路线还未确认。',
    '我记得文档说深水容易迷路或溺亡。',
    '我想起水池，目光仍落在蓝绿色水面。',
  ]) {
    assert.equal(MEMORY_MARKER.test(text), true);
    assert.equal(isAuthoredMemoryParagraph(text, cue), false, text);
    assert.equal(isAuthoredMemoryParagraph(text), false, text);
  }
  assert.equal(isAuthoredMemoryParagraph('这些楼梯似乎曾经不在水里。'), false);
  assert.equal(isAuthoredMemoryParagraph('我猜这里曾经是泳池。'), false);
});

test('回想的直接宾语明确属于眼下时，不虚构一次过去再现在的切换', () => {
  const protagonist = { memoryPolicy: LIVE_CHARACTER_MEMORY_POLICY, personalMemories: [] };
  for (const recall of ['想起', '记起', '忆起', '记得', '回想起', '回忆起']) {
    for (const deictic of ['眼下', '此刻', '现在', '目前', '当前', '眼前', '面前', '本轮', '本回合']) {
      for (const subject of ['', '自己']) {
        const value = `我才${recall}${subject}${deictic}最棘手的事，墙面仍有一层水雾。`;
        const projection = projectNarrativeMemorySpans(value);
        assert.equal(isAuthoredMemoryParagraph(value), false, value);
        assert.deepEqual(projection.past, [], value);
        assert.deepEqual(projection.ambiguous, [], value);
        assert.equal(currentNarrativeText(value), value);
        assert.deepEqual(inspectCharacterMemories(value, protagonist).errors, [], value);
      }
    }
  }
  const currentWorkplace = '我记起此刻公司的墙面仍很洁白。';
  assert.equal(isAuthoredMemoryParagraph(currentWorkplace), false);
  assert.equal(currentNarrativeText(currentWorkplace), currentWorkplace);
});

test('当前回想完整交还现场检查，不隐藏紧随的动作和可见场景断言', () => {
  const value = '我才想起眼下最棘手的事，我拿起一把美工刀。墙上还有一扇打开的门。';
  assert.equal(currentNarrativeText(value), value);
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], inventoryItems: [], capabilityIds: [] };
  assert.ok(findNarrativeActionViolations(value, authority).some(({ code }) => code === 'unchosen_pickup_action'));
  const evidence = extractCurrentVisualEvidence(value, { retainOriginal: true });
  assert.ok(evidence.some(({ text }) => text.includes('墙上还有一扇打开的门')));
  for (const { originalText } of evidence) assert.ok(value.includes(originalText));
});

test('现在位于回想之前或同子句带确切过去，不把真正旧事当成当前认知', () => {
  for (const value of [
    '现在我才想起切入前，下班后我把伞放在出租屋。',
    '我想起眼前的水池是我去年路过的那个。',
    '我想起眼前这面墙让我想到小时候的公司。',
    '我记得此刻最紧迫的事是昨天忘了关电脑。',
  ]) {
    const projection = projectNarrativeMemorySpans(value);
    assert.equal(isAuthoredMemoryParagraph(value), true, value);
    // Unresolvable mixed-time clauses stay fully inspectable, never get a
    // past-scene exemption just because a recognition verb was encountered.
    assert.ok(projection.past.length || projection.ambiguous.length, value);
    if (projection.ambiguous.length) assert.equal(projection.past.length, 0, value);
  }
});

test('先想起当前问题再进入旧事，精确边界不反向吞掉当前子句', () => {
  const present = '我才记起眼下最棘手的事，';
  const past = '昨天下班我把晚饭忘在公司的茶水间。';
  const value = `${present}${past}`;
  const projection = projectNarrativeMemorySpans(value);
  assert.equal(currentNarrativeText(value), present);
  assert.deepEqual(projection.past.map(({ text }) => text), [past]);
  assert.deepEqual(projection.ambiguous, []);
  for (const span of [...projection.past, ...projection.current]) assert.equal(value.slice(span.start, span.end), span.text);
});

test('引语与假设里的当前回想不变为现在的可拍实景，过去说话人的现在仍属于过去', () => {
  for (const value of [
    '如果我想起眼下最棘手的事，墙上可能出现一扇门。',
    '我说：“我想起眼下最棘手的事，墙上出现了一扇门。”',
  ]) {
    assert.deepEqual(projectNarrativeMemorySpans(value).past, []);
    assert.deepEqual(extractCurrentVisualEvidence(value), []);
  }
  const written = '墙上写着：“我想起眼下最棘手的事，墙上出现了一扇门。”';
  assert.deepEqual(projectNarrativeMemorySpans(written).past, []);
  assert.equal(currentNarrativeText(written), written);
  const past = '我想起切入前，同事说：“我想起现在最棘手的事，公司还没发工资。”';
  assert.equal(currentNarrativeText(past), '');
  assert.deepEqual(projectNarrativeMemorySpans(past).past.map(({ text }) => text), [past]);
});

test('真实v39只修当前回想的假scope；两段真实往事和原失败证据仍保留', async () => {
  const directory = new URL('../../artifacts/text-validation/bound-materials-v39-20261026/', import.meta.url);
  const value = await readFile(new URL('best-narrative.txt', directory), 'utf8');
  const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory), 'utf8')).sceneCard;
  const inspected = inspectCharacterMemories(value, card.protagonist);
  assert.equal(inspected.episodes.length, 2);
  assert.ok(inspected.errors.some(({ code }) => code === 'character_memory_overflow'));
  assert.ok(!inspected.errors.some(({ code, details }) => code === 'character_memory_scope'
    && details.some(text => text.includes('我才想起眼下最棘手的事'))));
  assert.ok(currentNarrativeText(value).includes('我才想起眼下最棘手的事，食物早已匮乏'));
  const closed = JSON.parse(await readFile(new URL('result.json', directory), 'utf8'));
  assert.equal(closed.machinePassed, false);
  assert.equal(closed.budget.used.textCalls, 4);
});

test('同子句回忆marker前已发生的当前事件仍保留，真正的旧经历不变现在', () => {
  const actual = '我已经到达圆拱终点才想起母亲熄灯前的叮嘱。那时我走进厨房，拿起一只杯子。眼下水声仍在。';
  const projected = currentNarrativeText(actual);
  assert.equal(projected, '我已经到达圆拱终点。眼下水声仍在。');
  assert.ok(!projected.includes('走进厨房'));
  assert.equal(actual, '我已经到达圆拱终点才想起母亲熄灯前的叮嘱。那时我走进厨房，拿起一只杯子。眼下水声仍在。');
  const past = '三年前我已经到达圆拱终点才想起母亲的叮嘱。那时我走进厨房。眼前只有水声。';
  assert.equal(currentNarrativeText(past), '眼前只有水声。');
});

test('同段中的资料回想不被另一处个人记忆捐赠过去作用域，现处前缀仍检查', () => {
  const combined = '我记得书上说过，深水入口通常是螺旋阶梯。我把手按在池边，才想起母亲在厨房里叮嘱我别乱跑。眼下水声仍在。';
  const projected = currentNarrativeText(combined);
  assert.ok(projected.includes('我记得书上说过'));
  assert.ok(projected.includes('我把手按在池边'));
  assert.ok(!projected.includes('母亲'));
  assert.ok(projected.includes('眼下水声仍在'));
});

test('给定具体记忆兼容隐式回忆，未授权新经历仍被识别并交质量门', () => {
  const implicit = '公司茶水间的饮水机迟钝地加热，玻璃杯上凝着水汽，红灯始终没变绿。';
  assert.equal(isPrescribedMemoryParagraph(implicit, cue), true);
  assert.equal(isAuthoredMemoryParagraph(implicit, cue), true);
  for (const text of [
    '我记起茶水间那只杯子。',
    '我想起母亲葬礼上那碗已经凉透的汤。',
    '我记得昨夜在那家小店吃过热面。',
    '小时候，我会趴在窗边等雨停。',
    '我回忆起那些曾经可以安心入睡的日子。',
    '我想起杯壁水汽，它意味着温度刚好能入口。',
    '我记起窗边的旧书桌。',
    '脑海里闪过母亲守在厨房等我的样子。',
    '记忆里是一张陌生的晚餐桌。',
  ]) {
    assert.equal(isAuthoredMemoryParagraph(text, cue), true, text);
    assert.equal(isAuthoredMemoryParagraph(text), true, text);
  }
});

test('真实467字草稿中仅茶水间段是个人记忆，删句不会误删当前任务段', async () => {
  const recorded = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-10-02T13-59-26-557Z-level-37.json', import.meta.url), 'utf8'));
  const paragraphs = [...recorded.drafts[0].paragraphs, ...recorded.drafts[1].paragraphs];
  assert.equal(paragraphs.join('').match(/\p{Script=Han}/gu).length, 467);
  const memoryIndices = paragraphs.flatMap((paragraph, index) => isAuthoredMemoryParagraph(paragraph, cue) ? [index] : []);
  assert.deepEqual(memoryIndices, [4]);
  assert.equal(isAuthoredMemoryParagraph(paragraphs[2], cue), false);
  assert.equal(paragraphs[2].match(/[^。！？]+[。！？]?/gu)
    .filter((sentence) => !isAuthoredMemoryParagraph(sentence, cue)).join(''), paragraphs[2]);
  const primary = paragraphs.findIndex((paragraph) => isPrescribedMemoryParagraph(paragraph, cue));
  assert.equal(primary, 4);
  assert.ok(paragraphs[primary].includes('那杯温水'));
});
