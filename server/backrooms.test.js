import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SCENE_IMAGE_QUALITY_VERSION } from '../src/content-contract.js';
import { extractLoreSource } from './lore-source.js';
import { createInitialSourceScope, validateSourceScope } from './source-turn-scope.js';

import {
  buildEmergencyGeneratedPromptSpecs,
  buildRetainedDrawingV4Specs,
  buildRetainedDrawingV5Specs,
  buildRetainedDrawingV6Specs,
  buildOpeningScene,
  buildSceneImages,
  buildStableGeneratedPromptSpecs,
  deriveDynamicLevelTraits,
  mergeVerifiedGeneratedScenePool,
  discardReviewedImages,
  reviewCompletedSceneImages,
  SCENE_IMAGE_CACHE_VERSION,
  SCENE_IMAGE_CLIENT_BUDGET_MS,
} from './backrooms.js';
import { classifyError } from './index.js';

test('C-945 实际正文取景：玻璃特写与货架近景分开，不把红色字痕变成红灯，旧画面配方仍可重建', async () => {
  const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const source = '../data/primary-source-archive-v1/level-c-945/';
  const { sourceHash } = await json(source + 'current.json');
  const { level } = await json(source + sourceHash + '.json');
  const replay = await json('../artifacts/text-validation/replay-2026-12-02T14-32-35-157Z-level-c-945-5c3387f8-ad57-4823-860c-1ea754dfd758.json');
  const options = { narrative: replay.rejectedNarrative, action: replay.actionText };
  const previous = buildRetainedDrawingV4Specs(level, options);
  const next = buildStableGeneratedPromptSpecs(level, options);
  assert.deepEqual(previous.map(row => row.visualSpec.focusObject), ['', '玻璃', '窗户']);
  assert.deepEqual(next.map(row => row.visualSpec.focusObject), ['', '玻璃', '货架']);
  assert.ok(previous.every(row => /主色：红/u.test(row.prompt)));
  assert.ok(next.every(row => !/主色：红/u.test(row.prompt) && /不是照明/u.test(row.prompt)));
  assert.doesNotMatch(next[2].prompt, /玻璃窗破了洞/u);
  assert.equal(next[0].visualSpec.semanticContract.finalTextDigest, previous[0].visualSpec.semanticContract.finalTextDigest);
});

test('Level 614 真实首入原文选择中心小丘、草面和石碑，不靠森林小屋填镜头', async () => {
  const json = async file => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
  const source = '../data/primary-source-archive-v1/level-614/';
  const { sourceHash } = await json(source + 'current.json');
  const { level } = await json(source + sourceHash + '.json');
  const scope = createInitialSourceScope(level);
  assert.equal(scope.location, '中心');
  const text = scope.sourceRefs[0].text.match(/有一座长满青草的小丘，丘顶矗立着一块石碑/u)[0];
  const opts = { narrative: `${text}。`, sourceScope: scope, action: '观察刚刚切入后的周围环境' };
  const shots = buildStableGeneratedPromptSpecs(level, opts);
  assert.deepEqual(shots.map(row => row.visualSpec.focusObject), ['', '草地', '石碑']);
  assert.match(shots[0].prompt, /石碑.*小丘/u);
  assert.match(shots[0].prompt, /地面视角.*石碑在中景/u);
  assert.doesNotMatch(shots[1].prompt, /石碑|蒸汽|小屋/u);
  assert.match(shots[1].prompt, /四条边均为草叶或表土/u);
  assert.doesNotMatch(shots[2].prompt, /主色：青|小屋|窗户/u);
  assert.match(shots[2].prompt, /底边到顶部轮廓都可见/u);
  const previous = buildRetainedDrawingV6Specs(level, opts);
  assert.doesNotMatch(previous[0].prompt, /石碑在中景/u);
  assert.equal(previous[0].visualSpec.semanticContract.digest, shots[0].visualSpec.semanticContract.digest);
  assert.ok(shots.every(row => !/喷出|木屋/u.test(row.visualSpec.evidenceText)));
  assert.deepEqual(buildRetainedDrawingV5Specs(level, opts).map(row => row.visualSpec.focusObject), ['', '', '']);
});

test('红光是实际被确认的照明时，红色痕迹不会遮盖照明证据', () => {
  const narrative = '墙上有鲜红的字迹。红色灯光照亮玻璃窗。靠墙排着货架。';
  const shots = buildStableGeneratedPromptSpecs({ slug: 'level-9991', label: 'Level 9991' }, { narrative });
  assert.equal(shots.length, 3);
  assert.match(shots[0].prompt, /红色灯光/u);
  assert.doesNotMatch(shots[0].prompt, /不是照明/u);
});

test('三张候选到齐不等于已验收：存在性待核只返回事实和原操作状态，不返回未验收图片', async () => {
  const error = Object.assign(new Error('isolated presence hold'), { code: 'IMAGE_REVIEW_HOLD_PRESENCE_PENDING' });
  const images = [0, 1, 2].map(promptSlot => ({ promptSlot, url: `/fixture/unreviewed-${promptSlot}` }));
  await assert.rejects(reviewCompletedSceneImages(images, 'isolated-unreviewed', '仓库', undefined, {
    jointReview: async () => { throw error; },
    onRejected: () => assert.fail('an ambiguity does not authorize replacing an original'),
  }), issue => {
    const report = classifyError(issue);
    assert.equal(report.preparedCount, 3);
    assert.equal(report.retryable, false);
    assert.equal(Object.hasOwn(report, 'sceneImages'), false);
    assert.match(report.detail, /三张候选原图已经齐备.*没有通过复核，暂不显示/u);
    return true;
  });
});

const dynamicSeed = {
  slug: 'level-c-257',
  label: 'Level C-257',
  alias: '井字节点',
  difficulty: '在线档案 / 动态解析',
  visualPrompt: 'liminal architecture',
  openingActions: [],
  hazards: [],
  entities: [],
  finds: ['零散物资'],
  groups: [],
};

test('dynamic Level does not inherit portable items from a visual archetype', () => {
  const level = deriveDynamicLevelTraits(dynamicSeed, {
    summary: ['该层由白色方砖、黑色填缝和狭窄楼梯组成，方向与回声会发生偏移。'],
    blocks: ['多个井字节点通过平台和金属扶手相连。'],
  });

  assert.deepEqual(level.finds, []);
});

test('dynamic Level keeps portable items explicitly present in Wiki text', () => {
  const level = deriveDynamicLevelTraits(dynamicSeed, {
    summary: ['平台边缘固定着补给箱，箱内可见两节手电电池和一瓶杏仁水。'],
    blocks: [],
  });

  assert.deepEqual(new Set(level.finds), new Set(['手电电池', '杏仁水']));
});

test('Wiki-backed seeded Level does not inherit seed semantics', () => {
  const seededLevel = {
    ...dynamicSeed,
    difficulty: '孤立水域 / 心理诱导',
    openingActions: ['沿浅水边缘前进'],
    hazards: ['深水迷失'],
    entities: ['未知水下异动'],
    finds: ['防水灯', '杏仁水', '绷带'],
  };
  const level = deriveDynamicLevelTraits(seededLevel, {
    summary: ['该层由白色瓷砖、水池、房间与走廊组成，水面会持续产生细小涟漪。'],
    blocks: ['顶棚的均匀照明在瓷砖表面形成稳定反光。'],
    wikiVerified: true,
  });

  assert.deepEqual(level.entities, []);
  assert.deepEqual(level.finds, []);
  assert.deepEqual(level.hazards, []);
  assert.ok(level.openingActions.every((action) => !action.includes('深水')));
});

test('negated Wiki item is not exposed as a find', () => {
  const level = deriveDynamicLevelTraits(dynamicSeed, {
    summary: ['该层的指南针无法工作，墙纸与潮湿地毯沿空房间连续铺开。'],
    blocks: [],
  });

  assert.deepEqual(level.finds, []);
});

test('opening scene does not fabricate placeholder images without a real gallery', () => {
  const scene = buildOpeningScene({
    ...dynamicSeed,
    title: 'Level C-257 - “井字节点”',
    summary: ['该层由白色方砖、黑色填缝和狭窄楼梯组成。'],
    blocks: ['多个井字节点通过平台和金属扶手相连。'],
    gallery: [],
  });

  assert.deepEqual(scene.sceneImages, []);
});

test('scene image builder returns no fake images when no real source exists', async () => {
  const sceneImages = await buildSceneImages({
    ...dynamicSeed,
    title: 'Level C-257 - “井字节点”',
    summary: ['该层由白色方砖、黑色填缝和狭窄楼梯组成。'],
    blocks: ['多个井字节点通过平台和金属扶手相连。'],
    gallery: [],
  }, {
    sceneKey: 'test:no-gallery',
    sceneTitle: '井字节点',
    narrative: '白色方砖和黑色填缝组成狭窄楼梯。',
    situation: '平台和金属扶手是唯一明确参照。',
  });

  assert.deepEqual(sceneImages, []);
});

function streetImageFixture() {
  const level = {
    slug: 'level-c-1235',
    label: 'Level C-1235',
    alias: '千神镇',
    summary: [
      '该层级表现为一座城镇，街道连接神龛、经坛与神眠塔。',
      '街道尽头可见城镇轮廓与神像。',
    ],
    blocks: ['道路铺有铜板，建筑沿街道分布。'],
    gallery: [],
  };
  const context = {
    narrative: '你站在街道中央，核对神眠塔、神龛与经坛的相对位置。',
    situation: '铜板道路通向城镇轮廓。',
    action: '核对路口、建筑与道路走向',
    turnCount: 2,
    levelTurn: 1,
  };
  return { level, context };
}

test('无已到 scope 时，situation 里的铜板不替当前正文授权材质', () => {
  const { level, context } = streetImageFixture();
  for (const build of [buildStableGeneratedPromptSpecs, buildEmergencyGeneratedPromptSpecs]) {
    const specs = build(level, context);
    assert.equal(specs.length, 3);
    assert.match(specs[0].prompt, /神眠塔/u);
    assert.doesNotMatch(specs.map(spec => spec.prompt).join('\n'), /铜板/u);
  }
});

test('已核对到街道的图片提示复用同范围真实材质，不注入通用痕迹或威胁', () => {
  const { level, context } = streetImageFixture();
  const scopedLevel = { ...level, loreSource: extractLoreSource('<div id="page-content"><h1>描述</h1>'
    + [...level.summary, ...level.blocks].map(line => `<p>${line}</p>`).join('') + '</div>',
  { url: 'https://source.invalid/level-c-1235' }) };
  const sourceScope = createInitialSourceScope(scopedLevel);
  assert.equal(sourceScope.location, '街道');
  assert.equal(validateSourceScope(scopedLevel, sourceScope), true);
  const primary = buildStableGeneratedPromptSpecs(scopedLevel, { ...context, sourceScope });
  const emergency = buildEmergencyGeneratedPromptSpecs(scopedLevel, { ...context, sourceScope });
  const combined = [...primary, ...emergency].map((spec) => spec.prompt).join('\n');

  assert.equal(primary.length, 3);
  assert.equal(emergency.length, 3);
  assert.match(combined, /神眠塔/u);
  assert.match(combined, /道路铺有铜板/u);
  assert.doesNotMatch(
    combined,
    /moved marker|disturbed dust|changed reflection|altered footprint|suspicious landmark|implied nearby threat/iu,
  );
  assert.doesNotMatch(combined, /移动过的标记|被扰动的灰尘|改变方向的脚印|虚构威胁/u);
  assert.ok([...primary, ...emergency].every((spec) =>
    spec.visualSpec.evidenceText
    && spec.visualSpec.evidenceDigest
    && Number.isInteger(spec.slot)));
});

test('图片提示无来源、正文或结算证据时不补造镜头', () => {
  const level = {
    slug: 'level-empty',
    label: 'Level Empty',
    alias: '',
    summary: [],
    blocks: [],
    gallery: [],
  };
  assert.deepEqual(buildStableGeneratedPromptSpecs(level, {
    sceneTitle: '空场景标题',
    narrative: '',
    situation: '',
    action: '',
  }), []);
  assert.deepEqual(buildEmergencyGeneratedPromptSpecs(level, {}), []);
});

test('场景图片缓存版本隔离旧的通用异常提示资产', () => {
  assert.equal(SCENE_IMAGE_CACHE_VERSION, 'scene-v19-original-ocr-source-bound');
  assert.notEqual(SCENE_IMAGE_CACHE_VERSION, 'scene-v4');
  assert.equal(SCENE_IMAGE_CLIENT_BUDGET_MS, 125_000);
});

test('图片重试会按镜头槽位累积已校验结果并拒绝跨契约污染', () => {
  const key = `test-pool-${Date.now()}-${Math.random()}`;
  const makeImage = (promptSlot, qualityScore, perceptualHash, digest = 'scene-a') => ({
    id: `${promptSlot}-${qualityScore}`,
    url: `/generated/${promptSlot}-${qualityScore}.png`,
    source: 'generated',
    promptSlot,
    qualityVerified: true,
    qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
    qualityScore,
    perceptualHash,
    semanticContractDigest: digest,
  });

  const first = mergeVerifiedGeneratedScenePool(
    key,
    [makeImage(0, 84, '0000000000000000')],
    'scene-a',
  );
  const second = mergeVerifiedGeneratedScenePool(
    key,
    [makeImage(1, 88, 'ffffffffffffffff'), makeImage(2, 99, 'aaaaaaaaaaaaaaaa', 'scene-b'), makeImage(2, 100, 'bbbbbbbbbbbbbbbb', '')],
    'scene-a',
  );
  const complete = mergeVerifiedGeneratedScenePool(
    key,
    [makeImage(2, 91, '5555555555555555')],
    'scene-a',
  );

  assert.deepEqual(first.map((image) => image.promptSlot), [0]);
  assert.deepEqual(second.map((image) => image.promptSlot), [0, 1]);
  assert.deepEqual(complete.map((image) => image.promptSlot), [0, 1, 2]);
  assert.equal(complete[2].semanticContractDigest, 'scene-a');
});

test('旧水印漏检版本的高分图不能抢占新槽位，既存条目也按正文绑定淘汰', () => {
  const key = `ocr-pool-${Date.now()}-${Math.random()}`;
  const image = { id: 'old', promptSlot: 0, qualityVerified: true, qualityScore: 100,
    qualityVersion: 'pixel-person-joint-original-v15', semanticContractDigest: 'scene-a' };
  assert.deepEqual(mergeVerifiedGeneratedScenePool(key, [image], 'scene-a'), []);
  const current = { ...image, id: 'new', qualityScore: 84, qualityVersion: SCENE_IMAGE_QUALITY_VERSION };
  assert.deepEqual(mergeVerifiedGeneratedScenePool(key, [current], 'scene-a').map(({ id }) => id), ['new']);
  // The pool key alone is not authority for a different final scene.
  assert.deepEqual(mergeVerifiedGeneratedScenePool(key, [], 'scene-b'), []);
});

test('同一最终场景已拒绝的旧图不能经上回合重绑再次入池抢占新镜头', () => {
  const key = `rejected-pool-${Math.random()}`;
  const old = { id: 'rejected-original', source: 'generated', promptSlot: 2, qualityVerified: true,
    qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityScore: 100, semanticContractDigest: 'same-final-body' };
  mergeVerifiedGeneratedScenePool(key, [old], 'same-final-body');
  discardReviewedImages(key, [old], [{ image: old, issues: ['同一白光场景中，色调不一致'] }]);
  assert.deepEqual(mergeVerifiedGeneratedScenePool(key, [{ ...old, qualityScore: 100 }], 'same-final-body'), []);
  const replacement = { ...old, id: 'genuine-replacement', qualityScore: 90 };
  assert.deepEqual(mergeVerifiedGeneratedScenePool(key, [replacement], 'same-final-body').map(({ id }) => id), ['genuine-replacement']);
});

test('配图提示绑定本回合完整文本变化，而不是只看相同的开头', () => {
  const level = {
    slug: 'level-text-bound',
    label: 'Level Text Bound',
    alias: '文字绑定',
    summary: ['该层由混凝土走廊、铁门和顶灯组成。'],
    blocks: ['走廊连接楼梯与狭窄房间。'],
    gallery: [],
  };
  const common = {
    sceneTitle: '同一场景',
    situation: '你仍在混凝土走廊。铁门与顶灯保持可见。楼梯方向可以复核。',
    action: '检查走廊',
    prompts: ['混凝土走廊', '铁门', '顶灯', '楼梯'],
    turnCount: 2,
    levelTurn: 2,
  };
  const first = buildStableGeneratedPromptSpecs(level, {
    ...common,
    narrative: '你停在混凝土走廊中央。左侧铁门仍然关闭。尽头顶灯熄灭，楼梯落入阴影。',
  });
  const second = buildStableGeneratedPromptSpecs(level, {
    ...common,
    narrative: '你停在混凝土走廊中央。左侧铁门已经打开。尽头顶灯亮起，楼梯重新显露。',
  });

  assert.match(first[0].prompt, /顶灯熄灭/u);
  assert.match(second[0].prompt, /铁门已经打开/u);
  assert.notEqual(first[0].prompt, second[0].prompt);
  assert.notEqual(first[0].visualSpec.evidenceDigest, second[0].visualSpec.evidenceDigest);
});

test('配图只传场景最终状态，不把上一回合状态继续喂给图片模型', () => {
  const level = {
    slug: 'level-final-state',
    label: 'Level Final State',
    alias: '最终状态',
    summary: ['混凝土走廊里设有铁门、楼梯和顶灯。'],
    blocks: [],
    gallery: [],
  };
  const specs = buildStableGeneratedPromptSpecs(level, {
    narrative: '铁门已经闭合，门后的楼梯被遮住，顶灯也已熄灭。',
    situation: '铁门关闭。楼梯不可见。顶灯熄灭。',
    changed: ['铁门由开启变为关闭', '楼梯从可见变为遮挡', '顶灯由亮起变为熄灭'],
    prompts: ['混凝土走廊', '铁门', '楼梯', '顶灯'],
    visualContinuity: {
      anchor: '铁门',
      mainEvent: '上一回合铁门开启，楼梯显露',
      lastAction: '打开铁门',
    },
  });
  const prompt = specs[0].prompt;

  assert.match(prompt, /本镜头当前状态/u);
  assert.match(prompt, /铁门完全闭合并遮住后方开口/u);
  assert.match(prompt, /后方空间不可见/u);
  assert.match(prompt, /场景处于昏暗低照度，照明只来自画面外，画面内不出现发光体/u);
  assert.doesNotMatch(prompt, /楼梯|顶灯|由开启变为关闭|上一回合铁门开启|打开铁门/u);
  assert.match(prompt, /不得展示其后方内容/u);
});
