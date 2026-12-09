import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { GenerationBudget, withGenerationBudget } from '../generation-budget.js';
import { createCogViewAssetGenerator, generateCogViewImageSet, imageProviderReceipt, requestGeneratedImageUrl,
  resolvePromptSlot } from '../cogview.js';
import { createProviderInflight } from './provider-inflight.js';
import { createIssuedOriginalStore, issuedOriginalOwner } from './provider-issued-originals.js';

async function fixture() {
  const dir=await mkdtemp(path.join(tmpdir(),'backroom-issued-'));
  let time=1000;
  const budget=new GenerationBudget({now:()=>time});
  const input={assetId:'a'.repeat(40),slot:1,cacheKey:['owned-shot-v1','c'.repeat(64),'d'.repeat(64),1000,0].join('|'),prompt:'固定原件',caption:'隔离'};
  const image={sourceUrl:'https://maas-watermark-prod-new.cn-wlcb.ufileos.com/unit-only',providerReceipt:imageProviderReceipt({},input.prompt)};
  const counts={posts:0,gets:0,writes:0}; let networkFails=true;
  const make=(custom={})=>createCogViewAssetGenerator({ initializeCache:async()=>{}, readMetadata:async()=>null,readRetainedOriginal:async()=>null,
    issuedStore:createIssuedOriginalStore({directory:dir}),requestImage:async ({onDispatch})=>{await onDispatch(); budget.take('imageHttp'); counts.posts++; return image;},
    downloadImage:async url=>{assert.equal(url,image.sourceUrl); counts.gets++; if(networkFails) throw Error('disconnected'); return {buffer:Buffer.from('fixture')};},
    preserveImage:async pixels=>({...pixels,pixelsPreserved:true,watermarkCropped:false}),storeAsset:async()=>{ counts.writes++; }, ...custom });
  return {dir,budget,input,image,counts,make,go:(fn,args=input)=>withGenerationBudget(budget,()=>fn(args)),recover:()=>{networkFails=false;},expire:()=>{time+=budget.limits.totalMs;}};
}
test('两实例同一操作：已出图、断开、重连只做原件GET；旧时限不延长',async()=>{
  const f=await fixture();
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_PENDING'});
  f.recover(); await f.go(f.make());
  assert.deepEqual(f.counts,{posts:1,gets:2,writes:1}); assert.equal(f.budget.used.imageHttp,1);
  f.expire(); await assert.rejects(f.go(f.make()),{code:'GENERATION_BUDGET_EXHAUSTED'});
  assert.equal(f.counts.gets,2);
});
test('传输回执缺损、错提示或未确认派发均留置，不重发POST', async()=>{
  const f=await fixture();
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_PENDING'});
  await assert.rejects(f.go(f.make(),{...f.input,prompt:'另一个画面'}),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  await writeFile(path.join(f.dir,f.input.assetId+'.issued'),'{');
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.equal(f.counts.posts,1);
  const g=await fixture();
  const owner=issuedOriginalOwner({...g.input,budget:g.budget});
  await createIssuedOriginalStore({directory:g.dir}).claim(owner);
  await assert.rejects(g.go(g.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.equal(g.counts.posts,0);
});
test('同一原图最多取三次；回执不能指向非供应商地址',async()=>{
  const f=await fixture();
  for(let i=0;i<3;i++) await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_PENDING'});
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.deepEqual(f.counts,{posts:1,gets:3,writes:0});
  const g=await fixture();
  g.image.sourceUrl='https://not-the-provider.invalid/secret';
  await assert.rejects(g.go(g.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  await assert.rejects(g.go(g.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.deepEqual(g.counts,{posts:1,gets:0,writes:0});
});

test('供应商签名过期后跨实例不再用失效链接下载，也不另生图',async()=>{
  const f=await fixture();
  await assert.rejects(f.go(f.make({downloadImage:async()=>{f.counts.gets++;throw Object.assign(Error('gone'),{status:410});}})),
    {code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.deepEqual(f.counts,{posts:1,gets:1,writes:0});
});
test('free review floor blocks new POST, never the original GET on an existing issue',async()=>{
  const f=await fixture();
  let guarded=0;
  const hold={...f.input,beforeNewPixels(){guarded++;throw Object.assign(Error('held'),{code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET'});}};
  await assert.rejects(f.go(f.make(),hold),{code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET'});
  assert.deepEqual(f.counts,{posts:0,gets:0,writes:0});
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_PENDING'});
  f.recover();await f.go(f.make(),hold);
  assert.deepEqual(f.counts,{posts:1,gets:2,writes:1});assert.equal(guarded,1);
});
test('batch forecast excludes an already issued sibling and does not charge it as a new photograph',async()=>{
  const checks=[],reads=[],posts=[];
  const output=await generateCogViewImageSet({cacheKey:'isolated',promptSpecs:[0,2].map(slot=>({slot,prompt:'scene '+slot,slotAcquisitionRevision:1})),
    beforeNewPixels:(slot,planned)=>{checks.push([slot,planned]);}},{
    probeNewPixels:async s=>s.slot!==0,
    resolveSlot:async r=>{if(r.slot===0){reads.push(0);}else{r.beforeNewPixels(r.slot);posts.push(r.slot);}return {id:'fake'+r.slot};},
  });
  assert.deepEqual(checks,[[2,[2]]]);assert.deepEqual(reads,[0]);assert.deepEqual(posts,[2]);assert.equal(output.length,2);
});

const blocked={code:'IMAGE_GENERATION_CONTENT_BLOCKED',reason:'content_policy_blocked',providerCode:'1301',status:400,retryable:false};
const sha=value=>createHash('sha256').update(value).digest('hex');
const refuseResponse=()=>new Response(JSON.stringify({error:{code:'1301',message:'private-provider-message-ignored'}}),{status:400});
const fakeAuth={apiKey:'offline-auth-only',cooldown:{ready:async()=>{},defer:()=>assert.fail('a content decision is not a rate limit')}};

test('1301 在真实单通道排队内封存：三镜头都已排队，仅一次 POST 与一次扣账；新实例、改词和修订均不重发',async()=>{
  const f=await fixture(),allQueued=Promise.withResolvers(),inputs=[0,1,2].map(slot=>({
    slot,prompt:'private-fixture-prompt-'+slot,assetCacheKey:f.input.cacheKey}));
  let admissions=0;const emitted=[];
  const requestImage=q=>{
    const pending=requestGeneratedImageUrl(q,{...fakeAuth,fetchRequest:async (_url,req)=>{
      emitted.push(JSON.parse(req.body).prompt);await allQueued.promise;return refuseResponse();
    }});
    if(++admissions===3)allQueued.resolve();
    return pending;
  };
  const batch=(specs,request,ledger=f.budget)=>{
    const generateAsset=f.make({requestImage:request,downloadImage:()=>assert.fail('no issued URL'),
      storeAsset:()=>assert.fail('no original to write')});
    const inflight=createProviderInflight();
    return withGenerationBudget(ledger,()=>generateCogViewImageSet({cacheKey:'unused',promptSpecs:specs},
      {resolveSlot:r=>resolvePromptSlot(r,{generateAsset,inflight})}));
  };
  await assert.rejects(batch(inputs,requestImage),blocked);
  assert.equal(admissions,3);assert.equal(emitted.length,1);assert.equal(f.budget.used.imageHttp,1);
  const slot=inputs.find(s=>s.prompt===emitted[0]).slot;
  const files=await readdir(f.dir);assert.equal(files.filter(n=>n.endsWith('.claim')).length,1);
  const witnesses=files.filter(n=>n.endsWith('.content-refused'));assert.equal(witnesses.length,1);
  const text=await readFile(path.join(f.dir,witnesses[0]),'utf8'),record=JSON.parse(text);
  assert.doesNotMatch(text,/private-fixture-prompt|private-provider-message|offline-auth-only|https?:\/\//u);
  assert.equal(record.slot,slot);assert.equal(record.promptHash,sha(emitted[0]));assert.equal(record.deadline,f.budget.startedAt+f.budget.limits.totalMs);
  assert.ok(files.includes(record.assetId+'.claim'));assert.equal(record.model,'cogview-3-flash');
  const {digest,...facts}=record;assert.equal(digest,sha(JSON.stringify(facts)));
  const noRequest=()=>assert.fail('reconnect must not reach CogView admission');
  // No in-process inflight promises or store instance are reused. Restore
  // the same fixed clock/allowance, not a fresh authorisation for the action.
  const restored=new GenerationBudget({now:()=>1000});restored.startedAt=f.budget.startedAt;
  restored.used={...f.budget.used};
  await assert.rejects(batch(inputs,noRequest,restored),{...blocked,slot});
  const rewrite=inputs.map(s=>({...s,prompt:s.prompt+'-rewritten',assetCacheKey:s.assetCacheKey.replace(/\|0$/u,'|1')}));
  await assert.rejects(batch(rewrite,noRequest,restored),{...blocked,slot});
  assert.equal(restored.used.imageHttp,1);assert.equal(emitted.length,1);
  // Never apply this refusal to a different operation on the same level.
  const another=issuedOriginalOwner({...f.input,cacheKey:f.input.cacheKey.replace('c'.repeat(64),'9'.repeat(64)),budget:f.budget});
  assert.equal(await createIssuedOriginalStore({directory:f.dir}).resume(another),null);
});

test('1301 后兄弟镜头已签发的原件仍可取回；损坏或调换的负回执不能变成新请求',async()=>{
  const f=await fixture();
  // Issue the first file, simulate a failed download, and preserve the receipt.
  await assert.rejects(f.go(f.make()),{code:'IMAGE_ORIGINAL_TRANSFER_PENDING'});
  const other={...f.input,slot:2,assetId:'f'.repeat(40),prompt:'offline refused shot'};
  await assert.rejects(f.go(f.make({requestImage:q=>requestGeneratedImageUrl(q,{...fakeAuth,
    fetchRequest:async()=>{f.counts.posts++;return refuseResponse();}})}),other),{...blocked,slot:2});
  const issuedFile=path.join(f.dir,f.input.assetId+'.issued'),before=await readFile(issuedFile);
  f.recover();await f.go(f.make({requestImage:()=>assert.fail('issued original must use only its initial receipt')}));
  assert.deepEqual(await readFile(issuedFile),before);
  assert.deepEqual(f.counts,{posts:2,gets:2,writes:1});assert.equal(f.budget.used.imageHttp,2);
  const file=(await readdir(f.dir)).find(n=>n.endsWith('.content-refused'));
  const p=path.join(f.dir,file),saved=await readFile(p);
  const corrupt=JSON.parse(saved);corrupt.promptHash='b'.repeat(64);
  await writeFile(p,JSON.stringify(corrupt));await assert.rejects(f.go(f.make(),other),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  await writeFile(p,saved);await writeFile(path.join(f.dir,other.assetId+'.claim'),'{');
  await assert.rejects(f.go(f.make(),other),{code:'IMAGE_ORIGINAL_TRANSFER_HOLD'});
  assert.equal(f.counts.posts,2);assert.equal(f.budget.used.imageHttp,2);
});
