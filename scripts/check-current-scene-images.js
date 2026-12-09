// Explicit, opt-in real image-provider test. Never run from npm test.
// Uses a literal scene fixture, not an unapproved model draft. No player save.
import { loadEnvironment } from '../server/config.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSceneImages, buildStableGeneratedPromptSpecs } from '../server/backrooms.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

loadEnvironment();
const slug = 'level-189';
const raw = await levelResourceCache.get(slug);
if (!raw) throw new Error('Missing cached source');
const level = { ...normalizeRuntimeLevel(raw), gallery: [] };
const scene = {
  narrative: '眼前是一家比寻常便利店大得多的商店。入口处是收银门厅，自动售货机、收银机和手持扫描器都在这个区域。所有物件表面都带有条形码。扫描器留在原处，尚未被拿起或使用。',
  situation: '当前地点是入口的收银门厅。门厅内有自动售货机、收银机与手持扫描器。没有看见其他人。',
  changed: [], statusText: '',
};
const budget = new GenerationBudget();
const started = performance.now();
const options = { ...scene, sceneKey: `validation:${Date.now()}`, runId: 'validation', turnCount: 0, levelTurn: 0,
  forceGeneratedOnOpening: true, signal: AbortSignal.timeout(300000) };
let result;
try {
  const images = await withGenerationBudget(budget, () => buildSceneImages(level, options));
  result = { images, complete: images.length === 3 };
} catch (error) {
  result = { complete: false, error: error.code || error.name, message: error.message };
}
const dir = path.resolve('artifacts/image-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${new Date().toISOString().replace(/[:.]/gu, '-')}-current-scene.json`);
await writeFile(artifact, JSON.stringify({ slug, scene, prompts: buildStableGeneratedPromptSpecs(level, options),
  ...result, budget: budget.snapshot(), elapsedMs: Math.round(performance.now() - started),
  note: 'Pixel gates are not full visual-semantic proof; manually inspect every returned image.' }, null, 2));
console.log(JSON.stringify({ artifact, ...result, budget: budget.snapshot() }, null, 2));
if (!result.complete) process.exitCode = 1;
