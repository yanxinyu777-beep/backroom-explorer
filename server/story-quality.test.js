import assert from 'node:assert/strict';
import test from 'node:test';
import { createProvidedSourceMaterial } from './narrative/provided-material.js';

import {
  countChineseCharacters,
  splitCompleteSentences,
  validateLevelSemanticContract,
  validateEntityGrounding,
  validateInventoryChanges,
  validateActionObjectGrounding,
  validatePortableItemGrounding,
  validateStoryQuality,
} from './story-quality.js';
import {
  buildTextQuality,
  buildActionExecutionContract,
  buildTurnContract,
  resolveTurnMechanics,
  buildLevelTransitionHint,
  buildContinuationContext,
  formatNarrativeProse,
} from './story.js';

const mallLevel = {
  slug: 'level-test-mall',
  label: 'Level 测试商场',
  summary: ['该层由空置店铺、中央中庭和反复改向的导视牌组成。'],
  blocks: ['卷帘门后的检修通道可以绕回服务台，但扶梯会在灯灭后改变连接楼层。'],
  hazards: ['路径误导', '时间线错位'],
  finds: ['店铺补给', '手电电池'],
  entities: ['橱窗模仿者'],
  semanticContract: {
    domain: 'mall',
    domainLabel: '商业迷宫',
    domainRequiredCues: ['店铺', '中庭', '导视'],
    mustIncludeCues: ['路径误导', '店铺补给', '橱窗模仿者'],
    forbiddenCues: ['水纹', '深浅', '泳池', '浪涌', '潮汐', '水下'],
  },
};

function makeValidScene() {
  const narrative = [
    '你沿商场中庭北侧走完八码，鞋底没有离开金属护栏投下的窄影。手掌擦过第三段接缝时，冰凉的金属突然升温，掌纹边缘留下一圈浅灰粉末。你停下脚步，把鞋尖压在褪色价签上，再抬头核对空置店铺、服务台和扶梯的位置。刚才经过的两扇卷帘门没有开启，门片却各自向上缩了一厘米，细碎摩擦声从右向左依次传来。',
    '北侧护栏仍与服务台保持六步距离，暂时可用来确认方位，但第三段接缝已经从平直变成向内凹陷。冷白顶灯落在凹口里，形成一条不随灯管闪烁改变的暗线。你把手移开后，灰色粉末没有散落，而是停在接缝下沿；价签被鞋尖松开，沿地砖滑了半格便停住。这个位置还稳定，稳定的部分却比刚才少了一项。',
    '导视牌上的绿色箭头继续转向。你盯住秒针记录三次：第一次间隔十秒，第二次九秒，第三次八秒；每次箭头转动，扶梯上方的楼层数字都会少掉一笔。卷帘门的轻响仍按相反顺序经过中庭，服务台后的检修盖则在声音抵达前先抬起两毫米。主异常没有更换对象，它把转向间隔逐次缩短，并让相邻设施提前出现同一轮变化。',
    '这些数字和位移可以直接复核。你的右掌仍有轻微灼热，耳膜在卷帘门声掠过时短暂发紧；两种感受都没有证明箭头控制扶梯，只表明变化正在覆盖更多物件。若转向间隔继续每轮减少一秒，检修盖可能比下一次灯灭更早开启，但目前还不能确认先后关系。停留观察消耗了手电电量，橱窗模仿者也多复制出一次你的停步声。',
    '中庭留下四个方向。护栏接缝能保存标记，服务台检修盖提供近距离入口，导视牌可以继续测量，卷帘门旁则保留来路。它们交换的东西不同：测量会耗掉时间，开盖会制造金属声，布置标记会占用手边材料，退回去会失去这次缩短间隔的记录。你还没有迈步，检修盖已经再次抬起，这次升到四毫米，检修盖边缘的白光正沿地砖向北移动。',
  ].join('\n\n');
  const situation = [
    '你停在商场中庭北侧的导视牌旁，绿色箭头每隔十秒改向，空置店铺的卷帘门也按相反顺序发出轻响，当前唯一可靠位置是没有移动的金属护栏。',
    '刚才的移动让体力略降并提高了暴露，服务台后的检修盖仍可触及，但橱窗模仿者已经开始复制你的脚步节奏，手电电量也只够维持短时照明。',
    '你可以标记护栏、检查卷帘门、撬开检修盖或退回服务台，不过下一次顶灯熄灭前只剩不到半分钟，届时扶梯连接方向可能再次改变。',
  ].join('');

  return {
    narrative,
    situation,
    statusText: '体力尚稳但暴露正在增加',
    changed: ['导视箭头改向间隔缩短', '橱窗脚步开始复制玩家节奏'],
    evidenceLoop: {
      fact: '北侧导视牌的绿色箭头每隔十秒转向一次',
      sensation: '手掌接触护栏时感到接缝温度突然降低',
      inference: '导视牌可能在顶灯熄灭后改写扶梯连接方向',
      actionSpace: '可标记护栏、检查卷帘门或撬开服务台检修盖',
    },
    primaryAnomaly: '导视箭头周期性改写扶梯连接方向',
    secondaryAnomaly: '橱窗内传出延迟半拍的复制脚步',
    temporaryAnchor: '中庭北侧金属护栏',
    entityBehavior: {
      mode: 'mimic',
      trigger: '玩家连续经过同一橱窗',
      constraint: '无法复制静止时的呼吸声',
    },
    suggestedActions: [
      '比对护栏刻痕与导视转向',
      '撬开服务台后的检修盖',
      '用价签标记北侧护栏接缝',
      '退回卷帘门旁监听脚步',
    ],
    stateDelta: {
      health: '无外伤变化',
      stamina: '移动后略降',
      sanity: '复制声带来波动',
      resources: '手电电量减少',
      risk: '橱窗暴露增加',
      clues: '确认箭头改向周期',
    },
    effects: { hp: 0, sanity: -2, energy: -3, hydration: -1 },
    feedbackSummary: '你确认了导视牌的改向周期，同时让橱窗模仿者记住了脚步节奏。',
    unresolvedHook: '下一次顶灯熄灭时，服务台后的检修盖可能自行打开。',
    imagePromptText: '空置商场中庭，冷白顶灯，金属护栏，关闭店铺卷帘门，绿色导视牌与服务台检修盖。',
    impressionQuote: '灯下没有一条直路',
  };
}

function errorCodes(report) {
  return new Set(report.errors.map((error) => error.code));
}

test('counts Chinese characters and recognizes exactly three complete sentences', () => {
  assert.equal(countChineseCharacters('abc中文 123字符'), 4);
  assert.deepEqual(splitCompleteSentences('第一句。第二句！第三句？'), {
    sentences: ['第一句', '第二句', '第三句'],
    complete: true,
  });
  assert.equal(splitCompleteSentences('第一句。第二句没有句号').complete, false);
});

test('accepts a complete Standard 3.0 scene grounded in Level signals', () => {
  const scene = makeValidScene();
  const report = validateStoryQuality(scene, mallLevel);

  assert.equal(report.passed, true, report.errors.map((error) => error.message).join('\n'));
  assert.ok(report.metrics.narrativeChineseCharacters >= 500);
  assert.ok(report.metrics.narrativeChineseCharacters <= 850);
  assert.equal(report.metrics.narrativeProse.paragraphCount, 5);
  assert.ok(report.metrics.situationChineseCharacters >= 120);
  assert.ok(report.metrics.situationChineseCharacters <= 200);
  assert.equal(report.metrics.situationSentenceCount, 3);
});

test('rejects short narrative and invalid situation bounds or sentence count', () => {
  const scene = makeValidScene();
  scene.narrative = '你站在中庭里。';
  scene.situation = '中庭导视牌改变方向。店铺卷帘门响了一次。';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('narrative_too_incomplete'));
  assert.ok(codes.has('situation_chinese_length'));
  assert.ok(codes.has('situation_sentence_count'));
});

test('treats narrative below 500 characters as a soft warning', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '北侧护栏仍与服务台保持六步距离，第三段接缝已经从平直变成向内凹陷。冷白顶灯落在凹口里，形成一条不随灯管闪烁改变的暗线。',
    '导视牌上的绿色箭头继续转向。第一次间隔十秒，第二次九秒，第三次八秒；每次箭头转动，扶梯上方的楼层数字都会少掉一笔。',
    '卷帘门的轻响仍按相反顺序经过中庭，服务台后的检修盖在声音抵达前先抬起两毫米。检修盖边缘的白光正沿地砖向北移动。',
  ].join('\n\n');

  const report = validateStoryQuality(scene, mallLevel);
  assert.equal(report.passed, true, report.errors.map((error) => error.message).join('\n'));
  assert.ok(report.warnings.some((warning) => warning.code === 'narrative_chinese_below_target'));
});

test('requires a movement action to reach a new position and reveal new evidence', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '你沿商场中庭北侧走完八码',
    '你离开中庭北侧护栏，穿过卷帘门进入检修通道，抵达服务台后方的通道内，八码之外的扶梯入口已经落在身后',
  );
  scene.temporaryAnchor = '服务台后方检修通道';
  const actionExecution = buildActionExecutionContract('穿过卷帘门进入检修通道', {
    allowedObjects: ['卷帘门', '检修通道', '扶梯'],
  });
  const report = validateStoryQuality(scene, mallLevel, {
    actionExecution,
    previousPosition: '中庭北侧金属护栏',
  });

  assert.equal(actionExecution.mode, 'move');
  assert.equal(actionExecution.movementKind, 'traverse');
  assert.equal(actionExecution.target, '检修通道');
  assert.equal(report.errors.some((error) => error.code === 'action_not_executed'), false);
  assert.equal(report.errors.some((error) => error.code === 'position_not_advanced'), false);
});

test('rejects movement prose that only touches the entrance', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '你沿商场中庭北侧走完八码',
    '你蹲在卷帘门旁，手指抓住门片边缘，贴着门缝听见里面的回声，却没有进入检修通道',
  );
  scene.temporaryAnchor = '中庭北侧金属护栏';
  const actionExecution = buildActionExecutionContract('进入卷帘门后的检修通道', {
    allowedObjects: ['卷帘门', '检修通道'],
  });
  const report = validateStoryQuality(scene, mallLevel, {
    actionExecution,
    previousPosition: '中庭北侧金属护栏',
  });
  const codes = errorCodes(report);

  assert.ok(codes.has('action_not_executed'));
  assert.ok(codes.has('position_not_advanced'));
});

test('accepts an approach action when distance and target evidence change', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '你沿商场中庭北侧走完八码',
    '你离开中庭北侧护栏，迈步靠近风车，抵达风车脚下时，磨坊门缝里传出三次齿轮撞击声，门后的黑线随即向内缩了一寸',
  );
  scene.temporaryAnchor = '风车脚下';
  const actionExecution = buildActionExecutionContract('迈步靠近风车探查内部结构', {
    allowedObjects: ['风车', '护栏'],
  });
  const report = validateStoryQuality(scene, mallLevel, {
    actionExecution,
    previousPosition: '中庭北侧金属护栏',
  });

  assert.equal(actionExecution.movementKind, 'approach');
  assert.equal(report.errors.some((error) => error.code === 'action_not_executed'), false);
  assert.equal(report.errors.some((error) => error.code === 'position_not_advanced'), false);
});

test('rejects incomplete V3 fields', () => {
  const scene = makeValidScene();
  scene.temporaryAnchor = '';
  scene.changed = ['只有一条变化'];
  scene.stateDelta.clues = '';
  scene.effects.energy = Number.NaN;

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('v3_field_missing'));
  assert.ok(codes.has('v3_changed_incomplete'));
  assert.ok(codes.has('v3_state_delta_incomplete'));
  assert.ok(codes.has('v3_effects_incomplete'));
});

test('rejects repeated evidence and inference written as certainty', () => {
  const scene = makeValidScene();
  scene.evidenceLoop.sensation = scene.evidenceLoop.fact;
  scene.evidenceLoop.inference = '这证明导视牌必然会改写扶梯连接方向';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('evidence_repeated'));
  assert.ok(codes.has('inference_not_uncertain'));
});

test('rejects repeated primary and secondary anomalies', () => {
  const scene = makeValidScene();
  scene.secondaryAnomaly = '导视箭头正在周期性改写扶梯的连接方向';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('anomalies_repeated'));
});

test('rejects generic and undifferentiated model actions', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '继续探索',
    '检查店铺卷帘门底部',
    '检查店铺卷帘门下方',
  ];

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('action_not_concrete'));
  assert.ok(codes.has('actions_repeated') || codes.has('actions_not_differentiated'));
});

test('requires at least three distinct action strategies', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '检查店铺卷帘门底部',
    '比对导视牌与扶梯编号',
    '测量护栏接缝凹陷深度',
    '记录顶灯闪烁间隔变化',
  ];

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('actions_not_differentiated'));
});

test('accepts concrete stain and footprint actions as playable choices', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '擦拭门把手淡蓝油墨',
    '比对反向鞋印与油墨',
    '用价签标记门槛鞋印',
    '退回服务台边角暂避',
  ];

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.equal(codes.has('action_not_concrete'), false);
  assert.equal(codes.has('actions_not_differentiated'), false);
});

test('rejects options that repeat the player action or a completed narrative action', () => {
  const scene = makeValidScene();
  scene.suggestedActions[0] = '沿商场北侧护栏走完八码';
  scene.suggestedActions[1] = '拧动服务台后的检修盖';
  scene.narrative += '\n\n你拧动服务台后的检修盖，盖板已经向左偏开一指。';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel, {
    previousAction: '沿商场北侧护栏走完八码',
  }));
  assert.ok(codes.has('action_repeats_completed_action'));
});

test('rejects narrator judgment and an obvious aphoristic ending', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '这些数字和位移可以直接复核。',
    '你意识到这些数字已经给出唯一答案。',
  );
  scene.narrative += '不要把第一次成立的路线当成永久规则。';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('narrator_judgment'));
  assert.ok(codes.has('aphoristic_ending'));
});

test('rejects monotonous paragraph leads starting with you', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '你沿商场中庭北侧走完八码，鞋底压过金属护栏投下的窄影，第三段接缝留下浅灰粉末。',
    '你把手掌贴在服务台边角，冷白顶灯照出两道旧刮痕，卷帘门底部白线偏了半格。',
    '你盯住导视牌记录三次转向，第一次十秒，第二次九秒，第三次八秒，扶梯编号少掉一笔。',
    '你听见橱窗里复制出半拍后的脚步声，手电电量降到百分之九十二，右掌仍有轻微灼热。',
    '你停在护栏旁没有立刻开盖，检修盖边缘抬到四毫米，白光沿地砖向北移动。',
  ].join('\n\n');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('paragraph_lead_monotony'));
});

test('rejects vague paragraphs without concrete detail density', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '这一步带来的影响逐渐显现，局面开始发生变化，判断空间变得更窄，后续选择也不再像之前一样宽松。',
    '当前状态并不稳定，某些反馈正在互相牵连，玩家需要重新理解这些变化，否则接下来的推进会付出更多代价。',
    '主要问题继续扩大，异常表现出新的倾向，原有规则和新的信息之间存在偏差，说明局面正在进一步收紧。',
    '身体感受和心理压力同时上升，有限信息不足以形成确定答案，只能暂时保留一种不完整的推测。',
    '行动空间还在，但每一种选择都会产生损失，继续推进、暂时观察或退回整理都会影响之后的判断。',
  ].join('\n\n');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('paragraph_not_concrete'));
});

test('rejects repeated weak perception sentence leads', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '北侧护栏仍与服务台保持六步距离，暂时可用来确认方位，但第三段接缝已经从平直变成向内凹陷。',
    '你看见北侧护栏仍与服务台保持六步距离，第三段接缝已经从平直变成向内凹陷。',
  ).replace(
    '导视牌上的绿色箭头继续转向。',
    '你听见导视牌外壳里传出轻响，绿色箭头继续转向。',
  ).replace(
    '中庭留下四个方向。',
    '你发现中庭留下四个方向。',
  );

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('weak_perception_lead'));
});

test('rejects sparse physical changes and abstract ending', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '商场中庭仍然维持原有轮廓，当前局面开始收紧，玩家能够使用的信息比之前少了一部分。',
    '北侧护栏旁的判断压力变高，原本看似可靠的参照不再像刚才一样稳定。',
    '主要异常继续影响选择空间，风险和代价逐步增加，后续行动必须更加谨慎。',
    '右掌仍有轻微灼热，耳膜也短暂发紧，但这些感受只能支持有限推测。',
    '下一步选择已经变得重要，任何路线都会改变之后的判断。',
  ].join('\n\n');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('physical_change_sparse'));
  assert.ok(codes.has('ending_not_physical'));
});

test('accepts physical endings with traces, light beams, and surface movement', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '北侧护栏旁的白痕从三厘米拉长到五厘米，鞋底压过时带起一圈灰尘。手电光束照在卷帘门边缘，光斑正在向右偏移。',
    '服务台后的墙面继续剥落。露出的浅色底层沿着检修盖边缘扩散，导视牌下方的划痕也比刚才变深。',
    '扶梯上方的楼层数字旋转半格。冷白顶灯亮起时，台阶阴影向中庭方向缓慢漂移。',
    '你的指尖被金属扶手冻得发麻，手电电量降到百分之九十，耳膜能听见卷帘门里的摩擦声加快。',
    '护栏接缝旁的白痕正在顺着地砖缝隙继续变宽，检修盖边缘的光束正沿地面向北移动。',
  ].join('\n\n');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.equal(codes.has('physical_change_sparse'), false);
  assert.equal(codes.has('ending_not_physical'), false);
});

test('accepts physical endings with lock bolts, widened passages, and lowered battery', () => {
  const scene = makeValidScene();
  scene.narrative = [
    '墙面原本平整的橡木板拼接缝多出一道半指宽浅槽，指腹蹭过槽边时带起一层浮尘。',
    '房间方向传来的敲击声间隔从七秒缩短到四秒，手电光斑贴着浅槽边缘缓慢偏移。',
    '手电电量从满电状态降至百分之九十四，通道地面的浮尘被鞋底推开半格。',
    '门边缘的金属锁舌正缓缓向外弹出半厘米，门旁阴影也在沿墙面向右移动。',
    '门旁的通道正在以肉眼可辨的速度向两侧微微拓宽。',
  ].join('\n\n');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.equal(codes.has('physical_change_sparse'), false);
  assert.equal(codes.has('ending_not_physical'), false);
});

test('rejects fixed report-style prose cliches', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '这些数字和位移可以直接复核。',
    '这不是结论，只是它还需要下一步验证。',
  );

  assert.ok(errorCodes(validateStoryQuality(scene, mallLevel)).has('prose_cliche'));
});

test('rejects wiki and prompt meta narration inside the scene', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '这些数字和位移可以直接复核。',
    '那是 wiki 描述里提到的导视变化。',
  );

  assert.ok(errorCodes(validateStoryQuality(scene, mallLevel)).has('meta_narration'));
});

test('rejects evidence field labels inside narrative prose', () => {
  const scene = makeValidScene();
  scene.narrative = scene.narrative.replace(
    '导视牌上的绿色箭头继续转向。',
    'fact：导视牌上的绿色箭头继续转向。',
  );

  assert.ok(errorCodes(validateStoryQuality(scene, mallLevel)).has('field_label_narration'));
});

test('rejects dense abstract report language and excessive metaphors', () => {
  const scene = makeValidScene();
  scene.narrative += [
    '结构、依据、反馈、窗口、机制、秩序、参照、风险、状态、代价和逻辑被连续写进同一段报告。',
    '灯影像一把尺，门缝仿佛一只眼，护栏如同刻度，回声好似绳结，箭头宛如指针，地砖像旧鳞，冷风仿佛钝刀，出口好似伤口。',
  ].join('');

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('abstract_report_dense'));
  assert.ok(codes.has('metaphor_dense'));
});

test('rejects highly repeated narrative paragraphs', () => {
  const scene = makeValidScene();
  const repeated = scene.narrative.split(/\n\n/u)[0];
  scene.narrative += `\n\n${repeated}\n\n${repeated}`;

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('narrative_paragraph_repeated'));
});

test('rejects multiple repeated narrative sentences', () => {
  const scene = makeValidScene();
  scene.narrative += '\n\n卷帘门底部的白线向左移动一格。卷帘门底部的白线向左移动一格。卷帘门底部的白线向左移动一格。';

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('narrative_sentence_repeated'));
});

test('treats 1400 characters as a soft target and 1800 as a hard maximum', () => {
  const softScene = makeValidScene();
  while (countChineseCharacters(softScene.narrative) <= 1410) {
    softScene.narrative += '北侧地砖又显出一条长度不同的新划痕。';
  }
  const softReport = validateStoryQuality(softScene, mallLevel);
  assert.equal(errorCodes(softReport).has('narrative_chinese_too_long'), false);
  assert.equal(softReport.metrics.narrativeAboveTarget, true);

  const hardScene = makeValidScene();
  while (countChineseCharacters(hardScene.narrative) <= 1810) {
    hardScene.narrative += '另一块地砖留下新的方向刻痕。';
  }
  assert.ok(errorCodes(validateStoryQuality(hardScene, mallLevel)).has('narrative_chinese_too_long'));
});

test('preserves model paragraph boundaries instead of regrouping every two sentences', () => {
  const source = [
    '第一段保留两句。接缝向内缩了一毫米。',
    '第二段也保留两句。灯影越过服务台边缘。',
    '第三段仍是独立段落。卷帘门发出一次短响。',
  ].join('\n\n');

  assert.deepEqual(formatNarrativeProse(source).split(/\n\n/u), source.split(/\n\n/u));
});

test('normalizes single model newlines into preserved paragraph boundaries', () => {
  const source = [
    '第一段保留两句。接缝向内缩了一毫米。',
    '第二段也保留两句。灯影越过服务台边缘。',
    '第三段仍是独立段落。卷帘门发出一次短响。',
  ].join('\n');

  assert.deepEqual(formatNarrativeProse(source).split(/\n\n/u), source.split(/\n/u));
});

test('builds a concrete transition bridge between levels', () => {
  const hint = buildLevelTransitionHint({
    fromLevel: { label: 'Level A' },
    toLevel: { label: 'Level B' },
    fromScene: { temporaryAnchor: '北侧护栏', primaryAnomaly: '导视箭头提前改向' },
    toScene: { temporaryAnchor: '卵石街口', primaryAnomaly: '雾层按风路分层' },
  });

  assert.match(hint, /Level A/u);
  assert.match(hint, /Level B/u);
  assert.match(hint, /北侧护栏/u);
  assert.match(hint, /卵石街口/u);
  assert.equal(hint.split(/\n\n/u).length, 3);
});

test('builds continuation context from prior evidence and entity threat', () => {
  const previousScene = makeValidScene();
  const context = buildContinuationContext({
    action: '检查服务台检修盖',
    currentLevel: { slug: 'level-context-fixture' },
    history: [{ action: '标记北侧护栏接缝', levelSlug: 'level-context-fixture' }],
    currentScene: previousScene,
    entityDirector: { threat: 74, distance: 'near' },
    player: { hp: 88, sanity: 79, energy: 61, hydration: 72 },
    inventory: [{ name: '手电筒', qty: 1 }],
    characterMemories: [{ id: 'M1', text: '我想起切入前，下班的地铁总是很挤。' }],
    discovered: { entities: [{ name: '橱窗模仿者' }] },
    levelTurn: 3,
  }, previousScene);

  assert.equal(context.previousAction, '标记北侧护栏接缝');
  assert.equal(context.previousAnchor, previousScene.temporaryAnchor);
  assert.deepEqual(context.previousEvidence, previousScene.evidenceLoop);
  assert.deepEqual(context.previousChanged, previousScene.changed);
  assert.deepEqual(context.previousStateDelta, previousScene.stateDelta);
  assert.deepEqual(context.previousEntityBehavior, previousScene.entityBehavior);
  assert.equal(context.entityAwareness, '高（近距离）');
  assert.equal(context.activeHook, previousScene.unresolvedHook);
  assert.equal(context.previousNarrative, previousScene.narrative);
  assert.equal(context.levelTurn, 4);
  assert.deepEqual(context.characterMemories, [{ id: 'M1', text: '我想起切入前，下班的地铁总是很挤。' }]);
});

test('首次继续不重新进入回合零，素材历史只在同源同层内传播', () => {
  const currentLevel = { slug: 'level-source-fixture', loreSource: { url: 'https://source.example/entry', version: 'v1' } };
  const material = createProvidedSourceMaterial(currentLevel, ['墙面铺白瓷砖。']);
  const state = { currentLevel, levelTurn: 0, currentScene: { providedSourceMaterial: material, temporaryAnchor: '入口平台' } };
  const context = buildContinuationContext(state);
  assert.equal(context.levelTurn, 1);
  assert.equal(context.sourceMaterialHistory.length, 1);
  assert.equal(context.previousAnchor, '入口平台');
  assert.equal(buildContinuationContext({ ...state, currentLevel: { ...currentLevel, slug: 'level-other' } }).sourceMaterialHistory.length, 0);
});

test('accepts concrete comparison actions expressed with 比对', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '比对反向鞋印与蓝油墨痕迹',
    '检查店铺卷帘门底部',
    '撬开导视牌后方检修盖',
    '退到服务台旁监听脚步',
  ];

  const report = validateStoryQuality(scene, mallLevel);
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );
});

test('accepts concrete surface interaction actions expressed with 擦拭', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '擦拭门把手上的淡蓝色油墨痕迹',
    '检查店铺卷帘门底部',
    '撬开导视牌后方检修盖',
    '退到服务台旁监听脚步',
  ];

  const report = validateStoryQuality(scene, mallLevel);
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );
});

test('accepts concrete manipulation verbs used with sourced objects', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '用旧笔记本封皮刮出新划痕',
    '将杏仁水倒在价签边缘',
    '撬开导视牌后方检修盖',
    '退到服务台旁监听脚步',
  ];

  const report = validateStoryQuality(scene, mallLevel, {
    inventory: [
      { name: '旧笔记本', qty: 1 },
      { name: '杏仁水', qty: 1 },
    ],
  });
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );
});

test('accepts common lighting operations expressed with 按亮 and 照射', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '按亮手电筒照射中庭导视牌',
    '检查店铺卷帘门底部',
    '撬开导视牌后方检修盖',
    '退到服务台旁监听脚步',
  ];

  const report = validateStoryQuality(scene, mallLevel, {
    inventory: [{ name: '手电筒', qty: 1 }],
  });
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );
});

test('text diagnostic scoring accepts the same concrete action verbs as hard validation', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '比对反向鞋印与蓝油墨痕迹',
    '擦拭门把手上的油墨痕迹',
    '按亮手电筒照射中庭导视牌',
    '退回服务台旁监听脚步',
  ];

  const report = validateStoryQuality(scene, mallLevel, {
    inventory: [{ name: '手电筒', qty: 1 }],
  });
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );

  const quality = buildTextQuality(scene, mallLevel, {
    inventory: [{ name: '手电筒', qty: 1 }],
  });
  assert.equal(quality.metrics.weakActionCount, 0);
  assert.equal(quality.diagnosticFailed.includes('weak_suggested_actions'), false);
});

test('accepts cover and replace actions as concrete preparation choices', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '比对护栏刻痕与导视转向',
    '撬开服务台后的检修盖',
    '用纸页盖住墙面刻痕',
    '替换手电筒里的备用电池',
  ];

  const report = validateStoryQuality(scene, mallLevel, {
    inventory: [
      { name: '旧笔记本', qty: 1 },
      { name: '手电筒', qty: 1 },
      { name: '备用电池', qty: 1 },
    ],
  });
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );

  const quality = buildTextQuality(scene, mallLevel, {
    inventory: [
      { name: '旧笔记本', qty: 1 },
      { name: '手电筒', qty: 1 },
      { name: '备用电池', qty: 1 },
    ],
  });
  assert.equal(quality.metrics.weakActionCount, 0);
});

test('accepts resource replenishment and note-completion actions as concrete choices', () => {
  const scene = makeValidScene();
  scene.suggestedActions = [
    '补记护栏接缝刻度',
    '补充杏仁水稳定状态',
    '撬开服务台后的检修盖',
    '退回卷帘门旁监听',
  ];

  const report = validateStoryQuality(scene, mallLevel, {
    previousAction: '沿护栏继续移动',
    inventory: [{ name: '杏仁水', qty: 1 }, { name: '旧笔记本', qty: 1 }],
  });
  assert.equal(
    report.errors.some((error) => error.code === 'action_not_concrete' || error.code === 'actions_not_differentiated'),
    false,
    report.errors.map((error) => error.message).join('\n'),
  );
});

test('rejects an obvious cross-domain scene', () => {
  const scene = makeValidScene();
  scene.narrative =
    '你潜入深水泳池，潮汐推动水纹越过池壁，浪涌把水下瓷砖全部遮住。'.repeat(30);
  scene.situation =
    '你停在深水泳池中央，潮汐和浪涌正在推动水纹越过池壁，水下瓷砖已经完全看不清。你的呼吸和体力持续下降，池底水流还在把背包拖向更深的位置。你只能潜向排水口或抓住浮板，但下一次浪涌到来前没有足够时间返回岸边。';

  const semantic = validateLevelSemanticContract(scene, mallLevel);
  assert.equal(semantic.passed, false);
  assert.ok(errorCodes(semantic).has('level_cross_domain'));
});

test('rejects a scene with no concrete signal from the Level corpus', () => {
  const semantic = validateLevelSemanticContract(
    {
      narrative: '你站在灰色空间里，远处的轮廓缓慢变化。'.repeat(20),
      situation: '当前位置缺少稳定标记。远处声音仍在变化。你需要尽快选择方向。',
      primaryAnomaly: '远处轮廓反复变化',
      temporaryAnchor: '地面划痕',
    },
    mallLevel,
  );

  assert.equal(semantic.passed, false);
  assert.ok(errorCodes(semantic).has('level_signal_missing'));
});

test('rejects portable items that have no Wiki, event, or inventory source', () => {
  const scene = makeValidScene();
  scene.narrative += '\n\n第三枚鞋印旁压着一张完好房卡，你伸手时它沿地砖滑向卷帘门。';
  scene.suggestedActions[0] = '拾取鞋印旁的完好房卡';

  const grounding = validatePortableItemGrounding(scene, mallLevel);
  assert.equal(grounding.passed, false);
  assert.ok(errorCodes(grounding).has('ungrounded_item'));
  assert.deepEqual(grounding.metrics.ungroundedItems, ['房卡']);
});

test('rejects an unsourced tool introduced only by a suggested action', () => {
  const scene = makeValidScene();
  scene.suggestedActions[2] = '用硬币在护栏接缝刻下标记';

  const grounding = validatePortableItemGrounding(scene, mallLevel);
  assert.equal(grounding.passed, false);
  assert.ok(errorCodes(grounding).has('ungrounded_item'));
  assert.deepEqual(grounding.metrics.ungroundedItems, ['硬币']);
});

test('rejects an unsourced writing tool invented while resolving an action', () => {
  const scene = makeValidScene();
  scene.narrative += '\n\n你取出一支铅笔，在护栏接缝旁补画了第二道刻度。';

  const grounding = validatePortableItemGrounding(scene, mallLevel);
  assert.equal(grounding.passed, false);
  assert.ok(errorCodes(grounding).has('ungrounded_item'));
  assert.deepEqual(grounding.metrics.ungroundedItems, ['铅笔']);
});

test('allows a writing tool already present in player inventory', () => {
  const scene = makeValidScene();
  scene.narrative += '\n\n你取出一支铅笔，在护栏接缝旁补画了第二道刻度。';
  scene.suggestedActions[2] = '用铅笔标记护栏接缝';

  const grounding = validatePortableItemGrounding(scene, mallLevel, {
    inventory: [{ name: '短铅笔', qty: 1 }],
  });
  assert.equal(grounding.passed, true, grounding.errors.map((error) => error.message).join('\n'));
});

test('allows a portable item already present in player inventory', () => {
  const scene = makeValidScene();
  scene.narrative += '\n\n你把背包里的房卡压在护栏接缝旁，借它标记导视箭头上一次转向的位置。';

  const grounding = validatePortableItemGrounding(scene, mallLevel, {
    inventory: [{ name: '房卡', qty: 1 }],
  });
  assert.equal(grounding.passed, true);
});

test('rejects named entities and entity behavior in an entity-free Level', () => {
  const scene = makeValidScene();
  const entityFreeLevel = {
    ...mallLevel,
    entities: [],
    semanticContract: {
      ...mallLevel.semanticContract,
      mustIncludeCues: ['路径误导', '店铺补给'],
    },
  };
  scene.narrative += '\n\n中庭另一侧出现一只笑魇，它沿护栏跟随你的灯光移动。';
  scene.discoveries = { entities: [{ name: '笑魇', detail: '沿护栏移动' }], organizations: [], items: [] };

  const grounding = validateEntityGrounding(scene, entityFreeLevel);
  assert.equal(grounding.passed, false);
  assert.ok(errorCodes(grounding).has('ungrounded_entity'));
  assert.ok(errorCodes(grounding).has('entity_not_allowed'));
});

test('rejects non-integer or out-of-range effects', () => {
  const scene = makeValidScene();
  scene.effects.hp = 6;
  scene.effects.energy = -2.5;

  const codes = errorCodes(validateStoryQuality(scene, mallLevel));
  assert.ok(codes.has('effects_out_of_range'));
});

test('rejects inventory removal beyond the current quantity', () => {
  const scene = makeValidScene();
  scene.inventoryChanges = [{ type: 'remove', name: '备用电池', qty: 3 }];

  const validation = validateInventoryChanges(scene, {
    inventory: [{ name: '备用电池', qty: 2 }],
  });
  assert.equal(validation.passed, false);
  assert.ok(errorCodes(validation).has('inventory_remove_exceeds_available'));
});

test('rejects action objects absent from Wiki, event, and inventory', () => {
  const scene = makeValidScene();
  scene.suggestedActions[0] = '钻进墙角后方的通风口';
  const validation = validateActionObjectGrounding(scene, mallLevel);

  assert.equal(validation.passed, false);
  assert.ok(errorCodes(validation).has('ungrounded_action_object'));
});

test('allows action objects supplied by the unified turn contract', () => {
  const scene = makeValidScene();
  scene.suggestedActions[0] = '检查方砖接缝变化';
  const level = {
    ...mallLevel,
    summary: ['该层由空置店铺和中央中庭组成。'],
    blocks: ['扶梯会在灯灭后改变连接楼层。'],
    sourceContract: {
      operableObjects: [],
      pathObjects: [],
      spatialAnchors: [],
      visualCues: [],
    },
  };

  const validation = validateActionObjectGrounding(scene, level, {
    allowedActionObjects: ['方砖', '接缝', '服务台', '卷帘门'],
  });

  assert.equal(validation.passed, true, validation.errors.map((error) => error.message).join('\n'));
});

test('does not read 当前台阶 as an unsourced front desk object', () => {
  const scene = makeValidScene();
  scene.suggestedActions = ['记录当前台阶刻度'];
  const level = {
    ...mallLevel,
    summary: ['该层有反复连接的楼梯和台阶。'],
    blocks: ['台阶表面会在灯灭后改变刻度。'],
    sourceContract: {
      operableObjects: ['楼梯'],
      pathObjects: ['楼梯'],
      spatialAnchors: ['台阶'],
      visualCues: ['台阶'],
    },
  };

  const validation = validateActionObjectGrounding(scene, level);
  assert.equal(validation.passed, true, validation.errors.map((error) => error.message).join('\n'));
});

test('turn contract shares sourced objects and inventory without accepting ungrounded anchors', () => {
  const contract = buildTurnContract({
    level: {
      ...mallLevel,
      sourceContract: {
        operableObjects: ['金属护栏'],
        pathObjects: ['扶梯'],
        spatialAnchors: ['导视牌'],
        visualCues: ['卷帘门'],
      },
    },
    context: {
      previousAnchor: '不存在的房卡',
      inventory: [{ name: '短铅笔', qty: 1, detail: '配合旧笔记本记录刻度。' }],
    },
    actionText: '检查导视牌',
  });

  assert.ok(contract.actionObjects.includes('金属护栏'));
  assert.ok(contract.actionObjects.includes('扶梯'));
  assert.ok(contract.actionObjects.includes('短铅笔'));
  assert.equal(contract.actionObjects.some((item) => item.includes('房卡')), false);
});

test('turn contract never pads sparse source facts with generic sensory props', () => {
  const level = {
    slug: 'level-c-source-sparse',
    summary: ['混凝土地面向远处延伸，现场只有一排金属护栏。'],
    blocks: [],
    sourceContract: {
      operableObjects: ['金属护栏'],
      pathObjects: [],
      spatialAnchors: ['金属护栏'],
      visualCues: ['金属护栏'],
    },
    semanticContract: {},
  };
  const contract = buildTurnContract({
    level,
    context: { inventory: [] },
    actionText: '观察金属护栏',
  });
  const forbiddenGenericProps = [
    '近处光线的边界',
    '身后退路的回声',
    '墙面渗出的湿痕',
    '手电光斑边缘',
    '鞋底下的粗糙接缝',
    '空气里悬浮的尘粒',
    '远处传来的滴水声',
    '脚边地面',
  ];

  assert.ok(contract.sceneObjects.includes('金属护栏'));
  assert.equal(
    contract.sceneObjects.some((item) => forbiddenGenericProps.includes(item)),
    false,
  );
  assert.deepEqual(contract.imageObjects, contract.sceneObjects);
});

test('failed portable-light action is rejected before exposure and event meters update', () => {
  const level = {
    slug: 'level-c-dark-proof',
    summary: ['混凝土地面向远处延伸，现场没有可供玩家使用的便携光源。'],
    blocks: [],
    entities: [],
    hazards: [],
    sourceContract: {
      operableObjects: ['混凝土地面'],
      pathObjects: [],
      spatialAnchors: ['混凝土地面'],
      visualCues: ['混凝土地面'],
    },
  };
  const result = resolveTurnMechanics({
    level,
    context: { inventory: [] },
    actionText: '打开手电照明前方',
    prevMeters: {
      noiseLevel: 0,
      exposure: 0,
      entityAwareness: 0,
      consecutiveQuiet: 0,
      consecutiveExposed: 0,
      unresolvedHooks: [],
    },
    actionType: 'medium',
    levelTurn: 1,
  });

  assert.equal(result.actionResolution.authorized, false);
  assert.equal(result.updatedMeters.exposure, 0);
  assert.equal(result.updatedMeters.noiseLevel, 0);
  assert.equal(result.turnContract.actionResolution.authorized, false);
});
