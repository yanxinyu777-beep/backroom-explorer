/**
 * LevelFacts 验证测试
 *
 * 测试 Level 828 示例数据的验证功能
 */

import { validateLevelFacts } from './level-facts-validator.js';
import level828Facts from './level-facts-example.js';

console.log('='.repeat(80));
console.log('LevelFacts 数据结构验证测试');
console.log('='.repeat(80));
console.log();

// 验证 Level 828 数据
console.log('验证 Level C-828 "枕头堡" 数据...');
console.log();

const result = validateLevelFacts(level828Facts);

console.log(`验证结果: ${result.valid ? '✓ 通过' : '✗ 失败'}`);
console.log();

if (result.errors.length > 0) {
  console.log(`发现 ${result.errors.length} 个错误:`);
  result.errors.forEach((error, index) => {
    console.log(`  ${index + 1}. ${error}`);
  });
  console.log();
}

if (result.warnings.length > 0) {
  console.log(`发现 ${result.warnings.length} 个警告:`);
  result.warnings.forEach((warning, index) => {
    console.log(`  ${index + 1}. ${warning}`);
  });
  console.log();
}

if (result.valid) {
  console.log('✓ 所有验证通过！');
  console.log();

  // 显示数据统计
  console.log('数据统计:');
  console.log(`  - 层级标识: ${level828Facts.identity.slug}`);
  console.log(`  - 层级名称: ${level828Facts.identity.title} "${level828Facts.identity.alias}"`);
  console.log(`  - 空间描述: ${level828Facts.space.length} 条`);
  console.log(`  - 材质事实: ${level828Facts.materials.length} 条`);
  console.log(`  - 感官规则: ${level828Facts.sensoryRules.length} 条`);
  console.log(`  - 异常现象: ${level828Facts.anomalies.length} 条`);
  console.log(`  - 危险因素: ${level828Facts.hazards.length} 条`);
  console.log(`  - 实体信息: ${level828Facts.entities.length} 条`);
  console.log(`  - 资源信息: ${level828Facts.resources.length} 条`);
  console.log(`  - 出口信息: ${level828Facts.exits.length} 条`);
  console.log(`  - 可游戏性: ${level828Facts.playability.playable ? '适合' : '不适合'}`);
  console.log();

  // 显示完整性信息
  console.log('完整性信息:');
  console.log(`  - 数据版本: ${level828Facts.version}`);
  console.log(`  - 最后更新: ${level828Facts.lastUpdated}`);
  console.log(`  - 完整性哈希: ${level828Facts.integrityHash.substring(0, 16)}...`);
  console.log();

  // 显示示例证据
  console.log('示例证据（第一条空间描述）:');
  const firstSpace = level828Facts.space[0];
  console.log(`  描述: ${firstSpace.description}`);
  console.log(`  标签: ${firstSpace.tags.join(', ')}`);
  console.log(`  证据来源: ${firstSpace.evidence.sourceUrl}`);
  console.log(`  证据章节: ${firstSpace.evidence.section}`);
  console.log(`  证据摘录: ${firstSpace.evidence.evidence}`);
  console.log(`  内容哈希: ${firstSpace.evidence.contentHash.substring(0, 16)}...`);
  console.log(`  抓取时间: ${firstSpace.evidence.extractedAt}`);
  console.log();
}

console.log('='.repeat(80));
console.log('测试完成');
console.log('='.repeat(80));
