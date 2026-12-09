import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import sharp from 'sharp';
import {LORE_SOURCE_VERSION} from '../lore-source.js';
import {primarySourceArchive,primarySourceContentHash} from '../primary-source-archive.js';
import {createSourceOriginalAssetStore} from '../source-original-assets.js';
import {readSourceImageCredit} from '../../src/image-credit.js';
import {indexedArticlePhotos,validateCitedOriginal,INDEXED_PHOTO_VERSION} from './indexed-photo-credit.js';
import {parsePublisher} from './cited-photo-publisher.js';
import {comparePhotoFrames} from './cited-photo-frame-match.js';
import {photoTransferWitnessKey,createCitedWitnessReader} from './cited-photo-witness.js';
import {createSourceSceneCandidateAdapter} from './source-scene-candidates.js';
const hash=(b,algo='sha256')=>createHash(algo).update(b).digest('hex');
test('credit index is interpreted as an article citation, not a filename, component licence or array position guess',async()=>{
  const a=await primarySourceArchive.get('level-c-1888'),b=await primarySourceArchive.get('level-414');
  const ar=indexedArticlePhotos(a),br=indexedArticlePhotos(b);
  assert.deepEqual(ar.map(r=>r.ordinal),[1,2,3,4,5,6]);assert.match(a.loreSource.images[0].url,/1888-3$/u);
  assert.equal(ar[0].id,'152798855');assert.deepEqual(br.map(r=>r.ordinal),[1,2,3,4]);
  assert.ok(!br.some(r=>/DeepMind|NightCafe/u.test(r.creator)));
  const sibling=structuredClone(b);sibling.loreSource.links.push({text:'Image 2',url:'https://unsplash.com/photos/abcdefghijk'});
  assert.ok(!indexedArticlePhotos(sibling).some(r=>r.ordinal===2));assert.deepEqual(indexedArticlePhotos({...b,url:a.url}),[]);
  const transport=structuredClone(b);transport.loreSource.transport={fetchedAt:2345678};
  assert.deepEqual(indexedArticlePhotos(transport),br);
});
test('only actual native bytes, matching article pixels, two independent GET receipts and the publisher record make a candidate',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'backroom-cited-photo-test-'));
  t.after(async()=>{assert.equal(path.dirname(dir),path.resolve(tmpdir()));assert.match(path.basename(dir),/^backroom-cited-photo-test-/u);
    await rm(dir,{recursive:true});});
  const slug='level-777',url='https://backrooms-wiki-cn.wikidot.com/'+slug;
  const work='https://commons.wikimedia.org/w/index.php?curid=101',frameUrl='https://backrooms-wiki-cn.wdfiles.com/local--files/level-777/room.jpg';
  const source={version:LORE_SOURCE_VERSION,url,truncated:false,entries:[
    {section:['著作信息'],text:'图源信息（按照文中出现顺序排列）：'},{section:['著作信息'],text:'图片一：'+work+' 符合CC-BY-SA-2.0。'}],
    images:[{url:frameUrl,caption:'样本室内'}],links:[{text:work,url:work}],license:''};
  const level={slug,label:'Level 777',url,loreSource:source,gallery:[],summary:[],blocks:[]},[ref]=indexedArticlePhotos(level);
  assert.ok(ref);
  const size=1024,raw=Buffer.alloc(size*size*3);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){const at=(y*size+x)*3;raw[at]=Math.round(120+95*Math.sin((x+y)/31));
    raw[at+1]=(Math.floor(x/32)*7+Math.floor(y/37)*19)%256;raw[at+2]=Math.round(120+83*Math.cos((x-2*y)/53));}
  const native=await sharp(raw,{raw:{width:size,height:size,channels:3}}).jpeg({quality:93}).toBuffer();
  const frame=await sharp(native).resize(400,400).jpeg({quality:88}).toBuffer(),metrics=await comparePhotoFrames(native,frame);
  assert.equal(metrics.fullFrameMatch,true);assert.equal((await comparePhotoFrames(native,await sharp(frame).flop().toBuffer())).fullFrameMatch,false);
  const pix=hash(native),fhash=hash(frame),rawUrl='https://upload.wikimedia.org/wikipedia/commons/9/9a/Room.jpg';
  const canonicalPage='https://commons.wikimedia.org/wiki/File:Room.jpg',sha1=hash(native,'sha1');
  const doc={query:{pages:{101:{ns:6,pageid:101,title:'File:Room.jpg',imageinfo:[{url:rawUrl,descriptionurl:canonicalPage,
    size:native.length,width:size,height:size,sha1,extmetadata:{Artist:{value:'Photo Author'},LicenseShortName:{value:'CC BY-SA 2.0'},
      LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/2.0/'}}}]}}}};
  const body=JSON.stringify(doc),request='https://commons.wikimedia.org/w/api.php',publisher=parsePublisher(ref,body,request).publisher;
  const pack={refId:ref.refId,publisher,asset:{hash:pix,bytes:native.length,width:size,height:size,orientation:1,sha1,format:'jpeg'},
    articleImage:{...metrics,url:frameUrl,caption:'样本室内',hash:fhash,reviewedAsScene:true}};
  const record={...pack,digest:hash(JSON.stringify(pack))};
  assert.ok(validateCitedOriginal(record,ref,level));const wrong=structuredClone(record);wrong.asset.hash='a'.repeat(64);
  assert.equal(validateCitedOriginal(wrong,ref,level),false);
  doc.query.pages[101].imageinfo[0].descriptionurl='https://commons.wikimedia.org/wiki/File:Other.jpg';
  assert.throws(()=>parsePublisher(ref,JSON.stringify(doc),request),/TITLE_MISMATCH/u);
  const wdir=path.join(dir,'witness');await mkdir(wdir);
  await writeFile(path.join(wdir,publisher.metadataDigest+'.metadata.gz'),gzipSync(JSON.stringify({body,url:request})));
  await writeFile(path.join(wdir,fhash+'.frame'),frame);
  const receipts=await Promise.all([['publisher',rawUrl,pix,native.length],['article',frameUrl,fhash,frame.length]].map(async([role,locator,assetHash,bytes])=>{
    const locatorDigest=hash(locator),key=photoTransferWitnessKey(role,locatorDigest,assetHash),f=path.join(wdir,key+'.receipt.json');
    await writeFile(f,JSON.stringify({version:'photo-source-get-v1',role,locatorDigest,assetHash,bytes,status:200}));return f;
  }));
  const catalog={version:INDEXED_PHOTO_VERSION,level:slug,sourcePage:url,canon:'wikidot',sourceId:'wikidot-cn',
    primarySourceHash:primarySourceContentHash(level),works:[record]};
  const store=createSourceOriginalAssetStore({assetDirectory:path.join(dir,'raw')});await store.store(native);
  const sourceAdapter=createSourceSceneCandidateAdapter({metadataCacheDirectory:path.join(dir,'metadata'),sourceCacheDirectory:path.join(dir,'cache'),
    originalAssetStore:store,verifyCitedWitness:createCitedWitnessReader(wdir),readCredits:async()=>[catalog]});
  const prepared=await sourceAdapter.prepare(level);assert.equal(prepared.candidates.length,1);const [image]=prepared.candidates;
  assert.equal(image.url,'/api/images/source/'+pix);assert.equal(image.qualityVerified,false);assert.equal(image.semanticReviewRequired,true);
  assert.equal(readSourceImageCredit(image).workPage,canonicalPage);assert.equal(image.credit.sourcePage,url);
  assert.deepEqual((await prepared.loadAsset(image)).buffer,native);assert.ok(prepared.heldIdentities.includes(frameUrl));
  assert.equal((await sourceAdapter.prepare(level,{excludeIdentities:[image.url]})).candidates.length,0);
  const updated=structuredClone(level);updated.loreSource.images[0].caption='另一区';assert.equal((await sourceAdapter.prepare(updated)).candidates.length,0);
  catalog.works.push(record);assert.equal((await sourceAdapter.prepare(level)).candidates.length,0);catalog.works.pop();
  const correct=await readFile(receipts[1]);await writeFile(receipts[1],JSON.stringify({status:200}));
  assert.equal((await sourceAdapter.prepare(level)).candidates.length,0);await writeFile(receipts[1],correct);
  await writeFile(path.join(wdir,fhash+'.frame'),Buffer.from('different'));
  assert.equal((await sourceAdapter.prepare(level)).candidates.length,0);
});
