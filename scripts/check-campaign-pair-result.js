// Reproduce what actually happened in the ONE authorized pair. Region
// samples describe these exact originals after visual inspection. They are
// not a classifier, another image review, or a way to approve the set.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {stableImageApprovalJson} from '../server/images/scene-image-approval-store.js';
import {buildCurrentSceneFinalText,sceneImageRequestKey} from '../server/images/semantic-gate.js';
import {buildRetainedDrawingV3Specs,buildStableGeneratedPromptSpecs} from '../server/backrooms.js';
import {focusedImageOptions} from './check-focused-illustrated-live.js';

assert.ok(process.permission && !process.permission.has('net') && !process.permission.has('fs.write') && !process.permission.has('child'),
  'Run with node --permission --allow-fs-read=. --allow-addons --no-warnings');
const root=new URL('../',import.meta.url),read=p=>readFile(new URL(p,root));
const sha=b=>createHash('sha256').update(b).digest('hex');
const id='campaign-images-only-20261126-local-frame-v3',folder='artifacts/gameplay-validation/'+id+'/';
const frozen={'once.json':'fb0f3bc3c03c879f8f6ca2970a19334efe93eabc6502b1c61f80134f1d9500ff',
  'result.json':'44245ab269f6d50401e65add04fbb811862993c0de85ab1904d01059a16be41b',
  'operation-ledger.json':'3dce5ea6c5fff3884a14cb6b1ceb19458489ef78717a2de0579dfa5b3233791b',
  'events.ndjson':'faa74e6edc74cceae7549bd124d293742f365f209885c65975f5e96517d9b719'};
const files=Object.fromEntries(await Promise.all(Object.entries(frozen).map(async([name,expected])=>{
  const bytes=await read(folder+name);assert.equal(sha(bytes),expected);return [name,bytes];})));
const result=JSON.parse(files['result.json']), plan=JSON.parse(files['once.json']);
const events=String(files['events.ndjson']).trim().split(/\r?\n/u).map(s=>JSON.parse(s));
const [ledger]=JSON.parse(files['operation-ledger.json']).entries;
const sealed=JSON.parse(await read('.cache/story-completions/'+plan.storyId+'.json'));
assert.equal(sha(stableImageApprovalJson(sealed.result)),sealed.resultSha256);
const scene=sealed.result.currentScene;assert.equal((scene.narrative.match(/\p{Script=Han}/gu)||[]).length,721);
const base={...sealed.result,runId:id+'-isolated',currentScene:{...scene,sceneImages:[]}},level=base.currentLevel;
const opts={...focusedImageOptions(base),operationId:id,
  sceneKey:sceneImageRequestKey(base.runId,level.slug,base.turnCount,base.levelTurn,scene)};
const cameraContext={...opts,action:opts.actionText};
const prior=buildRetainedDrawingV3Specs(level,cameraContext),current=buildStableGeneratedPromptSpecs(level,cameraContext);
assert.deepEqual(prior.map(r=>sha(r.prompt)),plan.shots.map(r=>r.promptHash));
assert.deepEqual(prior.map((r,i)=>r.prompt===current[i].prompt),[false,true,true]);
for(const s of [0,1,2]){
  assert.equal(prior[s].visualSpec.evidenceText,current[s].visualSpec.evidenceText);
  assert.equal(prior[s].visualSpec.semanticContract.digest,current[s].visualSpec.semanticContract.digest);
}
assert.match(current[0].prompt,/砖(?:石路的砖)?块.{0,8}灰白.*鲸鱼.*浅蓝/u);
assert.equal(sha(buildCurrentSceneFinalText(scene)),result.fullTextSha);assert.equal(plan.fullTextSha,result.fullTextSha);
assert.equal(id,plan.id);assert.equal(result.playerTurn,false);assert.equal(result.automaticImageGate,false);
assert.deepEqual(result.budget.used,{textCalls:0,textHttp:0,imageHttp:2,visionHttp:0});
assert.deepEqual(result.budget.used,ledger.used);assert.equal(ledger.key,sha(id));
assert.equal(result.budget.limits.totalMs,420000);assert.ok(result.budget.elapsedMs<420000);
assert.deepEqual(result.authorizedPair,{newSlots:[0,1],reviewPosts:0,originalTransfers:1});
assert.equal(result.protectedFilesUnchanged,true);assert.equal(result.originals.length,2);
assert.deepEqual(events.filter(e=>e.phase==='provider_response').map(e=>[e.kind,e.status,e.providerCode]),
  [['imagePosts',400,'1301'],['imagePosts',200,null]]);
assert.deepEqual(events.filter(e=>e.phase==='original_stored').map(e=>e.slot),[0]);
assert.deepEqual(events.filter(e=>e.phase==='prior_original_reinspected').map(e=>e.slot),[2]);
assert.equal(result.attempts[0].providerCode,'1301');
let decoded=new Map();
for(const r of result.originals){
  assert.match(r.filename,/^slot-[13]-[0-9a-f]{12}\.jpeg$/u);
  const b=await read(folder+r.filename);assert.equal(sha(b),r.sha256);
  const im=await sharp(b).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([im.info.width,im.info.height,im.info.channels],[1024,1024,3]);decoded.set(r.slot,im);
}
assert.equal(result.originals.find(r=>r.slot===0).sha256,'19f75f812d82b3210b0c6de937e6bd1b4dbcc25feb0dc4aca08208c82889edc0');
const oldNear=await read('artifacts/gameplay-validation/campaign-images-only-20261121-v1/slot-3-821e9f74c4cd.jpeg');
assert.equal(sha(oldNear),result.originals.find(r=>r.slot===2).sha256);
function sample({data,info},{x0,y0,x1,y1}){
  const rgb=[[],[],[]];let reddish=0;
  for(let y=Math.floor(info.height*y0);y<Math.floor(info.height*y1);y++)
    for(let x=Math.floor(info.width*x0);x<Math.floor(info.width*x1);x++){
      let i=info.channels*(y*info.width+x);for(let j=0;j<3;j++)rgb[j].push(data[i+j]);
      if(data[i]-data[i+1]>16 && data[i]-data[i+2]>24)reddish++;
    }
  return {medianRGB:rgb.map(c=>c.sort((a,b)=>a-b)[Math.floor(c.length/2)]),warmRedFraction:+(reddish/rgb[0].length).toFixed(4)};
}
const wideForegroundStone=sample(decoded.get(0),{x0:.43,y0:.80,x1:.57,y1:.91});
const reusedNearStone=sample(decoded.get(2),{x0:.74,y0:.60,x1:.88,y1:.74});
assert.ok(wideForegroundStone.warmRedFraction>.90 && reusedNearStone.warmRedFraction<.05);
console.log(JSON.stringify({id,han:721,elapsedMs:result.budget.elapsedMs,newNativeOriginals:1,unchangedNearOriginals:1,
  providerRejectedSlot:1,providerCode:'1301',used:ledger.used,protectedFilesUnchanged:true,approvedSets:0,
  samplesFromTheseExactPicturesOnly:{wideForegroundStone,reusedNearStone},
  inputAfterTest:{historicalPromptMatches:3,updatedSlots:[0],fullSceneReviewBindingUnchanged:true},
  replayRequests:0},null,2));
