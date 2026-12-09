import test from 'node:test';
import { requestedParagraphResponse } from './paragraph-editor.js';

test('多返回的非授权段落不会覆盖正文，也不连带丢掉已授权局部修改', () => {
  const requested = { targets: [{ index: 2 }, { index: 5 }] };
  const response = requestedParagraphResponse(requested, { replacements: [{ index: 1, text: '不应动的段' }, { index: 2, text: '真实局部修改' }, { index: 5, text: '另一项修改' }, { index: 99, text: '不应写入' }] });
  assert.deepEqual(response, { replacements: [{ index: 2, text: '真实局部修改' }, { index: 5, text: '另一项修改' }] });
  assert.equal(requestedParagraphResponse(requested, { replacements: [{ index: 2, text: '甲' }, { index: 2, text: '乙' }] }), null);
});
import assert from 'node:assert/strict';
import { planParagraphRepairs, applyParagraphReplacements, buildParagraphEditorPrompt, buildParagraphExpansionPrompt, singleParagraphExpansionPlan, buildSingleParagraphExpansionPrompt, paragraphAdditionsToReplacements, buildParagraphReplacementVariants, attachUnusedFactsToTargets, prepareParagraphRepairPlan, paragraphReplacementFollowsPlan, mapParagraphEditResponse } from './paragraph-editor.js';
import { readFile } from 'node:fs/promises';

test('局部模型编号从零连续，回包只映射到授权的稀疏原段，不动其余段', () => {
  const paragraphList = ['不动零。', '待改一。', '不动二。', '不动三。', '待改四。', '不动五。'];
  const plan = { paragraphs: paragraphList, targets: [1, 4].map((index) => ({
    index, original: paragraphList[index], reasons: ['修正报告口吻'], minimumHan: 2,
  })) };
  const card = { writingFacts: ['墙面泛黄。'] };
  const prompt = buildParagraphEditorPrompt(plan, card, { localIndices: true });
  const targets = JSON.parse(prompt.split('待改段落：')[1].split('\n')[0]);
  assert.deepEqual(targets.map(({ index }) => index), [0, 1]);
  assert.deepEqual(targets.map(({ original }) => original), ['待改一。', '待改四。']);
  const patches = mapParagraphEditResponse(plan, { replacements: [{ index: 0, text: '改好一。' }, { index: 1, text: '改好四。' }] });
  assert.deepEqual(patches.replacements.map(({ index }) => index), [1, 4]);
  assert.equal(applyParagraphReplacements(plan, patches), '不动零。\n\n改好一。\n\n不动二。\n\n不动三。\n\n改好四。\n\n不动五。');
  assert.equal(mapParagraphEditResponse(plan, { replacements: [{ index: 4, text: '越权。' }] }), null);
  assert.equal(mapParagraphEditResponse(plan, { replacements: [{ index: 0, text: '甲。' }, { index: 0, text: '乙。' }] }), null);
  const additions = mapParagraphEditResponse(plan, { additions: [{ index: 1, text: '实际接写。' }] }, 'additions');
  assert.deepEqual(additions, { additions: [{ index: 4, text: '实际接写。' }] });
  const expansion = buildParagraphExpansionPrompt(plan, card, { localIndices: true });
  assert.match(expansion, /"index":0/u);
  assert.doesNotMatch(expansion, /"index":4/u);
});

test('空的往事定位不默认选中第一段', () => {
  assert.equal(planParagraphRepairs('真实开头。\n\n正确末段。', [{
    code: 'memory_repetition', severity: 'high', details: [],
  }]), null);
});

test('本回合没有往事材料时，编辑删除未提供经历，不再要求保留一个编造的回忆', () => {
  const original = '我从前住过的公寓楼道也这样冷，邻居那时总在这里等我。';
  const raw = planParagraphRepairs(`墙面泛黄。\n\n${original}\n\n灯仍亮着。`, [{
    code: 'memory_repetition', severity: 'high', details: [original],
  }], null, { memoryCue: '' });
  assert.ok(raw);
  const prepared = prepareParagraphRepairPlan(raw, { writingFacts: ['墙面泛黄。'], protagonist: { memoryCue: '' } });
  assert.equal(prepared.targets[0].requireMemoryCue, false);
  assert.match(prepared.targets[0].reasons.join('；'), /完整删除这段未经提供的具体往事/u);
  assert.doesNotMatch(prepared.targets[0].reasons.join('；'), /只保留给定/u);
});

test('短任务编辑沿用同一场面的材料和人物，不重新灌入整份归档和通用限制', () => {
  const marker = '从未选进本场的远方资料';
  const plan = { paragraphs: ['前段。', '原段包含重复的守规汇报。', '后段。'],
    targets: [{ index: 1, original: '原段包含重复的守规汇报。', reasons: ['删除重复汇报'], minimumHan: 15 }] };
  const prompt = buildParagraphEditorPrompt(plan, { levelFacts: { allowedFacts: [marker.repeat(800)] },
    proseWorkshopTask: { editContext: '人物：普通上班者。所见：墙面泛黄。已完成：原地观察。\n' } }, { localIndices: true });
  assert.match(prompt, /普通上班者/u);
  assert.match(prompt, /墙面泛黄/u);
  assert.doesNotMatch(prompt, new RegExp(marker, 'u'));
  assert.ok(prompt.length < 600);
});

test('定位事实纠错与篇幅补足不争用同一调用，不强制纠错段新增另一事实', () => {
  const paragraphs = ['现场开头。', '墙面是白瓷砖。窗台上有一台无来源的收音机。',
    '房间很宽阔。', '蓝绿水面有涟漪。', '远处是一条走廊。', '柱影落进水里。'];
  const raw = planParagraphRepairs(paragraphs.join('\n\n'), [
    { code: 'unsupported_scene_assertion', severity: 'high', details: ['窗台上有一台无来源的收音机'] },
    { code: 'narrative_too_short', severity: 'high' },
  ]);
  assert.deepEqual(raw.targets.map(({ index }) => index), [1]);
  const plan = prepareParagraphRepairPlan(raw, { writingFacts: ['一些阶梯径直通向水底。'] });
  assert.equal(plan.targets[0].requireUnusedFact, false);
  assert.equal(plan.targets[0].appendOnly, false);
  assert.ok(applyParagraphReplacements(plan, { replacements: [{ index: 1, text: '墙面是白瓷砖。' }] }));
});

test('扩写素材不能把目标原段已经写过的事实认作新的展开机会', () => {
  const plan = { paragraphs: ['开头。', '白色瓷砖铺满墙面。', '其余场面。'],
    targets: [{ index: 1, original: '白色瓷砖铺满墙面。', reasons: ['围绕本段尚未展开的现场事实和人物判断补足内容'] }] };
  const [target] = attachUnusedFactsToTargets(plan, {
    writingFacts: ['白色瓷砖铺满墙面。', '走廊尽头是一扇关闭的铁门。'],
  });
  assert.match(target.unusedFact, /关闭的铁门/u);
});

test('局部编辑只收到指定原段与有限衔接，不重复发送整篇长文', () => {
  const marker = '这一段远离修订位置，不应再发送给编辑器';
  const plan = { paragraphs: [marker.repeat(20), '前段。', '待改原段。', '后段。', '尾声。'],
    targets: [{ index: 2, original: '待改原段。', reasons: ['修正文意'], minimumHan: 20 }] };
  const prompt = buildParagraphEditorPrompt(plan, { writingFacts: ['墙面是白色。'], protagonist: {} });
  assert.doesNotMatch(prompt, new RegExp(marker, 'u'));
  assert.match(prompt, /前段/u);
  assert.match(prompt, /后段/u);
  assert.ok(prompt.length < 800);
});

test('纯篇幅接写只交给模型一个正文片段，代码保有定位和原文', () => {
  const plan = { paragraphs: ['正确开篇。', '现场关系。', '更长的现场关系。'], targets: [
    { index: 1, original: '现场关系。', appendOnly: true },
    { index: 2, original: '更长的现场关系。', appendOnly: true },
  ] };
  const one = singleParagraphExpansionPlan(plan);
  assert.deepEqual(one.targets.map(({ index }) => index), [1]);
  assert.equal(one.paragraphs, plan.paragraphs);
  const prompt = buildSingleParagraphExpansionPrompt(one, { writingFacts: ['墙面是白色的。'] });
  assert.match(prompt, /100至150汉字/u);
  assert.doesNotMatch(prompt, /replacements|additionHan|未改段落/u);
  assert.ok(prompt.length < 450);
});

test('接近底线的候选补到720字目标区，不为凑无上限的篇幅发明填充', async () => {
  const sample = JSON.parse(await readFile(new URL('../../artifacts/text-validation/2026-09-13T11-09-46-809Z-level-189.json', import.meta.url), 'utf8'));
  const narrative = sample.drafts[2].paragraphs.join('\n\n');
  const plan = planParagraphRepairs(narrative, ['narrative_under_literary_floor', 'paragraph_first_person_overuse', 'first_person_pronoun_overuse'].map((code) => ({ code, severity: 'high' })));
  assert.ok(plan);
  assert.ok(plan.targets.length <= 4);
  const combined = plan.targets.reduce((sum, target) => sum + target.minimumHan, 0)
    + plan.paragraphs.filter((_, index) => !plan.targets.some((target) => target.index === index)).join('').match(/\p{Script=Han}/gu).length;
  const originalHan = narrative.match(/\p{Script=Han}/gu).length;
  assert.ok(combined >= 720);
  assert.ok(combined <= Math.max(720, originalHan) + plan.targets.length);
});

test('过长开篇允许压缩，不与段落不得变短的保护规则冲突', () => {
  const opening = '水面下的深处毫无光，黑暗把瓷砖轮廓整个吞掉，只剩蓝绿色的微光浮在上面，远处走道也失去了边界。';
  const body = '白色瓷砖沿着房间铺开，水面保留蓝绿色，走道在近处相连，远处照明微弱。'.repeat(2);
  const narrative = [opening, body, body, body, body, body, body].join('\n\n');
  const plan = planParagraphRepairs(narrative, [{
    code: 'opening_report_hook', severity: 'high', message: '开篇首段超过50字，压缩成即时感官落点。', details: [opening],
  }]);
  const openingTarget = plan.targets.find((target) => target.index === 0);
  assert.ok(openingTarget);
  assert.ok(openingTarget.minimumHan <= 40);
  assert.match(buildParagraphEditorPrompt(plan, { action: '观察水池', result: '看到水池', levelFacts: { allowedFacts: ['水面呈蓝绿色。'] }, narrativeActionAuthority: { activeItems: [] }, protagonist: {} }), /20至40个汉字/);
});

const paragraphs = ['我看清了门。', '墙纸像旧布。', '天花板仿佛帆布。', '走道像甲板。', '冷风像针。', '门框像枝条。', '路仍留在那里。'];
const plan = () => planParagraphRepairs(paragraphs.join('\n\n'), [{ code: 'simile_overuse', severity: 'high' }]);

test('选项与报告错误覆盖过半段时仍分批修，不回炉全文或吞掉第四条理由', () => {
  const prose = ['首段。', '可以往左走。', '可以退回门口。', '可以拿出手电。', '我明白结构。', '下一步继续前进。'];
  const issues = [{ code: 'embedded_choices_in_narrative', severity: 'high', message: '删除选项', details: prose.slice(1, 4) },
    { code: 'narrative_report_voice', severity: 'high', message: '删除报告', details: ['我明白'] },
    { code: 'future_choice_takeover', severity: 'high', details: [prose[5]] }];
  const result = planParagraphRepairs(prose.join('\n\n'), issues);
  assert.ok(result);
  assert.equal(result.targets.length, 3);
  const reasons = ['第一项', '第二项', '第三项', '第四项'];
  const prompt = buildParagraphEditorPrompt({ paragraphs: ['原文'], targets: [{ index: 0, original: '原文', reasons, minimumHan: 30 }] }, { levelFacts: {} });
  assert.match(prompt, /第四项/u);
});

test('编辑器同时收到原段和精确修改理由，不能只收到泛泛换素材任务', () => {
  const original = '门缝持续冒出冷气。';
  const reason = '删除无依据的原句“门缝持续冒出冷气”，不要换词保留冷气。';
  const prompt = buildParagraphEditorPrompt({ paragraphs: [original], targets: [{ index: 0, original, minimumHan: 30, reasons: [reason] }] }, { action: '观察门', result: '看见门', levelFacts: { allowedFacts: ['墙壁是白色。'] } });
  const targets = JSON.parse(prompt.split('待改段落：')[1].split('\n')[0]);
  assert.equal(targets[0].original, original);
  assert.deepEqual(targets[0].fixes, [reason]);
});

test('修动作错误不会把整篇目标字数的缺口压进一个段落', () => {
  const text = ['我看清入口。', '收银台上有机器。', '我伸手拿起扫描器。', '光线照着柜台。', '衣物也需要结算。'];
  const result = planParagraphRepairs(text.join('\n\n'), [{ code: 'unchosen_pickup_action', severity: 'high', message: '不得拿取设备', details: [text[2]] }]);
  assert.equal(result.targets.length, 1);
  assert.ok(result.targets[0].minimumHan <= 30);
});

test('过半段落失效时不伪装成局部修订，防止把旧稿整篇喂回去', () => {
  const prose = Array.from({ length: 12 }, () => '我看见墙面，我仍在原处。').join('\n\n');
  assert.equal(planParagraphRepairs(prose, [{ code: 'first_person_pronoun_overuse', severity: 'high' }]), null);
});

test('多个精确定位的硬错覆盖全篇时分批修三段，不再整篇回炉', () => {
  const prose = ['短开头。', '湿气是编的。', '我走到桥头。', '绳结是编的。', '牢固结论是编的。', '结尾重复确认。'];
  const issues = [
    { code: 'unsupported_scene_assertion', severity: 'high', message: '删除编造', details: [prose[1], prose[3], prose[4]] },
    { code: 'unauthorized_relocation', severity: 'high', message: '不得移动', details: [prose[2]] },
    { code: 'narrative_too_short', severity: 'high', message: '不足500字' },
  ];
  const result = planParagraphRepairs(prose.join('\n\n'), issues);
  assert.ok(result);
  assert.equal(result.targets.length, 3);
  assert.deepEqual(result.targets.map(({ index }) => index), [1, 3, 4]);
});

test('修订不再为比喻数量门强制新增意象，直接描写也能成立', () => {
  const prose = ['墙像旧布，仿佛帆布，如同枝条，宛如蛛网，好似帘幕。', '第二段。', '第三段。', '第四段。', '第五段。'].join('\n\n');
  const result = planParagraphRepairs(prose, [{ code: 'simile_overuse', severity: 'high' }]);
  assert.doesNotMatch(result.targets[0].reasons.join('；'), /一处.*原创比喻/u);
  assert.match(result.targets[0].reasons.join('；'), /直接的具体描写/u);
});
test('只定位预算之外的比喻段，保留起因与其他合格段落', () => {
  assert.deepEqual(plan().targets.map(({ index }) => index), [3, 4, 5]);
  const result = applyParagraphReplacements(plan(), { replacements: [3, 4, 5].map((index) => ({ index, text: `这是完整替换段落${index}，它使用直接而具体的描写并保留原有事实。` })) });
  assert.equal(result.split('\n\n')[0], paragraphs[0]);
  assert.equal(result.split('\n\n')[6], paragraphs[6]);
});
test('定位纠错可以保留未发布的短底稿，不能把全文缩成摘要或动其他段落', () => {
  const prose = ['开头有一处事实。', ...Array.from({ length: 5 }, (_, index) => `${index}段${'长'.repeat(110)}。`)];
  const currentPlan = planParagraphRepairs(prose.join('\n\n'), [{
    code: 'unauthorized_relocation', severity: 'high', details: [prose[2]], message: '删除位移',
  }]);
  const result = applyParagraphReplacements(currentPlan, { replacements: [{ index: 2, text: '修掉问题句，保留本段的真实内容。' }] });
  assert.ok(result);
  assert.ok(result.match(/\p{Script=Han}/gu).length >= 420);
  assert.ok(result.match(/\p{Script=Han}/gu).length < 500);
  assert.equal(result.split('\n\n')[1], prose[1]);
  assert.ok(currentPlan.minimumNarrativeHan >= 420);
});
test('未展示的短稿可以分两次递进扩写，不要求一次跳过500字', () => {
  const prose = Array.from({ length: 6 }, (_, index) => `第${index}段${'旧'.repeat(58)}。`).join('\n\n');
  const currentPlan = planParagraphRepairs(prose, [{
    code: 'narrative_too_short', severity: 'high', message: '不足500字',
  }]);
  const originalHan = prose.match(/\p{Script=Han}/gu).length;
  assert.equal(currentPlan.minimumNarrativeHan, originalHan + 1);
  const response = { replacements: currentPlan.targets.map(({ index }) => ({
    index, text: `${currentPlan.paragraphs[index]}新增一句人物判断，让本段发生实际推进。`,
  })) };
  const expanded = applyParagraphReplacements(currentPlan, response);
  assert.ok(expanded);
  assert.ok(expanded.match(/\p{Script=Han}/gu).length > originalHan);
  assert.ok(expanded.match(/\p{Script=Han}/gu).length < 500);
});
test('修短稿时记忆段只做纠错，不承担整章扩写配额', () => {
  const prose = [
    '短开头。', '路线仍在眼前。', '墙面铺开。', '深水看不清。', '光切过房间。',
    '我想起杯壁缓慢凝起的水汽，那股凭空出现的冷意贴住指尖。', '声音变轻。',
  ].join('\n\n');
  const result = planParagraphRepairs(prose, [
    { code: 'memory_repetition', severity: 'high', details: ['我想起杯壁缓慢凝起的水汽，那股凭空出现的冷意贴住指尖。'] },
    { code: 'narrative_too_short', severity: 'high', message: '不足500字' },
  ]);
  const memory = result.targets.find(({ index }) => index === 5);
  assert.ok(memory);
  assert.ok(memory.minimumHan <= 80);
  assert.ok(result.targets.some(({ index, minimumHan }) => index !== 5 && minimumHan > 80));
});
test('纯篇幅修订锁住原段，只接受达到配额的追加句', () => {
  const prose = Array.from({ length: 7 }, (_, index) => `第${index}段保留事实${'旧'.repeat(42)}。`).join('\n\n');
  const raw = planParagraphRepairs(prose, [{ code: 'narrative_too_short', severity: 'high', message: '不足500字' }]);
  const prepared = prepareParagraphRepairPlan(raw, { action: '观察走廊',
    developmentFacts: ['走廊尽头是一扇关闭的铁门。', '顶灯隔一段才亮起一盏。', '墙面编号在拐角处中断。'],
    levelFacts: { allowedFacts: ['走廊尽头是一扇关闭的铁门。', '顶灯隔一段才亮起一盏。', '墙面编号在拐角处中断。'] } });
  assert.ok(prepared.targets.every(({ appendOnly }) => appendOnly));
  assert.ok(prepared.targets.some(({ requireUnusedFact }) => requireUnusedFact));
  const expansionPrompt = buildParagraphExpansionPrompt(prepared, { action: '观察走廊' });
  assert.match(expansionPrompt, /原段由程序保留/u);
  const quota = JSON.parse(expansionPrompt.match(/待扩写段落：([^\n]+)/u)[1])[0].additionHan;
  assert.ok(quota >= 45 && quota <= 140);
  const additions = { additions: prepared.targets.map(({ index }) => ({
    index, text: `${prepared.targets.find((target) => target.index === index)?.unusedFact || ''}这项事实让原先的判断受到阻碍，眼前处境因此有了具体变化。${'进'.repeat(quota)}`,
  })) };
  const replacements = paragraphAdditionsToReplacements(prepared, additions);
  assert.ok(replacements);
  replacements.replacements.forEach(({ index, text }) => assert.ok(text.startsWith(prepared.paragraphs[index])));
  assert.ok(applyParagraphReplacements(prepared, replacements));
  const oneValidAddition = paragraphAdditionsToReplacements(prepared, { additions: [additions.additions[0]] });
  assert.equal(oneValidAddition.replacements.length, 1);
  const ignoresAllocatedMaterial = { additions: prepared.targets.map(({ index }) => ({
    index, text: `这里只泛泛增加人物感慨，却不采用分配给本段的现场材料。${'空'.repeat(quota)}`,
  })) };
  assert.equal(paragraphAdditionsToReplacements(prepared, ignoresAllocatedMaterial), null);
  assert.equal(paragraphAdditionsToReplacements(prepared, { additions: prepared.targets.map(({ index }) => ({ index, text: '太短。' })) }), null);
});
test('三段局部修改可拆成独立安全子集供完整质量门选择', () => {
  const currentPlan = plan();
  const response = { replacements: currentPlan.targets.map(({ index }) => ({
    index, text: `这是针对第${index}段的完整替换内容，保留事实并去掉重复表达。`,
  })) };
  const variants = buildParagraphReplacementVariants(currentPlan, response);
  assert.equal(variants.length, 7);
  assert.deepEqual(variants[0].indices, [3, 4, 5]);
  assert.ok(variants.some(({ indices }) => indices.length === 1 && indices[0] === 4));
});

test('一处不合格补丁不丢弃其他独立修改，遗漏段落保持原文', () => {
  const currentPlan = plan();
  currentPlan.targets[0].enforcePlanTerms = true;
  currentPlan.targets[0].reasons = ['不再出现“旧纸片”'];
  const variants = buildParagraphReplacementVariants(currentPlan, { replacements: [
    { index: 3, text: '仍然只写旧纸片。' },
    { index: 4, text: '这是保留现场事实的一段完整新文字，不动其余段落。' },
  ] });
  assert.equal(variants.length, 1);
  assert.deepEqual(variants[0].indices, [4]);
  assert.ok(variants[0].narrative.includes(currentPlan.paragraphs[3]));
  assert.ok(variants[0].narrative.includes(currentPlan.paragraphs[5]));
  assert.deepEqual(buildParagraphReplacementVariants(currentPlan, { replacements: [{ index: 99, text: '越权' }] }), []);
});
test('不完整、重复、越权编号、非文字及整篇替换一律原子拒绝', () => {
  for (const replacements of [[], [{ index: 0, text: '越权' }], [{ index: 3, text: 'a' }, { index: 3, text: 'b' }, { index: 5, text: 'c' }], [{ index: 3, text: {} }, { index: 4, text: 'b' }, { index: 5, text: 'c' }]]) {
    assert.equal(applyParagraphReplacements(plan(), { replacements }), null);
  }
  assert.equal(applyParagraphReplacements(plan(), { narrative: '伪装成整篇重写' }), null);
  assert.deepEqual(plan().paragraphs, paragraphs);
});

test('未知全局问题不猜测局部修复；重复问题保留首次发现，定位其余重复', () => {
  assert.equal(planParagraphRepairs(paragraphs.join('\n\n'), [{ code: 'unknown', severity: 'high' }]), null);
  const repeated = planParagraphRepairs(['扫描器还在。', '另一个发现。', '扫描器很冷。', '回忆。', '扫描器继续沉默。'].join('\n\n'), [{ code: 'dynamic_phrase_repetition', severity: 'high', details: [{ phrase: '扫描器' }] }]);
  assert.deepEqual(repeated.targets.map(({ index }) => index), [2, 4]);
  assert.match(buildParagraphEditorPrompt(repeated, { action: '观察设备', result: '看清设备', levelFacts: { allowedFacts: ['台上有设备。'] } }), /待改段落/u);
});

test('越权移动修订必须删除位移而不是改写成退回同义句', () => {
  const text = ['风还在吹。', '我看见门。', '我小心退回亭边。', '木柱不动。', '云层遮住下方。', '铁环垂着。'].join('\n\n');
  const result = planParagraphRepairs(text, [{ code: 'unauthorized_relocation', severity: 'high', message: '不得移动', details: ['我小心退回亭边'] }]);
  assert.match(result.targets[0].reasons.join('；'), /不得改成退回、退出、回到、移到、走到/u);
});

test('跨段事实重复直接使用检测器给出的段号，只改后续重复段', () => {
  const prose = ['开头。', '第一次写铁环与绳。', '独立写云层。', '再次写铁环与绳。', '独立写桥面。', '结尾。'];
  const result = planParagraphRepairs(prose.join('\n\n'), [{
    code: 'semantic_fact_restatement', severity: 'high', details: [{ paragraphIndices: [1, 3] }],
  }]);
  assert.deepEqual(result.targets.map(({ index }) => index), [3]);
  assert.match(result.targets[0].reasons.join('；'), /前面的段落已经使用/u);
});

test('跨段重复把检测到的共同词交给后段，未来计划要求整句删除', () => {
  const prose = ['开头。', '第一次写栈桥与木板。', '独立写云。', '独立写光。', '人物反应。', '我决定接下来继续往前搜索。'];
  const result = planParagraphRepairs(prose.join('\n\n'), [
    { code: 'semantic_evidence_repetition', severity: 'high', details: [{ paragraphIndices: [1, 4], commonTerms: ['栈桥', '木板'] }] },
    { code: 'future_choice_takeover', severity: 'high', details: ['接下来继续往前搜索'] },
  ]);
  assert.match(result.targets.find(({ index }) => index === 4).reasons.join('；'), /栈桥、木板/u);
  assert.match(result.targets.find(({ index }) => index === 5).reasons.join('；'), /完整删除未来行动计划/u);
});

test('缺失受控记忆时只指定第五段补一个现实细节', () => {
  const prose = ['开头。', '路线。', '发现一。', '发现二。', '环境总结。', '结尾。'].join('\n\n');
  const result = planParagraphRepairs(prose, [{
    code: 'memory_contrast_missing', severity: 'high', details: ['记忆底稿：出租屋厨房、水龙头里的清水；只取其中一个细节'],
  }]);
  assert.deepEqual(result.targets.map(({ index }) => index), [4]);
  assert.match(result.targets[0].reasons.join('；'), /水龙头/u);
});

test('记忆段因其他硬错被修订时仍保留记忆，不换成层级材料', () => {
  const narrative = [
    '水声很轻。',
    '第一段正文足够具体。',
    '第二段正文足够具体。',
    '第三段正文足够具体。',
    '第四段正文足够具体。',
    '我想起杯壁缓慢凝起的水汽，却把眼前的安静解释成怪物。',
    '最后只剩水面。',
  ].join('\n\n');
  const raw = planParagraphRepairs(narrative, [{
    code: 'unauthorized_term', severity: 'high', message: '正文出现程序禁止的内容：怪物', details: ['怪物'],
  }], (paragraph) => paragraph.includes('怪物'));
  const card = {
    action: '观察水池', result: '看见水面',
    protagonist: { memoryCue: '记忆底稿：杯壁缓慢凝起的水汽；只取这个细节成句' },
    developmentFacts: ['白色瓷砖铺满墙面'], levelFacts: { allowedFacts: ['白色瓷砖铺满墙面'] },
    narrativeActionAuthority: { activeItems: [] },
  };
  const prepared = prepareParagraphRepairPlan(raw, card);
  assert.equal(prepared.targets[0].requireMemoryCue, true);
  assert.equal(prepared.targets[0].unusedFact, '');
  assert.match(buildParagraphEditorPrompt(prepared, card), /不复述当前场景，不写危险、怪物或安全判断/u);
});

test('待改段落得到尚未被锁定段落使用的来源事实', () => {
  const plan = {
    paragraphs: ['铁环与绳子在桥边。', '木桩插进云层。', '旧结尾。', '风吹过。', '人物反应。', '重复结尾。'],
    targets: [{ index: 5, original: '重复结尾。', reasons: ['删除重复'], minimumHan: 30 }],
  };
  const card = { levelFacts: { allowedFacts: ['铁环中穿着绳子。', '栈桥长度约三十步。', '木桩插进云层。'] } };
  const [target] = attachUnusedFactsToTargets(plan, card);
  assert.match(target.unusedFact, /三十步/u);
  assert.match(buildParagraphEditorPrompt(plan, card), /"material":"[^"]*三十步/u);
});

test('局部补丁必须采用分配的新事实并避开明确禁止的旧词组', () => {
  const rawPlan = {
    paragraphs: ['铁环与绳子在桥边。', '木桩插进云层。', '旧结尾。', '风吹过。', '人物反应。', '重复结尾。'],
    minimumNarrativeHan: 0,
    targets: [{ index: 5, original: '重复结尾。', reasons: ['不再出现“铁环、绳子”这组旧内容'], minimumHan: 30 }],
  };
  const card = { levelFacts: { allowedFacts: ['铁环中穿着绳子。', '栈桥长度约三十步。', '木桩插进云层。'] } };
  const prepared = prepareParagraphRepairPlan(rawPlan, card);
  assert.match(prepared.targets[0].unusedFact, /三十步/u);
  assert.equal(paragraphReplacementFollowsPlan(prepared.targets[0], '铁环旁的绳子依然垂着。'), false);
  assert.equal(paragraphReplacementFollowsPlan(prepared.targets[0], '栈桥只有三十步，尽头很快落进云光里。'), true);
  assert.equal(applyParagraphReplacements(prepared, { replacements: [{ index: 5, text: '换个说法，但没有采用新的现场材料。' }] }), null);
});

test('补篇幅不分配裸求生忠告，避免生成虚构告示来完成关键词任务', () => {
  const plan = { paragraphs: ['开头。', '树木在眼前。', '独立细节。', '人物需要。', '记忆。', '余波。'], targets: [
    { index: 1, original: '树木在眼前。', reasons: ['围绕本段尚未展开的现场事实和人物判断补足内容，不重复其他段落'], minimumHan: 100 },
  ] };
  const result = prepareParagraphRepairPlan(plan, { writingFacts: ['尽管未发现实体，若您身处这里，请做好求生准备。', '光照始终昏暗，温度恒定。'] });
  assert.doesNotMatch(result.targets[0].unusedFact, /求生准备/);
});

test('同义稳定结论保留首次，只改后续结论段', () => {
  const prose = ['开头。', '第一处踏实结论。', '独立事实。', '第二处安稳结论。', '第三处牢固结论。', '结尾。'];
  const result = planParagraphRepairs(prose.join('\n\n'), [{
    code: 'semantic_conclusion_repetition', severity: 'high', details: [prose[1], prose[3], prose[4]],
  }]);
  assert.deepEqual(result.targets.map(({ index }) => index), [3, 4]);
});

test('来源原句检测给出无标点片段时仍能定位段落，不退化为整篇重写', () => {
  const prose = [
    '风从亭外慢慢进来，我没有移动。',
    '步道旁的木柱上各钉有一枚铁环，铁环表面是暗沉的铁灰色。',
    '栈桥向远处延伸，云遮住更深处。',
    '绳身松垂在桥边，远处仍旧安静。',
    '我记住眼前的方位，等着下一步决定。',
  ];
  const result = planParagraphRepairs(prose.join('\n\n'), [{
    code: 'source_verbatim_copy', severity: 'high',
    details: ['步道旁的木柱上各钉有一枚铁环铁环表面是暗沉的铁灰色'],
  }]);
  assert.deepEqual(result.targets.map(({ index }) => index), [1]);
  assert.match(result.targets[0].reasons.join(' '), /重组叙述顺序/);
});

test('来源片段跨标点时用连续窗口定位最相关段落', () => {
  const prose = [
    '风从亭外慢慢进来，我没有移动。',
    '木柱靠着步道。每一根上面各钉有一枚铁环，暗沉的铁灰色压在旧木纹间。',
    '栈桥向远处延伸，云遮住更深处。',
    '绳身松垂在桥边，远处仍旧安静。',
    '我记住眼前的方位，等着下一步决定。',
  ];
  const result = planParagraphRepairs(prose.join('\n\n'), [{
    code: 'source_verbatim_copy', severity: 'high',
    details: ['上面各钉有一枚铁环暗沉的铁灰色压在旧木纹间'],
  }]);
  assert.deepEqual(result.targets.map(({ index }) => index), [1]);
});
