import crypto from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIXEL_QUALITY_HOLD_VERSION = 'pixel-quality-hold-v1';
const CODES = new Set(['physical_geometry_uncertain', 'malformed_geometry']);
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const invalid = () => Object.assign(new Error('IMAGE_REVIEW_HOLD_CORRUPT'), { code: 'IMAGE_REVIEW_HOLD_CORRUPT', retryable: false });

// Only source-INDEPENDENT physical quality holds belong here. Source/color/
// framing mismatch stays in the original scene review, not a universal ban.
// This store never approves pixels or clears a rejection after model optimism.
export function createPixelQualityHoldStore({ directory = fileURLToPath(new URL('../../.cache/pixel-quality-holds-v1/', import.meta.url)) } = {}) {
  const root = path.resolve(directory); let queue = Promise.resolve();
  async function read(buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new TypeError('ORIGINAL_PIXEL_BUFFER_REQUIRED');
    const assetHash = sha(buffer); let record;
    try { record = JSON.parse(await readFile(path.join(root, `${assetHash}.json`), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw invalid(); }
    if (record.version !== PIXEL_QUALITY_HOLD_VERSION || record.assetHash !== assetHash
      || record.grantsQualityApproval !== false || !Array.isArray(record.holds) || !record.holds.length
      || record.holds.some((hold) => !CODES.has(hold.code) || typeof hold.reason !== 'string'
        || !hold.reason.trim() || hold.reason.length > 1800 || typeof hold.inspector !== 'string'
        || !hold.inspector.trim() || !/^[a-zA-Z0-9./_-]{1,240}$/u.test(hold.evidenceRef))) throw invalid();
    return record;
  }
  function record({ buffer, code, reason, inspector, evidenceRef }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || !CODES.has(code) || typeof reason !== 'string'
      || !reason.trim() || reason.length > 1800 || typeof inspector !== 'string' || !inspector.trim()
      || !/^[a-zA-Z0-9./_-]{1,240}$/u.test(String(evidenceRef))) return Promise.reject(new TypeError('BOUND_PIXEL_QUALITY_HOLD_REQUIRED'));
    const original = Buffer.from(buffer);
    const operation = queue.catch(() => {}).then(async () => {
      const assetHash = sha(original); const previous = await read(original);
      const item = { code, reason, inspector, evidenceRef, recordedAt: new Date().toISOString() };
      const holds = [...(previous?.holds || [])];
      if (!holds.some((hold) => hold.code === code && hold.reason === reason && hold.evidenceRef === evidenceRef)) holds.push(item);
      const value = { version: PIXEL_QUALITY_HOLD_VERSION, assetHash, holds, grantsQualityApproval: false };
      await mkdir(root, { recursive: true });
      const destination = path.join(root, `${assetHash}.json`); const temporary = `${destination}.tmp-${process.pid}-${crypto.randomUUID()}`;
      try { await writeFile(temporary, JSON.stringify(value), { flag: 'wx' }); await rename(temporary, destination); }
      finally { await unlink(temporary).catch(() => {}); }
      return structuredClone(value);
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  return Object.freeze({ directory: root, read, record });
}
export const pixelQualityHoldStore = createPixelQualityHoldStore();
export function pixelQualityHoldIssues(record) {
  return [...new Set((record?.holds || []).map((hold) => `${hold.code}: ${hold.reason}`))];
}
