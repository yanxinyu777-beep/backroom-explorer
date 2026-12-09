import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVisualReview, VISUAL_REVIEW_MODEL, extractVisualCountLimits, reviewSceneImageSet, enforceObservedObjectAuthority } from './scene-visual-review.js';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';

test('真实泳池错图的空走廊不能冒充正文里的柱子，广角和近景都核对主体', () => {
  const review = { images: [
    { index: 0, observed: '室内长泳池，白墙和水面可见。', issues: [], uncertain: false },
    { index: 1, observed: '湿润的瓷砖表面特写。', issues: [], uncertain: false },
    { index: 2, observed: '狭长走廊铺着白瓷砖，水覆盖地面。', issues: [], uncertain: false },
  ], setIssues: [] };
  const result = enforceObservedObjectAuthority(review, '柱子从水下伸出，白瓷砖房间内是蓝绿色水体。', ['柱子', '瓷砖', '柱子']);
  assert.equal(result.valid, false);
  assert.ok(result.images[0].issues.some((issue) => /主体应为柱子/u.test(issue)));
  assert.equal(result.images[1].issues.length, 0);
  assert.ok(result.images[2].issues.some((issue) => /主体应为柱子/u.test(issue)));
});

test('未确认、未出现及只复述材料里的主体，不是实际像素确认', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  for (const observed of ['白瓷砖和水面，未确认柱体。', '柱体不可见，地上有浅水。', '疑似支柱立在水中。', '柱子在画面中没有出现。', '材料提到柱子，实际是空泳池。']) {
    assert.equal(enforceObservedObjectAuthority(make(observed), '白瓷砖房间的水中有柱体。', ['柱子']).valid, false, observed);
  }
  assert.equal(enforceObservedObjectAuthority(make('水中立着白瓷砖支柱，柱体没有破损。'), '白瓷砖房间的水中有柱体。', ['柱子']).valid, true);
});

test('已知泳池错图的额外窗户和散落物不能被空issues掩盖，真实有依据时不误杀', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  const wrong = enforceObservedObjectAuthority(make('白瓷砖泳池旁有玻璃窗、盆栽和碎片。'), '白瓷砖泳池，柱体从水中伸出。');
  assert.equal(wrong.valid, false);
  assert.ok(wrong.images[0].issues.some((issue) => /窗户/u.test(issue)));
  assert.ok(wrong.images[0].issues.some((issue) => /散落物/u.test(issue)));
  assert.equal(enforceObservedObjectAuthority(make('窗户下有落叶，旁边摆着盆栽。'), '窗户下有落叶和盆栽。').valid, true);
  assert.equal(enforceObservedObjectAuthority(make('白瓷砖房间，没有窗户或散落物。'), '白瓷砖房间。').valid, true);
});

test('沙面与沙砾正常换词不误拒绝，海岛照片不能凭浴室观测通过', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  assert.equal(enforceObservedObjectAuthority(make('阳光照着沙滩，细小沙粒铺满画面。'), '岛上的沙面。', ['沙面']).valid, true);
  assert.equal(enforceObservedObjectAuthority(make('室内浴室里有浴缸。'), '岛上的沙面。', ['沙面']).valid, false);
});

test('植物学科属换成同一可见主体名称供计数，不要求视觉模型回答分类学', () => {
  assert.deepEqual(extractVisualCountLimits('岛上立着一颗棕榈科棕榈属植物。'), { 棕榈: 1 });
});

test('模型报告实际看见额外盆栽但声称无问题，程序仍拒绝；其他层级有植物依据时允许', () => {
  const makeReview = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [], valid: true });
  assert.equal(enforceObservedObjectAuthority(makeReview('白瓷砖卫生间，墙面有小型绿植装饰。'), '白瓷砖卫生间，浴缸与洗手台。').valid, false);
  assert.equal(enforceObservedObjectAuthority(makeReview('白瓷砖卫生间，没有植物装饰。'), '白瓷砖卫生间。').valid, true);
  assert.equal(enforceObservedObjectAuthority(makeReview('窗口旁有一株盆栽。'), '窗口旁有一株绿植。').valid, true);
  assert.equal(enforceObservedObjectAuthority(makeReview('墙面有镜子。'), '浴室墙面。').valid, false);
  assert.equal(enforceObservedObjectAuthority(makeReview('墙面有毛巾，上方是灯带。'), '白瓷砖卫生间。').valid, false);
  assert.equal(enforceObservedObjectAuthority(makeReview('瓶身有可读标签。'), '洗手台边有素色瓶子。').valid, false);
  assert.equal(enforceObservedObjectAuthority(makeReview('瓶身无可读标签。'), '洗手台边有素色瓶子。').valid, true);
  assert.equal(enforceObservedObjectAuthority(makeReview('白瓷砖浴缸区域。'), '洗手台和浴缸。', ['洗手台']).valid, false);
  assert.equal(enforceObservedObjectAuthority(makeReview('洗手盆近景。'), '洗手台和浴缸。', ['洗手台']).valid, true);
});

test('观测状态不能被乐观意见覆盖，唯一植物不授权灌木，静止水面不授权浪花', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  const evidence = '岛上只有一棵棕榈。海面没有起伏。';
  assert.equal(enforceObservedObjectAuthority(make('棕榈旁有灌木，海面有波纹。'), evidence).valid, false);
  assert.equal(enforceObservedObjectAuthority(make('一棵棕榈，海面没有波纹。'), evidence).valid, true);
  assert.equal(enforceObservedObjectAuthority(make('水面上有两簇植物。'), evidence).valid, false);
  assert.deepEqual(extractVisualCountLimits(evidence), { 棕榈: 1 });
  assert.equal(enforceObservedObjectAuthority(make('水面上有轻微涟漪。'), '水面保持平静。').valid, true);
});

test('真实看到人物即拒绝：正文或材料有实体和人物词，也不能撤无人配图硬门', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  assert.equal(enforceObservedObjectAuthority(make('墙下有一个流浪者，远处有实体。'), '墙边有实体和流浪者。').valid, false);
  assert.equal(enforceObservedObjectAuthority(make('曲墙旁有人影。'), '已结算场景中有人影。').valid, false);
  assert.equal(enforceObservedObjectAuthority(make('水中没有人物或人形。'), '蓝绿色水池。').valid, true);
});

test('海岛的水面不授权城市楼群，局部主体也必须实际观测到', () => {
  const make = (observed) => ({ images: [{ index: 0, observed, issues: [], uncertain: false }], setIssues: [] });
  assert.equal(enforceObservedObjectAuthority(make('水旁是高楼与城市夜景。'), '沙砾岛屿，岛上有一棵棕榈。').valid, false);
  assert.equal(enforceObservedObjectAuthority(make('高楼之间铺着街道。'), '街道两边有城市建筑。').valid, true);
  assert.equal(enforceObservedObjectAuthority(make('水面上有一块石头。'), '海岛与一棵棕榈。', ['棕榈']).valid, false);
  assert.equal(enforceObservedObjectAuthority(make('棕榈叶片近景。'), '海岛与一棵棕榈。', ['棕榈']).valid, true);
});

test('视觉坏格式在原预算内最多一次定向协议修正，不发无限相同请求', async () => {
  const previous = process.env.BIGMODEL_API_KEY;
  process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const budget = new GenerationBudget(); const bodies = [];
    const result = await withGenerationBudget(budget, () => reviewSceneImageSet([Buffer.from('format-repair-fixture')], {
      evidence: '空的白色瓷砖房间', fetchImpl: async (_, request) => {
        bodies.push(JSON.parse(request.body));
        const content = bodies.length === 1 ? '{"images":[]}' : JSON.stringify({ images: [{ index: 0, observed: '白色瓷砖房间，没有人物。', counts: {}, issues: [], uncertain: false }], setIssues: [] });
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(result.valid, true); assert.equal(budget.used.visionHttp, 2);
    assert.match(bodies[1].messages[1].content.at(-1).text, /上次结构无效/);
    assert.notEqual(bodies[0].messages[1].content.at(-1).text, bodies[1].messages[1].content.at(-1).text);
    const exhausted = new GenerationBudget(); let calls = 0;
    await assert.rejects(withGenerationBudget(exhausted, () => reviewSceneImageSet([Buffer.from('invalid-twice-fixture')], {
      evidence: '另一间白色房间', fetchImpl: async () => { calls++; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }) }; },
    })), { code: 'IMAGE_REVIEW_INVALID', formatAttempts: 2, retryable: false });
    assert.equal(calls, 2); assert.equal(exhausted.used.visionHttp, 2);
  } finally { if (previous === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = previous; }
});

test('原地审查的格式修正不能清空第一次实际看到的人物或三图矛盾', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY ||= 'fixture-only';
  try {
    const budget = new GenerationBudget(); let calls = 0;
    const first = { images: [{ index: 0, observed: '白色房间内有一个人影。', issues: [] }], setIssues: ['灯具相对位置不符'] };
    const second = { images: [{ index: 0, observed: '白色房间，没有人物。', issues: [], uncertain: false }], setIssues: [] };
    const result = await withGenerationBudget(budget, () => reviewSceneImageSet([Buffer.from('stationary-format-rejection-retained')], {
      evidence: '空的白色瓷砖房间', fetchImpl: async () => { calls++;
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(calls === 1 ? first : second) }, finish_reason: 'stop' }] }) };
      },
    }));
    assert.equal(result.valid, false); assert.equal(calls, 2); assert.equal(budget.used.visionHttp, 2);
    assert.ok(result.images[0].issues.some((issue) => /前次像素所见.*人物/u.test(issue)));
    assert.deepEqual(result.setIssues, ['灯具相对位置不符']);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});

test('真实匹配图响应的尾部多引号可本地修复，不另调模型，不补缺失结论', () => {
  const raw = '{"images":[{"index":0,"observed":"空走廊，尽头有一扇门","counts":{"闭合的门":1},"issues":[],"uncertain":false}],"setIssues":[]"}';
  assert.equal(parseVisualReview(raw, 1, { 闭合的门: 1 }).valid, true);
  assert.throws(() => parseVisualReview(raw.slice(0, -4), 1, { 闭合的门: 1 }), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parseVisualReview('{"setIssues":[]"}', 1), { code: 'IMAGE_REVIEW_INVALID' });
  assert.equal(parseVisualReview(` \n\x60\x60\x60json\n${raw}\n\x60\x60\x60 \n`, 1, { 闭合的门: 1 }).valid, true);
});

test('视觉模型即使声称没有问题，也不能放过自己观测到的超量物件', () => {
  const limits = extractVisualCountLimits('门厅只有一台自动售货机、一台收银机和一台手持扫描器。');
  assert.equal(limits['自动售货机'], 1);
  assert.deepEqual(limits, { 自动售货机: 1, 收银机: 1, 手持扫描器: 1 });
  const response = { images: [{ index: 0, observed: '多台自动售货机', counts: Object.fromEntries(Object.keys(limits).map((name) => [name, name === '自动售货机' ? 3 : 0])), issues: [], uncertain: false }], setIssues: [] };
  const review = parseVisualReview(JSON.stringify(response), 1, limits);
  assert.equal(review.valid, false);
  assert.match(review.images[0].issues.join('；'), /可见3件.*最多1件/u);
});

test('不确定审图必须给出可用于下一次修订的原因，不能只有失败空列表', () => {
  const base = { images: [{ index: 0, observed: '植物局部', counts: { 棕榈: null }, issues: [], uncertain: false }], setIssues: [] };
  const result = parseVisualReview(JSON.stringify(base), 1, { 棕榈: 1 });
  assert.equal(result.valid, false);
  assert.match(result.images[0].issues.join(''), /棕榈.*数量未确认/);
  const unknown = parseVisualReview(JSON.stringify({ ...base, images: [{ ...base.images[0], counts: {}, uncertain: true }] }), 1);
  assert.equal(unknown.valid, false);
  assert.ok(unknown.images[0].issues.length > 0);
});

test('视觉审查必须逐图有观测证据、唯一编号和明确不确定性，不信单个pass字段', () => {
  const valid = { images: [{ index: 0, observed: '一台扫描器放在台面上', issues: [], uncertain: false }], setIssues: [] };
  assert.equal(parseVisualReview(JSON.stringify(valid), 1).valid, true);
  assert.equal(parseVisualReview(JSON.stringify({ ...valid, valid: true, setIssues: ['两图设备形状不一致'] }), 1).valid, false);
  assert.equal(parseVisualReview(JSON.stringify({ ...valid, images: [{ ...valid.images[0], uncertain: true }] }), 1).valid, false);
  for (const invalid of [{ valid: true }, { ...valid, images: [] }, { ...valid, images: [{ ...valid.images[0], observed: '' }] }, { ...valid, images: [{ ...valid.images[0], uncertain: 'false' }] }]) {
    assert.throws(() => parseVisualReview(JSON.stringify(invalid), 1), { code: 'IMAGE_REVIEW_INVALID' });
  }
  assert.equal(VISUAL_REVIEW_MODEL, 'glm-4.1v-thinking-flash');
});
test('真实协议空白错字与根images缺一个开引号可机械修复，不猜缺字段或清除负面判断', () => {
  const source = '{\nimages":[{"index":0,"observed":"白色瓷砖房间","counts":{},"issues":[],"uncertain":false,"otherOverlay Seen":false}],"setIssues":[]}';
  const parsed = parseVisualReview(source, 1); assert.equal(parsed.images[0].otherOverlaySeen, false);
  const contradictory = source.replace('"otherOverlay Seen":false', '"otherOverlay Seen":false,"otherOverlaySeen":true');
  assert.throws(() => parseVisualReview(contradictory, 1), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parseVisualReview(source.slice(0, -1), 1), { code: 'IMAGE_REVIEW_INVALID' });
  const negative = parseVisualReview(source.replace('"issues":[]', '"issues":["额外物件"]'), 1); assert.equal(negative.valid, false);
});

test('明确最终确认后输出封套可读，但草稿负面证据仍保留，不能挑任意通过对象', () => {
  const draft = { images: [{ index: 0, observed: '浴室场景', counts: {}, issues: ['多余窗户'], uncertain: false }], setIssues: [] };
  const final = { images: [{ index: 0, observed: '浴室瓷砖墙面', counts: {}, issues: [], uncertain: false }], setIssues: [] };
  const parsed = parseVisualReview(`${JSON.stringify(draft)}\n最终确认后输出：\n${JSON.stringify(final)}`, 1);
  assert.deepEqual(parsed.protocolDrafts[0].images[0].issues, ['多余窗户']);
  const conservative = parseVisualReview(`${JSON.stringify(draft)}\n${JSON.stringify(final)}`, 1);
  assert.equal(conservative.valid, false); assert.deepEqual(conservative.images[0].issues, ['多余窗户']);
  assert.throws(() => parseVisualReview(`最终确认后输出：${JSON.stringify(final)}后面再解释一句`, 1), { code: 'IMAGE_REVIEW_INVALID' });
});

test('完整setIssues根结尾的最后镜头少一个闭合括号可机械修复；错字段及截断仍拒绝', () => {
  const raw = '{"images":[{"index":0,"observed":"白瓷砖表面","issues":[],"uncertain":false],"setIssues":[]}';
  assert.equal(parseVisualReview(raw, 1).valid, true);
  const swapped = raw.replace('false],', 'false]],');
  assert.equal(parseVisualReview(swapped, 1).valid, true);
  assert.throws(() => parseVisualReview(swapped.slice(0, -2), 1), { code: 'IMAGE_REVIEW_INVALID' });
  assert.equal(parseVisualReview(raw.replace('"issues":[]', '"issues":["实际镜子没有依据"]'), 1).valid, false);
  assert.throws(() => parseVisualReview(raw.replace('"issues":[]', '"issues":""'), 1), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parseVisualReview(raw.slice(0, -2), 1), { code: 'IMAGE_REVIEW_INVALID' });
  assert.throws(() => parseVisualReview(raw.replace('"uncertain":false', '"uncertain":"false"'), 1), { code: 'IMAGE_REVIEW_INVALID' });
});

test('混合content只在所有完整判定均合格时同意，任何旧否定或尾部缺字段都不被覆盖', () => {
  const good = { images: [{ index: 0, observed: '白色瓷砖卫生间', counts: {}, issues: [], uncertain: false }], setIssues: [] };
  assert.equal(parseVisualReview(`先复核。${JSON.stringify(good)}再看一次。${JSON.stringify(good)}`, 1).valid, true);
  const bad = { ...good, setIssues: ['光源位置不符'] };
  assert.equal(parseVisualReview(`${JSON.stringify(bad)}说明。${JSON.stringify(good)}`, 1).valid, false);
  const unsure = { ...good, images: [{ ...good.images[0], uncertain: true }] };
  assert.equal(parseVisualReview(`${JSON.stringify(unsure)}说明。${JSON.stringify(good)}`, 1).valid, false);
  for (const suffix of ['{"images":[', '{notJson}', '{"valid":true}']) {
    assert.throws(() => parseVisualReview(`${JSON.stringify(good)}然后${suffix}`, 1), { code: 'IMAGE_REVIEW_INVALID' });
  }
});
