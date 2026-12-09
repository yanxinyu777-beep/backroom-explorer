import crypto from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'pixel-presence-amendment-v1';
const SHA = /^[a-f0-9]{64}$/u;
export const PIXEL_PRESENT_OBJECTS = Object.freeze({
  window: '窗户', mirror: '镜子', person: '人物', plant: '盆栽',
  wallDecor: '墙面装饰画', bed: '床铺', towel: '毛巾',
  showerPartition: '淋浴区或玻璃隔断', debris: '散落垃圾',
});
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fail = () => { throw Object.assign(new Error('IMAGE_REVIEW_HOLD_CORRUPT'), { code: 'IMAGE_REVIEW_HOLD_CORRUPT', retryable: false }); };
function checkedFact(fact, assetHash) {
  if (fact?.version !== VERSION || fact.assetHash !== assetHash || fact.kind !== 'object-present'
    || !Object.hasOwn(PIXEL_PRESENT_OBJECTS, fact.object) || typeof fact.observed !== 'string'
    || !fact.observed.trim() || fact.observed.length > 1800 || typeof fact.inspector !== 'string'
    || !fact.inspector.trim() || fact.inspector.length > 120
    || !/^[a-zA-Z0-9./_-]{1,240}$/u.test(String(fact.evidenceRef))) fail();
  return { version: VERSION, assetHash, kind: fact.kind, object: fact.object,
    observed: fact.observed, inspector: fact.inspector, evidenceRef: fact.evidenceRef };
}

/** Immutable, additive facts from an independent inspection of ORIGINAL
 * pixels. Presence is not a universal rejection: a real window is lawful in
 * a source-supported window scene. These records can only veto an unsupported
 * object; they never establish focus, absence, quality approval or a budget.
 * Separate fact files avoid lost updates and partial cross-process writes. */
export function createPixelObservationAmendmentStore({ directory = fileURLToPath(new URL('../../.cache/pixel-observation-amendments-v1/', import.meta.url)) } = {}) {
  const root = path.resolve(directory);
  async function read(buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new TypeError('ORIGINAL_PIXEL_BUFFER_REQUIRED');
    const assetHash = hash(buffer); const folder = path.join(root, assetHash);
    let names;
    try { names = await readdir(folder); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const records = await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
      if (!SHA.test(name.slice(0, -5))) fail();
      let raw;
      try {
        const text = await readFile(path.join(folder, name), 'utf8');
        if (text.length > 8000) fail();
        raw = JSON.parse(text);
      } catch { fail(); }
      const fact = checkedFact(raw.fact, assetHash);
      if (raw.id !== name.slice(0, -5) || raw.id !== hash(JSON.stringify(fact))
        || raw.grantsQualityApproval !== false || raw.grantsUniversalRejection !== false) fail();
      // Derived provenance is intentionally outside the immutable fact hash:
      // old receipts remain byte-for-byte intact. A machine location claim
      // belongs to the observation store, never this independent fact store.
      return { ...fact, id: raw.id, evidenceGrade: 'independent-original-pixel-inspection',
        grantsQualityApproval: false, grantsUniversalRejection: false };
    }));
    return records.sort((a, b) => a.id.localeCompare(b.id));
  }
  async function record({ buffer, object, observed, inspector, evidenceRef }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new TypeError('ORIGINAL_PIXEL_BUFFER_REQUIRED');
    const assetHash = hash(buffer);
    const fact = checkedFact({ version: VERSION, assetHash, kind: 'object-present', object, observed, inspector, evidenceRef }, assetHash);
    const id = hash(JSON.stringify(fact)); const folder = path.join(root, assetHash);
    const payload = { id, fact, recordedAt: new Date().toISOString(), grantsQualityApproval: false, grantsUniversalRejection: false };
    await mkdir(folder, { recursive: true });
    const destination = path.join(folder, `${id}.json`); const temporary = path.join(folder, `${id}.tmp-${process.pid}-${crypto.randomUUID()}`);
    try {
      await writeFile(temporary, JSON.stringify(payload), { flag: 'wx' });
      try { await link(temporary, destination); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    } finally { await unlink(temporary).catch(() => {}); }
    // Do not silently repair or replace a corrupt existing receipt.
    if (!(await read(buffer)).some((value) => value.id === id)) fail();
    return { ...fact, id };
  }
  return Object.freeze({ directory: root, read, record });
}
export const pixelObservationAmendmentStore = createPixelObservationAmendmentStore();
