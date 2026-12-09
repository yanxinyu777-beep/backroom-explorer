import crypto from 'node:crypto';
import { spendGenerationBudget, currentGenerationBudget } from './generation-budget.js';
import { createProviderQueue } from './provider-queue.js';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { createProviderCooldown } from './images/provider-cooldown.js';
import { classifyBigModelProviderError, IMAGE_CONTENT_BLOCKED, imageContentBlock } from './images/bigmodel-provider-error.js';
import { createProviderInflight } from './images/provider-inflight.js';
import { assertImageOperationActive } from './images/image-operation-signal.js';
import { generatedOriginalStore } from './images/generated-original-store.js';
import { issuedOriginalOwner, providerIssuedOriginals } from './images/provider-issued-originals.js';

const BIGMODEL_IMAGE_API_URL = 'https://open.bigmodel.cn/api/paas/v4/images/generations';
export const BIGMODEL_IMAGE_MODEL = 'cogview-3-flash';

export function assertFreeImageModel() {
  if (process.env.BIGMODEL_IMAGE_MODEL && process.env.BIGMODEL_IMAGE_MODEL !== BIGMODEL_IMAGE_MODEL) {
    throw Object.assign(new Error('只允许免费图片模型，已阻止其他模型请求'), { code: 'PAID_IMAGE_MODEL_DISABLED' });
  }
}
const COGVIEW_HTTP_TIMEOUT_MS = Number(process.env.COGVIEW_HTTP_TIMEOUT_MS) || 18000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.resolve(__dirname, '../.cache/cogview');
const imageProviderInflight = createProviderInflight();
const imageProviderQueue = createProviderQueue(1);
const imageProviderCooldown = createProviderCooldown();
const COGVIEW_CACHE_MAX_ASSETS = Math.max(50, Number(process.env.COGVIEW_CACHE_MAX_ASSETS) || 300);
const COGVIEW_CACHE_MAX_BYTES = Math.max(
  64 * 1024 * 1024,
  Number(process.env.COGVIEW_CACHE_MAX_BYTES) || 256 * 1024 * 1024,
);
export const GENERATED_IMAGE_SANITIZATION_VERSION = 'provider-original-v2';
let writesSincePrune = 0;
let cacheInitialization = null;

async function fetchWithTimeout(url, options = {}, timeoutMs = COGVIEW_HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(2000, Number(timeoutMs) || COGVIEW_HTTP_TIMEOUT_MS));
  const externalSignal = options?.signal;
  const signal = externalSignal
    ? AbortSignal.any([externalSignal, controller.signal])
    : controller.signal;
  try {
    return await fetch(url, {
      ...options,
      signal,
    });
  } catch (error) {
    if (externalSignal?.aborted) {
      throw externalSignal.reason ?? error;
    }
    if (error?.name === 'AbortError') {
      throw new Error('cogview_http_timeout');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function hashValue(value = '') {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

function buildAssetId(cacheKey, slot, prompt) {
  return hashValue(`${GENERATED_IMAGE_SANITIZATION_VERSION}|${cacheKey}|${slot}|${prompt}`);
}

const providerSlotKey = (spec, index, cacheKey) => ({ cacheKey: spec?.assetCacheKey ?? cacheKey,
  slot: Number.isInteger(spec?.slot) ? spec.slot : index });

/** Exact, local-only lookup for an operation's current slot revision. Only
 * a missing binding permits acquisition; corrupt/mismatched pixels hold it.
 * Intrinsic pixels are still checked under the full current scene contract. */
export async function readOwnedGeneratedSlots(promptSpecs, { signal,
  readOriginal = (...args) => generatedOriginalStore.read(...args),
} = {}) {
  return Promise.all(promptSpecs.map(async (spec, index) => {
    signal?.throwIfAborted?.();
    if (!spec.assetCacheKey || !spec.prompt) return null;
    const { cacheKey, slot } = providerSlotKey(spec, index);
    const prompt = spec.prompt.trim();
    const id = buildAssetId(cacheKey, slot, prompt);
    const retained = await readOriginal(id, { signal });
    signal?.throwIfAborted?.();
    if (!retained) return null;
    const meta = retained.meta;
    const receipt = meta?.providerReceipt;
    if (meta?.id !== id || meta.model !== BIGMODEL_IMAGE_MODEL || meta.sanitizationVersion !== GENERATED_IMAGE_SANITIZATION_VERSION
      || meta.pixelsPreserved !== true || meta.watermarkCropped !== false || receipt?.requestedModel !== BIGMODEL_IMAGE_MODEL
      || receipt.requestedSize !== '1024x1024' || receipt.requestedQuality !== 'standard'
      || receipt.promptSha256 !== crypto.createHash('sha256').update(prompt).digest('hex')
      || !Buffer.isBuffer(retained.buffer) || receipt.pixelSha256 !== crypto.createHash('sha256').update(retained.buffer).digest('hex')) {
      throw cacheFailure('original_unverified');
    }
    return { id, url: buildAssetUrl(id), rawUrl: buildAssetUrl(id), caption: spec.caption, source: 'generated' };
  }));
}

function buildAssetUrl(id) {
  return `/api/images/generated/${id}`;
}

function buildMetaPath(id) {
  return path.join(CACHE_DIR, `${id}.json`);
}

function buildBlobPath(id) {
  return path.join(CACHE_DIR, `${id}.img`);
}

function normalizeContentType(contentType = '', sourceUrl = '') {
  if (String(contentType).startsWith('image/')) {
    return contentType;
  }

  if (/\.png(\?|$)/i.test(sourceUrl)) {
    return 'image/png';
  }

  if (/\.webp(\?|$)/i.test(sourceUrl)) {
    return 'image/webp';
  }

  if (/\.gif(\?|$)/i.test(sourceUrl)) {
    return 'image/gif';
  }

  return 'image/jpeg';
}

async function ensureCacheDir() {
  await mkdir(CACHE_DIR, { recursive: true });
}

export async function preserveCachedGeneratedOriginal(id, { cacheDirectory = CACHE_DIR,
  originalStore = generatedOriginalStore, signal } = {}) {
  if (!/^[a-f0-9]{40}$/u.test(id || '')) throw cacheFailure('id_invalid');
  signal?.throwIfAborted?.();
  const [buffer, meta] = await Promise.all([
    readFile(path.join(cacheDirectory, `${id}.img`)), readJson(path.join(cacheDirectory, `${id}.json`)),
  ]);
  signal?.throwIfAborted?.();
  return originalStore.retain({ id, buffer, meta }, { signal });
}

// Injectable disk-only seam: tests cannot prune the actual game cache.
// Eviction is allowed only AFTER immutable original+id binding persistence.
export function createCogViewCachePruner({ cacheDirectory = CACHE_DIR,
  maxAssets = COGVIEW_CACHE_MAX_ASSETS, maxBytes = COGVIEW_CACHE_MAX_BYTES,
  preserveOriginal = id => preserveCachedGeneratedOriginal(id, { cacheDirectory }) } = {}) {
  let pending = null;
  return function prune() {
    if (pending) return pending;
    pending = (async () => {
    await mkdir(cacheDirectory, { recursive: true });
    const names = await readdir(cacheDirectory);
    const assets = new Map();
    for (const name of names) {
      const match = name.match(/^([a-f0-9]{40})\.(json|img)$/i);
      if (!match) continue;
      const id = match[1];
      const filePath = path.join(cacheDirectory, name);
      const fileStat = await stat(filePath).catch(() => null);
      if (!fileStat) continue;
      const current = assets.get(id) ?? { id, files: [], bytes: 0, mtimeMs: 0 };
      current.files.push(filePath);
      current.bytes += fileStat.size;
      current.mtimeMs = Math.max(current.mtimeMs, fileStat.mtimeMs);
      assets.set(id, current);
    }

    const ordered = [...assets.values()].sort((left, right) => right.mtimeMs - left.mtimeMs);
    let retainedBytes = 0;
    for (let index = 0; index < ordered.length; index += 1) {
      const asset = ordered[index];
      const keep =
        index < maxAssets && retainedBytes + asset.bytes <= maxBytes;
      if (keep) {
        retainedBytes += asset.bytes;
        continue;
      }
      await preserveOriginal(asset.id);
      await Promise.all(asset.files.map((filePath) => unlink(filePath).catch(() => {})));
    }
    })().finally(() => { pending = null; });
    return pending;
  };
}
const pruneDiskCache = createCogViewCachePruner();

function scheduleCachePrune() {
  writesSincePrune += 1;
  if (writesSincePrune < 12) {
    return;
  }
  writesSincePrune = 0;
  void pruneDiskCache().catch((error) => {
    console.warn('[cogview] cache prune failed:', error instanceof Error ? error.message : error);
  });
}

async function initializeCacheForGeneration() {
  // Merely importing a provider module (including offline tools) must not
  // delete stored originals. Keep the same limits, but initialize only when
  // actual production generation needs this cache.
  cacheInitialization ??= pruneDiskCache().catch((error) => {
    console.warn('[cogview] initial cache prune failed:', error instanceof Error ? error.message : error);
  });
  await cacheInitialization;
  await ensureCacheDir();
}

function cacheFailure(reason) {
  return Object.assign(new Error(`cogview_cache_${reason}`), {
    code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason, retryable: false,
    stage: 'image-cache', semanticFailure: false,
  });
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function readCachedAsset(id, { strict = false } = {}) {
  try {
    const metadata = await readJson(buildMetaPath(id));
    if (strict && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) {
      throw cacheFailure('metadata_unreadable');
    }
    return metadata;
  } catch (error) {
    if (error?.code === 'ENOENT' || !strict) return null;
    // An unreadable/corrupt retained record is not permission to overwrite its
    // original with another model result under the same asset identity.
    throw cacheFailure('metadata_unreadable');
  }
}

async function downloadRemoteImage(url, signal) {
  const response = await fetchWithTimeout(url, {
    signal,
    headers: {
      'user-agent': 'Mozilla/5.0 Codex Backrooms Game',
      accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
  }, COGVIEW_HTTP_TIMEOUT_MS);

  if (!response.ok) {
    throw Object.assign(new Error(`cogview_image_download_${response.status}`),{ status:response.status });
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) {
    throw new Error('cogview_empty_image_buffer');
  }

  return {
    buffer,
    contentType: normalizeContentType(response.headers.get('content-type'), url),
  };
}

export async function preserveProviderImage(downloaded) {
  // A fixed lower strip is not a detected watermark. Cropping every image
  // destroys scene evidence and does not establish permission to remove an AI
  // mark. Retain exact pixels; the ordinary text/watermark gate still applies.
  const metadata = await sharp(downloaded.buffer, { failOn: 'error' }).metadata();
  return {
    ...downloaded,
    watermarkCropped: false,
    pixelsPreserved: true,
    originalHeight: metadata.height,
    croppedHeight: metadata.height,
  };
}

// Compatibility for diagnostic imports; this deliberately no longer removes
// anything. Do not reintroduce implicit cropping under the old name.
export const removeProviderFooterWatermark = preserveProviderImage;

export function imageProviderReceipt(payload = {}, prompt = '') {
  const id = typeof payload.id === 'string' && /^[a-z0-9_-]{1,128}$/iu.test(payload.id) ? payload.id : null;
  return { requestedModel: BIGMODEL_IMAGE_MODEL, requestedSize: '1024x1024', requestedQuality: 'standard',
    promptSha256: crypto.createHash('sha256').update(String(prompt)).digest('hex'),
    responseId: id, created: Number.isSafeInteger(payload.created) ? payload.created : null,
    contentFilter: (Array.isArray(payload.content_filter) ? payload.content_filter : []).slice(0, 4)
      .filter((item) => ['user', 'assistant'].includes(item?.role) && Number.isSafeInteger(item.level))
      .map(({ role, level }) => ({ role, level })) };
}

export async function materializeBlobFromSource(id, sourceUrl, baseMeta = {}, signal, {
  downloadImage = downloadRemoteImage, preserveImage = preserveProviderImage, storeAsset = storeGeneratedAsset,
} = {}) {
  if (!sourceUrl) {
    return null;
  }

  assertImageOperationActive(signal);
  const original = await downloadImage(sourceUrl, signal);
  assertImageOperationActive(signal);
  const downloaded = await preserveImage(original);
  assertImageOperationActive(signal);
  const expectedHash = baseMeta.providerReceipt?.pixelSha256;
  if (expectedHash && crypto.createHash('sha256').update(downloaded.buffer).digest('hex') !== expectedHash) {
    throw cacheFailure('original_changed');
  }
  const normalizedMeta = {
    ...baseMeta,
    id,
    sourceUrl,
    contentType: downloaded.contentType,
    storage: 'blob',
    sanitizationVersion: GENERATED_IMAGE_SANITIZATION_VERSION,
    watermarkCropped: downloaded.watermarkCropped,
    pixelsPreserved: downloaded.pixelsPreserved,
    originalHeight: downloaded.originalHeight,
    croppedHeight: downloaded.croppedHeight,
  };
  await storeAsset(id, downloaded.buffer, normalizedMeta, signal);
  assertImageOperationActive(signal);
  return normalizedMeta;
}

export async function requestGeneratedImageUrl({ prompt, userId, signal, slot, onDispatch, onNotIssued, onContentRefused }, {
  fetchRequest = fetchWithTimeout, cooldown = imageProviderCooldown, apiKey=process.env.BIGMODEL_API_KEY,
} = {}) {
  if (!apiKey) {
    throw new Error('BIGMODEL_API_KEY is missing.');
  }

  return imageProviderQueue.run(async () => {
      assertFreeImageModel();
      await cooldown.ready(currentGenerationBudget()?.signal('imageHttp', signal) ?? signal);
      await onDispatch?.();
      let attemptSignal;
      try { attemptSignal = spendGenerationBudget('imageHttp', signal); }
      catch(error) { await onNotIssued?.(); throw error; }
      const started = performance.now();
      const response = await fetchRequest(BIGMODEL_IMAGE_API_URL, {
      method: 'POST',
      signal: attemptSignal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: BIGMODEL_IMAGE_MODEL,
        prompt,
        size: '1024x1024',
        quality: 'standard',
        user_id: userId,
      }),
      }, COGVIEW_HTTP_TIMEOUT_MS + 4000);
      currentGenerationBudget()?.record('imageHttp', response.status, Math.round(performance.now() - started));
      const payload = await response.json().catch(() => ({}));
      // A provider may put a rate/overload error inside an HTTP 200 body.
      // Classify it while the queue is held so the next slot observes cooldown.
      if (!response.ok || payload?.error) {
        const details=classifyBigModelProviderError(payload,response.status,{imageGeneration:true});
        if(details.reason==='content_policy_blocked'){
          // Persist inside provider admission, before the next queued shot
          // is allowed to charge. A terminal refusal never releases the claim.
          await onContentRefused?.();
          throw imageContentBlock(slot);
        }
        const error = Object.assign(new Error('cogview_request_failed'), {
          ...details,
          code: 'IMAGE_GENERATION_UNAVAILABLE', stage: 'image-provider',
        });
        if (error.retryable) error.retryAfterMs = cooldown.defer(response.headers?.get('retry-after'));
        // Only an explicit rejection (not a transport timeout or an empty
        // success envelope) proves enough to release the dispatch claim.
        if (payload?.error || response.status === 429) await onNotIssued?.();
        throw error;
      }
    const imageData = payload?.data?.[0];
    const receipt = imageProviderReceipt(payload, prompt);
    if (imageData?.url) {
      return { sourceUrl: imageData.url, buffer: null, contentType: null, providerReceipt: receipt };
    }
    if (imageData?.b64_json) {
      return {
        sourceUrl: '',
        buffer: Buffer.from(imageData.b64_json, 'base64'),
        contentType: 'image/png',
        providerReceipt: receipt,
      };
    }
    throw Object.assign(new Error('cogview_missing_image_url'), {
      code: 'IMAGE_GENERATION_PROVIDER_INVALID', retryable: false,
      stage: 'image-provider', reason: 'missing_image_payload', semanticFailure: false,
    });
  }, signal);
}

async function storeGeneratedAsset(id, buffer, meta, signal) {
  assertImageOperationActive(signal);
  // The original remains deliverable even if a later cache write/prune fails.
  await generatedOriginalStore.retain({ id, buffer, meta }, { signal });
  assertImageOperationActive(signal);
  await writeFile(buildBlobPath(id), buffer, { signal });
  assertImageOperationActive(signal);
  await writeFile(buildMetaPath(id), JSON.stringify(meta, null, 2), { encoding: 'utf8', signal });
  assertImageOperationActive(signal);
  scheduleCachePrune();
}

/** Work runs only AFTER the caller's per-asset lock. Disk storage is injectable
 * for offline counterexamples; production uses the unchanged original bytes
 * and never treats this raw-cache receipt as a quality/scene approval. */
export function createCogViewAssetGenerator({
  initializeCache = initializeCacheForGeneration,
  readMetadata = id => readCachedAsset(id, { strict: true }),
  readBlob = id => readFile(buildBlobPath(id)),
  readRetainedOriginal = (...args) => generatedOriginalStore.read(...args),
  materialize = materializeBlobFromSource,
  requestImage = requestGeneratedImageUrl,
  downloadImage = downloadRemoteImage,
  preserveImage = preserveProviderImage,
  storeAsset = storeGeneratedAsset,
  issuedStore = providerIssuedOriginals,
} = {}) {
  return async function generateOneAsset({ assetId, cacheKey, slot, prompt, caption, userId, signal, beforeNewPixels }) {
    assertImageOperationActive(signal);
    await initializeCache();
    assertImageOperationActive(signal);
    const retained = await readRetainedOriginal(assetId, { signal });
    assertImageOperationActive(signal);
    const cached = retained?.meta ?? await readMetadata(assetId);
    assertImageOperationActive(signal);
    // Identity must survive ephemeral-provider-URL removal and cache pruning.
    // Existing full-scene approvals keep their original frozen image records.
    const result = () => ({ id: assetId, url: buildAssetUrl(assetId), rawUrl: buildAssetUrl(assetId), caption, source: 'generated' });
    if (cached) {
      const expectedHash = cached.providerReceipt?.pixelSha256;
      if (cached.id !== assetId || cached.model !== BIGMODEL_IMAGE_MODEL
        || cached.sanitizationVersion !== GENERATED_IMAGE_SANITIZATION_VERSION
        || cached.pixelsPreserved !== true || cached.watermarkCropped !== false
        || cached.providerReceipt?.requestedModel !== BIGMODEL_IMAGE_MODEL
        || cached.providerReceipt?.requestedSize !== '1024x1024'
        || cached.providerReceipt?.requestedQuality !== 'standard'
        || cached.providerReceipt?.promptSha256 !== crypto.createHash('sha256').update(String(prompt)).digest('hex')
        || !/^[a-f0-9]{64}$/u.test(expectedHash ?? '')) {
        // Preserve legacy/unknown records rather than minting provenance or
        // silently replacing evidence. Existing delivery still has its gates.
        throw cacheFailure('original_unverified');
      }
      let blob = retained?.buffer;
      if (!blob) {
        try { blob = await readBlob(assetId); }
        catch (error) { if (error?.code !== 'ENOENT') throw error; }
      }
      assertImageOperationActive(signal);
      if (!blob && cached.sourceUrl) {
        await materialize(assetId, cached.sourceUrl, cached, signal);
        assertImageOperationActive(signal);
        blob = await readBlob(assetId);
        assertImageOperationActive(signal);
      }
      if (!blob?.length) throw cacheFailure('original_missing');
      if (crypto.createHash('sha256').update(blob).digest('hex') !== expectedHash) throw cacheFailure('original_changed');
      return result(cached.sourceUrl);
    }

    const owner = issuedOriginalOwner({cacheKey,slot,assetId,prompt,budget:currentGenerationBudget()});
    let generated = owner ? await issuedStore.resume(owner) : null;
    if (!generated) {
      beforeNewPixels?.(slot);
      generated = await requestImage({ prompt, userId, signal, slot, ...(owner ? {
        onDispatch:()=>issuedStore.claim(owner), onNotIssued:()=>issuedStore.notIssued(owner),
        onContentRefused:()=>issuedStore.contentRefused(owner),
      } : {}) });
      // Persist the actual issuance before observing disconnect/cancellation.
      if (owner && generated.sourceUrl) await issuedStore.issue(owner,generated);
    }
    assertImageOperationActive(signal);
    const sourceUrl = generated.sourceUrl;
    let pixels;
    if (generated.buffer) pixels={buffer:generated.buffer,contentType:generated.contentType || 'image/png'};
    else {
      if (owner) await issuedStore.countGet(owner);
      assertImageOperationActive(signal);
      try { pixels=await downloadImage(sourceUrl,signal); }
      catch(error) {
        if (!owner || signal?.aborted) throw error;
        const permanent=[400,401,403,404,410].includes(error?.status);
        if(permanent) await issuedStore.unavailable(owner);
        throw Object.assign(new Error('Original image transfer incomplete.'),{
          code:permanent?'IMAGE_ORIGINAL_TRANSFER_HOLD':'IMAGE_ORIGINAL_TRANSFER_PENDING', retryable:!permanent, semanticFailure:false });
      }
    }
    const downloaded = await preserveImage(pixels);
    assertImageOperationActive(signal);
    const meta = {
      id: assetId, prompt, caption, model: BIGMODEL_IMAGE_MODEL, sourceUrl,
      contentType: downloaded.contentType, storage: 'blob', createdAt: new Date().toISOString(),
      providerReceipt: { ...generated.providerReceipt, pixelSha256: crypto.createHash('sha256').update(downloaded.buffer).digest('hex') },
      sanitizationVersion: GENERATED_IMAGE_SANITIZATION_VERSION,
      watermarkCropped: downloaded.watermarkCropped, pixelsPreserved: downloaded.pixelsPreserved,
      originalHeight: downloaded.originalHeight, croppedHeight: downloaded.croppedHeight,
    };
    await storeAsset(assetId, downloaded.buffer, meta, signal);
    assertImageOperationActive(signal);
    return result(sourceUrl);
  };
}

const generateOneAsset = createCogViewAssetGenerator();

export async function resolvePromptSlot({ cacheKey, slot, prompt, caption, userId, signal, beforeNewPixels }, {
  generateAsset = generateOneAsset, inflight = imageProviderInflight,
} = {}) {
  signal?.throwIfAborted?.();
  const assetId = buildAssetId(cacheKey, slot, prompt);
  try {
    // The operation deadline follows the queued request through generation and
    // download. A per-slot clock starting before the single-provider queue would
    // falsely time out the second and third shot while they were still waiting.
    return await inflight.run(assetId, taskSignal => generateAsset({ assetId, cacheKey, slot, prompt, caption, userId, signal: taskSignal,
      ...(beforeNewPixels ? {beforeNewPixels} : {}) }), {
      signal, budget: currentGenerationBudget(),
    });
  } catch (error) {
    if (signal?.aborted || String(error?.code ?? '').startsWith('GENERATION_')) throw error;
    console.warn(`[cogview] slot ${slot} failed:`, /^[A-Z0-9_]{1,64}$/u.test(error?.code ?? '') ? error.code : 'IMAGE_PROVIDER_ERROR');
    throw error;
  }
}

// Only an absence of all three delivery paths can count towards a prospective
// new POST. The real resolver still validates every original and receipt.
async function wouldRequestNewPixels(spec, index, cacheKey, signal) {
  signal?.throwIfAborted?.();
  const prompt=String(spec.prompt??'').trim(), key=providerSlotKey(spec,index,cacheKey);
  const id=buildAssetId(key.cacheKey,key.slot,prompt);
  if(await generatedOriginalStore.readBinding(id) || await readCachedAsset(id,{strict:true}))return false;
  const owner=issuedOriginalOwner({...key,assetId:id,prompt,budget:currentGenerationBudget()});
  return owner ? !await providerIssuedOriginals.resume(owner) : true;
}
export async function generateCogViewImageSet({ cacheKey, promptSpecs = [], userId = 'backrooms-player', signal, onAssetReady, beforeNewPixels }, {
  resolveSlot = resolvePromptSlot, probeNewPixels=wouldRequestNewPixels,
} = {}) {
  signal?.throwIfAborted?.();
  let planned=null;
  if(beforeNewPixels && promptSpecs.length>1 && promptSpecs.some(s=>s.slotAcquisitionRevision>0)) {
    const flags=await Promise.all(promptSpecs.map((s,i)=>probeNewPixels(s,i,cacheKey,signal)));
    planned=promptSpecs.flatMap((s,i)=>flags[i]?[s.slot]:[]);
  }
  const notifications = [];
  const slotTasks = promptSpecs.map(async (spec, batchIndex) => {
    const prompt = String(spec?.prompt ?? '').trim();
    const caption = String(spec?.caption ?? `场景生成 ${batchIndex + 1}`).trim();
    if (!prompt) {
      return null;
    }
    const slotKey = providerSlotKey(spec, batchIndex, cacheKey);
    const image = await resolveSlot({
      ...slotKey,
      prompt,
      caption,
      userId,
      signal,
      ...(beforeNewPixels ? {beforeNewPixels:slot=>beforeNewPixels(slot,planned??[slot])} : {}),
    });
    // The resolver has returned only after the exact original is durable.
    // Never execute a notification in the provider's exclusive queue, and
    // never convert an observer failure into a generation-slot rejection.
    if (image && onAssetReady && !signal?.aborted) notifications.push(Promise.resolve().then(() => {
      signal?.throwIfAborted?.();
      return onAssetReady({ image, spec, slot: slotKey.slot, batchIndex });
    }).then(() => null, error => ({ error })));
    return image;
  });

  const settled = await Promise.allSettled(slotTasks);
  signal?.throwIfAborted?.();
  const refused=settled.find(r=>r.status==='rejected'&&r.reason?.code===IMAGE_CONTENT_BLOCKED);
  if(refused)throw refused.reason;
  // Budget/permanent errors must not look like a rejected picture merely
  // because another slot returned successfully. Those exact siblings stay
  // in the immutable original store and will be found by the same slot IDs.
  const budgetFailure = settled.find((entry) => entry.status === 'rejected' && (String(entry.reason?.code ?? '').startsWith('GENERATION_')
    || entry.reason?.code==='IMAGE_REVIEW_HOLD_STAGE_BUDGET'));
  if (budgetFailure) throw budgetFailure.reason;
  const results = settled.map((entry) => (entry.status === 'fulfilled' ? entry.value : null));
  const transfer = settled.find(entry => entry.status === 'rejected' && entry.reason?.code === 'IMAGE_ORIGINAL_TRANSFER_HOLD')
    ?? settled.find(entry => entry.status === 'rejected' && entry.reason?.code === 'IMAGE_ORIGINAL_TRANSFER_PENDING');
  if (transfer) throw transfer.reason;
  if (results.some(Boolean)) {
    const held = settled.find(entry => entry.status === 'rejected' && entry.reason?.retryable !== true);
    if (held) throw held.reason;
  }

  if (results.every((entry) => !entry)) {
    const failures = settled.filter((entry) => entry.status === 'rejected').map((entry) => entry.reason);
    const representative = failures.find((error) => error.retryable === false) ?? failures[0];
    throw Object.assign(new Error('cogview_generation_failed'), {
      code: representative?.code ?? 'IMAGE_GENERATION_UNAVAILABLE',
      status: representative?.status, providerCode: representative?.providerCode,
      reason: representative?.reason ?? 'no_generated_assets', retryable: representative?.retryable ?? false,
      stage: 'image-provider', semanticFailure: false,
    });
  }

  const notificationFailure = (await Promise.all(notifications)).find(Boolean);
  signal?.throwIfAborted?.();
  if (notificationFailure) {
    const cause = notificationFailure.error;
    if (/^(?:IMAGE_|GENERATION_)/u.test(String(cause?.code ?? ''))) throw cause;
    throw Object.assign(new Error('Image inspection could not start.', { cause }), {
      code: 'IMAGE_PIPELINE_INTERRUPTED', retryable: false,
    });
  }
  return results;
}

export async function readGeneratedImageAsset(id, { signal, localOnly = false } = {}, {
  readMetadata = readCachedAsset, readBlob = id => readFile(buildBlobPath(id)), materialize = materializeBlobFromSource,
  readRetainedOriginal = (...args) => generatedOriginalStore.read(...args),
} = {}) {
  signal?.throwIfAborted?.();
  if (!/^[a-f0-9]{40}$/u.test(id || '')) return null;
  const retained = await readRetainedOriginal(id, { signal });
  signal?.throwIfAborted?.();
  if (retained) return retained;
  const meta = await readMetadata(id);
  signal?.throwIfAborted?.();
  if (!meta) {
    return null;
  }

  if (meta.storage === 'remote' && meta.sourceUrl && !localOnly) {
    try {
      await materialize(id, meta.sourceUrl, meta, signal);
      signal?.throwIfAborted?.();
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      return null;
    }
  }

  let buffer;
  try {
    buffer = await readBlob(id);
    signal?.throwIfAborted?.();
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    if (localOnly) return null;
    if (!meta.sourceUrl) {
      return null;
    }
    try {
      await materialize(id, meta.sourceUrl, meta, signal);
      buffer = await readBlob(id);
      signal?.throwIfAborted?.();
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      return null;
    }
  }

  if (!buffer.length) {
    return null;
  }

  return {
    buffer,
    contentType: normalizeContentType(meta.contentType, meta.sourceUrl),
    meta,
  };
}
