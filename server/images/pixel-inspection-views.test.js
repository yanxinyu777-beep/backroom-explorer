import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import { buildPixelInspectionViews, inspectionViewReceipts, validatePixelInspectionViews } from './pixel-inspection-views.js';
import { photographicFocusHint, photographicSceneCoreHint } from './photographic-focus.js';

test('native inspection copies preserve original pixels and SHA; they are not game photographs', async () => {
  const buffer = await readFile(new URL('../../test/fixtures/near-geometry-original-v1.img', import.meta.url));
  const originalHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const views = await buildPixelInspectionViews([buffer, buffer, buffer]);
  assert.equal(views.length, 2);
  for (const view of views) {
    assert.equal(view.originalIndex, 2); assert.equal(view.assetHash, originalHash); assert.equal(view.inspectionOnly, true);
    const info = await sharp(view.pixels).metadata();
    assert.equal(info.width, 512); assert.equal(info.height, 512);
    const expected = await sharp(buffer).extract(view.roi).raw().toBuffer();
    assert.deepEqual(await sharp(view.pixels).raw().toBuffer(), expected, 'no resize, filter, re-generation or pixel edits');
  }
  const receipts = inspectionViewReceipts(views);
  assert.ok(await validatePixelInspectionViews(receipts, [buffer, buffer, buffer]));
  receipts[0].roi.left++;
  assert.equal(await validatePixelInspectionViews(receipts, [buffer, buffer, buffer]), false);
  assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'), originalHash);
});

test('focus hints identify fixture framing globally without deleting fixtures or overriding explicit absence', () => {
  assert.match(photographicFocusHint('洗手台', '房间里有洗手台。'), /台盆完整轮廓及盆内部分/u);
  assert.equal(photographicFocusHint('洗手台', '该洗手台没有台盆。'), '');
  assert.equal(photographicFocusHint('棕榈', '岛上只有一棵棕榈。'), '');
  assert.doesNotMatch(photographicFocusHint('洗手台', '房间里有洗手台。'), /镜子|浴缸|纸片|C-770|无字瓶/u);
  assert.match(photographicSceneCoreHint(['洗手台', '浴缸']), /两件独立设施/u);
  assert.doesNotMatch(photographicSceneCoreHint(['海面', '岛屿']), /浴缸|台盆/u);
});
