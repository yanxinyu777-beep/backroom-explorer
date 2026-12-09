#!/usr/bin/env node
/**
 * LevelPack 基础图库批量生成工具
 *
 * 用法：
 *   node scripts/build-level-pack.js level-0            # 生成单个层级
 *   node scripts/build-level-pack.js level-0 level-1    # 生成多个层级
 *   node scripts/build-level-pack.js --list             # 列出已有资产包
 *
 * 说明：
 * - 读取层级视觉圣经，为每类镜头生成基础图片（约 18-30 张）
 * - 图片经 CogView 生成后落盘到 .cache/level-packs/<slug>/images/
 * - 生成会消耗 API 配额，注意限流；失败的镜头自动跳过
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 手动加载 .env
function loadDotEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
}

loadDotEnv();

const { buildLevelBaseImagePrompts } = await import('../server/domain/visual-bible.js');
const {
  loadLevelPack,
  createEmptyLevelPack,
  addImageToPack,
  getLevelPackStats,
  listAllLevelPacks,
} = await import('../server/domain/level-pack.js');
const { generateCogViewImageSet, readGeneratedImageAsset } = await import('../server/cogview.js');

/**
 * 生成单张图片并返回 buffer
 */
async function generateImageBuffer(prompt, cacheKey) {
  const results = await generateCogViewImageSet({
    cacheKey,
    promptSpecs: [{ prompt, caption: 'level-pack' }],
  });

  const first = Array.isArray(results) ? results.find(Boolean) : null;
  if (!first?.id) {
    throw new Error('CogView 未返回有效图片');
  }

  const asset = await readGeneratedImageAsset(first.id);
  if (!asset?.buffer) {
    throw new Error('无法读取生成的图片数据');
  }
  return asset.buffer;
}

/**
 * 为单个层级构建基础图库
 */
async function buildForLevel(levelSlug) {
  console.log(`\n===== 开始为 ${levelSlug} 生成基础图库 =====`);

  const existing = await getLevelPackStats(levelSlug);
  if (existing.exists) {
    console.log(`已有资产包（${existing.total} 张），将追加生成。`);
  } else {
    await createEmptyLevelPack(levelSlug);
  }

  const prompts = buildLevelBaseImagePrompts(levelSlug);
  console.log(`计划生成 ${prompts.length} 张图片。`);

  let ok = 0;
  let fail = 0;

  for (const spec of prompts) {
    const label = `${spec.type} #${spec.slot + 1}`;
    try {
      const cacheKey = `levelpack:${levelSlug}:${spec.type}:${spec.slot}:${crypto
        .createHash('sha1')
        .update(spec.prompt)
        .digest('hex')
        .slice(0, 8)}`;

      process.stdout.write(`  生成 ${label} ... `);
      const buffer = await generateImageBuffer(spec.prompt, cacheKey);

      await addImageToPack(levelSlug, spec.type, buffer, {
        description: spec.prompt.split('，').slice(2, 4).join('，'),
        tags: extractTags(spec.prompt),
        prompt: spec.prompt,
      });

      ok += 1;
      console.log(`✓ (${ok}/${prompts.length})`);
    } catch (error) {
      fail += 1;
      console.log(`✗ ${error.message}`);
      // 限流时稍作等待
      if (/limit|429|频繁|timeout/i.test(error.message)) {
        await sleep(3000);
      }
    }
  }

  const stats = await getLevelPackStats(levelSlug);
  console.log(`\n${levelSlug} 完成：成功 ${ok}，失败 ${fail}，资产包共 ${stats.total} 张。`);
  console.log(`  空间:${stats.counts.space} 细节:${stats.counts.detail} 压力:${stats.counts.pressure} 出口:${stats.counts.exit}`);
}

function extractTags(prompt) {
  const keywords = ['走廊', '门', '墙', '地面', '灯', '光', '水', '平台', '楼梯', '窗', '房间', '管道', '阴影', '细节', '全景', '通道', '出口'];
  return keywords.filter((k) => prompt.includes(k));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ===== 主流程 =====
const args = process.argv.slice(2);

if (args.length === 0 || args.includes('--help')) {
  console.log('用法: node scripts/build-level-pack.js <level-slug> [level-slug...]');
  console.log('     node scripts/build-level-pack.js --list');
  process.exit(0);
}

if (args.includes('--list')) {
  const packs = await listAllLevelPacks();
  if (packs.length === 0) {
    console.log('尚无任何 LevelPack。');
  } else {
    console.log('已有 LevelPack：');
    for (const p of packs) {
      console.log(`  ${p.slug}: ${p.total} 张 (空间${p.counts.space}/细节${p.counts.detail}/压力${p.counts.pressure}/出口${p.counts.exit})`);
    }
  }
  process.exit(0);
}

const levels = args.filter((a) => !a.startsWith('--'));
for (const slug of levels) {
  await buildForLevel(slug);
}
console.log('\n全部完成。');
process.exit(0);
