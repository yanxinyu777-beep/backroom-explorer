// Public text metadata only. No API keys, cookies, image transfers, model
// calls or player files. The native locators stay in a private import ledger.
import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import path from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {fetch,ProxyAgent} from 'undici';
import {primarySourceArchive} from '../server/primary-source-archive.js';
import {indexedArticlePhotos} from '../server/images/indexed-photo-credit.js';
import {parsePublisher} from '../server/images/cited-photo-publisher.js';
const root=fileURLToPath(new URL('../',import.meta.url));
export const caseName='indexed-source-photographs-20261122';
export const privateDir=path.join(root,'.cache',caseName), publicDir=path.join(root,'artifacts/source-validation',caseName);
// The first importer named private snapshots with the retrieval revision.
// Read its actual receipt, not a guessed file or a second metadata request;
// the current parser MUST still bind the publisher's work ID to the article.
export async function sealedPublisherResponse(ref,slug){
  const ledger=JSON.parse(await readFile(path.join(privateDir,'metadata.json')));
  const rows=ledger.rows.filter(r=>r.slug===slug&&r.ordinal===ref.ordinal);
  need(rows.length===1&&/^[a-f0-9]{64}$/u.test(rows[0].refId),'CAPTURE_BINDING_MISSING');
  const bytes=await readFile(path.join(privateDir,rows[0].refId+'.metadata.gz'));
  return {bytes,page:JSON.parse(gunzipSync(bytes,{maxOutputLength:2000000}))};
}
const hosts=new Set(['commons.wikimedia.org','www.flickr.com','unsplash.com']);
const safeError=e=>/^[A-Z][A-Z0-9_]{2,70}$/u.test(e?.message??'')?e.message:'METADATA_UNCONFIRMED';
function need(condition,tag){if(!condition)throw Error(tag);}
function https(v){const u=new URL(v);need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash,'NONPUBLIC_URL');return u;}
async function run(){
  const args=process.argv.slice(2);need(args.every(s=>['--metadata','--existing-proxy','--reparse'].includes(s)),'INVALID_ARGS');
  const levels=await Promise.all(['level-c-1888','level-414'].map(k=>primarySourceArchive.get(k)));
  const refs=levels.flatMap(l=>indexedArticlePhotos(l).map(r=>({...r,slug:l.slug})));
  assert.deepEqual(levels.map(l=>indexedArticlePhotos(l).length),[6,4]);
  const localMeta=path.join(privateDir,'metadata.json');
  if(args.includes('--reparse')){
    const rows=[];
    for(const ref of refs){
      try{const {page}=await sealedPublisherResponse(ref,ref.slug);
        rows.push({slug:ref.slug,ordinal:ref.ordinal,refId:ref.refId,...parsePublisher(ref,page.body,page.url)});
      }catch(e){rows.push({slug:ref.slug,ordinal:ref.ordinal,refId:ref.refId,hold:safeError(e)});}
    }
    // Reparse without touching the original responses or the original verdict.
    console.log(JSON.stringify(rows.map(({nativeUrl,...record})=>record),null,2));return;
  }
  if(!args.includes('--metadata')){console.log(JSON.stringify({levels:levels.length,wholePhotoReferences:refs.length,imageRequests:0}));return;}
  try{const existing=JSON.parse(await readFile(localMeta));console.log(JSON.stringify({closed:true,records:existing.rows.length,sourceHttp:0}));return;}
  catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(privateDir,{recursive:true});await mkdir(publicDir,{recursive:true});
  await writeFile(path.join(privateDir,'metadata.once'),JSON.stringify({at:new Date().toISOString(),maxRequests:16}),{flag:'wx'});
  const dispatcher=args.includes('--existing-proxy')?new ProxyAgent('http://127.0.0.1:7897'):null;
  let http=0,bytes=0;
  const get=async raw=>{
    let u=https(raw);
    for(let redirect=0;redirect<=1;redirect++){
      need(hosts.has(u.hostname)&&http<16,'METADATA_BOUND');http++;
      const r=await fetch(u,{dispatcher:dispatcher??undefined,redirect:'manual',signal:AbortSignal.timeout(14000),
        headers:{accept:'text/html,application/json'}});
      if(r.status>=300&&r.status<400){await r.body?.cancel();const n=https(new URL(r.headers.get('location'),u).href);
        need(n.origin===u.origin && !n.search && redirect===0,'METADATA_REDIRECT_HOLD');u=n;continue;}
      if(r.status!==200||!/^(text\/html|application\/json)/iu.test(r.headers.get('content-type')??'')){
        await r.body?.cancel();throw Error('METADATA_HTTP_'+r.status);}
      const chunks=[];let count=0;for await(const part of r.body){count+=part.length;bytes+=part.length;
        need(count<=1600000&&bytes<=12000000,'METADATA_BYTE_LIMIT');chunks.push(part);}
      return {body:Buffer.concat(chunks).toString('utf8'),url:u.href};
    }throw Error('METADATA_REDIRECT_HOLD');
  };
  const rows=[];
  try{
    const commons=refs.filter(r=>r.provider==='commons');
    const api=new URL('https://commons.wikimedia.org/w/api.php');
    api.search=new URLSearchParams({action:'query',format:'json',prop:'imageinfo',pageids:commons.map(r=>r.id).join('|'),
      iiprop:'url|size|sha1|extmetadata',iiextmetadatafilter:'Artist|LicenseShortName|LicenseUrl'});
    let meta;try{meta=await get(api);}catch{ /* unavailable is not evidence */ }
    for(const ref of refs){
      try{const page=ref.provider==='commons'?meta:await get(ref.workPage);need(page,'METADATA_UNAVAILABLE');
        // In case a publisher's markup changes, reproduce its exact uncredentialed
        // public response offline. HTML is private inspection evidence, not served.
        await writeFile(path.join(privateDir,ref.refId+'.metadata.gz'),gzipSync(JSON.stringify(page)),{flag:'wx',mode:0o600});
        rows.push({slug:ref.slug,ordinal:ref.ordinal,refId:ref.refId,...parsePublisher(ref,page.body,page.url)});
      }catch(e){rows.push({slug:ref.slug,ordinal:ref.ordinal,refId:ref.refId,hold:safeError(e)});}
    }
  }finally{await dispatcher?.close();}
  await writeFile(localMeta,JSON.stringify({rows,http,bytes}),{flag:'wx',mode:0o600});
  const report={checkedAt:new Date().toISOString(),metadataRequests:http,metadataBytes:bytes,imageRequests:0,modelRequests:0,
    rows:rows.map(({nativeUrl,...publicRow})=>publicRow)};
  await writeFile(path.join(publicDir,'metadata.json'),JSON.stringify(report,null,2),{flag:'wx'});
  console.log(JSON.stringify({http,rows:rows.map(r=>[r.slug,r.ordinal,r.hold??r.publisher.width+'x'+r.publisher.height])}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await run();
