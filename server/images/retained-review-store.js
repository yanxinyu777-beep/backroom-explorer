import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { isCompleteVisualTermination, VISUAL_TERMINATION_VERSION } from './visual-termination.js';

export const RETAINED_REVIEW_VERSION = 'retained-scene-review-v2-full-final-text';
const LEGACY_VERSION = 'retained-scene-review-v1';
const SHA = /^[a-f0-9]{64}$/u;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fail = (code) => { throw Object.assign(new Error(code), { code, retryable: false }); };
function checkedProtocolHistory(history) {
  if (!Array.isArray(history) || history.length > 8) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
  return history.map((item) => {
    if (!item || typeof item.finalContent !== 'string' || item.finalContent.length > 12000
      || /<\/?think>|reasoning_content/iu.test(item.finalContent)
      || !Number.isInteger(item.finalCharacters) || item.finalCharacters < item.finalContent.length
      || typeof item.finalAvailable !== 'boolean' || typeof item.truncated !== 'boolean'
      || !['stop', 'length', 'sensitive', 'tool_calls', 'network_error', 'unknown'].includes(item.finishReason)
      || !/^[a-z_]{1,40}$/u.test(item.phase) || !Number.isInteger(item.formatAttempt)) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
    let termination;
    if (item.termination !== undefined) {
      const value = item.termination;
      if (!value || value.version !== VISUAL_TERMINATION_VERSION || typeof value.complete !== 'boolean'
        || value.finishReason !== item.finishReason || value.kind !== undefined
        || value.complete === true && value.finishReason !== 'stop') fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
      termination = { version: value.version, finishReason: value.finishReason, complete: value.complete };
    }
    return { formatAttempt: item.formatAttempt, phase: item.phase, finalContent: item.finalContent,
      finalCharacters: item.finalCharacters, finalAvailable: item.finalAvailable, truncated: item.truncated, finishReason: item.finishReason,
      ...(termination ? { termination } : {}) };
  });
}
function checkedInput(input) {
  if (!input || ![RETAINED_REVIEW_VERSION, LEGACY_VERSION].includes(input.version) || typeof input.evidence !== 'string' || !input.evidence.trim()
    || input.evidence.length > 12000 || !Array.isArray(input.assetHashes) || input.assetHashes.length !== 3
    || input.assetHashes.some((id) => !SHA.test(id)) || !Array.isArray(input.shots) || input.shots.length !== 3
    || input.shots.some((text) => typeof text !== 'string' || text.length > 200)
    || !Array.isArray(input.generationLabels) || input.generationLabels.length !== 3
    || !['glm-4.6v-flash', 'glm-4.1v-thinking-flash'].includes(input.model)
    || typeof input.reviewVersion !== 'string' || input.reviewVersion.length > 120
    || input.version === RETAINED_REVIEW_VERSION && (typeof input.finalText !== 'string' || !input.finalText.trim() || input.finalText.length > 10000)
    || input.version === LEGACY_VERSION && input.finalText !== undefined) fail('RETAINED_REVIEW_INPUT_INVALID');
  return { version: input.version, model: input.model, reviewVersion: input.reviewVersion,
    evidence: input.evidence, shots: [...input.shots], assetHashes: [...input.assetHashes],
    generationLabels: structuredClone(input.generationLabels),
    ...(input.version === RETAINED_REVIEW_VERSION ? { finalText: input.finalText } : {}) };
}

/** Server-owned frozen review input. No approval is inferred from existence,
 * provenance, a pixel score or this file. No player save, URL or key is stored.
 * Replaying a retained task is explicit and cannot regenerate text/images. */
export function createRetainedReviewStore({ directory = fileURLToPath(new URL('../../.cache/image-review-jobs/', import.meta.url)),
  assetStore = createSourceOriginalAssetStore() } = {}) {
  const root = path.resolve(directory);
  async function readJson(filename) {
    let text;
    try { text = await readFile(filename, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (text.length > 200000) fail('RETAINED_REVIEW_RECORD_TOO_LARGE');
    try { return JSON.parse(text); } catch { fail('RETAINED_REVIEW_RECORD_CORRUPT'); }
  }
  const jobPath = (id) => { if (!SHA.test(id)) fail('RETAINED_REVIEW_ID_INVALID'); return path.join(root, `${id}.job.json`); };
  return {
    async retain({ buffers, evidence, finalText, shots = [], generationLabels = [], model, reviewVersion }) {
      if (!Array.isArray(buffers) || buffers.length !== 3 || !buffers.every(Buffer.isBuffer)) fail('RETAINED_REVIEW_PIXELS_MISSING');
      const input = checkedInput({ version: finalText === undefined ? LEGACY_VERSION : RETAINED_REVIEW_VERSION, evidence, model, reviewVersion,
        ...(finalText === undefined ? {} : { finalText }),
        assetHashes: buffers.map(hash), shots: buffers.map((_, index) => String(shots[index] || '')),
        generationLabels: buffers.map((_, index) => generationLabels[index] ?? null) });
      const id = hash(JSON.stringify(input));
      await Promise.all(buffers.map((buffer, index) => assetStore.store(buffer, { assetHash: input.assetHashes[index] })));
      const job = { id, createdAt: new Date().toISOString(), input };
      await mkdir(root, { recursive: true });
      try { await writeFile(jobPath(id), JSON.stringify(job), { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') throw error;
        const previous = await this.readJob(id); if (!previous) fail('RETAINED_REVIEW_RECORD_CORRUPT'); return previous; }
      return job;
    },
    async readJob(id) {
      const raw = await readJson(jobPath(id)); if (!raw) return null;
      const input = checkedInput(raw.input);
      if (raw.id !== id || hash(JSON.stringify(input)) !== id || typeof raw.createdAt !== 'string') fail('RETAINED_REVIEW_INPUT_CHANGED');
      return { id, createdAt: raw.createdAt, input };
    },
    async loadBuffers(job) {
      const checked = await this.readJob(job.id);
      if (!checked || JSON.stringify(checked.input) !== JSON.stringify(job.input)) fail('RETAINED_REVIEW_INPUT_CHANGED');
      const assets = await Promise.all(checked.input.assetHashes.map((id) => assetStore.read(id)));
      if (assets.some((asset, index) => !asset?.buffer || hash(asset.buffer) !== checked.input.assetHashes[index])) fail('RETAINED_REVIEW_ORIGINAL_MISSING');
      return assets.map((asset) => asset.buffer);
    },
    async recordResult(job, result) {
      const checked = await this.readJob(job.id);
      if (!checked || typeof result?.valid !== 'boolean' || !Array.isArray(result.images) || result.images.length !== 3
        || !Array.isArray(result.setIssues) || result.version !== checked.input.reviewVersion
        || result.model !== checked.input.model
        || checked.input.version === RETAINED_REVIEW_VERSION && (result.valid === true || result.fullFinalTextHash !== undefined)
          && (result.fullFinalTextHash !== hash(checked.input.finalText) || !isCompleteVisualTermination(result.termination))) fail('RETAINED_REVIEW_VERDICT_INVALID');
      const payload = { jobId: checked.id, model: checked.input.model, reviewVersion: checked.input.reviewVersion,
        reviewedAt: new Date().toISOString(), result: structuredClone(result) };
      // Only complete semantic verdicts are recorded. Availability failures
      // have no result and do not acquire an "approved" status in the store.
      await writeFile(path.join(root, `${checked.id}.verdict.json`), JSON.stringify(payload));
    },
    async readResult(job) {
      const raw = await readJson(path.join(root, `${job.id}.verdict.json`)); if (!raw) return null;
      if (raw.jobId !== job.id || raw.model !== job.input.model || raw.reviewVersion !== job.input.reviewVersion) fail('RETAINED_REVIEW_VERDICT_CHANGED');
      if (job.input.version === RETAINED_REVIEW_VERSION && (raw.result?.valid === true || raw.result?.fullFinalTextHash !== undefined)
        && (raw.result.fullFinalTextHash !== hash(job.input.finalText) || !isCompleteVisualTermination(raw.result.termination))) fail('RETAINED_REVIEW_VERDICT_CHANGED');
      // Caller must reparse all object/quantity/label/continuity constraints;
      // a plain stored valid:true never authorizes display by itself.
      return structuredClone(raw.result);
    },
    async recordProtocolFailure(job, error) {
      const checked = await this.readJob(job.id);
      if (!checked || !['IMAGE_REVIEW_INVALID', 'IMAGE_REVIEW_INCOMPLETE'].includes(error?.code)) return;
      if (error.fullFinalTextHash !== undefined && (checked.input.version !== RETAINED_REVIEW_VERSION
        || error.fullFinalTextHash !== hash(checked.input.finalText))) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
      const prior = await this.readProtocolFailure(job);
      const combined = [...(prior?.history ?? []), ...checkedProtocolHistory(error.reviewProtocolHistory ?? [])];
      const seen = new Set(); const history = combined.filter((item) => {
        const key = hash(JSON.stringify(item)); if (seen.has(key)) return false; seen.add(key); return true;
      });
      if (history.length > 8) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
      const payload = { jobId: checked.id, model: checked.input.model, reviewVersion: checked.input.reviewVersion,
        code: error.code, history, recordedAt: new Date().toISOString(),
        ...(error.fullFinalTextHash || prior?.fullFinalTextHash ? { fullFinalTextHash: error.fullFinalTextHash || prior.fullFinalTextHash } : {}) };
      await writeFile(path.join(root, `${checked.id}.protocol-error.json`), JSON.stringify(payload));
    },
    async readProtocolFailure(job) {
      const checked = await this.readJob(job.id);
      const raw = await readJson(path.join(root, `${job.id}.protocol-error.json`)); if (!raw) return null;
      if (!checked || raw.jobId !== job.id || raw.model !== checked.input.model || raw.reviewVersion !== checked.input.reviewVersion
        || !['IMAGE_REVIEW_INVALID', 'IMAGE_REVIEW_INCOMPLETE'].includes(raw.code)) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
      if (raw.fullFinalTextHash !== undefined && (checked.input.version !== RETAINED_REVIEW_VERSION
        || raw.fullFinalTextHash !== hash(checked.input.finalText))) fail('RETAINED_REVIEW_DIAGNOSTIC_INVALID');
      return { jobId: raw.jobId, model: raw.model, reviewVersion: raw.reviewVersion, code: raw.code,
        history: checkedProtocolHistory(raw.history), ...(raw.fullFinalTextHash ? { fullFinalTextHash: raw.fullFinalTextHash } : {}) };
    },
    async claimOneRepairAudit(job, { approval = '' } = {}) {
      const checked = await this.readJob(job.id);
      if (!checked || JSON.stringify(checked.input) !== JSON.stringify(job.input)) fail('RETAINED_REVIEW_INPUT_CHANGED');
      if (approval && !/^[a-z][a-z0-9-]{0,63}$/u.test(approval)) fail('RETAINED_REVIEW_APPROVAL_INVALID');
      const receipt = { jobId: checked.id, startedAt: new Date().toISOString(), visionHttpLimit: 1,
        textCalls: 0, imageGenerationCalls: 0, ...(approval ? { approval } : {}) };
      // A new explicit human authorization has its own single-use receipt;
      // the initial and all previous spent receipts remain untouched.
      const filename = `${checked.id}.repair-audit${approval ? `-${approval}` : ''}.json`;
      try { await writeFile(path.join(root, filename), JSON.stringify(receipt), { flag: 'wx' }); }
      catch (error) { if (error.code === 'EEXIST') fail('RETAINED_REVIEW_REPAIR_ALREADY_CLAIMED'); throw error; }
      return receipt;
    },
    async list() {
      let names; try { names = await readdir(root); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      return Promise.all(names.filter((name) => /^[a-f0-9]{64}\.job\.json$/u.test(name)).map((name) => this.readJob(name.slice(0, 64))));
    },
  };
}

export const retainedReviewStore = createRetainedReviewStore();
