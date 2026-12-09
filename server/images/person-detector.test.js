import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createPersonDetector, createWorkerDetectorRunner, createPersonDetectorSession } from './person-detector.js';

// Use the ACTUAL process adapter in a fresh CLI, replacing only fork with a
// local Node stub before synchronizing built-in ESM bindings. No weights,
// pixels, provider requests or real player records are read by this harness.
function probeProcessLifetime(mode) {
  const script = `
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
const mode = ${JSON.stringify(mode)};
let exitSeen = false, closeSeen = false, lastChild, server;
const stub = 'process.on("message",()=>{});process.on("disconnect",()=>process.exit(0));'
  + (mode === 'initialization' ? '' : 'process.send({ready:true});');
childProcess.fork = (_file, _args, options) => {
  const child = mode.startsWith('failed-spawn')
    ? childProcess.spawn('C:\\\\__backroom_read_only_missing__\\\\node.exe', [], options)
    : childProcess.spawn(process.execPath, ['-e', stub], options);
  child.once('exit', () => { exitSeen = true; });
  child.once('close', () => { closeSeen = true; });
  lastChild = child;
  return child;
};
syncBuiltinESMExports();
globalThis.fetch = async () => { throw new Error('LOCAL_PROCESS_PROBE_NETWORK_FORBIDDEN'); };
const { createWorkerDetectorRunner, createDetectorProcess } = await import(${JSON.stringify(new URL('./person-detector.js', import.meta.url).href)});
if (mode === 'server-timeout') {
  server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}
if (mode === 'failed-spawn-close') {
  const adapter = createDetectorProcess(); adapter.on('error', () => {});
  await adapter.terminate();
  assert.ok(closeSeen || exitSeen);
} else {
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
    createWorker: createDetectorProcess, initializationTimeoutMs: mode === 'initialization' ? 30 : 2000, inferenceTimeoutMs: 20 });
  if (mode === 'failed-spawn-ready') {
    await assert.rejects(runner.ready(), { detectorPhase: 'initialization', detectorReason: 'worker_failed' });
    assert.notEqual(lastChild.exitCode, null, 'failed-spawn error already records terminal status before stopping microtask');
  } else if (mode === 'initialization') {
    await assert.rejects(runner.ready(), { detectorPhase: 'initialization', detectorReason: 'timeout' });
  } else if (mode === 'inference' || mode === 'server-timeout') {
    await assert.rejects(runner.run(Buffer.from('stub-only')), { detectorPhase: 'inference', detectorReason: 'timeout' });
  } else {
    await runner.ready();
  }
  if (mode !== 'idle') {
    const closing = runner.close(); assert.equal(closing, runner.close()); await closing;
    assert.ok(exitSeen || mode === 'failed-spawn-ready' && lastChild.exitCode !== null,
      'close/rejection must wait for owned child exit or verified failed spawn');
  }
}
if (server) await new Promise(resolve => server.close(resolve));
console.log(JSON.stringify({ done: true, mode, exitSeen, closeSeen,
  terminalStatusSeen: lastChild.exitCode !== null || lastChild.signalCode !== null, modelLoads: 0, networkCalls: 0 }));
`;
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(?:PATH|SystemRoot|WINDIR|TEMP|TMP)$/iu.test(name)));
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env, windowsHide: true, encoding: 'utf8', timeout: 5000,
  });
}

for (const mode of ['initialization', 'inference', 'close', 'failed-spawn-close', 'failed-spawn-ready', 'idle', 'server-timeout']) {
  test(`真实process适配器生命周期：${mode}无需常驻timer也能收口，stub不加载模型`, () => {
    const result = probeProcessLifetime(mode);
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.doesNotMatch(result.stderr, /unsettled top-level await/u);
    const report = JSON.parse(result.stdout.trim());
    assert.equal(report.done, true); assert.equal(report.modelLoads, 0); assert.equal(report.networkCalls, 0);
    if (mode !== 'idle') assert.ok(report.exitSeen || report.closeSeen || report.terminalStatusSeen);
  });
}

test('先等待模型就绪再开始推理时限，冷启动不误报安装失败且只启动一次', async () => {
  let starts = 0;
  class FakeWorker extends EventEmitter {
    ref() {} unref() {}
    async terminate() {}
    postMessage({ id }) { setTimeout(() => this.emit('message', { id, people: [], inferenceMs: 2 }), 2); }
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
    initializationTimeoutMs: 250, inferenceTimeoutMs: 30,
    createWorker: () => { starts++; const worker = new FakeWorker(); setTimeout(() => worker.emit('message', { ready: true }), 70); return worker; } });
  const detect = createPersonDetector({ run: runner.run });
  const [a, b] = await Promise.all([detect(Buffer.from('one')), detect(Buffer.from('two'))]);
  assert.deepEqual(a.people, []);
  assert.deepEqual(b.people, []);
  assert.equal(starts, 1);
});

test('初始化确实失败不放行，并允许后续重新加载本地模型', async () => {
  let starts = 0;
  class FakeWorker extends EventEmitter {
    ref() {} unref() {}
    async terminate() {}
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
    initializationTimeoutMs: 100,
    createWorker: () => { const worker = new FakeWorker(); setImmediate(() => worker.emit('message', ++starts === 1 ? { startupError: true } : { ready: true })); return worker; } });
  await assert.rejects(runner.ready(), { code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'initialization' });
  await runner.ready();
  assert.equal(starts, 2);
});

test('相同图片合并并发请求并复用结果，不重复运行检测器', async () => {
  let calls = 0;
  const detect = createPersonDetector({ run: async () => { calls++; return { people: [] }; } });
  const bytes = Buffer.from('identical pixels');
  const [a, b] = await Promise.all([detect(bytes), detect(Buffer.from(bytes))]);
  assert.equal(a, b);
  assert.equal(await detect(bytes), a);
  assert.equal(calls, 1);
});

test('检测串行执行，失败不会缓存成无人，也不会堵住后续任务', async () => {
  let active = 0;
  let maximum = 0;
  let calls = 0;
  const detect = createPersonDetector({ run: async (bytes) => {
    calls++; active++; maximum = Math.max(active, maximum);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    if (bytes.toString() === 'bad') throw new Error('failed');
    return { people: [] };
  } });
  const results = await Promise.allSettled(['bad', 'good', 'other'].map((s) => detect(Buffer.from(s))));
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled']);
  assert.equal(maximum, 1);
  await assert.rejects(detect(Buffer.from('bad')), /failed/);
  assert.equal(calls, 4);
});

test('推理队列与结果缓存均有上限', async () => {
  let release;
  const detect = createPersonDetector({ maxPending: 1, run: () => new Promise((resolve) => { release = resolve; }) });
  const first = detect(Buffer.from('a'));
  await assert.rejects(detect(Buffer.from('b')), { code: 'IMAGE_DETECTOR_BUSY' });
  release({ people: [] });
  await first;
  let calls = 0;
  const limited = createPersonDetector({ capacity: 1, run: async () => { calls++; return { people: [] }; } });
  for (const s of ['a', 'b', 'a']) await limited(Buffer.from(s));
  assert.equal(calls, 3);
});

test('损坏的检测结果不能当作无人图放行', async () => {
  const detect = createPersonDetector({ run: async () => ({ confidence: 1 }) });
  await assert.rejects(detect(Buffer.from('a')), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
});

test('独占runner关闭在校验或启动之前阻止新worker，重复关闭不重开会话', async () => {
  let release; let starts = 0;
  const runner = createWorkerDetectorRunner({ validateAssets: () => new Promise(resolve => { release = resolve; }),
    createWorker: () => { starts++; throw new Error('must not start'); } });
  const pending = runner.ready();
  await runner.close(); release();
  await assert.rejects(pending, { code: 'IMAGE_DETECTOR_UNAVAILABLE', detectorPhase: 'closed' });
  await assert.rejects(runner.ready(), { detectorPhase: 'closed' });
  await assert.rejects(runner.run(Buffer.from('late')), { detectorPhase: 'closed' });
  await runner.close(); assert.equal(starts, 0);
});

test('独占runner关闭取消进行中初始化或推理，队列后件不重启，也不影响另一个runner', async () => {
  for (const stage of ['initialization', 'inference']) {
    let starts = 0; let terminations = 0; let posted;
    class OwnedWorker extends EventEmitter {
      ref() {} unref() {}
      async terminate() { terminations++; this.emit('exit', 0); }
      postMessage() { posted?.(); }
    }
    const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
      createWorker: () => { starts++; const worker = new OwnedWorker();
        if (stage === 'inference') setImmediate(() => worker.emit('message', { ready: true })); return worker; } });
    const detect = createPersonDetector({ run: runner.run });
    let didPost;
    const began = stage === 'inference' ? new Promise(resolve => { didPost = resolve; }) : null;
    posted = didPost;
    const jobs = [detect(Buffer.from('first')), detect(Buffer.from('queued'))];
    const outcomes = Promise.allSettled(jobs);
    if (began) await began; else await new Promise(resolve => setImmediate(resolve));
    assert.equal(runner.close(), runner.close());
    const settled = await outcomes;
    assert.ok(settled.every(result => result.status === 'rejected' && result.reason.detectorPhase === 'closed'));
    assert.equal(starts, 1); assert.equal(terminations, 1);
    await assert.rejects(detect(Buffer.from('after close')), { detectorPhase: 'closed' });
    assert.equal(starts, 1);
  }
  let closed = 0;
  class SeparateWorker extends EventEmitter {
    ref() {} unref() {}
    async terminate() { closed++; this.emit('exit'); }
    postMessage({ id }) { setImmediate(() => this.emit('message', { id, people: [], inferenceMs: 1 })); }
  }
  const other = createWorkerDetectorRunner({ validateAssets: async () => true,
    createWorker: () => { const worker = new SeparateWorker(); setImmediate(() => worker.emit('message', { ready: true })); return worker; } });
  assert.deepEqual((await other.run(Buffer.from('independent owner'))).people, []);
  assert.equal(closed, 0); await other.close(); assert.equal(closed, 1);
});

test('独占公开会话在首次使用前关闭不读取模型或启动推理，后续读取也不能借缓存恢复活动', async () => {
  const session = createPersonDetectorSession();
  await session.close();
  await assert.rejects(session.detect(Buffer.from('must not load assets')), { detectorPhase: 'closed' });
  await assert.rejects(session.ready(), { detectorPhase: 'closed' });
});

test('已安装模型的推理超时保留具体阶段/原因，不误报安装失败，不改变45秒默认策略', async () => {
  class StalledWorker extends EventEmitter {
    ref() {} unref() {}
    async terminate() { this.emit('exit'); }
    postMessage() {}
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true, inferenceTimeoutMs: 20,
    createWorker: () => { const worker = new StalledWorker(); setImmediate(() => worker.emit('message', { ready: true })); return worker; } });
  await assert.rejects(runner.run(Buffer.from('synthetic timeout')), error => {
    assert.equal(error.detectorPhase, 'inference'); assert.equal(error.detectorReason, 'timeout');
    assert.match(error.message, /推理超时/u); assert.doesNotMatch(error.message, /安装|setup-image/u); return true;
  });
  await runner.close();
});

for (const phase of ['initialization', 'inference']) {
  test(`终止${phase}进程失败不能解除退出屏障，原调用仍明确失败且后件不再spawn`, async () => {
    let starts = 0, terminations = 0;
    const stopError = Object.assign(new Error('synthetic owned child still alive'), { code: 'SYNTHETIC_TERMINATION_FAILURE' });
    class UnstoppableWorker extends EventEmitter {
      ref() {} unref() {}
      postMessage() {}
      async terminate() { terminations++; throw stopError; } // No exit: the old process is not known to have stopped.
    }
    const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
      initializationTimeoutMs: 20, inferenceTimeoutMs: 20,
      createWorker: () => {
        starts++; const worker = new UnstoppableWorker();
        if (phase === 'inference') setImmediate(() => worker.emit('message', { ready: true }));
        return worker;
      } });
    await assert.rejects(runner.run(Buffer.from('synthetic timeout, no actual model')), error => {
      assert.equal(error.code, 'IMAGE_DETECTOR_UNAVAILABLE');
      assert.equal(error.detectorPhase, phase); assert.equal(error.detectorReason, 'timeout'); return true;
    });
    await assert.rejects(runner.ready(), error => error === stopError);
    await assert.rejects(runner.run(Buffer.from('must not spawn a replacement')), error => error === stopError);
    assert.equal(starts, 1); assert.equal(terminations, 1);
    const closing = runner.close(); assert.equal(closing, runner.close());
    await assert.rejects(closing, error => error === stopError);
    assert.equal(starts, 1); assert.equal(terminations, 1);
  });
}

test('最后一个使用者取消正在推理的任务，等待旧进程真正退出才允许后件重新加载', async () => {
  let starts = 0; let terminateFinished = false; let posted;
  class ControlledWorker extends EventEmitter {
    ref() {} unref() {}
    async terminate() { await new Promise(resolve => setTimeout(resolve, 5)); terminateFinished = true; this.emit('exit'); }
    postMessage({ id }) {
      posted?.();
      if (starts > 1) setImmediate(() => this.emit('message', { id, people: [], inferenceMs: 1 }));
    }
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
    createWorker: () => {
      starts++; if (starts > 1) assert.equal(terminateFinished, true);
      const worker = new ControlledWorker(); setImmediate(() => worker.emit('message', { ready: true })); return worker;
    } });
  const controller = new AbortController(), reason = new Error('shared job has no remaining owner');
  let wake; const began = new Promise(resolve => { wake = resolve; }); posted = wake;
  const first = runner.run(Buffer.from('cancel-running'), { signal: controller.signal });
  const stopped = assert.rejects(first, error => error === reason);
  await began; controller.abort(reason);
  const next = runner.ready(); await stopped; await next;
  assert.equal(starts, 2); assert.deepEqual((await runner.run(Buffer.from('valid next image'))).people, []);
  await runner.close();
});

test('在共享预热期间取消不会提交已过期图片，预热结果仍能给有效后件使用', async () => {
  let readySignal; let calls = 0;
  class WarmingWorker extends EventEmitter {
    ref() {} unref() {} async terminate() { this.emit('exit'); }
    postMessage({ id }) { calls++; setImmediate(() => this.emit('message', { id, people: [], inferenceMs: 1 })); }
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => true,
    createWorker: () => { const worker = new WarmingWorker(); readySignal = () => worker.emit('message', { ready: true }); return worker; } });
  const controller = new AbortController(), reason = new Error('expired during warmup');
  const first = runner.run(Buffer.from('late bytes'), { signal: controller.signal });
  const stopped = assert.rejects(first, error => error === reason);
  await new Promise(resolve => setImmediate(resolve)); controller.abort(reason); readySignal(); await stopped;
  assert.equal(calls, 0);
  await runner.run(Buffer.from('fresh bytes')); assert.equal(calls, 1); await runner.close();
});

test('ready等待旧屏障期间发生取消也不能越过新的清理屏障并行启动两个native进程', async () => {
  let starts = 0, validations = 0, terminated = false, began;
  const controller = new AbortController(), reason = new Error('microtask cancellation');
  class BarrierWorker extends EventEmitter {
    ref() {} unref() {}
    postMessage() { began?.(); }
    async terminate() { await new Promise(resolve => setTimeout(resolve, 5)); terminated = true; this.emit('exit'); }
  }
  const runner = createWorkerDetectorRunner({ validateAssets: async () => {
    if (++validations === 2) queueMicrotask(() => queueMicrotask(() => controller.abort(reason)));
  }, createWorker: () => {
    if (++starts > 1) assert.equal(terminated, true);
    const worker = new BarrierWorker(); setImmediate(() => worker.emit('message', { ready: true })); return worker;
  } });
  let wake; const running = new Promise(resolve => { wake = resolve; }); began = wake;
  const first = runner.run(Buffer.from('running'), { signal: controller.signal });
  const stopped = assert.rejects(first, error => error === reason);
  await running; await runner.ready(); await stopped;
  assert.equal(starts, 2); await runner.close();
});
