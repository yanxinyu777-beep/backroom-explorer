// Offline editorial queue only. A dated source audit cannot withhold a
// different revision, grant a game permission, or schedule another transfer.
import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {indexedArticlePhotos} from '../server/images/indexed-photo-credit.js';
import {primarySourceContentHash} from '../server/primary-source-archive.js';
import {TRUSTED_IMAGE_HOSTS} from '../server/images/source-host-policy.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
const digits='零一二三四五六七八九';
const ordinal=n=>/^\d+$/u.test(n)?Number(n):n.includes('十')?
  (n[0]==='十'?1:digits.indexOf(n[0]))*10+(n.at(-1)==='十'?0:digits.indexOf(n.at(-1))):digits.indexOf(n);

// A shared credit is a promising research lead, NOT a mapping from an
// album URL to three originals. Preserve warnings about modified images.
export function groupedPhotoCreditLeads(level) {
  return (level?.loreSource?.entries??[]).flatMap((entry,entryIndex)=>{
    const line=entry.text??'';
    if(/禁止|未授权|不得|例外|除外|并非|不适用/u.test(line))return [];
    const m=/^图(?:片)?\s*([0-9一二三四五六七八九十]+(?:\s*[、，,和及]\s*(?:图(?:片)?)?[0-9一二三四五六七八九十]+)+)\s*由\s*([^，。；：:]{1,80}?)\s*(?:拍摄|摄制|摄影|创作)(?:[^。；]{0,100}?)(?:按照|采用|使用|依照|遵循)\s*(CC[ -]+BY(?:[ -]+SA)?[ -]+[234]\.0)\s*(?:协议|许可)?(?:发布|授权)/iu.exec(line);
    if(!m)return [];
    const numbered=s=>ordinal(s),ordinals=(m[1].match(/[0-9一二三四五六七八九十]+/gu)??[]).map(numbered);
    if(!ordinals.every(n=>Number.isInteger(n)&&n>0&&n<100)||new Set(ordinals).size!==ordinals.length)return [];
    const modified=[...line.matchAll(/图(?:片)?\s*([0-9一二三四五六七八九十]+)\s*(?:有改动|经过修改|有修改|有裁切)/gu)]
      .map(s=>numbered(s[1])).filter(n=>ordinals.includes(n));
    const creator=m[2].trim();
    if(!creator||/https?:|<|>|www\./iu.test(creator))return [];
    return [{entryIndex,textDigest:sha(line),ordinals,modified,creator,license:m[3].replace(/[ -]+/gu,' ').toUpperCase(),
      permissionGranted:false,fileIdentityVerified:false}];
  });
}

// A collected work page is a bibliographic lead, not a verified native file.
// These parsers never run in the game. In particular, a license reported by
// the article does not prove the publisher agrees or the wiki used that frame.
function singleWorkPage(value) {
  if(typeof value!=='string'||value.length>2500||/[\\\s]/u.test(value))return null;
  let u;try{u=new URL(value);}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return null;
  const p=u.pathname;let m;
  if(u.hostname==='commons.wikimedia.org'&&p==='/w/index.php'&&(m=/^\?curid=([1-9]\d{0,11})$/u.exec(u.search)))
    return {provider:'commons',id:m[1],workPage:u.href};
  if(u.search)return null;
  if(/^(?:www\.)?pixabay\.com$/u.test(u.hostname)){
    let clean;try{clean=decodeURIComponent(p);}catch{return null;}
    if(/%2f|%5c/iu.test(p)||!(m=/^\/(?:[a-z]{2}\/)?photos\/[\p{L}\p{N}-]+-([1-9]\d{0,11})\/?$/iu.exec(clean)))return null;
    return {provider:'pixabay',id:m[1],workPage:u.href};
  }
  if(/^(?:www\.)?flickr\.com$/u.test(u.hostname)&&
    (m=/^\/photos\/([\w@-]{1,80})\/([1-9]\d{0,19})(?:\/in\/(?:album|photolist)-[\w-]+)?\/?$/u.exec(p)))
    return {provider:'flickr',id:m[2],workPage:u.origin+'/photos/'+m[1]+'/'+m[2]};
  if(u.hostname==='unsplash.com'&&(m=/^\/photos\/(?:[a-z0-9-]+-)?([\w-]{11})\/?$/iu.exec(p)))
    return {provider:'unsplash',id:m[1],workPage:u.href};
  return null;
}
const workKey=w=>w.provider+':'+w.id;
const label=s=>String(s??'').normalize('NFKC').trim().replace(/\s+/gu,' ')
  .replace(/(?<=\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu,'');
const restriction=/非商业|禁止|不得|未授权|不适用|仅限|不得演绎|不允许|non[- ]?commercial|no[- ]derivatives|(?:^|[\s-])(?:NC|ND)(?=[\s-]|$)/iu;
const limitNote=t=>/^(?:本图|该图|该作品|此作品|此图|此许可|本许可|以上图|以上许可|此图像|仅限|禁止|未授权)/u.test(t?.trim()??'')&&restriction.test(t);
const cc=/^(?:Creative Commons|CC)[\s-]+(BY(?:[\s-]+(?:NC|ND|SA))*)[\s-]+([234]\.0)(?:[。.]|协议|许可)*$/iu;
function statedLicense(s) {
  const v=s.trim(),m=cc.exec(v);
  if(m){
    const k=m[1].toUpperCase().replace(/[\s-]+/gu,'-');
    return /^(?:BY|BY-SA|BY-ND|BY-NC(?:-SA|-ND)?)$/u.test(k)?'CC '+k+' '+m[2]:null;
  }
  return /^Unsplash License[.。]?$/iu.test(v)?'Unsplash License':null;
}
const sameSection=(a,b)=>Array.isArray(a?.section)&&Array.isArray(b?.section)&&JSON.stringify(a.section)===JSON.stringify(b.section);
function pixabayArticleId(raw) {
  let u;try{u=new URL(raw);}catch{return null;}
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.port||
    !TRUSTED_IMAGE_HOSTS.has(u.hostname)||!/^\/local--files\/[\w-]+\/[\w%.-]+$/u.test(u.pathname))return null;
  // Whole ID in the conventional derivative basename, never a substring, the
  // 1280 size, display order, number in a caption, or a URL query parameter.
  return /\/[-a-z0-9]+-([1-9]\d{0,11})_[1-9]\d{1,4}\.(?:jpe?g|png|webp)$/iu.exec(u.pathname)?.[1]??null;
}

export function individualPhotoWorkLeads(level) {
  const s=level?.loreSource;
  if(!s||s.truncated!==false||s.url!==level.url||!Array.isArray(s.links)||!Array.isArray(s.images)||
    [level.sourceIdentity,s.sourceIdentity].some(x=>x&&(x.sourceId!=='wikidot-cn'||x.canon!=='wikidot')))return [];
  let revision;try{revision=primarySourceContentHash(level);}catch{return [];}
  const links=s.links.flatMap(l=>{const w=singleWorkPage(l?.url);return w?[{...w,caption:label(l.text),linkDigest:sha(l.url)}]:[];});
  const direct=url=>links.filter(l=>l.linkDigest===sha(url)&&l.caption===label(url));
  const only=ls=>new Set(ls.map(workKey)).size===1?ls[0]:null;
  const images=s.images.flatMap((im,i)=>typeof im?.url==='string'&&im.url.length>0&&im.url.length<=4096&&
    (im.caption==null||typeof im.caption==='string')?[{ordinal:i+1,caption:label(im.caption),sourceUrl:im.url}]:[]);
  const drafts=[];
  function add(link,indices,basis,title,creditName,license,scope,matches=[],extraHold=false,ambiguousWork=false) {
    if(!link)return;
    const ix=[...new Set(indices)],refs=ix.map(i=>({index:i,digest:sha(s.entries[i].text)}));
    const member=matches.length===1?matches[0]:null;
    drafts.push({provider:link.provider,id:link.id,workPage:link.workPage,linkDigest:link.linkDigest,
      basis,title,creditName:ambiguousWork?null:creditName,articleLicense:ambiguousWork?null:license,
      licenseStatus:extraHold||restriction.test(license??'')?'restricted':ambiguousWork?'unresolved-multiple-works':license?'stated-by-article':'not-stated',
      entries:refs,articleImage:member?{match:scope,ordinal:member.ordinal,locatorSha256:sha(member.sourceUrl),
        captionDigest:sha(s.images[member.ordinal-1].caption??'')}:null,ambiguous:matches.length>1||ambiguousWork});
  }
  function addNamed(choices,indices,basis,title,creditName,license,matches,extraHold=false) {
    const unique=[...new Map(choices.map(w=>[workKey(w),w])).values()];
    for(const w of unique)add(w,indices,basis,title,creditName,license,'unique-article-caption',unique.length===1?matches:[],extraHold,unique.length!==1);
  }
  for(const [i,e] of s.entries.entries()){
    const line=e.text.trim(),next=s.entries[i+1],after=s.entries[i+2];
    // The *article credit block* explicitly lists complete URLs. A filename
    // containing the same publisher ID is only an identity lead for comparison.
    if(/^图(?:片|像)?(?:来源|出处|源)[：:]?$/u.test(line)){
      const block=[];let end=i+1;
      for(;end<s.entries.length&&end<=i+40&&sameSection(e,s.entries[end])&&singleWorkPage(s.entries[end].text.trim());end++)block.push(end);
      const note=s.entries[end],limited=note&&sameSection(e,note)&&restriction.test(note.text)&&!singleWorkPage(note.text.trim());
      for(const j of block){
        const raw=s.entries[j].text.trim(),wk=singleWorkPage(raw);if(!wk)break;
        if(wk.provider!=='pixabay')continue;
        const match=images.filter(im=>pixabayArticleId(im.sourceUrl)===wk.id);
        if(match.length)add(only(direct(raw)),limited?[i,j,end]:[i,j],'work-id-on-article-filename','',null,null,'publisher-id-in-wiki-filename',match,limited);
      }
    }
    // Same title, credit, and license in a single clause. Bind the article
    // picture only when its own caption also matches uniquely (never by index).
    if(/(?:；|;|，作者[:：])/u.test(line))for(const part of line.split(/[；;]/u)){
      const m=/^\s*([^；;]{1,155}?)，\s*作者\s*[:：]\s*([^，；;]{1,100})，\s*协议\s*[:：]\s*(.{1,70})$/u.exec(part);
      if(!m)continue;
      const title=m[1].trim(),license=statedLicense(m[3]);
      if(!license)continue;
      const nextLimited=next&&sameSection(e,next)&&limitNote(next.text);
      addNamed(links.filter(l=>l.caption===label(title)),nextLimited?[i,i+1]:[i],'exact-credit-and-caption',title,m[2].trim(),license,
        images.filter(im=>im.caption===label(title)),restriction.test(m[3])||line.split(/[；;]/u).some(limitNote)||nextLimited);
    }
    // The adjacent line can name the publisher's work, but tells us nothing
    // about its position in the article gallery. Keep that binding null.
    const q=/^["“]([^"”]{1,225})["”]\s*[,，]?\s*(?:发布于|(?:由|作者为))\s*(.{1,110}?)\s*(?:提供)?(?:并遵守|遵守|[，,]\s*经)\s*((?:CC|Creative Commons)[\s-]+BY[\s\w.-]{1,35}?)(?:授权|协议)?[。.]*$/iu.exec(line);
    if(!q)continue;
    const title=q[1],creditName=q[2].trim(),license=statedLicense(q[3]);if(!license)continue;
    const inline=links.filter(l=>l.caption===label(title)||l.caption===label(line.split(/，经|,经/u)[0]));
    const adjacent=next&&sameSection(e,next)?direct(next.text.trim()):[];
    if(adjacent.length&&after&&sameSection(next,after)&&/^https?:\/\/\S+$/u.test(after.text.trim()))continue;
    const followingNote=adjacent.length?after:next;
    const limited=followingNote&&sameSection(e,followingNote)&&limitNote(followingNote.text);
    const indices=adjacent.length?[i,i+1]:[i];if(limited)indices.push(adjacent.length?i+2:i+1);
    addNamed([...inline,...adjacent],indices,'explicit-named-work-credit',title,creditName,license,
      images.filter(im=>im.caption===label(title)),limited||restriction.test(q[3]));
  }
  // Conflicting bindings (including two works claiming one body image) are
  // never prioritized. An album of photos or a shared author link is not a work.
  const works=new Map(),claimed=new Map();
  for(const v of drafts){
    const k=workKey(v);if(!works.has(k))works.set(k,[]);works.get(k).push(v);
    if(v.articleImage){const h=v.articleImage.locatorSha256;if(!claimed.has(h))claimed.set(h,new Set());claimed.get(h).add(k);}
  }
  return [...works].map(([key,observations])=>{
    const v=observations[0],collision=observations.some(x=>x.ambiguous||x.articleImage&&claimed.get(x.articleImage.locatorSha256).size!==1)||
      new Set(observations.map(x=>JSON.stringify([x.title,x.creditName,x.articleLicense,x.articleImage]))).size>1;
    const status=observations.some(x=>x.licenseStatus==='restricted')?'restricted':collision?'ambiguous':'unverified-research-only';
    const {ambiguous,...out}=v;
    return {...out,articleImage:collision?null:v.articleImage,status,referenceId:sha(JSON.stringify([revision,key,observations])),
      fileIdentityVerified:false,originalBytesVerified:false,permissionGranted:false,sceneApprovalGranted:false};
  });
}

export async function readCompletedPhotoResearch(directory) {
  const seen=new Map();
  for(const name of (await readdir(directory)).filter(n=>/^indexed-source-photographs-\d{8}(?:-[a-z0-9-]+)?$/u.test(n)).sort()){
    const root=path.join(directory,name);
    try{
      const [summary,checks,review]=await Promise.all(['verified-metadata.json','originals/comparison.json',
        'originals/manual-decisions.json'].map(p=>readFile(path.join(root,p))));
      const rows=JSON.parse(summary), comparison=JSON.parse(checks), decisions=JSON.parse(review);
      if(sha(checks)!==decisions.comparisonSha256 || !Array.isArray(rows) || !Array.isArray(comparison)
        || !Array.isArray(decisions.rows) || !comparison.length || comparison.length!==decisions.rows.length)continue;
      const closed=new Map();
      for(const d of decisions.rows) {
        const match=(r)=>r.slug===d.slug&&r.ordinal===d.ordinal;
        if(!/^[a-f0-9]{64}$/u.test(d.refId??'') || !rows.some(r=>match(r)&&r.refId===d.refId)
          || !comparison.some(r=>match(r)&&(!r.refId||r.refId===d.refId)) || closed.has(d.refId))break;
        closed.set(d.refId,d);
      }
      if(closed.size!==decisions.rows.length)continue;
      for(const r of rows){
        if(!/^[a-f0-9]{64}$/u.test(r.refId??''))continue;
        const d=closed.get(r.refId);
        const status=d?.code??(d?.decision==='admit-source-candidate'?'candidate-only':
          r.hold?'publisher-evidence-unresolved':r.publisher?.width<1024||r.publisher?.height<932?'below-native-size':'metadata-only');
        seen.set(r.refId,{slug:r.slug,ordinal:r.ordinal,case:name,status});
      }
    }catch(e){if(e.code && e.code!=='ENOENT') throw e; /* incomplete report isn't a closed investigation */ }
  }
  return seen;
}

export function photoResearchOnCurrentSource(level,seen) {
  const refs=indexedArticlePhotos(level),prior=refs.flatMap(r=>{
    const hit=seen.get(r.refId);return hit?.slug===level.slug&&hit.ordinal===r.ordinal?[{refId:r.refId,...hit}]:[];
  });
  const seenWorks=new Set(refs.filter(r=>prior.some(p=>r.refId===p.refId)).map(workKey));
  return {currentIndexedWorks:refs.length,prior,allIndexedMetadataPreviouslyChecked:prior.length>0&&prior.length===refs.length,
    groupedCredits:groupedPhotoCreditLeads(level),individualWorks:individualPhotoWorkLeads(level).map(w=>({...w,
      alreadyCheckedNumberedWork:seenWorks.has(workKey(w))}))};
}
