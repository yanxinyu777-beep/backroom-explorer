// Offline replay of the complete published diagnostic draft, with today's
// source contract and quality gate. No LLM calls and no player-save mutation.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { startingInventory, startingPlayer } from '../server/levelSeeds.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { deterministicallyRepairScene } from '../server/narrative/scene-generator.js';
import { validateSimplifiedSceneQuality } from '../server/narrative/simplified-quality.js';

if (!process.argv[2]) throw new Error('Provide a text-validation artifact path');
const original = JSON.parse(await readFile(process.argv[2], 'utf8'));
const source = await levelResourceCache.get(original.slug);
if (!source) throw new Error('Cached source required for offline replay');
const context = { inventory: startingInventory, player: startingPlayer, isContinuation: false };
const sceneCard = buildSceneCardFromContext({ level: normalizeRuntimeLevel(source), actionText: original.actionText, context, turnContract: {} });
const scene = deterministicallyRepairScene({ narrative: original.narrative || original.rejectedNarrative, situation: original.drafts?.[0]?.situation }, sceneCard);
const quality = validateSimplifiedSceneQuality(scene, { ...context, sceneCard });
const result = { originalArtifact: path.basename(process.argv[2]), originalAutomatedPass: original.passed, currentAutomatedPass: quality.valid, quality, modelCalls: 0, manualAcceptance: 'not_granted' };
const dir = path.resolve('artifacts/text-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${new Date().toISOString().replace(/[:.]/gu, '-')}-offline-recheck.json`);
await writeFile(artifact, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ artifact, ...result }, null, 2));
