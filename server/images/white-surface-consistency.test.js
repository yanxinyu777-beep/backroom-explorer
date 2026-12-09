import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { assessWhiteSurfaceConsistency, whiteSurfacePolicy, imageWhitePoint } from './white-surface-consistency.js';
const evidence = '房间的瓷砖墙面是洁白的，白光覆盖整个房间。';
const picture = (rgb) => sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();

test('same white material under differing exposure remains coherent, not rejected for brightness', async () => {
  const buffers = await Promise.all([[150,150,150], [200,200,200], [235,235,235]].map(picture));
  const result = await assessWhiteSurfaceConsistency(buffers, { evidence });
  assert.equal(result.applicable, true); assert.deepEqual(result.outliers, []);
});
test('two neutral white views identify a clear golden-light outlier without using model prose', async () => {
  const buffers = await Promise.all([[200,200,200], [215,215,215], [235,205,155]].map(picture));
  const result = await assessWhiteSurfaceConsistency(buffers, { evidence });
  assert.deepEqual(result.outliers, [2]);
  assert.match(result.issues[0], /明显不一致/u);
});
test('legitimate mixed or changed lighting is not forced into a neutral-white rule', () => {
  assert.equal(whiteSurfacePolicy(`${evidence}另一处有暖黄灯光。`), false);
  assert.equal(whiteSurfacePolicy(`${evidence}灯光当前为蓝色。`), false);
  assert.equal(whiteSurfacePolicy('夕阳照着白色瓷砖。'), false);
});
test('insufficient common white pixels and clipping remain unavailable evidence, not a fabricated pass', async () => {
  const dark = await picture([20,30,25]); const clipped = await picture([255,255,255]);
  assert.equal((await imageWhitePoint(dark)).available, false);
  assert.equal((await imageWhitePoint(clipped)).available, false);
  const result = await assessWhiteSurfaceConsistency([dark,dark,dark], { evidence });
  assert.equal(result.applicable, false); assert.ok(result.points.every((point) => !point.available));
});
