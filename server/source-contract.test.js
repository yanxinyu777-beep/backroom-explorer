import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSourceContract,
  isCompleteSourceText,
  SOURCE_CONTRACT_VERSION,
  truncateToCompleteSourceText,
} from './source-contract.js';

test('观察者分类、录像规则和任何设备的说明不是现场机器', () => {
  const contract = buildSourceContract({ slug: 'level-observer', summary: [
    '外观会因观察者（人物或任何可观测设备）而不同，场景包括公园、写字楼、学校。',
    '对于观测设备的录像而言，所拍摄的场景为携带者所处场景。',
    '任何录像设备总处于同一坐标系。',
  ] });
  assert.equal(contract.operableObjects.includes('机器'), false);
  assert.equal(contract.openingActions.some((action) => action.includes('机器')), false);
  const installed = buildSourceContract({ slug: 'level-installed', summary: [
    '外观会因观察者（人物或任何可观测设备）而不同。房间里安装着一台摄像设备。',
  ] });
  assert.ok(installed.operableObjects.includes('机器'));
  assert.match(installed.evidence.find((item) => item.canonical === '机器').excerpt, /安装/);
});

test('陆地生物不变成岛屿，设备类例外和运输计划也不是现场物件', () => {
  const contract = buildSourceContract({ slug: 'level-dry-place', summary: [
    '鱼干的腹腔内可以发现陆地生物的残渣。',
    '由于目前除少数无法批量制取的特种材料或设备外，所有物品都会受到该性质影响。',
    '运输任何设备以期深入探索的计划不可行。',
  ] });
  assert.ok(!contract.operableObjects.includes('岛屿'));
  assert.ok(!contract.operableObjects.includes('机器'));
});

test('阀门等词内的门不形成虚构路径，真实铁门仍保留', () => {
  const equipment = buildSourceContract({ slug: 'level-test', summary: ['房间内有一台蒸汽阀门，这是专门用于调节压力的设备。'], blocks: [] });
  assert.ok(equipment.operableObjects.includes('蒸汽阀门'));
  assert.equal(equipment.pathObjects.includes('门'), false);
  const door = buildSourceContract({ slug: 'level-test', summary: ['墙上有一扇铁门，门缝里透出白光。'], blocks: [] });
  assert.ok(door.pathObjects.includes('门'));
});

test('草原层级优先使用主体环境，不把房屋瓷砖改写成脚下方砖', () => {
  const contract = buildSourceContract({
    blocks: [
      'Level C-396是后室C层群的第396层。',
      'Level C-396推测是一片无边界的草原，特征随季节改变。',
      '春原地表草坪呈亮绿色，草丛中拥有青绿色花朵。天空为青绿色并有深绿色云朵。',
      '地表中含有河流水系，水系斜跨地表。',
      '暖原的房屋材质为青瓷砖所锻造。',
    ],
  });

  assert.equal(contract.version, SOURCE_CONTRACT_VERSION);
  assert.deepEqual(contract.visualCues.slice(0, 4), ['草地', '草丛', '花朵', '天空']);
  assert.equal(contract.operableObjects.includes('方砖'), false);
  assert.equal(contract.operableObjects.includes('瓷砖'), true);
  assert.equal(contract.openingActions.some((action) => /方砖|填缝/u.test(action)), false);
  assert.match(contract.openingActions[0], /草地|草丛/u);
  const tileEvidence = contract.evidence.find((entry) => entry.canonical === '瓷砖');
  assert.match(tileEvidence?.excerpt ?? '', /房屋.*青瓷砖/u);
});

test('资料明确写方砖时仍保留方砖动作', () => {
  const contract = buildSourceContract({
    summary: ['地面由白色方砖铺成，黑色填缝把方砖分开。'],
  });

  assert.equal(contract.operableObjects.includes('方砖'), true);
  assert.equal(contract.operableObjects.includes('填缝'), true);
  assert.equal(contract.openingActions.some((action) => /方砖与填缝/u.test(action)), true);
});

test('街道类默认行动只核对现成参照，不要求凭空制造标记', () => {
  const contract = buildSourceContract({
    summary: ['层级表现为一条漫长街道，两侧建筑与路口不断延伸。'],
  });

  assert.match(contract.openingActions[0], /核对.*路口.*建筑.*道路走向/u);
  assert.equal(contract.openingActions.some((action) => /标记|刻|划|折痕/u.test(action)), false);
});

test('所有来源对象生成的默认行动都不隐含专用工具', () => {
  const contract = buildSourceContract({
    summary: [
      '草地、草丛、花朵、河流与房屋延伸到远处。',
      '方砖、瓷砖和填缝连接楼梯、平台、扶手、走廊、通道、门、入口与出口。',
      '日光灯照着墙面、地面、天花板、房间、水池、水面、海面、岛屿和崖壁。',
      '天空下有管道、机器、街道、建筑、树木、雾与方碑。',
    ],
  });

  assert.ok(contract.openingActions.length > 0);
  assert.equal(
    contract.openingActions.some((action) => /标记|记录|刻|划|绘制|撬|点燃|捆|绑|固定|测距/u.test(action)),
    false,
    contract.openingActions.join(' | '),
  );
});

test('长资料只能在完整句边界截取，并拒绝悬空条目', () => {
  assert.equal(truncateToCompleteSourceText('行动方式包括：', 240), '');
  assert.equal(truncateToCompleteSourceText('神灵每响应', 240), '');
  assert.equal(isCompleteSourceText('症状包括如下：'), false);

  const excerpt = truncateToCompleteSourceText(
    '入口连接大厅。大厅两侧各有一条完整走廊。行动方式包括：',
    18,
  );
  assert.equal(excerpt, '入口连接大厅。');
  assert.equal(/[：:]$/u.test(excerpt), false);

  const contract = buildSourceContract({
    blocks: ['街道两侧分布着建筑。神灵每响应'],
  });
  assert.ok(contract.operableObjects.includes('街道'));
  assert.equal(contract.evidence.some((entry) => /神灵每响应$/u.test(entry.excerpt)), false);
});

test('通用名词词头可抽取来源中的新专名，但不吸收动作和比喻', () => {
  const contract = buildSourceContract({
    slug: 'level-productive-nouns',
    url: 'https://example.test/level-productive-nouns',
    summary: [
      '月眠塔立在白石桥尽头，星轨碑位于塔下。',
      '天空看起来就像油画，流浪者沿道路寻找回廊，论坛中没有场景资料。',
    ],
  });

  assert.ok(contract.operableObjects.includes('月眠塔'));
  assert.ok(contract.operableObjects.includes('白石桥'));
  assert.ok(contract.operableObjects.includes('星轨碑'));
  assert.equal(contract.operableObjects.some((name) => /寻找|看起来|论坛/u.test(name)), false);
});

test('C-1235 契约包含核心空间与视觉对象且每项证据可回溯', () => {
  const level = {
    slug: 'level-c-1235',
    sources: { primary: 'https://backrooms-wiki-cn.wikidot.com/level-c-1235' },
    blocks: [
      '当某一神灵不再显灵时，它所代表的所有神像均将被撤下。直到神眠塔群中出现新的对应神灵。',
      '铜板发出沉闷的轰鸣，整个层级随之旋转。楼外的景象最终再次拼凑出城镇的轮廓。只是，行走在街道上的，不再是凡人了。',
      '神灵端坐在各自对应的神龛与经坛之上。',
    ],
  };
  const contract = buildSourceContract(level);
  const required = ['神像', '神眠塔', '铜板', '城镇轮廓', '街道', '神龛', '经坛'];

  for (const name of required) {
    assert.ok(contract.operableObjects.includes(name), `missing ${name}`);
    assert.ok(contract.visualCues.includes(name), `visual cue missing ${name}`);
    const evidence = contract.evidence.find((entry) => entry.canonical === name);
    assert.equal(evidence?.sourceRef, level.sources.primary);
    assert.ok(Number.isInteger(evidence?.charStart));
    assert.ok((evidence?.charEnd ?? 0) > (evidence?.charStart ?? 0));
    assert.ok(evidence?.excerpt.includes(name === '城镇轮廓' ? '城镇的轮廓' : name.replace(/塔$/u, '塔')));
  }
});

test('不同层级的动态对象仍保持各自来源证据', () => {
  const contract = buildSourceContract({
    slug: 'level-named-architecture',
    sourceUrl: 'https://example.test/named-architecture',
    blocks: ['巡礼者穿过白石桥。桥后矗立月眠塔，塔旁可见星轨碑。'],
  });

  for (const name of ['白石桥', '月眠塔', '星轨碑']) {
    const evidence = contract.evidence.find((entry) => entry.canonical === name);
    assert.equal(evidence?.sourceRef, 'https://example.test/named-architecture');
    assert.match(evidence?.excerpt ?? '', /白石桥|月眠塔|星轨碑/u);
  }
});

test('否定实体证据同样保留完整来源位置', () => {
  const contract = buildSourceContract({
    slug: 'level-no-entities',
    url: 'https://example.test/no-entities',
    summary: ['该区域没有已知实体，入口附近只有一座方碑。'],
  });
  const evidence = contract.evidence.find(
    (entry) => entry.kind === 'entity' && entry.polarity === 'negated',
  );

  assert.equal(evidence?.sourceRef, 'https://example.test/no-entities');
  assert.match(evidence?.excerpt ?? '', /没有已知实体/u);
  assert.ok(Number.isInteger(evidence?.charStart));
  assert.ok((evidence?.charEnd ?? 0) > (evidence?.charStart ?? 0));
});

test('未知专名的腐化人员仍会形成当前实体契约而不被当成无实体层级', () => {
  const contract = buildSourceContract({
    slug: 'level-930',
    summary: ['实验室与机械装置持续运转。'],
    blocks: [
      'Level 930原生实体共计157名。这个数值由前科学家、安保人员及医疗人员构成，他们于机器启动之日皆遭受了不可逆的腐化。',
    ],
  });

  assert.deepEqual(contract.entities, ['腐化人形实体']);
  const evidence = contract.evidence.find((entry) => entry.kind === 'entity' && entry.polarity === 'positive');
  assert.equal(evidence?.canonical, '腐化人形实体');
  assert.match(evidence?.excerpt ?? '', /腐化/u);
});

test('对象契约不把缺失对象和形状词伪造成可操作场景物', () => {
  const contract = buildSourceContract({
    slug: 'level-c-1356',
    summary: [
      '建筑缺少墙面，使得交错的钢筋梁柱显而易见。长方体和圆柱形状的大楼最常见。金属桥梁连接相隔的大楼。',
    ],
  });

  assert.ok(contract.operableObjects.includes('建筑'));
  assert.ok(contract.operableObjects.includes('金属桥'));
  assert.ok(!contract.operableObjects.includes('墙面'));
  assert.ok(!contract.operableObjects.includes('方碑'));
  assert.ok(contract.openingActions.every((action) => !/墙面|方碑/u.test(action)));
});

test('来源明确计数的设备按原名入契约，不依赖层级专用词表', () => {
  const contract = buildSourceContract({ slug: 'level-generic', summary: [
    '门厅内有一台自动售货机、一台收银机和一台手持扫描器。',
    '实验室里有一台离心分离器与一座蒸汽加压泵。',
    '这个地方充满生机，眼前是一个投机的计划。',
  ] });
  for (const name of ['自动售货机', '收银机', '手持扫描器', '离心分离器', '蒸汽加压泵']) {
    assert.ok(contract.operableObjects.includes(name), name);
    const evidence = contract.evidence.find((entry) => entry.canonical === name);
    assert.match(evidence.excerpt, new RegExp(name));
  }
  assert.ok(!contract.operableObjects.some((name) => /生机|投机/u.test(name)));
});

test('对象契约跳过纯档案物体，并继续寻找同一对象的当前证据', () => {
  const contract = buildSourceContract({
    slug: 'level-930',
    url: 'https://example.test/level-930',
    summary: [
      'Level 930是一场失败的纪念碑。设计者意图用机器建造一座实验墓地。',
      '当前实验室中的机械装置仍在发出撞击声，整个区域本身就是一台机器。',
    ],
  });

  assert.ok(contract.operableObjects.includes('机器'));
  const machineEvidence = contract.evidence.find((entry) => entry.canonical === '机器');
  assert.match(machineEvidence.excerpt, /当前实验室/u);
  assert.doesNotMatch(machineEvidence.excerpt, /设计者意图/u);
  assert.equal(contract.operableObjects.includes('纪念碑'), false);
  assert.doesNotMatch(contract.openingActions.join(' '), /纪念碑/u);
});

test('随身物件的规则不能制造现场设备，另有当前摆放证据仍可入契约', () => {
  const onlyRule = buildSourceContract({ slug: 'any', summary: ['岛屿由沙砾组成。流浪者携带的用电设备将关机并无法启动。机械结构设备不受到影响，可以正常工作。'] });
  assert.ok(!onlyRule.operableObjects.includes('机器'));
  assert.doesNotMatch(onlyRule.openingActions.join(' '), /机器/u);
  const current = buildSourceContract({ slug: 'any', summary: ['流浪者携带的用电设备将关机。房间里存在一台机械设备。'] });
  assert.ok(current.operableObjects.includes('机器'));
  assert.match(current.evidence.find(({ canonical }) => canonical === '机器').excerpt, /房间里/u);
});
