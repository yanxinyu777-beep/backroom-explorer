// Opt-in real-model smoke check. Never run from npm test: at most one draft
// and three progressive revisions; no images or player-save mutation.
import { loadEnvironment } from '../server/config.js';
import { levelResourceCache } from '../server/level-resource-cache.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { startingInventory, startingPlayer } from '../server/levelSeeds.js';
import { completeJson } from '../server/glm.js';
import { generateSceneWithSceneCard } from '../server/narrative/scene-generator.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';

loadEnvironment();
const slug = process.argv[2] || 'level-189';
const actionText = process.argv[3] || '观察通道连接的方向';
const cached = await levelResourceCache.get(slug);
if (!cached) throw new Error(`No cached source for ${slug}`);
let calls = 0;
let stageCalls = 0;
const replayFile = process.argv[4]?.startsWith('--') ? '' : process.argv[4] || '';
const replayOffset = Number(process.argv.find((arg) => arg.startsWith('--replay-offset='))?.split('=')[1] || 0);
if (!Number.isInteger(replayOffset) || replayOffset < 0 || replayOffset > 3) throw new Error('Invalid replay offset');
const replayDrafts = replayFile ? (JSON.parse(await readFile(replayFile, 'utf8')).drafts || []).slice(replayOffset) : [];
const replayCount = replayFile ? Number(process.argv.find((arg) => arg.startsWith('--replay-count='))?.split('=')[1] || 1) : 0;
if (!Number.isInteger(replayCount) || replayCount < 0 || replayCount > 3 || replayCount > replayDrafts.length) throw new Error('Replay count must be 0-3 and available in artifact');
if (replayCount && !Array.isArray(replayDrafts[0]?.paragraphs) && typeof replayDrafts[0]?.narrative !== 'string') {
  throw new Error('Replay must start from a complete draft, not a paragraph replacement response');
}
const drafts = [];
const level = normalizeRuntimeLevel(cached);
const previousFile = process.argv.find((arg) => arg.startsWith('--previous='))?.slice('--previous='.length) || '';
const previous = previousFile ? JSON.parse(await readFile(previousFile, 'utf8')) : null;
if (previous && (!previous.passed || previous.slug !== slug)) throw new Error('Continuation requires a passed prior scene in the same level');
const context = { inventory: startingInventory, player: startingPlayer, isContinuation: Boolean(previous),
  ...(previous ? { previousAction: previous.actionText, previousOutcome: previous.situation || previous.narrative?.slice(-250),
    previousAnchor: previous.temporaryAnchor || '', previousHook: previous.unresolvedHook || '' } : {}),
};
const card = buildSceneCardFromContext({ level, actionText, context, turnContract: {} });
const started = performance.now();
async function report(result) {
  const dir = path.resolve('artifacts/text-validation');
  await mkdir(dir, { recursive: true });
  const filename = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${slug.replace(/[^a-z0-9-]/giu, '')}.json`;
  const artifact = path.join(dir, filename);
  await writeFile(artifact, JSON.stringify({ ...result, acceptance: 'automated-only; manual literary review required', stageCalls, replayFile, replayCount, replayOffset, previousFile,
    inputFacts: card.levelFacts, developmentFacts: card.developmentFacts, drafts }, null, 2), 'utf8');
  console.log(JSON.stringify({ ...result, artifact }, null, 2));
}
const modelComplete = async (options) => {
  stageCalls += 1;
  if (stageCalls <= replayCount) { const replayDraft = replayDrafts[stageCalls - 1]; drafts.push(replayDraft); return replayDraft; }
  if (++calls > 4) throw new Error('Smoke check exceeded four creative calls');
  const response = await completeJson(options);
  drafts.push(response);
  return response;
};
try {
  const scene = await generateSceneWithSceneCard({
    level, actionText,
    context,
    turnContract: {}, signal: AbortSignal.timeout(285000), modelComplete,
    onProgress: ({ phase, issues }) => console.log(JSON.stringify({ phase, issues })),
  });
  await report({
    slug, actionText, calls, elapsedMs: Math.round(performance.now() - started),
    passed: true, han: scene.narrative.match(/\p{Script=Han}/gu)?.length ?? 0,
    narrative: scene.narrative, quote: scene.impressionQuote,
    situation: scene.situation, temporaryAnchor: scene.temporaryAnchor, unresolvedHook: scene.unresolvedHook,
    quality: scene._qualityResult,
    revisions: scene._revisionHistory,
  });
} catch (error) {
  await report({
    slug, actionText, calls, elapsedMs: Math.round(performance.now() - started),
    passed: false, code: error.code || error.name,
    quality: error.qualityResult, rejectedNarrative: error.rejectedNarrative, revisions: error.revisions,
  });
  process.exitCode = 1;
}
