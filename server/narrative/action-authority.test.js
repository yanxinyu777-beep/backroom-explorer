import test from 'node:test';

test('代词指代的把物件拿在手里同样是取用，不因省略物名放行', () => {
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [] };
  assert.ok(findNarrativeActionViolations('手电筒留在口袋。我把它拿在手里掂了掂。', authority).some(({ code }) => code === 'unchosen_pickup_action'));
  assert.ok(!findNarrativeActionViolations('我想把它拿在手里，但没有这样做。', authority).some(({ code }) => code === 'unchosen_pickup_action'));
});
import assert from 'node:assert/strict';

test('路线方向修饰视线不是移动，日常路线修饰地名不是本回合行动', () => {
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [] };
  const relocates = text => findNarrativeActionViolations(text, authority).some(issue => issue.code === 'unauthorized_relocation');
  for (const text of ['顺着街道往前望。', '我沿着门廊向前看了一眼。', '沿街往前看。',
    '这里静得和我平时下班穿过的街区完全不一样。', '对面像是我以往通勤走过的长廊。']) {
    assert.ok(!relocates(text), text);
  }
  for (const text of ['顺着街道往前。', '顺着街道往前走。', '我沿着走廊向前几步。',
    '顺着街道往前望然后往前走。', '街区布局和我平时下班穿过的街道完全不同于是我穿过了楼门。',
    '我穿过平时下班也会穿过的街区。', '我平时下班会穿过这片街区但今天我走进去是为了找人。',
    '踩上去没有异常的响动。']) {
    assert.ok(relocates(text), text);
  }
});

test('否定能力中的我加动作不是执行，后续真实行动仍依照授权检查', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [], inventoryItems: [], sceneObjects: [] };
  for (const text of ['也帮不了我走出这间屋子。', '无法帮助我走到门口。',
    '这些东西没法让我走进房间。', '这不能使我走到门口。',
    '也帮不了我走到门口再走进房间。',
    '这些东西没法让我走到门口并且走进房间。']) {
    assert.ok(!findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unauthorized_relocation'), text);
  }
  for (const text of ['这些东西帮不了我走出屋子，但我走到门口。',
    '它帮不了我走出屋子然而我退回原处。',
    '它帮不了我走出屋子接着我退回原处。',
    '也帮不了我走出屋子接着退回原处。',
    '无法帮助我走到门口，接着我走进房间。',
    '我走到门口才知道这些东西帮不了我。',
    '这些东西没法让我走进房间，随后我拿起瓶子。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => /unauthorized_relocation|unchosen_pickup_action/u.test(code)), text);
  }
});
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

test('Level 11 原始失败稿：视线和通勤对照不越权，下一稿的主动踩踏仍越权', () => {
  const replay = JSON.parse(readFileSync(new URL(
    '../../artifacts/text-validation/replay-2026-11-28T14-08-54-161Z-level-11-12df1b23-1354-41ae-a39b-636378614054.json', import.meta.url), 'utf8'));
  const relocated = draft => findNarrativeActionViolations(draft.paragraphs.join('\n\n'), replay.actionAuthority)
    .filter(issue => issue.code === 'unauthorized_relocation').flatMap(issue => issue.details);
  assert.deepEqual(relocated(replay.drafts[0]), []);
  assert.deepEqual(relocated(replay.drafts[1]), ['踩上去没有异常的响动']);
});

test('v39真实首稿的自按胃部不执行设备操作，原卡和原正文保持原样', () => {
  const base = new URL('../../artifacts/text-validation/grounded-voice-v38-20261026/', import.meta.url);
  const rawCard = readFileSync(new URL('01-scene_card.json', base), 'utf8');
  const rawDraft = readFileSync(new URL('03-model_response.json', base), 'utf8');
  const card = JSON.parse(rawCard).sceneCard;
  const narrative = JSON.parse(rawDraft).response;
  assert.ok(narrative.includes('我抬手按了按胃部'));
  assert.deepEqual(findNarrativeActionViolations('我抬手按了按胃部。', card.narrativeActionAuthority), []);
  assert.ok(!findNarrativeActionViolations(narrative, card.narrativeActionAuthority)
    .some(issue => issue.code === 'unchosen_device_operation' && issue.details.some(detail => detail.includes('按了按胃部'))));
  assert.equal(readFileSync(new URL('01-scene_card.json', base), 'utf8'), rawCard);
  assert.equal(readFileSync(new URL('03-model_response.json', base), 'utf8'), rawDraft);
});

test('v39自身身体接触按语法宾语判断，不因同句身体词放过后来的真实操作或现场触碰', () => {
  for (const body of ['我抬手按了按胃部。', '我按了按自己的腹部。', '我把手贴在胸口。',
    '我按着肚子。', '我手掌按在自己的肩膀上。', '我按了按胃部再想要拿起沐浴露。']) assert.deepEqual(codes(body), [], body);
  for (const body of ['我抬手按了按胃部，随后按下按钮。', '我抬手按了按胃部然后按下开关。',
    '我按了按胃部又拧开阀门。', '我按了按胃部，拧开水龙头。', '我按下胸口的按钮。',
    '我按了按胃部的开关。']) assert.ok(codes(body).includes('unchosen_device_operation'), body);
  for (const body of ['我按了按胃部再伸手摸墙。', '我按着肚子，伸手摸了墙。',
    '我按在胸口的按钮上。', '我按着腹部旁边的控制台。']) {
    assert.ok(codes(body).some(code => ['unchosen_contact_action', 'unchosen_device_operation'].includes(code)), body);
  }
  assert.ok(codes('我按了按胃部再拿起沐浴露。').includes('unchosen_pickup_action'));
});

test('未实施的触摸预测不是已摸，同句后来的真实触摸仍须结算', () => {
  // This tests action occurrence only, not permission to invent a physical
  // property or a mechanism. Source/property gates remain independent.
  for (const text of ['摸上去会滑。', '摸上去可能发光。', '摸上去的触感也能想象。']) {
    assert.deepEqual(codes(text), [], text);
  }
  for (const text of ['摸上去很滑。', '摸上去会滑，但我伸手摸了墙。',
    '摸上去会滑于是我伸手摸了墙。', '摸上去会滑，我伸手摸了墙。']) {
    assert.ok(codes(text).includes('unchosen_contact_action'), text);
  }
});

test('真实v36普通没字否定只否认紧邻动作，不把原地没挪动判成移动', () => {
  for (const text of ['我站在原地没挪动步子。', '我没挪动双脚。', '我没再向前挪动步子。',
    '我并未挪动步子。', '我没有挪动步子。', '我没走到门口。', '我没有试着走到门口。']) {
    assert.deepEqual(codes(text), [], text);
  }
  for (const text of ['我没看见路但我向前走了。', '我没有看见路就向前走了一步。',
    '我没挪动步子就走到门口。', '我没有走到门口就走回原处。', '我没拿起瓶子就走进门。',
    '我没有动。随后我走到门口。']) {
    assert.ok(codes(text).includes('unauthorized_relocation'), text);
  }
});

test('否定移动不掩盖同句随后实际触摸或操作，也不让愿望变成行动', () => {
  assert.deepEqual(codes('我没挪动步子就伸手摸了摸墙。'), ['unchosen_contact_action']);
  assert.deepEqual(codes('我没有挪动步子随后按下开关。'), ['unchosen_device_operation']);
  assert.deepEqual(codes('我没有走到门口就拿起瓶子。'), ['unchosen_pickup_action']);
  assert.deepEqual(codes('我没挪动步子又把瓶子拿在手里。'), ['unchosen_pickup_action']);
  assert.deepEqual(codes('我没有走到门口而拿起瓶子。'), ['unchosen_pickup_action']);
  assert.deepEqual(codes('我没有看见路已经走进房间。'), ['unauthorized_relocation']);
  for (const text of ['我想在没有灯的地方再拿起瓶子。', '我没想要走到门口再拿起瓶子。',
    '我没挪动步子就想要伸手摸墙。', '我并非没有走到门口的打算。',
    '我不是没有走近那扇门的可能。', '我并非没有走到门口再拿起瓶子的打算。',
    '店员没挪动步子就拿起瓶子。']) assert.deepEqual(codes(text), [], text);
  const original = '我不是没挪动步子';
  assert.ok(findNarrativeActionViolations(original + '。', observe).some(({ code, details }) =>
    code === 'unauthorized_relocation' && details.includes(original)));
});

test('双重否定保留其已发生动作，否定意愿与失败尝试不混为一谈', () => {
  for (const text of ['我不是没挪动步子。', '我并非没有走到门口。', '我不是没试着挪动双脚。',
    '我试着挪动双脚，却没有成功。', '我尝试走到门口但没走成。', '我没有不挪动步子。']) {
    assert.ok(codes(text).includes('unauthorized_relocation'), text);
  }
  assert.ok(codes('我不是没拿起瓶子。').includes('unchosen_pickup_action'));
  assert.ok(codes('我并非没有触摸墙面。').includes('unchosen_contact_action'));
  assert.ok(codes('我试着拿起瓶子但没有成功。').includes('unchosen_pickup_action'));
  assert.deepEqual(codes('我没试着拿起瓶子。'), []);
  assert.deepEqual(codes('我不是没想走到门口。'), []);
});

test('扶物与手贴上去是实际接触，后续害怕和设备移动授权不豁免它', () => {
  const authority = { actionKind: 'traverse', canRelocate: true, activeItems: [], capabilityIds: [], inventoryItems: [] };
  for (const text of ['我扶着左侧那些露出水面的短台阶。', '我扶住栏杆不敢继续向前。',
    '手贴上去冰凉而滑。', '右侧水流向后退，手贴上去仍能感觉到凉意。', '我想起没人说过水里有什么，我扶着旁边的台阶。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_contact_action'), text);
  }
  const authorized = { ...authority, capabilityIds: ['touch-object'] };
  assert.ok(!findNarrativeActionViolations('我扶住栏杆。', authorized).some(({ code }) => code === 'unchosen_contact_action'));
  for (const text of ['我扶着自己的膝盖。', '我撑着我的额头。', '手贴在自己的胸口。',
    '我想扶住栏杆。', '我本想扶着台阶。', '我没有扶住栏杆。', '我没扶住栏杆。', '我不扶栏杆。',
    '如果扶着栏杆，我就能喘口气。', '风扶着树影向后退。', '他的手贴上去冰凉而滑。']) {
    assert.ok(!findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_contact_action'), text);
  }
});

function journeyWindowFixture() {
  const routeDigest = 'a'.repeat(64);
  const payload = { version: 'settled-journey-window-v1', routeId: `source-route-${routeDigest.slice(0, 24)}`,
    routeDigest, sourceIdentity: { sourceId: 'offline-fixture' },
    positions: [{ nodeId: 'start', aliases: ['入口走廊'] },
      { nodeId: 'middle', aliases: ['给定走道', '第二个房间门口'] },
      { nodeId: 'end', aliases: ['圆拱终点', '终点'] }], terminalNodeId: 'end' };
  return { ...payload, digest: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}

test('原地转身回身是中性反应，但不能借此走到门后、出门或贴近扩大接触视野', () => {
  for (const text of ['我转身望向背后。', '我回身看了一眼。', '我偏回身去数桥板。']) {
    assert.deepEqual(codes(text), [], text);
  }
  for (const text of ['我转身走到门后。', '我转身出了门。', '我回身绕到桥板背面。', '我转身后蹲下贴近门缝。']) {
    assert.ok(codes(text).some((code) => ['unauthorized_relocation', 'unchosen_posture_action'].includes(code)), text);
  }
});

test('宏观移动仍被已结算节点限制，终点之后不自动授权回走或进别区', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'traverse' },
    { journeyWindow: journeyWindowFixture() });
  assert.deepEqual(codes('我从入口走廊走到给定走道。', authority), []);
  assert.ok(codes('我走到未选的神庙区域。', authority).includes('unauthorized_relocation'));
  assert.ok(codes('我到达圆拱终点。随后我走到入口走廊。', authority).includes('unauthorized_relocation'));
  for (const text of ['我捡起走道上的纸片。', '我把手探进水里。', '我打开瓶盖。']) {
    assert.ok(codes(text, authority).length > 0, text);
  }
  const stale = journeyWindowFixture(); stale.positions[1].aliases.push('神庙区域');
  assert.throws(() => buildNarrativeActionAuthority({ authorized: true, actionKind: 'traverse' },
    { journeyWindow: stale }), { code: 'NARRATIVE_JOURNEY_AUTHORITY_INVALID' });
  assert.throws(() => buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' },
    { journeyWindow: journeyWindowFixture() }), { code: 'NARRATIVE_JOURNEY_AUTHORITY_INVALID' });
});

test('把字句的实际触摸不能躲过权限判断，愿望与摸清理解不算接触', () => {
  const authority = { actionKind: 'observe', canRelocate: false, activeItems: [], capabilityIds: [] };
  for (const text of ['我在原地没动，只把脚边摸了一下。', '我把瓷砖摸了摸。', '将池边碰了一下。', '手心贴在瓷砖上。', '手指抠紧白瓷砖的缝。', '把脚探出去半寸。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_contact_action'), text);
  }
  for (const text of ['我想把脚边摸一下。', '我把路线摸清了。', '光线把水面照亮。', '孩子把池边碰了一下。']) {
    assert.ok(!findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_contact_action'), text);
  }
});

test('方向补语、被动破坏结果和拍照不能偷渡进纯观察正文', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  for (const text of ['我退进阴影里。', '我挪进树后。', '枯枝很脆，断在我手里。', '拍一张照片发过去，画面清楚。', '我把插头按进插孔。', '我接上电源线。']) {
    assert.ok(findNarrativeActionViolations(text, authority).length, text);
  }
  for (const text of ['如果拍一张照片发过去，画面可能不同。', '影子退进墙角。', '我想要退进阴影里。']) {
    assert.deepEqual(findNarrativeActionViolations(text, authority), [], text);
  }
});

test('旧案例中的第三人称移动不变成玩家行动，但我照做仍拦截', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  assert.deepEqual(findNarrativeActionViolations('旧例里有人曾在楼梯底暗示自己正站在高处，竟真能沿墙行走。', authority), []);
  assert.ok(findNarrativeActionViolations('旧例里有人曾在楼梯底暗示自己正站在高处，我竟真能沿墙行走。', authority).length > 0);
});

test('复杂修饰语不能掩盖未授权的拿取、投掷或设备操作', () => {
  const authority = { actionKind: 'traverse', canRelocate: true, capabilityIds: [], activeItems: [] };
  for (const text of ['只隔着外套取出那台旧相机。', '我把一块碎石扔进海里。', '再按下开机键。', '我试过掰它的叶柄。']) {
    assert.ok(findNarrativeActionViolations(text, authority).length > 0, text);
  }
});

test('层级有设备停机规则不能凭空给玩家一台手持设备', () => {
  const authority = { actionKind: 'traverse', canRelocate: true, capabilityIds: [], activeItems: [], inventoryItems: ['杏仁水'], sceneObjects: [] };
  for (const sentence of ['手心的用电设备黑着。', '我望向手里的设备。']) {
    assert.ok(findNarrativeActionViolations(sentence, authority).some((issue) => issue.code === 'unowned_held_item'));
  }
  assert.deepEqual(findNarrativeActionViolations('手心的设备黑着。', { ...authority, inventoryItems: ['防水手电筒'] }), []);
});

test('移动回合也不得顺便触摸、启动设备或扔东西，不只约束观察回合', () => {
  const authority = { actionKind: 'traverse', canRelocate: true, capabilityIds: [], activeItems: [] };
  for (const text of ['我把手按在沙上。', '我启动设备。', '即便我往里丢石子，水面也未溅起波纹。']) {
    assert.ok(findNarrativeActionViolations(text, authority).length > 0, text);
  }
});

test('观察和移动不能取出或摆放已有库存，身体小动作不算摆放道具', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [], inventoryItems: ['杏仁水', '手电'] };
  for (const text of ['我取出旧笔记本。', '从背包里拿出手电筒。', '我把两瓶杏仁水并排放在门边。', '我又从包里抽出手电筒。']) {
    assert.ok(findNarrativeActionViolations(text, authority).length > 0, text);
  }
  assert.deepEqual(findNarrativeActionViolations('我把手贴在膝盖。', authority), []);
});

test('按照某人说法不是按压，其他人的示范移动不等于玩家移动', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  assert.deepEqual(findNarrativeActionViolations('按照流浪者的说法，再由另一人闭眼从桌上向前走。', authority), []);
  assert.ok(findNarrativeActionViolations('按照流浪者的说法，我从桌上向前走。', authority).length > 0);
  assert.ok(findNarrativeActionViolations('我按着桌面。', authority).length > 0);
});

test('夜风和雨水钻进来不等于玩家移动，随后我走进门仍须拒绝', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  assert.deepEqual(findNarrativeActionViolations('玻璃门开了又合，夜风钻进来。冷风钻进门缝，雨水流进来。', authority), []);
  assert.ok(findNarrativeActionViolations('夜风钻进来，我走进门。', authority)
    .some(({ code }) => code === 'unauthorized_relocation'));
});

test('观察不授权敲击、拨弄设备或绕到侧面；已选操作不误拦', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [], sceneObjects: ['收银机', '控制台'] };
  for (const text of ['我用指节敲了敲收银机。', '我试过伸手拨弄它。', '抬手拍打控制台。', '我把扫描器翻到背面。']) {
    assert.ok(findNarrativeActionViolations(text, authority).some(({ code }) => code === 'unchosen_device_operation'));
  }
  assert.ok(findNarrativeActionViolations('于是又绕到侧面。', authority).some(({ code }) => code === 'unauthorized_relocation'));
  assert.equal(findNarrativeActionViolations('我用指节敲了敲收银机。', { ...authority, actionKind: 'operate' }).length, 0);
  assert.equal(findNarrativeActionViolations('我没有敲击收银机。', authority).length, 0);
});

test('观察回合不能用“须贴着边缘”把姿态变化写成观察条件', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  assert.ok(findNarrativeActionViolations('我须贴着桥面边缘才看得清下方。', authority)
    .some(({ code }) => code === 'unchosen_posture_action'));
});

test('想穿过和已穿过必须分开，人物愿望不冒充已发生位移', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  assert.equal(findNarrativeActionViolations('我只盼能尽快穿过这片区域。', authority).length, 0);
  assert.equal(findNarrativeActionViolations('我希望走到走廊尽头。', authority).length, 0);
  assert.ok(findNarrativeActionViolations('我穿过这片区域，走到走廊尽头。', authority)
    .some(({ code }) => code === 'unauthorized_relocation'));
});

test('非移动回合识别缓步走、沿路行走和逐渐靠近等叙事化位移', () => {
  const authority = { actionKind: 'search', canRelocate: false, capabilityIds: [], activeItems: [] };
  for (const narrative of ['我缓步走在桥上。', '我沿着步道行走。', '越是靠近尽头，云越浓。']) {
    assert.ok(findNarrativeActionViolations(narrative, authority)
      .some(({ code }) => code === 'unauthorized_relocation'));
  }
});

test('步入场景、仍在行走和每次落步都是已发生位移', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  for (const narrative of ['我步入这片纯白地界。', '声音提醒我仍在行走。', '我能听见自己的每一次落步。']) {
    assert.ok(findNarrativeActionViolations(narrative, authority)
      .some(({ code }) => code === 'unauthorized_relocation'), narrative);
  }
});

test('观察稿用顺着与依据掩饰向前推进仍属于位移', () => {
  const authority = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [] };
  for (const narrative of ['我顺着平滑相连的过渡向前。', '我依据水面波纹与瓷砖走向推进。']) {
    assert.ok(findNarrativeActionViolations(narrative, authority)
      .some(({ code }) => code === 'unauthorized_relocation'), narrative);
  }
});

test('观察稿沿目标边缘站定仍是一次未授权位移', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' });
  const issues = findNarrativeActionViolations('我沿着水池边缘站定，抬眼看白瓷墙。', authority);
  assert.ok(issues.some((issue) => issue.code === 'unauthorized_relocation'));
});

test('观察稿不能用贴着墙走绕过移动权限', () => {
  const violations = findNarrativeActionViolations('我贴着墙走，白瓷反光一直跟在身侧。', observe);
  assert.ok(violations.some(({ code }) => code === 'unauthorized_relocation'));
});

test('中文持续体和步态重叠也是位移，不必等出现目的地才拦观察越权', () => {
  for (const value of ['只半步半步挪着脚。', '一步一步迈着步子。', '走着走着，白墙渐渐远了。',
    '我拖着双脚前行。', '我仍走着，目光落到暗处。']) {
    assert.ok(codes(value).includes('unauthorized_relocation'), value);
    assert.ok(!codes(value, { ...observe, canRelocate: true }).includes('unauthorized_relocation'), value);
  }
  for (const value of ['我想要半步半步挪着脚。', '如果一步一步往前迈，就会进入暗处。',
    '我不敢拖着脚往前走。', '光线慢慢挪动，影子仍在墙上。', '我原地转身，眼前的水还是蓝的。',
    '我看见居民走着走着就转身离开。']) {
    assert.ok(!codes(value).includes('unauthorized_relocation'), value);
  }
});
import { buildNarrativeActionAuthority, findNarrativeActionViolations } from './action-authority.js';
import { buildSceneCardFromContext, buildLLMPromptFromSceneCard } from '../adapters/scene-card-adapter.js';
import { deterministicallyRepairScene } from './scene-generator.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const observe = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe', capabilityIds: [] });
const codes = (text, authority = observe) => findNarrativeActionViolations(text, authority).map((issue) => issue.code);

test('文学实测金标：收银员持有不冒充玩家库存，省略主语的跨区域移动仍检查', () => {
  const authority = { ...observe, inventoryItems: [], sceneObjects: ['手持扫描器'] };
  for (const text of ['当视线扫过，持在收银员手中的扫描器闪过微光。', '收银员手里的扫描器亮着。', '我看见居民走到广场边缘。']) {
    assert.deepEqual(codes(text, authority), [], text);
  }
  for (const text of ['沿巷道挪出十几步。', '走到广场边缘。', '顺墙边快步靠近神庙基座。', '拨开门帘探头进去。', '走到大厅角落。', '我走近两步看清了。']) {
    assert.ok(codes(text).includes('unauthorized_relocation'), text);
    assert.deepEqual(codes(text, { ...observe, canRelocate: true }), [], text);
  }
  assert.ok(codes('我手里的扫描器闪过微光。', authority).includes('unowned_held_item'));
  assert.deepEqual(codes('目光移向广场。走到广场边缘的居民停下了。'), []);
});

test('尚可退回是行动余地，不是已经移动；实际退回仍拒绝', () => {
  assert.deepEqual(codes('这个距离让我随时能退回门厅。'), []);
  assert.deepEqual(codes('到这里，正好能随时退回去。'), []);
  assert.deepEqual(codes('可以随时退回门厅，但我径直走进另一间房。'), ['unauthorized_relocation']);
  assert.deepEqual(codes('我退回门厅。'), ['unauthorized_relocation']);
  assert.deepEqual(codes('沿着同一思路，贴着走廊一侧慢慢推进，直到脚跟触到洗手台底座的硬棱。')
    .filter(code => code === 'unauthorized_relocation'), ['unauthorized_relocation']);
});

test('不退回原位是否定的未发生动作，不误判成实际位移', () => {
  const authority = { canRelocate: false, capabilityIds: [], activeItems: [], actionKind: 'observe' };
  assert.equal(findNarrativeActionViolations('我不退回原位。', authority).some((issue) => issue.code === 'unauthorized_relocation'), false);
  assert.ok(findNarrativeActionViolations('我退回原位。', authority).some((issue) => issue.code === 'unauthorized_relocation'));
});

test('取出物品的授权只覆盖本件库存，不附带现场操作权', () => {
  const authority = buildNarrativeActionAuthority({
    authorized: true, actionKind: 'retrieve', capabilityIds: ['retrieve-item'],
    resolvedItems: { 'retrieve-item': '手电筒' },
  }, { inventory: ['手电筒'], sceneObjects: ['手持扫描器'] });
  assert.deepEqual(codes('我拿起手电筒。', authority), []);
  assert.ok(codes('我拿起手持扫描器。', authority).includes('unchosen_pickup_action'));
  assert.ok(codes('我按下开关。', authority).includes('unchosen_device_operation'));
});

test('真实失败稿：持有铅笔不授权写字；前一句否定不掩盖后续移动', () => {
  assert.deepEqual(codes('靠在货架边，把背包放下，摸出短铅笔在旧笔记本上划了一道，笔尖划过纸面，留下浅浅的痕迹。'), ['unchosen_posture_action', 'unchosen_tool_action']);
  assert.deepEqual(codes('没有去拿它，只是把视线收回，沿着过道慢慢走回原处，背包里的旧笔记本随着步伐轻轻撞着背。'), ['unauthorized_relocation']);
});

test('同类动作无论是否省略我，都检查授权；不局限层级和纸片名词', () => {
  for (const prefix of ['我', '']) {
    assert.deepEqual(codes(`${prefix}用炭条在墙上画下箭头。`), ['unchosen_tool_action']);
    assert.deepEqual(codes(`${prefix}穿过房门，走到走廊尽头。`), ['unauthorized_relocation']);
  }
});

test('否定、计划、记忆、既存痕迹和他人移动不冒充玩家行动', () => {
  for (const text of [
    '我没有走进房间，只在门外停下。',
    '如果穿过房门，走到走廊尽头，就很难退回来。',
    '我准备穿过房门，走到走廊尽头。',
    '我曾经走进房间。',
    '墙上写着一行旧字，纸面有一道划痕。',
    '我在心里记下门的位置。',
    '我把目光投向拐角，视线穿过房门。',
    '我只把目光沿着通道一路推过去，穿过房门的光柱落在瓷砖上。',
    '她走进房间。怪物穿过房门。',
    '我看见她走进房间。穿过房门的怪物停了下来。',
  ]) {
    assert.deepEqual(codes(text), [], text);
  }
  assert.deepEqual(codes('我没有走进房间，但退回原处。'), ['unauthorized_relocation']);
  assert.deepEqual(codes('进入房间。'), ['unauthorized_relocation']);
  // A completed step changes position even when described as a small posture adjustment.
  assert.deepEqual(codes('我退后半步，看着货架。'), ['unauthorized_relocation']);
  assert.deepEqual(codes('我后退三步，离开货架。'), ['unauthorized_relocation']);
});

test('空间被柱子划出界限是视觉关系，不误判成玩家拿工具刻划', () => {
  assert.deepEqual(codes('相连走道被这些柱子划出了明朗的界限。'), []);
  assert.deepEqual(codes('我在墙上划出一条标记。'), ['unchosen_tool_action']);
});

test('退到水边和手掌向下按住瓷面仍是未授权移动与接触', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' });
  assert.deepEqual(codes('我退到水边，手掌向下按着瓷面。', authority), [
    'unauthorized_relocation', 'unchosen_contact_action',
  ]);
});

test('观察回合不能把手贴上池壁，也不能从蹲姿站起', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' });
  assert.deepEqual(codes('我把手贴在池壁上。随后我站起身向左侧偏头。', authority), [
    'unchosen_contact_action', 'unchosen_posture_action',
  ]);
});

test('已结算的写字与移动可以叙述；失败动作不能被写成成功', () => {
  const mark = buildNarrativeActionAuthority({ authorized: true, actionKind: 'mark', capabilityIds: ['write-or-mark'], resolvedItems: { 'write-or-mark': '铅笔' } });
  assert.deepEqual(codes('我在笔记本上写下箭头。', mark), []);
  assert.deepEqual(mark.activeItems, ['铅笔']);
  const move = buildNarrativeActionAuthority({ authorized: true, actionKind: 'traverse' });
  assert.deepEqual(codes('我走到走廊尽头。', move), []);
  const failed = buildNarrativeActionAuthority({ authorized: false, actionKind: 'mark', capabilityIds: ['write-or-mark'] });
  assert.deepEqual(codes('我在笔记本上写下箭头。', failed), ['unchosen_tool_action']);
});

test('真实生成稿不能擅自拿饮料演示补货，但允许已结算拾取', () => {
  const sample = '我拿起货架上的饮料，冰凉的触感刚漫过指尖，货架上刚空的位置便瞬间补满。';
  assert.deepEqual(codes(sample), ['unchosen_pickup_action']);
  assert.deepEqual(codes(sample, buildNarrativeActionAuthority({ authorized: true, actionKind: 'pickup', capabilityIds: ['pickup-item'] })), []);
  assert.deepEqual(codes('我没有拿起饮料。扫描器静静放在柜台上。'), []);
});

test('真实失败稿：观察设备不能自行摘取并操作；查看功能不等于使用功能', () => {
  assert.ok(codes('我伸手把它摘下，握在手里。').includes('unchosen_pickup_action'));
  assert.ok(codes('我重新拿起扫描器。').includes('unchosen_pickup_action'));
  for (const text of ['我试着把扫描口对准货架。', '我伸手按了几个键。', '我又扫向收银机。', '只是将扫描器对准商品。']) {
    assert.ok(codes(text).includes('unchosen_device_operation'), text);
  }
  assert.deepEqual(codes('扫描器的按键就在台面上。我没有按下开关。'), []);
  assert.deepEqual(codes('我按下开关。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'operate' })), []);
});

test('纯视觉观察不能偷偷改成敲击、抚摸或摩擦现场物体', () => {
  for (const text of ['我用指节轻扣木柱。', '我沿绳面抚去。', '我伸手摸了摸墙面。', '掌心按压铁环。', '我抬手试了下间距。', '指尖虚虚搭着木栏。']) {
    assert.ok(codes(text).includes('unchosen_contact_action'), text);
  }
  assert.deepEqual(codes('我没有触碰木柱，只用目光看。'), []);
  assert.deepEqual(codes('我用指节轻扣木柱。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'touch', capabilityIds: ['touch-object'] })), []);
});

test('保持不动不是触摸，但移到另一个观察位置属于实际位移', () => {
  assert.deepEqual(codes('我按住不动，只把视线投向远处。'), []);
  assert.ok(codes('我移到能看清水池的地方。').includes('unauthorized_relocation'));
  assert.ok(codes('我从白瓷砖上退开。').includes('unauthorized_relocation'));
  assert.ok(codes('我贸然走了上去。').includes('unauthorized_relocation'));
});

test('纯视觉观察不能靠蹲下贴近扩大视野，也不能用收手倒推一次未写出的触碰', () => {
  for (const text of ['我蹲下看那枚铁环。', '我贴着边缘看桥面。', '俯身贴近门缝看了一阵。', '贴近这些空间时，我看清了转角。']) {
    assert.ok(codes(text).includes('unchosen_posture_action'), text);
  }
  assert.ok(codes('我回身绕到桥板背面。').includes('unauthorized_relocation'));
  // These old expectations inferred a touch that was never written. Neutral
  // gestures belong to prose editing, not to invented game-state events.
  assert.deepEqual(codes('我把手收回，仍站在桥边。'), []);
  assert.deepEqual(codes('指尖悬在水面边缘。'), []);
  assert.ok(codes('指尖碰到水面后，我把手收回。').includes('unchosen_contact_action'));
  assert.deepEqual(codes('我低头看那枚铁环。'), []);
  assert.deepEqual(codes('我把视线收回。'), []);
  assert.ok(codes('我一踏上桥面便觉得它比预估的更窄。').includes('unauthorized_relocation'));
  assert.ok(codes('木板踩上去很稳当。').includes('unauthorized_relocation'));
});

test('环境名词的关系修饰不是玩家贴近，实际靠近已知物体仍改变位置', () => {
  assert.deepEqual(codes('贴着墙面的缝隙里同样洁净。'), []);
  assert.ok(codes('我贴着墙面看门缝。').includes('unchosen_posture_action'));
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' }, { sceneObjects: ['洗手台'] });
  assert.ok(codes('我靠近洗手台。', authority).includes('unauthorized_relocation'));
  assert.deepEqual(codes('我在心里觉得自己更靠近答案。', authority), []);
});

test('观察回合不能顺手推门开柜，愿望、回忆与已选择操作不误拦', () => {
  for (const text of ['推开离我最近的门，房间四壁都是砖墙。', '我拉开柜门。', '我顺手打开了瓶盖。']) {
    assert.ok(codes(text).includes('unchosen_device_operation'), text);
  }
  assert.deepEqual(codes('我想要推开那扇门。'), []);
  assert.deepEqual(codes('我想起家里的柜子。那时我打开柜门，取出杯子。'), []);
  assert.deepEqual(codes('我推开门。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'interact' })), []);
});

test('搜索不能偷换成拆墙、转动水阀或洗浴，实际测试坏稿被重新拦住', () => {
  const search = buildNarrativeActionAuthority({ authorized: true, actionKind: 'search' });
  for (const text of ['甚至我还试着去卸下半片看似松动的墙板。', '扳手松了半圈，水就应声而出。',
    '我拧开水龙头。', '我洗了澡。', '我顺手清洗了衣物。']) {
    assert.ok(codes(text, search).includes('unchosen_device_operation'), text);
  }
  for (const text of ['我没有拧开水龙头。', '我想要洗澡。', '我记得在家里我拧开水龙头。', '水龙头自行打开了。']) {
    assert.deepEqual(codes(text, search), [], text);
  }
  assert.deepEqual(codes('我拧开水龙头。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'operate' })), []);
});

test('省略我而用笔尖声响倒推书写也检查，否定及已授权标记保留', () => {
  const search = buildNarrativeActionAuthority({ authorized: true, actionKind: 'search' });
  assert.ok(codes('笔尖划过纸面的声音很轻。', search).includes('unchosen_tool_action'));
  assert.deepEqual(codes('笔尖没有划过纸面。', search), []);
  assert.deepEqual(codes('笔尖划过纸面。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'mark', capabilityIds: ['write-or-mark'] })), []);
});

test('搜索可轻触来源中已有物件，不偷换为纯观察，也不授权陌生物件或功能操作', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'search' }, { inventory: [], sceneObjects: ['瓷砖', '洗手台'] });
  assert.deepEqual(codes('我伸手摸了摸洗手台。', authority), []);
  assert.deepEqual(codes('掌心贴在瓷砖上。', authority), []);
  assert.ok(codes('我伸手摸了摸暗门。', authority).includes('unchosen_contact_action'));
  assert.ok(codes('我按下洗手台旁的开关。', authority).includes('unchosen_device_operation'));
  assert.ok(codes('我在纸上写下洗手台的位置。', authority).includes('unchosen_tool_action'));
  const observe = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' }, { inventory: [], sceneObjects: ['瓷砖'] });
  assert.ok(codes('掌心贴在瓷砖上。', observe).includes('unchosen_contact_action'));
});

test('失败的试验也是动作，省略主语或陌生目的地不绕过动作结算', () => {
  for (const text of ['试着找了块石头往海面抛。', '我试图拉拽它的树干，却没有成功。']) {
    assert.ok(codes(text).some((code) => /unchosen_(?:tool|contact)_action/u.test(code)), text);
  }
  for (const text of ['走向岛心唯一的植物。', '走近却见叶子很厚。', '绕着半圆岛小心走了一段。', '我走向一座陌生的悬浮拱门。']) {
    assert.ok(codes(text).includes('unauthorized_relocation'), text);
  }
  assert.deepEqual(codes('我想要拉拽树干。假如往海面抛石头，会怎样呢？'), []);
  assert.deepEqual(codes('我走向一座陌生的悬浮拱门。', buildNarrativeActionAuthority({ authorized: true, actionKind: 'approach' })), []);
});

test('限定名词的影子保持其主语，真正的拨沙拨水与用手按树仍拒绝', () => {
  assert.deepEqual(codes('海风拂过来，棕榈的影子慢慢偏移，贴在沙面上不动声色。'), []);
  assert.deepEqual(codes('台灯的光斑铺在地上，贴在墙脚不动。'), []);
  for (const text of ['我试着伸手拨了拨脚边那堆沙。', '我又伸手拨了两下水面。', '手刚碰上去，它就不动了。', '我双手按住树干。']) {
    assert.ok(codes(text).includes('unchosen_contact_action'), text);
  }
});

test('修饰语不改变动作权限，错误定位仍保留原句而非归一化后的片段', () => {
  const actual = '我下意识伸手往旁边一摸';
  const issues = findNarrativeActionViolations(`${actual}，手穿过了玻璃。`, buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' }));
  assert.ok(issues.some(({ code, details }) => code === 'unchosen_contact_action' && details.includes(actual)));
  assert.ok(codes('我沿着边缘绕了几步。').includes('unauthorized_relocation'));
  assert.ok(codes('我凑到残缺处张望。').includes('unauthorized_relocation'));
});

test('没有写出拿取动作也不能把台面物件写成手中持有，已持有物保持连续', () => {
  const authority = buildNarrativeActionAuthority({ authorized: true, actionKind: 'observe' }, { inventory: [], sceneObjects: ['手持扫描器'] });
  assert.ok(codes('手里的扫描器成了唯一的依仗。', authority).includes('unowned_held_item'));
  assert.ok(codes('以及我手里这台扫描器能判读的规则。', authority).includes('unowned_held_item'));
  assert.ok(codes('我手中那把扫描器仍在沉默。', authority).includes('unowned_held_item'));
  assert.deepEqual(codes('手里的扫描器成了唯一的依仗。', { ...authority, inventoryItems: ['手持扫描器'] }), []);
  assert.deepEqual(codes('扫描器静静躺在台面。', authority), []);
  const issues = findNarrativeActionViolations('手里的扫描器成了依仗。\n\n手里的手持扫描器还在沉默。', authority);
  assert.equal(issues.find((issue) => issue.code === 'unowned_held_item').details.length, 2);
});

test('模型不再收到无关库存诱因，但服务器仍保留库存与选择', () => {
  const level = { slug: 'level-test', summary: ['白色走廊的铁门下方传来冷风。'], blocks: [], entities: [] };
  const card = buildSceneCardFromContext({ level, actionText: '观察铁门', context: { inventory: ['铅笔', '旧笔记本'], isContinuation: true, previousStateDelta: { health: '已有冻伤尚未恢复' } }, turnContract: {} });
  const prompt = buildLLMPromptFromSceneCard(card, level);
  assert.deepEqual(card.narrativeActionAuthority.activeItems, []);
  assert.doesNotMatch(prompt, /本轮使用物品|库存/u);
  assert.doesNotMatch(prompt, /库存：.*铅笔|旧笔记本/u);
  assert.match(card.protagonist.inventory, /铅笔/u);
  assert.match(prompt, /已有冻伤尚未恢复/u);
  const repaired = deterministicallyRepairScene({ narrative: '我在笔记本上写下箭头。', situation: '' }, card);
  const result = validateSimplifiedSceneQuality(repaired, { sceneCard: card });
  assert.ok(result.errors.some((issue) => issue.code === 'unchosen_tool_action'));
});

test('搜索、移动、等待同样只暴露本轮涉及物品，不再用全部背包内容填充小说', () => {
  const level = { slug: 'level-global-inventory-scope', summary: ['这里是一间房间，墙壁铺着白色瓷砖。'], blocks: [] };
  for (const actionText of ['找食物', '搜索房间', '穿过房间', '等待']) {
    const card = buildSceneCardFromContext({ level, actionText, context: { inventory: ['旧笔记本', '短铅笔', '杏仁水'] } });
    const prompt = buildLLMPromptFromSceneCard(card, level);
    assert.doesNotMatch(prompt, /旧笔记本|短铅笔|杏仁水/u, actionText);
    assert.deepEqual(card.narrativeActionAuthority.inventoryItems, ['旧笔记本', '短铅笔', '杏仁水']);
  }
  const drink = buildSceneCardFromContext({ level, actionText: '喝杏仁水', context: { inventory: ['旧笔记本', '短铅笔', '杏仁水'] } });
  const prompt = buildLLMPromptFromSceneCard(drink, level);
  assert.match(prompt, /杏仁水/u); assert.doesNotMatch(prompt, /旧笔记本|短铅笔/u);
});

test('现场选材不按网页前六句截断，具体设备不被抽象规则挤掉', () => {
  const level = { slug: 'level-fixture', summary: [
    '这里是一家面积很大的商店。所有商品表面都有条形码。',
    '最为重要的是，这里有一套流浪者被要求遵守的规则。',
    '虽然要求结算，但商品全部免费。商品会在原位置自动补满。',
    '房间之间有四个截然不同的区域。',
  ], blocks: ['入口门厅内包含一台自动售货机、一台收银机和一台手持扫描器。'] };
  const card = buildSceneCardFromContext({ level, actionText: '观察商店', context: {}, turnContract: {} });
  assert.match(card.levelFacts.allowedFacts.join(''), /自动售货机/u);
  assert.doesNotMatch(card.levelFacts.allowedFacts.join(''), /有一套.*遵守的规则/u);
  assert.ok(card.levelFacts.allowedFacts.length <= 6);
  assert.match(card.levelFacts.documentedObjects.join(' '), /自动售货机/u);
  assert.ok(card.choiceSeeds.some((choice) => /自动售货机|收银机|扫描器/u.test(choice.label)));
});
