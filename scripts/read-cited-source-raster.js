import sharp from 'sharp';

const formats = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };

// Only called on *already source-bound* requests in the fixed import plan,
// never on a caller URL or by the public image proxy. Wiki attachments can
// arrive as downloads. Prove they're a single decodable raster before saving
// their exact bytes. A generic MIME or HTTP 200 is not evidence of a photo.
export async function readCitedSourceRaster(response, maxBytes) {
  const type = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
  if (response.status !== 200 || ![...Object.values(formats), 'application/octet-stream'].includes(type)) {
    await response.body?.cancel();
    return {hold: response.status >= 300 && response.status < 400 ? 'redirect-not-followed' : 'not-native-image'};
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > maxBytes) return {hold:'outside-image-byte-limit'};
  try {
    const image = sharp(buffer, {failOn:'error',limitInputPixels:40_000_000});
    const info = await image.metadata();
    const detected = formats[info.format];
    if (!detected || (info.pages ?? 1) !== 1 || (type !== 'application/octet-stream' && type !== detected)) {
      return {hold:'not-a-single-matching-raster'};
    }
    await image.resize(16, 16, {fit:'inside'}).raw().toBuffer();
    return {buffer, type:detected};
  } catch {
    return {hold:'undecodable-source-raster'};
  }
}
