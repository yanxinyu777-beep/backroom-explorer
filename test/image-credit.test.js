import test from 'node:test';
import assert from 'node:assert/strict';
import { imageParagraphSlots, layoutNarrativeImages, readSourceImageCredit } from '../src/image-credit.js';

const credit = { imageLicenseVerified: true, permissionScope: 'this-image', creator: '作者',
  creatorLink: 'https://creator.example/profile', sourcePage: 'https://source.example/level',
  license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  modifications: '未修改原始像素' };

test('原图署名包含具体作者、原页、许可和改动，不能用整站页脚替代', () => {
  assert.deepEqual(readSourceImageCredit({ credit }), credit && {
    creator: credit.creator, creatorLink: credit.creatorLink, sourcePage: credit.sourcePage,
    license: credit.license, licenseUrl: credit.licenseUrl, modifications: credit.modifications });
  assert.equal(readSourceImageCredit({ credit: { ...credit, permissionScope: 'site-footer' } }), null);
  assert.equal(readSourceImageCredit({ credit: { ...credit, imageLicenseVerified: false } }), null);
  assert.equal(readSourceImageCredit({}), null);
});

test('信用链接不接受脚本或含凭据地址', () => {
  assert.equal(readSourceImageCredit({ credit: { ...credit, sourcePage: 'javascript:alert(1)' } }), null);
  assert.equal(readSourceImageCredit({ credit: { ...credit, licenseUrl: 'https://password:secret@example.test/license' } }), null);
  assert.equal(readSourceImageCredit({ credit: { ...credit, creatorLink: 'javascript:alert(1)' } }).creatorLink, '');
});

test('行程图按已验证正文段落位置放置，不按全文平均分配或猜无绑定图', () => {
  const images = [0, 3, 7].map((paragraphStart) => ({ mode: 'source-itinerary', narrativeBinding: { paragraphStart } }));
  assert.deepEqual(imageParagraphSlots(images, 8), [0, 3, 7]);
  assert.deepEqual(imageParagraphSlots([{ mode: 'source-itinerary' }], 8), [null]);
  assert.deepEqual(imageParagraphSlots([{}, {}, {}], 8), [0, 4, 6]);
});

test('一段、两段正文也按顺序各展示三个不同原图，不拆改正文、不重复原图', () => {
  const images = ['wide', 'detail', 'near'].map(id => ({ id, url: `/fixtures/${id}`, assetHash: `${id}-sha` }));
  const two = layoutNarrativeImages('第一段没有变化。\n\n第二段还是原文。', images);
  assert.deepEqual(two.map(({ text, imageIndices }) => [text, imageIndices]), [['第一段没有变化。', [0]], ['第二段还是原文。', [1, 2]]]);
  assert.deepEqual(layoutNarrativeImages('一整段原文。', images).map(({ imageIndices }) => imageIndices), [[0, 1, 2]]);
  assert.deepEqual(layoutNarrativeImages('一整段原文。', [...images, { id: 'alias', assetHash: images[0].assetHash }])
    .map(({ imageIndices }) => imageIndices), [[0, 1, 2]]);
  assert.deepEqual(layoutNarrativeImages('  ', images), []);
});

test('行程图与软换行共存时仍要求真实段落的精确 UTF-16 范围，无效行程图不挪位置', () => {
  const first = '起点 🌊\n还在起点。'; const second = '已经走到途中。'; const third = '到达终点。';
  const body = `${first}\n\n${second}\n\n${third}`;
  const frames = [first, second, third].map((text, i) => ({ id: `route-${i}`, visualReviewMode: 'source-itinerary',
    narrativeBinding: { paragraphStart: i, paragraphEnd: i + 1, start: body.indexOf(text), end: body.indexOf(text) + text.length } }));
  assert.deepEqual(layoutNarrativeImages(body, frames).map(({ text, imageIndices }) => [text, imageIndices]),
    [[first, [0]], [second, [1]], [third, [2]]]);
  for (const bad of [{ ...frames[1].narrativeBinding, start: 0 }, { paragraphStart: 1 },
    { paragraphStart: 1, paragraphEnd: 999, start: frames[1].narrativeBinding.start }]) {
    const invalid = [frames[0], { ...frames[1], narrativeBinding: bad }, frames[2]];
    assert.deepEqual(layoutNarrativeImages(body, invalid).map(({ imageIndices }) => imageIndices), [[0], [], [2]]);
  }
});
