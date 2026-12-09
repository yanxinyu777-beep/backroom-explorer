import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { currentSceneTextDigest } from '../images/semantic-gate.js';
import { compileSourceImageRoute, createSourceRouteReviewGroups } from '../images/source-image-route.js';
import { proposeJourneyNarrativeRanges, verifyJourneyNarrativeBindings } from './journey-occurrence.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const identity = { sourceId: 'offline-fixture', canon: 'fixture', levelSlug: 'level-fixture',
  sourcePage: 'https://example.test/fixture', archiveVersion: 'fixture-v1' };
async function fixture() {
  const text = '测试房间与走廊相连。';
  const ref = { id: 'connection', text, textDigest: hash(text), sourceIdentity: identity,
    scope: 'general-layout', permitsLocalInstantiation: true };
  const names = ['入口走廊', '给定走道', '圆拱终点'];
  const facts = [['圆柱形结构立在水中', '墙面上有矩形亮斑'],
    ['两侧有深色扶手', '右侧是一片曲面墙'], ['前方是圆形拱洞', '左侧有露出的台阶']];
  const frames = await Promise.all(names.map(async (positionText, index) => {
    // These synthetic buffers are contract fixtures, not product pictures or
    // evidence of literary, person, watermark or semantic-image approval.
    const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3,
      background: { r: 30 + index * 60, g: 100, b: 130 } } }).png().toBuffer();
    const nodeId = `node-${index}`; const assetHash = hash(buffer);
    const sourceUrl = `https://example.test/picture-${index}.png`;
    return { frameId: `frame-${index}`, nodeId, sourceIdentity: identity, assetBuffer: buffer,
      assetHash, sourceUrl, width: 1024, height: 1024,
      localFacts: facts[index].map((value, factIndex) => ({ id: `fact-${index}-${factIndex}`, text: value,
        authority: 'source-image-observation', observationStatus: 'confirmed', imageHash: assetHash,
        regionId: nodeId, sourceIdentity: identity })), coreFactIds: [`fact-${index}-0`, `fact-${index}-1`],
      sourceFactRefs: [ref], knowledgeRules: [],
      programSettled: { status: 'settled', authorized: true, positionText },
      credit: { imageLicenseVerified: true, permissionScope: 'this-image', sourcePage: identity.sourcePage,
        imageUrl: sourceUrl, creator: 'offline fixture', license: 'test-only',
        licenseUrl: 'https://example.test/test-license', sourceStatement: 'test-only fixture', modifications: 'test only' } };
  }));
  const edges = [0, 1].map((index) => ({ fromNodeId: frames[index].nodeId, toNodeId: frames[index + 1].nodeId,
    authority: 'program-selected-compatible-layout', connectivityRefIds: [ref.id], passability: 'settled-safe',
    entersUnknownDeepWater: false, programSettled: { traversed: true },
    localInstanceAuthority: { kind: 'program-local-instance', scope: 'current-route', decisionId: `decision-${index}`,
      sourceIdentity: identity, basisRefIds: [ref.id] } }));
  return compileSourceImageRoute({ sourceIdentity: identity, actionAuthority: { canTraverseLocalRoute: true,
    matchedCurrentNode: true }, currentNodeId: frames[0].nodeId, frames, selectedFrameIds: frames.map((frame) => frame.frameId),
    routeEdges: edges, connectivityRefs: [ref], planningStage: 'before-prose', operationId: 'fixture-operation' });
}
const routeFixture = fixture();
const paragraphs = ['我站在入口走廊。圆柱形结构立在水中，墙面上有矩形亮斑。',
  '那片亮让我短暂地想要相信回家的路仍然存在。',
  '我走到给定走道。两侧有深色扶手，右侧是一片曲面墙。',
  '我忽然觉得那点希望很可笑，却仍舍不得丢下它。',
  '我终于到达圆拱终点。前方是圆形拱洞，左侧有露出的台阶。',
  '拱洞里的阴影把我的幻想留在了门外。'];
const scene = () => ({ narrative: paragraphs.join('\n\n'), situation: '合同夹具不是合格小说。',
  statusText: '抵达终点', changed: ['已结算行程'] });

test('最终原生叙述绑定三处独立范围、两条真实过渡，不插markers也不改正文', async () => {
  const route = await routeFixture; const finalScene = scene();
  const original = finalScene.narrative;
  const result = verifyJourneyNarrativeBindings({ route, finalScene });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.finalTextDigest, currentSceneTextDigest(finalScene));
  assert.equal(result.narrativeDigest, hash(original));
  assert.deepEqual(result.nodeRanges.map((range) => [range.paragraphStart, range.paragraphEnd]), [[0, 2], [2, 4], [4, 6]]);
  assert.equal(result.completedTransitions.length, 2);
  for (const item of [...result.narrativeNodeBindings, ...result.completedTransitions]) {
    assert.equal(original.slice(item.span.start, item.span.end), item.narrativeText);
    assert.equal(item.finalTextDigest, result.finalTextDigest);
    assert.equal(item.routeDigest, route.digest);
  }
  assert.equal(createSourceRouteReviewGroups(route, result).status, 'pending-pixel-semantic-review');
  assert.equal(result.publicationReady, false);
  assert.equal(result.sceneQualified, false);
  assert.equal(finalScene.narrative, original);
});

test('核心名词、未来计划、否定到达和遥望不冒充已完成三节点经历', async () => {
  const route = await routeFixture;
  for (const replacement of ['我准备走到给定走道。', '我还没有走到给定走道。', '我望向给定走道。',
    '我如果走到给定走道，会在那里停下。', '我从前走到给定走道。']) {
    const finalScene = scene(); finalScene.narrative = finalScene.narrative.replace('我走到给定走道。', replacement);
    const result = verifyJourneyNarrativeBindings({ route, finalScene,
      nodeRanges: [{ nodeId: 'node-0', paragraphStart: 0, paragraphEnd: 2 },
        { nodeId: 'node-1', paragraphStart: 2, paragraphEnd: 4 },
        { nodeId: 'node-2', paragraphStart: 4, paragraphEnd: 6 }] });
    assert.equal(result.valid, false, replacement);
    assert.ok(result.errors.some(({ code }) => code === 'journey_node_unvisited'), replacement);
    assert.deepEqual(result.narrativeNodeBindings, []);
  }
});

test('只列物名或否定图片核心断言时拒绝，不由程序visited字段替代正文', async () => {
  const route = await routeFixture;
  for (const replacement of ['扶手、曲面墙。', '两侧没有深色扶手，右侧不是一片曲面墙。',
    '我打算看看两侧有深色扶手的那处地方。']) {
    const finalScene = scene(); finalScene.narrative = finalScene.narrative.replace('两侧有深色扶手，右侧是一片曲面墙。', replacement);
    const result = verifyJourneyNarrativeBindings({ route, finalScene });
    assert.equal(result.valid, false, replacement);
    assert.ok(result.errors.some(({ code }) => code === 'journey_node_fact_missing'), replacement);
  }
});

test('三图局部对象不能拼进同一房间，同段三节点也不假造独立经历', async () => {
  const route = await routeFixture;
  const finalScene = scene(); finalScene.narrative = finalScene.narrative.replace(paragraphs[0],
    `${paragraphs[0]}两侧有深色扶手，右侧是一片曲面墙。`);
  const mixed = verifyJourneyNarrativeBindings({ route, finalScene });
  assert.equal(mixed.valid, false);
  assert.ok(mixed.errors.some(({ code }) => code === 'journey_mixed_local_scene'));
  const one = verifyJourneyNarrativeBindings({ route, finalScene: { narrative: paragraphs.join('') } });
  assert.equal(one.valid, false);
  assert.ok(one.errors.some(({ code }) => code === 'journey_paragraph_ranges_invalid'));
});

test('顺序、范围、旧稿摘要与冒填过渡范围独立校验', async () => {
  const route = await routeFixture; const finalScene = scene();
  const first = verifyJourneyNarrativeBindings({ route, finalScene });
  const ranges = first.nodeRanges;
  const invalid = [{ ...ranges[0] }, { ...ranges[1], paragraphStart: 1 }, { ...ranges[2] }];
  assert.ok(verifyJourneyNarrativeBindings({ route, finalScene, nodeRanges: invalid }).errors.some(({ code }) => code === 'journey_paragraph_ranges_invalid'));
  const reordered = scene(); reordered.narrative = [paragraphs[0], paragraphs[1], paragraphs[4], paragraphs[5], paragraphs[2], paragraphs[3]].join('\n\n');
  assert.equal(proposeJourneyNarrativeRanges({ route, finalScene: reordered }), null);
  const changed = { ...finalScene, situation: '最终摘要改变，旧图片内容证书不得复用。' };
  assert.ok(verifyJourneyNarrativeBindings({ route, finalScene: changed, finalTextDigest: first.finalTextDigest })
    .errors.some(({ code }) => code === 'journey_final_digest_changed'));
  const supplied = first.completedTransitions.map((edge) => ({ fromNodeId: edge.fromNodeId,
    toNodeId: edge.toNodeId, ...edge.span })); supplied[0].start++;
  assert.ok(verifyJourneyNarrativeBindings({ route, finalScene, transitionRanges: supplied }).errors.some(({ code }) => code === 'journey_transition_range_changed'));
});

test('UTF16原文字段直接切片可回查，插空格和内部markers不沿用旧范围', async () => {
  const route = await routeFixture; const finalScene = scene(); finalScene.narrative = `🕯️${finalScene.narrative}`;
  const verified = verifyJourneyNarrativeBindings({ route, finalScene });
  assert.equal(verified.valid, true, JSON.stringify(verified.errors));
  const edited = { ...finalScene, narrative: finalScene.narrative.replace('我终于', '我 终于') };
  assert.ok(verifyJourneyNarrativeBindings({ route, finalScene: edited, narrativeDigest: verified.narrativeDigest })
    .errors.some(({ code }) => code === 'journey_final_digest_changed'));
  const marker = verifyJourneyNarrativeBindings({ route, finalScene: { ...finalScene, narrative: `[[node:0]]${finalScene.narrative}` } });
  assert.ok(marker.errors.some(({ code }) => code === 'journey_hidden_marker'));
});

test('完成到达后的愿望不反向抹掉真实经历，事前愿望仍不建立经过', async () => {
  const route = await routeFixture; const finalScene = scene();
  finalScene.narrative = finalScene.narrative.replace('我终于到达圆拱终点。', '我终于到达圆拱终点才想歇一口气。');
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene }).valid, true);
  finalScene.narrative = finalScene.narrative.replace('我终于到达圆拱终点才想歇一口气。', '我希望终于到达圆拱终点。');
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene }).valid, false);
});

test('到X时是自然已到达句，节点所见加当前穿行经历不必重写为站位报告', async () => {
  const route = await routeFixture; const finalScene = scene();
  finalScene.narrative = finalScene.narrative
    .replace('我走到给定走道。两侧有深色扶手，右侧是一片曲面墙。',
      '给定走道比我想象的难走。两侧有深色扶手，右侧是一片曲面墙。走起来才知道这里没有我的想象那么宽。等我把两步并作一步跨到位，心里那点盼头也散了。')
    .replace('我终于到达圆拱终点。', '到圆拱终点时，');
  const result = verifyJourneyNarrativeBindings({ route, finalScene });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.completedTransitions[0].narrativeText, '走起来才知道这里没有我的想象那么宽');
  assert.equal(result.completedTransitions[1].narrativeText, '到圆拱终点时');
  assert.deepEqual(result.nodeRanges.map(({ paragraphStart }) => paragraphStart), [0, 2, 4]);
  const stateOnly = { ...finalScene, narrative: finalScene.narrative.replace(/走起来才知道这里没有我的想象那么宽。等我把两步并作一步跨到位，心里那点盼头也散了。/u, '') };
  assert.equal(verifyJourneyNarrativeBindings({ route, finalScene: stateOnly }).valid, false);
});

test('到X时的假想与未来，以及节点名字+资料清单，不捐赠已完成经过', async () => {
  const route = await routeFixture;
  for (const value of ['如果到圆拱终点时，', '打算到圆拱终点时，', '到圆拱终点时，我会查看墙壁。',
    '到圆拱终点时我将取出手电。']) {
    const finalScene = scene(); finalScene.narrative = finalScene.narrative.replace('我终于到达圆拱终点。', value);
    assert.equal(verifyJourneyNarrativeBindings({ route, finalScene }).valid, false, value);
  }
  for (const value of ['给定走道很难走。两侧有深色扶手，右侧是一片曲面墙。我准备跨到位。',
    '给定走道很难走。扶手、曲面墙、左右、右侧。走起来才知道不能回头。']) {
    const finalScene = scene(); finalScene.narrative = finalScene.narrative.replace(paragraphs[2], value);
    assert.equal(verifyJourneyNarrativeBindings({ route, finalScene }).valid, false, value);
  }
});
