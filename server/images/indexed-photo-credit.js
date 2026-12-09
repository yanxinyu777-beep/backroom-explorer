// Only original photographs expressly cited by the selected article. These
// declarations do not license wiki edits, silhouettes, composite elements,
// icons, maps, or a different image with a similar title/filename.
import { createHash } from 'node:crypto';
import { primarySourceContentHash } from '../primary-source-archive.js';
const sha=input=>createHash('sha256').update(input).digest('hex');
export const INDEXED_PHOTO_VERSION='cited-photograph-original-v1';
const hex=s=>/^[a-f0-9]{64}$/u.test(s??'');
const text=s=>typeof s==='string' && s.trim().length>0 && s.length<=240;
const same=(a,b)=>String(a).normalize('NFC').trim()===String(b).normalize('NFC').trim();
const number=s=>/^\d{1,2}$/u.test(s)?Number(s):['零','一','二','三','四','五','六','七','八','九','十'].indexOf(s);
export function citedPhotoWork(raw) {
  let u;try{u=new URL(raw);}catch{return null;}
  if(u.protocol!=='https:' || u.username||u.password||u.port||u.hash)return null;
  const p=u.pathname;
  if(u.hostname==='commons.wikimedia.org' && p==='/w/index.php' && /^\?curid=[1-9][0-9]{0,10}$/u.test(u.search))
    return {provider:'commons',id:u.searchParams.get('curid'),workPage:u.href};
  if(u.search)return null;
  let m;
  if(u.hostname==='www.flickr.com' && (m=/^\/photos\/(\d+@N\d{2})\/(\d+)\/?$/u.exec(p)))
    return {provider:'flickr',id:m[2],account:m[1],workPage:'https://www.flickr.com/photos/'+m[1]+'/'+m[2]};
  if(u.hostname==='unsplash.com' && (m=/^\/photos\/([\w-]{11})$/u.exec(p)))return {provider:'unsplash',id:m[1],workPage:u.href};
  return null;
}
export function indexedArticlePhotos(level) {
  const s=level?.loreSource;
  if(!s || s.truncated!==false && s.truncated!==undefined || !/^https:\/\/backrooms-wiki-cn\.wikidot\.com\/level-[a-z0-9-]+$/u.test(level.url??'')
    || s.url!==level.url || level.url.split('/').at(-1)!==level.slug || !Array.isArray(s.entries)||!Array.isArray(s.links))return [];
  const ordered=s.entries.some(e=>/图源信息[（(]按照文中出现顺序排列[）)]/u.test(e.text));
  // Publication time, mirror and response headers are not changes to the
  // actual article. Any change to its text, links or pictures is different.
  let revision;try{revision=primarySourceContentHash(level);}catch{return [];}
  const found=[];
  s.entries.forEach((e,i)=>{
    let m,n,source,license,creator='';
    if(ordered && (m=/^图片([一二三四五六七八九十]|\d{1,2})[：:]\s*(https:\/\/\S+)\s+符合(CC-BY(?:-SA)?-(?:2\.0|3\.0|4\.0))[。.]?$/u.exec(e.text))) {
      n=number(m[1]);license=m[3];const links=s.links.filter(l=>l.url===m[2] && l.text===m[2]);
      if(links.length!==1)return;source=citedPhotoWork(m[2]);if(!source||source.provider==='unsplash')return;
    } else if((m=/^Image ([1-9]\d?) 由Unsplash上的 (.{1,100}?) 发表，经 Unsplash License 授权[。.]?$/u.exec(e.text))) {
      n=Number(m[1]);license='Unsplash License';creator=m[2];
      const links=s.links.filter(l=>l.text==='Image '+n);
      if(links.length!==1)return;source=citedPhotoWork(links[0].url);if(source?.provider!=='unsplash')return;
    }else return;
    const row={...source,ordinal:n,entryIndex:i,entryDigest:sha(e.text),license,creator,ordered};
    found.push({...row,refId:sha(JSON.stringify([level.slug,level.url,s.version,revision,row]))});
  });
  return found.filter(r=>r.ordinal>0 && found.filter(x=>x.ordinal===r.ordinal || x.workPage===r.workPage).length===1);
}
export function citedLicenseUrl(license) {
  if(license==='Unsplash License')return 'https://unsplash.com/license';
  const m=/^CC-BY(-SA)?-(2\.0|3\.0|4\.0)$/u.exec(license||'');
  return m?'https://creativecommons.org/licenses/by'+(m[1]?'-sa':'')+'/'+m[2]+'/':'';
}
export function validPublisherWorkUrl(ref, url,accountAlias='') {
  let u;try{u=new URL(url);}catch{return false;}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)return false;
  if(ref.provider==='unsplash')return u.hostname==='unsplash.com' && /^\/photos\/[a-z0-9_-]+$/iu.test(u.pathname) &&
    (u.pathname==='/photos/'+ref.id || u.pathname.endsWith('-'+ref.id));
  if(ref.provider==='flickr')return citedPhotoWork(u.href)?.workPage===ref.workPage || u.hostname==='www.flickr.com'
    && /^[\w-]{1,100}$/u.test(accountAlias) && u.pathname==='/photos/'+accountAlias+'/'+ref.id;
  return ref.provider==='commons' && u.hostname==='commons.wikimedia.org' && u.pathname.startsWith('/wiki/File:');
}
export function validateCitedOriginal(record,ref,level) {
  if(!record||!ref||record.refId!==ref.refId)return false;
  const {digest,...payload}=record,m=payload.publisher,a=payload.asset,b=payload.articleImage;
  if(sha(JSON.stringify(payload))!==digest || !m || !a || !b || !hex(m.metadataDigest) || !hex(m.nativeLocatorDigest)
    || !hex(a.hash)|| !Number.isSafeInteger(a.bytes)||a.bytes<=0||a.bytes>10*1024*1024
    || !Number.isSafeInteger(a.width)||!Number.isSafeInteger(a.height)||a.width<1024||a.height<932||a.width*a.height>40000000
    || !Number.isInteger(a.orientation)||a.orientation<1||a.orientation>8
    || !(m.width===a.width && m.height===a.height || a.orientation>=5 && m.width===a.height && m.height===a.width)
    || m.width<1024||m.height<932||m.workPage!==ref.workPage||m.id!==ref.id||m.provider!==ref.provider
    || !validPublisherWorkUrl(ref,m.canonicalPage,m.accountAlias)||!text(m.creator)||!text(m.title)||m.license!==ref.license
    || !citedLicenseUrl(ref.license)||m.licenseUrl!==citedLicenseUrl(ref.license)||ref.creator && !same(m.creator,ref.creator)
    || !hex(b.hash)||!Array.isArray(level.loreSource.images)||!level.loreSource.images.some(i=>i.url===b.url)
    || ref.ordered && level.loreSource.images[ref.ordinal-1]?.url!==b.url
    || b.caption!==level.loreSource.images.find(i=>i.url===b.url)?.caption || b.fullFrameMatch!==true || b.reviewedAsScene!==true
    || !Number.isFinite(b.correlation)||b.correlation<.94||b.correlation>1.000001
    || !Number.isFinite(b.aspectDifference)||b.aspectDifference<0||b.aspectDifference>.035
    || !Number.isFinite(b.weakestQuadrant)||b.weakestQuadrant<.80||b.weakestQuadrant>1.000001||b.leftRightFlipped!==false)return false;
  if(ref.provider==='commons' && (!/^[a-f0-9]{40}$/u.test(m.originalSha1??'')||m.originalSha1!==a.sha1))return false;
  return true;
}
