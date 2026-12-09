// Opt-in controlled defect injection. A real recorded draft is the base;
// repeated touches are synthetic, never represented as the user's exact turn.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { loadEnvironment } from '../server/config.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { startingPlayer, startingInventory } from '../server/levelSeeds.js';
import { generateSceneWithSceneCard, completeSituationFromNarrative } from '../server/narrative/scene-generator.js';
import { detectMicroActionLoops } from '../server/narrative/simplified-quality.js';
import { completeJson } from '../server/glm.js';

loadEnvironment();
const file = process.argv[2];
if (!file) throw new Error('Provide a recorded scene');
const sample = JSON.parse(await readFile(file, 'utf8'));
const level = normalizeRuntimeLevel(await levelResourceCache.get(sample.slug));
const paragraphs = sample.narrative.split('\n\n');
const injection = '我用手指摸过木柱，掌心按住表面，指尖再次蹭过木纹，仍是刚才的触感。';
for (const index of [2, 4, 6]) paragraphs[index] = injection + paragraphs[index];
const narrative = paragraphs.join('\n\n');
const loops = detectMicroActionLoops(narrative, sample.actionText);
if (!loops.length) throw new Error('Defect injection did not trigger microloop');
let stages = 0;
let calls = 0;
const requests = [];
const drafts = [];
let result;
const start = Date.now();
try {
  const scene = await generateSceneWithSceneCard({ level, actionText: sample.actionText,
    context: { inventory: startingInventory, player: startingPlayer, isContinuation: false }, turnContract: {},
    signal: AbortSignal.timeout(220000), modelComplete: async (options) => {
      stages += 1;
      if (stages === 1) return { paragraphs, situation: completeSituationFromNarrative('', narrative) };
      if (++calls > 3) throw new Error('Exceeded controlled repair budget');
      requests.push({ system: options.system, user: options.user });
      const draft = await completeJson(options); drafts.push(draft); return draft;
    },
    onProgress: (event) => console.log(JSON.stringify(event)),
  });
  result = { passed: true, narrative: scene.narrative, quality: scene._qualityResult, revisions: scene._revisionHistory };
} catch (error) { result = { passed: false, code: error.code, quality: error.qualityResult, narrative: error.rejectedNarrative, revisions: error.revisions }; }
await mkdir('artifacts/text-validation', { recursive: true });
const artifact = `artifacts/text-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-injected-microloop.json`;
await writeFile(artifact, JSON.stringify({ kind: 'synthetic-defect-on-real-draft', file, injectedNarrative: narrative, injectedLoops: loops,
  ...result, calls, stages, elapsedMs: Date.now() - start, drafts, requests }, null, 2));
console.log(JSON.stringify({ artifact, calls, elapsedMs: Date.now() - start, ...result }, null, 2));
if (!result.passed) process.exitCode = 1;
