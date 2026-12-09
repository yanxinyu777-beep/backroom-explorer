import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import sharp from 'sharp';

import { generateCogViewImageSet, requestGeneratedImageUrl, preserveProviderImage, removeProviderFooterWatermark, assertFreeImageModel, imageProviderReceipt, BIGMODEL_IMAGE_MODEL, GENERATED_IMAGE_SANITIZATION_VERSION, createCogViewAssetGenerator, resolvePromptSlot } from './cogview.js';
import { GenerationBudget, withGenerationBudget } from './generation-budget.js';
import { createProviderCooldown } from './images/provider-cooldown.js';
import { createProviderInflight } from './images/provider-inflight.js';
import { classifyBigModelProviderError } from './images/bigmodel-provider-error.js';

function isolatedProviderSlots() {
  // These provider-failure tests still exercise the real HTTP admission,
  // cooldown and original ledger, but must never prune live image originals.
  const unexpectedStorage = () => assert.fail('Provider failure test cannot reach storage, image download or decode');
  const generateAsset = createCogViewAssetGenerator({ initializeCache: async () => {}, readMetadata: async () => null,
    readBlob: unexpectedStorage, materialize: unexpectedStorage, storeAsset: unexpectedStorage,
    downloadImage: unexpectedStorage, preserveImage: unexpectedStorage });
  const inflight = createProviderInflight();
  return request => resolvePromptSlot(request, { generateAsset, inflight });
}

test('只认免费生图的精确 HTTP400/1301；认证、429、传输超时、复核和近似字符串都不是该拒绝',async()=>{
  const counters={admitted:0,blocked:0,release:0,fetches:0,cooled:0};
  const hooks={prompt:'private image prompt',slot:1,onDispatch:()=>{counters.admitted++;},
    onContentRefused:()=>{counters.blocked++;},onNotIssued:()=>{counters.release++;}};
  async function invoke(status,code,message='private message'){
    return requestGeneratedImageUrl(hooks,{apiKey:'isolated-test-token',cooldown:{ready:async()=>{},defer:()=>{counters.cooled++;return 5;}},
      fetchRequest:async()=>{counters.fetches++;if(!status)throw Error('transport timeout');
        return new Response(JSON.stringify({error:{code,message}}),{status});}});
  }
  for(const raw of [1301,'1301'])await assert.rejects(invoke(400,raw,'私有额度说明'),{code:'IMAGE_GENERATION_CONTENT_BLOCKED',
    reason:'content_policy_blocked',slot:1,semanticFailure:false,retryable:false});
  for(const [status,raw,reason,canRetry] of [[400,'13!01','provider_rejected',false],[200,'1301','provider_rejected',false],
    [401,'1301','provider_rejected',false],[429,'1301','rate_limit',true],[500,'1301','provider_unavailable',true],
    [400,'1113','quota_limit',false]]){
    await assert.rejects(invoke(status,raw),{code:'IMAGE_GENERATION_UNAVAILABLE',reason,retryable:canRetry,semanticFailure:false});
  }
  await assert.rejects(invoke(0,null),/transport timeout/u);
  assert.deepEqual(counters,{admitted:9,blocked:2,release:6,fetches:9,cooled:2});
  assert.equal(classifyBigModelProviderError({error:{code:'1301'}},400).reason,'provider_rejected');
});

test('运行期环境加载后也不能改走付费生图模型', () => {
  const prior = process.env.BIGMODEL_IMAGE_MODEL;
  try {
    assert.equal(BIGMODEL_IMAGE_MODEL, 'cogview-3-flash');
    process.env.BIGMODEL_IMAGE_MODEL = 'cogview-4';
    assert.throws(assertFreeImageModel, { code: 'PAID_IMAGE_MODEL_DISABLED' });
    process.env.BIGMODEL_IMAGE_MODEL = 'cogview-3-flash';
    assert.doesNotThrow(assertFreeImageModel);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_IMAGE_MODEL; else process.env.BIGMODEL_IMAGE_MODEL = prior; }
});

test('生图凭据只绑定发送提示和返回编号/审核类型，不留密钥、原响应或私有URL', () => {
  const prompt = '白色瓷砖墙面表面特写';
  const receipt = imageProviderReceipt({ id: 'safe-request-id', created: 123,
    content_filter: [{ role: 'assistant', level: 1, private: 'PRIVATE' }], apiKey: 'SECRET', data: [{ url: 'PRIVATE' }] }, prompt);
  assert.equal(receipt.requestedModel, 'cogview-3-flash');
  assert.equal(receipt.promptSha256, crypto.createHash('sha256').update(prompt).digest('hex'));
  assert.deepEqual(receipt.contentFilter, [{ role: 'assistant', level: 1 }]);
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|SECRET|白色瓷砖/u);
});

test('不靠固定裁边伪装去水印，保留底部核心物件和全部原像素', async () => {
  const source = await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 3,
      background: { r: 90, g: 70, b: 50 },
    },
  }).jpeg().toBuffer();

  const sanitized = await preserveProviderImage({
    buffer: source,
    contentType: 'image/jpeg',
  });
  const metadata = await sharp(sanitized.buffer).metadata();

  assert.equal(sanitized.watermarkCropped, false);
  assert.equal(sanitized.pixelsPreserved, true);
  assert.equal(removeProviderFooterWatermark, preserveProviderImage);
  assert.notEqual(GENERATED_IMAGE_SANITIZATION_VERSION, 'footer-crop-v1');
  assert.deepEqual(sanitized.buffer, source);
  assert.equal(sanitized.originalHeight, 1024);
  assert.equal(metadata.width, 1024);
  assert.equal(metadata.height, sanitized.croppedHeight);
  assert.equal(metadata.height, 1024);
});

test('一次补图每个缺失镜头只请求提供商一次，失败留给外层按预算重试', async () => {
  const oldFetch = global.fetch;
  const oldKey = process.env.BIGMODEL_API_KEY;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return { ok: false, status: 500, headers: new Headers({ 'retry-after': '1' }), json: async () => ({ error: { message: 'provider temporary failure' } }) };
  };
  process.env.BIGMODEL_API_KEY = 'test-only';
  const budget = new GenerationBudget();
  try {
    await assert.rejects(withGenerationBudget(budget, () => generateCogViewImageSet({
      cacheKey: `once-${crypto.randomUUID()}`,
      promptSpecs: [{ prompt: '当前场景远景' }, { prompt: '当前场景细节' }],
    }, { resolveSlot: isolatedProviderSlots() })), /cogview_generation_failed/u);
    assert.equal(calls, 2);
    assert.equal(budget.snapshot().used.imageHttp, 2);
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.BIGMODEL_API_KEY;
    else process.env.BIGMODEL_API_KEY = oldKey;
  }
});

test('生图429的Retry-After作用于排队镜头，等待不占用或重置原账本', async () => {
  const oldFetch = global.fetch;
  const oldKey = process.env.BIGMODEL_API_KEY;
  const starts = [];
  global.fetch = async () => {
    starts.push(performance.now());
    return starts.length === 1
      ? { ok: false, status: 429, headers: new Headers({ 'retry-after': '1' }), json: async () => ({ error: { code: '1305', message: 'fixture overload' } }) }
      : { ok: false, status: 500, headers: new Headers({ 'retry-after': '1' }), json: async () => ({ error: { message: 'fixture unavailable' } }) };
  };
  process.env.BIGMODEL_API_KEY = 'fixture-only';
  const budget = new GenerationBudget();
  try {
    await assert.rejects(withGenerationBudget(budget, () => generateCogViewImageSet({
      cacheKey: `cooldown-${crypto.randomUUID()}`,
      promptSpecs: [{ prompt: '虚构测试远景' }, { prompt: '虚构测试局部' }],
    }, { resolveSlot: isolatedProviderSlots() })), /cogview_generation_failed/u);
    assert.equal(starts.length, 2);
    assert.ok(starts[1] - starts[0] >= 900);
    assert.equal(budget.used.imageHttp, 2);
    assert.equal(budget.used.visionHttp, 0);
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.BIGMODEL_API_KEY;
    else process.env.BIGMODEL_API_KEY = oldKey;
  }
});

test('200内1305保留过载类别并让下个排队镜头冷却，不伪称缺图片或发内层无限重试', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'fixture-only';
  let now = 0; let calls = 0; const waits = [];
  const cooldown = createProviderCooldown({ now: () => now, wait: async (ms) => { waits.push(ms); now += ms; } });
  const budget = new GenerationBudget({ now: () => now });
  const deps = { cooldown, fetchRequest: async () => { calls++; return { ok: true, status: 200,
    headers: new Headers({ 'retry-after': '2' }), json: async () => ({ error: { code: '1305', message: 'fixture private message' } }) }; } };
  try {
    for (let slot = 0; slot < 2; slot++) await assert.rejects(withGenerationBudget(budget, () =>
      requestGeneratedImageUrl({ prompt: 'offline fixture', userId: 'fixture-only' }, deps)), (error) => {
      assert.equal(error.code, 'IMAGE_GENERATION_UNAVAILABLE'); assert.equal(error.providerCode, '1305');
      assert.equal(error.reason, 'provider_overloaded'); assert.equal(error.retryable, true);
      assert.equal(error.semanticFailure, false); assert.equal(error.stage, 'image-provider');
      assert.doesNotMatch(error.message, /private message|missing_image/u); return true;
    });
    assert.equal(calls, 2); assert.deepEqual(waits, [2000]); assert.equal(budget.used.imageHttp, 2);
    assert.equal(budget.startedAt, 0); assert.equal(budget.used.visionHttp, 0);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});

test('额度/鉴权错误不给冷却重试许可，正常空结果独立记为提供方协议缺失', async () => {
  const prior = process.env.BIGMODEL_API_KEY; process.env.BIGMODEL_API_KEY = 'fixture-only';
  let calls = 0;
  const cooldown = { ready: async () => {}, defer: () => assert.fail('Permanent provider rejection does not set overload cooldown') };
  try {
    for (const [payload, status] of [[{ error: { code: '1113' } }, 200], [{ error: { code: 'auth' } }, 401]]) {
      await assert.rejects(requestGeneratedImageUrl({ prompt: 'offline fixture' }, { cooldown,
        fetchRequest: async () => { calls++; return { ok: status === 200, status, json: async () => payload }; } }),
      { code: 'IMAGE_GENERATION_UNAVAILABLE', retryable: false, semanticFailure: false });
    }
    await assert.rejects(requestGeneratedImageUrl({ prompt: 'offline fixture' }, { cooldown,
      fetchRequest: async () => { calls++; return { ok: true, status: 200, json: async () => ({ data: [] }) }; } }),
    { code: 'IMAGE_GENERATION_PROVIDER_INVALID', reason: 'missing_image_payload', retryable: false });
    assert.equal(calls, 3);
  } finally { if (prior === undefined) delete process.env.BIGMODEL_API_KEY; else process.env.BIGMODEL_API_KEY = prior; }
});
