import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs } from '../backrooms.js';
import { extractLoreSource } from '../lore-source.js';
import { createInitialSourceScope, settledSourceScope, validateSourceScope } from '../source-turn-scope.js';

const legacy = { slug: 'level-background-fixture', label: 'Background fixture',
  summary: ['房间的墙面和地板均铺着白色瓷砖。', '浴室的墙面和地板均铺着蓝色瓷砖。'],
  blocks: [], gallery: [] };
const present = '我站在房间中央。白色瓷砖映着均匀的白光。';
const drawEvidence = (specs) => specs.map(({ prompt, visualSpec }) =>
  [prompt, visualSpec.evidenceText, visualSpec.semanticContract.colors.join('、')].join('\n')).join('\n');

for (const [name, nonCurrent] of [
  ['真实往事', '我记得过去公司的浴室，那里总有洗衣粉气味。'],
  ['类比', '这里让人想起浴室，但空气没有洗衣粉气味。'],
  ['假设', '如果我进入浴室，或许能洗去衣服上的污迹。'],
  ['下一步计划', '下一步我准备去浴室看看。'],
  ['否定当前位置', '这里不是浴室，我也没有站在浴室里。'],
  ['其他位置转述', '资料说浴室在走廊尽头。'],
  ['可见但尚未进入', '我看到浴室就在走廊另一端。'],
  ['门外', '我站在浴室门外，仍能看见白色墙面。'],
]) test(`无结构化范围：${name}的浴室不把蓝瓷砖提升为当前背景`, () => {
  const context = { narrative: `${present}\n\n${nonCurrent}` };
  const before = JSON.stringify({ legacy, context });
  for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
    const specs = build(legacy, context);
    assert.equal(specs.length, 3);
    assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖|主色：[^。]*蓝/u);
    assert.match(drawEvidence(specs), /白色瓷砖/u);
  }
  assert.equal(JSON.stringify({ legacy, context }), before);
});

for (const narrative of ['我站在浴室里面。灯光均匀。', '这里是一间浴室。灯光均匀。', '你仍在浴室中央。灯光均匀。',
  '这是一间浴室。灯光均匀。', '浴室里有洗手台，灯光均匀。']) {
  test(`无结构化范围仍保留有源的明确当前所在房间：${narrative}`, () => {
    const specs = buildStableGeneratedPromptSpecs(legacy, { narrative });
    assert.equal(specs.length, 3);
    assert.match(drawEvidence(specs), /浴室的墙面和地板均铺着蓝色瓷砖/u);
    assert.doesNotMatch(drawEvidence(specs), /房间的墙面和地板均铺着白色瓷砖/u);
  });
}

function scopedLevel() {
  return { ...legacy, loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1>'
    + '<h2>房间</h2><p>房间是进入层级后最先到达的地方。房间的墙面和地板均铺着白色瓷砖。</p>'
    + '<h2>浴室</h2><p>浴室的墙面和地板均铺着蓝色瓷砖。</p></div>',
  { url: 'https://source.invalid/level-background-fixture' }) };
}

test('有源已到范围优先，回忆和未到区域均不能提升蓝色背景', () => {
  const level = scopedLevel(); const sourceScope = createInitialSourceScope(level);
  assert.equal(sourceScope.region, '房间'); assert.equal(validateSourceScope(level, sourceScope), true);
  const specs = buildStableGeneratedPromptSpecs(level, { sourceScope,
    narrative: `${present}\n\n我记得过去公司的浴室，那里总有洗衣粉气味。` });
  assert.match(drawEvidence(specs), /白色瓷砖/u);
  assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖|主色：[^。]*蓝/u);
});

test('结算移动到另一有源区域后，背景跟随新范围，不滞留初始房间', () => {
  const level = scopedLevel(); const initial = createInitialSourceScope(level);
  const sourceScope = settledSourceScope(level, initial, { authorized: true, target: '浴室' }, true);
  assert.equal(sourceScope.region, '浴室'); assert.equal(validateSourceScope(level, sourceScope), true);
  const specs = buildStableGeneratedPromptSpecs(level, { sourceScope, narrative: '我站在浴室里。灯光均匀。' });
  assert.match(drawEvidence(specs), /蓝色瓷砖/u);
  assert.doesNotMatch(drawEvidence(specs), /白色瓷砖/u);
});

test('过期或伪造的结构化范围明确失败，不静默回到全源或默认区域', () => {
  const level = scopedLevel(); const scope = createInitialSourceScope(level);
  const before = JSON.stringify(level);
  for (const sourceScope of [{ ...scope, archiveHash: '0'.repeat(64) },
    { ...scope, region: '浴室' }, { ...scope, location: '不存在的大厅' }]) {
    for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
      assert.throws(() => build(level, { sourceScope, narrative: present }),
        error => error?.code === 'IMAGE_SOURCE_SCOPE_INVALID');
    }
  }
  assert.equal(JSON.stringify(level), before);
});

test('有已绑定的可信初始 scope 而没有正文时，仍能从该位置真实观察素材构图', () => {
  const level = scopedLevel(); const sourceScope = createInitialSourceScope(level);
  for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
    const specs = build(level, { sourceScope, prompts: ['浴室的蓝色瓷砖和铜镜'] });
    assert.equal(specs.length, 3);
    assert.match(drawEvidence(specs), /白色瓷砖/u);
    assert.doesNotMatch(drawEvidence(specs), /蓝色|铜镜/u);
  }
});

test('有当前 scope 的正文即使只有往事，fallback 也只允许已到房间观察素材', () => {
  const level = scopedLevel(); const sourceScope = createInitialSourceScope(level);
  const specs = buildStableGeneratedPromptSpecs(level, { sourceScope,
    narrative: '我记得过去公司的浴室，那里总有洗衣粉气味。', prompts: ['浴室的蓝色瓷砖'] });
  assert.equal(specs.length, 3); assert.match(drawEvidence(specs), /白色瓷砖/u);
  assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖/u);
});

for (const context of [
  { narrative: '我记得过去公司的浴室，那里总有洗衣粉气味。', situation: '浴室中有蓝色瓷砖。' },
  { prompts: ['浴室的蓝色瓷砖和铜镜'] },
  { situation: '浴室中有蓝色瓷砖。', primaryAnomaly: '蓝色墙面。' },
]) test('没有当前身体外部事实和 scope 时，不得以简介、白名单或元数据猜测当前位置', () => {
  for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
    assert.throws(() => build(legacy, context), error => error?.code === 'IMAGE_CURRENT_SCENE_EVIDENCE_MISSING');
  }
});

test('纯空调用不因层级有多个区域而默认选一个出图', () => {
  assert.deepEqual(buildStableGeneratedPromptSpecs(legacy, {}), []);
});

test('valid 但 unbound 的 scope 不是实际当前位置，不授权全层背景', () => {
  const level = { ...legacy, loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1>'
    + '<p>浴室的墙面和地板均铺着蓝色瓷砖。</p></div>', { url: 'https://source.invalid/unbound' }) };
  const sourceScope = createInitialSourceScope(level);
  assert.equal(validateSourceScope(level, sourceScope), true); assert.equal(sourceScope.location, '');
  assert.throws(() => buildStableGeneratedPromptSpecs(level, { sourceScope,
    narrative: '我记得过去公司的浴室，那里总有洗衣粉气味。' }),
  error => error?.code === 'IMAGE_CURRENT_SCENE_EVIDENCE_MISSING');
});

test('当前明确房间的视觉语义不受未到浴室颜色或全层 legacy 白名单变化影响', () => {
  const original = buildStableGeneratedPromptSpecs(legacy, { narrative: present, prompts: ['浴室的蓝色瓷砖'] });
  const unrelated = buildStableGeneratedPromptSpecs({ ...legacy,
    summary: [legacy.summary[0], legacy.summary[1].replace('蓝色', '红色')] },
  { narrative: present, prompts: ['浴室的红色瓷砖'] });
  assert.equal(original[0].visualSpec.semanticContract.visualFactsDigest,
    unrelated[0].visualSpec.semanticContract.visualFactsDigest);
});

test('有效 scope 的无正文构图也不接受元数据里未到另一房间的颜色', () => {
  const level = scopedLevel(); const sourceScope = createInitialSourceScope(level);
  const specs = buildStableGeneratedPromptSpecs(level, { sourceScope, situation: '蓝色瓷砖铺满浴室。',
    primaryAnomaly: '蓝色瓷砖。', statusText: '蓝色浴室。', temporaryAnchor: '浴室蓝色地板。',
    visualContinuity: { position: '蓝色浴室', anchor: '浴室的蓝色瓷砖', lightSource: '蓝色灯光' } });
  assert.match(drawEvidence(specs), /白色瓷砖/u);
  assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖|蓝色灯光|蓝色浴室/u);
});

test('既有正文的当前事实不因辅助 situation 提及旧浴室而增添颜色', () => {
  const specs = buildStableGeneratedPromptSpecs(legacy, { narrative: present,
    situation: '我记得过去公司的浴室。那里的瓷砖是蓝色的。' });
  assert.match(drawEvidence(specs), /白色瓷砖/u); assert.doesNotMatch(drawEvidence(specs), /蓝色/u);
});

test('另一场所转述中的嵌套我站在、浴室里有都不是当前所在位置', () => {
  for (const narrative of ['白色墙面映着白光。资料说，我站在浴室里面。',
    '白色墙面映着白光。资料记载，浴室里有洗手台。']) {
    const specs = buildStableGeneratedPromptSpecs(legacy, { narrative });
    assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖/u);
  }
});

test('当前区域房名来自真实来源，不靠七个固定房型或层级白名单', () => {
  const level = { slug: 'level-named-room', label: 'Fixture', blocks: [
    '北侧机房的墙面和地板均铺着灰色金属。', '备用机房的墙面和地板均铺着红色金属。'], summary: [] };
  const specs = buildStableGeneratedPromptSpecs(level, { narrative: '我站在北侧机房中央。白光照亮了地面。' });
  assert.match(drawEvidence(specs), /北侧机房的墙面和地板均铺着灰色金属/u);
  assert.doesNotMatch(drawEvidence(specs), /红色金属/u);
});

test('来源房名的括号等正则字符只按字面匹配，不扩张或破坏当前位置规则', () => {
  const name = 'A区机房(一号)';
  const level = { slug: 'level-room-literal', label: 'Fixture', summary: [],
    blocks: [`${name}的墙面和地板均铺着灰色金属。`, '备用机房的墙面和地板均铺着红色金属。'] };
  const specs = buildStableGeneratedPromptSpecs(level, { narrative: `我站在${name}中央。白光照亮地面。` });
  assert.match(drawEvidence(specs), /A区机房\(一号\)的墙面和地板均铺着灰色金属/u);
  assert.doesNotMatch(drawEvidence(specs), /红色金属/u);
});

test('bound scope 的材质补充不拆出未触发、远距或另一已命名区域的材料', () => {
  const level = { slug: 'level-material-scope', label: 'Fixture', summary: [], blocks: [],
    loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1><h2>街道</h2>'
      + '<p>街道是进入层级后最先到达的地方。道路铺有铜板。</p>'
      + '<p>如果打开地下通道，街道的地面就铺满蓝色瓷砖。</p>'
      + '<p>距离街道500米外，道路铺着绿色玻璃。</p>'
      + '<h2>后厅</h2><p>后厅的地面均铺着红色瓷砖。</p></div>',
    { url: 'https://source.invalid/level-material-scope' }) };
  const sourceScope = createInitialSourceScope(level);
  assert.equal(sourceScope.location, '街道'); assert.equal(validateSourceScope(level, sourceScope), true);
  const specs = buildStableGeneratedPromptSpecs(level, { sourceScope, narrative: '我站在街道中央。白光照着地面。' });
  assert.match(drawEvidence(specs), /道路铺有铜板/u);
  assert.doesNotMatch(drawEvidence(specs), /蓝色瓷砖|绿色玻璃|红色瓷砖/u);
});
