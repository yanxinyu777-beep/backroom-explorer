import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import crypto from 'node:crypto';
import { createStoryCompletionStore, createStoryCompletionCoordinator, storyCompletionInput,
  replayStoryCompletion, STORY_COMPLETION_CONTRACT, STORY_COMPLETION_LIMITS } from './retained-story-completions.js';
import { GenerationBudget, withGenerationBudget, spendGenerationBudget } from './generation-budget.js';
import { LEVEL_INTRO_VERSION } from '../src/content-contract.js';

const temp = () => fs.mkdtempSync(path.join(tmpdir(), 'backroom-story-completion-'));
const result = () => ({ runId: 'test-run', currentLevel: { slug: 'level-37' },
  currentScene: { narrative: '只用于留存协议测试的完整结果，不代表真实文学或图片合格。', sceneImages: [] } });
const request = (operationId = 'same-operation', extra = {}) => ({ operationId, kind: 'start', input: storyCompletionInput('start'), ...extra });
const deferred = () => { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return { promise, resolve, reject }; };

test('操作身份忽略展示介绍、保存时间、交付策略和key顺序，真实动作/人物/源/状态仍绑定', async () => {
  const state = { runId: 'run', action: '观察墙面', turnCount: 2, lastSavedAt: 'old',
    player: { hp: 80 }, inventory: [{ name: '水', qty: 1 }], characterMemories: [{ id: 'M1', text: '已确认往事' }],
    currentLevel: { slug: 'level-37', summary: ['真实来源概要'], levelIntro: ['旧介绍'],
      loreSource: { entries: [{ text: '原始源句', section: ['描述'] }] }, sourceContract: { evidence: ['原始源句'] } },
    currentScene: { narrative: '原正文', levelIntro: ['旧介绍'], visualContinuity: { position: '原位置' } },
    history: [{ action: '原行动' }], gameMeters: { exposure: 3 }, unknownFutureState: '必须绑定' };
  let calls = 0;
  const coordinator = createStoryCompletionCoordinator();
  const original = { operationId: 'state-bound', kind: 'continue', input: storyCompletionInput('continue', { state }) };
  const generated = { scene: { narrative: '当前完整结果', sceneImages: [] }, nextLevel: null };
  await coordinator.run(original, async () => { calls++; return generated; });
  const presentation = structuredClone(state); presentation.lastSavedAt = 'new'; presentation.__skipImages = true;
  presentation.currentLevel.levelIntro = ['新介绍']; presentation.currentLevel.levelIntroStats = { selectedItems: 2 };
  presentation.currentScene.levelIntro = ['新介绍']; presentation.currentScene.levelIntroVersion = 999;
  const reordered = Object.fromEntries(Object.entries(presentation).reverse());
  await coordinator.run({ ...original, input: storyCompletionInput('continue', { state: reordered }) }, () => assert.fail('不得重写'));
  const changes = [s => { s.action = '触摸墙面'; }, s => { s.player.hp = 79; }, s => { s.inventory[0].qty = 2; },
    s => { s.characterMemories[0].text = '改写往事'; }, s => { s.currentLevel.loreSource.entries[0].text = '真实源已变化'; },
    s => { s.currentLevel.sourceContract.evidence[0] = '源约束变化'; }, s => { s.currentScene.narrative = '正文已变化'; },
    s => { s.currentScene.visualContinuity.position = '其他位置'; }, s => { s.history[0].action = '其他旧行动'; },
    s => { s.gameMeters.exposure++; }, s => { s.unknownFutureState = '不可忽略'; }];
  for (const change of changes) {
    const changed = structuredClone(state); change(changed);
    await assert.rejects(coordinator.run({ ...original, input: storyCompletionInput('continue', { state: changed }) },
      () => assert.fail('同编号变化输入不得调用模型')), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  }
  assert.equal(calls, 1);
  const legacy = { currentLevel: { slug: 'level-37', facts: {}, levelIntro: ['唯一旧资料'] } };
  assert.ok(JSON.stringify(storyCompletionInput('continue', { state: legacy })).includes('唯一旧资料'), '未证明派生的唯一旧资料不能忽略');
});

test('完整结果先原子留存，服务重启/原时限结束后重放不调用服务、不重开预算', async () => {
  const directory = temp(); let calls = 0;
  const first = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, now: () => 1 }) });
  const saved = await first.run(request(), async () => { calls++; return result(); });
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, now: () => 999999999 }) });
  const replayed = await restarted.run(request(), () => assert.fail('已完成操作不再生成'));
  assert.deepEqual(replayed, saved); assert.equal(calls, 1);
  assert.equal(saved.currentScene.generationOperationId, 'same-operation');
  const files = fs.readdirSync(directory);
  assert.equal(files.filter(file => file.endsWith('.json')).length, 1);
  assert.match(files.find(file => file.endsWith('.json')), /^[a-f0-9]{64}\.json$/u);
  const data = JSON.parse(fs.readFileSync(path.join(directory, files.find(file => file.endsWith('.json'))), 'utf8'));
  assert.equal(data.status, 'complete'); assert.equal(data.input, undefined); assert.equal(data.request, undefined);
  await assert.rejects(restarted.run(request('same-operation', { kind: 'transition' }), () => assert.fail()), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  const newContract = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }), contract: { ...STORY_COMPLETION_CONTRACT, flow: 'new-contract' } });
  await assert.rejects(newContract.run(request(), () => assert.fail()), { code: 'STORY_COMPLETION_CONTRACT_STALE' });
});

test('层级介绍升版只改面板，旧 v55 完成记录字节与已绑定契约不变', async t => {
  assert.equal(LEVEL_INTRO_VERSION, 20);
  const directory = temp();
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.match(path.basename(directory), /^backroom-story-completion-/u);
    fs.rmSync(directory, { recursive: true });
  });
  const priorContract = { ...STORY_COMPLETION_CONTRACT, intro: 19 };
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }), contract: priorContract });
  const complete = await coordinator.run(request('old-intro-only'), async () => result());
  const filename = path.join(directory, fs.readdirSync(directory).find(name => name.endsWith('.json')));
  const before = fs.readFileSync(filename);
  const reopened = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  assert.deepEqual(await reopened.run(request('old-intro-only'), () => assert.fail('no writing after an intro update')), complete);
  assert.deepEqual(fs.readFileSync(filename), before);
});

test('未完成绑定在重启后保留，失败不允许同op换输入或清除旧预算', async () => {
  const directory = temp(); let calls = 0;
  const first = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  await assert.rejects(first.run(request(), async () => { calls++; throw new Error('isolated-failure'); }), /isolated-failure/u);
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  await assert.rejects(restarted.run(request('same-operation', { input: { levelSlug: 'level-37' } }), () => assert.fail()), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  const completed = await restarted.run(request(), async () => { calls++; return result(); });
  assert.equal(completed.runId, 'test-run'); assert.equal(calls, 2, '仅未完成可继续原操作；账本另行保持原值');
});

test('并发重连仅一次服务，单连接取消不伤其余订阅，最后订阅取消中止未完成工作', async () => {
  const coordinator = createStoryCompletionCoordinator(); const release = deferred(); const began = deferred();
  let calls = 0; let workSignal;
  const firstController = new AbortController(); const secondController = new AbortController();
  const work = async ({ signal, emit }) => { calls++; workSignal = signal; emit('meta', { runId: 'test-run' }); began.resolve(); await release.promise; return result(); };
  const one = coordinator.run(request('parallel', { signal: firstController.signal }), work);
  await began.promise;
  const two = coordinator.run(request('parallel', { signal: secondController.signal }), () => assert.fail('不得并行重复创作'));
  firstController.abort(new Error('first-left'));
  await assert.rejects(one, /first-left/u); assert.equal(workSignal.aborted, false);
  release.resolve(); assert.equal((await two).runId, 'test-run'); assert.equal(calls, 1);
  const canceled = new AbortController(); const pending = deferred(); let observedAbort = false;
  const active = coordinator.run(request('cancel-last', { signal: canceled.signal }), ({ signal }) => {
    pending.resolve(); return new Promise((_, reject) => signal.addEventListener('abort', () => { observedAbort = true; reject(signal.reason); }, { once: true }));
  });
  await pending.promise; canceled.abort(new Error('last-left'));
  await assert.rejects(active, /last-left/u); assert.equal(observedAbort, true);
});

test('meta/progress可即时发送；候选正文/图片在完整结果可靠留存前绝不发送', async () => {
  const directory = temp(); const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  const events = []; const release = deferred(); const began = deferred();
  const pending = coordinator.run(request('buffered', { emit: (event, data) => events.push({ event, data }) }), async ({ emit }) => {
    emit('meta', { runId: 'test-run' }); emit('progress', { phase: 'review' });
    emit('narrative', { narrative: '不得先暴露的候选' }); emit('images', { sceneImages: ['candidate'] });
    began.resolve(); await release.promise; return result();
  });
  await began.promise; assert.deepEqual(events.map(({ event }) => event), ['meta', 'progress']);
  const pendingRecord = JSON.parse(fs.readFileSync(path.join(directory, fs.readdirSync(directory).find(file => file.endsWith('.json'))), 'utf8'));
  assert.equal(pendingRecord.status, 'pending');
  release.resolve(); const completed = await pending;
  replayStoryCompletion('start', completed, (event, data) => {
    const record = JSON.parse(fs.readFileSync(path.join(directory, fs.readdirSync(directory).find(file => file.endsWith('.json'))), 'utf8'));
    assert.equal(record.status, 'complete', '任何正文发送前磁盘已有完整结果');
    events.push({ event, data });
  }, { includeMeta: false });
  assert.deepEqual(events.map(({ event }) => event), ['meta', 'progress', 'narrative', 'images', 'complete']);
  assert.equal(events.find(({ event }) => event === 'narrative').data.narrative, result().currentScene.narrative);
});

test('容量、损坏、绑定写盘失败都在服务调用前拒绝；不淘汰旧绑定或偷偷回退生成', async () => {
  const directory = temp();
  const store = createStoryCompletionStore({ directory, limits: { ...STORY_COMPLETION_LIMITS, entries: 1 } });
  const coordinator = createStoryCompletionCoordinator({ store });
  await coordinator.run(request('first-capacity'), async () => result());
  await assert.rejects(coordinator.run(request('blocked-capacity'), () => assert.fail('容量不足不能生成')), { code: 'STORY_COMPLETION_CAPACITY' });
  await coordinator.run(request('first-capacity'), () => assert.fail('旧完成结果不可淘汰'));
  const brokenDirectory = temp(); fs.writeFileSync(path.join(brokenDirectory, `${'a'.repeat(64)}.json`), '{broken');
  const corrupt = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory: brokenDirectory }) });
  await assert.rejects(corrupt.run(request(), () => assert.fail('损坏不能生成')), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  const unwritable = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory: temp(), fs: { ...fs,
    writeFileSync() { throw new Error('isolated-disk-write-failure'); } } }) });
  await assert.rejects(unwritable.run(request(), () => assert.fail('写不下绑定不能生成')), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
});

test('完成后磁盘失败不发送正文；同进程重试仅重新可靠留存，不再调用生成服务', async () => {
  const directory = temp(); let calls = 0, failCommit = true;
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, fs: { ...fs,
    writeFileSync(...args) { if (JSON.parse(args[1]).status === 'complete' && failCommit) throw new Error('isolated-final-disk-failure'); return fs.writeFileSync(...args); } } }) });
  const events = [];
  await assert.rejects(coordinator.run(request('persist-retry', { emit: event => events.push(event) }), async ({ emit }) => {
    calls++; emit('meta', { runId: 'test-run' }); return result();
  }), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  assert.deepEqual(events, ['meta']);
  await assert.rejects(coordinator.run(request('persist-retry', { input: { levelSlug: 'level-37' } }), () => assert.fail()), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  failCommit = false;
  const saved = await coordinator.run(request('persist-retry'), () => assert.fail('不能因写盘问题重写已完整正文'));
  assert.equal(saved.runId, 'test-run'); assert.equal(calls, 1);
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  assert.deepEqual(await restarted.run(request('persist-retry'), () => assert.fail()), saved);
});

test('真正work前按合法结果上界预留：多pending不能挤爆完成空间，容量拒绝时work为0', async () => {
  const directory = temp(); const limits = { entries: 100, totalBytes: 24000, resultBytes: 3000 };
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, limits }) });
  const release = deferred(); const bothBegan = deferred(); let calls = 0;
  const work = async () => { calls++; if (calls === 2) bothBegan.resolve(); await release.promise;
    return { ...result(), currentScene: { narrative: 'x'.repeat(2200), sceneImages: [] } }; };
  const one = coordinator.run(request('reservation-one'), work);
  const two = coordinator.run(request('reservation-two'), work);
  await bothBegan.promise;
  await assert.rejects(coordinator.run(request('reservation-three'), () => assert.fail('未预留结果空间不得调用服务')), { code: 'STORY_COMPLETION_CAPACITY' });
  assert.equal(calls, 2);
  release.resolve(); await Promise.all([one, two]);
  const three = await coordinator.run(request('reservation-three'), async () => { calls++; return result(); });
  assert.equal(three.runId, 'test-run'); assert.equal(calls, 3);
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, limits }) });
  for (const op of ['reservation-one', 'reservation-two', 'reservation-three']) await restarted.run(request(op), () => assert.fail('已完成结果不得重写'));
});

test('没有完整结果的失败释放大额预留但保留身份；重启后原pending真正work前重新预留', async () => {
  const directory = temp(); const limits = { entries: 100, totalBytes: 24000, resultBytes: 3000 };
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, limits }) });
  for (let index = 0; index < 20; index++) {
    await assert.rejects(coordinator.run(request(`failed-binding-${index}`), async () => { throw new Error('no-complete-result'); }), /no-complete-result/u);
  }
  assert.equal(fs.readdirSync(directory).filter(file => file.endsWith('.json')).length, 20, '小身份绑定不能被淘汰');
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, limits }) });
  let calls = 0;
  await restarted.run(request('failed-binding-0'), async () => { calls++; return result(); });
  assert.equal(calls, 1, '重启不虚占20份大结果空间，但仍在work前保守预留');
  await assert.rejects(restarted.run(request('failed-binding-1', { input: { changed: true } }), () => assert.fail()), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
});

test('磁盘失败的完整内存结果持续占预留，禁止无限新增结果；补写成功后释放空间', async () => {
  const directory = temp(); const limits = { entries: 100, totalBytes: 15000, resultBytes: 3000 };
  let failComplete = true, calls = 0;
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, limits, fs: { ...fs,
    writeFileSync(...args) {
      if (failComplete && JSON.parse(args[1]).status === 'complete') throw new Error('isolated-complete-write-failure');
      return fs.writeFileSync(...args);
    } } }) });
  await assert.rejects(coordinator.run(request('retained-ready'), async () => { calls++; return result(); }), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  for (let index = 0; index < 5; index++) {
    await assert.rejects(coordinator.run(request(`blocked-by-ready-${index}`), () => assert.fail('完整结果占位尚未释放，不得再生成')), { code: 'STORY_COMPLETION_CAPACITY' });
  }
  assert.equal(calls, 1);
  failComplete = false;
  await coordinator.run(request('retained-ready'), () => assert.fail('只补写完整内存结果'));
  await coordinator.run(request('blocked-by-ready-0'), async () => { calls++; return result(); });
  assert.equal(calls, 2);
});

const chargeThree = () => {
  for (let index = 0; index < 3; index++) { spendGenerationBudget('textCalls'); spendGenerationBudget('textHttp'); }
};
const continuedResult = () => ({ scene: result().currentScene, nextLevel: null });
const continuedRequest = operationId => request(operationId, { kind: 'continue', input: storyCompletionInput('continue') });
const storedRecord = directory => JSON.parse(fs.readFileSync(path.join(directory,
  fs.readdirSync(directory).find(file => file.endsWith('.json'))), 'utf8'));

test('真实预算假时钟：最后provider之后本地工作跨420秒，未abort也不留存或发布complete', async () => {
  const directory = temp(); let now = 0, calls = 0;
  const budget = new GenerationBudget({ now: () => now });
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(continuedRequest('late-local-complete'), async ({ signal }) => {
    calls++; chargeThree(); now = 420001;
    assert.equal(signal.aborted, false, '假时钟推进没有触发真实定时器，必须同步核对总时限');
    return continuedResult();
  })), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  assert.equal(storedRecord(directory).status, 'pending');
  assert.equal(storedRecord(directory).result, undefined);
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(continuedRequest('late-local-complete'),
    () => assert.fail('晚到结果不可冒充RAM完成稿，也不可在过期后重新生成'))),
  { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  assert.equal(calls, 1); assert.equal(budget.used.textCalls, 3); assert.equal(budget.startedAt, 0);
});

test('完整结果本地序列化跨原总时限，在进入待补写队列之前再次检查', async () => {
  const directory = temp(); let now = 0;
  const budget = new GenerationBudget({ now: () => now });
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(continuedRequest('serialization-deadline'), async () => {
    chargeThree(); const value = continuedResult();
    Object.defineProperty(value.scene, 'narrative', { enumerable: true, get() { now = 420001; return '仅用于本地序列化超时测试'; } });
    return value;
  })), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  assert.equal(storedRecord(directory).status, 'pending');
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(continuedRequest('serialization-deadline'),
    () => assert.fail('序列化晚到不能成为免时限的RAM完成稿'))), { code: 'GENERATION_BUDGET_EXHAUSTED' });
});

test('并发重连绑定首次ALS预算，不采用新连接预算延长同一work期限', async () => {
  let now = 0; const original = new GenerationBudget({ now: () => now });
  const coordinator = createStoryCompletionCoordinator(); const began = deferred(), release = deferred();
  const one = withGenerationBudget(original, () => coordinator.run(continuedRequest('absolute-reconnect'), async () => {
    chargeThree(); began.resolve(); await release.promise; return continuedResult();
  }));
  await began.promise; now = 400000;
  const reconnect = new GenerationBudget({ now: () => now });
  const two = withGenerationBudget(reconnect, () => coordinator.run(continuedRequest('absolute-reconnect'), () => assert.fail('不能重复服务')));
  now = 420001; release.resolve();
  await assert.rejects(one, { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  await assert.rejects(two, { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  assert.equal(original.startedAt, 0); assert.equal(original.used.textCalls, 3);
  assert.equal(reconnect.used.textCalls, 0); assert.equal(reconnect.startedAt, 400000);
});

test('原总deadline主动中止不再调用provider的本地等待，忽略signal的work也不能挂住共享任务', async () => {
  const budget = new GenerationBudget({ limits: { textCalls: 4, textHttp: 6, imageHttp: 12,
    visionHttp: 4, textMs: 270000, totalMs: 1000 } });
  budget.startedAt -= 800;
  const coordinator = createStoryCompletionCoordinator(); const release = deferred(); let workSignal;
  const keepAlive = setTimeout(() => {}, 1500);
  try {
    await assert.rejects(withGenerationBudget(budget, () => coordinator.run(continuedRequest('blocked-local-work'), async ({ signal }) => {
      workSignal = signal; await release.promise; return continuedResult();
    })), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
    assert.equal(workSignal.aborted, true); assert.equal(workSignal.reason.budgetKind, 'total_deadline');
  } finally { clearTimeout(keepAlive); release.resolve(); }
});

test('期限内已完整但仅磁盘失败：期限后仅补写RAM结果或重放durable结果，模型计数不变', async () => {
  const directory = temp(); let now = 0, failComplete = true, calls = 0;
  const budget = new GenerationBudget({ now: () => now });
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, fs: { ...fs,
    writeFileSync(...args) {
      if (failComplete && JSON.parse(args[1]).status === 'complete') throw new Error('isolated-complete-write-failure');
      return fs.writeFileSync(...args);
    } } }) });
  const operation = continuedRequest('timely-ram-ready');
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(operation, async () => {
    calls++; chargeThree(); now = 419999; return continuedResult();
  })), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  assert.equal(storedRecord(directory).status, 'pending');
  now = 420001; failComplete = false;
  const saved = await withGenerationBudget(budget, () => coordinator.run(operation, () => assert.fail('只补写RAM完整稿')));
  assert.equal(saved.scene.narrative, result().currentScene.narrative);
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  assert.deepEqual(await withGenerationBudget(budget, () => restarted.run(operation, () => assert.fail('只读取durable完整稿'))), saved);
  assert.equal(calls, 1); assert.equal(budget.used.textCalls, 3); assert.equal(budget.startedAt, 0);
});

test('随机首层在真实选层hook处同步可靠钉住：取消/重启后同op恢复，新op仍能重新随机', async () => {
  const directory = temp(); const controller = new AbortController(); const began = deferred();
  let originalSignal;
  const first = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  const active = first.run(request('pinned-opening', { signal: controller.signal }), async ({ signal, levelSlug, onLevelSelected }) => {
    assert.equal(levelSlug, ''); originalSignal = signal;
    onLevelSelected({ slug: 'level-c-770' });
    const record = storedRecord(directory);
    assert.equal(record.status, 'pending'); assert.equal(record.startLevel.levelSlug, 'level-c-770');
    const bindingFields = { key: record.key, kind: record.kind, inputSha256: record.inputSha256,
      contractSha256: record.contractSha256, levelSlug: 'level-c-770' };
    const sortedFields = Object.fromEntries(Object.keys(bindingFields).sort().map(key => [key, bindingFields[key]]));
    assert.equal(record.startLevel.sha256, crypto.createHash('sha256').update(JSON.stringify(sortedFields)).digest('hex'));
    began.resolve(); await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await began.promise; controller.abort(new Error('isolated-cancel-after-selected'));
  await assert.rejects(active, /isolated-cancel-after-selected/u); assert.equal(originalSignal.aborted, true);
  const restarted = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  const saved = await restarted.run(request('pinned-opening'), async ({ levelSlug, onLevelSelected }) => {
    assert.equal(levelSlug, 'level-c-770'); onLevelSelected({ slug: levelSlug });
    return { ...result(), currentLevel: { slug: levelSlug } };
  });
  assert.equal(saved.currentLevel.slug, 'level-c-770');
  await restarted.run(request('fresh-random-operation'), async ({ levelSlug, onLevelSelected }) => {
    assert.equal(levelSlug, ''); onLevelSelected({ slug: 'level-37' }); return result();
  });
});

test('钉层失败在模型之前停止，既有pin不许换层或通过query改原输入', async () => {
  const directory = temp(); let rejectPin = true, modelCalls = 0;
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, fs: { ...fs,
    writeFileSync(...args) {
      if (rejectPin && JSON.parse(args[1]).startLevel) throw new Error('isolated-pin-disk-failure');
      return fs.writeFileSync(...args);
    } } }) });
  const work = async ({ onLevelSelected }) => { onLevelSelected({ slug: 'level-37' }); modelCalls++; throw new Error('isolated-after-model'); };
  await assert.rejects(coordinator.run(request('pin-write-first'), work), { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  assert.equal(modelCalls, 0); assert.equal(storedRecord(directory).startLevel, undefined);
  rejectPin = false;
  await assert.rejects(coordinator.run(request('pin-write-first'), work), /isolated-after-model/u);
  assert.equal(modelCalls, 1); assert.equal(storedRecord(directory).startLevel.levelSlug, 'level-37');
  await assert.rejects(coordinator.run(request('pin-write-first'), async ({ onLevelSelected }) => {
    onLevelSelected({ slug: 'level-88' }); assert.fail('同pin换层不能生成');
  }), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  await assert.rejects(coordinator.run(request('pin-write-first', { input: storyCompletionInput('start', { levelSlug: 'level-37' }) }),
    () => assert.fail('即使query与pin相同，也不能改首次随机请求的输入绑定')), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  await assert.rejects(coordinator.run(request('pin-write-first'), async () => ({ ...result(), currentLevel: { slug: 'level-88' } })),
    { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  assert.equal(storedRecord(directory).status, 'pending'); assert.equal(storedRecord(directory).startLevel.levelSlug, 'level-37');
});

test('pin磁盘写入期间跨原总时限，已钉住层级保留但随后模型调用仍为0', async () => {
  const directory = temp(); let now = 0, modelCalls = 0;
  const budget = new GenerationBudget({ now: () => now });
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory, fs: { ...fs,
    writeFileSync(...args) {
      const returned = fs.writeFileSync(...args);
      if (JSON.parse(args[1]).startLevel) now = 420001;
      return returned;
    } } }) });
  await assert.rejects(withGenerationBudget(budget, () => coordinator.run(request('slow-pin-write'), async ({ onLevelSelected }) => {
    onLevelSelected({ slug: 'level-37' }); modelCalls++; return result();
  })), { code: 'GENERATION_BUDGET_EXHAUSTED', budgetKind: 'total_deadline' });
  assert.equal(modelCalls, 0); assert.equal(budget.used.textCalls, 0);
  assert.equal(storedRecord(directory).status, 'pending'); assert.equal(storedRecord(directory).startLevel.levelSlug, 'level-37');
});

test('pin摘要、身份、契约或slug损坏均关闭恢复，旧flow无pin记录保留但不能冒充新契约', async () => {
  const directory = temp();
  const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  await assert.rejects(coordinator.run(request('tamper-pin'), async ({ onLevelSelected }) => {
    onLevelSelected({ slug: 'level-37' }); throw new Error('isolated-keep-pending');
  }), /isolated-keep-pending/u);
  const original = storedRecord(directory);
  for (const change of [value => { value.startLevel.levelSlug = 'level-88'; },
    value => { value.startLevel.sha256 = 'f'.repeat(64); }, value => { value.contractSha256 = 'f'.repeat(64); },
    value => { value.inputSha256 = 'f'.repeat(64); }, value => { value.startLevel.levelSlug = 'level-no-real-identity'; },
    value => { value.startLevel.levelSlug = `level-${'1'.repeat(500)}`; }]) {
    const brokenDirectory = temp(); const broken = structuredClone(original); change(broken);
    fs.writeFileSync(path.join(brokenDirectory, `${broken.key}.json`), JSON.stringify(broken));
    const brokenCoordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory: brokenDirectory }) });
    await assert.rejects(brokenCoordinator.run(request('tamper-pin'), () => assert.fail('损坏pin不得运行服务')),
      { code: 'STORY_COMPLETION_STORAGE_UNAVAILABLE' });
  }
  const oldDirectory = temp(); const oldContract = { ...STORY_COMPLETION_CONTRACT, flow: 'one-scene-explicit-entry-durable-completion-v1' };
  const old = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory: oldDirectory }), contract: oldContract });
  await assert.rejects(old.run(request('old-unpinned'), async () => { throw new Error('old-failed-before-selection'); }), /old-failed-before-selection/u);
  const oldFile = path.join(oldDirectory, fs.readdirSync(oldDirectory).find(file => file.endsWith('.json')));
  const oldBytes = fs.readFileSync(oldFile);
  const current = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory: oldDirectory }) });
  await assert.rejects(current.run(request('old-unpinned'), () => assert.fail('旧未固定首层不得冒充可恢复')),
    { code: 'STORY_COMPLETION_CONTRACT_STALE' });
  assert.deepEqual(fs.readFileSync(oldFile), oldBytes, '原数据不删除也不改写');
  await current.run(request('new-after-old-contract'), async () => result());
});

test('注入服务meta fallback在对外发送选层前钉住，实际结果不能与已钉住层级不符', async () => {
  const directory = temp(); const coordinator = createStoryCompletionCoordinator({ store: createStoryCompletionStore({ directory }) });
  const events = [];
  await assert.rejects(coordinator.run(request('mock-meta-pin', { emit: event => {
    assert.equal(storedRecord(directory).startLevel.levelSlug, 'level-37'); events.push(event);
  } }), async ({ emit }) => {
    emit('meta', { currentLevel: { slug: 'level-37' } });
    return { ...result(), currentLevel: { slug: 'level-88' } };
  }), { code: 'STORY_COMPLETION_INPUT_CONFLICT' });
  assert.deepEqual(events, ['meta']); assert.equal(storedRecord(directory).status, 'pending');
});
