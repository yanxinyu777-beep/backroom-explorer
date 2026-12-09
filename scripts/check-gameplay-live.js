// Opt-in actual product routes. Isolated run; never reads player localStorage.
// This is not a synthetic short scene and not an automatic literary verdict.
import { createApp } from '../server/index.js';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LEVEL_SLUG_PATTERN } from '../server/level-identity.js';
import { startRunStreaming, continueStoryStreaming } from '../server/story.js';

const requested = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || '';
if (requested && !LEVEL_SLUG_PATTERN.test(requested)) throw new Error('invalid test level');
const withImages = process.argv.includes('--images');
const withContinuation = process.argv.includes('--continue');
const resumeFrom = process.argv.find((arg) => arg.startsWith('--resume='))?.slice(9);
if (process.argv.includes('--diagnostics')) process.env.TEXT_DIAGNOSTICS = 'true';
// A controlled same-model drafting comparison, not a second model, extra
// budget or change to the user's running production service.
if (process.argv.includes('--blocks')) process.env.TEXT_DRAFTING_MODE = 'blocks';
if (process.argv.includes('--chapters')) process.env.TEXT_DRAFTING_MODE = 'chapters';
const workshop = process.argv.includes('--workshop');
const server = createApp(workshop ? { services: {
  startRunStreaming: (emit, options) => startRunStreaming(emit, { ...options, writingTaskMode: 'workshop' }),
  continueStoryStreaming: (state, emit, options) => continueStoryStreaming(state, emit, { ...options, writingTaskMode: 'workshop' }),
} } : {}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const operation = `validation-game-${crypto.randomUUID()}`;
const started = Date.now();
const report = { at: new Date().toISOString(), requested: requested || 'random', writingTaskMode: workshop ? 'workshop' : 'standard', stages: [], imageAttempts: [], completed: false };
async function checkpoint() {
  const dir = path.resolve('artifacts/gameplay-validation');
  await mkdir(dir, { recursive: true });
  const artifact = path.join(dir, `${report.at.replace(/[:.]/gu, '-')}-${report.slug || requested || 'random'}.json`);
  await writeFile(artifact, JSON.stringify(report, null, 2));
  return artifact;
}
function readEvents(value) {
  return value.split(/\r?\n\r?\n/u).flatMap((block) => {
    const name = block.match(/^event: (.+)$/mu)?.[1];
    const data = block.match(/^data: (.+)$/mu)?.[1];
    return name && data ? [{ name, data: JSON.parse(data) }] : [];
  });
}
try {
  let events;
  if (resumeFrom) {
    const previous = JSON.parse(await readFile(path.resolve(resumeFrom), 'utf8'));
    if (!previous.textComplete || !previous.state?.currentScene?.narrative) throw new Error('No accepted diagnostic state to resume');
    report.mode = 'isolated-saved-text-image-recheck';
    report.resumedFrom = path.resolve(resumeFrom);
    events = [{ name: 'complete', data: previous.state }];
  } else {
    const response = await fetch(`${base}/api/session/start/stream${requested ? `?level=${requested}` : ''}`, {
      headers: { 'X-Generation-Operation': operation }, signal: AbortSignal.timeout(275000),
    });
    events = readEvents(await response.text());
  }
  report.stages = events.filter(({ name }) => name === 'progress').map(({ data }) => data);
  const state = events.find(({ name }) => name === 'complete')?.data;
  report.error = events.find(({ name }) => name === 'error')?.data || null;
  report.textComplete = Boolean(state);
  if (state) {
    report.state = state;
    report.slug = state.currentLevel.slug;
    report.han = (state.currentScene.narrative.match(/\p{Script=Han}/gu) || []).length;
    console.log(JSON.stringify({ stage: 'text', slug: report.slug, han: report.han,
      calls: report.stages.filter(({ phase }) => phase === 'model_call').length, elapsedMs: Date.now() - started }));
    await checkpoint();
    if (withImages) {
      // Same operation identity retains the product's shared turn budget.
      // Missing image slots use the application's retained-candidate cache.
      for (let attempt = 0; attempt < 5; attempt++) {
        const imageResponse = await fetch(`${base}/api/images/regenerate-scene`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': operation },
          body: JSON.stringify({ ...state, generationAttempt: attempt }), signal: AbortSignal.timeout(150000),
        });
        const data = await imageResponse.json();
        report.imageAttempts.push({ attempt: attempt + 1, status: imageResponse.status, ...data });
        console.log(JSON.stringify({ stage: 'images', attempt: attempt + 1, status: imageResponse.status,
          count: data.sceneImages?.length || 0, error: data.error, detail: data.detail,
          providerStatus: data.providerStatus, providerCode: data.providerCode, reason: data.reason, detectorPhase: data.detectorPhase }));
        await checkpoint();
        if (imageResponse.ok && data.sceneImages?.length === 3) {
          report.images = data.sceneImages;
          report.assetChecks = await Promise.all(report.images.map(async (image) => {
            const assetResponse = await fetch(new URL(image.url, base));
            return { id: image.id, status: assetResponse.status, contentType: assetResponse.headers.get('content-type'),
              bytes: (await assetResponse.arrayBuffer()).byteLength };
          }));
          report.imagesComplete = report.assetChecks.every(({ status, contentType, bytes }) => status === 200 && contentType?.startsWith('image/') && bytes > 5000);
          break;
        }
        if (!data.retryable && !['scene_images_incomplete', 'SCENE_IMAGES_INCOMPLETE'].includes(data.error)) break;
      }
    }
    if (withContinuation) {
      // Every real player action has its own bounded operation; it is not an
      // extra retry of the first turn. Only this isolated test state is sent.
      const action = process.argv.find((arg) => arg.startsWith('--action='))?.slice(9)
        || state.currentScene.suggestedActions?.find((value) => /观察|辨认|检查/u.test(value))
        || state.currentScene.suggestedActions?.[0] || '观察当前位置';
      const nextStarted = Date.now();
      const next = await fetch(`${base}/api/story/continue/stream`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Generation-Operation': `validation-next-${crypto.randomUUID()}` },
        body: JSON.stringify({ ...state, action }), signal: AbortSignal.timeout(275000) });
      const nextEvents = readEvents(await next.text());
      const nextState = nextEvents.find(({ name }) => name === 'complete')?.data;
      const nextScene = nextState?.scene || nextState?.currentScene;
      report.continuation = { action, state: nextState, stages: nextEvents.filter(({ name }) => name === 'progress').map(({ data }) => data),
        error: nextEvents.find(({ name }) => name === 'error')?.data, elapsedMs: Date.now() - nextStarted };
      report.continuationComplete = Boolean(nextScene?.narrative);
      console.log(JSON.stringify({ stage: 'continuation', completed: report.continuationComplete,
        han: (nextScene?.narrative?.match(/\p{Script=Han}/gu) || []).length, elapsedMs: report.continuation.elapsedMs,
        error: report.continuation.error }));
    }
    report.completed = report.textComplete && (!withImages || report.imagesComplete === true) && (!withContinuation || report.continuationComplete === true);
  }
} catch (error) {
  report.exception = { name: error.name, message: error.message };
} finally {
  report.elapsedMs = Date.now() - started;
  report.note = 'Route success is not literary or manual image acceptance. No player save was changed.';
  const artifact = await checkpoint();
  console.log(JSON.stringify({ artifact, completed: report.completed, textComplete: report.textComplete,
    imagesComplete: report.imagesComplete, error: report.error, exception: report.exception, elapsedMs: report.elapsedMs }));
  server.closeIdleConnections?.();
  await new Promise((resolve) => server.close(resolve));
  process.exitCode = report.completed ? 0 : 1;
}
