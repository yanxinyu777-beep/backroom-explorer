import test from 'node:test';
import assert from 'node:assert/strict';
import { applyImageRetryFeedback, recordImageRejection, clearImageRejection, incompleteImageSet } from './retry-feedback.js';
import { buildStableGeneratedPromptSpecs } from '../backrooms.js';
import { classifyError, createApp } from '../index.js';

test('数量不清应提高辨识度，已有植物和海岛不能被重试指令删掉', () => {
  const spec = { slot: 0, prompt: '只有一颗棕榈的沙砾海岛，海面平整。', visualSpec: { semanticContract: { allowFigures: false } } };
  recordImageRejection('island-corrections', 0, ['visible_count_uncertain', 'unauthorized_plant', 'flat_water_mismatch', 'space_type_invented_city']);
  const fixed = applyImageRetryFeedback(spec, 'island-corrections');
  assert.match(fixed.prompt, /只保留正文已有植物/u);
  assert.match(fixed.prompt, /关键物件边界清楚/u);
  assert.match(fixed.prompt, /不画波浪/u);
  assert.match(fixed.prompt, /不添加城市建筑/u);
  assert.doesNotMatch(fixed.prompt, /不放盆栽或绿植/u);
  assert.equal(applyImageRetryFeedback(spec, 'island-corrections').prompt, fixed.prompt);
});

test('局部构造问题改变下一次取景指令，不删掉用品、不添其他场景对象或堆叠反馈', () => {
  const spec = { slot: 2, prompt: '白色洗手台近景，台面有洗护用品。', visualSpec: { focusObject: '洗手台', semanticContract: { digest: 'same-final-body' } } };
  recordImageRejection('geometry-correction', 2, ['physical_geometry_uncertain']);
  const corrected = applyImageRetryFeedback(spec, 'geometry-correction');
  assert.match(corrected.prompt, /连接与支撑连续完整/u);
  assert.ok(corrected.prompt.startsWith(spec.prompt));
  assert.equal(corrected.visualSpec.semanticContract.digest, 'same-final-body');
  assert.equal(applyImageRetryFeedback(spec, 'geometry-correction').prompt, corrected.prompt);
  assert.equal(applyImageRetryFeedback({ ...spec, slot: 0 }, 'geometry-correction').prompt, spec.prompt);
  assert.doesNotMatch(corrected.prompt, /删除|省略|没有瓶|只画空|模糊/u);
});

test('缺失槽位读取其真实失败原因，提示定向变化且不污染事实绑定或其他镜头', () => {
  const specs = buildStableGeneratedPromptSpecs({ slug: 'arbitrary', label: '测试层', gallery: [] }, {
    narrative: '亭内铺着木板，木柱支撑低矮的屋檐。楼梯通向亭外。',
  });
  const key = 'feedback-test';
  assert.match(specs[2].prompt, /可见材质：木板/);
  recordImageRejection(key, 2, ['图片语义不符：required_material_mismatch', 'key_object_missing']);
  const revised = applyImageRetryFeedback(specs[2], key);
  assert.notEqual(revised.prompt, specs[2].prompt);
  assert.match(revised.prompt, /清晰展示已有材质：木板/);
  assert.match(revised.prompt, /楼梯\/台阶.*可辨识/);
  assert.deepEqual(revised.visualSpec.semanticContract, specs[2].visualSpec.semanticContract);
  assert.equal(applyImageRetryFeedback(specs[0], key), specs[0]);
  assert.equal(applyImageRetryFeedback(specs[2], 'other-scene'), specs[2]);
  assert.equal(applyImageRetryFeedback(specs[2], key).prompt, revised.prompt);
  assert.ok(revised.prompt.length < 1500);
  assert.ok(revised.prompt.startsWith(specs[2].prompt), '实际场景必须保留在抽象纠正指令之前');
  const failure = classifyError(incompleteImageSet(key, 2));
  assert.equal(failure.retryable, true);
  assert.equal(failure.verifiedCount, 2);
  assert.match(failure.detail, /2\/3.*材质不匹配.*关键物件未呈现/);
  clearImageRejection(key, 2);
  assert.deepEqual(incompleteImageSet(key, 3).imageReasons, []);
});

test('反馈只保留已知原因，实体画面许可不是人物许可，不放过人物误检', () => {
  const spec = { slot: 1, prompt: '白色房间', visualSpec: { semanticContract: { allowFigures: false } } };
  recordImageRejection('person', 1, ['unauthorized_person_detected', 'secret upstream detail']);
  assert.match(applyImageRetryFeedback(spec, 'person').prompt, /不得出现人物/);
  assert.doesNotMatch(incompleteImageSet('person', 2).imageReasons.join(), /secret/);
  const authorized = { ...spec, visualSpec: { semanticContract: { allowFigures: true } } };
  assert.match(applyImageRetryFeedback(authorized, 'person').prompt, /不得出现人物/u);
  assert.equal(applyImageRetryFeedback(authorized, 'person').visualSpec.semanticContract.allowFigures, true);
});
test('early local source veto and joint reviewer use one defect-code mapping, so known windows change only the failed slot prompt', () => {
  const spec = { slot: 0, prompt: '封闭的白瓷砖房间，室内灯光。', visualSpec: { semanticContract: { digest: 'same-current-source-and-prose' } } };
  recordImageRejection('early-local-known-window', 0, ['观测到无依据窗户，当前场景没有依据']);
  const corrected = applyImageRetryFeedback(spec, 'early-local-known-window');
  assert.match(corrected.prompt, /完整的连续墙面，光线仅来自所述光源/u);
  assert.deepEqual(corrected.visualSpec, spec.visualSpec);
  assert.equal(applyImageRetryFeedback({ ...spec, slot: 1 }, 'early-local-known-window').prompt, spec.prompt);
  assert.match(incompleteImageSet('early-local-known-window', 2).imageReasons.join('；'), /无依据窗户/u);
});
test('local label/hold evidence errors are not an unavailable remote provider or a reason to redraw', () => {
  for (const code of ['IMAGE_REVIEW_LABEL_EVIDENCE_INVALID', 'IMAGE_REVIEW_HOLD_CORRUPT']) {
    const result = classifyError(Object.assign(new Error('private local inspection details'), { code }));
    assert.equal(result.error, 'image_review_evidence_invalid'); assert.equal(result.retryable, false);
    assert.match(result.detail, /检测记录.*不.*匹配|检测记录不完整/u);
    assert.doesNotMatch(result.detail, /private|上游服务暂时不可用|复核服务未就绪/u);
  }
});

test('真实补图HTTP失败返回已验收数量和原因，不吞成200空图片或泛化上游错误', async () => {
  recordImageRejection('route-feedback', 2, ['required_material_mismatch']);
  const app = createApp({ logger: { error() {}, warn() {}, log() {} }, services: {
    buildSceneImages: async () => { throw incompleteImageSet('route-feedback', 2); },
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/images/regenerate-scene`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentLevel: { slug: 'test' }, currentScene: { narrative: '楼梯铺着木板。' } }),
    });
    const payload = await response.json();
    assert.equal(response.status, 422);
    assert.equal(payload.retryable, true);
    assert.equal(payload.verifiedCount, 2);
    assert.match(payload.detail, /材质不匹配/);
  } finally {
    server.closeIdleConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
