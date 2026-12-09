import crypto from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'owned-image-slots-v1';
const SHA = /^[a-f0-9]{64}$/u;
const CODE = /^[a-z0-9_]{1,64}$/u;
const MAX_RECORD_BYTES = 16384;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fresh = () => ({ revision: 0, feedback: [] });
const validFeedback = value => Array.isArray(value) && value.length <= 36 && value.every(code => CODE.test(code))
  && new Set(value).size === value.length;
const validSlot = row => row && Number.isSafeInteger(row.revision) && row.revision >= 0 && row.revision <= 12
  && validFeedback(row.feedback) && (Object.keys(row).length === 2 || Object.keys(row).length === 3
    && Number.isInteger(row.minimumReview) && row.minimumReview>=1 && row.minimumReview<=4);
const slotConflict = () => Object.assign(new Error('Image slots belong to a different scene.'), {
  code: 'IMAGE_SLOT_INPUT_CONFLICT', retryable: false,
});
export const interruptedImagePipeline = (cause) => Object.assign(new Error('Image processing interrupted.', { cause }), {
  code: 'IMAGE_PIPELINE_INTERRUPTED', retryable: false,
});

// Small mutable checkpoint for raw acquisition only. Does not store a
// prompt, text, URLs, pixels, client metadata, or quality approvals. The
// original ledger and immutable generated-ID -> pixel-SHA store still own
// accounting and actual originals. A rejection advances only that slot.
export function createSceneImageSlotStore({ directory = fileURLToPath(new URL('../../.cache/image-slot-operations-v1/', import.meta.url)) } = {}) {
  const root = path.resolve(directory); const active = new Map();
  const filename = key => path.join(root, `${key}.json`);
  const verifyOwner = owner => {
    if (!owner?.operationHash || !SHA.test(owner.operationHash) || !SHA.test(owner.sceneHash || '')
      || !Number.isSafeInteger(owner.startedAt) || owner.startedAt < 0 || Object.keys(owner).length !== 3) throw slotConflict();
  };
  async function read(owner) {
    const file = filename(owner.operationHash);
    let raw;
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_RECORD_BYTES) throw interruptedImagePipeline();
      raw = await readFile(file, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const { record, sha256 } = JSON.parse(raw);
    if (Buffer.byteLength(raw) > MAX_RECORD_BYTES || record?.version !== VERSION || sha256 !== hash(JSON.stringify(record))
      || Object.keys(record).length !== 5 || record.operationHash !== owner.operationHash || !Array.isArray(record.slots) || record.slots.length !== 3
      || !record.slots.every(validSlot)) throw interruptedImagePipeline();
    if (record.sceneHash !== owner.sceneHash || record.startedAt !== owner.startedAt) throw slotConflict();
    return record;
  }
  async function save(record, signal) {
    const file = filename(record.operationHash);
    const temporary = `${file}.pending-${crypto.randomUUID()}`;
    await mkdir(root, { recursive: true });
    signal?.throwIfAborted?.();
    try {
      await writeFile(temporary, JSON.stringify({ record, sha256: hash(JSON.stringify(record)) }),
        { flag: 'wx', flush: true, mode: 0o600 });
      signal?.throwIfAborted?.();
      await rename(temporary, file);
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  function locked(owner, signal, work) {
    verifyOwner(owner);
    const key = owner.operationHash;
    const task = (active.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      signal?.throwIfAborted?.();
      try { return await work(); }
      catch (error) {
        signal?.throwIfAborted?.();
        if (error?.code === 'IMAGE_SLOT_INPUT_CONFLICT' || error?.code === 'IMAGE_SLOT_LEGACY_HOLD'
          || error?.code === 'IMAGE_PIPELINE_INTERRUPTED') throw error;
        throw interruptedImagePipeline(error);
      }
    });
    active.set(key, task);
    return task.finally(() => { if (active.get(key) === task) active.delete(key); });
  }
  return {
    open(owner, { signal, previouslyCharged = () => false } = {}) {
      return locked(owner, signal, async () => {
        const existing = await read(owner);
        if (existing) return existing.slots;
        // After a deployment, absence of a checkpoint for an already charged
        // operation is not evidence that the originals do not exist. Neither
        // a missing record nor an old budget may silently start a new batch.
        if (previouslyCharged()) throw Object.assign(new Error('Original image slot state unavailable.'), {
          code: 'IMAGE_SLOT_LEGACY_HOLD', retryable: false,
        });
        const record = { version: VERSION, ...owner, slots: Array.from({ length: 3 }, fresh) };
        await save(record, signal);
        return record.slots;
      });
    },
    reject(owner, rejections, { signal } = {}) {
      if (!rejections.length) return Promise.resolve();
      return locked(owner, signal, async () => {
        const record = await read(owner);
        if (!record) throw interruptedImagePipeline();
        let changed = false;
        for (const { slot, revision, feedback, minimumReview } of rejections) {
          if (!Number.isInteger(slot) || slot < 0 || slot > 2 || !validFeedback(feedback)) throw interruptedImagePipeline();
          const previous = record.slots[slot];
          // Two reconnects may report the same negative. Never advance twice.
          if (revision !== previous.revision || revision >= 12) continue;
          if(minimumReview!==undefined && (!Number.isInteger(minimumReview) || minimumReview<1 || minimumReview>4)) throw interruptedImagePipeline();
          record.slots[slot] = { revision: revision + 1, feedback: [...new Set([...previous.feedback, ...feedback])].slice(0, 36),
            ...(minimumReview ? {minimumReview} : {}) };
          changed = true;
        }
        if (changed) await save(record, signal);
      });
    },
  };
}

export const sceneImageSlotStore = createSceneImageSlotStore();
