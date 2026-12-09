import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { findNarrativeActionViolations } from './action-authority.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';

const observe = { actionKind: 'observe', canRelocate: false, capabilityIds: [], activeItems: [],
  inventoryItems: [], sceneObjects: ['墙面', '瓷砖', '洗手台', '房间'] };
const contacts = (body, authority = observe) => findNarrativeActionViolations(body, authority)
  .filter(({ code }) => code === 'unchosen_contact_action').flatMap(({ details }) => details);

test('真实新稿的四种接触都进入动作门，读取不修改关闭操作或原卡', () => {
  const directory = new URL('../../artifacts/gameplay-validation/focused-illustrated-v42-20261030/', import.meta.url);
  const cardPath = new URL('001-scene_card.json', directory), draftPath = new URL('004-model_response.json', directory);
  const cardBytes = readFileSync(cardPath), draftBytes = readFileSync(draftPath);
  const card = JSON.parse(cardBytes).sceneCard, narrative = JSON.parse(draftBytes).response;
  const details = contacts(narrative, card.narrativeActionAuthority);
  for (const fragment of ['材质冷硬到指尖刚碰上去', '我试着往上面按了按', '伸手拂过', '指腹划过去只留下一道']) {
    assert.ok(details.some(detail => detail.includes(fragment)), fragment);
  }
  for (const [filename, original] of [[cardPath, cardBytes], [draftPath, draftBytes]]) {
    assert.equal(crypto.createHash('sha256').update(readFileSync(filename)).digest('hex'),
      crypto.createHash('sha256').update(original).digest('hex'));
  }
});

test('嵌入句中的手部接触保留实际主语与原句，不把比喻或预测判为发生', () => {
  for (const text of ['墙面是瓷砖，材质冷硬到指尖刚碰上去，凉意便传来。',
    '墙面是瓷砖，材质冰凉得我的指腹刚触到它便缩了回来。']) {
    assert.ok(contacts(text).length, text);
  }
  for (const text of ['墙面是瓷砖，摸上去也许会发涩。',
    '墙面看着冷硬，让我想象指尖碰上去会怎样。',
    '墙面是瓷砖，材质也许冷硬到指尖刚碰上去便会发疼。',
    '墙面是瓷砖，材质像手掌抚过旧纸。',
    '墙面是瓷砖，我没有把指尖碰上去。',
    '那人的指尖刚碰上墙面，随后轻轻划过去。']) assert.deepEqual(contacts(text), [], text);
});

test('省宾语接触不跨句借走他人的手，明确回到我才恢复玩家动作判定', () => {
  for (const text of ['墙面前的店员伸手拂过。随后往上面按了按。',
    '我看见店员靠在墙面上。随后往上面按了按。',
    '他检查墙面。指腹划过去只留下一道浅痕。']) assert.deepEqual(contacts(text), [], text);
  assert.ok(contacts('墙面前的店员停住了。随后我试着往上面按了按。').length);
});

test('方向补语、重叠按动和划过留痕不漏掉已知物件接触', () => {
  for (const text of ['墙面全铺着瓷砖，我试着往上面按了按。',
    '墙面全铺着瓷砖，我朝那上面轻轻按了一下。',
    '瓷砖表面覆着水雾，指腹划过去只留下一道浅痕。',
    '墙面全铺着瓷砖。伸手拂过，水雾在我指尖散开。']) assert.ok(contacts(text).length, text);
});

test('省略宾语只沿用同段明确的对象，不跨段猜指代或把自己的身体当墙', () => {
  for (const text of ['我试着往上面按了按。', '伸手拂过。',
    '墙面铺着瓷砖。\n\n伸手拂过。',
    '我揉了揉自己的额头，随后往上面按了按。',
    '墙面全铺着瓷砖，我按了按自己的膝盖，随后往上面按了按。']) assert.deepEqual(contacts(text), [], text);
});

test('明确当前宾语优先于旧墙面，空气或自身手背不能被旧场景名词偷换', () => {
  for (const text of ['墙面铺着瓷砖，我伸手拂过空气。',
    '墙面铺着瓷砖，我用指腹划过自己的手背。',
    '墙面铺着瓷砖，我伸手拂过自己的额头。']) assert.deepEqual(contacts(text), [], text);
  assert.ok(contacts('墙面铺着瓷砖，我伸手拂过墙面。').length);
});

test('手背作接触主语不是自身目标，不抑制实际已知表面接触', () => {
  for (const text of ['墙面铺着瓷砖，材质冷硬到手背刚碰上去。',
    '墙面铺着瓷砖，我用手背往上面按了按。']) assert.ok(contacts(text).length, text);
  assert.deepEqual(contacts('墙面铺着瓷砖，我用指腹划过自己的手背。'), []);
});

test('否定、意图、往事与自身中性小动作不因新增接触句法而被拒绝', () => {
  for (const text of ['墙面铺着瓷砖，我没有往上面按了按。',
    '墙面铺着瓷砖，我想往上面按了按，但没有这样做。',
    '切入前，我在家里摸过瓷砖，随后伸手拂过墙面。',
    '我伸手拂过自己的额头。', '我用指腹划过自己的手背。',
    '墙面上，光线拂过瓷砖，随后划过去。', '墙面前的店员伸手拂过，随后往上面按了按。']) {
    assert.deepEqual(contacts(text), [], text);
  }
});

test('已授权的触摸与已知对象搜索可沿用明确指代，取物不扩成触摸现场许可', () => {
  const body = '墙面铺着瓷砖，我试着往上面按了按。伸手拂过，指腹划过去只留下一道浅痕。';
  assert.deepEqual(contacts(body, { ...observe, capabilityIds: ['touch-object'] }), []);
  assert.deepEqual(contacts(body, { ...observe, actionKind: 'search', canRelocate: true }), []);
  assert.deepEqual(contacts('墙面全铺着瓷砖。\n\n伸手拂过。', { ...observe, actionKind: 'search', canRelocate: true }), []);
  assert.deepEqual(findNarrativeActionViolations('我从口袋里取出手电筒。', {
    ...observe, actionKind: 'retrieve', capabilityIds: ['retrieve-item'], activeItems: ['手电筒'], inventoryItems: ['手电筒'],
  }), []);
  assert.ok(contacts(body, { ...observe, actionKind: 'retrieve', capabilityIds: ['retrieve-item'],
    activeItems: ['手电筒'], inventoryItems: ['手电筒'] }).length);
});

test('v54 真实首稿及修订稿均逐字定位漏检的物体触碰，而非扶自己的胸口', () => {
  const directory = new URL('../../artifacts/gameplay-validation/stable-illustrated-v54-20261112/', import.meta.url);
  const protectedBytes = ['001-scene_card.json', '005-draft_inspection.json', '011-repair_inspection.json', 'operation-ledger.json', 'result.json']
    .map(name => [new URL(name, directory), readFileSync(new URL(name, directory))]);
  const [, cardBytes] = protectedBytes[0];
  const card = JSON.parse(cardBytes).sceneCard;
  const physicalContact = '指尖下意识抠了下身侧石砖上嵌着的贝壳';
  for (const [, bytes] of protectedBytes.slice(1, 3)) {
    const { narrative, quality } = JSON.parse(bytes);
    assert.ok(narrative.includes(physicalContact));
    assert.ok(!quality.errors.some(({ code, details }) => code === 'unchosen_contact_action'
      && details.includes(physicalContact)), '原始诊断仍保留当时漏检');
    assert.deepEqual(contacts(narrative, card.narrativeActionAuthority), [physicalContact]);
    const replay = validateSimplifiedSceneQuality({ narrative }, { sceneCard: card, actionText: card.action });
    assert.equal(replay.valid, false);
    assert.deepEqual(replay.errors.find(({ code }) => code === 'unchosen_contact_action')?.details, [physicalContact]);
  }
  for (const [file, bytes] of protectedBytes) assert.deepEqual(readFileSync(file), bytes);
});

test('抠按撬按语法施事、对象与体标定位，不靠层级或特定道具名', () => {
  for (const clause of ['指甲下意识抠了下木板', '抠了两下瓷砖缝', '我用指尖再按了一下墙面',
    '手指刚刚轻轻按住门框', '掌心忽地按在墙上', '把缝里的木片轻轻抠了一下',
    '把墙上按键旁的瓷砖按了一下', '我把指甲按在门框上']) {
    assert.deepEqual(contacts(clause + '。'), [clause], clause);
  }
  for (const before of ['风掠过来，', '我没挪步便', '我扶着胸口缓了缓起伏的呼吸随后']) {
    const actual = '指尖下意识抠了下砖缝';
    assert.deepEqual(contacts(before + actual + '。'), [actual], before);
  }
  for (const clause of ['我已经抠了一下木板随后才不敢继续', '指尖按着瓷砖的边缘才知道可能会裂',
    '我并非没有抠墙', '我试着抠墙']) assert.deepEqual(contacts(clause + '。'), [clause], clause);
});

test('按抠撬的否定、想象、他人、往事和自身动作不误报，前后不同动作仍分开', () => {
  for (const text of ['我没抠木板，只看。', '我的指尖并未按下开关。', '我想抠一下木板。',
    '指尖按上去也许会发疼。', '按一下瓷砖会怎样？', '按下按钮会亮吗？',
    '我想象手按在墙上，指尖下意识抠了一下砖。', '如果指尖按下按钮，应该会亮。',
    '我想起切入前，我抠过办公桌上的胶带。', '他走到门边，指尖下意识抠了下木框。',
    '墙边的游客站住。指甲正按着墙。', '我看见一名店员。指尖已经按住墙面。',
    '我说：“指尖按一下瓷砖。”', '我扶着胸口缓了缓起伏的呼吸。', '我的手按住不动。',
    '我把掌心按住自己的胸口喘了口气。', '抠字眼。', '撬棍搁在台面上。']) {
    assert.deepEqual(findNarrativeActionViolations(text, observe), [], text);
  }
  for (const [before, actual] of [
    ['他把手收回去。', '我的指尖刚按了下墙面'],
    ['我想象指尖碰到木框，但', '我已抠了下门框'],
    ['我扶着胸口缓了缓呼吸，', '又按在墙上'],
    ['', '我按在胸口的金属环上'],
  ]) assert.deepEqual(contacts(before + actual + '。'), [actual], before + actual);
});

test('搜索仅轻触有据的实际对象；新句式不将拆撬或按按钮混入触摸权限', () => {
  const search = { ...observe, actionKind: 'search', canRelocate: true, sceneObjects: ['瓷砖', '墙面', '按钮'] };
  assert.deepEqual(contacts('我用指尖刚按了下瓷砖。', search), []);
  assert.ok(contacts('指尖抠了下瓷砖旁的陌生暗扣。', search).length);
  for (const clause of ['指尖下意识撬了下瓷砖', '把瓷砖撬开', '指尖下意识抠下瓷砖',
    '指尖下意识按了一下按钮', '把墙上的按钮按了一下']) {
    for (const authority of [search, { ...search, actionKind: 'touch', capabilityIds: ['touch-object'] }]) {
      const issues = findNarrativeActionViolations(clause + '。', authority);
      assert.ok(issues.some(({ code, details }) => code === 'unchosen_device_operation' && details.includes(clause)), clause);
    }
  }
  assert.deepEqual(findNarrativeActionViolations('把瓷砖撬开。', { ...search, actionKind: 'operate', capabilityIds: ['cut-or-pry'] }), []);
});
