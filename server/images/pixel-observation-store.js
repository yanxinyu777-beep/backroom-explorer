import crypto from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
// These receipts are observations, NOT approval. They never contain source
// expectations, player state, URLs, image payloads, credentials or a budget.
export function createPixelObservationStore({ directory = fileURLToPath(new URL('../../.cache/pixel-observations-v1/', import.meta.url)) } = {}) {
  const root = path.resolve(directory);
  const inputFor = ({ buffers, labels, model, version }) => ({ model, version,
    assetHashes: buffers.map(sha), labelDigest: sha(JSON.stringify(labels)) });
  async function readInput(input, hintOnly=false) {
      const id = sha(JSON.stringify(input));
      let text;
      try { text = await readFile(path.join(root, `${id}.json`), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      if (text.length > 30000) throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_receipt_size' });
      let record;
      try { record = JSON.parse(text); }
      catch { throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_receipt_json' }); }
      if (record.id !== id || JSON.stringify(record.input) !== JSON.stringify(input))
        throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_receipt_binding' });
      return hintOnly && record.grantsQualityApproval!==false ? null : record.observation;
  }
  return {
    read: options => readInput(inputFor(options)),
    // Sorting only. Avoid loading/decoding the same multi-megabyte source
    // twice merely to look for an existing source-free camera observation.
    readUnmarkedFrame({assetHash,model,version}) {
      if(!/^[a-f0-9]{64}$/u.test(assetHash??''))return Promise.resolve(null);
      return readInput({model,version,assetHashes:[assetHash],labelDigest:sha(JSON.stringify([null]))},true);
    },
    async record(options, observation) {
      const input = inputFor(options); const id = sha(JSON.stringify(input));
      const record = { id, input, observation, observedAt: new Date().toISOString(), grantsQualityApproval: false };
      const text = JSON.stringify(record);
      if (text.length > 30000) throw Object.assign(new Error('IMAGE_REVIEW_INVALID'), { code: 'IMAGE_REVIEW_INVALID', reviewFailurePhase: 'pixel_receipt_size' });
      await mkdir(root, { recursive: true });
      try { await writeFile(path.join(root, `${id}.json`), text, { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    },
  };
}
export const pixelObservationStore = createPixelObservationStore();
