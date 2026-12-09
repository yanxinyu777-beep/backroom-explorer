import assert from 'node:assert/strict';
import test from 'node:test';

import { buildShotPrompt, buildSceneEvidence } from './three-shot-system.js';

test('最终正文限定当前镜头，层级全局房间、条件功能和未选择动作不倒灌', () => {
  const evidence = buildSceneEvidence({
    action: '扫描售货机', result: '扫描后打开机房', newFact: '点击按钮后灯会变红',
    levelFacts: { allowedFacts: ['商店分为收银区和服务器机房。', '取走商品后货架自动补满。'] },
  }, { narrative: '入口的收银机屏幕空白。\n\n我想起老家的红色地毯。\n\n眼前的扫描器留在台面上。', primaryAnomaly: '也许门后有黑色怪物。' });
  assert.match(evidence, /收银机屏幕空白.*扫描器留在台面/u);
  assert.doesNotMatch(evidence, /服务器|机房|补满|变红|地毯|怪物/u);
});

test('三镜头提示不会采用视觉圣经中但证据未出现的对象或材质', () => {
  const prompt = buildShotPrompt(
    {
      type: 'evidence',
      subject: '移动过的标记与脚印',
    },
    {
      palette: ['脏黄'],
      materials: ['潮湿地毯', '旧墙纸'],
      lighting: '闪烁荧光灯',
    },
    '街道连接神龛、经坛与神眠塔；道路铺有铜板',
  );

  assert.match(prompt, /街道连接神龛、经坛与神眠塔/u);
  assert.doesNotMatch(prompt, /移动过的标记|脚印|潮湿地毯|旧墙纸|闪烁荧光灯/u);
});

test('压力镜头没有明确压力证据时只保持连续视角', () => {
  const prompt = buildShotPrompt(
    {
      type: 'pressure',
      subject: '本回合行动留下的物理后果',
    },
    { palette: [], materials: [] },
    '白色方砖、黑色填缝与狭窄楼梯构成当前空间',
  );

  assert.match(prompt, /人眼高度的连续视角/u);
  assert.doesNotMatch(prompt, /威胁|实体逼近|异常轮廓|路线变化/u);
});

test('没有视觉证据时不构建镜头提示', () => {
  assert.equal(buildShotPrompt(
    { type: 'space', subject: '当前所在空间全景' },
    { palette: ['中性灰'], materials: ['混凝土'] },
    '',
  ), '');
});
