import crypto from 'node:crypto';
import { extractCurrentVisualEvidence } from './current-scene-evidence.js';
import { sceneTextFingerprint } from '../../src/content-contract.js';
import { NEUTRAL_APPEARANCE_POLICY_VERSION } from '../narrative/creative-detail-policy.js';

export const IMAGE_SEMANTIC_CONTRACT_VERSION = 'local-pixel-semantic-v4-current-modifier-scope';

const COLOR_FAMILIES = Object.freeze({
  warm: ['红', '橙', '黄', '棕', '褐', '赭', '锈', '暖'],
  cool: ['蓝', '青', '绿', '冷'],
  neutral: ['黑', '白', '灰', '银'],
});

const SPACE_RULES = Object.freeze([
  ['corridor', /走廊|长廊|通道|甬道|巷道/u],
  ['room', /房间|室内|大厅|办公室|酒店|公寓/u],
  ['street', /街道|街区|人行道|路口|城镇/u],
  ['water', /泳池|水池|水面|水底|水下|水域|浅水/u],
  ['outdoor', /户外|室外|天空|荒漠|草原|森林|雪原/u],
  ['industrial', /工业|管道|阀门|锅炉|机房/u],
]);

const MATERIAL_RULES = Object.freeze([
  ['carpet', /地毯/u],
  ['tile', /瓷砖|方砖|釉面砖/u],
  ['water', /水体|水面|水底|浅水|池水/u],
  ['metal', /金属|铁门|铜板|管道|阀门/u],
  ['concrete', /混凝土|水泥/u],
  ['wood', /木质|木制|木板/u],
]);

const DETECTABLE_OBJECT_RULES = Object.freeze([
  ['window', /窗户|窗框|封堵窗|遮挡窗/u],
  ['carpet', /地毯/u],
  ['water', /泳池|水池|水面|水底|浅水/u],
  ['stairs', /楼梯|台阶|阶梯/u],
  ['pipes', /管道|阀门/u],
]);

function normalize(value = '') {
  return String(value ?? '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function digest(value = '') {
  return crypto.createHash('sha256').update(normalize(value)).digest('hex').slice(0, 24);
}

function unique(values = []) {
  return [...new Set(values.map(normalize).filter(Boolean))];
}

// Public canonical input for the server's SHA and the browser fingerprint.
// A source itinerary must bind to this same final text, not just a shorter
// drawing projection or a previous draft with the same turn number.
export function buildCurrentSceneFinalText(scene = {}) {
  return unique([
    scene.narrative, scene.situation, scene.statusText,
    ...(Array.isArray(scene.changed) ? scene.changed : []),
  ]).join('；');
}

export function currentSceneTextDigest(scene = {}) {
  return digest(buildCurrentSceneFinalText(scene));
}

// Match ordinary and streaming delivery routes for the same committed scene.
// Keep the historical exact route key; the full source/action hash is a
// further boundary in the approval and per-shot stores.
export function sceneImageRequestKey(runId, levelSlug, turnCount, levelTurn, scene = {}) {
  const digest = crypto.createHash('sha256').update([
    scene.narrative, scene.situation, scene.statusText, scene.transitionHint,
    ...(Array.isArray(scene.changed) ? scene.changed : []),
  ].filter(Boolean).join('|')).digest('hex').slice(0, 16);
  return `${runId}:${levelSlug}:${turnCount}:${levelTurn}:${digest}`;
}

function collectRuleIds(text, rules) {
  return rules.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
}

function collectColors(text) {
  // A character inside a plant's name is not a color assertion. Preserve the
  // original evidence; normalize only the palette projection.
  const paletteText = text.replace(/棕榈/gu, '植物');
  const matches = paletteText.match(/(?:暗|浅|深|灰|铁锈|工业|失温|褪色|病态)?(?:红|橙|黄|绿|蓝|青|紫|棕|褐|黑|白|灰)(?:色|调)?/gu) ?? [];
  return unique(matches).slice(0, 6);
}

function colorFamilies(colors = []) {
  const text = colors.join('');
  return Object.entries(COLOR_FAMILIES)
    .filter(([, markers]) => markers.some((marker) => text.includes(marker)))
    .map(([family]) => family);
}

/**
 * 构建图片与最终正文之间的不可变绑定。这里分别摘要最终正文与视觉事实，
 * 避免同层级、同回合编号在正文改变后继续命中旧图片。
 */
export function buildImageSemanticContract({
  levelSlug = '',
  narrative = '',
  situation = '',
  statusText = '',
  changed = [],
  currentEvidence = '',
  sourceEvidence = '',
  whitelistEvidence = '',
  visualBible = {},
  visibleEntityEvidence = '',
} = {}) {
  const finalText = buildCurrentSceneFinalText({ narrative, situation, statusText, changed });
  const visualFacts = unique([
    currentEvidence,
    whitelistEvidence,
    sourceEvidence,
    ...(visualBible?.palette ?? []),
    ...(visualBible?.materials ?? []),
    visualBible?.lighting,
    visualBible?.spatial,
  ]).join('；');
  const combined = normalize(currentEvidence) || normalize(whitelistEvidence)
    || extractCurrentVisualEvidence(narrative).map((item) => item.text).join('；') || visualFacts;
  const finalTextDigest = digest(finalText);
  const visualFactsDigest = digest(visualFacts);
  const colors = collectColors(combined);
  const entityEvidence = normalize(visibleEntityEvidence)
    .split(/[；\n]+/u).filter((part) => !/^(?:某|数名|两名|部分)流浪者|报告称|旧案例/u.test(part.trim())).join('；');
  const allowFigures = Boolean(entityEvidence)
    && /(?:实体|人影|人物|流浪者|窃皮者|无面灵|猎犬)/u.test(entityEvidence)
    && !/(?:未出现|不可见|没有|无实体|不表示.*眼前)/u.test(entityEvidence);

  return {
    version: IMAGE_SEMANTIC_CONTRACT_VERSION,
    appearancePolicyVersion: NEUTRAL_APPEARANCE_POLICY_VERSION,
    levelSlug: normalize(levelSlug),
    finalTextDigest,
    finalTextFingerprint: sceneTextFingerprint({ narrative, situation, statusText, changed }),
    visualFactsDigest,
    digest: digest(`${IMAGE_SEMANTIC_CONTRACT_VERSION}|${NEUTRAL_APPEARANCE_POLICY_VERSION}|${levelSlug}|${finalTextDigest}|${visualFactsDigest}`),
    colors,
    colorFamilies: colorFamilies(colors),
    spaceTypes: collectRuleIds(combined, SPACE_RULES),
    materials: collectRuleIds(combined, MATERIAL_RULES),
    keyObjects: collectRuleIds(combined, DETECTABLE_OBJECT_RULES),
    allowFigures,
    personPolicy: 'forbid',
    evidencePresent: Boolean(normalize(currentEvidence) || normalize(whitelistEvidence)),
  };
}

function luminance(r, g, b) {
  return (r * 0.299) + (g * 0.587) + (b * 0.114);
}

function classifyPixel(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  const warm = r > b + 18 && (r > g + 8 || g > b + 14);
  const cool = (b > r + 12) || (g > r + 16 && g > b - 12);
  const neutral = chroma < 24;
  const skin = r > 92 && g > 38 && b > 18 && r > g + 12 && r > b + 18
    && chroma > 22 && luminance(r, g, b) > 72 && luminance(r, g, b) < 232;
  const green = g > r + 16 && g > b + 8 && g > 42;
  return { warm, cool, neutral, skin, green, luma: luminance(r, g, b), chroma };
}

function sampleImage(image, columns = 64, rows = 64) {
  const samples = [];
  for (let sy = 0; sy < rows; sy += 1) {
    const y = Math.min(image.height - 1, Math.floor(((sy + 0.5) * image.height) / rows));
    for (let sx = 0; sx < columns; sx += 1) {
      const x = Math.min(image.width - 1, Math.floor(((sx + 0.5) * image.width) / columns));
      const offset = (y * image.width + x) * 4;
      const r = image.data[offset];
      const g = image.data[offset + 1];
      const b = image.data[offset + 2];
      samples.push({ sx, sy, r, g, b, ...classifyPixel(r, g, b) });
    }
  }
  return { samples, columns, rows };
}

function ratio(samples, predicate) {
  if (samples.length === 0) return 0;
  return samples.filter(predicate).length / samples.length;
}

function region(samples, rows, start, end) {
  return samples.filter((pixel) => pixel.sy >= rows * start && pixel.sy < rows * end);
}

function edgeDensity(grid) {
  let edges = 0;
  let comparisons = 0;
  const { samples, columns, rows } = grid;
  for (const pixel of samples) {
    if (pixel.sx + 1 < columns) {
      const right = samples[(pixel.sy * columns) + pixel.sx + 1];
      if (Math.abs(pixel.luma - right.luma) > 42) edges += 1;
      comparisons += 1;
    }
    if (pixel.sy + 1 < rows) {
      const below = samples[((pixel.sy + 1) * columns) + pixel.sx];
      if (Math.abs(pixel.luma - below.luma) > 42) edges += 1;
      comparisons += 1;
    }
  }
  return comparisons ? edges / comparisons : 0;
}

function largestComponent(grid, predicate) {
  const { samples, columns, rows } = grid;
  const mask = samples.map(predicate);
  const seen = new Uint8Array(mask.length);
  let largest = null;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let cursor = 0;
    let count = 0;
    let minX = columns;
    let maxX = 0;
    let minY = rows;
    let maxY = 0;
    while (cursor < queue.length) {
      const index = queue[cursor++];
      const x = index % columns;
      const y = Math.floor(index / columns);
      count += 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (const next of [index - 1, index + 1, index - columns, index + columns]) {
        if (next < 0 || next >= mask.length || seen[next] || !mask[next]) continue;
        const nextX = next % columns;
        if (Math.abs(nextX - x) > 1) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    const component = { count, minX, maxX, minY, maxY };
    if (!largest || component.count > largest.count) largest = component;
  }
  return largest;
}

function detectUnauthorizedFigure(grid) {
  const total = grid.samples.length;
  const skin = largestComponent(grid, (pixel) => pixel.skin);
  const skinRatio = skin ? skin.count / total : 0;
  const skinFaceLike = Boolean(
    skin
    && skinRatio >= 0.0007
    && skinRatio <= 0.045
    && skin.minY < grid.rows * 0.7
    && (skin.maxX - skin.minX + 1) >= 2
    && (skin.maxY - skin.minY + 1) >= 2,
  );

  const rowLuma = Array.from({ length: grid.rows }, (_, y) => {
    const row = grid.samples.slice(y * grid.columns, (y + 1) * grid.columns);
    return row.reduce((sum, pixel) => sum + pixel.luma, 0) / row.length;
  });
  const silhouette = largestComponent(grid, (pixel) =>
    pixel.luma < rowLuma[pixel.sy] - 58
    && pixel.sx > grid.columns * 0.12
    && pixel.sx < grid.columns * 0.88);
  const silhouetteRatio = silhouette ? silhouette.count / total : 0;
  const width = silhouette ? silhouette.maxX - silhouette.minX + 1 : 0;
  const height = silhouette ? silhouette.maxY - silhouette.minY + 1 : 0;
  const upright = Boolean(
    silhouette
    && silhouetteRatio >= 0.004
    && silhouetteRatio <= 0.07
    && height >= width * 1.8
    && silhouette.minY > grid.rows * 0.08
    && silhouette.maxY > grid.rows * 0.52
    && silhouette.minX > grid.columns * 0.15
    && silhouette.maxX < grid.columns * 0.85,
  );
  return { detected: skinFaceLike || upright, skinFaceLike, upright, skinRatio, silhouetteRatio };
}

function detectRectangularOpening(grid) {
  const { samples, columns, rows } = grid;
  let candidates = 0;
  for (let y = 5; y < rows - 12; y += 4) {
    for (let x = 4; x < columns - 10; x += 4) {
      const inside = samples[(y * columns) + x].luma;
      const right = samples[(y * columns) + Math.min(columns - 1, x + 8)].luma;
      const below = samples[(Math.min(rows - 1, y + 10) * columns) + x].luma;
      const outside = samples[(Math.max(0, y - 2) * columns) + Math.max(0, x - 2)].luma;
      if (Math.abs(inside - outside) > 48 && Math.abs(inside - right) < 34 && Math.abs(inside - below) < 34) {
        candidates += 1;
      }
    }
  }
  return candidates > 0;
}

/**
 * 纯本地、无网络、无付费视觉模型的像素语义门。它不声称识别任意物体，
 * 只对可稳定测量的高风险错配作硬拒绝：人物轮廓、冷暖主色、室内/水域、
 * 地毯/水面等关键材质，以及窗/地毯/水域等可检测对象。
 */
export function evaluateImageSemantics(pixelImage, contract = {}) {
  if (!pixelImage?.data || !contract?.evidencePresent) {
    return { valid: false, score: 0, issues: ['semantic_evidence_missing'], metrics: {} };
  }
  const grid = sampleImage(pixelImage);
  const lower = region(grid.samples, grid.rows, 0.58, 1);
  const upper = region(grid.samples, grid.rows, 0, 0.36);
  const warmCoverage = ratio(grid.samples, (pixel) => pixel.warm);
  const coolCoverage = ratio(grid.samples, (pixel) => pixel.cool);
  const neutralCoverage = ratio(grid.samples, (pixel) => pixel.neutral);
  const lowerWarmCoverage = ratio(lower, (pixel) => pixel.warm);
  const lowerWaterCoverage = ratio(lower, (pixel) => pixel.cool && pixel.luma > 45 && pixel.luma < 230);
  const upperSkyCoverage = ratio(upper, (pixel) => pixel.b > pixel.r + 18 && pixel.luma > 105);
  const structureEdges = edgeDensity(grid);
  const figure = detectUnauthorizedFigure(grid);
  const rectangularOpening = detectRectangularOpening(grid);
  const issues = [];

  if (!contract.allowFigures && figure.detected) issues.push('unauthorized_person_or_entity');
  if (contract.colorFamilies?.includes('warm') && warmCoverage < 0.16) issues.push('palette_warm_mismatch');
  if (
    contract.colorFamilies?.includes('warm')
    && !contract.colorFamilies?.includes('cool')
    && coolCoverage > warmCoverage + 0.16
  ) issues.push('palette_cool_intrusion');
  if (contract.colorFamilies?.includes('cool') && !contract.colorFamilies?.includes('neutral') && coolCoverage < 0.1) {
    issues.push('palette_cool_mismatch');
  }

  const expectsIndoor = contract.spaceTypes?.some((type) => ['corridor', 'room', 'industrial'].includes(type));
  if (expectsIndoor && upperSkyCoverage > 0.5 && structureEdges < 0.12) issues.push('space_type_not_indoor');
  if (contract.spaceTypes?.includes('water') && lowerWaterCoverage < 0.13) issues.push('space_type_water_missing');
  if (contract.spaceTypes?.includes('corridor') && structureEdges < 0.012) issues.push('space_type_corridor_missing');

  const materialMatches = {
    carpet: lowerWarmCoverage >= 0.12 && structureEdges >= 0.012,
    water: lowerWaterCoverage >= 0.13,
    tile: structureEdges >= 0.055 && neutralCoverage >= 0.12,
    metal: neutralCoverage >= 0.18 && structureEdges >= 0.035,
    concrete: neutralCoverage >= 0.24,
    wood: lowerWarmCoverage >= 0.1,
  };
  const requiredMaterials = contract.materials ?? [];
  if (requiredMaterials.length > 0 && !requiredMaterials.some((material) => materialMatches[material])) {
    issues.push('required_material_mismatch');
  }

  const objectMatches = {
    window: rectangularOpening,
    carpet: materialMatches.carpet,
    water: materialMatches.water,
    stairs: structureEdges >= 0.09,
    pipes: structureEdges >= 0.08 && neutralCoverage >= 0.14,
  };
  const keyObjects = contract.keyObjects ?? [];
  if (keyObjects.length > 0 && !keyObjects.some((object) => objectMatches[object])) {
    issues.push('key_object_missing');
  }

  return {
    valid: issues.length === 0,
    score: Math.max(0, 100 - issues.length * 35),
    issues,
    metrics: {
      warmCoverage,
      coolCoverage,
      neutralCoverage,
      lowerWarmCoverage,
      lowerWaterCoverage,
      upperSkyCoverage,
      structureEdges,
      figure,
      rectangularOpening,
      materialMatches,
      objectMatches,
    },
  };
}
