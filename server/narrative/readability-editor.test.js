import test from 'node:test';
import assert from 'node:assert/strict';
import { READABILITY_EDITOR_SYSTEM, buildReadabilityEditorPrompt, verifiedReadabilityEdits } from './readability-editor.js';

test('编辑必须提供在原文中存在并真正改掉的具体句子，声称更好无效', () => {
  const before = '我知道桥的稳固来自空间规则。云下有什么，看不清。';
  const after = '桥还稳稳地撑着。云下有什么，看不清。';
  const edit = { kind: 'logic', quote: '我知道桥的稳固来自空间规则。', reason: '看不见地基，不能断言规则是支撑原因。' };
  assert.deepEqual(verifiedReadabilityEdits(before, after, [edit]), [edit]);
  assert.deepEqual(verifiedReadabilityEdits(before, before, [edit]), []);
  assert.deepEqual(verifiedReadabilityEdits(before, after, [{ ...edit, quote: '原文根本没有这句话。' }]), []);
  assert.deepEqual(verifiedReadabilityEdits(before, after, [{ ...edit, kind: 'score_100' }]), []);
});

test('编辑保留长度和动作规则，使用与初稿同一份条件过滤证据，不扩写怀旧', () => {
  const prompt = buildReadabilityEditorPrompt({ narrative: '测试原文。' }, {
    action: '观察门', result: '门关闭', levelFacts: { allowedFacts: ['门是红色。', '天色昏下去之后，门缝透出蓝光。'] },
    narrativeActionAuthority: { actionKind: 'observe', canRelocate: false, activeItems: [] },
  });
  assert.ok(READABILITY_EDITOR_SYSTEM.length < 520);
  assert.match(prompt, /保留原稿的段数和段落顺序/u);
  assert.match(prompt, /绝不能少于500/u);
  assert.match(prompt, /后文沿视线展开事实与人物理解/u);
  assert.match(prompt, /门是红色/u);
  assert.doesNotMatch(prompt, /门缝透出蓝光/u);
  assert.match(prompt, /不强加往事/u);
});

test('有记忆底稿不等于原稿必须加回忆，原稿已有的回忆也不固定起句或位置', () => {
  const card = { protagonist: { memoryCue: '记忆底稿：公司茶水间，杯壁水汽、同事抱怨加班；只用这些细节成段' },
    writingFacts: ['墙面铺着白瓷砖。'], levelFacts: { allowedFacts: [] } };
  const noMemory = buildReadabilityEditorPrompt({ narrative: '白色墙面延伸到远处。' }, card);
  assert.match(noMemory, /原稿没有受控回忆时不插入/u);
  assert.doesNotMatch(noMemory, /公司茶水间|记忆必须保留|以“我想起”引出/u);
  const authored = buildReadabilityEditorPrompt({ narrative: '我记起公司茶水间里杯壁的水汽，同事还在抱怨加班。' }, card);
  assert.match(authored, /可保留其自然口吻与位置/u);
  assert.match(authored, /公司茶水间/u);
  assert.doesNotMatch(authored, /记忆必须保留|其余每段3-5句/u);
});
