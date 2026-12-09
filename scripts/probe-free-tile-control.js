// Single free control, not a scene/gallery approval or a player recovery.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';
import { generateCogViewImageSet, readGeneratedImageAsset } from '../server/cogview.js';

if (process.argv.slice(2).some((arg) => arg !== '--live')) throw new Error('INVALID_ARGUMENT');
if (!process.argv.includes('--live')) { console.log(JSON.stringify({ providerCalls: 0 })); process.exit(0); }
loadEnvironment();
const prompt = '白色瓷砖墙面的微距照片，只有光滑白色瓷砖表面与接缝，均匀白光，局部铺满画面。真实摄影。';
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, textCalls: 0, textHttp: 0, imageHttp: 1, visionHttp: 0, totalMs: 60000 } });
const report = { diagnosticOnly: true, grantsQualityApproval: false, prompt,
  textCalls: 0, visionHttp: 0, playerSaveChanged: false };
try {
  const images = await withGenerationBudget(budget, () => generateCogViewImageSet({
    cacheKey: `isolated-simple-tile-${crypto.randomUUID()}`, promptSpecs: [{ prompt, caption: '单图能力控制，不是游戏合格图' }],
  }));
  if (images.length !== 1) throw new Error('CONTROL_PIXEL_MISSING');
  report.assetId = images[0].id;
  const asset = await readGeneratedImageAsset(report.assetId);
  const metadata = JSON.parse(await readFile(`.cache/cogview/${report.assetId}.json`, 'utf8'));
  report.pixelSha256 = crypto.createHash('sha256').update(asset.buffer).digest('hex');
  report.receipt = metadata.providerReceipt;
} catch (error) { report.error = { code: error.code || 'CONTROL_FAILED' }; }
report.budget = budget.snapshot();
const output = `artifacts/image-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-simple-tile-control.json`;
await mkdir('artifacts/image-validation', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, assetId: report.assetId, receipt: report.receipt, used: report.budget.used,
  error: report.error, grantsQualityApproval: false }));
