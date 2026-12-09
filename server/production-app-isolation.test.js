import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createProductionApp } from './index.js';
import { loadConfig } from './config.js';
import { currentGenerationBudget, GENERATION_LIMITS, WEB_BEST_DRAFT_LIMITS, spendGenerationBudget } from './generation-budget.js';

const execute = promisify(execFile);
const quiet = { log() {}, error() {}, warn() {} };
const temporary = () => mkdtempSync(path.join(tmpdir(), 'backroom-production-factory-'));
const configuration = () => loadConfig({ LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'isolated-test-secret',
  SPARK_HTTP_URL: 'https://spark-api-open.xf-yun.com/v1/chat/completions', SPARK_MODEL: '4.0Ultra',
  PORT: '3001', STORY_RATE_LIMIT_MAX: '100', STORY_RATE_LIMIT_WINDOW_MS: '60000', STORY_RATE_LIMIT_MAX_KEYS: '20' });

test('隔离child导入index/createApp/注入startServer均不访问真实账本；监控在访问发生前拦截，不读真实数据', async t => {
  const observedStart = Date.now();
  const indexUrl = new URL('./index.js', import.meta.url).href;
  const realCache = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.cache');
  const child = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { EventEmitter } from 'node:events';
    import { syncBuiltinESMExports } from 'node:module';
    const cache = ${JSON.stringify(realCache)};
    const ledger = path.join(cache, 'generation-ledger.json');
    const completions = path.join(cache, 'story-completions');
    const accesses = [];
    for (const method of ['readFileSync', 'readdirSync', 'writeFileSync', 'mkdirSync', 'renameSync']) {
      const original = fs[method];
      fs[method] = function (...args) {
        for (const value of args.slice(0, method === 'renameSync' ? 2 : 1)) {
          if (typeof value !== 'string') continue;
          const file = path.resolve(value);
          if (file === ledger || file === ledger + '.pending' || file === completions || file.startsWith(completions + path.sep)) {
            accesses.push({ method, file });
            throw new Error('isolated_real_persistence_access_blocked');
          }
        }
        return original.apply(this, args);
      };
    }
    syncBuiltinESMExports();
    let network = 0;
    globalThis.fetch = () => { network++; throw new Error('isolated_network_forbidden'); };
    process.stderr.write('before-index-import\\n');
    const module = await import(${JSON.stringify(indexUrl)});
    process.stderr.write('after-index-import\\n');
    assert.equal(typeof module.createProductionApp, 'function');
    const probe = module.createApp({ services: {}, logger: { log() {}, error() {}, warn() {} } });
    assert.equal(typeof probe.listen, 'function');
    let started = false;
    const fakeServer = new EventEmitter();
    const returned = module.startServer({ app: { listen(_port, ready) { started = true; ready(); return fakeServer; } },
      services: { warmStoryRuntime() {}, warmImageRuntime() {} }, logger: { log() {}, error() {}, warn() {} } });
    await Promise.resolve();
    assert.equal(returned, fakeServer); assert.equal(started, true);
    assert.deepEqual(accesses, []); assert.equal(network, 0);
    process.stdout.write(JSON.stringify({ realPersistenceAccesses: accesses.length, network }));
  `;
  const { stdout, stderr } = await execute(process.execPath, ['--input-type=module', '-e', child], {
    cwd: temporary(), env: { ...process.env, LLM_PROVIDER: 'spark-ultra', SPARK_API_PASSWORD: 'isolated-test-secret' },
    // Cold-process observer only; production 270/420s and no-cache/network
    // guards above do not change. Preserve timings instead of assuming warm IO.
    timeout: 60000, maxBuffer: 1024 * 1024,
  });
  t.diagnostic(JSON.stringify({ isolatedChildMs: Date.now() - observedStart, phases: stderr }));
  assert.deepEqual(JSON.parse(stdout), { realPersistenceAccesses: 0, network: 0 });
});

async function withServer(app, work) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { return await work(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections?.(); server.closeIdleConnections?.(); await new Promise((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve())); }
}

test('生产工厂保留真实持久化职责：仅以临时root验证同账计数、选层pin和重启后零生成重放', async () => {
  const directory = temporary(); let generated = 0;
  const services = { startRun: async options => {
    options.onLevelSelected({ slug: 'level-9000' });
    for (let index = 0; index < 3; index++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); }
    generated++;
    return { runId: 'isolated-production-factory', currentLevel: { slug: 'level-9000' },
      currentScene: { narrative: '仅用于持久化工厂协议验证，不是实际文学或图像验收。', sceneImages: [] } };
  } };
  const headers = { 'X-Generation-Operation': 'isolated-production-factory-operation' };
  const app = () => createProductionApp({ runtimeConfig: configuration(), services, logger: quiet, persistenceDirectory: directory });
  await withServer(app(), async base => assert.equal((await fetch(`${base}/api/session/start`, { headers })).status, 200));
  const ledgerFile = path.join(directory, 'generation-ledger.json');
  const ledgerBytes = readFileSync(ledgerFile);
  const ledger = JSON.parse(ledgerBytes); assert.equal(ledger.entries.length, 1); assert.equal(ledger.entries[0].used.textCalls, 3);
  const files = readdirSync(path.join(directory, 'story-completions')).filter(file => file.endsWith('.json'));
  assert.equal(files.length, 1);
  const record = JSON.parse(readFileSync(path.join(directory, 'story-completions', files[0]), 'utf8'));
  assert.equal(record.status, 'complete'); assert.equal(record.startLevel.levelSlug, 'level-9000');
  services.startRun = () => assert.fail('真实生产工厂重启后也只能重放已存完整结果');
  await withServer(app(), async base => {
    const response = await fetch(`${base}/api/session/start`, { headers });
    assert.equal(response.status, 200); assert.equal((await response.json()).currentLevel.slug, 'level-9000');
  });
  assert.equal(generated, 1); assert.deepEqual(readFileSync(ledgerFile), ledgerBytes);
});

test('修稿扩展只分配给真实新操作；重启保留旧账、时限与图片额度', async () => {
  const directory = temporary(); const visits = [];
  const services = { startRun: async options => {
    options.onLevelSelected({ slug: 'level-9000' });
    const budget = currentGenerationBudget();
    visits.push({ id: options.generationOperationId, initialUsed: budget.used.textCalls, limits: { ...budget.limits } });
    spendGenerationBudget('textCalls');
    if (visits.length === 1) throw new Error('isolated-open-transport-interruption');
    return { runId: options.generationOperationId, currentLevel: { slug: 'level-9000' },
      currentScene: { narrative: '隔离预算测试正文，不是文学验收。', sceneImages: [] } };
  } };
  const open = (base, id, existing = false) => fetch(`${base}/api/session/start`, { headers: {
    'X-Generation-Operation': id, ...(existing ? { 'X-Require-Existing-Generation': '1' } : {}) } });
  const factory = limits => createProductionApp({ runtimeConfig: configuration(), services, logger: quiet,
    persistenceDirectory: directory, ...(limits ? { newOperationLimits: limits } : {}) });
  await withServer(factory(GENERATION_LIMITS), async base => assert.equal((await open(base, 'old-opening')).status, 502));
  await withServer(factory(), async base => {
    assert.equal((await open(base, 'old-opening', true)).status, 200);
    assert.equal((await open(base, 'new-opening')).status, 200);
  });
  assert.deepEqual(visits.map(({ id, initialUsed, limits }) => [id, initialUsed, limits]), [
    ['old-opening', 0, GENERATION_LIMITS], ['old-opening', 1, GENERATION_LIMITS], ['new-opening', 0, WEB_BEST_DRAFT_LIMITS],
  ]);
  const { textMs, totalMs, imageHttp, visionHttp } = visits[2].limits;
  assert.deepEqual({ textMs, totalMs, imageHttp, visionHttp },
    { textMs: GENERATION_LIMITS.textMs, totalMs: GENERATION_LIMITS.totalMs, imageHttp: GENERATION_LIMITS.imageHttp, visionHttp: GENERATION_LIMITS.visionHttp });
});
