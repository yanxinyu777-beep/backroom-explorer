// Separate manual intake from retrieval. Even a perfect full-frame comparison
// is not a judgement that a source contains a suitable photograph. Publication
// here means a locally reviewable candidate only, never a scene approval.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,link,unlink} from 'node:fs/promises';
import {primarySourceArchive,primarySourceContentHash} from '../server/primary-source-archive.js';
import {createSourceOriginalAssetStore} from '../server/source-original-assets.js';
import {indexedArticlePhotos,INDEXED_PHOTO_VERSION,validateCitedOriginal} from '../server/images/indexed-photo-credit.js';
import {createCitedWitnessReader,citedWitnessDirectory,photoTransferWitnessKey} from '../server/images/cited-photo-witness.js';
import {parsePublisher} from '../server/images/cited-photo-publisher.js';
import {comparePhotoFrames} from '../server/images/cited-photo-frame-match.js';
import {createSourceSceneCandidateAdapter,readRetainedImageCredits} from '../server/images/source-scene-candidates.js';
import {privateDir,publicDir,sealedPublisherResponse} from './inspect-cited-photo-metadata.js';
const root=fileURLToPath(new URL('../',import.meta.url)),dir=path.join(publicDir,'originals'),sha=b=>createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2);assert.ok(!args.length || args.length===1 && args[0]==='--publish');
let decisions;try{decisions=JSON.parse(await readFile(path.join(dir,'manual-decisions.json')));}catch(e){
  if(e.code!=='ENOENT')throw e;console.log(JSON.stringify({reviewed:0,published:0,reason:'no-manual-source-decisions',network:0}));process.exit(0);}
const text=b=>Buffer.isBuffer(b)?b:Buffer.from(b);
async function immutable(file,data){
  const value=text(data);try{assert.deepEqual(await readFile(file),value,'material under this key already differs');return;}
  catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(path.dirname(file),{recursive:true});const tmp=file+'.tmp-'+randomUUID();
  try{await writeFile(tmp,value,{flag:'wx',mode:0o600,flush:true});
    try{await link(tmp,file);}catch(e){if(e.code!=='EEXIST')throw e;assert.deepEqual(await readFile(file),value);}
  }finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
const buffer=await readFile(path.join(dir,'comparison.json')),comparison=JSON.parse(buffer);
assert.equal(decisions.comparisonSha256,sha(buffer));assert.ok(Array.isArray(decisions.rows)&&decisions.rows.length<=4);
const plan=JSON.parse(await readFile(path.join(dir,'once.json'))),run=JSON.parse(await readFile(path.join(dir,'transfer.json')));
assert.equal(sha(JSON.stringify(plan.publicPlan)),run.planHash);assert.equal(plan.planHash,run.planHash);assert.ok(run.protectedFilesUnchanged);
const keys=new Set();
for(const d of decisions.rows){
  const key=d.slug+'|'+d.ordinal;
  assert.ok(!keys.has(key)&&comparison.some(r=>r.slug===d.slug&&r.ordinal===d.ordinal));keys.add(key);
  assert.ok(['hold','admit-source-candidate'].includes(d.decision)&&typeof d.reason==='string'&&d.reason.trim());
}
const approved=decisions.rows.filter(d=>d.decision==='admit-source-candidate');assert.equal(new Set(approved.map(r=>r.nativeHash)).size,approved.length);
const blobs=new Map(), docs=new Map(),store=createSourceOriginalAssetStore(),readWitness=createCitedWitnessReader();
for(const d of approved){
  assert.equal(d.fullOriginalViewed,true);assert.equal(d.articleFrameViewed,true);
  const row=comparison.find(r=>r.slug===d.slug&&r.ordinal===d.ordinal);assert.ok(row?.qualifiedForHumanCheck && row.asset.hash===d.nativeHash);
  const matches=row.alternatives.filter(a=>a.fullFrameMatch);assert.equal(matches.length,1);const b=matches[0];assert.equal(b.hash,d.articleHash);
  const level=await primarySourceArchive.get(d.slug),ref=indexedArticlePhotos(level).find(r=>r.refId===row.refId);
  const evidence=await sealedPublisherResponse(ref,d.slug), {publisher}=parsePublisher(ref,evidence.page.body,evidence.page.url);
  assert.deepEqual(publisher,row.publisher);
  const native=await readFile(path.join(privateDir,'raw',row.nativeId+'.img')), article=await readFile(path.join(privateDir,'raw',b.id+'.img'));
  assert.equal(sha(native),d.nativeHash);assert.equal(sha(article),d.articleHash);
  const match=await comparePhotoFrames(native,article);assert.ok(match.fullFrameMatch);
  const record={refId:ref.refId,publisher,asset:row.asset,articleImage:{...match,url:b.url,hash:b.hash,caption:b.caption,reviewedAsScene:true}};
  record.digest=sha(JSON.stringify(record));
  assert.ok(validateCitedOriginal(record,ref,level));blobs.set(record.digest,native);
  let doc=docs.get(d.slug);if(!doc){doc={version:INDEXED_PHOTO_VERSION,sourceId:'wikidot-cn',canon:'wikidot',level:d.slug,
    sourcePage:level.url,primarySourceHash:primarySourceContentHash(level),works:[]};docs.set(d.slug,doc);}
  doc.works.push(record);
  if(!args.length)continue;
  await immutable(path.join(citedWitnessDirectory,publisher.metadataDigest+'.metadata.gz'),evidence.bytes);
  await immutable(path.join(citedWitnessDirectory,b.hash+'.frame'),article);
  for(const [id,role,loc,bytes] of [[row.nativeId,'publisher',publisher.nativeLocatorDigest,native],[b.id,'article',sha(b.url),article]]){
    const receipt=run.items.find(i=>i.id===id);assert.equal(receipt?.status,200);assert.equal(receipt.hash,sha(bytes));assert.equal(receipt.bytes,bytes.length);
    assert.ok(plan.publicPlan.some(p=>p.id===id&&p.slug===d.slug&&p.role===role&&p.locatorDigest===loc));
    const key=photoTransferWitnessKey(role,loc,receipt.hash);
    await immutable(path.join(citedWitnessDirectory,key+'.receipt.json'),JSON.stringify({version:'photo-source-get-v1',role,
      locatorDigest:loc,assetHash:receipt.hash,bytes:receipt.bytes,status:200}));
  }
  const saved=await store.store(native,{assetHash:d.nativeHash});assert.equal(saved.bytes,native.length);
  assert.ok(await readWitness(record,ref,await store.read(d.nativeHash)));
}
if(args.length){
  const destination=path.join(root,'data/source-image-credits-v1'),legacy=await readRetainedImageCredits();
  for(const [slug,doc]of docs){
    const level=await primarySourceArchive.get(slug);
    const adapter=createSourceSceneCandidateAdapter({readCredits:async()=>[...legacy.filter(v=>v?.version!==INDEXED_PHOTO_VERSION||v.level!==slug),doc]});
    const test=await adapter.prepare(level);
    for(const row of doc.works){const c=test.candidates.find(i=>i.sourceCandidateId===row.digest);
      assert.ok(c&&!c.qualityVerified&&c.semanticReviewRequired);assert.deepEqual((await test.loadAsset(c)).buffer,blobs.get(row.digest));}
    // The gallery becomes visible only after the entire candidate path works.
    await immutable(path.join(destination,slug+'-indexed-image-credit-v1.json'),JSON.stringify(doc,null,2)+'\n');
  }
}
console.log(JSON.stringify({reviewed:decisions.rows.length,held:decisions.rows.length-approved.length,admitted:approved.length,
  published:args.length?approved.length:0,levels:[...docs.keys()],modelHttp:0,sourceHttp:0,approvedGameTurns:0}));
