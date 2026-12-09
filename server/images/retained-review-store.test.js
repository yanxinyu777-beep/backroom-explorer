import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { createRetainedReviewStore, RETAINED_REVIEW_VERSION } from './retained-review-store.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { VISUAL_TERMINATION_VERSION } from './visual-termination.js';

const buffers = () => Promise.all(['#ddd', '#def', '#fed'].map((background) => sharp({ create:
  { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
async function setup() { const root = await mkdtemp(path.join(tmpdir(), 'retained-review-test-'));
  return { root, store: createRetainedReviewStore({ directory: path.join(root, 'jobs'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(root, 'pixels') }) }) }; }
const input = async () => ({ buffers: await buffers(), evidence: '白瓷砖空房间。', shots: ['墙面', '瓷砖', '空间'],
  generationLabels: [null, null, null], model: 'glm-4.1v-thinking-flash', reviewVersion: 'fixture-reviewed-version' });

test('仅封存实际原图和复核材料，同输入去重，不存钥匙/URL/玩家状态或授予批准', async () => {
  const { store, root } = await setup(); const source = await input();
  const job = await store.retain({ ...source, playerSave: 'must-not-store', apiKey: 'must-not-store', url: 'must-not-store' });
  assert.equal((await store.retain(source)).id, job.id);
  assert.deepEqual(await store.loadBuffers(job), source.buffers);
  assert.equal(await store.readResult(job), null);
  assert.equal((await store.list()).length, 1);
  assert.doesNotMatch(await readFile(path.join(root, 'jobs', `${job.id}.job.json`), 'utf8'), /must-not-store/);
});

test('正文材料、镜头、像素或模型/规则改变必须是另一个严格复核输入', async () => {
  const { store } = await setup(); const source = await input(); const job = await store.retain(source);
  for (const variation of [{ ...source, evidence: '不同场景材料。' }, { ...source, shots: ['门', '墙', '空间'] },
    { ...source, model: 'glm-4.6v-flash' }, { ...source, reviewVersion: 'different-version' }]) {
    assert.notEqual((await store.retain(variation)).id, job.id);
  }
});

test('路径穿越、篡改输入和未知模型均不能当成已保留成果', async () => {
  const { store, root } = await setup(); const source = await input(); const job = await store.retain(source);
  await assert.rejects(store.readJob('../escape'), { code: 'RETAINED_REVIEW_ID_INVALID' });
  await assert.rejects(store.retain({ ...source, model: 'paid-unknown' }), { code: 'RETAINED_REVIEW_INPUT_INVALID' });
  const file = path.join(root, 'jobs', `${job.id}.job.json`);
  const raw = JSON.parse(await readFile(file, 'utf8')); raw.input.evidence = '被篡改的材料。';
  await writeFile(file, JSON.stringify(raw));
  await assert.rejects(store.readJob(job.id), { code: 'RETAINED_REVIEW_INPUT_CHANGED' });
});

test('只有完整模型/版本匹配的判定可保存，超时不能变批准，读取仍需调用方重新验全部约束', async () => {
  const { store } = await setup(); const job = await store.retain(await input());
  await assert.rejects(store.recordResult(job, { valid: true }), { code: 'RETAINED_REVIEW_VERDICT_INVALID' });
  const verdict = { valid: false, images: [0, 1, 2].map((index) => ({ index, observed: 'fixture', issues: ['fixture rejected'], uncertain: false })),
    setIssues: [], model: job.input.model, version: job.input.reviewVersion };
  await store.recordResult(job, verdict); assert.deepEqual(await store.readResult(job), verdict);
});

test('显式一次修复复核凭据持久去重，重启不能再次签发一轮预算', async () => {
  const { store, root } = await setup(); const job = await store.retain(await input());
  const receipt = await store.claimOneRepairAudit(job);
  assert.equal(receipt.visionHttpLimit, 1); assert.equal(receipt.imageGenerationCalls, 0);
  await assert.rejects(store.claimOneRepairAudit(job), { code: 'RETAINED_REVIEW_REPAIR_ALREADY_CLAIMED' });
  const restarted = createRetainedReviewStore({ directory: path.join(root, 'jobs'),
    assetStore: createSourceOriginalAssetStore({ assetDirectory: path.join(root, 'pixels') }) });
  await assert.rejects(restarted.claimOneRepairAudit(job), { code: 'RETAINED_REVIEW_REPAIR_ALREADY_CLAIMED' });
});

test('新的明确授权有独立一次凭据，原已用凭据不删除、不覆盖；相同授权重启后不能再用', async () => {
  const { store, root } = await setup(); const job = await store.retain(await input());
  await store.claimOneRepairAudit(job);
  const original = await readFile(path.join(root, 'jobs', `${job.id}.repair-audit.json`), 'utf8');
  await store.claimOneRepairAudit(job, { approval: 'human-confirmed-second' });
  assert.equal(await readFile(path.join(root, 'jobs', `${job.id}.repair-audit.json`), 'utf8'), original);
  await assert.rejects(store.claimOneRepairAudit(job), { code: 'RETAINED_REVIEW_REPAIR_ALREADY_CLAIMED' });
  await assert.rejects(store.claimOneRepairAudit(job, { approval: 'human-confirmed-second' }), { code: 'RETAINED_REVIEW_REPAIR_ALREADY_CLAIMED' });
  await assert.rejects(store.claimOneRepairAudit(job, { approval: '../escape' }), { code: 'RETAINED_REVIEW_APPROVAL_INVALID' });
});

test('协议失败保留有界最终内容及结束原因，不能存钥匙/请求/思考或授予批准', async () => {
  const { store, root } = await setup(); const job = await store.retain(await input());
  const diagnostic = { formatAttempt: 1, phase: 'json', finalContent: '{"images":', finalCharacters: 10,
    finalAvailable: true, truncated: false, finishReason: 'length' };
  await store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [diagnostic],
    reasoning_content: 'PRIVATE-REASONING', apiKey: 'must-not-store', request: 'must-not-store' });
  assert.equal(await store.readResult(job), null);
  assert.deepEqual((await store.readProtocolFailure(job)).history, [diagnostic]);
  const text = await readFile(path.join(root, 'jobs', `${job.id}.protocol-error.json`), 'utf8');
  assert.doesNotMatch(text, /PRIVATE-REASONING|must-not-store/);
  await store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [diagnostic] });
  assert.equal((await store.readProtocolFailure(job)).history.length, 1);
  await assert.rejects(store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID',
    reviewProtocolHistory: [{ ...diagnostic, finalContent: '<think>secret</think>', finalCharacters: 22 }] }), { code: 'RETAINED_REVIEW_DIAGNOSTIC_INVALID' });
});

test('新失败记录保留前次真实负面最终内容，不以重写诊断洗掉旧观察', async () => {
  const { store } = await setup(); const job = await store.retain(await input());
  const item = (content) => ({ formatAttempt: 1, phase: 'image_fields', finalContent: content,
    finalCharacters: content.length, finalAvailable: true, truncated: false, finishReason: 'stop' });
  const negative = item('{"images":[{"index":0,"observed":"实际有人影"}]}');
  const next = item('{"images":[]}');
  await store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [negative] });
  await store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [next] });
  assert.deepEqual((await store.readProtocolFailure(job)).history, [negative, next]);
});

test('完整最终稿单独封存且进入job身份；相同摘句的另一篇正文或旧摘要job不可能相同', async () => {
  const { store } = await setup(); const source = await input();
  const legacy = await store.retain(source);
  const finalText = '白瓷砖空房间。我想起曾在公司见过的绿植。';
  const full = await store.retain({ ...source, finalText });
  const other = await store.retain({ ...source, finalText: `${finalText}眼前没有绿植。` });
  assert.equal(full.input.version, RETAINED_REVIEW_VERSION);
  assert.equal((await store.readJob(full.id)).input.finalText, finalText);
  assert.notEqual(legacy.id, full.id); assert.notEqual(other.id, full.id);
  assert.equal((await store.readJob(legacy.id)).input.finalText, undefined);
});

test('全文job的positive必须具备实际终审全文SHA；旧摘要/其他正文结果不可事后倒填', async () => {
  const { store } = await setup(); const finalText = '白瓷砖空房间。';
  const job = await store.retain({ ...await input(), finalText });
  const verdict = { valid: true, images: [0, 1, 2].map(index => ({ index,
    observed: '离线协议样本，不是图片质量批准。', issues: [], uncertain: false })),
    setIssues: [], model: job.input.model, version: job.input.reviewVersion };
  for (const fullFinalTextHash of [undefined, 'a'.repeat(64)]) {
    await assert.rejects(store.recordResult(job, { ...verdict, fullFinalTextHash }), { code: 'RETAINED_REVIEW_VERDICT_INVALID' });
    assert.equal(await store.readResult(job), null);
  }
  const completed = { ...verdict, fullFinalTextHash: crypto.createHash('sha256').update(finalText).digest('hex'),
    termination: { version: VISUAL_TERMINATION_VERSION, finishReason: 'stop', complete: true } };
  await store.recordResult(job, completed); assert.deepEqual(await store.readResult(job), completed);
});

test('最终协议失败的实际全文SHA保留但不能从旧摘要job或盲审失败补造', async () => {
  const { store } = await setup(); const source = await input(); const finalText = '白瓷砖空房间。';
  const fullFinalTextHash = crypto.createHash('sha256').update(finalText).digest('hex');
  const legacy = await store.retain(source); const job = await store.retain({ ...source, finalText });
  const error = { code: 'IMAGE_REVIEW_INVALID', fullFinalTextHash, reviewProtocolHistory: [] };
  await assert.rejects(store.recordProtocolFailure(legacy, error), { code: 'RETAINED_REVIEW_DIAGNOSTIC_INVALID' });
  await assert.rejects(store.recordProtocolFailure(job, { ...error, fullFinalTextHash: 'a'.repeat(64) }), { code: 'RETAINED_REVIEW_DIAGNOSTIC_INVALID' });
  await store.recordProtocolFailure(job, { code: 'IMAGE_REVIEW_INVALID', reviewProtocolHistory: [] });
  assert.equal((await store.readProtocolFailure(job)).fullFinalTextHash, undefined);
  await store.recordProtocolFailure(job, error);
  assert.equal((await store.readProtocolFailure(job)).fullFinalTextHash, fullFinalTextHash);
  assert.equal(await store.readResult(job), null);
});
