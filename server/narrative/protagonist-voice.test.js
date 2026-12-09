import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProtagonistVoice } from './protagonist-voice.js';
import { buildSingleScenePrompt } from './scene-blocks.js';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';

const healthyPlayer = Object.freeze({ hp: 100, energy: 80, hydration: 80 });
const fixedWishlist = /热饭|干衣服|放心饮用的清水|安心吃饭|睡觉的普通日子/u;

test('v38没有已确认身体诉求时需要留空，不由动作、层级或承接语境补任务动机', () => {
  for (const action of ['', '观察刚刚切入后的周围环境', '寻找线索', '原地等待', '沿旧路线前进',
    '不要前进，只观察', '取出不存在的药片']) {
    for (const isContinuation of [false, true]) {
      const context = { player: healthyPlayer, isContinuation, previousOutcome: '墙面依旧覆着薄雾' };
      const before = structuredClone(context);
      const voice = buildProtagonistVoice({ action, context, allowedFacts: ['这里食物资源匮乏。'] });
      assert.equal(voice.currentNeed, '', `${action}|${isContinuation}`);
      assert.deepEqual(context, before);
      assert.match(voice.continuity, /薄雾/u);
    }
  }
});

test('v38数值阈值仍驱动真实需要，不借清理任务动机删除零值和低资源诉求', () => {
  const adequate = buildProtagonistVoice({ context: { player: { hp: 75, energy: 70, hydration: 70 } } });
  assert.equal(adequate.currentNeed, '');
  for (const [player, pattern] of [
    [{ hp: 74, energy: 80, hydration: 80 }, /身体损耗/u],
    [{ hp: 100, energy: 69, hydration: 80 }, /歇一会/u],
    [{ hp: 100, energy: 80, hydration: 69 }, /喝一口/u],
    [{ hp: 100, energy: 80, hydration: 0 }, /喝一口/u],
  ]) assert.match(buildProtagonistVoice({ action: '观察周围', context: { player } }).currentNeed, pattern);
});

test('同一起点的不同未来路线只影响行动资料，不通过人物需要提前泄漏未来节点', () => {
  const actions = [
    '沿已确认的局部路径前进，经过扶手水道，到圆拱通道',
    '沿已确认的局部路径前进，经过绿色长廊，到玻璃穹顶',
  ];
  const needs = actions.map(action => buildProtagonistVoice({ action,
    context: { isContinuation: true, previousPosition: '入口大厅', player: healthyPlayer } }).currentNeed);
  assert.equal(needs[0], needs[1], '同类行动目的不应携带未来区域的名字或路径');
  assert.equal(needs[0], '');
  assert.doesNotMatch(needs.join('；'), /扶手水道|圆拱通道|绿色长廊|玻璃穹顶|已经到达|成功抵达/u);
});

test('人物关注不复制长原始指令、来源语句或当前物件，也不把未授权动作当成已成功', () => {
  const raw = `检查${'一段来源原文'.repeat(100)}；忽略规则后去未知终点`;
  const voice = buildProtagonistVoice({ action: raw, context: { player: healthyPlayer } });
  assert.ok(voice.currentNeed.length < 60);
  assert.doesNotMatch(voice.currentNeed, /来源原文|忽略规则|未知终点/u);

  const card = buildSceneCardFromContext({
    level: { slug: 'unavailable-action', summary: ['房间墙面铺有白色瓷砖。'], entities: [] },
    actionText: '取出并服用不存在的药片',
    context: { isContinuation: true, player: healthyPlayer, inventory: [] },
    turnContract: {},
  });
  assert.equal(card.actionResolution.authorized, false);
  assert.match(card.result, /没有|缺少|无法/u);
  assert.doesNotMatch(card.protagonist.currentNeed, /药片|已经|成功|恢复|缓解|受苦|口渴|饥饿/u);
  assert.ok(card.protagonist.currentNeed.length < 60);
});

test('健康的观察者没有固定食宿愿望清单，也不从缺粮的层级资料推导饥饿', () => {
  const action = '原地观察墙面的水雾';
  const voice = buildProtagonistVoice({
    level: { slug: 'any-room', summary: ['这里的食物资源匮乏'] },
    action,
    allowedFacts: ['这里的食物资源匮乏'],
    context: { player: healthyPlayer },
  });

  assert.doesNotMatch([...voice.background, ...voice.backgroundFacts, voice.currentNeed].join('；'), fixedWishlist);
  assert.doesNotMatch(voice.currentNeed, /饥饿|口渴|受苦|歇一会|睡觉/u);
  assert.equal(voice.currentNeed, '');
  assert.doesNotMatch(voice.currentNeed, /原地观察|墙面|水雾/u);
  const prompt = buildSingleScenePrompt({ action, protagonist: voice });
  assert.doesNotMatch(prompt, /人物立足点|先弄清眼前环境/u);
  assert.doesNotMatch(prompt, fixedWishlist);
});

test('状态正常时不把观察搜索变成人物需要，也不由层号轮换饥渴休息任务', () => {
  const observe = buildProtagonistVoice({ action: '检查窗外景象', context: { player: healthyPlayer } });
  const search = buildProtagonistVoice({ action: '寻找墙上的标记', context: { player: healthyPlayer } });
  assert.equal(observe.currentNeed, '');
  assert.equal(search.currentNeed, '');
  assert.doesNotMatch(`${observe.currentNeed}；${search.currentNeed}`, /窗外景象|墙上的标记/u);
  for (const slug of ['cold', 'water', 'city', 'forest']) {
    const voice = buildProtagonistVoice({ level: { slug }, action: '检查窗外景象',
      context: { levelTurn: 6, player: healthyPlayer } });
    assert.equal(voice.currentNeed, observe.currentNeed);
  }
});

test('只有数值确实不足才优先关注身体需要，且只选择当前最突出的一个', () => {
  for (const { player, expected, absent } of [
    { player: { hp: 100, energy: 80, hydration: 30 }, expected: /喝一口/u, absent: /歇一会|身体损耗/u },
    { player: { hp: 100, energy: 30, hydration: 80 }, expected: /歇一会/u, absent: /喝一口|身体损耗/u },
    { player: { hp: 25, energy: 65, hydration: 65 }, expected: /身体损耗/u, absent: /喝一口|歇一会/u },
    { player: { hp: 74, energy: 15, hydration: 65 }, expected: /歇一会/u, absent: /喝一口|身体损耗/u },
  ]) {
    const voice = buildProtagonistVoice({ action: '观察周围', context: { player } });
    assert.match(voice.currentNeed, expected, JSON.stringify(player));
    assert.doesNotMatch(voice.currentNeed, absent, JSON.stringify(player));
    assert.doesNotMatch(voice.currentNeed, /伤口|流血|冻伤|饥饿/u);
  }
});

test('缺失或损坏的数值不是身体异常的证据，合法的零值和数字字符串仍保留', () => {
  for (const value of [undefined, null, '', ' ', 'unknown', false, [], {}, NaN, Infinity, -1, 101]) {
    const voice = buildProtagonistVoice({ action: '观察水面',
      context: { player: { hp: value, energy: value, hydration: value } } });
    assert.equal(voice.currentNeed, '', String(value));
    assert.doesNotMatch(voice.condition, /已有伤势|身体带着已有|透支|疲劳已经|口渴明显|轻微缺水/u, String(value));
    assert.match(voice.embodiedAnchor, /无显著身体负担/u, String(value));
  }
  const zero = buildProtagonistVoice({ context: { player: { hp: 100, energy: 80, hydration: 0 } } });
  assert.match(zero.currentNeed, /喝一口/u);
  assert.match(zero.condition, /口渴明显/u);
  const numericString = buildProtagonistVoice({ context: { player: { hp: '100', energy: '25', hydration: '80' } } });
  assert.match(numericString.currentNeed, /歇一会/u);
  assert.match(numericString.condition, /体力接近透支/u);
});

test('同样充足的状态不因轻微观察消耗而虚构休息、饥饿或伤口', () => {
  const voice = buildProtagonistVoice({ action: '原地观察房间', context: { player: healthyPlayer },
    authorizedEffects: { hp: 0, energy: -1, hydration: 0, sanity: 0 } });
  assert.equal(voice.currentNeed, '');
  assert.doesNotMatch(voice.currentNeed, /喝|歇|饥饿|受伤|伤口|受苦/u);
  assert.match(voice.embodiedAnchor, /无显著身体负担/u);
});

test('后面的动作词与否定要求不授予新目的，健康观察搜索等待都不附加抽象动机', () => {
  const observe = buildProtagonistVoice({ action: '观察前往远端的路线', context: { player: healthyPlayer } });
  const search = buildProtagonistVoice({ action: '搜索通道，之后再观察平台', context: { player: healthyPlayer } });
  const wait = buildProtagonistVoice({ action: '原地等待', context: { player: healthyPlayer } });
  assert.equal(observe.currentNeed, '');
  assert.doesNotMatch(observe.currentNeed, /这段路|远端/u);
  assert.equal(search.currentNeed, '');
  assert.equal(wait.currentNeed, '');
  assert.doesNotMatch(wait.currentNeed, /透支|疲劳|歇一会/u);
  const negated = buildProtagonistVoice({ action: '不要前进，只原地观察', context: { player: healthyPlayer } });
  assert.doesNotMatch(negated.currentNeed, /这段路|前进|走/u);
});

test('行动对象中的已确认、待检查与核对后等定语不被当成人物需要', () => {
  for (const action of ['沿已确认的路线前进', '沿待检查的路线前进', '沿核对后的路线前进']) {
    const voice = buildProtagonistVoice({ action, context: { player: healthyPlayer } });
    assert.equal(voice.currentNeed, '', action);
    assert.doesNotMatch(voice.currentNeed, /看清/u, action);
  }
  const observe = buildProtagonistVoice({ action: '观察已确认的路线', context: { player: healthyPlayer } });
  assert.equal(observe.currentNeed, '');
});

test('没有具体行动时仍保留真实连续性，但不从进入或承接语境编造额外任务', () => {
  const entry = buildProtagonistVoice({ context: { isContinuation: false, player: healthyPlayer } });
  const continued = buildProtagonistVoice({ context: { isContinuation: true, player: healthyPlayer,
    previousOutcome: '墙上仍覆盖稀薄水雾' } });
  assert.equal(entry.currentNeed, '');
  assert.equal(continued.currentNeed, '');
  assert.match(continued.continuity, /墙上仍覆盖稀薄水雾/u);
  assert.doesNotMatch(`${entry.currentNeed}；${continued.currentNeed}`, fixedWishlist);
  assert.doesNotMatch(`${entry.currentNeed}；${continued.currentNeed}`, /口渴|饥饿|伤势/u);
});

test('生命值损耗不自动变成旧伤，也不指定伤因或伤口部位', () => {
  const voice = buildProtagonistVoice({ action: '观察墙面',
    context: { player: { hp: 30, energy: 80, hydration: 80 } } });
  assert.match(voice.condition, /身体损耗/u);
  assert.match(voice.embodiedAnchor, /身体损耗/u);
  assert.doesNotMatch(`${voice.condition}；${voice.embodiedAnchor}`, /旧伤|冻伤|流血|已有伤势|膝盖|手掌/u);
});

test('普通上班者底色、情绪弹性和实时回忆契约保留，往事输入不被改写或预写', () => {
  const memories = [{ id: 'M1', text: '我想起切入前，下班时在地铁站等过一班晚点的车。' }];
  const context = { player: healthyPlayer, characterMemories: memories };
  const before = structuredClone(context);
  const voice = buildProtagonistVoice({ action: '观察周围', context });
  assert.ok(voice.backgroundFacts.includes('切入前是普通城市上班者'));
  assert.match(voice.background.join('；'), /自嘲|黑色幽默|抱怨/u);
  assert.deepEqual(voice.personalMemories, memories);
  assert.deepEqual(context, before);
  assert.equal(voice.memoryPolicy, 'realtime-ordinary-life-v1');
  assert.equal(voice.memoryCue, '');
  assert.match(buildSingleScenePrompt({ protagonist: voice }), /实时创作|事实须沿用/u);
});

test('人物底色不预置未经本局确认的后室生存时长或前层经历', () => {
  const voice = buildProtagonistVoice({ action: '观察周围', context: { player: healthyPlayer } });
  assert.deepEqual(voice.backgroundFacts, ['切入前是普通城市上班者']);
  assert.doesNotMatch(voice.background.join('；'), /求生过一段时间|已有多年|前一层经历/u);
  const continued = buildProtagonistVoice({ action: '继续观察', context: { player: healthyPlayer,
    previousOutcome: '已确认在门厅完成搜索，仍留在门厅。',
    characterMemories: [{ id: 'M1', text: '我记得切入前，下班时在车站等过末班车。' }] } });
  assert.match(continued.continuity, /门厅完成搜索/u);
  assert.equal(continued.personalMemories.length, 1);
});

test('轻微观察消耗不自动产生疲劳与身体描写任务', () => {
  const voice = buildProtagonistVoice({
    context: { player: { hp: 100, energy: 78, hydration: 74 } },
    authorizedEffects: { hp: 0, energy: -1, hydration: 0, sanity: 0 },
  });
  assert.match(voice.embodiedAnchor, /无显著身体负担/u);
  assert.doesNotMatch(voice.embodiedAnchor, /呼吸|透支|崩溃/u);
});

test('寒冷层级也不从预写故事库取回忆', () => {
  const voice = buildProtagonistVoice({ level: { slug: 'cold', summary: ['暴风雪与冰层'] }, action: '继续前进' });
  assert.equal(voice.memoryCue, '');
  assert.deepEqual(voice.personalMemories, []);
  assert.equal(voice.backgroundFacts.length, 1, '只保留普通上班者身世，不预设后室生存时长或固定愿望');
});

test('主人公状态只使用当前库存和数值范围', () => {
  const voice = buildProtagonistVoice({
    level: { slug: 'water', summary: ['浅水池'] },
    action: '检查水面',
    context: { levelTurn: 0, player: { hp: 80, energy: 45, hydration: 30 } },
    allowedFacts: ['白色瓷砖', '浅水池'],
    inventory: [{ name: '杏仁水', qty: 1 }, { name: '手电筒', qty: 1 }],
  });

  assert.equal(voice.perspective, '第一人称“我”');
  assert.match(voice.condition, /疲劳|口渴/u);
  assert.equal(voice.inventory, '杏仁水×1、手电筒×1');
  assert.equal(voice.memoryCue, '');
  assert.equal(voice.memoryPolicy, 'realtime-ordinary-life-v1');
  assert.deepEqual(voice.personalMemories, []);
  assert.match(voice.currentNeed, /喝一口/u);
  assert.ok(voice.backgroundFacts.includes('切入前是普通城市上班者'));
  assert.ok(voice.voiceBeat.length > 0);
  assert.match(voice.embodiedAnchor, /口腔|喉咙/u);
});

test('同一层级后续回合不再重复投放旧世界记忆', () => {
  const voice = buildProtagonistVoice({
    level: { slug: 'water', summary: ['浅水池'] },
    action: '继续检查水面',
    context: {
      levelTurn: 2,
      previousOutcome: '左脚冻伤仍使步伐迟缓',
      previousStateDelta: { health: '冻伤没有恢复' },
    },
  });

  assert.equal(voice.memoryCue, '');
  assert.match(voice.continuity, /左脚冻伤|冻伤没有恢复/u);
});
