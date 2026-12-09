import assert from 'node:assert/strict';
import test from 'node:test';

import { buildLevelIntro } from './story.js';

test('level introduction prioritizes spatial form and excludes archive metadata', () => {
  const intro = buildLevelIntro({
    summary: [],
    blocks: [
      'Level C-983是后室C层群的第983层。',
      'Level C-983于2024年1月24日被首次确认。该层级貌似只能容纳一名流浪者。 Level C-983表现为一个小型的阳台，阳台封闭且堆满杂物。占地面积约为2平方米，层高约3米。阳台顶部的天花板已部分脱落，裸露出红色砖块与少量电线。窗户上糊着纸片、硬纸壳和胶条。',
      '窗户上糊着一层由纸片、硬纸壳和胶条组成的挡板。',
    ],
  });

  assert.match(intro[0], /表现为一个小型的阳台/u);
  assert.equal(intro.some((line) => /第983层|首次确认/u.test(line)), false);
  assert.ok(intro.some((line) => /天花板|红色砖块|电线/u.test(line)));
});

test('level introduction removes cross-level entry instructions and source preambles', () => {
  const intro = buildLevelIntro({
    summary: [],
    blocks: [
      '在Level C-271的室外，躺在冰冷的地面上入眠，醒来后会发现自己躺在城市的雪原中。',
      '报告显示，本层级是一座被积雪覆盖的城市，街道两侧分布着低矮建筑和路灯。',
      '如上文所述，继续前行时雪会逐渐减小，建筑数量也会持续减少。',
    ],
  });

  assert.equal(intro.some((line) => /Level C-271|入眠|醒来/u.test(line)), false);
  assert.equal(intro.some((line) => /报告显示|如上文所述/u.test(line)), false);
  assert.ok(intro.some((line) => /积雪覆盖的城市/u.test(line)));
});

test('level introduction prefers mirror-room form, lighting, and physical anomaly over reactions', () => {
  const intro = buildLevelIntro({
    summary: [
      '但对于那些想要逃离此处的人来说情况并非是完全令人绝望的。有些作为镜壁的镜面并非是固态的，它们在与足够强大的力接触的时候会出现涟漪效应。',
    ],
    blocks: [
      '这里所有的实体都会不再出现，让流浪者独自待在一处狭小的立方体房间内，这个房间的六个面都被换成了镜子。',
      '尽管Level 725缺少用于照明的光源，但流浪者仍然能看见倒影，原因可能是镜子本身可以发光。',
      '这种过度的困惑与震惊会使得流浪者一直盯着自己的倒影而不知所措。',
    ],
  });

  assert.match(intro[0], /立方体房间|六个面/u);
  assert.ok(intro.some((line) => /光源|发光/u.test(line)));
  assert.ok(intro.some((line) => /并非是固态|涟漪效应/u.test(line)));
  assert.equal(intro.some((line) => /并非是完全令人绝望|困惑与震惊|不知所措/u.test(line)), false);
});

test('level introduction does not pad a parking-garage description with faction history', () => {
  const intro = buildLevelIntro({
    summary: [
      '尽管不知道 Emstable 的成立者，但为人周知的是有三人是这帝国创立的先锋。',
      '由于对层级物资和混凝土的开采，大多墙壁、承重柱、天花板和地板开始失去稳定性，最终导致了整个层级的垮塌。',
    ],
    blocks: [
      'Level 22 是一座在一定角度上无限延伸的、看似普通的停车场。',
      'Level 22 最初采用多层停车场的外观，内部装满了停放的汽车和超市手推车。',
      '顶层居民拥有 Wi-Fi、游泳池和足球桌，并通过未知方式获得电饭煲。',
    ],
  });

  assert.match(intro[0], /无限延伸|停车场/u);
  assert.ok(intro.some((line) => /汽车|手推车/u.test(line)));
  assert.ok(intro.some((line) => /失去稳定性|垮塌/u.test(line)));
  assert.equal(intro.some((line) => /成立者|先锋|Wi-Fi|足球桌|电饭煲/u.test(line)), false);
});

test('level introduction removes article voice and first-person archive wording', () => {
  const intro = buildLevelIntro({
    summary: [
      '由于指南针在本层级完全失效，本文将通过在任意地点均能观察到的太阳的位置作为参考点来建立本层的临时方位系统，从而更好得描述层级内其他区域的位置。',
      '我看到的民居中，最常见的是以木石建成，从简易的房屋，到建筑奇观的杰作应有尽有。',
    ],
    blocks: [
      '许多神庙的特征还包括环绕其柱子漂浮的霓虹灯灯环，以及主庭院地板上架设的老旧台式电脑终端。',
      '它看上去由一个广袤的沙漠和分别位于其两边的海洋和不夜城组成。',
      '朱红海洋中夹杂着一丝盐与铜的气味，越是靠近海岸，这股味道就越发浓烈。',
    ],
  });

  assert.equal(intro.some((line) => /本文|更好得描述|我看到/u.test(line)), false);
  assert.ok(intro.some((line) => /神庙|霓虹灯|电脑终端/u.test(line)));
  assert.ok(intro.some((line) => /沙漠|海洋|不夜城/u.test(line)));
});
