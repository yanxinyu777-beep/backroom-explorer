// Declarative art recipe. Source facts and invented geometry are kept separate.
export const FIXTURE_GEOMETRY_VERSION = 'flat-supported-continuous-shoulder-small-bevel-v2';
export const recipe = Object.freeze({
  version: 'offline-room-photography-v1',
  source: { key: 'level-c-770', canon: 'wikidot', sourceId: 'wikidot-cn',
    url: 'https://backrooms-wiki-cn.wikidot.com/level-c-770',
    archiveHash: 'd34472a246f7d76fd916a87d0bd0bb1ee422f04b3ebbc729ed36a4952c1b09ad',
    entryIndices: [9, 11], phase: 'before-bathing',
    facts: ['封闭约11平方米卫生间', '光滑洁白的墙面瓷砖', '瓷砖的稀薄水雾与凝结水珠', '温和白光', '洗手台和下方柜子', '浴缸', '无标签白色包装的洗护用品'],
  },
  interpretation: { room: [3.2, 2.7, 3.4375],
    disclosure: '器具尺寸、布局、地面材质、灯具造型及摄影均为美术解释，不是文档事实。',
    fixtureGeometryVersion: FIXTURE_GEOMETRY_VERSION,
    fixtureDisclosure: '盆口厚度、柜边1.5至3毫米倒角、平底洗护瓶与龙头弧弯是美术造型；文档不提供这些产品尺寸。盆口仍为封闭半椭球壳的平切环，尚非圆润实物翻边。',
    unsupportedExcluded: ['windows', 'mirrors', 'shower', 'plants', 'people', 'decorations', 'printed-labels'],
  },
  light: { centre: [0, 2.693, -0.10], halfSize: [0.54, 0.45], radiance: [13.5, 13.5, 13.5] },
  cameras: [
    { id: '01-wide', label: '同场景全景', position: [1.37, 1.88, 1.61], target: [-0.08, 0.62, -0.37], fov: 73 },
    { id: '02-tile-detail', label: '同场景瓷砖凝露特写', position: [-0.13, 1.12, -0.91], target: [0.02, 1.09, -1.718], fov: 39 },
    { id: '03-basin', label: '同场景洗手台近景', position: [0.94, 1.61, 0.00], target: [0.73, 0.88, -1.10], fov: 49 },
  ],
});

export function buildScene() {
  const objects = [];
  // type: 1 box, 2 ellipsoid, 3 elliptical ceramic bowl, 4 capsule,
  //       5 flat-ended cylinder, 6 rounded box (b = OUTER half size).
  // mat: 0 glazed porcelain, 1 chrome, 2 white polymer, 3 cabinet,
  //      4 dark drain, 5 optically clear condensation, 6 light fixture rim.
  const box = (name, p, half, mat = 0) => objects.push({ name, type: 1, a: p, b: half, c: [0, 0, 0], mat });
  const roundedBox = (name, p, half, radius, mat = 0) => objects.push({ name, type: 6, a: p, b: half, c: [radius, 0, 0], mat });
  const ellipsoid = (name, p, r, mat = 0) => objects.push({ name, type: 2, a: p, b: r, c: [0, 0, 0], mat });
  const bowl = (name, p, outer, inner) => objects.push({ name, type: 3, a: p, b: outer, c: inner, mat: 0 });
  const pipe = (name, start, end, radius, mat = 1) => objects.push({ name, type: 4, a: start, b: end, c: [radius, 0, 0], mat });
  const cylinder = (name, start, end, radius, mat = 1) => objects.push({ name, type: 5, a: start, b: end, c: [radius, 0, 0], mat });
  const quarterBend = (name, centre, from, to, radius, tubeRadius) => {
    // Four tangent-connected round pipe segments approximate a common formed
    // bend. This is one fixture's geometry, not four extra source props.
    const point = angle => centre.map((v, axis) => v + radius * (from[axis] * Math.cos(angle) + to[axis] * Math.sin(angle)));
    for (let i = 0; i < 4; i++) pipe(`${name}-${i}`, point(i * Math.PI / 8), point((i + 1) * Math.PI / 8), tubeRadius);
  };

  // The two halves of each bowl are actual closed, connected surfaces.
  bowl('bath', [-0.80, 0.66, -0.14], [0.528, 0.615, 1.02], [0.495, 0.570, 0.984]);
  roundedBox('bath-plinth', [-0.80, 0.0265, -0.14], [0.17, 0.0265, 0.41], 0.003);
  ellipsoid('bath-drain', [-0.80, 0.092, -0.14], [0.033, 0.003, 0.033], 1);
  cylinder('bath-tap-foot', [-1.39, 0, -0.58], [-1.39, 0.012, -0.58], 0.060);
  cylinder('bath-tap-column', [-1.39, 0.010, -0.58], [-1.39, 0.815, -0.58], 0.023);
  quarterBend('bath-tap-bend', [-1.34, 0.815, -0.58], [-1, 0, 0], [0, 1, 0], 0.05, 0.023);
  pipe('bath-tap-spout', [-1.34, 0.865, -0.58], [-1.17, 0.865, -0.58], 0.023);
  cylinder('bath-tap-outlet', [-1.17, 0.865, -0.58], [-1.17, 0.812, -0.58], 0.024);
  cylinder('bath-tap-aerator', [-1.17, 0.813, -0.58], [-1.17, 0.810, -0.58], 0.018, 4);
  pipe('bath-tap-control', [-1.39, 0.785, -0.58], [-1.39, 0.785, -0.66], 0.010);

  // Strictly nested radii retain a closed 24 mm shell. The bottom is exactly
  // y=.704, the cabinet top, instead of hovering or deeply intersecting it.
  bowl('basin', [0.75, 0.922, -1.145], [0.49, 0.218, 0.335], [0.466, 0.194, 0.311]);
  // The hidden flat ceramic foot gives area contact; an ellipsoid's lowest
  // point alone would not be a physically stable vessel support.
  cylinder('basin-foot', [0.75, 0.704, -1.145], [0.75, 0.717, -1.145], 0.110, 0);
  roundedBox('cabinet', [0.75, 0.402, -1.16], [0.46, 0.302, 0.295], 0.003, 3);
  // Closed doors with 4 mm clearance and real grip/stand-off connections.
  roundedBox('cabinet-door-left', [0.5193, 0.402, -0.857], [0.2287, 0.296, 0.008], 0.0015, 3);
  roundedBox('cabinet-door-right', [0.9807, 0.402, -0.857], [0.2287, 0.296, 0.008], 0.0015, 3);
  for (const [side, x] of [['left', 0.660], ['right', 0.840]]) {
    for (const [end, offset] of [['a', -0.037], ['b', 0.037]]) cylinder(`cabinet-pull-${side}-stand-${end}`, [x + offset, 0.530, -0.850], [x + offset, 0.530, -0.831], 0.0035);
    roundedBox(`cabinet-pull-${side}`, [x, 0.530, -0.829], [0.048, 0.006, 0.005], 0.002, 1);
  }
  roundedBox('basin-tap-deck', [0.75, 0.902, -1.490], [0.40, 0.023, 0.073], 0.003);
  ellipsoid('basin-drain', [0.75, 0.729, -1.145], [0.028, 0.003, 0.028], 1);
  ellipsoid('basin-drain-hole', [0.75, 0.732, -1.145], [0.010, 0.0015, 0.010], 4);
  cylinder('basin-tap-foot', [0.75, 0.925, -1.485], [0.75, 0.932, -1.485], 0.0325);
  cylinder('basin-tap-column', [0.75, 0.930, -1.485], [0.75, 1.100, -1.485], 0.019);
  quarterBend('basin-tap-bend', [0.75, 1.100, -1.445], [0, 0, -1], [0, 1, 0], 0.040, 0.019);
  pipe('basin-tap-spout', [0.75, 1.140, -1.445], [0.75, 1.140, -1.245], 0.019);
  cylinder('basin-tap-outlet', [0.75, 1.140, -1.245], [0.75, 1.095, -1.245], 0.021);
  cylinder('basin-tap-aerator', [0.75, 1.096, -1.245], [0.75, 1.093, -1.245], 0.016, 4);
  pipe('basin-tap-lever-stem', [0.75, 1.085, -1.485], [0.815, 1.085, -1.485], 0.008);
  roundedBox('basin-tap-lever', [0.849, 1.085, -1.485], [0.042, 0.005, 0.011], 0.002, 1);

  function bottle(name, x, y, z, radius, height, pump = false) {
    // A full flat bottom rests on the source-supported deck/rim. Cylinder and
    // shoulder share their equator and tangent there, not a capsule's point.
    const shoulderHeight = radius * 0.72;
    const shoulderY = y + height - shoulderHeight;
    cylinder(`${name}-body`, [x, y, z], [x, shoulderY, z], radius, 2);
    ellipsoid(`${name}-shoulder`, [x, shoulderY, z], [radius, shoulderHeight, radius], 2);
    cylinder(`${name}-neck`, [x, y + height - shoulderHeight * 0.16, z], [x, y + height + 0.020, z], radius * 0.45, 2);
    if (pump) {
      cylinder(`${name}-pump-base`, [x, y + height + 0.015, z], [x, y + height + 0.029, z], radius * 0.59, 2);
      cylinder(`${name}-pump-stem`, [x, y + height + 0.027, z], [x, y + height + 0.061, z], radius * 0.20, 2);
      roundedBox(`${name}-pump-head`, [x, y + height + 0.064, z + 0.018], [0.017, 0.006, 0.036], 0.0025, 2);
      cylinder(`${name}-pump-outlet`, [x, y + height + 0.060, z + 0.048], [x, y + height + 0.049, z + 0.048], radius * 0.19, 2);
    } else {
      cylinder(`${name}-cap`, [x, y + height + 0.015, z], [x, y + height + 0.038, z], radius * 0.57, 2);
    }
  }
  bottle('soap', 0.44, 0.925, -1.490, 0.041, 0.171, true);
  bottle('shampoo', 1.045, 0.925, -1.490, 0.036, 0.20, false);
  // A wash product on the bath rim, not an unsupported shelf or shower.
  bottle('bath-wash', -0.80, 0.660, -1.142, 0.018, 0.146, false);
  box('light-bezel', [0, 2.696, -0.10], [0.56, 0.003, 0.47], 6);
  // Fine condensate on the BACK wall. Exact same water beads exist in all cameras.
  let seed = 0x5cd17;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 46; i++) {
    const x = -0.42 + rnd() * 0.72;
    const y = 0.79 + rnd() * 0.58;
    const r = 0.0012 + rnd() ** 3 * 0.0045;
    ellipsoid(`condensation-${i}`, [x, y, -1.71875 + r * 0.63 + 0.00001], [r, r * (1.10 + rnd() * 0.32), r * 0.63], 5);
  }
  const freeze = (value) => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
  return freeze({ recipe, objects });
}
