import {createHash} from 'node:crypto';
import * as cheerio from 'cheerio';
import {citedLicenseUrl, validPublisherWorkUrl} from './indexed-photo-credit.js';
import {isOfficialCommonsOriginalUrl,isPublicCommonsOriginalTrackingQuery} from './source-host-policy.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
const plain=v=>String(v??'').replace(/\s+/gu,' ').trim();
function need(c,k){if(!c)throw Error(k);}
function https(v){const u=new URL(v);need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash,'NONPUBLIC_URL');return u;}
function publicLicense(v){try{const u=https(v);return u.origin+u.pathname.replace(/(?:deed(?:\.[\w-]+)?|legalcode)$/u,'').replace(/\/$/u,'');}catch{return '';}}
function flickrPhotoModel(html) {
  const mark=/"photoModel"\s*:\s*(?=\{)/u.exec(html);need(mark,'FLICKR_PHOTO_MODEL_MISSING');
  const start=mark.index+mark[0].length;let depth=0,quoted=false;
  for(let j=start;j<html.length && j-start<300000;j++){const ch=html[j];
    if(quoted && ch==='\\'){j++;continue;}if(ch==='"'){quoted=!quoted;continue;}if(quoted)continue;
    if(ch==='{')depth++;if(ch==='}'&&--depth===0)return JSON.parse(html.slice(start,j+1));
  }throw Error('FLICKR_PHOTO_MODEL_INCOMPLETE');
}
export function validateNativeLocator(ref,raw) {
  const u=https(raw);
  if(ref.provider==='commons')return isOfficialCommonsOriginalUrl(u)&&(!u.search||isPublicCommonsOriginalTrackingQuery(u));
  if(ref.provider==='flickr')return u.hostname==='live.staticflickr.com'&&!u.search
    && new RegExp('^/\\d+/'+ref.id+'_[a-f0-9]+_o\\.(?:jpg|png)$','u').test(u.pathname);
  return ref.provider==='unsplash' && u.hostname==='images.unsplash.com' && /^\/photo-[\da-f-]+$/iu.test(u.pathname)
    && [...u.searchParams].every(([k,v])=>['ixid','ixlib'].includes(k)&&/^[a-zA-Z0-9_.=:%-]{1,400}$/u.test(v))
    && new Set(u.searchParams.keys()).size===[...u.searchParams].length;
}
export function parsePublisher(ref,body,canonicalRequest) {
  let title,creator,width,height,nativeUrl,license,canonicalPage,originalSha1,declaredBytes,accountAlias;
  if(ref.provider==='commons') {
    const page=JSON.parse(body).query?.pages?.[ref.id], info=page?.imageinfo?.[0],m=info?.extmetadata;
    need(page?.ns===6 && String(page.pageid)===ref.id && info && m,'COMMONS_PAGE_BINDING');
    title=page.title.slice(5);creator=plain(cheerio.load(m.Artist?.value??'').text());
    width=info.width;height=info.height;nativeUrl=info.url;declaredBytes=info.size;
    originalSha1=info.sha1;need(/^[a-f0-9]{40}$/u.test(originalSha1),'COMMONS_NATIVE_HASH_MISSING');
    canonicalPage=info.descriptionurl;license=m.LicenseShortName?.value?.replaceAll(' ','-');
    need(decodeURIComponent(https(canonicalPage).pathname).replaceAll('_',' ')==='/wiki/File:'+title.replaceAll('_',' '),'COMMONS_CANONICAL_TITLE_MISMATCH');
    need(publicLicense(m.LicenseUrl?.value)===publicLicense(citedLicenseUrl(ref.license)),'COMMONS_LICENSE_CONFLICT');
    need(decodeURIComponent(https(nativeUrl).pathname.split('/').at(-1)).replaceAll('_',' ')===title.replaceAll('_',' '),'COMMONS_FILE_BINDING');
  }else{
    const $=cheerio.load(body);canonicalPage=$('link[rel=canonical]').attr('href');
    if(ref.provider==='flickr'){
      const m=flickrPhotoModel(body), o=m.sizes?.o;
      need(String(m.id)===ref.id && !m.isVideo && o?.key==='o' && [m.owner?.id,m.owner?.nsid].includes(ref.account),'FLICKR_OWNER_OR_ORIGINAL');
      accountAlias=m.owner.pathAlias??'';
      const licenseCodes={4:'CC-BY-2.0',5:'CC-BY-SA-2.0'};
      license=licenseCodes[m.license];
      const actual=new Set($('a[href*="creativecommons.org/licenses/"]').map((_,e)=>publicLicense($(e).attr('href'))).get());
      need(actual.size===1 && actual.has(publicLicense(citedLicenseUrl(ref.license))),'FLICKR_LICENSE_CONFLICT');
      creator=plain(m.owner?.username??m.owner?.realname);
      const authors=$('a[rel~=author]').map((_,e)=>plain($(e).text())).get().filter(Boolean);
      if(authors.includes(plain(m.owner?.realname)))creator=plain(m.owner.realname);
      need(authors.includes(creator),'FLICKR_AUTHOR_NOT_CONFIRMED');
      title=plain(m.title);width=Number(o.width);height=Number(o.height);nativeUrl=new URL(o.url,canonicalPage).href;
    }else {
      const objects=$('script[type="application/ld+json"]').toArray().flatMap(e=>{try{return [JSON.parse($(e).text())];}catch{return [];}})
        .filter(o=>o['@type']==='ImageObject'&&o.representativeOfPage===true);
      need(objects.length===1 && validPublisherWorkUrl(ref,canonicalRequest),'UNSPLASH_PRIMARY_IMAGE_MISSING');const o=objects[0];
      need(o.isAccessibleForFree===true && o.license==='https://unsplash.com/license' && o.creator?.name===o.author?.name
        && plain(o.creator?.name)===ref.creator && /Free to use under the Unsplash License/u.test(plain($('body').text())),'UNSPLASH_FREE_AUTHOR_OR_LICENSE');
      license='Unsplash License';title=plain(o.name);creator=plain(o.creator.name);
      const dim=s=>/^\d+(?:px)?$/u.test(String(s))?parseInt(s,10):NaN;
      width=dim(o.width);height=dim(o.height);const subject=https(o.contentUrl);
      const urls=new Set();
      for(const node of $('script').toArray()){
        const js=$(node).text();if(!js.includes('urls'))continue;
        const dataStrings=[js];for(const token of js.matchAll(/"(?:\\.|[^"\\])*"/gu)) {
          if(!token[0].includes('\\"urls\\"'))continue;
          try{dataStrings.push(JSON.parse(token[0]));}catch{/* Not a JSON string. Never execute publisher JS. */}
        }
        for(const s of dataStrings)for(const m of s.matchAll(/"urls"\s*:\s*\{\s*"raw"\s*:\s*("(?:\\.|[^"\\])*")/gu)){
          let u;try{u=https(JSON.parse(m[1]));}catch{continue;}
          if(u.origin===subject.origin && u.pathname===subject.pathname && validateNativeLocator(ref,u.href))urls.add(u.href);
        }
      }
      need(urls.size===1,'UNSPLASH_NATIVE_LOCATOR_NOT_CONFIRMED');[nativeUrl]=urls;
    }
  }
  need(typeof creator==='string' && creator.length>0 && creator.length<=240 && title && title.length<=240,'AUTHOR_OR_WORK_TITLE_MISSING');
  need(license===ref.license && validPublisherWorkUrl(ref,canonicalPage,accountAlias) && validateNativeLocator(ref,nativeUrl),'PUBLISHER_PHOTO_OR_LICENSE_MISMATCH');
  need(Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>0&&height>0,'PUBLISHER_DIMENSIONS_MISSING');
  return {nativeUrl,publisher:{provider:ref.provider,id:ref.id,workPage:ref.workPage,canonicalPage,title,creator,license,
    licenseUrl:citedLicenseUrl(license),width,height,nativeLocatorDigest:sha(nativeUrl),metadataDigest:sha(body),
    ...(accountAlias?{accountAlias}:{}),...(originalSha1?{originalSha1,declaredBytes}:{})}};
}
