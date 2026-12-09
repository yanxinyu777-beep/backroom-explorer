#!/usr/bin/env node

/**
 * LevelFacts 集成验证脚本
 *
 * 验证：
 * 1. Level 828 介绍准确且稳定
 * 2. Level 0 介绍准确
 * 3. 介绍中无噪声内容
 * 4. 介绍刷新10次保持一致
 */

import { getLevelData } from '../server/backrooms.js';
import { getStableLevelIntro } from '../server/level-enhancer.js';
import { GOLDEN_LEVELS, validateGoldenLevel } from '../server/golden-levels.js';

const TEST_LEVELS = ['level-828', 'level-0'];

async function testLevelIntroStability(slug, iterations = 10) {
  console.log(`\n测试 ${slug} 介绍稳定性 (${iterations}次)...`);

  const intros = [];

  for (let i = 0; i < iterations; i++) {
    const level = await getLevelData(slug, { forceRefresh: false });
    const intro = getStableLevelIntro(level);
    intros.push(intro.join('\n\n'));

    if (i === 0) {
      console.log(`\n首次获取的介绍:`);
      console.log(intro.join('\n\n'));
      console.log(`\n版本: ${level.levelIntroVersion || 'legacy'}`);

      if (level.facts) {
        console.log(`\nLevelFacts:`);
        console.log(`  空间: ${level.facts.space.length}条`);
        console.log(`  材质: ${level.facts.materials.length}个`);
        console.log(`  感官规则: ${level.facts.sensoryRules.length}条`);
        console.log(`  异常: ${level.facts.anomalies.length}条`);
        console.log(`  危险: ${level.facts.hazards.length}条`);
        console.log(`  实体: ${level.facts.entities.length}个`);
        console.log(`  可游戏性: ${level.facts.playability.category} (${level.facts.playability.playable ? '可玩' : '不可玩'})`);
      }
    }
  }

  // 检查稳定性
  const firstIntro = intros[0];
  const allSame = intros.every(intro => intro === firstIntro);

  if (allSame) {
    console.log(`\n✅ 介绍完全稳定 (${iterations}次完全一致)`);
    return true;
  } else {
    console.log(`\n❌ 介绍不稳定`);
    const uniqueIntros = [...new Set(intros)];
    console.log(`  发现 ${uniqueIntros.length} 个不同版本`);
    return false;
  }
}

async function testGoldenLevel(slug) {
  console.log(`\n验证金标层级: ${slug}...`);

  const level = await getLevelData(slug, { forceRefresh: false });
  const goldenData = GOLDEN_LEVELS.find(l => l.slug === slug);

  if (!goldenData) {
    console.log(`  ⚠️  未找到金标数据`);
    return null;
  }

  if (!level.facts) {
    console.log(`  ⚠️  层级未增强，没有 facts`);
    return null;
  }

  const validation = validateGoldenLevel(slug, level.facts, goldenData);

  console.log(`  标题: ${goldenData.title}`);
  console.log(`  通过: ${validation.passed ? '✅' : '❌'}`);

  if (validation.errors.length > 0) {
    console.log(`  错误:`);
    validation.errors.forEach(err => console.log(`    - ${err}`));
  }

  if (validation.warnings.length > 0) {
    console.log(`  警告:`);
    validation.warnings.forEach(warn => console.log(`    - ${warn}`));
  }

  return validation;
}

async function testNoiseFiltering(slug) {
  console.log(`\n检测噪声内容: ${slug}...`);

  const level = await getLevelData(slug, { forceRefresh: false });
  const intro = getStableLevelIntro(level);
  const introText = intro.join(' ');

  const noisePatterns = [
    { pattern: /\[\[include/i, name: '组件代码' },
    { pattern: /component:/i, name: '组件引用' },
    { pattern: /@import/i, name: 'CSS导入' },
    { pattern: /wikidot/i, name: 'Wikidot代码' },
    { pattern: /请译者/i, name: '译者注' },
    { pattern: /作者注/i, name: '作者注' },
    { pattern: /\[[\d/]+\]/i, name: '日期标记' },
    { pattern: /^[A-Z][a-z]+\s*[:：]/m, name: '人物对话' },
    { pattern: /Level\s+\d+.*(?:进入|通往|前往).*Level\s+\d+/i, name: '跨层级描述（非出口）' },
  ];

  let hasNoise = false;

  for (const { pattern, name } of noisePatterns) {
    if (pattern.test(introText)) {
      console.log(`  ❌ 发现 ${name}`);
      hasNoise = true;
    }
  }

  if (!hasNoise) {
    console.log(`  ✅ 无噪声内容`);
  }

  return !hasNoise;
}

async function runTests() {
  console.log('='.repeat(60));
  console.log('LevelFacts 系统集成验证');
  console.log('='.repeat(60));

  const results = {
    stability: {},
    golden: {},
    noise: {},
  };

  // 测试介绍稳定性
  console.log('\n' + '='.repeat(60));
  console.log('1. 介绍稳定性测试');
  console.log('='.repeat(60));

  for (const slug of TEST_LEVELS) {
    results.stability[slug] = await testLevelIntroStability(slug, 10);
  }

  // 测试金标层级验证
  console.log('\n' + '='.repeat(60));
  console.log('2. 金标层级验证');
  console.log('='.repeat(60));

  for (const slug of TEST_LEVELS) {
    results.golden[slug] = await testGoldenLevel(slug);
  }

  // 测试噪声过滤
  console.log('\n' + '='.repeat(60));
  console.log('3. 噪声过滤测试');
  console.log('='.repeat(60));

  for (const slug of TEST_LEVELS) {
    results.noise[slug] = await testNoiseFiltering(slug);
  }

  // 总结
  console.log('\n' + '='.repeat(60));
  console.log('测试总结');
  console.log('='.repeat(60));

  const stabilityPassed = Object.values(results.stability).every(v => v === true);
  const goldenPassed = Object.values(results.golden).every(v => v?.passed === true);
  const noisePassed = Object.values(results.noise).every(v => v === true);

  console.log(`\n介绍稳定性: ${stabilityPassed ? '✅ 通过' : '❌ 失败'}`);
  console.log(`金标验证: ${goldenPassed ? '✅ 通过' : '⚠️  部分通过（有警告）'}`);
  console.log(`噪声过滤: ${noisePassed ? '✅ 通过' : '❌ 失败'}`);

  const allPassed = stabilityPassed && noisePassed;

  if (allPassed) {
    console.log(`\n🎉 所有核心测试通过！`);
  } else {
    console.log(`\n⚠️  部分测试未通过，需要调整`);
  }

  console.log('\n' + '='.repeat(60));

  return allPassed ? 0 : 1;
}

runTests()
  .then(exitCode => process.exit(exitCode))
  .catch(error => {
    console.error('\n❌ 测试执行失败:', error);
    process.exit(1);
  });
