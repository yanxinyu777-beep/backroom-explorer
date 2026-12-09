import crypto from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENE_IMAGE_QUALITY_VERSION } from '../../src/content-contract.js';
import { buildCurrentSceneFinalText } from './semantic-gate.js';

const VERSION = 'scene-image-full-binding-v2-reviewed-final-text';
const HASH = /^[a-f0-9]{64}$/u;
const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
export const stableImageApprovalJson = value => JSON.stringify(sorted(JSON.parse(JSON.stringify(value))));
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = () => Object.assign(new Error('Image approval binding unavailable; retained originals are unchanged.'), {
  code: 'IMAGE_REVIEW_HOLD_CORRUPT', retryable: false,
});

function validApproval(record) {
  return record?.version === VERSION && HASH.test(record.jobId || '')
    && Array.isArray(record.assetHashes) && record.assetHashes.length === 3
    && record.assetHashes.every(hash => HASH.test(hash)) && new Set(record.assetHashes).size === 3
    && record.binding && typeof record.binding === 'object'
    && HASH.test(record.fullFinalTextHash || '')
    && record.fullFinalTextHash === sha(buildCurrentSceneFinalText(record.binding.scene))
    && Array.isArray(record.images) && record.images.length === 3
    && record.images.every(image => image?.qualityVerified === true && Number.isFinite(image.qualityScore)
      && image.qualityScore >= 80 && image.qualityVersion === SCENE_IMAGE_QUALITY_VERSION
      && image.semanticReviewRequired !== true && image.visualReviewStatus === 'joint-reviewed'
      && image.semanticContractDigest === record.binding.semanticContractDigest
      && image.finalTextDigest === record.binding.finalTextDigest
      && image.finalTextFingerprint === record.binding.finalTextFingerprint)
    && Number.isFinite(record.originalStartedAt) && Number.isFinite(record.deadlineAt)
    && (record.operationHash === undefined || HASH.test(record.operationHash))
    && Number.isFinite(record.approvedAt) && record.originalStartedAt <= record.approvedAt
    && record.approvedAt < record.deadlineAt;
}

/** A small immutable companion to the existing retained review, not a second
 * quality gate. Only the server's successfully reviewed FULL scene/source/
 * action and exact originals may create it before the original deadline.
 * Legacy jobs lack this evidence: never backfill it from browser metadata. */
export function createSceneImageApprovalStore({ directory = fileURLToPath(new URL('../../.cache/image-review-jobs/scene-bindings-v1/', import.meta.url)),
  maxEntries = 1000, maxRecordBytes = 2 * 1024 * 1024, maxTotalBytes = 64 * 1024 * 1024, commitFile = link } = {}) {
  const root = path.resolve(directory); let tail = Promise.resolve();
  const filename = id => {
    if (!HASH.test(id)) throw fail();
    return path.join(root, `${id}.json`);
  };
  async function read(binding) {
    const id = sha(stableImageApprovalJson(binding));
    let raw;
    try {
      const info = await stat(filename(id));
      if (!info.isFile() || info.size > maxRecordBytes) throw fail();
      raw = await readFile(filename(id), 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw fail(); }
    try {
      if (Buffer.byteLength(raw) > maxRecordBytes) throw fail();
      const { record, recordHash } = JSON.parse(raw);
      if (!validApproval(record) || recordHash !== sha(stableImageApprovalJson(record))
        || stableImageApprovalJson(record.binding) !== stableImageApprovalJson(binding)) throw fail();
      return structuredClone(record);
    } catch { throw fail(); }
  }
  return { read,
    retain(input, { budget, assertActive } = {}) {
      const frozen = structuredClone(input);
      const work = tail.catch(() => {}).then(async () => {
        // No original action ledger means there is no proof of an original
        // allowance/deadline; diagnostic harnesses do not invent one.
        if (!budget || typeof assertActive !== 'function') throw fail();
        assertActive();
        const record = { ...frozen, version: VERSION, originalStartedAt: budget.startedAt,
          deadlineAt: budget.startedAt + budget.limits.totalMs, approvedAt: budget.now() };
        if (!validApproval(record)) throw fail();
        const previous = await read(record.binding); assertActive();
        if (previous) {
          if (previous.jobId !== record.jobId || previous.originalStartedAt !== record.originalStartedAt
            || previous.operationHash !== record.operationHash || stableImageApprovalJson(previous.assetHashes) !== stableImageApprovalJson(record.assetHashes)
            || stableImageApprovalJson(previous.images) !== stableImageApprovalJson(record.images)) throw fail();
          return previous;
        }
        const raw = JSON.stringify({ record, recordHash: sha(stableImageApprovalJson(record)) });
        if (Buffer.byteLength(raw) > maxRecordBytes) throw fail();
        await mkdir(root, { recursive: true }); assertActive();
        const names = await readdir(root); assertActive();
        const entries = names.filter(name => /^[a-f0-9]{64}\.json(?:\.pending-[a-f0-9-]+)?$/u.test(name));
        if (entries.filter(name => name.endsWith('.json')).length >= maxEntries) throw fail();
        let bytes = 0;
        for (const name of entries) { bytes += (await stat(path.join(root, name))).size; assertActive(); }
        if (bytes + Buffer.byteLength(raw) > maxTotalBytes) throw fail();
        const id = sha(stableImageApprovalJson(record.binding));
        const pending = `${filename(id)}.pending-${crypto.randomUUID()}`;
        let created = false;
        try {
          assertActive();
          await writeFile(pending, raw, { flag: 'wx', mode: 0o600 }); assertActive();
          // Exclusive atomic publication: a second store/process cannot
          // overwrite a previously committed immutable binding.
          try { await commitFile(pending, filename(id)); created = true; }
          catch (error) {
            if (error.code !== 'EEXIST') throw error;
            assertActive();
            const existing = await read(record.binding); assertActive();
            if (!existing || existing.jobId !== record.jobId || existing.originalStartedAt !== record.originalStartedAt
              || existing.operationHash !== record.operationHash
              || stableImageApprovalJson(existing.assetHashes) !== stableImageApprovalJson(record.assetHashes)
              || stableImageApprovalJson(existing.images) !== stableImageApprovalJson(record.images)) throw fail();
            return existing;
          }
          assertActive();
        } catch (error) {
          if (created) {
            // A commit that finished after the original deadline is NOT an
            // earlier approval. Remove only our exact newly created inode/
            // bytes; never remove a different/pre-existing immutable record.
            const [published, temporary, present] = await Promise.all([
              stat(filename(id)).catch(() => null), stat(pending).catch(() => null),
              readFile(filename(id), 'utf8').catch(() => null),
            ]);
            if (published && temporary && published.dev === temporary.dev && published.ino === temporary.ino && present === raw)
              await unlink(filename(id));
          }
          throw error;
        } finally { await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
        return structuredClone(record);
      });
      tail = work.catch(() => {});
      return work;
    },
  };
}

export const sceneImageApprovalStore = createSceneImageApprovalStore();
