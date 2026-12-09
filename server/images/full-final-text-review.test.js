import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { reviewSceneImageSet, reviewPixelGroundedSceneImageSet, validateStoredSceneReview,
  VISUAL_REVIEW_VERSION, VISUAL_REVIEW_MODEL } from './scene-visual-review.js';
import { NEUTRAL_APPEARANCE_IMAGE_RULE } from '../narrative/creative-detail-policy.js';

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const isolated = () => ({
  evidence: '白色瓷砖空房间，白光照在墙面。',
  amendmentStore: { read: async () => [] },
  observationStore: { read: async () => null, record: async () => {} },
  cooldown: { ready: async () => {}, defer: () => 0 },
});
const buffers = () => [0, 1, 2].map(index => Buffer.from(`full-text-protocol-only-${index}-${crypto.randomUUID()}`));
const verdict = () => ({ images: [0, 1, 2].map(index => ({ index,
  observed: '白色瓷砖空房间，没有人物或其他物件。', counts: {}, issues: [], uncertain: false })), setIssues: [] });
const response = content => ({ ok: true, status: 200, json: async () => ({
  choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
}) });
const withKey = async work => {
  const previous = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'offline-full-final-text-protocol-only';
  try { return await work(); }
  finally { if (previous === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previous; }
};

test('最终联合请求实际包含完整最终稿，包括2600字符以后的正文，不以视觉摘句代替全文', async () => withKey(async () => {
  const finalText = `${'我仍站在白色房间里，想着没交完的报表。'.repeat(180)}最后一处墙面已经变成深蓝色。`;
  const requests = [];
  const result = await reviewSceneImageSet(buffers(), { ...isolated(), finalText,
    fetchImpl: async (_url, options) => { requests.push(JSON.parse(options.body)); return response(verdict()); },
  });
  assert.equal(result.valid, true); assert.equal(requests.length, 1);
  const text = requests[0].messages[1].content.filter(part => part.type === 'text').map(part => part.text).join('\n');
  assert.ok(text.includes(finalText));
  assert.ok(text.includes(NEUTRAL_APPEARANCE_IMAGE_RULE));
  assert.match(text, /回忆|往事/u); assert.match(text, /类比|比较/u); assert.match(text, /计划|设想/u);
  assert.equal(result.fullFinalTextHash, sha(finalText));
}));

test('同图片同视觉摘句但全文不同，必须重新实际联合审查，不能仅把全文哈希贴到旧批准', async () => withKey(async () => {
  const originals = buffers(); let calls = 0;
  const options = { ...isolated(), fetchImpl: async () => { calls++; return response(verdict()); } };
  const firstText = '眼前是白色房间。我想起从前公司的蓝色会议室。';
  const secondText = '眼前是白色房间。我想起从前公司的红色会议室。';
  const first = await reviewSceneImageSet(originals, { ...options, finalText: firstText });
  const second = await reviewSceneImageSet(originals, { ...options, finalText: secondText });
  assert.equal(calls, 2); assert.equal(first.fullFinalTextHash, sha(firstText)); assert.equal(second.fullFinalTextHash, sha(secondText));
  assert.equal((await reviewSceneImageSet(originals, { ...options, finalText: secondText })).fullFinalTextHash, sha(secondText));
  assert.equal(calls, 2);
}));

test('生产pixelFirst缺少全文或超限全文在任何观察与HTTP前拒绝，绝不把摘句当全文', async () => withKey(async () => {
  for (const finalText of [undefined, '', '   ', '甲'.repeat(10001)]) {
    let calls = 0;
    await assert.rejects(reviewPixelGroundedSceneImageSet(buffers(), { ...isolated(), finalText,
      physicalObserver: async () => { calls++; assert.fail('missing full text cannot enter physical review'); },
      openingObserver: async () => { calls++; assert.fail('missing full text cannot enter opening review'); },
      fetchImpl: async () => { calls++; assert.fail('missing full text cannot send provider request'); },
    }), { code: 'IMAGE_REVIEW_INPUT' });
    assert.equal(calls, 0);
  }
}));

test('新全文不能借仅有当前version和valid的旧摘要批准，也不能借别篇全文的实际审校SHA', async () => {
  const originals = buffers(); const finalText = '白色瓷砖空房间。我想起公司的玻璃窗。';
  const previous = { ...verdict(), valid: true, model: VISUAL_REVIEW_MODEL, version: VISUAL_REVIEW_VERSION };
  for (const fullFinalTextHash of [undefined, sha('另一份全文')]) {
    await assert.rejects(validateStoredSceneReview({ ...previous, fullFinalTextHash }, originals,
      { ...isolated(), finalText }), { code: 'IMAGE_REVIEW_INVALID' });
  }
});

test('往事和计划完整送审但不授权当前图多画窗户、盆栽或随身物，现景负证据仍拒绝', async () => withKey(async () => {
  const finalText = '眼前是白色瓷砖空房间。我想起以前公司窗边的盆栽，盼着以后还能回去。杏仁水还在背包里。';
  const actual = verdict(); actual.images[0].observed = '白色瓷砖房间里，窗户旁摆着一盆盆栽。';
  const result = await reviewSceneImageSet(buffers(), { ...isolated(), finalText,
    fetchImpl: async (_url, options) => {
      assert.ok(JSON.stringify(JSON.parse(options.body).messages).includes(finalText));
      return response(actual);
    },
  });
  assert.equal(result.valid, false);
  assert.match(result.images[0].issues.join('；'), /窗户|盆栽/u);
  assert.equal(result.fullFinalTextHash, sha(finalText));
}));
