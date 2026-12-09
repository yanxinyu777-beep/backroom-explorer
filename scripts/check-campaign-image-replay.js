// Read-only reproduction on the actual five provider originals. A negative-only
// colour test or a matching noun is never a three-image approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { buildStableGeneratedPromptSpecs } from '../server/backrooms.js';
import { buildCurrentSceneFinalText, sceneImageRequestKey } from '../server/images/semantic-gate.js';
import { stableImageApprovalJson } from '../server/images/scene-image-approval-store.js';
import { checkImageQuality } from '../server/images/quality-filter.js';
import { inspectNeutralSurface } from '../server/images/surface-detail-color.js';
import { enforceObservedObjectAuthority } from '../server/images/scene-visual-review.js';
import { applyImageRetryFeedback } from '../server/images/retry-feedback.js';
import { newSceneSetReviewFloor,assertVisualStageCapacity } from '../server/images/visual-provider-request.js';
import { GenerationBudget } from '../server/generation-budget.js';
import { focusedImageOptions } from './check-focused-illustrated-live.js';

const root=new URL('../',import.meta.url);
const read=p=>readFile(new URL(p,root));
const json=async p=>JSON.parse(await read(p));
const sha=b=>createHash('sha256').update(b).digest('hex');
const id='campaign-images-only-20261121-v1', dir='artifacts/gameplay-validation/'+id+'/';
assert.ok(process.permission && !process.permission.has('fs.write') && !process.permission.has('net') && !process.permission.has('child'),
  'Start with node --permission --allow-fs-read=. --allow-addons --no-warnings');
let http=0;
globalThis.fetch=()=>{http++;throw new Error('REPLAY_HTTP_FORBIDDEN');};
const result=await json(dir+'result.json'), once=await json(dir+'once.json');
assert.equal(result.id,id);assert.equal(once.id,id);assert.equal(result.automaticImageGate,false);
assert.equal(result.originals.length,5);
const sealed=await json('.cache/story-completions/'+once.storyId+'.json');
const state=sealed.result, scene=state.currentScene;
assert.equal(sha(stableImageApprovalJson(state)),sealed.resultSha256);
assert.equal(sha(buildCurrentSceneFinalText(scene)),result.fullTextSha);
assert.equal(result.fullTextSha,'9330d65587d1fa19838be526daa1f0ea7cc6c264464547729b2e67a73aa41b5b');
const base={...state,runId:id+'-isolated',currentScene:{...scene,sceneImages:[]}};
const opts=focusedImageOptions(base);
const specs=buildStableGeneratedPromptSpecs(base.currentLevel,{...opts,action:opts.actionText,operationId:id,
  sceneKey:sceneImageRequestKey(base.runId,base.currentLevel.slug,base.turnCount,base.levelTurn,scene)});
assert.equal(specs.length,3);
const detail=specs[1].visualSpec.surfaceDetail;
assert.equal(detail.color,'灰白');assert.equal(specs[2].visualSpec.focusObject,'砖石路');
assert.ok(!specs[0].visualSpec.surfaceDetail && !specs[2].visualSpec.surfaceDetail);
const rows=[];
for(const item of result.originals){
  assert.match(item.filename,/^slot-[1-3]-[0-9a-f]{12}\.jpeg$/u);
  const b=await read(dir+item.filename);assert.equal(sha(b),item.sha256);
  const {data,info}=await sharp(b).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height],[1024,1024]);
  const m=inspectNeutralSurface({data,width:info.width,height:info.height},detail);
  rows.push({file:item.filename,vividFraction:Number(m.vividFraction.toFixed(3)),contradictionIfGreySurface:m.contradiction,
    gateApplies:item.slot===1});
  if(item.slot===1){
    const fail=()=>assert.fail('rejection must not call vision, OCR or person detection');
    const q=await checkImageQuality(b,{minWidth:1024,minHeight:932,checkText:true,semanticReview:'joint',
      visualSpec:specs[1].visualSpec,personDetector:fail,textDetector:fail});
    assert.equal(q.valid,false);assert.deepEqual(q.issues,['surface_detail_palette_conflict']);
  }
}
assert.equal(rows.filter(r=>r.contradictionIfGreySurface).length,1);
assert.equal(rows.find(r=>r.contradictionIfGreySurface).gateApplies,true);
const obsKey='bc13d62a1b66986e93edf44d27a07fb5d3e3d614e7cbc872369362ae729d0d64';
const receipt=await json('.cache/campaign-image-workspaces/images-b7KDPS/.cache/pixel-observations-v1/'+obsKey+'.json');
const obs=receipt.observation;
assert.equal(receipt.id,obsKey);assert.deepEqual(receipt.input.assetHashes,[obs.assetHash]);
assert.equal(obs.assetHash,result.originals.find(i=>i.filename==='slot-3-821e9f74c4cd.jpeg').sha256);
assert.equal(obs.termination.finishReason,'stop');assert.equal(obs.termination.complete,true);
assert.equal(obs.model,'glm-4.1v-thinking-flash');assert.match(obs.observed,/石板路面/u);
const focus=specs.map(s=>s.visualSpec.focusObject);
const issues=observed=>enforceObservedObjectAuthority({valid:true,setIssues:[],
  images:[{index:2,observed,issues:[],uncertain:false,framing:obs.framing}]},specs[2].visualSpec.evidenceText,focus).images[0].issues;
assert.ok(!issues(obs.observed).some(i=>i.includes('镜头主体应为')));
for(const negative of ['木栈道伸入海面','海边散落碎石','实际物件是水泥路','石板墙临水，没有石板路','并非石板路','不是石板路而是木栈道'])
  assert.ok(issues(negative).some(i=>i.includes('镜头主体应为')),negative);
assert.equal(http,0);
const repairId='campaign-images-only-20261121-repair-v2', repairDir='artifacts/gameplay-validation/'+repairId+'/';
const second=await json(repairDir+'result.json'), lock=await json(repairDir+'once.json');
assert.equal(second.id,repairId);assert.equal(second.fullTextSha,result.fullTextSha);assert.equal(second.automaticImageGate,false);
assert.equal(second.protectedFilesUnchanged,true);assert.equal(second.originals.length,4);
for(const row of second.originals){assert.match(row.filename,/^slot-[1-3]-[0-9a-f]{12}\.jpeg$/u);const b=await read(repairDir+row.filename);
  assert.equal(row.sha256,sha(b));const info=await sharp(b).metadata();assert.deepEqual([info.width,info.height],[1024,1024]);}
const near=second.originals.find(r=>r.slot===2);assert.equal(near.sha256,obs.assetHash);assert.equal(near.origin,'sealed-first-case');
assert.match(lock.privateStage,/^\.cache[\\/]campaign-image-workspaces[\\/]images-[a-zA-Z0-9_-]+$/u);
const jobId='42f5c549ec552102bc23292321e93629a595f2d72b84eb0a3bcd65a7cf0fca5f';
const prefix=lock.privateStage.replaceAll('\\','/')+'/.cache/image-review-jobs/'+jobId;
const raw=await read(prefix+'.verdict.json');assert.equal(sha(raw),'afd3b95d9d335bcae6a7c56f1f14570b1ef759e663f5f554d5466da4501766fc');
const actual=JSON.parse(raw).result, job=await json(prefix+'.job.json');
assert.equal(sha(job.input.finalText),second.fullTextSha);assert.equal(sha(JSON.stringify(job.input)),jobId);
assert.deepEqual(job.input.assetHashes,actual.pixelObservation.assetHashes);
assert.deepEqual(job.input.assetHashes,[0,1,2].map(slot=>second.originals.find(r=>r.slot===slot).sha256));
const captured=actual.pixelObservation.images;
const recheck=(evidence,rows=captured)=>enforceObservedObjectAuthority({setIssues:[],images:structuredClone(rows)},evidence,focus);
assert.match(captured[1].observed,/街道两侧建筑/u);
const confirmed=recheck(specs[0].visualSpec.evidenceText).images;
assert.ok(confirmed[0].issues.some(s=>s.includes('鲸鱼')));assert.ok(confirmed[1].issues.some(s=>s.includes('沿街建筑')));
assert.ok(!recheck(specs[0].visualSpec.evidenceText+'；当前位置是有房屋和街道的港口').images[1].issues.some(s=>s.includes('沿街建筑')));
assert.match(applyImageRetryFeedback(specs[0],'offline-replay',['scene_core_missing']).prompt,/让鲸鱼露出水面的躯体可以辨认/u);
const hold=second.attempts.at(-1);assert.equal(hold.requiredRequests,3);assert.equal(hold.remainingRequests,2);
const budget=new GenerationBudget();budget.used.visionHttp=budget.limits.visionHttp-hold.remainingRequests;
assert.throws(()=>assertVisualStageCapacity(newSceneSetReviewFloor([0,1]),'before-replacement-generation',budget),
  {code:'IMAGE_REVIEW_HOLD_STAGE_BUDGET',requiredRequests:3,remainingRequests:2,reviewStage:'before-replacement-generation'});
assert.equal(http,0);
console.log(JSON.stringify({id,checkedSealedBody:true,verifiedOriginals:rows,actualWrongSurfaceRejectedBeforeOCR:true,
  actualNearSynonymConfirmed:true,negativeRoadControls:6,repairCase:{id:repairId,uniqueShots:3,originals:4,
    reusedUnapprovedNear:true,actualBlindWideMissingWhale:true,actualBlindDetailHasUnsupportedStreet:true,
    streetAllowedWhenGrounded:true,beforeReplacementReviewFloor:3,remaining:2},
  additionalRequests:http,approvedSets:0},null,2));
