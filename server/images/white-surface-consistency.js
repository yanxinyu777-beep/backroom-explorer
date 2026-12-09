import sharp from 'sharp';

// Supplementary pixel evidence, not a replacement for object/geometry review.
// Only a stationary scene with a single explicit white-light policy applies;
// different itinerary nodes or genuinely mixed-source light are not compared.
export function whiteSurfacePolicy(evidence = '') {
  return /白光|白色(?:的)?灯光|白色(?:的)?照明/u.test(evidence)
    && /白.{0,8}(?:瓷砖|墙面)|(?:瓷砖|墙面).{0,16}(?:洁白|白色)/u.test(evidence)
    && !/(?:暖|黄|橙|红|蓝|绿)[^。；]{0,8}(?:光|灯)|(?:光|灯)[^。；]{0,18}(?:暖|黄|橙|红|蓝|绿)|不同.{0,6}(?:光|照明)/u.test(evidence);
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
export async function imageWhitePoint(buffer) {
  let pixels; let width; let height;
  try {
    const result = await sharp(buffer, { failOn: 'error' }).resize(128, 128, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    pixels = result.data; ({ width, height } = result.info);
    if (result.info.channels !== 3) return { available: false, reason: 'unsupported_channels' };
  } catch { return { available: false, reason: 'unavailable_pixels' }; }
  const ratios = [[], [], []];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (x > width * .65 && y > height * .85) continue; // Allowed corner label is not a wall.
    const offset = (y * width + x) * 3; const rgb = [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
    const max = Math.max(...rgb); const min = Math.min(...rgb);
    if (min < 120 || max >= 250 || max - min > 90) continue;
    const sum = rgb.reduce((a, b) => a + b, 0);
    rgb.forEach((value, channel) => ratios[channel].push(value / sum));
  }
  const fraction = ratios[0].length / (width * height);
  if (ratios[0].length < 256 || fraction < .12) return { available: false, reason: 'insufficient_common_white_surface', fraction };
  return { available: true, fraction, chromaticity: ratios.map(median) };
}

export async function assessWhiteSurfaceConsistency(buffers, { evidence = '', threshold = .055 } = {}) {
  if (!whiteSurfacePolicy(evidence) || buffers.length !== 3) return { applicable: false, outliers: [], issues: [] };
  const points = await Promise.all(buffers.map(imageWhitePoint));
  if (!points.every((point) => point.available)) return { applicable: false, points, outliers: [], issues: [] };
  const distance = (a, b) => Math.hypot(...a.chromaticity.map((value, index) => value - b.chromaticity[index]));
  const pairs = [[0, 1], [0, 2], [1, 2]].map(([a, b]) => ({ a, b, distance: distance(points[a], points[b]) }));
  const coherent = pairs.filter((pair) => pair.distance <= threshold);
  if (coherent.length === 1) {
    const pair = coherent[0]; const index = [0, 1, 2].find((value) => value !== pair.a && value !== pair.b);
    return { applicable: true, points, pairs, threshold, outliers: [index],
      issues: ['同一白光场景中，该图共有白色表面的色调与另外两张明显不一致'] };
  }
  if (!coherent.length) return { applicable: true, points, pairs, threshold, outliers: [0, 1, 2],
    issues: ['三图共有白色表面色调不一致，无法选择可靠的同场照明锚点'] };
  return { applicable: true, points, pairs, threshold, outliers: [], issues: [] };
}
