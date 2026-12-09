import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compileRepairPacket, renderRepairNotes, renderRepairDraft, REPAIR_TASK_CHARACTER_LIMIT } from './repair-packet.js';
import { buildSourceReviewRepairPrompt } from './scene-generator.js';
import { SCENE_PROSE_SYSTEM } from './scene-blocks.js';
import { sceneWritingPromptCharacters } from './writing-action-system.js';
import crypto from 'node:crypto';

const digest = text => crypto.createHash('sha256').update(text).digest('hex');

test('短动作问题明确给原句片段，仍只有一份完整原稿；未知或过长反馈不伪造摘句', () => {
  const narrative = '我看着墙面。我往前挪了几步。目光落在门口。';
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [
    { code: 'unauthorized_relocation', severity: 'high', message: '本次未选择移动。', details: ['我往前挪了几步'] },
    { code: 'unchosen_contact_action', severity: 'high', message: '不得猜定位。', details: ['原文中没有这句话'] },
  ] } });
  const notes = renderRepairNotes(packet);
  assert.match(notes, /具体原句片段=\["我往前挪了几步"\]/u);
  assert.equal(packet.program[1].shortTargets, undefined);
  assert.match(notes, /尚未定位的原始反馈/u);
  assert.equal(renderRepairDraft(packet).split(narrative).length - 1, 1);
});
function exactSpan(narrative, original, start, paragraph) {
  const parts = narrative.split(/\n\s*\n+/u); const parent = parts[paragraph - 1];
  let paragraphStart = 0;
  for (let index = 0; index < paragraph; index++) {
    paragraphStart = narrative.indexOf(parts[index], paragraphStart);
    if (index < paragraph - 1) paragraphStart += parts[index].length;
  }
  return { original, start, end: start + original.length, originalSha256: digest(original),
    paragraph, paragraphSha256: digest(parent), paragraphStart, paragraphEnd: paragraphStart + parent.length };
}

test('错误details与关联段只指向一份原稿，保留每条高危缺陷、关系和未定位说明', () => {
  const first = '第一段明确是测试替身，不是实际小说。'; const second = '第二段复述同一问题。';
  const narrative = `${first}\n\n${second}`;
  const errors = [{ code: 'repeated', severity: 'high', message: '两个段落重复。', details: [first, second] },
    { code: 'source_error', severity: 'critical', message: '载体错误。', details: [second],
      unsupportedDetails: [{ identity: '属性来源错误', evidence: second, fragment: '第二段', surface: '地面', property: 'film' }] },
    { code: 'unlocated', severity: 'high', message: '独立的未定位问题。', details: ['不在原文中的诊断仍须保留。'] },
    { code: 'warning', severity: 'low', message: '风格建议不是硬问题。' }];
  const inspection = { qualityResult: { errors } }; const before = structuredClone(inspection);
  const packet = compileRepairPacket(narrative, inspection, [{ kind: 'repeat', first: { original: first },
    second: { original: second }, reason: '前后都只在说明同一问题。' }]);
  assert.equal(packet.inputDefectCount, 4); assert.equal(packet.droppedDefectCount, 0);
  assert.deepEqual(packet.program.map(({ code }) => code), ['repeated', 'source_error', 'unlocated']);
  assert.deepEqual(packet.program[0].paragraphs, [1, 2]);
  const notes = renderRepairNotes(packet);
  assert.ok(!notes.includes(first)); assert.ok(!notes.includes(second));
  assert.match(notes, /关联两段 P1→P2/u); assert.match(notes, /对象=地面/u);
  assert.match(notes, /不在原文中的诊断仍须保留/u);
  assert.equal(renderRepairDraft(packet).split(first).length - 1, 1);
  for (const part of packet.paragraphs) assert.equal(narrative.slice(part.start, part.end), part.text);
  assert.deepEqual(inspection, before);
});

test('真实v30修订输入保留全部九项程序问题，但不再将坏段落抄写数遍', async () => {
  const directory = new URL('../../artifacts/text-validation/entry-memory-v30-20261019/', import.meta.url);
  const card = JSON.parse(await readFile(new URL('01-scene_card.json', directory))).sceneCard;
  const draft = JSON.parse(await readFile(new URL('04-draft_inspection.json', directory)));
  const old = JSON.parse(await readFile(new URL('08-model_request.json', directory))).task.user;
  // The later unified inspector adds action findings after the raw draft
  // diagnostic. Use the exact list that actually reached the repair call.
  const errors = JSON.parse(old.match(/程序已定位的问题：([^\n]+)\n/u)[1])
    .map(issue => ({ ...issue, severity: 'high' }));
  const inspection = { qualityResult: { errors }, passed: false };
  const packet = compileRepairPacket(draft.narrative, inspection, []);
  assert.equal(errors.length, 9); assert.equal(packet.program.length, errors.length); assert.equal(packet.droppedDefectCount, 0);
  const prompt = buildSourceReviewRepairPrompt(card, { narrative: draft.narrative }, inspection);
  for (const issue of packet.program) assert.ok(prompt.includes(issue.code), issue.code);
  for (const part of packet.paragraphs) assert.equal(prompt.split(part.text).length - 1, 1, `P${part.number}`);
  assert.ok(prompt.length < old.length * 0.75, `${prompt.length}/${old.length}`);
  assert.ok(prompt.length <= REPAIR_TASK_CHARACTER_LIMIT);
  assert.match(prompt, /不输出段号/u); assert.match(prompt, /先修关系与重复/u);
});

test('异常大的未知反馈不能静默截断或发爆炸提示，原稿仍完整保留', () => {
  const narrative = '完整保留的隔离测试原稿。';
  assert.throws(() => buildSourceReviewRepairPrompt({}, { narrative }, { qualityResult: { errors: [
    { code: 'huge', severity: 'critical', message: '完整问题', details: ['未定位诊断'.repeat(3000)] },
  ] } }), error => error.code === 'SCENE_TEXT_HARD_FAILURE' && error.retryable === false
    && error.rejectedNarrative === narrative && error.qualityResult.errors.some(({ code }) => code === 'repair_task_capacity'));
});

test('9000字修订边界按实际 system 与完整 user 计算，不漏掉中央写作职责', () => {
  const card = { previousContext: '甲', action: '观察墙面', result: '看清墙面',
    writingFacts: ['墙面有水雾。'], narrativeActionAuthority: { actionKind: 'observe', canRelocate: false } };
  const narrative = '完整保留的隔离测试原稿。';
  const inspection = { qualityResult: { errors: [] } };
  const base = buildSourceReviewRepairPrompt(card, { narrative }, inspection);
  const baseSize = sceneWritingPromptCharacters({ system: SCENE_PROSE_SYSTEM, user: base }, card);
  card.previousContext = '甲'.repeat(1 + REPAIR_TASK_CHARACTER_LIMIT - baseSize);
  const boundary = buildSourceReviewRepairPrompt(card, { narrative }, inspection);
  assert.equal(sceneWritingPromptCharacters({ system: SCENE_PROSE_SYSTEM, user: boundary }, card), REPAIR_TASK_CHARACTER_LIMIT);
  card.previousContext += '乙';
  const originalContext = card.previousContext;
  assert.throws(() => buildSourceReviewRepairPrompt(card, { narrative }, inspection), error =>
    error.code === 'SCENE_TEXT_HARD_FAILURE' && error.retryable === false
    && error.rejectedNarrative === narrative
    && error.qualityResult.errors.some(({ code }) => code === 'repair_task_capacity'));
  assert.equal(card.previousContext, originalContext);
});

test('局部修订复用纯人物事实材料，不再次发送首稿写作组织口号', () => {
  const card = { action: '观察墙面', result: '看清墙面', writingFacts: ['墙面覆有薄雾。'] };
  const narrative = '我靠近墙面。';
  const prompt = buildSourceReviewRepairPrompt(card, { narrative }, { passed: false, qualityResult: { errors: [
    { code: 'unauthorized_relocation', severity: 'high', message: '观察没有授权靠近墙面。', details: [narrative] },
  ] } });
  assert.match(prompt, /局部修订/u);
  assert.match(prompt, /1000至1400/u);
  assert.match(prompt, /墙面覆有薄雾/u);
  assert.match(prompt, /unauthorized_relocation/u);
  assert.doesNotMatch(prompt, /围绕本轮行动形成一个连贯场面|每条资料配一段感想|结构性修订/u);
  assert.equal(prompt.split(narrative).length - 1, 1);
});

test('绑定心理衔接或报告循环触发结构重组，不锁死旧段序与未兑现情绪结论', () => {
  const first = '这份洁净反而成了麻烦。'; const second = '切入前，我最烦的是脏污。';
  const narrative = `${first}\n\n${second}`;
  const issue = { kind: 'link', narrativeSha256: digest(narrative),
    first: exactSpan(narrative, first, 0, 1), second: exactSpan(narrative, second, narrative.indexOf(second), 2),
    reason: '原稿宣称洁净成了麻烦，后文只回忆厌恶脏污，心理因果没有兑现。' };
  const card = { action: '观察墙面', result: '看清墙面', writingFacts: ['墙面覆有薄雾。'] };
  for (const [inspection, relations] of [
    [{ qualityResult: { errors: [] } }, [issue]],
    [{ qualityResult: { errors: [{ code: 'narrative_report_voice', severity: 'high', message: '整篇是逐条资料汇报。' }] } }, []],
  ]) {
    const prompt = buildSourceReviewRepairPrompt(card, { narrative }, inspection, relations);
    assert.match(prompt, /结构性修订/u);
    assert.match(prompt, /不要求保留原段序、句式/u);
    assert.match(prompt, /回忆可留可删/u);
    assert.match(prompt, /心理因果/u);
    assert.doesNotMatch(prompt, /保留其他有效内容与口吻|第[一二三四五六七八]段必须/u);
    for (const part of [first, second]) assert.equal(prompt.split(part).length - 1, 1);
  }
});

test('无绑定的关系反馈或单纯字数不足不伪造结构诊断', () => {
  const narrative = '这是实际只有一段的隔离原稿。';
  const prompt = buildSourceReviewRepairPrompt({ action: '观察', result: '没有新发现', writingFacts: ['墙面覆有薄雾。'] },
    { narrative }, { qualityResult: { errors: [{ code: 'narrative_under_literary_floor', severity: 'high', message: '篇幅不足。' }] } },
    [{ kind: 'link', first: { original: '不在本稿中的句子。' }, second: { original: '另一个不存在句子。' }, reason: '无从绑定的反馈仍须保留但不能冒充结构定位。' }]);
  assert.match(prompt, /局部修订/u);
  assert.match(prompt, /定位未确认/u);
  assert.match(prompt, /narrative_under_literary_floor/u);
  assert.doesNotMatch(prompt, /结构性修订/u);
});

test('相同原句在两段出现时，来源问题的准确位置只指向第二处，不被details再扩大', () => {
  const original = '这是同样的错误原句。'; const narrative = `${original}\n\n${original}`;
  const start = narrative.lastIndexOf(original);
  const issue = { code: 'source_error', severity: 'high', message: '只指向第二处原句的隔离反馈。',
    ...exactSpan(narrative, original, start, 2), excerpt: original, details: [original] };
  const before = structuredClone(issue);
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [issue] } });
  assert.deepEqual(packet.program[0].paragraphs, [2]);
  assert.doesNotMatch(renderRepairNotes(packet), /P1/u);
  assert.deepEqual(issue, before);
});

test('双句关系保留同段和跨段的准确UTF16范围，重复原句不会定位到全部段落', () => {
  const original = '我看着同一面墙。'; const narrative = `${original}\n\n${original}`;
  const first = exactSpan(narrative, original, 0, 1);
  const second = exactSpan(narrative, original, narrative.lastIndexOf(original), 2);
  const packet = compileRepairPacket(narrative, {}, [{ kind: 'repeat', first, second,
    reason: '这是两个确切位置之间的重复反馈。' }]);
  assert.deepEqual(packet.progress[0].firstParagraphs, [1]);
  assert.deepEqual(packet.progress[0].secondParagraphs, [2]);
  assert.equal(packet.progress[0].unbound, undefined);
  const sameParagraph = '眼前有😀。我又看见😀。';
  const same = compileRepairPacket(sameParagraph, {}, [{ kind: 'repeat',
    first: exactSpan(sameParagraph, '眼前有😀。', 0, 1),
    second: exactSpan(sameParagraph, '我又看见😀。', sameParagraph.indexOf('我又'), 1),
    reason: '同段两句也应保留确切关系。' }]);
  assert.deepEqual(same.progress[0].firstParagraphs, [1]);
  assert.deepEqual(same.progress[0].secondParagraphs, [1]);
});

test('中文和emoji使用UTF16偏移，物性关系的有效位置也优先于重复fragment', () => {
  const original = '墙面出现错误。'; const parent = `😀引子。${original}`;
  const narrative = `${parent}\n\n${parent}`; const start = narrative.lastIndexOf(original);
  const detail = { ...exactSpan(narrative, original, start, 2), evidence: original, fragment: '错误',
    identity: '测试物性反馈', surface: '墙面', property: 'clean' };
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [{ code: 'source_error',
    severity: 'high', message: '原文逐字匹配，不能按Unicode码点错移。', unsupportedDetails: [detail] }] } });
  assert.deepEqual(packet.program[0].paragraphs, [2]);
  assert.deepEqual(packet.program[0].relations[0].paragraphs, [2]);
  assert.equal(packet.program[0].relations[0].surface, '墙面');
  assert.equal(narrative.slice(start, start + original.length), original);
});

test('失效或伪造的offset/hash不猜位置，问题和原始反馈仍完整保留为unbound', () => {
  const original = '重复反馈原句。'; const narrative = `前言。${original}\n\n${original}`;
  const valid = exactSpan(narrative, original, narrative.lastIndexOf(original), 2);
  const variants = [
    { ...valid, start: 0, end: original.length },
    { ...valid, start: narrative.length + 1, end: narrative.length + 1 + original.length },
    { ...valid, paragraphSha256: digest('过期父段') },
    { ...valid, paragraphStart: 0 },
    { ...valid, originalSha256: digest('伪造原句') },
    { ...valid, narrativeSha256: digest('另一份正文') },
  ];
  for (const span of variants) {
    const packet = compileRepairPacket(narrative, { qualityResult: { errors: [{ code: 'stale', severity: 'high',
      message: '过期范围不能消失，也不能假定位。', ...span, excerpt: original, details: [original] }] } },
    [{ kind: 'repeat', first: { original: '前言。', start: 0, end: 3 }, second: span,
      reason: '范围失效的关系依然是完整未定位反馈。' }]);
    assert.deepEqual(packet.program[0].paragraphs, []);
    assert.equal(packet.program[0].locationUnbound, true);
    assert.ok(packet.program[0].unboundDetails.includes(original));
    assert.deepEqual(packet.progress[0].secondParagraphs, []);
    assert.equal(packet.progress[0].unbound, true);
    assert.ok(packet.progress[0].unboundDetails.includes(original));
    assert.equal(packet.inputDefectCount, 2); assert.equal(packet.droppedDefectCount, 0);
    assert.match(renderRepairNotes(packet), /定位未确认/u);
  }
});

test('没有offset的旧零基段号和未定位反馈保留，不为精确定位删除其它独立问题', () => {
  const original = '重复的句子。'; const narrative = `${original}\n\n${original}\n\n另一个完整问题。`;
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [
    { code: 'legacy', severity: 'high', message: '旧反馈仍兼容。', details: [{ paragraphIndices: [2] }, original] },
    { code: 'other', severity: 'critical', message: '另一个高危反馈。', details: ['定位不到的独立反馈。'] },
    { code: 'located', severity: 'high', message: '一个精确定位仍可附带另一项明确问题。',
      ...exactSpan(narrative, original, narrative.lastIndexOf(original), 2), excerpt: original,
      details: [original, '另一个完整问题。'] },
  ] } });
  assert.deepEqual(packet.program[0].paragraphs, [1, 2, 3]);
  assert.ok(packet.program[1].unboundDetails.includes('定位不到的独立反馈。'));
  assert.deepEqual(packet.program[2].paragraphs, [2, 3]);
  assert.equal(packet.inputDefectCount, 3); assert.equal(packet.droppedDefectCount, 0);
});

test('关系整篇绑定过期时，内层仍逐字匹配也不能绕过外层失效', () => {
  const first = '第一句仍然相同。'; const second = '第二句也仍相同。';
  const narrative = `${first}\n\n${second}`;
  const packet = compileRepairPacket(narrative, {}, [{ kind: 'repeat',
    narrativeSha256: digest('另一份完整正文'),
    first: exactSpan(narrative, first, 0, 1),
    second: exactSpan(narrative, second, narrative.indexOf(second), 2),
    reason: '即使局部一样，也不能冒用另一份完整稿的关系。' }]);
  assert.deepEqual(packet.progress[0].firstParagraphs, []);
  assert.deepEqual(packet.progress[0].secondParagraphs, []);
  assert.equal(packet.progress[0].unbound, true);
  assert.ok(packet.progress[0].unboundDetails.includes(first));
  assert.ok(packet.progress[0].unboundDetails.includes(second));
});

test('来源问题整篇绑定失效后，嵌套合法offset和旧段号不能反向补成有效位置', () => {
  const original = '同样的反馈原句。'; const narrative = `${original}\n\n${original}`;
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [{ code: 'stale_owner', severity: 'high',
    message: '整篇归属已过期，不能由子记录覆盖。', narrativeSha256: digest('旧完整正文'),
    details: [{ ...exactSpan(narrative, original, narrative.lastIndexOf(original), 2), paragraphIndices: [1] }] }] } });
  assert.deepEqual(packet.program[0].paragraphs, []);
  assert.equal(packet.program[0].locationUnbound, true);
  assert.ok(packet.program[0].unboundDetails.includes(original));
  assert.equal(packet.inputDefectCount, 1); assert.equal(packet.droppedDefectCount, 0);
});

test('切在emoji代理项中间的伪offset不当作逐字有效位置', () => {
  const narrative = '😀在眼前。'; const original = narrative.slice(1, 2);
  const packet = compileRepairPacket(narrative, { qualityResult: { errors: [{ code: 'split_surrogate',
    severity: 'high', message: '损坏的UTF16位置只能保留反馈。', original, excerpt: original,
    start: 1, end: 2 }] } });
  assert.deepEqual(packet.program[0].paragraphs, []);
  assert.equal(packet.program[0].locationUnbound, true);
  assert.ok(packet.program[0].unboundDetails.includes(original));
});

test('v39补充来源保留非空触发、区域、远处主体与距离原链，不在投影前丢限定', () => {
  const narrative = '这是仅供接线核验的完整隔离原稿。';
  const source = { id: 'S1', text: '只有已标定的开关触发后，远处区域才出现紫光。',
    role: 'phase-knowledge', disposition: 'phase-not-triggered', conditions: '按下已标定的开关之后',
    activationRefs: [{ entryIndex: 3, text: 'activation-ref-must-remain-v39' }],
    region: 'unreached-region-must-remain-v39', location: '未抵达的仓库',
    distanceMeters: 800, distanceScopeReached: false,
    remoteSubject: 'remote-subject-must-remain-v39',
    distanceSourceRef: { entryIndex: 4, text: 'distance-lineage-must-remain-v39' } };
  const before = structuredClone(source);
  const prompt = buildSourceReviewRepairPrompt({ action: '观察', writingFacts: ['墙面是白色的。'] },
    { narrative }, { passed: false, qualityResult: { errors: [] } }, [], { sources: [source] }, [{ sourceIds: ['S1'] }]);
  for (const marker of [source.activationRefs[0].text, source.region, source.remoteSubject,
    source.distanceSourceRef.text, source.conditions, source.text]) assert.ok(prompt.includes(marker), marker);
  assert.match(prompt, /distanceScopeReached[^\n]*false/u);
  assert.equal(prompt.split(narrative).length - 1, 1);
  assert.deepEqual(source, before);
});

test('v39合法稀疏补充来源不被新增undefined字段变成投影失败', () => {
  const source = { id: 'S1', text: '只有触发条件满足后，该表面才会发出紫光。', role: 'conditional-knowledge' };
  const narrative = '这是完整保留的另一份隔离原稿。';
  const before = structuredClone(source);
  let prompt;
  assert.doesNotThrow(() => {
    prompt = buildSourceReviewRepairPrompt({ action: '观察', writingFacts: ['墙面是白色的。'] },
      { narrative }, { passed: false, qualityResult: { errors: [] } }, [], { sources: [source] }, [{ sourceIds: ['S1'] }]);
  });
  assert.ok(prompt.includes(source.text));
  assert.ok(prompt.includes(source.role));
  assert.equal(prompt.split(narrative).length - 1, 1);
  assert.deepEqual(source, before);
});
