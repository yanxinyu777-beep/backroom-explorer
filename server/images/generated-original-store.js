import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, stat, writeFile, link, unlink } from 'node:fs/promises';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';

const VERSION = 'generated-original-binding-v1';
const ID = /^[a-f0-9]{40}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = reason => Object.assign(new Error(`generated_original_${reason}`), {
  code: 'IMAGE_GENERATION_CACHE_UNAVAILABLE', reason: `original_binding_${reason}`, retryable: false,
  stage: 'image-cache', semanticFailure: false,
});

// Delivery provenance is not a quality verdict. Never copy credentials,
// provider URLs, prompts, player state or browser-supplied quality flags.
function retainedMetadata(id, meta, assetHash) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.id !== id) throw fail('metadata_invalid');
  const result = { id, storage: 'blob' };
  for (const key of ['model', 'sanitizationVersion']) {
    if (meta[key] !== undefined) {
      if (typeof meta[key] !== 'string' || meta[key].length > 160) throw fail('metadata_invalid');
      result[key] = meta[key];
    }
  }
  for (const key of ['pixelsPreserved', 'watermarkCropped']) {
    if (meta[key] !== undefined) {
      if (typeof meta[key] !== 'boolean') throw fail('metadata_invalid');
      result[key] = meta[key];
    }
  }
  if (meta.providerReceipt !== undefined) {
    const receipt = meta.providerReceipt;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw fail('metadata_invalid');
    const saved = {};
    for (const key of ['requestedModel', 'requestedSize', 'requestedQuality', 'promptSha256', 'pixelSha256']) {
      if (receipt[key] !== undefined) {
        if (typeof receipt[key] !== 'string' || receipt[key].length > 160) throw fail('metadata_invalid');
        saved[key] = receipt[key];
      }
    }
    if (saved.pixelSha256 !== undefined && (!SHA.test(saved.pixelSha256) || saved.pixelSha256 !== assetHash)) throw fail('hash_mismatch');
    // Missing legacy provenance remains missing; archiving never upgrades it.
    result.providerReceipt = saved;
  }
  return result;
}

/** Immutable generated-id -> exact SHA delivery binding. Raw originals share
 * the existing content-addressed store, whose presence grants NO quality or
 * scene approval. Neither directory is subject to CogView cache pruning. */
export function createGeneratedOriginalStore({
  directory = fileURLToPath(new URL('../../.cache/generated-original-bindings-v1/', import.meta.url)),
  assetStore = createSourceOriginalAssetStore(), commitFile = link,
} = {}) {
  const root = path.resolve(directory);
  const filename = id => {
    if (!ID.test(id || '')) throw fail('id_invalid');
    return path.join(root, `${id}.json`);
  };
  async function readBinding(id) {
    if (!ID.test(id || '')) return null;
    let raw;
    try {
      if ((await stat(filename(id))).size > 16384) throw fail('corrupt');
      raw = await readFile(filename(id), 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try {
      const { record, recordHash } = JSON.parse(raw);
      if (record?.version !== VERSION || record.id !== id || !SHA.test(record.assetHash || '')
        || record.grantsQualityApproval !== false || recordHash !== hash(JSON.stringify(record))
        || JSON.stringify(record.meta) !== JSON.stringify(retainedMetadata(id, record.meta, record.assetHash))) throw fail('corrupt');
      return record;
    } catch { throw fail('corrupt'); }
  }
  return {
    readBinding,
    async read(id, { signal } = {}) {
      signal?.throwIfAborted?.();
      const binding = await readBinding(id);
      signal?.throwIfAborted?.();
      if (!binding) return null;
      const asset = await assetStore.read(binding.assetHash);
      signal?.throwIfAborted?.();
      if (!Buffer.isBuffer(asset?.buffer) || hash(asset.buffer) !== binding.assetHash) throw fail('missing_or_changed');
      return { ...asset, meta: structuredClone(binding.meta), generatedOriginalBinding: VERSION,
        grantsQualityApproval: false };
    },
    async retain({ id, buffer, meta }, { signal } = {}) {
      if (!ID.test(id || '') || !Buffer.isBuffer(buffer) || !buffer.length) throw fail('input_invalid');
      signal?.throwIfAborted?.();
      const assetHash = hash(buffer), savedMeta = retainedMetadata(id, meta, assetHash);
      const previous = await readBinding(id);
      if (previous && (previous.assetHash !== assetHash || JSON.stringify(previous.meta) !== JSON.stringify(savedMeta))) throw fail('conflict');
      // Persist/validate original bytes BEFORE publishing the alias. Existing
      // id bindings never change, even when a later caller has different data.
      const asset = await assetStore.store(buffer, { assetHash });
      signal?.throwIfAborted?.();
      if (previous) return { ...asset, id, grantsQualityApproval: false };
      const record = { version: VERSION, id, assetHash, meta: savedMeta, grantsQualityApproval: false };
      const raw = JSON.stringify({ record, recordHash: hash(JSON.stringify(record)) });
      await mkdir(root, { recursive: true });
      const temporary = `${filename(id)}.pending-${crypto.randomUUID()}`;
      try {
        signal?.throwIfAborted?.();
        await writeFile(temporary, raw, { flag: 'wx', mode: 0o600 });
        signal?.throwIfAborted?.();
        try { await commitFile(temporary, filename(id)); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          const existing = await readBinding(id);
          if (!existing || existing.assetHash !== assetHash || JSON.stringify(existing.meta) !== JSON.stringify(savedMeta)) throw fail('conflict');
        }
      } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
      signal?.throwIfAborted?.();
      return { ...asset, id, grantsQualityApproval: false };
    },
  };
}

export const generatedOriginalStore = createGeneratedOriginalStore();
