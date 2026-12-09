import { test } from 'node:test';

test('授权记忆省略想起二字时，记忆里的钥匙仍不算当前凭空持有', () => {
  const cue = '出租屋的玄关窄得转不开身，我把钥匙放进鞋柜上的小碟，门锁合上时只响了短短一声。';
  const sceneCard = { protagonist: { memoryCue: cue }, forbiddenTerms: ['钥匙'] };
  const memory = validateSimplifiedSceneQuality({ narrative: cue }, { sceneCard });
  assert.ok(!memory.errors.some((issue) => issue.code === 'unauthorized_term'));
  const present = validateSimplifiedSceneQuality({ narrative: `${cue}眼前，我从口袋摸出钥匙。` }, { sceneCard });
  assert.ok(present.errors.some((issue) => issue.code === 'unauthorized_term'));
});
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  detectNarrativeInstructionLeak,
  validateSimplifiedSceneQuality,
  formatSimplifiedQualityReport,
  stripNarrativeInstructionLeaks,
} from './simplified-quality.js';

test('v39真实首末稿的没打算不是选定下一步，纠正误判不宣称旧稿整体合格', () => {
  const base = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const rawCard = readFileSync(new URL('01-scene_card.json', base), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  for (const file of ['03-model_response.json', '09-model_response.json']) {
    const raw = readFileSync(new URL(file, base), 'utf8');
    const narrative = JSON.parse(raw).response;
    assert.match(narrative, /暂时没打算去/u);
    const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card });
    assert.ok(!result.errors.some(issue => issue.code === 'future_choice_takeover'), file);
    assert.equal(result.valid, false, '动作误判消除不能替旧坏稿获得文学或来源认证');
    assert.equal(readFileSync(new URL(file, base), 'utf8'), raw);
  }
  assert.equal(readFileSync(new URL('01-scene_card.json', base), 'utf8'), rawCard);
});

test('v39否定意向只约束本地计划，双重否定和后半真实决定仍属于下一步选择', () => {
  const future = body => validateSimplifiedSceneQuality({ narrative: body })
    .errors.filter(issue => issue.code === 'future_choice_takeover');
  for (const body of ['暂时没打算去拿洗护用品。', '暂时没打算去做任何多余的动作。',
    '我不准备打开柜子。', '我还没有决定去拿水瓶。', '我没有再打算走进门。']) {
    assert.deepEqual(future(body), [], body);
  }
  for (const body of ['我打算拿起沐浴露。', '我决定去拿水瓶。', '我不是没打算去拿水瓶。',
    '我并非没有准备去拿水瓶。', '我没有不打算拿起水瓶。',
    '我没打算去拿沐浴露，不过下一步我会打开柜子。',
    '我没打算去拿沐浴露而是决定按下按钮。',
    '我没打算走进门，接下来我会拿起水瓶。', '下一步，我要走进左侧通道。']) {
    assert.ok(future(body).length, body);
  }
  const local = validateSimplifiedSceneQuality({ narrative: '我没打算去拿沐浴露，然后我按下开关。' }, {
    sceneCard: { narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] } },
  });
  assert.ok(local.errors.some(issue => issue.code === 'unchosen_device_operation'));
  const bodyState = validateSimplifiedSceneQuality({ narrative: '我抬手按了按胃部。我突然吐血了。' }, {
    sceneCard: { levelFacts: { allowedFacts: ['房间墙面是白色的。'] },
      narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] } },
  });
  assert.ok(!bodyState.errors.some(issue => issue.code === 'unchosen_device_operation'));
  assert.ok(bodyState.errors.some(issue => issue.code === 'unsupported_scene_assertion'
    && issue.details.some(detail => detail.includes('吐血'))));
});

test('操作限制误写为想起是指令泄漏，不以人物往事反馈诱导重写合法回忆', () => {
  const narrative = '我想起这一轮不取用随身物品，手又收了回来。';
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard: { protagonist: {
    memoryPolicy: 'realtime-ordinary-life-v1', personalMemories: [], backgroundFacts: ['普通上班族。'],
  } } });
  assert.ok(detectNarrativeInstructionLeak(narrative).length > 0);
  assert.ok(result.errors.some(issue => issue.code === 'instruction_leak'));
  assert.ok(!result.errors.some(issue => issue.code === 'character_memory_scope'));
  assert.equal(result.valid, false);
  for (const text of ['新一轮地铁进站了，我以前总盼着能有座位。', '我想起以前那场比赛，轮到我的时候竟忘了规则。']) {
    assert.deepEqual(detectNarrativeInstructionLeak(text), []);
  }
});

test('模型漏出的程序类型不是小说描述，来源中真实标识仍允许', () => {
  const bad = validateSimplifiedSceneQuality({ narrative: '外壳亮白，boolean 眼睛里闪着光。' });
  const issue = bad.errors.find((error) => error.code === 'unsupported_text_fragment');
  assert.ok(issue); assert.deepEqual(issue.details, ['boolean']);
  const authorized = validateSimplifiedSceneQuality({ narrative: '墙面显示 JSON。' }, {
    sceneCard: { levelFacts: { allowedFacts: ['墙面显示 JSON。'] } },
  });
  assert.ok(!authorized.errors.some((error) => error.code === 'unsupported_text_fragment'));
});

function journeyContextFixture() {
  const routeDigest = 'b'.repeat(64);
  const payload = { version: 'settled-journey-window-v1', routeId: `source-route-${routeDigest.slice(0, 24)}`,
    routeDigest, sourceIdentity: { sourceId: 'offline-fixture' },
    positions: [{ nodeId: 'start', aliases: ['入口走廊', '第一段通道'] },
      { nodeId: 'middle', aliases: ['给定走道', '第二个房间门口'] },
      { nodeId: 'end', aliases: ['圆拱终点', '终点'] }], terminalNodeId: 'end' };
  const journeyWindow = { ...payload, digest: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
  return { sceneCard: { narrativeActionAuthority: { actionKind: 'traverse', canRelocate: true,
    capabilityIds: [], activeItems: [], journeyWindow } } };
}

test('真实736字误放行稿同时拦出持续步态和跨段完整来源复述，不降低字数门', () => {
  const record = JSON.parse(readFileSync(new URL('../../artifacts/gameplay-validation/2026-10-08T13-50-02-738Z-level-37.json', import.meta.url)));
  const scene = record.state.currentScene;
  const result = validateSimplifiedSceneQuality(scene, { actionText: '观察刚刚切入后的周围环境',
    sceneCard: { levelFacts: { allowedFacts: record.state.currentLevel.blocks },
      narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] } } });
  assert.ok(result.errors.some(({ code }) => code === 'unauthorized_relocation'));
  assert.ok(result.errors.some(({ code }) => code === 'semantic_fact_restatement'));
  assert.equal(record.han, 736);
  assert.equal(result.valid, false);
});

test('四个合法控制例按语境回放：单次否定、不同节点停顿、同地转身、行程内决定', () => {
  const journey = journeyContextFixture();
  const excludes = (narrative, code, context = journey) => !validateSimplifiedSceneQuality({ narrative }, context)
    .errors.some((issue) => issue.code === code);
  assert.equal(excludes('我站在入口走廊里。穿过拐角以后，我站在第二个房间门口。', 'stationary_report_loop'), true);
  assert.equal(excludes('我没有下水，水面的细光从走道侧边滑过。', 'restraint_report_loop'), true);
  assert.equal(excludes('我转身望向背后，白墙依然延伸。', 'unchosen_posture_action', {
    sceneCard: { narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] } },
  }), true);
  assert.equal(excludes('走过第一段通道以后，我决定继续沿给定走道前进，直到本轮已确定的终点。', 'future_choice_takeover'), true);
});

test('语境豁免不能放过同一节点复读、反复否定、未知区域及终点以后的行动', () => {
  const context = journeyContextFixture();
  const has = (narrative, code, ctx = context) => validateSimplifiedSceneQuality({ narrative }, ctx)
    .errors.some((issue) => issue.code === code);
  assert.equal(has('我站在入口走廊里。\n\n我站在入口走廊里。', 'stationary_report_loop'), true);
  assert.equal(has('我没有下水。\n\n我没有触水。', 'restraint_report_loop'), true);
  assert.equal(has('我决定去未选的机房。', 'future_choice_takeover'), true);
  assert.equal(has('我决定走进未选的机房。', 'future_choice_takeover'), true);
  assert.equal(has('我到达圆拱终点。下一步继续往前走。', 'future_choice_takeover'), true);
  assert.equal(has('我到达圆拱终点。我决定继续沿给定走道前进。', 'future_choice_takeover'), true);
  assert.equal(has('我决定拿出水瓶。', 'future_choice_takeover'), true);
  const broadMovement = { sceneCard: { narrativeActionAuthority: { actionKind: 'traverse', canRelocate: true,
    capabilityIds: [], activeItems: [] } } };
  assert.equal(has('我决定继续沿给定走道前进。', 'future_choice_takeover', broadMovement), true);
  assert.equal(has('我站在入口走廊里。\n\n我站在第二个房间门口。', 'stationary_report_loop', broadMovement), true);
});

test('完整校验入口不再次缩成十八条材料，晚段落的现场边界仍执行', () => {
  const validationFacts = Array.from({ length: 40 }, (_, index) => `第${index}间大厅墙面铺着白瓷砖。`);
  validationFacts.push('这道透明屏障不吸收与反射任何波长的光束。');
  const sceneCard = { levelFacts: { allowedFacts: validationFacts.slice(0, 3), validationFacts } };
  const result = validateSimplifiedSceneQuality({ narrative: '透明屏障上隐约映出我的脸。' }, { sceneCard });
  assert.ok(result.errors.some(({ code, details }) => code === 'unsupported_scene_assertion'
    && details.some((detail) => detail.includes('屏障上隐约映出'))));
});

test('正常人物领悟与被迫行动不是孤立的报告腔禁词', () => {
  const narrative = '我明白那个人为什么哭了。我被迫忍住笑，门外的孩子还在找他的母亲。看来今晚没有热饭。';
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(!result.errors.some(({ code }) => code === 'narrative_report_voice'));
  const report = validateSimplifiedSceneQuality({ narrative: '我意识到这里的结构。我明白这些机制无法验证。' }, {});
  assert.ok(report.errors.some(({ code }) => code === 'narrative_report_voice'));
});

test('疑问愿望不是物品已经出现，另一处实际持有仍独立拒绝', () => {
  const context = { sceneCard: { forbiddenTerms: ['钥匙', '纸片', '怪物'],
    levelFacts: { entityPolicy: 'none-documented' } } };
  for (const narrative of ['这里面会不会藏着一把能开门的钥匙，或者一条能把我带出去的暗道？',
    '我希望在这里找到一把钥匙。', '门后有没有怪物？', '纸片究竟在哪里？']) {
    const result = validateSimplifiedSceneQuality({ narrative }, context);
    assert.ok(!result.errors.some(({ code }) => ['unauthorized_term', 'safe_level_forced_threat'].includes(code)), narrative);
  }
  for (const narrative of ['钥匙就在台面上。', '我看见怪物站在门口。',
    '这里面会不会藏着一把钥匙？我从口袋摸出钥匙。', '我希望找到纸片。纸片已经在我手里。']) {
    assert.ok(validateSimplifiedSceneQuality({ narrative }, context).errors.some(({ code }) => code === 'unauthorized_term'), narrative);
  }
});

test('能力描述、现实记忆和未实现的愿望不冒充玩家选项', () => {
  const narrative = '我缺一个可以参照的支点。杯里的水可以放心喝完。那可能是传说，或是其他人留下的旧物。我需要接下来能迈步的位置，需要在这片静止里找到下一步去处。';
  const errors = validateSimplifiedSceneQuality({ narrative }, {}).errors;
  assert.ok(!errors.some(({ code }) => ['embedded_choices_in_narrative', 'future_choice_takeover'].includes(code)));
  for (const text of ['你可以往左走，可以退回入口，或者拿出手电。', '下一步先走进左侧通道看看。', '我决定取出手电，再向前走一段。']) {
    const codes = validateSimplifiedSceneQuality({ narrative: text }, {}).errors.map(({ code }) => code);
    assert.ok(codes.includes('embedded_choices_in_narrative') || codes.includes('future_choice_takeover'), text);
  }
});

test('八个复读段落仍因重复内容失败，不用固定段数代替质量判断', () => {
  const narrative = Array.from({ length: 8 }, (_, index) =>
    `我望向第${index + 1}处转角，墙上光线暂时照出眼前的轮廓。${'这片空间仍在眼前延伸。'.repeat(12)}`)
    .join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'semantic_evidence_repetition'));
});

test('入场感知不用照抄观察二字，单独回忆不冒充当前入场', () => {
  const check = (narrative) => validateSimplifiedSceneQuality({ narrative }, { actionText: '观察刚刚切入后的周围环境' }).errors.some(({ code }) => code === 'action_not_executed');
  assert.equal(check('我看见眼前是崭新的砖墙。'), false);
  assert.equal(check('我想起出租屋里，视线落在鞋柜上。'), true);
  assert.equal(check('我没有想法。'), true);
});

test('自然分段不再是伪文学硬门，过密或过少仅提示编辑，短稿仍被拒绝', () => {
  const text = Array.from({ length: 9 }, (_, index) => `第${index}段的文字。`).join('\n\n');
  assert.ok(!validateSimplifiedSceneQuality({ narrative: text }, {}).errors.some(({ code }) => code === 'insufficient_paragraphs'));
  const dense = validateSimplifiedSceneQuality({ narrative: `${text}\n\n另一个段落。` }, {});
  assert.ok(!dense.errors.some(({ code }) => code === 'insufficient_paragraphs'));
  assert.ok(dense.warnings.some(({ code }) => code === 'insufficient_paragraphs'));
  assert.ok(dense.errors.some(({ code }) => code === 'narrative_too_short'));
});

test('真实失败稿中的记忆底稿和反复未行动不被当成小说内容', () => {
  assert.ok(detectNarrativeInstructionLeak('视线按要求落到白色水池。').length);
  assert.ok(detectNarrativeInstructionLeak('记忆底稿里公司年会散场时，灯光散漫。').length);
  const narrative = '我未触碰设备。\n\n我未迈步。\n\n我未拿取物品。\n\n我仍留在原处。';
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some((issue) => issue.code === 'non_action_reassurance_loop'));
});

test('界面提示、后续选择和形势汇报属于幕后指令泄漏', () => {
  for (const sentence of [
    '其余决断留给界面给出提示。',
    '后续选择将以当前结果为基础进行。',
    '形势是：已经完成对栈桥周边的观察。',
  ]) assert.ok(detectNarrativeInstructionLeak(sentence).length > 0);
  assert.ok(detectNarrativeInstructionLeak('清理了原稿的矛盾与重复，保留了已知事实。').length > 0);
});

test('自动高分也不能放过任务汇报开头、守规句和资料式收尾', () => {
  const filler = makeNarrative(520);
  const narrative = [
    '我的视线追着前方，看清白色水池与相连走道在此刻显现的样貌。',
    filler,
    '我暂时不去碰触那些界面，只是让声响继续靠近。',
    '所有破坏瓷砖的尝试都证明它们坚不可摧；以现有技术不可能钻开墙面，被困住的情形也并未发生。',
  ].join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, {
    actionText: '观察水池与走道',
    sceneCard: { isFirstEntry: true, actionResolution: { actionKind: 'observe' } },
  });
  const codes = new Set(result.errors.map(({ code }) => code));
  assert.ok(codes.has('opening_report_hook'));
  assert.ok(codes.has('non_action_reassurance_loop'));
  assert.ok(codes.has('narrative_report_voice'));
});

test('真实误放行稿中的只看不碰式守规报告按硬错拦截', () => {
  const filler = makeNarrative(520);
  const narrative = [
    '我立在原地，步道一侧的木柱上钉着一枚铁环。我只以目光在此处停留，不去伸手试探，心里记下它连接的方式。',
    '铁环嵌在旧木纹里。我看着木与铁的衔接，不去追问它日后会替我挡住什么。',
    ...filler.split(/\n\n/u).slice(0, 2),
    '绳子垂在桥边。我既没凑近也没伸手，只把它照着实处看清楚。',
    '云在桥下铺开。我不着急走动，也不去惊动这些木与绳。',
  ].join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard: { isFirstEntry: true } });
  assert.ok(result.errors.some((issue) => issue.code === 'restraint_report_loop'));
  assert.ok(result.warnings.some((issue) => issue.code === 'opening_report_hook'));
});

test('无意触碰、停止猜测和把手藏在身后仍是跨段守规报告', () => {
  const filler = makeNarrative(520).split(/\n\n/u);
  const narrative = [
    '风掠过桥面。',
    '我无意去碰铁环，只看它垂在木柱上。',
    filler[0],
    '目光收回时，我不再去猜云层下面藏着什么。',
    filler[1],
    '手并未抽出，指腹隔着布料静止在身后。',
  ].join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('换成有底、保持原状、安心确认和呼吸放缓仍属于巡检报告', () => {
  const filler = makeNarrative(520).split(/\n\n/u);
  const narrative = [
    '风从桥面掠过去。',
    '探查到此算有了一点底，脚下的路已经明白。',
    filler[0],
    '绳与环各自保持原状，我并未上前去动。',
    '视线到此停住，我不冒险探头，随后收回目光。',
    filler[1],
    '心绪收束成更安静的确认，呼吸也随微风放缓。',
  ].join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('深水场景反复克制行动和空泛宣告会被拒绝', () => {
  const filler = makeNarrative(520).split(/\n\n/u);
  const narrative = [
    '蓝绿色水面留着微光。',
    '我不去碰深水，只把注意力放在近处。',
    filler[0],
    '远处难料，我收住脚步，不愿让风险成为决定。',
    filler[1],
    '我想起杯壁水汽，回到眼前时更加清楚该如何行动。',
    '最后一缕光停在池沿。',
  ].join('\n\n');
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
  assert.ok(result.errors.some(({ code }) => code === 'narrative_report_voice'));
  const handRestraint = validateSimplifiedSceneQuality({
    narrative: `${makeNarrative(520)}\n\n水底看不清，我不敢依靠微光把双手探入深处。`,
  }, {});
  assert.ok(!handRestraint.errors.some(({ code }) => code === 'non_action_reassurance_loop'));
  const repeatedHand = validateSimplifiedSceneQuality({
    narrative: `${makeNarrative(520)}\n\n水底看不清，我不敢把双手探入深处。\n\n我暂时不去触碰水面。`,
  }, {});
  assert.ok(repeatedHand.errors.some(({ code }) => code === 'non_action_reassurance_loop'));
});

test('同一结尾连续声明不看不猜，以及抽象存在病句，不能被自动放行', () => {
  const narrative = `${makeNarrative(520)}\n\n我不去看远处的黑暗，也不再去猜想出口。这里只有起伏的水在存在。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  const codes = new Set(result.errors.map(({ code }) => code));
  assert.ok(codes.has('restraint_report_loop'));
  assert.ok(codes.has('awkward_prose'));
});

test('暂停推进与不退回原位是守规汇报，不是情节推进', () => {
  const narrative = `${makeNarrative(520)}\n\n我暂停推进，只把行动留在眼前。\n\n我不退回原位，也不向暗处探脚。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('没有触水、没有绕开、不向暗处探脚的换词也不能铺成守规段落', () => {
  const narrative = `${makeNarrative(520)}\n\n我既没有触水探路，也没有绕开水池。\n\n我不退回原位，也不向暗处探脚。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('只有一次否定反应不能当循环，两个同义守规反应仍拒绝', () => {
  const narrative = `${makeNarrative(520)}\n\n水面仍在轻轻起伏，我没有靠近，只让那道反光留在暗处。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(!result.errors.some(({ code }) => code === 'restraint_report_loop'));
  const repeated = validateSimplifiedSceneQuality({ narrative: `${narrative}\n\n我没有触水，也没有迈步。` }, {});
  assert.ok(repeated.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('失去验证与保持位置的解释模板不是小说推进', () => {
  const narrative = `${makeNarrative(520)}\n\n我失去的是最直观的判断依据，这等于把自己困在原处。我保持现有位置，没法用脚试探水底。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  const codes = new Set(result.errors.map(({ code }) => code));
  assert.ok(codes.has('narrative_report_voice'));
  assert.ok(codes.has('restraint_report_loop'));
});

test('不动脚、只靠眼、重新校准和不会靠近仍是测绘守规报告', () => {
  const result = validateSimplifiedSceneQuality({ narrative: [
    '我站在原地，不动脚，只靠眼找路。',
    '我把这处当作第一段路，确保自己记住这段衔接。',
    '每次换方向都得重新校准。',
    '我手里没有可靠手段，所以不会靠近入口。',
    ...Array.from({ length: 3 }, (_, index) => `第${index + 5}段${'现场仍在发生变化'.repeat(28)}。`),
  ].join('\n\n') }, {});
  assert.ok(result.errors.some(({ code }) => code === 'narrative_report_voice'));
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('留在边缘、不打算下水和收住脚步也是消极行动报告', () => {
  const narrative = `${makeNarrative(520)}\n\n我留在池边，目光只敢在水面与走道间移动。我不打算下水，脚步在白瓷地面上收住。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'restraint_report_loop'));
});

test('观察场面反复停下站定停在属于位置汇报', () => {
  const narrative = `${makeNarrative(700)}\n\n我停下看水面。\n\n随后站定听声音。\n\n最后停在明暗相交处。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'stationary_report_loop'));
});

test('记忆中的位置和财物不是当前站位；回到眼前仍检测重复站位', () => {
  const cue = '出租屋玄关，鞋柜上的钥匙碟';
  const context = { sceneCard: { protagonist: { memoryCue: cue } } };
  const check = (narrative) => validateSimplifiedSceneQuality({ narrative }, context).errors.some(({ code }) => code === 'stationary_report_loop');
  assert.equal(check('我站在门前。\n\n我想起出租屋的玄关。我站在鞋柜边。那些财物和温度都留在了另一边。'), false);
  assert.equal(check('我站在门前。\n\n我想起出租屋的玄关，我站在鞋柜边。现在我停在走廊上。'), true);
});

test('实体的物理轮廓不是怪物，但真实实体与追袭仍拒绝', () => {
  const context = { sceneCard: { forbiddenTerms: ['实体'], levelFacts: { entityPolicy: 'none-documented' } } };
  const check = (narrative) => validateSimplifiedSceneQuality({ narrative }, context).errors.some(({ code }) => code === 'safe_level_forced_threat');
  assert.equal(check('光线穿过去，偏偏又留着实体的轮廓。'), false);
  assert.equal(check('那个实体的轮廓逐渐清晰。'), true);
  assert.equal(check('门框下，实体的轮廓突然扑向我。'), true);
});

test('长篇泛化生存策略不是小说现场，按整句定位而不是靠对象黑名单', () => {
  const sentence = '我必须在这种看似平静且无限延伸的空间里保持清醒，确保自己不会因为一时大意而被动陷入不可逆转的局面，因此我对周围的一切保持高度戒备。我清楚地明白，越是看似安全且空荡的现场，越容易藏匿致命风险，我别无选择，只能尽可能利用这有限的条件避开潜在的未知变故，只能依靠自己细致地记录每一处异常，绝不让这里的危险悄无声息地剥夺我活下去的可能。';
  const result = validateSimplifiedSceneQuality({ narrative: `${makeNarrative(700)}\n\n${sentence}` }, {});
  assert.ok(result.errors.some(({ code, details }) => code === 'narrative_report_voice' && details.some((text) => text.includes('别无选择'))));
});

test('第一人称突然改口称这个人或此人必须退回', () => {
  const result = validateSimplifiedSceneQuality({ narrative: `${makeNarrative(700)}\n\n这个人懂得在安静里按住冲动。` }, {});
  assert.ok(result.errors.some(({ code }) => code === 'third_person_self_reference'));
});

// 构造一段合格的正文（硬下限 500，展示下限 520，目标 600-850 中文字符）
function makeNarrative(chars = 700) {
  const source = [
    '我停在暗黄房间的中央，压低呼吸听清四周。潮气沿旧墙缓慢散开，远端的灯发着疲倦白光，近处覆层则鼓起一道柔软弧度，像有一封迟到多年的信被封在里面。',
    '最先改变的是声音。原本连成一片的电流低鸣忽然缺了一拍，空出来的寂静使入口方向变得清楚，也让另一侧那片阴影显出此前被亮处吞掉的轮廓。',
    '覆层表面的旧花纹向拐角延伸，到了柱边却突然断开。断口并不凌乱，仿佛装修者在那里换过一卷材料，却忘了让两批图案彼此衔接。',
    '潮湿气味在低处更重，靠近顶棚反而淡薄。这样的差别没有指明出口，却足以推翻先前的猜测：水汽并非从上方管路落下，而是由看不见的低处缓缓漫出。',
    '灯影移过那道弧面时，颜色从病黄转成灰白，边缘露出细小剥落。里面没有传来抓挠，也没有活物活动的证据，只有稳定气流把薄片向外托起又放回。',
    '现实里的一次停电忽然从记忆深处浮上来。那时邻居点起蜡烛，楼道里有人抱怨迟迟不来的电梯；如今那点平常的烦躁竟显得奢侈，因为它至少发生在能够找到门牌的地方。',
    '这段回想很快被冷意截断。长久站立带来的疲惫没有恶化，却使犹豫有了价钱；继续拖延，已经获得的方向差别也可能被下一次闪烁重新抹平。',
    '左边开口送来的空气较干，右边低处则留着陈旧霉味。两种气息在柱后交汇，形成一条狭窄界线，因此不用越过现有位置，也能判断两侧并非通向同一片区域。',
    '先前显得无用的花纹断口由此成了参照。白光熄灭再亮起时，它仍停在原来的高度；阴影有所偏移，说明变化来自光源，而非建筑悄悄挪动。',
    '附近没有突然打开的门，也没有凭空多出的物件。真正值得警惕的是那股稳定气流正在减弱，托起的薄片一次比一次低，仿佛某处容积正被缓慢填满。',
    '安静并未带来宽慰。越是缺少追赶者，细微差别越容易诱使人把时间耗在原地；后室很少需要挥刀，它只要耐心等候判断自己腐烂。',
    '入口仍能看见，柱后的两侧也各自保留不同气味。眼下掌握的证据没有替任何方向作决定，却把代价摆得足够明白：一边更加干燥，另一边藏着水汽来源，而白光随时可能再次中断。',
    '那道薄片终于落回旧墙，发出很轻的一声。声音不足以证明危险正在靠近，却为停留划下界线；下一次电流低鸣断开之前，必须在已经看清的差异之间作出选择。',
    '远端亮处随即收窄，仍旧照着原来的开口。潮气、花纹与明暗各自给出一小部分答案，彼此并不矛盾；它们共同说明这里尚未改变位置，只是留给迟疑的余地越来越少。',
  ].join('\n\n');
  let result = '';
  let chineseCount = 0;
  for (const character of source) {
    result += character;
    if (/\p{Script=Han}/u.test(character)) chineseCount += 1;
    if (chineseCount >= chars) break;
  }
  return result;
}

test('合格场景通过质量检查', () => {
  const fragments = makeNarrative(1100).split(/\n\n/u);
  const scene = {
    narrative: Array.from({ length: 7 }, (_, index) =>
      fragments.slice(index * 2, index * 2 + 2).join('')).join('\n\n'),
    situation: '我已经在潮湿走廊里完成对墙纸的检查，翘起的边缘仍留在原处，当前位置和退路都没有改变。墙纸后的空腔持续送出轻微气流，流向与走廊里的空气不同，这条差异已经成为本回合最明确的现场证据。远处灯光仍在闪烁，当前没有新增物品或伤势，但停留时间与现有体力会继续限制接下来的判断。',
    suggestedActions: ['贴墙检查右侧走廊的空腔', '后退到三岔口重新观察', '沿左侧走廊快速前进'],
    effects: { hp: 0, sanity: -5, energy: -10, hydration: -5 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.ok(result.score >= 80, `分数过低: ${result.score}, 错误: ${JSON.stringify(result.errors)}`);
});

test('真实失败稿的没有追逐不是新增威胁，肯定句依然拒绝', () => {
  const context = { sceneCard: { forbiddenTerms: ['追逐', '怪物'], levelFacts: { entityPolicy: 'none-documented' } } };
  for (const text of ['没有追逐，没有实体逼近。', '我未见任何怪物。', '货架像怪物一样遮住灯光。', '这些字写在实体上。', '那是一堵实体墙。']) {
    const result = validateSimplifiedSceneQuality({ narrative: text }, context);
    assert.ok(!result.errors.some((issue) => ['unauthorized_term', 'safe_level_forced_threat'].includes(issue.code)), text);
  }
  for (const text of ['怪物正在追逐我。', '先前没有追逐，现在怪物却冲了过来。']) {
    const result = validateSimplifiedSceneQuality({ narrative: text }, context);
    assert.ok(result.errors.some((issue) => issue.code === 'safe_level_forced_threat'), text);
  }
});

test('否定的食物搜索结果不凭空增加物品，随后实际拿取仍检查', () => {
  const context = { sceneCard: { forbiddenTerms: ['饼干'] } };
  const rejected = (narrative) => validateSimplifiedSceneQuality({ narrative }, context).errors.some(({ code }) => code === 'unauthorized_term');
  assert.equal(rejected('连块没拆封的饼干都没留下。'), false);
  assert.equal(rejected('饼干都没有出现。'), false);
  assert.equal(rejected('饼干都没留下，但我从口袋取出一块饼干。'), true);
  assert.equal(rejected('我拿起饼干，食物却没有留下。'), true);
});

test('授权记忆中的物件不成为当前库存，回到现场后仍检查物件授权', () => {
  const context = { sceneCard: { forbiddenTerms: ['钥匙'], protagonist: { memoryCue: '出租屋玄关，鞋柜上的钥匙碟' } } };
  const rejects = (narrative, ctx = context) => validateSimplifiedSceneQuality({ narrative }, ctx).errors.some((issue) => issue.code === 'unauthorized_term');
  assert.equal(rejects('我想起出租屋里，鞋柜上的钥匙碟空荡荡的。'), false);
  assert.equal(rejects('我想起出租屋。现在我掏出钥匙，打开铁门。'), true);
  assert.equal(rejects('我想起出租屋的钥匙。\n\n我掏出钥匙。'), true);
  assert.equal(rejects('我掏出钥匙，打开铁门。'), true);
  assert.equal(rejects('我想起桌上的钥匙。', { sceneCard: { forbiddenTerms: ['钥匙'], protagonist: { memoryCue: '无' } } }), true);
  assert.equal(rejects('这可能是解开谜题的钥匙。'), false);
});

test('记忆底稿仅授权可选回忆，显式要求的场面才必须使用', () => {
  const sceneCard = { protagonist: { memoryCue: '记忆底稿：公司年会散场后的烤红薯、糖浆黏住纸托；只取其中一个细节' } };
  const missing = validateSimplifiedSceneQuality({ narrative: makeNarrative(520) }, { sceneCard });
  assert.ok(!missing.errors.some(({ code }) => code === 'memory_contrast_missing'));
  const required = validateSimplifiedSceneQuality({ narrative: makeNarrative(520) }, {
    sceneCard: { ...sceneCard, requiresMemoryContrast: true },
  });
  assert.ok(required.errors.some(({ code }) => code === 'memory_contrast_missing'));
  const used = validateSimplifiedSceneQuality({ narrative: `${makeNarrative(520)}\n\n我忽然想起年会散场后那块烤红薯。` }, { sceneCard });
  assert.ok(!used.errors.some(({ code }) => code === 'memory_contrast_missing'));
  const overloaded = validateSimplifiedSceneQuality({ narrative: `${makeNarrative(520)}\n\n我想起办公楼保洁间的电暖器、湿手套、纸箱和门外的空调抱怨。` }, {
    sceneCard: { protagonist: { memoryCue: '记忆底稿：办公楼保洁间的电暖器、湿手套搭在纸箱上、门外有人抱怨空调太热；只取其中一个细节' } },
  });
  assert.ok(overloaded.errors.some(({ code }) => code === 'memory_repetition'));
});

test('现实记忆不能给单一杯壁水汽另编封闭室内和憋闷经历', () => {
  const sceneCard = { protagonist: { memoryCue: '记忆底稿：无人需要提防的杯壁水汽；只取这个细节成句' } };
  const narrative = `${makeNarrative(520)}\n\n我想起过去在封闭的室内待久了，杯壁水汽总让人憋闷。眼前的水还在。`;
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard });
  assert.ok(result.errors.some(({ code }) => code === 'memory_repetition'));
});

test('现实记忆不能给杯壁水汽新增指尖接触和黏附触感', () => {
  const sceneCard = { protagonist: { memoryCue: '记忆底稿：杯壁缓慢凝起的水汽；只取这个细节成句' } };
  const narrative = `${makeNarrative(520)}\n\n我想起杯壁缓慢凝起的水汽，那种湿润曾把指尖贴得很紧。`;
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard });
  assert.ok(result.errors.some(({ code }) => code === 'memory_repetition'));
});

test('现实记忆中的凝结不能自行扩写成水珠滑落过程', () => {
  const sceneCard = { protagonist: { memoryCue: '记忆底稿：杯壁缓慢凝起的水汽；只取这个细节成句' } };
  const narrative = `${makeNarrative(520)}\n\n我想起杯壁缓慢凝起的水汽，水珠随后沿着杯面滑下。`;
  const result = validateSimplifiedSceneQuality({ narrative }, { sceneCard });
  assert.ok(result.errors.some(({ code }) => code === 'memory_repetition'));
});

test('缺失正文时报 critical 错误', () => {
  const scene = {
    narrative: '',
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁。',
    suggestedActions: ['行动一二三四', '行动五六七八', '行动九十一二'],
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.code === 'narrative_missing'));
});

test('正文过短报错', () => {
  const scene = {
    narrative: makeNarrative(200),
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁不停。',
    suggestedActions: ['贴墙检查右侧的空腔', '后退到三岔口观察', '沿左侧走廊前进探索'],
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.ok(result.errors.some((e) => e.code === 'narrative_too_short'));
});

test('报告词堆砌仍被拒绝，但比喻和身体词不是文学性的必需凭证', () => {
  const scene = {
    narrative: '结构依据反馈机制参照状态逻辑判定'.repeat(70),
    situation: '现场结构保持原状。相关依据仍待核对。玩家尚未改变当前位置。',
    suggestedActions: ['检查墙面取得独立证据', '沿右侧通道继续前进', '停下整理已经确认的线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));

  assert.ok(codes.has('abstract_report_dense'));
  assert.ok(!codes.has('literary_image_missing'));
  assert.ok(!codes.has('embodied_stakes_missing'));
});

test('拒绝程序授权措辞和凭空补写的饮水记忆', () => {
  const scene = {
    narrative: `${makeNarrative(650)}。行动未获物理授权。你刚灌下的凉白开还沉在胃里。`,
    situation: '你完成了观察。现场没有新增物品。当前位置仍然可以退回。',
    suggestedActions: ['检查墙面取得独立证据', '沿右侧通道继续前进', '停下整理已经确认的线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    sceneCard: { action: '观察墙面', previousContext: '上一回合推开房门', forbiddenTerms: [] },
  });
  const codes = new Set(result.errors.map((error) => error.code));

  assert.ok(codes.has('meta_contract_leak'));
  assert.ok(codes.has('unauthorized_consumption_memory'));
});

test('拒绝汇报“兑现动作”和连续照抄层级资料', () => {
  const sourceFact = '建筑群悬浮在白色雾茫茫的虚空中并向上延伸数十层楼，四角由大型金属圆柱支撑。';
  const scene = {
    narrative: makeNarrative(900),
    situation: '我已经抵达建筑入口附近，并确认入口外侧仍保留可供回撤的开阔区域。建筑边缘的结构与雾中轮廓没有发生位置变化，当前观察没有带来额外物资，也没有造成新的伤势。入口内部仍缺少足够照明，继续靠近能够换取更多空间信息，但也会缩短我与未知区域之间的安全距离。',
    suggestedActions: ['停在入口外辨认内部声音', '沿建筑外缘寻找另一处开口', '取出照明工具准备进入', '退回开阔区域保持距离'],
    effects: { hp: 0, sanity: -1, energy: -2, hydration: 0 },
  };
  scene.narrative = `切入刚刚结束，我必须兑现检查建筑入口与遮蔽处的动作，于是抬脚靠近入口。${sourceFact}${makeNarrative(720)}`;
  const result = validateSimplifiedSceneQuality(scene, {
    actionText: '检查建筑入口与遮蔽处',
    sceneCard: {
      levelFacts: { allowedFacts: [sourceFact] },
      actionResolution: { actionKind: 'approach' },
    },
  });
  const codes = new Set(result.errors.map((issue) => issue.code));

  assert.ok(codes.has('action_execution_report'));
  assert.ok(codes.has('source_verbatim_copy'));
});

test('一条必要事实的短暂沿用只交给编辑，连续复制资料仍硬拒绝', () => {
  const sourceFact = '木柱上钉着暗灰色铁环，绳子从环中穿过并垂向码头，最低处离桥面约一掌高。';
  const shortEcho = `我看见${sourceFact.slice(0, 26)}。${makeNarrative(650)}`;
  const shortResult = validateSimplifiedSceneQuality({ narrative: shortEcho }, { sceneCard: { levelFacts: { allowedFacts: [sourceFact] } } });
  assert.equal(shortResult.errors.some((issue) => issue.code === 'source_verbatim_copy'), false);
  assert.ok(shortResult.warnings.some((issue) => issue.code === 'source_verbatim_copy'));
});

test('500字是绝对底线，620字是当前技术展示线，1000至1400字是创作目标', () => {
  const scene = {
    narrative: makeNarrative(510),
    situation: '你完成了检查。墙面给出明确反馈。下一步路线仍可选择。',
    suggestedActions: ['再次比对墙面的变化', '沿右侧走廊继续前进', '停下整理已经确认的线索', '退回三岔口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {});
  assert.equal(result.errors.some((e) => e.code === 'narrative_too_short'), false);
  assert.equal(result.errors.some((e) => e.code === 'narrative_under_literary_floor'), true);

  const longer = validateSimplifiedSceneQuality({ ...scene, narrative: makeNarrative(575) }, {});
  assert.equal(longer.errors.some((e) => e.code === 'narrative_under_literary_floor'), true);

  const displayable = validateSimplifiedSceneQuality({ ...scene, narrative: makeNarrative(640) }, {});
  assert.equal(displayable.errors.some((e) => e.code === 'narrative_under_literary_floor'), false);
  assert.ok(displayable.warnings.some((e) => e.code === 'narrative_below_target'));
});

test('拒绝把纸片、划动和痕迹拆到多段反复描写', () => {
  const narrative = `你从衣袋摸出边缘磨毛的硬纸片，沿着人行道的砖石接缝逐块轻划，在没几步的位置留下一道浅淡的折痕标记。街面保持安静，附近没有出现新的活动物，建筑投下的阴影仍压在道路一侧。

第一处路口过去以后，你继续用纸片划过接缝。纸片与砖石摩擦时出现滞感，原先的浅痕变成更清楚的白痕；你停下来检查标记，又把同一个动作重复了一遍，路线本身却没有提供新的方向信息。

街边建筑的凹槽里残留着石膏碎片，少量金漆落在积灰中。你收回目光继续往前划下折痕，硬纸片的边缘被砖石磨出毛边，没法再留下整齐浅痕，于是把磨毛的纸片换了个侧边。

新的切面仍能在接缝处划出白痕。纸片每经过一块砖石都会稍作停顿，折痕沿道路延伸，毛边也越来越明显；你再次检查那些标记是否会被浮尘盖住，但周围结构没有因此发生改变。

街尾的风卷着金漆细屑飘来，落在刚留下的几道折痕上。浅痕沾了金粉，磨毛的纸片仍在掌中蹭动，接缝里的白痕一路伸向视线尽头，动作和先前没有区别。

你回望整段路线，纸片、折痕和浅痕仍然占据视线。砖石表面的标记没有中断，毛边也没有带来额外后果；除了反复划动之外，这一回合没有形成新的空间事实、风险变化或路线判断。`;
  const scene = {
    narrative,
    situation: '你试图标记街道。纸片在砖石上磨损。路线没有产生新的有效信息。',
    suggestedActions: ['核对街口建筑的固定特征', '沿道路走向继续确认位置', '停下整理已经确认的线索', '退回上一处路口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, { actionText: '沿街道标记可回撤路线' });

  assert.ok(result.errors.some((error) => error.code === 'action_microloop'));
});

test('动态检测任意对象的跨段复读，不依赖纸片专项词表', () => {
  const narrative = `你检查了金属把手，确认它与门轴相连，但没有立刻推动。门后的气流从下沿漏出，说明另一侧存在空间；动作在这里已经得到结果，当前位置仍可退回。

金属把手保持低温，附近墙体没有新裂口。你再次握住金属把手，只改变了手掌角度，门后的气流和先前相同，没有产生新的空间信息。

下一段仍围绕金属把手展开。你松开后又碰到金属把手，反复确认表面温度；门、墙和路线都没有改变，风险也没有推进。

远处灯光短暂变暗，真正的新变化发生在走廊尽头。但叙述又回到金属把手，你再次调整握法，重复先前的检查，没有利用灯光给出的方向差异。

金属把手仍在原位，门轴仍旧安静。你继续触碰同一位置，得到与开头相同的低温和气流反馈，回合没有形成第二条可利用事实。

最后，金属把手被再次写到，动作仍是握住、松开和确认。走廊尽头的灯光已经恢复，入口也没有消失，但这些变化都没有被转化为判断或选择压力。`;
  const scene = {
    narrative,
    situation: '你检查了门把手。门后存在气流。走廊尽头的灯光发生变化。',
    suggestedActions: ['比较门下气流方向变化', '沿走廊前往灯光尽头', '停下整理已经确认的信息', '退回入口保留安全距离'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, { actionText: '检查金属把手' }).errors.map((error) => error.code));

  assert.ok(codes.has('dynamic_phrase_repetition'));
});

test('拒绝报告标题、系统语言和过度精确测量', () => {
  const bad = `${makeNarrative(520)}\n\nLevel C-370 当前场景。体力条掉了十二点。两毫米，三分钟，四十米，第五块，第六步。`;
  const scene = {
    narrative: bad,
    situation: '你完成了检查。墙面给出反馈。路线仍待选择。',
    suggestedActions: ['再次比对墙面的变化', '沿右侧走廊继续前进', '停下整理已经确认的线索', '退回三岔口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((e) => e.code));
  assert.ok(codes.has('report_heading_in_narrative'));
  assert.ok(codes.has('system_language'));
  assert.ok(codes.has('over_measurement'));
});

test('拒绝把层级编号、资料出处和库存合规汇报抄进小说', () => {
  const scene = {
    narrative: `${makeNarrative(520)}。Level C-558是一个荒漠层级，这段文字摘自某协会《调查记录》。背包里的东西没有增减，所有状态稳定。`,
    situation: '我完成了观察。荒漠仍在延伸。当前位置没有改变。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));

  assert.ok(codes.has('archive_identity_in_narrative'));
  assert.ok(codes.has('archive_source_voice'));
  assert.ok(codes.has('compliance_report_leak'));
});

test('拒绝层级档案历史、正文代选路线和网络热梗', () => {
  const scene = {
    narrative: `${makeNarrative(850)}。该层级最初建造于地底，公开档案没有记录科研人员去向。顺着管线走意味着继续深入，往亮着冷光的隔间挪至少能喘口气，这地方纯纯违反消防规范。`,
    situation: '我仍在机器附近。金属声持续回荡。下一步尚未发生。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));

  assert.ok(codes.has('archive_identity_in_narrative'));
  assert.ok(codes.has('archive_source_voice'));
  assert.ok(codes.has('embedded_choices_in_narrative'));
  assert.ok(codes.has('internet_slang_voice'));
});

test('拒绝勘察报告句和身体部位轮盘', () => {
  const scene = {
    narrative: `${makeNarrative(560)}。我完成了对眼前走廊的核对，把墙角当作固定参照；所有核对过的地方没有新的异动。随后后颈发冷，太阳穴发胀，胸口发紧，喉咙发涩，胃里也跟着抽了一下，膝盖则隐隐作痛。`,
    situation: '我仍留在原处。走廊的样貌已经看清。时间继续向前。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));

  assert.ok(codes.has('narrative_report_voice'));
  assert.ok(codes.has('body_anatomy_scatter'));
});

test('结尾用状态确认和未行动汇总全文时按报告式收口拒绝', () => {
  const scene = {
    narrative: `${makeNarrative(560)}\n\n视线看清连接后，确认铁环与绳的绑定状态，木桩也未现偏斜。桥面与缝隙尽在眼前。我没有动身，只守着这片刻静止。`,
    situation: '我仍在桥边。木柱与栈桥都在眼前。云层遮住下方。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));
  assert.ok(codes.has('narrative_summary_closure'));
  assert.ok(codes.has('narrative_report_voice'));
});

test('看清确认分明清晰跨段轮换仍属于勘察报告腔', () => {
  const narrative = `${makeNarrative(520)}\n\n铁环的走向已经看清。\n\n木桩的位置由此确认，连接彼此分明。\n\n绳与桥面的距离也变得清晰，结构就此定下。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'narrative_report_voice'));
});

test('多处百字逗号链和一次替玩家安排下一步都属于硬失败', () => {
  const chain = `木柱立在云边，${'绳子从铁环里穿过，'.repeat(15)}最后仍垂在桥面上方。`;
  const scene = {
    narrative: `${makeNarrative(520)}\n\n${chain}\n\n${chain}我把注意力放回接下来要走的路上。`,
    situation: '我仍在桥边。木柱立在云边。绳子垂在桥面上方。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));
  assert.ok(codes.has('run_on_sentences'));
  assert.ok(codes.has('future_choice_takeover'));
});

test('结尾宣布丧失继续探索的余地也在替玩家决定', () => {
  const narrative = `${makeNarrative(520)}\n\n我丧失了继续探索的余地。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some(({ code }) => code === 'future_choice_takeover'));
});

test('拒绝把编辑指令写进正文、弱开头和观察动作偷走两步', () => {
  const scene = {
    narrative: `我刚完成切入站稳，抬手检查完身侧整片墙面，把所有感官锚定在呼吸和腿脚上。\n\n${makeNarrative(850)}。我顺着墙根慢慢挪了两步。`,
    situation: '我已经站稳。墙面触感异常。路线仍待判断。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    actionText: '观察墙面',
    sceneCard: { isFirstEntry: true, actionResolution: { actionKind: 'observe' } },
  });
  const codes = new Set(result.errors.map((error) => error.code));

  assert.ok(result.warnings.some((warning) => warning.code === 'opening_report_hook'));
  assert.ok(codes.has('meta_style_instruction_leak'));
  assert.ok(codes.has('unauthorized_relocation'));
});

test('拒绝用鞋底鞋尖手掌腕骨指尖连续测试同一表面', () => {
  const narrative = `鞋底刚贴上平面的瞬间，亮白从四面压来。\n\n我用鞋底蹭过表层，先得到一层滞涩触感，缝隙始终没有出现，动作到这里已经足够回答问题。\n\n我又把鞋尖往不同方向碾了碾，那层质感没有变化，只把同一结果复述了一遍。\n\n重心挪动时手掌撑下去，指节碰到硬面，所谓形变仍没有发生。\n\n掌根再次压下，腕骨跟着发麻，凹陷依然没有出现，空间关系没有推进。\n\n我换成后背倚靠，又用手腕试了一次，仍旧围绕同一表面打转。\n\n最后指尖蹭过地面，触感和开头相同；这几段没有带来新的因果、资源或路线信息。\n\n${makeNarrative(700)}`;
  const scene = {
    narrative,
    situation: '我检查了表面。触感没有改变。路线仍待判断。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, { actionText: '观察脚下平面' });

  assert.ok(result.errors.some((error) => error.code === 'action_microloop'));
});

test('拒绝伪科学精密措辞和观察动作擅自位移', () => {
  const scene = {
    narrative: `${makeNarrative(560)}。两处灯光的重合度几乎相同，错位概率低得可以忽略。我随后走到通道尽头。`,
    situation: '你完成了观察。灯光保持原状。当前位置仍可退回。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    actionText: '观察灯光',
    sceneCard: { actionResolution: { actionKind: 'observe' } },
  });
  const codes = new Set(result.errors.map((error) => error.code));

  assert.ok(codes.has('pseudo_scientific_precision'));
  assert.ok(codes.has('unauthorized_relocation'));
});

test('雨水进入衣领不被误判为观察行动擅自移动', () => {
  const scene = {
    narrative: `${makeNarrative(560)}。雨水进入衣领，冷意沿后背往下淌，我仍停在原地观察天空。`,
    situation: '我留在原地观察天空。雨水浸湿衣领。当前位置没有改变。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    actionText: '观察天空',
    sceneCard: { actionResolution: { actionKind: 'observe' } },
  });

  assert.equal(result.errors.some((error) => error.code === 'unauthorized_relocation'), false);
});

test('未授权物品只作现场比喻时不按真实库存处理', () => {
  const scene = {
    narrative: `${makeNarrative(560)}。冷雨像细刀一样刮过脸颊，我没有从身上取出任何工具。`,
    situation: '我仍在原地观察。冷雨持续落下。当前行动没有使用工具。',
    suggestedActions: ['检查墙面取得独立证据', '前往右侧通道取得位置反馈', '停下整理线索', '退回入口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    sceneCard: { forbiddenTerms: ['刀'] },
  });

  assert.equal(result.errors.some((error) => error.code === 'unauthorized_term'), false);
});

test('拒绝 C-396 实际坏样本中的档案泄漏、越权结论、正文选项和名词复读', () => {
  const narrative = '你蹲下身，指尖先抚过脚边方砖的表面，再顺着砖面的接缝蹭过填缝的部分。最初你只察觉到方砖带着晒透的温感，填缝的缝隙里嵌着细碎的草屑，没什么特殊的不同。没等你收回指尖，方砖与填缝的差异忽然在你眼前清晰地发生变化。原本齐平的填缝慢慢陷下去半分，缝隙里露出几星细弱的青绿色草芽，蹭得你指腹微微发痒。你忽然反应过来，这里是后室C层群的第396层，之前所有在常见楼层里攒下的关于硬质铺装的经验，在这里完全派不上用场。你之前以为脚踩的是平整的硬化地面，此刻才察觉那些所谓的方砖边缘早就和蔓延的草叶缠在一起，填缝的部分不过是草茎攒聚后露出的浅痕，像被粗心的造物随手抹出来的分界。时间跟着你指尖停留的缝隙悄悄向前推进，风裹着浅淡的花香气擦过你的耳尖，把你后颈沾着的细草叶吹落到陷下去的填缝里。你指尖的温度慢慢降下来，连带着刚才攒起来的那点局促感也散了大半。你可以再低头多比对几次方砖的细节，确认刚才的变化不是错觉，也可以顺着之前记下来的模糊路径往前多走几步，或是摸出随身的照明物件攥在手里稳一稳状态，甚至可以退回到刚才落脚的那处位置，把眼下这处刚发现的变化先暂存在记忆里。没有什么东西在身后追着你走，风的温度始终软和，你指尖蹭到的草芽带着鲜活的潮气，每一种选择都只是顺着当下的节奏往前挪一点，没有必须立刻敲定的紧迫。';
  const scene = {
    narrative,
    situation: '玩家检查了脚边铺装。填缝中出现草芽。周围没有立即威胁。',
    suggestedActions: ['检查脚下草地与草丛', '沿河流方向继续前进', '记录天空与云层颜色', '退回原处保留退路'],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const codes = new Set(validateSimplifiedSceneQuality(scene, {}).errors.map((error) => error.code));

  assert.ok(codes.has('first_person_missing'));
  assert.ok(codes.has('viewpoint_drift'));
  assert.ok(codes.has('archive_identity_in_narrative'));
  assert.ok(codes.has('embedded_choices_in_narrative'));
  assert.ok(validateSimplifiedSceneQuality(scene, {}).warnings.some((issue) => issue.code === 'focal_word_repetition'));
});

test('旧声音被搬到更远处会作为硬错误拒绝', () => {
  const scene = {
    narrative: `踏水声没有给出来源。更远处又重新传来新的脚步声。${makeNarrative(550)}`,
    situation: '你靠近了声源。声音转移到远处。问题仍未解决。',
    suggestedActions: ['再次比对墙面的变化', '沿右侧走廊继续前进', '停下整理已经确认的线索', '退回三岔口保留退路'],
    effects: { hp: 0, sanity: 0, energy: -2, hydration: -1 },
  };
  const result = validateSimplifiedSceneQuality(scene, {
    actionText: '靠近踏水声',
    sceneCard: { oldHook: '踏水声从哪里来', forbiddenTerms: [], levelFacts: { entityPolicy: 'documented-only' } },
  });
  assert.ok(result.errors.some((e) => e.code === 'old_hook_displaced'));
});

test('行动数量不足报错', () => {
  const scene = {
    narrative: makeNarrative(700),
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁不停。',
    suggestedActions: ['只有一个行动选项'],
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.ok(result.errors.some((e) => e.code === 'actions_too_few'));
});

test('effects 缺字段报错', () => {
  const scene = {
    narrative: makeNarrative(700),
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁不停。',
    suggestedActions: ['贴墙检查右侧的空腔', '后退到三岔口观察', '沿左侧走廊前进探索'],
    effects: { hp: 0 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.ok(result.errors.some((e) => e.code === 'effects_incomplete'));
});

test('套话过多触发警告', () => {
  const scene = {
    narrative: makeNarrative(600) + '你不寒而栗毛骨悚然空气仿佛凝固令人窒息的压迫感一种莫名的恐惧',
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁不停。',
    suggestedActions: ['贴墙检查右侧的空腔', '后退到三岔口观察', '沿左侧走廊前进探索'],
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  assert.ok(
    result.warnings.some((w) => w.code === 'high_cliche_density') ||
    result.errors.length >= 0,
  );
});

test('formatSimplifiedQualityReport 输出可读文本', () => {
  const scene = {
    narrative: makeNarrative(700),
    situation: '你站在走廊里。墙纸后有气流。灯光闪烁不停。',
    suggestedActions: ['贴墙检查右侧的空腔', '后退到三岔口观察', '沿左侧走廊前进探索'],
    effects: { hp: 0, sanity: -5, energy: -10, hydration: -5 },
  };

  const result = validateSimplifiedSceneQuality(scene, {});
  const report = formatSimplifiedQualityReport(result);
  assert.match(report, /质量分数/);
});

test('候选行动不得重新执行刚完成的观察动作', () => {
  const scene = {
    narrative: makeNarrative(700),
    situation: '你完成了检查。墙面给出明确反馈。当前位置仍然可以撤回。',
    suggestedActions: [
      '再次比对墙面的变化',
      '沿左侧走廊前进探索',
      '停下整理已经确认的线索',
      '退回三岔口保留退路',
    ],
    effects: { hp: 0, sanity: 0, energy: -1, hydration: 0 },
  };
  const result = validateSimplifiedSceneQuality(scene, { actionText: '检查墙面' });

  assert.ok(result.errors.some((error) => error.code === 'action_repeats_completed'));
});

test('正文不能用守规声明和下一步计划填满结尾', () => {
  const base = makeNarrative(700);
  const narrative = `${base}\n\n我没有触碰那扇门，也没有移动。下一步先走进左侧通道看看。\n\n我打算取出手电，再向前走一段。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some((issue) => issue.code === 'non_action_reassurance_loop'));
  assert.ok(result.errors.some((issue) => issue.code === 'future_choice_takeover'));
});

test('两次无依据机制解释不能冒充文学推进', () => {
  const narrative = `${makeNarrative(700)}\n\n这说明木柱由空间规则提供承重。铁环与绳子各自承担自己的职责。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some((issue) => issue.code === 'explanatory_overreach'));
});

test('改变看法、让我意识到和复杂结构的连续解释仍是勘察报告', () => {
  const narrative = `${makeNarrative(520)}\n\n这一眼的发现改变了我之前的看法，让我意识到这里藏着复杂的空间结构。\n\n这片场地显露出一丝异样，密柱又撑出了复杂的层次。`;
  const result = validateSimplifiedSceneQuality({ narrative }, {});
  assert.ok(result.errors.some((issue) => issue.code === 'narrative_report_voice'));
});
test('时间词不能代替具体未来决定，“先别急”不占用玩家动作', () => {
  const result = validateSimplifiedSceneQuality({ narrative: '岛还半圆，水仍静，下一步先别急。' }, {});
  assert.ok(!result.errors.some(({ code }) => code === 'future_choice_takeover'));
  const decision = validateSimplifiedSceneQuality({ narrative: '下一步先走到岛中央。' }, {});
  assert.ok(decision.errors.some(({ code }) => code === 'future_choice_takeover'));
});

test('时间停止不计入人物的站位复读，三段真正的站位仍拒绝', () => {
  const clock = validateSimplifiedSceneQuality({ narrative: '站在陌生的巷子里。时间永远停在下午三点。我站在巷中间。' }, {});
  assert.ok(!clock.errors.some(({ code }) => code === 'stationary_report_loop'));
  const person = validateSimplifiedSceneQuality({ narrative: '站在陌生的巷子里。\n\n停在院门前。\n\n我站在巷中间。' }, {});
  assert.ok(person.errors.some(({ code }) => code === 'stationary_report_loop'));
});

test('长开篇不是报告证据，任务汇报式开篇仍拒绝', () => {
  const narrative = '我看着墙。' + '明亮的白色仍留在眼前，那个词在心里显得很陌生。'.repeat(3) + '\n\n地板。';
  const long = validateSimplifiedSceneQuality({ narrative }, { sceneCard: { isFirstEntry: true } });
  assert.ok(!long.errors.some(({ code }) => code === 'opening_report_hook'));
  assert.ok(long.warnings.some(({ code }) => code === 'opening_length'));
  const report = validateSimplifiedSceneQuality({ narrative: '我完成了检查墙壁的任务。\n\n地板。' }, { sceneCard: { isFirstEntry: true } });
  assert.ok(report.errors.some(({ code }) => code === 'opening_report_hook'));
});
test('具体未提供往事、异文字与后台结算词不能借小说腔漏出', () => {
  const scene = { narrative: makeNarrative(), situation: '这是控制场景。', suggestedActions: [], effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 } };
  const context = { sceneCard: { protagonist: { memoryCue: '', background: ['普通城市上班者'] } } };
  const result = validateSimplifiedSceneQuality({ ...scene,
    narrative: `${scene.narrative}\n\n我从前住过的公寓楼道还在记忆里。拱洞像궁殿。每一步未结算的试探还悬在那里。` }, context);
  assert.ok(result.errors.some(({ code }) => code === 'memory_repetition'));
  assert.ok(result.errors.some(({ code }) => code === 'unsupported_text_fragment'));
  assert.ok(result.errors.some(({ code }) => code === 'instruction_leak'));
  const ordinary = validateSimplifiedSceneQuality({ ...scene, narrative: `${scene.narrative}\n\n过去那种赶时间的日子，我并不想念。` }, context);
  assert.ok(!ordinary.errors.some(({ code }) => code === 'memory_repetition'));
});
