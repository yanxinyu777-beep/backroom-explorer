#!/usr/bin/env node
/**
 * 第二阶段模块集成脚本
 *
 * 此脚本演示如何安全地集成5个第二阶段模块到主流程
 * 可以通过环境变量控制每个模块的开关
 */

import fs from 'fs/promises';
import path from 'path';

const MODULES = {
  'flexible-quality': {
    priority: 'high',
    source: 'server/flexible-quality.js',
    target: 'server/story.js',
    description: '弹性质量判断 - 替换硬编码500字标准',
    integration: {
      line: 46,
      oldCode: `export const TEXT_QUALITY_STANDARD = {
  minimumScore: 80,
  minimumNarrativeLength: 500,
  minimumSituationLength: 120,
};`,
      newCode: `// 导入弹性质量判断
import { inferSceneType, validateNarrativeLength } from './flexible-quality.js';

export const TEXT_QUALITY_STANDARD = {
  minimumScore: 80,
  minimumNarrativeLength: 500,  // 保留作为回退值
  minimumSituationLength: 120,
  useFlexibleQuality: process.env.USE_FLEXIBLE_QUALITY !== 'false',
};`,
    },
  },
  'cliche-detector': {
    priority: 'high',
    source: 'server/cliche-detector.js',
    target: 'server/narrative/scene-generator.js',
    description: 'AI套话检测 - 自动检测并拒绝套话',
    integration: {
      line: 10,
      import: `import { comprehensiveCheck } from '../cliche-detector.js';`,
    },
  },
  'dynamic-visual-bible': {
    priority: 'medium',
    source: 'server/domain/dynamic-visual-bible.js',
    target: 'server/images/three-shot-system.js',
    description: '动态视觉圣经 - 从LevelFacts自动提取',
    integration: {
      line: 11,
      oldImport: `import { getVisualBible } from '../domain/visual-bible.js';`,
      newImport: `import { getVisualBible } from '../domain/dynamic-visual-bible.js';`,
    },
  },
  'cold-iron-prompt': {
    priority: 'medium',
    source: 'server/cold-iron-prompt.js',
    target: 'server/narrative/scene-generator.js',
    description: '冷铁叙事提示词 - 六功能段结构',
    integration: {
      line: 13,
      import: `import { COLD_IRON_SYSTEM_PROMPT } from '../cold-iron-prompt.js';`,
    },
  },
  'narrative-state': {
    priority: 'medium',
    source: 'server/narrative-state.js',
    target: 'server/story.js',
    description: '程序结算系统 - debts/wounds/hooks',
    integration: {
      line: 10,
      import: `import { advanceNarrativeState, narrativeStateToConstraints } from './narrative-state.js';`,
    },
  },
};

async function checkModuleExists(moduleName) {
  const module = MODULES[moduleName];
  try {
    await fs.access(module.source);
    console.log(`✅ ${moduleName}: 模块文件存在`);
    return true;
  } catch {
    console.log(`❌ ${moduleName}: 模块文件不存在 (${module.source})`);
    return false;
  }
}

async function checkAllModules() {
  console.log('检查所有模块文件...\n');

  let allExist = true;
  for (const [name, module] of Object.entries(MODULES)) {
    const exists = await checkModuleExists(name);
    if (!exists) allExist = false;
    console.log(`   描述: ${module.description}`);
    console.log(`   优先级: ${module.priority}`);
    console.log('');
  }

  return allExist;
}

async function createBackup(filePath) {
  const backupPath = `${filePath}.backup-${Date.now()}`;
  try {
    await fs.copyFile(filePath, backupPath);
    console.log(`✅ 已创建备份: ${backupPath}`);
    return backupPath;
  } catch (error) {
    console.error(`❌ 创建备份失败: ${error.message}`);
    throw error;
  }
}

async function integrateModule(moduleName, dryRun = true) {
  const module = MODULES[moduleName];
  console.log(`\n${'='.repeat(60)}`);
  console.log(`集成模块: ${moduleName}`);
  console.log(`描述: ${module.description}`);
  console.log(`优先级: ${module.priority}`);
  console.log(`目标文件: ${module.target}`);
  console.log(`${'='.repeat(60)}\n`);

  if (dryRun) {
    console.log('🔍 DRY RUN 模式 - 不会实际修改文件\n');
  }

  // 检查模块文件是否存在
  const exists = await checkModuleExists(moduleName);
  if (!exists) {
    console.log(`❌ 跳过集成：模块文件不存在\n`);
    return false;
  }

  // 检查目标文件是否存在
  try {
    await fs.access(module.target);
    console.log(`✅ 目标文件存在: ${module.target}\n`);
  } catch {
    console.log(`❌ 跳过集成：目标文件不存在 (${module.target})\n`);
    return false;
  }

  // 显示集成计划
  console.log('📋 集成计划:');
  if (module.integration.import) {
    console.log(`   - 添加导入: ${module.integration.import}`);
  }
  if (module.integration.oldImport && module.integration.newImport) {
    console.log(`   - 替换导入:`);
    console.log(`     旧: ${module.integration.oldImport}`);
    console.log(`     新: ${module.integration.newImport}`);
  }
  if (module.integration.oldCode && module.integration.newCode) {
    console.log(`   - 替换代码（第${module.integration.line}行附近）`);
  }
  console.log('');

  if (!dryRun) {
    // 创建备份
    await createBackup(module.target);

    // 这里应该执行实际的文件修改
    // 但由于风险较大，保留为TODO
    console.log('⚠️  实际文件修改功能待实现');
    console.log('   建议：手动按照 docs/archive/2026-07/INTEGRATION_GUIDE_PHASE2.md 进行集成\n');
  } else {
    console.log('✅ DRY RUN 完成 - 无实际修改\n');
  }

  return true;
}

async function runIntegration() {
  console.log('\n' + '='.repeat(70));
  console.log('第二阶段模块集成脚本');
  console.log('='.repeat(70) + '\n');

  // 检查所有模块
  const allExist = await checkAllModules();

  if (!allExist) {
    console.log('\n⚠️  警告：部分模块文件不存在');
    console.log('   请确保所有模块文件已创建\n');
  }

  // 按优先级排序
  const sortedModules = Object.entries(MODULES).sort((a, b) => {
    const priority = { high: 0, medium: 1, low: 2 };
    return priority[a[1].priority] - priority[b[1].priority];
  });

  console.log('\n集成顺序（按优先级）:');
  sortedModules.forEach(([name, module], index) => {
    console.log(`  ${index + 1}. ${name} (${module.priority})`);
  });
  console.log('');

  // DRY RUN 所有模块
  console.log('\n' + '='.repeat(70));
  console.log('开始 DRY RUN 集成检查');
  console.log('='.repeat(70));

  for (const [name] of sortedModules) {
    await integrateModule(name, true);
  }

  console.log('\n' + '='.repeat(70));
  console.log('DRY RUN 完成');
  console.log('='.repeat(70) + '\n');

  console.log('📝 下一步:');
  console.log('  1. 查看 docs/archive/2026-07/INTEGRATION_GUIDE_PHASE2.md 获取详细集成步骤');
  console.log('  2. 手动按照指南逐个集成模块');
  console.log('  3. 每次集成后运行: npm test');
  console.log('  4. 生成3-5个回合验证功能');
  console.log('');

  console.log('⚠️  重要提示:');
  console.log('  - 直接修改主流程代码有风险');
  console.log('  - 建议先在开发分支测试');
  console.log('  - 每个模块都有环境变量开关，可随时回退');
  console.log('  - 集成前务必备份代码');
  console.log('');
}

// 运行脚本
runIntegration().catch(error => {
  console.error('脚本执行失败:', error);
  process.exit(1);
});
