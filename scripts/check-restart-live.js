// One opt-in real Spark opening. No images, no fallback, no unbounded retries.
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createApp } from '../server/index.js';
const slug = process.argv[2] || 'level-c-1712';
if (!/^level-(?:c-)?\d+(?:\.\d+)?$/u.test(slug)) throw new Error('invalid test level');
const server = createApp().listen(0, '127.0.0.1');
await once(server, 'listening');
const events = []; const started = Date.now();
try {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/session/start/stream?level=${slug}`, {
    headers: { 'X-Generation-Operation': `validation-${crypto.randomUUID()}` }, signal: AbortSignal.timeout(275000),
  });
  const body = await response.text();
  for (const block of body.split(/\r?\n\r?\n/u)) {
    const name = block.match(/^event: (.+)$/mu)?.[1];
    const data = block.match(/^data: (.+)$/mu)?.[1];
    if (name && data) events.push({ name, data: JSON.parse(data) });
  }
  const complete = events.find((event) => event.name === 'complete');
  const error = events.find((event) => event.name === 'error')?.data || null;
  const narrative = complete?.data.currentScene?.narrative || '';
  const report = { at: new Date().toISOString(), slug, elapsedMs: Date.now() - started,
    completed: Boolean(complete), han: (narrative.match(/\p{Script=Han}/gu) || []).length,
    stages: events.filter((event) => event.name === 'progress').map((event) => event.data), error,
    narrative, intro: complete?.data.currentLevel?.levelIntroSections || events.find((event) => event.name === 'meta')?.data.currentLevel?.levelIntroSections,
    imageGenerationRequests: 0 };
  await mkdir('artifacts/source-validation/restart-intro', { recursive: true });
  await writeFile(`artifacts/source-validation/restart-intro/${report.at.replace(/[:.]/gu, '-')}-${slug}.json`, JSON.stringify(report, null, 2));
  await writeFile(`artifacts/source-validation/restart-intro/${slug}-live.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ slug, completed: report.completed, han: report.han, elapsedMs: report.elapsedMs, error,
    creativeStages: report.stages.filter((event) => event.phase === 'model_call') }));
} finally {
  server.closeIdleConnections?.(); await new Promise((resolve) => server.close(resolve));
}
