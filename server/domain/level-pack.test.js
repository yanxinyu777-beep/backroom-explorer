import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyLevelPack,
  loadLevelPack,
  addImageToPack,
  getLevelPackStats,
  matchImageFromPack,
  readLevelPackImage,
} from './level-pack.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 使用合法 kebab-case slug（真实层级 slug 从不含下划线）
const TEST_SLUG = 'zzz-test-level';
const packDir = path.resolve(__dirname, '../../.cache/level-packs', TEST_SLUG);

async function cleanup() {
  await fs.rm(packDir, { recursive: true, force: true });
}

test('创建空资产包并加载', async (t) => {
  t.after(cleanup);

  const pack = await createEmptyLevelPack(TEST_SLUG);
  assert.equal(pack.slug, TEST_SLUG);
  assert.equal(pack.version, 1);

  const loaded = await loadLevelPack(TEST_SLUG);
  assert.ok(loaded);
  assert.equal(loaded.slug, TEST_SLUG);
});

test('不存在的资产包返回 null', async () => {
  const loaded = await loadLevelPack('__nonexistent__');
  assert.equal(loaded, null);
});

test('添加图片并统计', async (t) => {
  t.after(cleanup);

  await createEmptyLevelPack(TEST_SLUG);
  const fakeImage = Buffer.from('fake-png-data');

  await addImageToPack(TEST_SLUG, 'space', fakeImage, {
    description: '黄色走廊全景',
    tags: ['走廊', '全景'],
    prompt: 'test prompt',
  });

  const stats = await getLevelPackStats(TEST_SLUG);
  assert.equal(stats.exists, true);
  assert.equal(stats.counts.space, 1);
  assert.equal(stats.total, 1);
});

test('匹配图片按关键词', async (t) => {
  t.after(cleanup);

  await createEmptyLevelPack(TEST_SLUG);
  await addImageToPack(TEST_SLUG, 'space', Buffer.from('img1'), {
    description: '走廊全景',
    tags: ['走廊'],
  });

  const matched = await matchImageFromPack(TEST_SLUG, {
    type: 'space',
    subject: '走廊尽头',
  });

  assert.ok(matched);
  assert.equal(matched.source, 'level_pack');
});

test('evidence 节拍映射到 detail 图库', async (t) => {
  t.after(cleanup);

  await createEmptyLevelPack(TEST_SLUG);
  await addImageToPack(TEST_SLUG, 'detail', Buffer.from('img1'), {
    description: '墙面纹理特写',
    tags: ['墙'],
  });

  // evidence 类型应匹配到 detail 图库
  const matched = await matchImageFromPack(TEST_SLUG, {
    type: 'evidence',
    subject: '墙面细节',
  });

  assert.ok(matched, 'evidence 应匹配到 detail 图库');
  assert.equal(matched.source, 'level_pack');
});

test('空资产包匹配返回 null', async (t) => {
  t.after(cleanup);

  await createEmptyLevelPack(TEST_SLUG);
  const matched = await matchImageFromPack(TEST_SLUG, {
    type: 'space',
    subject: '走廊',
  });

  assert.equal(matched, null);
});

test('readLevelPackImage 读取已存在的图片', async (t) => {
  t.after(cleanup);

  await createEmptyLevelPack(TEST_SLUG);
  await addImageToPack(TEST_SLUG, 'space', Buffer.from('fakepng'), {
    description: '测试图',
  });

  const img = await readLevelPackImage(TEST_SLUG, 'space-001.png');
  assert.ok(img);
  assert.equal(img.contentType, 'image/png');
  assert.ok(Buffer.isBuffer(img.buffer));
});

test('readLevelPackImage 拦截路径穿越', async () => {
  const bad1 = await readLevelPackImage(TEST_SLUG, '../../../etc/passwd');
  assert.equal(bad1, null);

  const bad2 = await readLevelPackImage('../../etc', 'space-001.png');
  assert.equal(bad2, null);

  const bad3 = await readLevelPackImage(TEST_SLUG, 'evil.txt');
  assert.equal(bad3, null);
});

test('readLevelPackImage 不存在的文件返回 null', async () => {
  const img = await readLevelPackImage('__nope__', 'space-999.png');
  assert.equal(img, null);
});
