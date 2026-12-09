// Offline provenance/permission worklist, not a source scraper or a game pool.
// No change to layers, licences, credits, image eligibility or player state.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { primarySourceArchive } from '../server/primary-source-archive.js';
import { prepareSourceSceneCandidates } from '../server/images/source-scene-candidates.js';
import { readRetainedSourceFraming } from '../server/images/scene-visual-review.js';
import { selectStationarySourceShots, sourceShotHints } from '../server/images/stationary-source-selection.js';
import { readCompletedPhotoResearch, photoResearchOnCurrentSource } from './source-photo-research-queue.js';
import { fileURLToPath } from 'node:url';
assert.ok(process.permission && !process.permission.has('fs.write') && !process.permission.has('net') && !process.permission.has('child'),
  'Use --permission --allow-fs-read=. --allow-addons --no-warnings');
globalThis.fetch=()=>assert.fail('No network in this inventory');
const layers=await primarySourceArchive.list(), sha=b=>createHash('sha256').update(b).digest('hex');
const priorResearch=await readCompletedPhotoResearch(fileURLToPath(new URL('../artifacts/source-validation/',import.meta.url)));
const rows=[];
for(const level of layers){
  const p=await prepareSourceSceneCandidates(level);
  assert.equal(p.report.sourceHttpCalls,0);assert.equal(p.report.modelHttpCalls,0);
  const observe=await sourceShotHints(p.candidates,readRetainedSourceFraming);
  const eligible=[];
  for(const c of p.candidates){
    const r=await p.loadAsset(c);
    assert.equal(sha(r.buffer),c.assetHash);assert.ok(c.width>=1024 && c.height>=932 && c.qualityVerified===false);
    eligible.push({assetHash:c.assetHash,width:c.width,height:c.height,observedFraming:observe(c)?.framing??null});
  }
  const unresolved=(p.report.heldPermissionCandidates??[]).map(item=>{
    const refs=(item.credit?.retainedParagraphRefs??[]).map(ref=>{
      const entry=level.loreSource?.entries?.[ref.entryIndex], text=entry?.text??'';
      assert.equal(sha(text),ref.textDigest);
      // An actual per-image citation is a better research lead than general
      // thanks or "see original". Even an indexed statement does not establish
      // which current file it belongs to or that an image is suitable to use.
      const numbered=/(?:图片|图像?|相片|照片|Image|Figure)\s*(?:第\s*)?[0-9一二三四五六七八九十]+/iu.test(text);
      const licence=/CC[\s-]*(?:BY|0)|Creative Commons|Unsplash License|公有领域|知识共享|公共领域/iu.test(text);
      return {entryIndex:ref.entryIndex,textDigest:ref.textDigest,kind:numbered && licence?'indexed-license-lead':'general-credit-lead'};
    });
    return {id:item.candidateId,locatorSha256:sha(item.sourceUrl),reason:item.credit?.reason??item.credit?.status??'unverified',
      retainedReferenceCount:refs.length,refs};
  });
  // Coverage, not a fabricated scene. A known wide shows up as a wide
  // alternative once, not as all three roles. Unknowns are not counted.
  const observed=p.candidates.filter(c=>observe(c));
  const stationarySlots=[...new Set(selectStationarySourceShots(observed,[],{observe}).map(c=>c.promptSlot))].sort();
  rows.push({slug:level.slug,page:level.url,listed:p.report.listedCandidateCount??0,eligible,unresolved,observedStationarySlots:stationarySlots,
    priorResearch:photoResearchOnCurrentSource(level,priorResearch)});
}
const sum=k=>rows.reduce((a,r)=>a+(Array.isArray(r[k])?r[k].length:r[k]),0);
const countLeads=(r,kind)=>new Set(r.unresolved.flatMap(v=>v.refs).filter(v=>v.kind===kind).map(v=>v.textDigest)).size;
// A layer with three listed resources is worth checking first. They may still
// be unlicensed, too small, duplicated or different locations; never select
// a starting level, award a certificate, or force a new request from this.
const rightsFirst=rows.filter(r=>r.eligible.length<3 && r.unresolved.length && r.listed>=3)
  .sort((a,b)=>countLeads(b,'indexed-license-lead')-countLeads(a,'indexed-license-lead')
    || countLeads(b,'general-credit-lead')-countLeads(a,'general-credit-lead')
    || b.listed-a.listed || a.slug.localeCompare(b.slug)).map(r=>r.slug);
const deferred=rightsFirst.filter(slug=>rows.find(r=>r.slug===slug)?.priorResearch.allIndexedMetadataPreviouslyChecked);
const groupedWorkCount=slug=>new Set(rows.find(r=>r.slug===slug)?.priorResearch.groupedCredits.flatMap(c=>c.ordinals)).size;
// A site-hosted gallery can be excluded from acquisition while the source
// still names exact external photographs. Do not silently omit those pages
// from editorial research or count them in the game's eligible pool.
const individualWorks=rows.flatMap(r=>r.priorResearch.individualWorks);
const freshWorks=r=>r.priorResearch.individualWorks.filter(w=>w.status==='unverified-research-only'&&!w.alreadyCheckedNumberedWork);
const individualResearch=rows.filter(r=>r.eligible.length<3&&freshWorks(r).length)
  .map(r=>({slug:r.slug,works:freshWorks(r).length,matched:freshWorks(r).filter(w=>w.articleImage).length,
    articleLicenses:freshWorks(r).filter(w=>w.articleLicense).length}))
  .sort((a,b)=>b.matched-a.matched||b.articleLicenses-a.articleLicenses||b.works-a.works||a.slug.localeCompare(b.slug));
const freshResearchFirst=[...new Set([...individualResearch.map(r=>r.slug),
  ...rightsFirst.filter(s=>!deferred.includes(s)).sort((a,b)=>groupedWorkCount(b)-groupedWorkCount(a))])];
console.log(JSON.stringify({checkedAt:new Date().toISOString(),levels:rows.length,listedSourceCandidates:sum('listed'),
  heldImagePermissions:sum('unresolved'),eligibleImages:sum('eligible'),availableLevels:rows.filter(r=>r.eligible.length).map(r=>r.slug),
  rightsFirst,freshResearchFirst,alreadyCheckedNumberedWorks:deferred,individualResearch,
  individualWorkSummary:{scope:'article-work-leads-only',works:individualWorks.length,
    levels:rows.filter(r=>r.priorResearch.individualWorks.length).length,
    matchedByArticleEvidence:individualWorks.filter(w=>w.status==='unverified-research-only'&&w.articleImage).length,
    articleStatedLicense:individualWorks.filter(w=>w.status==='unverified-research-only'&&w.articleLicense).length,
    restricted:individualWorks.filter(w=>w.status==='restricted').length,
    ambiguous:individualWorks.filter(w=>w.status==='ambiguous').length,verifiedOriginals:0,permissionsGranted:0},
  rows,sourceRequests:0,modelRequests:0,threeViewApprovalGranted:false},null,2));
