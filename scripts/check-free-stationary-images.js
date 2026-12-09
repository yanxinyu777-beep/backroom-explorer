// One independent image-generation capability probe. No game save or text
// generation, no paid model, no display certificate. Inspect actual originals.
import { mkdir, writeFile } from 'node:fs/promises';
import { generateCogViewImageSet, readGeneratedImageAsset } from '../server/cogview.js';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { buildImageSemanticContract } from '../server/images/semantic-gate.js';
import '../server/config.js';

// General source-backed Level0 surfaces plus an explicit local game instance;
// not a claim that the original article published this exact room blueprint.
const evidence = '同一间空房间，泛黄的墙纸、潮湿地毯、不规则安装的荧光灯。没有本次来源确认的门、窗、家具、机器或人物。';
const blueprint = 'Photorealistic high-resolution Backrooms interior. One empty rectangular local room, yellow patterned wallpaper, damp carpet, unevenly installed fluorescent ceiling fixtures. This is one fixed local game layout, not three unrelated rooms. Preserve wall junctions, carpet and lamp placement across views. No doors, windows, furniture, objects, people or creatures. Rich natural texture, realistic fluorescent lighting, subtle imperfections. Not a painting, not a schematic.';
const views = ['Wide view from the front-left floor position toward the opposite corner.',
  'Medium view from the same floor area, camera turned toward the right wall junction.',
  'Detail view of the carpet and yellow wall junction from the same room, ceiling lighting consistent.'];
const specs = views.map((view, slot) => ({ slot, prompt: `${blueprint} ${view}`,
  caption: `原地控制镜头${slot + 1}`, visualSpec: { evidenceText: evidence,
    semanticContract: buildImageSemanticContract({ levelSlug: 'level-0', narrative: evidence, currentEvidence: evidence }) } }));
const at = new Date().toISOString();
const report = { clientDate: '2026-10-09', at, purpose: 'stationary-free-image-generation-probe',
  sourceSceneType: 'program-selected-source-compatible-local-instance', prompts: specs,
  providerInvoked: false, approvedImages: 0, jointSceneQualified: false };
const artifact = `artifacts/image-validation/${at.replace(/[:.]/gu, '-')}-stationary-generation-probe.json`;
const checkpoint = async () => { await mkdir('artifacts/image-validation', { recursive: true });
  await writeFile(artifact, JSON.stringify(report, null, 2)); };
await checkpoint();
if (process.argv.includes('--live')) {
  const budget = new GenerationBudget();
  await withGenerationBudget(budget, async () => {
    try {
      report.providerInvoked = true;
      const candidates = await generateCogViewImageSet({ cacheKey: `stationary-feasibility-${at}`, promptSpecs: specs });
      report.candidates = [];
      for (const candidate of candidates.filter(Boolean)) {
        const asset = await readGeneratedImageAsset(candidate.id);
        const quality = asset ? await checkImageQuality(asset.buffer, { minWidth: 1024, minHeight: 932,
          semanticReview: 'joint', checkText: true, visualSpec: specs[report.candidates.length].visualSpec }) : null;
        // Store no signed provider URL in this diagnostic.
        report.candidates.push({ id: candidate.id, url: candidate.url, caption: candidate.caption, quality,
          rawPixelsPreserved: true, approved: false });
        await checkpoint();
      }
    } catch (error) { report.error = { code: error.code || error.name,
      providerCode: error.providerCode, providerStatus: error.status, reason: error.reason,
      retryable: error.retryable, retryAfterMs: error.retryAfterMs }; }
    finally { report.budget = budget.snapshot(); await checkpoint(); }
  });
}
console.log(JSON.stringify({ artifact, providerInvoked: report.providerInvoked,
  candidateCount: report.candidates?.length ?? 0, approvedImages: 0, jointSceneQualified: false,
  budget: report.budget?.used, error: report.error?.code, providerCode: report.error?.providerCode }));
if (process.argv.includes('--live') && report.candidates?.length !== 3) process.exitCode = 1;
