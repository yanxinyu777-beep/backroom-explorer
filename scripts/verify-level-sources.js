// Real application path, no LLM/image calls. Bounded, sequential public reads.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getLevelData } from '../server/backrooms.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { hasCompleteLore } from '../server/lore-source.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';

const supplied = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const slugs = process.argv.includes('--cached') ? (await levelResourceCache.list()).map((level) => level.slug)
  : supplied.length ? supplied : ['level-189', 'level-37', 'level-0', 'level-11', 'level-c-1235', 'level-c-1', 'level-c-11', 'level-c-396'];
const report = { startedAt: new Date().toISOString(), modelCalls: 0, results: [] };
const dir = path.resolve('artifacts/source-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${report.startedAt.replace(/[:.]/gu, '-')}-live-source-audit.json`);
for (const slug of slugs) {
  const started = Date.now();
  try {
    const before = await levelResourceCache.get(slug);
    const level = await getLevelData(slug, { forceRefresh: true, timeoutMs: 6500, fetchBranches: false, fetchSupplementary: false });
    if (!hasCompleteLore(level) || level.stale) throw new Error(`not_fresh_complete:${level.errorReason || ''}`);
    await levelResourceCache.set(level);
    const source = level.loreSource;
    const card = buildSceneCardFromContext({ level, actionText: '观察周围环境', context: {}, turnContract: {} });
    const full = source.entries.map((entry) => entry.text).join('\n');
    const selected = card.levelFacts.allowedFacts.join('\n');
    const checks = {
      'level-189': [/收银员/u, /免费/u, /扫描|扫码/u, /规则/u],
      'level-c-1235': [/哥玛河/u, /粉红色砖墙/u, /原住民/u, /请求带自己出城/u],
      'level-37': [/水/u, /实体/u, /没有任何人报告/u],
    };
    const missing = (checks[slug] || []).filter((pattern) => !pattern.test(full)).map(String);
    if (missing.length) throw new Error(`missing_expected_evidence:${missing.join(',')}`);
    if (slug === 'level-189' && (!/收银员/u.test(selected) || !/免费/u.test(selected) || /安保监控屏|一行人进入|收银员：/u.test(selected))) throw new Error('incorrect_current_scene_retrieval');
    const row = { slug, ok: true, elapsedMs: Date.now() - started, beforeChars: before?.loreSource?.chars || (before?.blocks || []).join('').length,
      chars: source.chars, entries: source.entries.length, sections: [...new Set(source.entries.map((entry) => entry.section.join('/')))],
      imageLinks: source.images.length, gallery: level.gallery.length, entities: level.entities, transport: source.transport, selectedFacts: card.levelFacts.allowedFacts, factBudget: card.levelFacts.selectionAudit };
    report.results.push(row);
    console.log(JSON.stringify({ slug, ok: true, ms: row.elapsedMs, chars: row.chars, entries: row.entries, images: row.imageLinks }));
  } catch (error) {
    const row = { slug, ok: false, elapsedMs: Date.now() - started, error: error.message, causes: error.errors?.map((e) => e.message) };
    report.results.push(row);
    console.log(JSON.stringify(row));
  }
  report.finishedAt = new Date().toISOString();
  report.passed = report.results.filter((row) => row.ok).length;
  report.failed = report.results.length - report.passed;
  await writeFile(artifact, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ artifact, passed: report.passed, failed: report.failed }));
process.exitCode = report.failed ? 1 : 0;
