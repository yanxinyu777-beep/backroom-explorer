import {createHash} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import {parsePublisher} from './cited-photo-publisher.js';
import {comparePhotoFrames} from './cited-photo-frame-match.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
export const citedWitnessDirectory=fileURLToPath(new URL('../../.cache/cited-photo-witnesses-v1/',import.meta.url));
export const photoTransferWitnessKey=(role,locatorDigest,assetHash)=>sha(JSON.stringify([role,locatorDigest,assetHash]));
export function createCitedWitnessReader(directory=citedWitnessDirectory){
  async function bounded(hash,suffix,maxBytes){
    if(!/^[a-f0-9]{64}$/u.test(hash))throw Error('WITNESS_ADDRESS_INVALID');
    const p=path.join(directory,hash+suffix),info=await stat(p);
    if(!info.isFile()||info.size<=0||info.size>maxBytes)throw Error('WITNESS_SIZE_INVALID');
    const bytes=await readFile(p);if(bytes.length!==info.size)throw Error('WITNESS_CHANGED');return bytes;
  }
  return async (record,ref,native,signal)=>{
    signal?.throwIfAborted();
    try{
      const pub=record.publisher,article=record.articleImage;
      const receipt=async(role,loc,img)=>{
        const item=JSON.parse(await bounded(photoTransferWitnessKey(role,loc,img),'.receipt.json',2048));
        return item.version==='photo-source-get-v1' && item.role===role && item.locatorDigest===loc && item.assetHash===img
          && item.status===200 && Number.isSafeInteger(item.bytes) && item.bytes>0 ? item.bytes : 0;
      };
      const [meta,frame,nativeBytes,frameBytes]=await Promise.all([bounded(pub.metadataDigest,'.metadata.gz',2*1024*1024),
        bounded(article.hash,'.frame',5*1024*1024),receipt('publisher',pub.nativeLocatorDigest,record.asset.hash),receipt('article',sha(article.url),article.hash)]);
      signal?.throwIfAborted();
      const response=JSON.parse(gunzipSync(meta,{maxOutputLength:2000000}));
      if(typeof response.body!=='string'||sha(response.body)!==pub.metadataDigest||sha(frame)!==article.hash||
        nativeBytes!==record.asset.bytes||frameBytes!==frame.length)return false;
      const page=new URL(response.url);if(page.protocol!=='https:'||page.username||page.password||page.port||page.hash||
        page.hostname!==({commons:'commons.wikimedia.org',flickr:'www.flickr.com',unsplash:'unsplash.com'})[ref.provider])return false;
      const actual=parsePublisher(ref,response.body,response.url).publisher;
      if(!isDeepStrictEqual(pub,actual)||!Buffer.isBuffer(native.buffer)||sha(native.buffer)!==record.asset.hash||
        native.buffer.length!==record.asset.bytes || native.width!==record.asset.width||native.height!==record.asset.height
        || createHash('sha1').update(native.buffer).digest('hex')!==record.asset.sha1)return false;
      const check=await comparePhotoFrames(native.buffer,frame);
      return check.fullFrameMatch && ['correlation','weakestQuadrant','aspectDifference'].every(k=>Math.abs(check[k]-article[k])<=.002);
    }catch{signal?.throwIfAborted();return false;}
  };
}
