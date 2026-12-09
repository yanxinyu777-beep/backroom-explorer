// One bounded, opt-in source import. The default projection and --replay
// do not fetch. Prior source transfers and player ledgers are never reused.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,appendFile} from 'node:fs/promises';
import {fetch,ProxyAgent} from 'undici';
import sharp from 'sharp';
import {primarySourceArchive} from '../server/primary-source-archive.js';
import {indexedArticlePhotos} from '../server/images/indexed-photo-credit.js';
import {publicArchiveImageUrl} from '../server/images/source-asset-acquirer.js';
import {createSourceTransferBudget} from '../server/images/source-transfer-budget.js';
import {privateDir,publicDir,sealedPublisherResponse} from './inspect-cited-photo-metadata.js';
import {parsePublisher,validateNativeLocator} from '../server/images/cited-photo-publisher.js';
import {comparePhotoFrames} from '../server/images/cited-photo-frame-match.js';
import {readCitedSourceRaster} from './read-cited-source-raster.js';
const sha=b=>createHash('sha256').update(b).digest('hex'),MiB=1024*1024;
const args=process.argv.slice(2);
assert.ok(args.every(s=>['--download-approved','--existing-proxy','--replay'].includes(s)));
assert.ok(!args.includes('--download-approved')||!args.includes('--replay'));
const group=await Promise.all(['level-c-1888','level-414'].map(async slug=>{
  const level=await primarySourceArchive.get(slug),refs=indexedArticlePhotos(level);return {slug,level,refs};
}));
const plan=[],works=[];
const put=(role,slug,url)=>{
  const id=sha(role+'|'+slug+'|'+url);
  if(!plan.some(v=>v.id===id))plan.push({id,role,slug,url});
  return id;
};
for(const {slug,level,refs} of group){
  // Only scientifically useful candidates from the recorded source audit,
  // never the people/low-resolution/ambiguous credit leads or other levels.
  const selected=slug==='level-c-1888'?[1,3]:[2,4];
  for(const n of selected){
    const ref=refs.find(r=>r.ordinal===n);assert.ok(ref);
    const {page:response}=await sealedPublisherResponse(ref,slug);
    const {nativeUrl,publisher}=parsePublisher(ref,response.body,response.url);
    assert.ok(validateNativeLocator(ref,nativeUrl));assert.equal(publisher.nativeLocatorDigest,sha(nativeUrl));
    assert.ok(publisher.width>=1024&&publisher.height>=932);
    const nativeId=put('publisher',slug,nativeUrl);
    const pictures=ref.ordered?[level.loreSource.images[n-1]]:
      level.loreSource.images.filter(im=>/\/(?:NEWimg[23]|lvlimg_4_s\.jpg)$/u.test(im.url));
    assert.ok(pictures.length);const article=pictures.map(im=>{
      assert.equal(publicArchiveImageUrl(im.url),im.url);const id=put('article',slug,im.url);return {id,url:im.url,caption:im.caption};
    });
    works.push({slug,ref,publisher,nativeId,article});
  }
}
assert.deepEqual(works.map(w=>w.ref.ordinal),[1,3,2,4]);assert.equal(plan.length,9);
const limits={maxRequests:12,maxBytes:30*MiB,maxResponseBytes:5*MiB};
const directory=path.join(publicDir,'originals'),rawDirectory=path.join(privateDir,'raw');
const summary=()=>({works:works.length,plannedGET:plan.length,limits,modelRequests:0});
const publicPlan=plan.map(p=>({id:p.id,role:p.role,slug:p.slug,host:new URL(p.url).hostname,locatorDigest:sha(p.url)}));
const planHash=sha(JSON.stringify(publicPlan));
async function verify(run) {
  assert.equal(run.planHash,planHash);
  const data=new Map();
  for(const row of run.items.filter(r=>r.hash)){
    assert.ok(plan.some(p=>p.id===row.id));const buf=await readFile(path.join(rawDirectory,row.id+'.img'));
    assert.equal(sha(buf),row.hash);data.set(row.id,buf);
  }
  const checked=[];
  for(const w of works) {
    const b=data.get(w.nativeId);if(!b){checked.push({slug:w.slug,ordinal:w.ref.ordinal,hold:'publisher-original-unavailable'});continue;}
    let info;try{info=await sharp(b,{failOn:'error',limitInputPixels:40_000_000}).metadata();}catch{checked.push({slug:w.slug,ordinal:w.ref.ordinal,hold:'undecodable-original'});continue;}
    const p=w.publisher,orientation=info.orientation??1;
    const sha1=createHash('sha1').update(b).digest('hex');
    const attached=p.width===info.width&&p.height===info.height||orientation>=5&&p.width===info.height&&p.height===info.width;
    if(!attached||info.width<1024||info.height<932||p.originalSha1 && (p.originalSha1!==sha1||p.declaredBytes!==b.length)
      || !['jpeg','png','webp','avif'].includes(info.format)) {
      checked.push({slug:w.slug,ordinal:w.ref.ordinal,hold:'native-metadata-or-pixels-differ'});continue;
    }
    const alternatives=[];
    for(const im of w.article){if(!data.has(im.id))continue;
      try{alternatives.push({...im,hash:sha(data.get(im.id)),...await comparePhotoFrames(b,data.get(im.id))});}
      catch{ /* Bad corroboration cannot license another file. */ }}
    const matches=alternatives.filter(s=>s.fullFrameMatch);
    checked.push({slug:w.slug,ordinal:w.ref.ordinal,nativeId:w.nativeId,refId:w.ref.refId,publisher:p,
      asset:{hash:sha(b),bytes:b.length,width:info.width,height:info.height,orientation,sha1,format:info.format},
      alternatives,qualifiedForHumanCheck:matches.length===1,approvedForDisplay:false});
  }
  return checked;
}
if(args.includes('--replay')){
  const run=JSON.parse(await readFile(path.join(directory,'transfer.json'),'utf8'));
  console.log(JSON.stringify(await verify(run),null,2));process.exit(0);
}
if(!args.includes('--download-approved')){console.log(JSON.stringify({...summary(),planHash,httpRequests:0,publicPlan}));process.exit(0);}
await mkdir(directory,{recursive:true});await mkdir(rawDirectory,{recursive:true,mode:0o700});
const once=path.join(directory,'once.json');
try{await writeFile(once,JSON.stringify({...summary(),planHash,publicPlan,startedAt:new Date().toISOString()}),{flag:'wx'});}
catch(e){if(e.code!=='EEXIST')throw e;console.log(JSON.stringify({closed:true,httpRequests:0}));process.exit(0);}
const hashes=async()=>Promise.all(['generation-ledger.json','story-memory.json'].map(async f=>sha(await readFile(new URL('../.cache/'+f,import.meta.url)))));
const before=await hashes(), items=[],dispatcher=args.includes('--existing-proxy')?new ProxyAgent('http://127.0.0.1:7897'):null;
const transport=createSourceTransferBudget({...limits,fetchImpl:(u,opts)=>fetch(u,{...opts,dispatcher:dispatcher??undefined})});
try{
  for(const p of plan){
    const prev=transport.snapshot();if(prev.requests>=limits.maxRequests||prev.receivedBytes+limits.maxResponseBytes>limits.maxBytes)break;
    // These full URLs came ONLY from sealed official public metadata or the
    // exact listed article images above; no arbitrary URL or redirects.
    await appendFile(path.join(directory,'requests.ndjson'),JSON.stringify({request:prev.requests+1,id:p.id,at:new Date().toISOString()})+'\n');
    try{
      const r=await transport.fetch(p.url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(20000),headers:{accept:'image/*'}});
      const result=await readCitedSourceRaster(r,limits.maxResponseBytes);
      if(result.hold){items.push({id:p.id,status:r.status,hold:result.hold});continue;}
      const b=result.buffer;await writeFile(path.join(rawDirectory,p.id+'.img'),b,{flag:'wx',mode:0o600});
      items.push({id:p.id,status:200,bytes:b.length,hash:sha(b),decodedType:result.type});
    }catch(e){items.push({id:p.id,hold:/^SOURCE_[A-Z0-9_]+$/u.test(e.code??'')?e.code:'source-transfer-not-complete'});}
  }
}finally{await dispatcher?.close();}
const run={...summary(),planHash,items,closedAt:new Date().toISOString(),transport:transport.snapshot(),protectedFilesUnchanged:JSON.stringify(before)===JSON.stringify(await hashes())};
await writeFile(path.join(directory,'transfer.json'),JSON.stringify(run,null,2),{flag:'wx'});
const checked=await verify(run);await writeFile(path.join(directory,'comparison.json'),JSON.stringify(checked,null,2),{flag:'wx'});
console.log(JSON.stringify({GET:run.transport.requests,bytes:run.transport.receivedBytes,objects:items.filter(i=>i.hash).length,
  matches:checked.map(s=>[s.slug,s.ordinal,s.qualifiedForHumanCheck??false,s.hold??null]),playerUnchanged:run.protectedFilesUnchanged}));
