// Opt-in real image/review integration, isolated from player progress.
import { loadEnvironment } from '../server/config.js';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
import { reviewSceneImageSet } from '../server/images/scene-visual-review.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSceneImages, buildStableGeneratedPromptSpecs } from '../server/backrooms.js';
loadEnvironment();
const live = process.argv.includes('--live');
const negative = process.argv.includes('--negative');
const inspect = process.argv.find((value) => value.startsWith('--inspect='))?.slice(10);
const evidenceFrom = process.argv.find((value) => value.startsWith('--evidence-from='))?.slice(16);
const budget = new GenerationBudget();
const started = Date.now();
const signal = AbortSignal.timeout(390000);
let report;
if (negative || inspect) {
  const ids = inspect ? inspect.split(',') : ['8e539df731ea14e3a6ae9a331046e833a712948f', 'b9f83d530fb5467ec5164f377c937a25a87c3afc', 'fb3fb251e70c8f1cffb8ffb5039450d5511cbf73'];
  if (ids.length !== 3 || !ids.every((id) => /^[a-f0-9]{40}$/u.test(id))) throw new Error('Expected exactly three cached asset ids');
  const buffers = await Promise.all(ids.map((id) => readFile(path.resolve('.cache/cogview', `${id}.img`))));
  const savedState = evidenceFrom ? JSON.parse(await readFile(path.resolve(evidenceFrom), 'utf8')).state : null;
  const specs = savedState ? buildStableGeneratedPromptSpecs(savedState.currentLevel, savedState.currentScene) : [];
  const evidence = specs[0]?.visualSpec?.evidenceText || '这是一间封闭狭小的卫生间。墙面铺着光滑洁白的瓷砖，瓷砖表面覆着薄薄的水雾。温和的白光从灯中发散。洗手台和浴缸边缘放着沐浴露与洗发水。';
  let review;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { review = await withGenerationBudget(budget, () => reviewSceneImageSet(buffers, { evidence, shots: specs.map((spec) => spec.visualSpec?.focusObject || ''), signal })); break; }
    catch (error) {
      review = { name: error.name, code: error.code, status: error.status, providerCode: error.providerCode, reason: error.reason, formatAttempts: error.formatAttempts, reviewOutput: error.reviewOutput };
      if (error.status !== 429) break;
    }
  }
  report = { mode: inspect ? 'inspect-retained-three-images' : 'manual-negative-three-images', ids, evidence, review, expectedValid: negative ? false : undefined, complete: negative ? review.valid === false : review.valid === true,
    manualIssues: ['额外盆栽', '设施轮廓与布局不一致', '灯具排列不一致'] };
} else if (!live) {
  const id = '393a88cd7058a68215678467ee4585ab1de9d9a5';
  const buffer = await readFile(path.resolve('.cache/cogview', `${id}.img`));
  const evidence = '狭小封闭的卫生间，墙面与地面铺光滑瓷砖。暖黄色灯光照着墙面和地面，前方有浴缸，缸边有两瓶洗浴用品。瓷砖接缝清晰。没有人物。';
  const visualSpec = { evidenceText: evidence, semanticContract: buildImageSemanticContract({ currentEvidence: evidence, narrative: evidence }) };
  const local = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, visualSpec });
  const physical = await checkImageQuality(buffer, { minWidth: 1024, minHeight: 932, visualSpec, semanticReview: 'joint' });
  let review;
  try { review = await withGenerationBudget(budget, () => reviewSceneImageSet([buffer], { evidence, signal })); }
  catch (error) { review = { code: error.code, status: error.status, formatAttempts: error.formatAttempts, reviewOutput: error.reviewOutput }; }
  report = { mode: 'real-cached-tile', id, evidence, local, physical, review, complete: physical.valid && review.valid === true };
} else {
  const slug = 'level-c-770';
  const raw = await levelResourceCache.get(slug);
  if (!raw) throw new Error('No real cached level');
  const level = { ...normalizeRuntimeLevel(raw), gallery: [] };
  // Literal narrow scene from the archived bathroom definition; not a novel
  // or an authorized live player turn. No hypothetical warm-light transition.
  const scene = { narrative: '这是一间封闭狭小的卫生间。墙面铺着光滑洁白的瓷砖，瓷砖表面覆着薄薄的水雾。温和的白光从灯中发散。洗手台和浴缸边缘放着沐浴露与洗发水。',
    situation: '当前位置是卫生间。白光照着白瓷砖，洗手台和浴缸可见。', changed: [], statusText: '' };
  const options = { ...scene, runId: 'image-recovery-validation', sceneKey: `recovery-${Date.now()}`, turnCount: 0, levelTurn: 0, signal };
  const attempts = []; let images = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      images = await withGenerationBudget(budget, () => buildSceneImages(level, { ...options, generationAttempt: attempt }));
      attempts.push({ attempt: attempt + 1, completed: images.length === 3 });
      if (images.length === 3) break;
    } catch (error) {
      attempts.push({ attempt: attempt + 1, code: error.code, message: error.message, verifiedCount: error.verifiedCount, reasons: error.imageReasons,
        status: error.status, providerCode: error.providerCode, reason: error.reason, formatAttempts: error.formatAttempts, reviewOutput: error.reviewOutput });
      if (error.code !== 'SCENE_IMAGES_INCOMPLETE' && error.status !== 429) break;
    }
  }
  report = { mode: 'real-three-images', slug, scene, attempts, images, complete: images.length === 3,
    prompts: buildStableGeneratedPromptSpecs(level, options), note: 'Manual inspection of all three images is still required; no narrative or random-opening acceptance is implied.' };
}
report.at = new Date().toISOString(); report.elapsedMs = Date.now() - started; report.budget = budget.snapshot();
const dir = path.resolve('artifacts/image-validation'); await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${report.at.replace(/[:.]/gu, '-')}-image-recovery.json`);
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ artifact, complete: report.complete, attempts: report.attempts,
  localValid: report.local?.valid, physicalValid: report.physical?.valid, review: report.review, imageIds: report.images?.map((image) => image.id), budget: budget.snapshot() }));
process.exitCode = report.complete ? 0 : 1;
setTimeout(() => process.exit(process.exitCode || 0), 1000).unref();
