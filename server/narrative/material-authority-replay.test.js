import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSceneCardFromContext } from '../adapters/scene-card-adapter.js';
import { applySourceItinerary } from './scene-itinerary.js';
import { findMaterialBindingIssues } from './material-evidence.js';

const { routePlan: route } = JSON.parse(await readFile(new URL('../../artifacts/gameplay-validation/2026-10-09T09-03-29-839Z-source-itinerary.json', import.meta.url), 'utf8'));
const level = { slug: route.sourceIdentity.levelSlug, url: route.sourceIdentity.sourcePage,
  summary: route.steps[0].localFacts.map(({ text }) => text), blocks: [], entities: [] };
const actionText = '沿已确认的局部路径前进，经过扶手水道，到圆拱通道';
const context = { isContinuation: true, levelTurn: 1, inventory: [], previousPosition: '圆柱水厅' };
const card = applySourceItinerary(buildSceneCardFromContext({ level, actionText, context,
  turnContract: { actionResolution: { authorized: true, capabilityIds: [], failedCapabilityIds: [] } } }),
{ route, currentNodeId: route.currentNodeId, sourcePage: level.url });

test('有水和已结算浅处路线不授权编造石质地面，旧正文不能回捐材质事实', () => {
  const text = '我站在圆柱水厅中央，脚下踩着半湿的石质地面。';
  const issues = findMaterialBindingIssues(text, { ...card, previousContext: text });
  assert.ok(issues.some(({ surface, material, identity }) => surface === '地面' && material === '石' && identity === '未确认物体的具体材质'));
});

test('素材词不冒充另一个对象的材质；地不是地图的截断，现有精确材料仍可使用', () => {
  assert.deepEqual(findMaterialBindingIssues('我看见一张木质地图。', card), []);
  const legacy = { levelFacts: { allowedFacts: ['墙面是瓷砖，地面是水泥。'] } };
  assert.deepEqual(findMaterialBindingIssues('地面是水泥。', legacy), []);
  assert.ok(findMaterialBindingIssues('地面铺满瓷砖。', legacy).length > 0
    || findMaterialBindingIssues('地面是瓷砖。', legacy).length > 0);
});
