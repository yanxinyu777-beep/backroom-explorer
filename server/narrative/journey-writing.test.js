import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { compileSourceImageRoute } from '../images/source-image-route.js';
import { buildJourneyWritingTask, validateJourneyWritingRoute, createJourneyActionWindow,
  isValidJourneyActionWindow, activeJourneyWindow, journeyNodeMention,
  journeyEndpointAlreadyNarrated, isInternalJourneyDecision } from './journey-writing.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const identity = { sourceId: 'offline-fixture', canon: 'fixture', levelSlug: 'level-fixture',
  sourcePage: 'https://example.test/fixture', archiveVersion: 'fixture-v1' };
// Synthetic rasters validate contracts only; they are never product pictures,
// source evidence, literature, or a waiver of image quality review.
async function makeFixture() {
  const referenceText = '测试层级的房间由走廊连接。';
  const reference = { id: 'fixture-connectivity', text: referenceText, textDigest: hash(referenceText),
    sourceIdentity: identity, scope: 'general-layout', permitsLocalInstantiation: true };
  const labels = ['入口走廊', '给定走道', '圆拱终点'];
  const facts = [['圆柱形结构立在水中', '墙面上有矩形亮斑'],
    ['两侧有深色扶手', '右侧是一片曲面墙'], ['前方是圆形拱洞', '左侧有露出的台阶']];
  const frames = await Promise.all(labels.map(async (label, index) => {
    const buffer = await sharp({ create: { width: 1024, height: 1024, channels: 3,
      background: { r: 40 + index * 60, g: 90, b: 100 } } }).png().toBuffer();
    const nodeId = `node-${index}`;
    const assetHash = hash(buffer);
    const sourceUrl = `https://example.test/frame-${index}.png`;
    return { frameId: `frame-${index}`, nodeId, sourceIdentity: identity, assetBuffer: buffer,
      assetHash, sourceUrl, width: 1024, height: 1024,
      localFacts: facts[index].map((text, factIndex) => ({ id: `fact-${index}-${factIndex}`, text,
        authority: 'source-image-observation', observationStatus: 'confirmed', imageHash: assetHash,
        regionId: nodeId, sourceIdentity: identity })), coreFactIds: [`fact-${index}-0`, `fact-${index}-1`],
      sourceFactRefs: [reference], knowledgeRules: [],
      programSettled: { status: 'settled', authorized: true, positionText: label,
        movementTargets: index === 1 ? ['第二个房间门口'] : index === 2 ? ['终点', '圆拱平台'] : ['第一段通道'] },
      credit: { imageLicenseVerified: true, permissionScope: 'this-image', sourcePage: identity.sourcePage,
        imageUrl: sourceUrl, creator: 'offline fixture', license: 'test-only',
        licenseUrl: 'https://example.test/test-license', sourceStatement: 'test-only synthetic contract fixture',
        modifications: 'test only' } };
  }));
  const edges = [0, 1].map((index) => ({ fromNodeId: frames[index].nodeId, toNodeId: frames[index + 1].nodeId,
    authority: 'program-selected-compatible-layout', connectivityRefIds: [reference.id],
    passability: 'settled-safe', entersUnknownDeepWater: false, programSettled: { traversed: true },
    localInstanceAuthority: { kind: 'program-local-instance', scope: 'current-route', decisionId: `decision-${index}`,
      sourceIdentity: identity, basisRefIds: [reference.id] } }));
  return compileSourceImageRoute({ sourceIdentity: identity,
    actionAuthority: { canTraverseLocalRoute: true, matchedCurrentNode: true }, currentNodeId: frames[0].nodeId,
    frames, selectedFrameIds: frames.map(({ frameId }) => frameId), routeEdges: edges,
    connectivityRefs: [reference], planningStage: 'before-prose', operationId: 'offline-fixture-operation' });
}
const fixture = makeFixture();
function rebind(route) {
  const { digest, routeId, reviewGroups, ...payload } = route;
  const nextDigest = hash(JSON.stringify(payload));
  return { ...payload, routeId: `source-route-${nextDigest.slice(0, 24)}`, digest: nextDigest, reviewGroups };
}

test('一个完整行程任务只发简短中文顺序与核心差异，不把三篇微观察或JSON交给模型', async () => {
  const route = await fixture;
  const task = buildJourneyWritingTask({ route, actionText: '探索连通房间', settledOutcome: '已沿合法局部路线到达圆拱终点',
    protagonist: { condition: '无新增伤势', continuity: '上回合脚踝冻伤仍未愈' } });
  assert.match(task.user, /1000至1400/u);
  assert.match(task.user, /起初.*圆柱/u);
  assert.match(task.user, /路上.*扶手/u);
  assert.match(task.user, /到达.*圆形拱洞/u);
  assert.match(task.user, /脚踝冻伤仍未愈/u);
  assert.doesNotMatch(task.user, /node-\d|frame-\d|fact-\d|"localFacts"|三段各|每段至少|固定八段|倒数第二/u);
  assert.ok(task.user.length < 1400);
  assert.equal(task.publicationReady, false);
  assert.equal(task.narrativeNodeBindings, null);
  assert.equal(task.qualityVerified, undefined);
  assert.deepEqual(task.nodeRequirements.map(({ nodeId }) => nodeId), route.steps.map(({ nodeId }) => nodeId));
  assert.equal(route.status, 'planned-unreviewed');
});

test('修改路线、节点角色或程序通行状态必须在创作前拒绝，不要求模型弥补地图', async () => {
  const route = await fixture;
  const mutated = structuredClone(route); mutated.steps[0].localFacts[0].text = '无来源物资';
  assert.throws(() => validateJourneyWritingRoute(mutated), { code: 'SOURCE_ROUTE_PLAN_CHANGED' });
  for (const mutate of [
    (draft) => { draft.steps[0].programSettled.authorized = false; },
    (draft) => { draft.steps[0].programSettled.positionText = ''; },
    (draft) => { draft.transitions[0].entersUnknownDeepWater = true; },
    (draft) => { draft.transitions[0].passability = 'unknown'; },
    (draft) => { draft.steps[1].localFacts[0].authority = 'image-hypothesis'; },
    (draft) => { draft.steps[1].localFacts[0].imageHash = draft.steps[0].assetHash; },
    (draft) => { draft.steps[1].sourceIdentity.levelSlug = 'other-level'; },
    (draft) => { draft.actionAuthority.canTraverseLocalRoute = false; },
  ]) {
    const changed = structuredClone(route); mutate(changed);
    assert.throws(() => validateJourneyWritingRoute(rebind(changed)));
  }
});

test('核心事实不足和知识身份错配不会被原图库成员身份替代', async () => {
  const route = await fixture;
  const missing = structuredClone(route); missing.steps[0].coreFactIds.push('not-real-fact');
  assert.throws(() => validateJourneyWritingRoute(rebind(missing)), { code: 'JOURNEY_CORE_FACT_MISSING' });
  const wrong = structuredClone(route); wrong.steps[0].knowledgeRules = [{ text: '假规则', authority: 'source-text-knowledge',
    sourceRef: { sourceIdentity: { ...identity, levelSlug: 'other-level' } } }];
  assert.throws(() => validateJourneyWritingRoute(rebind(wrong)), { code: 'JOURNEY_KNOWLEDGE_UNBOUND' });
});

test('动作窗口只来自已核行程，编辑字段不能悄悄扩大到新的区域', async () => {
  const window = createJourneyActionWindow(await fixture);
  assert.equal(isValidJourneyActionWindow(window), true);
  assert.equal(journeyNodeMention('我沿给定走道继续前进', window).nodeId, 'node-1');
  assert.equal(journeyNodeMention('我走向未选的神庙', window), null);
  const tampered = structuredClone(window); tampered.positions[1].aliases.push('神庙');
  assert.equal(isValidJourneyActionWindow(tampered), false);
  assert.equal(activeJourneyWindow({ actionKind: 'observe', canRelocate: false, journeyWindow: window }), null);
  assert.equal(activeJourneyWindow({ actionKind: 'traverse', canRelocate: true, journeyWindow: window }), window);
});

test('路径内既有决定可以讲述，终点之后或新的耗物操作仍不授权', async () => {
  const window = createJourneyActionWindow(await fixture);
  assert.equal(isInternalJourneyDecision('我决定继续沿给定走道前进', '走过第一段通道以后，', window), true);
  assert.equal(isInternalJourneyDecision('下一步继续沿给定走道前进', '', window), false);
  assert.equal(isInternalJourneyDecision('我决定拿起给定走道边的水瓶', '', window), false);
  assert.equal(isInternalJourneyDecision('我决定走进未知的机房', '', window), false);
  assert.equal(journeyEndpointAlreadyNarrated('我已经到达圆拱终点。', window), true);
  assert.equal(journeyEndpointAlreadyNarrated('我已经到达圆拱终点才想歇一口气。', window), true);
  assert.equal(journeyEndpointAlreadyNarrated('我已经到达圆拱终点才想起母亲的叮嘱。', window), true);
  assert.equal(journeyEndpointAlreadyNarrated('我望向圆拱终点，但还没有到达。', window), false);
  assert.equal(isInternalJourneyDecision('我决定回到入口走廊', '我到达圆拱终点。', window), false);
});
