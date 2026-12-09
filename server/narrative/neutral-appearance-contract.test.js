import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NEUTRAL_APPEARANCE_POLICY, NEUTRAL_APPEARANCE_POLICY_VERSION,
  NEUTRAL_APPEARANCE_RULE } from './creative-detail-policy.js';
import { buildSceneWritingSystem } from './writing-action-system.js';
import { SCENE_PROSE_SYSTEM } from './scene-blocks.js';
import { createSourceSemanticReviewPlan, buildSourceSemanticReviewTask,
  createSourceSemanticReviewReceipt, decodeSourceSemanticReview, validateSourceSemanticReviewReceipt } from './source-semantic-review.js';
import { buildImageSemanticContract } from '../images/semantic-gate.js';
import { applySceneCardAuthority, completeSituationFromNarrative, buildSourceReviewRepairTask } from './scene-generator.js';
import { validateSimplifiedSceneQuality } from './simplified-quality.js';
import { comprehensiveCheck } from '../cliche-detector.js';

const cardUrl = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/001-scene_card.json', import.meta.url);
const cardBytes = await readFile(cardUrl, 'utf8');
const card = JSON.parse(cardBytes).sceneCard;
const hash = text => crypto.createHash('sha256').update(text).digest('hex');

test('v44中性观感是可选小权限，创作与定点编辑共用同一短规则且不重复包装', () => {
  assert.equal(NEUTRAL_APPEARANCE_POLICY.maxDetails, 3);
  for (const base of [SCENE_PROSE_SYSTEM, '只替换指定段落，返回replacements JSON。']) {
    const system = buildSceneWritingSystem(base, card);
    assert.equal(system.split(NEUTRAL_APPEARANCE_RULE).length - 1, 1);
    assert.equal(buildSceneWritingSystem(system, card), system);
    assert.match(system, /至多三处/u);
    assert.match(system, /不改来源、材质、功能安全或规则结果/u);
    assert.match(system, /身体负担只按已知状态或本轮结算/u);
    assert.match(system, /呈现所见、所闻与心里反应/u);
    assert.match(system, /范围外的操作（包括尝试）留给玩家/u);
  }
  assert.ok(buildSceneWritingSystem(SCENE_PROSE_SYSTEM, card).length <= 287,
    'new permission is folded into the old compact prompt, not a second large rule packet');
});

test('v44审稿绑定中性权限版本，但不把作者观感写入来源单元、世界状态或原卡', async () => {
  const narrative = '洗手台的台面看起来干净。我想起写字楼里等待下班的日子。';
  const plan = createSourceSemanticReviewPlan(card, narrative);
  assert.equal(plan.eligible, true, plan.blockedReasons.join(','));
  assert.equal(plan.binding.appearancePolicyVersion, NEUTRAL_APPEARANCE_POLICY_VERSION);
  assert.match(plan.binding.appearancePolicySha256, /^[a-f0-9]{64}$/u);
  assert.deepEqual(plan.appearancePolicy, NEUTRAL_APPEARANCE_POLICY);
  const task = buildSourceSemanticReviewTask(plan);
  assert.ok(task.system.includes(NEUTRAL_APPEARANCE_RULE));
  assert.equal(plan.sources.some(row => row.text === narrative), false);
  assert.equal(plan.state.protagonist.condition, card.protagonist.condition);
  assert.equal(NEUTRAL_APPEARANCE_POLICY.grantsSourceAuthority, false);
  assert.equal(NEUTRAL_APPEARANCE_POLICY.grantsPersistence, false);
  const receipt = createSourceSemanticReviewReceipt(plan, decodeSourceSemanticReview(plan, { issues: [] }));
  assert.equal(validateSourceSemanticReviewReceipt(receipt, card, narrative).valid, true);
  const stale = structuredClone(receipt);
  delete stale.binding.appearancePolicyVersion;
  assert.equal(validateSourceSemanticReviewReceipt(stale, card, narrative).valid, false,
    'a previous approval cannot be upgraded by the new authorial latitude');
  assert.equal(await readFile(cardUrl, 'utf8'), cardBytes);
});

test('v44配图语义绑定中性权限及实际最终全文，改外观不能命中旧图文契约', () => {
  const options = { levelSlug: card.levelSlug, currentEvidence: '房间内的洗手台。', sourceEvidence: '房间内有洗手台。' };
  const first = buildImageSemanticContract({ ...options, narrative: '洗手台的台面看起来干净。' });
  const second = buildImageSemanticContract({ ...options, narrative: '洗手台的台面显得暗淡。' });
  assert.equal(first.appearancePolicyVersion, NEUTRAL_APPEARANCE_POLICY_VERSION);
  assert.notEqual(first.finalTextDigest, second.finalTextDigest);
  assert.notEqual(first.digest, second.digest);
  assert.equal(first.personPolicy, 'forbid');
  assert.equal(first.allowFigures, false);
  assert.equal(typeof hash(cardBytes), 'string');
});

test('真实失败稿只纠正误判：无依据食物缺失、水珠和位移仍拒绝，并交接准确局部段', async () => {
  const file = new URL('../../artifacts/gameplay-validation/located-illustrated-v43-20261107/005-draft_inspection.json', import.meta.url);
  const before = await readFile(file, 'utf8');
  const { narrative } = JSON.parse(before);
  const scene = applySceneCardAuthority({ narrative, situation: completeSituationFromNarrative('', narrative) }, card);
  const quality = validateSimplifiedSceneQuality(scene, { sceneCard: card, actionText: card.action });
  assert.equal(quality.valid, false, 'the new latitude does not approve the old failed story');
  const details = quality.errors.flatMap(issue => issue.unsupportedDetails ?? []);
  assert.ok(details.some(issue => issue.claim?.target === '食物'));
  assert.ok(details.some(issue => issue.fragment === '水珠'));
  assert.ok(quality.errors.some(issue => issue.code === 'unauthorized_relocation'));
  assert.equal(details.some(issue => issue.property === 'clean' && issue.fragment.includes('台面是干净的')), false);
  assert.equal(details.some(issue => issue.fragment === '水气味'), false);
  assert.equal(quality.errors.some(issue => issue.code === 'unauthorized_term' && issue.details.includes('饼干')), false);
  assert.equal(quality.errors.some(issue => issue.code === 'unchosen_device_operation'
    && issue.details.some(text => text.includes('自己的胃'))), false);
  const task = buildSourceReviewRepairTask(card, scene, { passed: false, qualityResult: quality,
    clicheCheck: comprehensiveCheck(narrative, card.levelSlug) });
  assert.ok(task.plan, 'absolute-word count is not a reason to throw away the whole scene');
  assert.deepEqual(task.plan.targets, [2, 3, 4, 5, 6]);
  assert.equal(await readFile(file, 'utf8'), before);
});
