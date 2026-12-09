import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageContentBlock } from './bigmodel-provider-error.js';

const sha = v => createHash('sha256').update(v).digest('hex');
const hold = () => Object.assign(new Error('Original provider receipt unavailable; no replacement requested.'),
  { code:'IMAGE_ORIGINAL_TRANSFER_HOLD', retryable:false, semanticFailure:false });
export function issuedOriginalOwner({ cacheKey, slot, assetId, prompt, budget }) {
  if (!String(cacheKey).startsWith('owned-shot-v1|')) return null;
  const m = /^owned-shot-v1\|([a-f0-9]{64})\|([a-f0-9]{64})\|(\d+)\|(\d+)$/u.exec(cacheKey);
  if (!m || !/^[a-f0-9]{40}$/u.test(assetId) || !Number.isInteger(slot) || slot < 0 || slot > 2
    || !budget || Number(m[3]) !== budget.startedAt || Number(m[4]) > 12 || !budget.remainingMs('imageHttp')) throw hold();
  return { assetId, key:sha(cacheKey+'|'+slot), promptHash:sha(prompt), deadline:budget.startedAt+budget.limits.totalMs,
    slot, scope:sha(['cogview-policy-v1',m[1],m[2],m[3]].join('|')) };
}
function approvedUrl(raw) {
  try {
    const u = new URL(raw);
    return typeof raw === 'string' && raw.length <= 8192 && u.protocol === 'https:' && !u.port && !u.username && !u.password
      && (/^(?:[a-z0-9-]+\.)*bigmodel\.cn$/u.test(u.hostname) || u.hostname === 'maas-watermark-prod-new.cn-wlcb.ufileos.com');
  } catch { return false; }
}
// Private server-only transport receipts, never scene approval. Install complete
// records without overwriting; an ambiguous POST is held even after restart.
export function createIssuedOriginalStore({ directory = fileURLToPath(new URL('../../.cache/provider-issued-originals-v1/',import.meta.url)) } = {}) {
  const name = (o, kind) => path.join(directory,o.assetId+'.'+kind);
  async function install(file,data) {
    await mkdir(directory,{recursive:true,mode:0o700});
    const tmp = file+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(tmp, JSON.stringify(data), {flag:'wx',mode:0o600,flush:true});
      await link(tmp,file);
    } finally { await unlink(tmp).catch(e=>{if(e.code !== 'ENOENT') throw e;}); }
  }
  async function readRecord(file) {
    let r;
    try {
      if ((await stat(file)).size > 16384) throw hold();
      r=JSON.parse(await readFile(file,'utf8'));if(!r||typeof r!=='object'||Array.isArray(r))throw hold();
    } catch(e) { if(e.code==='ENOENT') return null; throw hold(); }
    return r;
  }
  async function get(o,kind) {
    const r=await readRecord(name(o,kind));if(!r)return null;
    if (r.version!==1 || r.assetId!==o.assetId || r.key!==o.key || r.promptHash!==o.promptHash || r.deadline!==o.deadline) throw hold();
    return r;
  }
  function validate(o,v) {
    const p = v?.providerReceipt;
    if (!approvedUrl(v?.sourceUrl) || p?.requestedModel!=='cogview-3-flash' || p.requestedSize!=='1024x1024'
      || p.requestedQuality!=='standard' || p.promptSha256!==o.promptHash) throw hold();
    return {sourceUrl:v.sourceUrl,providerReceipt:p};
  }
  function policyFile(o,slot){
    if(!/^[a-f0-9]{64}$/u.test(o.scope)||!Number.isInteger(slot)||slot<0||slot>2)throw hold();
    return path.join(directory,o.scope+'.'+slot+'.content-refused');
  }
  // A refusal is evidence about one exact dispatch, never a quality verdict.
  // Its locator is independent of prompt/revision, so changing either cannot
  // retry a terminally refused shot. Other operations have different scopes.
  async function checkPolicy(o,keepIssuedSibling=false){
    for(const slot of [0,1,2]){
      const r=await readRecord(policyFile(o,slot));if(!r)continue;
      const {digest,...v}=r;
      if(v.version!==1||v.kind!=='content-refusal'||v.model!=='cogview-3-flash'||
        v.status!==400||v.providerCode!=='1301'||digest!==sha(JSON.stringify(v))||
        v.scope!==o.scope||v.slot!==slot||v.deadline!==o.deadline||
        !/^[a-f0-9]{40}$/u.test(v.assetId)||![v.key,v.promptHash].every(h=>/^[a-f0-9]{64}$/u.test(h)))throw hold();
      const claim=await get(v,'claim');
      if(!claim||claim.scope!==v.scope||claim.slot!==v.slot||await get(v,'issued'))throw hold();
      if(keepIssuedSibling&&slot!==o.slot)continue;
      throw imageContentBlock(slot);
    }
  }
  return {
    async resume(o) {
      if(await get(o,'unavailable')) throw hold();
      const issued=await get(o,'issued');
      // A sibling's valid issue stays recoverable even when new POSTs for
      // this round have stopped; never erase a positive transport receipt.
      await checkPolicy(o,Boolean(issued));
      if(issued) return validate(o,issued);
      if(await get(o,'claim')) throw hold();
      return null;
    },
    async claim(o) {
      // Check again inside provider admission: this slot may have queued
      // before a different slot received a refusal.
      await checkPolicy(o);
      try { await install(name(o,'claim'),{version:1,...o}); } catch { throw hold(); }
    },
    async contentRefused(o) {
      const claim=await get(o,'claim');
      if(!claim||claim.scope!==o.scope||claim.slot!==o.slot||await get(o,'issued'))throw hold();
      const v={version:1,kind:'content-refusal',model:'cogview-3-flash',status:400,providerCode:'1301',
        scope:o.scope,slot:o.slot,key:o.key,assetId:o.assetId,promptHash:o.promptHash,deadline:o.deadline};
      try{await install(policyFile(o,o.slot),{...v,digest:sha(JSON.stringify(v))});}
      catch(e){if(e.code==='EEXIST')await checkPolicy(o);throw hold();}
      // Keep the original claim as a second, owner- and prompt-bound witness.
    },
    async notIssued(o) { await unlink(name(o,'claim')).catch(e=>{ if(e.code!=='ENOENT') throw hold(); }); },
    async issue(o,v) {
      const item=validate(o,v);
      try { await install(name(o,'issued'),{version:1,...o,...item}); } catch { throw hold(); }
    },
    async unavailable(o) {
      try { await install(name(o,'unavailable'),{version:1,...o}); }
      catch(e) { if(e.code!=='EEXIST') throw hold(); }
    },
    async countGet(o) {
      for (let n=1;n<=3;n++) {
        try { await install(name(o,'get'+n),{version:1,...o}); return; }
        catch(e){ if(e.code!=='EEXIST') throw hold(); }
      }
      throw hold();
    },
  };
}
export const providerIssuedOriginals = createIssuedOriginalStore();
