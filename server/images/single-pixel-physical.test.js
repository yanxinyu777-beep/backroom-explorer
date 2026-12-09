import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPixelObservationStore } from './pixel-observation-store.js';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { observeSinglePhysical, parseSinglePhysicalObservation, extractSinglePhysicalContent } from './single-pixel-physical.js';
import { extractFinalVisualReviewContent } from './scene-visual-review.js';

test('single original and its local copies request only one flat verdict, no story or expected fixture', async () => {
  const buffer = await readFile(new URL('../../test/fixtures/near-geometry-original-v1.img', import.meta.url));
  const observationStore = createPixelObservationStore({ directory: await mkdtemp(path.join(os.tmpdir(), 'single-physical-')) });
  let requests = 0;
  const options = { model: 'glm-4.1v-thinking-flash', maxTokens: 4096, observationStore,
    extractFinalContent: extractFinalVisualReviewContent,
    request: async (body) => {
      requests++;
      const texts = body.messages.flatMap((message) => typeof message.content === 'string' ? [message.content]
        : message.content.filter((item) => item.type === 'text').map((item) => item.text)).join('；');
      assert.doesNotMatch(texts, /卫生间|洗手台|洗手池|瓷砖|C-770|唯一场景材料/u);
      assert.match(texts, /不输出images数组或编号/u);
      assert.equal(body.messages[1].content.filter((item) => item.type === 'image_url').length, 3);
      return { choices: [{ message: { content: JSON.stringify({ observed: '组件有无法确认的连接和支撑。',
        framing: 'closeup', issues: ['连接不确定'], uncertain: true }) }, finish_reason: 'stop' }] };
    } };
  const first = await observeSinglePhysical(buffer, options);
  assert.equal(first.valid, false);
  const second = await observeSinglePhysical(buffer, options);
  assert.equal(second.valid, false); assert.equal(requests, 1, 'repeat pixels reuse observation, not another optimistic audit');
});

test('unknown image arrays and string fields cannot substitute for a complete flat verdict', () => {
  const parse = (value) => parseSinglePhysicalObservation(JSON.stringify(value), (raw) => raw);
  assert.throws(() => parse({ images: [] }), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parse({ observed: '形状正常。', issues: '', uncertain: false }), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parse({ observed: '形状正常。', issues: [], uncertain: 'false' }), { code: 'IMAGE_REVIEW_INVALID' });
  assert.equal(parse({ observed: '存在悬空零件。', framing: 'closeup', issues: [], uncertain: false }).valid, false);
  assert.equal(parse({ observed: '无悬空零件或错误形状。', framing: 'closeup', issues: [], uncertain: false }).valid, true);
  assert.throws(() => parseSinglePhysicalObservation('{"observed":"未连接","issues":["分离"],"uncertain":true}\n最终：{"observed":"正常","issues":[],"uncertain":false}', extractFinalVisualReviewContent), { code: 'IMAGE_REVIEW_INVALID' });
});

test('flat final diagnostic is kept independently of three-image parser, never the thinking prefix', () => {
  assert.equal(extractSinglePhysicalContent('<think>private</think>```json\n{"observed":"实际结论",bad}\n```'), '{"observed":"实际结论",bad}');
  assert.throws(() => extractSinglePhysicalContent('<think>incomplete'), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => extractSinglePhysicalContent('<think>one<think>nested</think>{}'), { code: 'IMAGE_REVIEW_INVALID' });
});
