import crypto from 'node:crypto';
import sharp from 'sharp';

export const PIXEL_INSPECTION_VIEW_VERSION = 'native-near-overlapping-views-v1';
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** Source-free detail assistance for the near-shot. These are native pixels
 * from overlapping portions of the SAME original, never delivered as game
 * images. No resize/upscale/filter, invented bbox or expected object labels. */
export async function buildPixelInspectionViews(buffers) {
  const originalIndex = buffers.length - 1; const buffer = buffers[originalIndex];
  if (!Buffer.isBuffer(buffer)) throw new TypeError('ORIGINAL_PIXEL_BUFFER_REQUIRED');
  let info;
  try { info = await sharp(buffer, { failOn: 'error' }).metadata(); }
  catch { return []; } // Protocol-only test buffers do not certify real pixels.
  if (info.width < 256 || info.height < 256) return [];
  const width = Math.floor(info.width / 2); const height = Math.floor(info.height / 2);
  const left = Math.floor((info.width - width) / 2);
  const regions = [Math.floor(info.height / 4), info.height - height]
    .map((top) => ({ left, top, width, height }));
  const result = [];
  for (const [region, roi] of regions.entries()) {
    const pixels = await sharp(buffer, { failOn: 'error' }).extract(roi).png().toBuffer();
    result.push({ originalIndex, region, roi, assetHash: sha(buffer), inspectionHash: sha(pixels), pixels,
      version: PIXEL_INSPECTION_VIEW_VERSION, inspectionOnly: true });
  }
  return result;
}
export const inspectionViewReceipts = (views) => views.map(({ pixels, ...receipt }) => receipt);

export async function validatePixelInspectionViews(receipts, buffers) {
  const actual = inspectionViewReceipts(await buildPixelInspectionViews(buffers));
  return JSON.stringify(receipts) === JSON.stringify(actual);
}
