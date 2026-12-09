// One image-only decision for a sealed historical text, never an approval
// of that text or a request on the player's old operation. No HTTP by default.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, appendFileSync } from 'node:fs';
import { cp, mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { claimFocusedOperation, createFocusedFetchGuard, focusedImageOptions } from './check-focused-illustrated-live.js';
import { stableImageApprovalJson } from '../server/images/scene-image-approval-store.js';
import { buildCurrentSceneFinalText, currentSceneTextDigest, sceneImageRequestKey } from '../server/images/semantic-gate.js';
import { hasCurrentImageCertificates } from '../src/content-contract.js';
import { prepareSealedNearCandidate } from './campaign-sealed-candidate.js';
import { limitShotPairTransport } from './campaign-shot-pair.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const repair=process.argv.slice(2).includes('--repair-case');
const pair=process.argv.slice(2).includes('--local-frame-pair');
const reuseNear=repair||pair;
const id=pair?'campaign-images-only-20261126-local-frame-v3':repair?'campaign-images-only-20261121-repair-v2':'campaign-images-only-20261121-v1';
const folder=path.join(root,'artifacts/gameplay-validation',id);
const storyId='1dcecaabce048c078e1e5e8e22deda661c90bcc610794251d60460de356a7698';
const fullTextSha='9330d65587d1fa19838be526daa1f0ea7cc6c264464547729b2e67a73aa41b5b';
const previousPixels=new Set(['eb262513706a078c0b6ec52bc33559a7ddf64e935130c5f0fdffeb364c57bed3','b60f57f90acbe9cd5e3e3f3e23255c26b44e07d4862ab4cae6a3f61bff54386e','3de225bd958b36c586da1c800161e005c593930b0827d08ff5f8a841ce761a26']);
const playerFiles=['.cache/generation-ledger.json','.cache/story-memory.json','.cache/story-completions/'+storyId+'.json',
  ...['job','protocol-error','verdict'].map(s=>'.cache/image-review-jobs/7a21dad47693575262cf40267ff86f6eb1927433670380476a62e2d460cb2a1a.'+s+'.json'),
  ...(reuseNear ? ['once.json','result.json','events.ndjson','operation-ledger.json','slot-3-821e9f74c4cd.jpeg'].map(f=>'artifacts/gameplay-validation/campaign-images-only-20261121-v1/'+f):[]),
  ...(pair ? ['once.json','result.json','events.ndjson','operation-ledger.json','slot-1-e1cd4d7a1bba.jpeg',
    'slot-1-a28d5b39ac29.jpeg','slot-2-c7d33b1ab036.jpeg','slot-3-821e9f74c4cd.jpeg'].map(f=>'artifacts/gameplay-validation/campaign-images-only-20261121-repair-v2/'+f):[])];
const sha=v=>createHash('sha256').update(v).digest('hex');
const fail=code=>Object.assign(new Error(code),{code});
const safe=v=>typeof v==='string' && /^[a-z0-9_.:-]{1,100}$/iu.test(v) ? v : null;
const snap=async()=>Promise.all(playerFiles.map(async f=>{
  try{return sha(await readFile(path.join(root,f)));}catch(e){if(e.code==='ENOENT' && f.endsWith('.verdict.json'))return null;throw e;}
}));
const json=(file,v)=>writeFile(file,JSON.stringify(v,null,2),{flag:'wx'});
const stamp=()=>new Date().toISOString();
async function verifyLimitedPair(level,ctx,specs,previousBuilder){
  const old=JSON.parse(await readFile(path.join(root,'artifacts/gameplay-validation/campaign-images-only-20261121-repair-v2/once.json'),'utf8'));
  const prev=previousBuilder(level,ctx);
  if(old.storyId!==storyId || old.fullTextSha!==fullTextSha || prev.length!==3||specs.length!==3
    || prev.some((s,i)=>sha(s.prompt)!==old.shots[i].promptHash||s.visualSpec.evidenceText!==specs[i].visualSpec.evidenceText
      ||s.visualSpec.semanticContract.digest!==specs[i].visualSpec.semanticContract.digest)
    || [0,1].some(i=>sha(specs[i].prompt)===old.shots[i].promptHash) || old.shots[2].prompt!==specs[2].prompt
    || specs[1].visualSpec.localSurfaceFrame!==true)throw fail('PAIR_PREFLIGHT_MISMATCH');
  return {draftHan:721,fullTextSha,sameReviewEvidence:true,nativeNearVerified:true,
    shots:specs.map((s,i)=>({slot:i,previousLength:prev[i].prompt.length,currentLength:s.prompt.length,changed:s.prompt!==prev[i].prompt})),
    maxNewSlots:[0,1],maxReviews:4,maxSeconds:420};
}

async function main() {
  const args=process.argv.slice(2);
  if(repair&&pair || new Set(args).size!==args.length || args.some(a=>!['--live','--repair-case','--local-frame-pair'].includes(a))) throw fail('CAMPAIGN_INVALID_ARGUMENT');
  const before=await snap();
  const sealed=JSON.parse(await readFile(path.join(root,playerFiles[2]),'utf8'));
  const original=sealed.result, scene=original.currentScene;
  if(sealed.status!=='complete' || sealed.key!==storyId || sha(stableImageApprovalJson(original))!==sealed.resultSha256
    || sha(scene.generationOperationId)!==storyId || sha(buildCurrentSceneFinalText(scene))!==fullTextSha
    || (scene.narrative.match(/\p{Script=Han}/gu)||[]).length!==721 || original.currentLevel.slug!=='level-c-868') throw fail('SEALED_BODY_MISMATCH');
  if(!args.includes('--live') || existsSync(path.join(folder,'once.json'))) {
    if(reuseNear && !existsSync(path.join(folder,'once.json'))){
      const {buildStableGeneratedPromptSpecs,buildRetainedDrawingV2Specs}=await import('../server/backrooms.js');
      const base={...original,runId:id+'-isolated',currentScene:{...scene,sceneImages:[]}}, opts=focusedImageOptions(base);
      const context={...opts,action:opts.actionText,operationId:id,
        sceneKey:sceneImageRequestKey(base.runId,base.currentLevel.slug,base.turnCount,base.levelTurn,scene)};
      const specs=buildStableGeneratedPromptSpecs(base.currentLevel,context);
      await prepareSealedNearCandidate({root,specs,storyId,fullTextSha});
      if(pair)console.log(JSON.stringify(await verifyLimitedPair(base.currentLevel,context,specs,buildRetainedDrawingV2Specs)));
    }
    console.log(JSON.stringify({id,closed:existsSync(path.join(folder,'once.json')),sealedBodyVerified:true,networkRequests:0}));return;
  }
  // Do not symlink writeable stores. Native weights, source metadata and
  // known negative pixel observations are copied; all fresh provider URLs,
  // raw caches, reviews, approvals and counters stay in this private tree.
  const parent=path.join(root,'.cache/campaign-image-workspaces');await mkdir(parent,{recursive:true});
  const stage=await mkdtemp(path.join(parent,'images-'));
  const copy=rel=>cp(path.join(root,rel),path.join(stage,rel),{recursive:true,
    filter:f=>!f.endsWith('.test.js')});
  for(const rel of ['package.json','server','src','data/source-image-credits-v1','.cache/models/yolos-tiny',
    '.cache/source-original-resolutions-v1','.cache/source-images','.cache/source-original-assets','.cache/pixel-quality-holds-v1',
    '.cache/pixel-observation-amendments-v1','.cache/pixel-observations-v1']) await copy(rel);
  process.chdir(stage);
  const mod=rel=>import(pathToFileURL(path.join(stage,rel)).href);
  const [game,provider,vision,people,ocr,account,ledgers,turn,api,source,approvals]=await Promise.all([
    'server/backrooms.js','server/cogview.js','server/images/scene-visual-review.js','server/images/person-detector.js',
    'server/images/native-text-detector.js','server/generation-budget.js','server/generation-ledger.js','src/turn-commit.js',
    'server/index.js','server/images/source-scene-candidates.js','server/images/scene-image-approval-store.js'].map(mod));
  provider.assertFreeImageModel();
  if(!process.env.BIGMODEL_API_KEY || provider.BIGMODEL_IMAGE_MODEL!=='cogview-3-flash' || vision.VISUAL_REVIEW_MODEL!=='glm-4.1v-thinking-flash') throw fail('FREE_IMAGE_CONFIGURATION_MISSING');
  const limits={...account.GENERATION_LIMITS,textHttp:0,textCalls:0,...(pair?{imageHttp:2,visionHttp:4,totalMs:420000}:{})};
  const base={...original,runId:id+'-isolated',currentScene:{...scene,sceneImages:[]}};
  const opts={...focusedImageOptions(base),sceneKey:sceneImageRequestKey(base.runId,base.currentLevel.slug,base.turnCount,base.levelTurn,scene),operationId:id};
  const specs=game.buildStableGeneratedPromptSpecs(base.currentLevel,{...opts,action:opts.actionText});
  if(specs.length!==3 || new Set(specs.map(s=>s.prompt)).size!==3) throw fail('SHOT_PLAN_UNAVAILABLE');
  const reuse=reuseNear?await prepareSealedNearCandidate({root,specs,storyId,fullTextSha}):null;
  if(pair)await verifyLimitedPair(base.currentLevel,{...opts,action:opts.actionText},specs,game.buildRetainedDrawingV2Specs);
  if(reuse)await reuse.install((await mod('server/images/generated-original-store.js')).generatedOriginalStore,stage);
  let caseDeadline=0;
  const pairGate=pair?limitShotPairTransport(specs,globalThis.fetch,{deadline:()=>caseDeadline}):null;
  const transport=createFocusedFetchGuard(pairGate?.fetch??globalThis.fetch,{onProviderResponse:async({kind,status,rawBody})=>{
    let v;try{v=JSON.parse(rawBody);}catch{}
    event('provider_response',{kind,status,providerCode:safe(String(v?.error?.code??''))});
  }});
  const rawFetch=transport.fetch;
  globalThis.fetch=(url,options={})=>{
    if(!claimed || String(url).includes('spark-api-open.xf-yun.com')) throw fail('IMAGE_ONLY_PROVIDER_FORBIDDEN');
    return rawFetch(url,options);
  };
  let claimed=false;
  const event=(phase,values={})=>{if(claimed)appendFileSync(path.join(folder,'events.ndjson'),JSON.stringify({at:stamp(),phase,...values})+'\n');};
  const [peopleReady,ocrProbe,candidates]=await Promise.all([people.ensurePersonDetectorReady(),
    sharp({create:{width:1024,height:1024,channels:3,background:'#999999'}}).png().toBuffer().then(b=>ocr.runWindowsTextInspection(b)),
    source.prepareSourceSceneCandidates(base.currentLevel)]);
  if(!peopleReady || !ocrProbe.complete || candidates.report.modelHttpCalls || candidates.report.sourceHttpCalls) throw fail('LOCAL_PREFLIGHT_FAILED');
  const budget=new account.GenerationBudget({limits});
  caseDeadline=budget.startedAt+limits.totalMs;
  await claimFocusedOperation(folder,{id,startedAt:budget.startedAt,limits,storyId,fullTextSha,han:721,sourceLevel:base.currentLevel.slug,
    originalTextReapproved:false,playerTurn:false,localChecks:{person:true,ocr:true,eligibleSourceOriginals:candidates.candidates.length},
    privateStage:path.relative(root,stage),...(reuse?{reusedUnapprovedCandidate:{slot:2,assetHash:reuse.hash}}:{}),
    shots:specs.map(s=>({slot:s.slot,prompt:s.prompt,promptHash:sha(s.prompt)}))});
  claimed=true;
  const ledger=ledgers.createGenerationLedger(path.join(folder,'operation-ledger.json'));
  budget.onCharge=()=>ledger.save([{key:sha(id),startedAt:budget.startedAt,used:{...budget.used},limits:budget.limits,profile:budget.profile}]);
  budget.onCharge();
  const signal=budget.signal('imageHttp'); const seen=new Map(); const attempts=[];
  const report={id,startedAt:new Date(budget.startedAt).toISOString(),fullTextSha,playerTurn:false,originalTextReapproved:false,
    automaticImageGate:false,manualReview:'not_performed',eligibleSourceOriginals:candidates.candidates.length,attempts,originals:[],endError:null};
  let accepted=[];
  try {
    const next=await account.withGenerationBudget(budget,()=>turn.prepareTurnCommit(base,{operationId:id,signal,...(pair?{maxAttempts:1}:{}),
      fetchImages:async candidate=>{
        const attempt=candidate.generationAttempt;event('image_slots',{attempt});
        try {
          const images=await game.buildSceneImages(base.currentLevel,{...opts,signal,generationAttempt:attempt},{
            ...(reuse?{readOwnedSlots:async (pending,settings)=>{
              const local=await provider.readOwnedGeneratedSlots(pending,settings);
              return local.map((v,i)=>{
                if(v)return v;const candidate=reuse.lookup(pending[i]);if(!candidate)return null;
                if(!seen.has(candidate.id))event('prior_original_reinspected',{slot:2,id:candidate.id});
                seen.set(candidate.id,{slot:2,id:candidate.id,origin:'sealed-first-case'});return candidate;
              });
            }}:{}),
            generateImages:options=>provider.generateCogViewImageSet({...options,onAssetReady:async item=>{
              seen.set(item.image.id,{slot:item.slot,id:item.image.id});
              event('original_stored',{slot:item.slot,id:item.image.id});
              return options.onAssetReady?.(item);
            }})});
          attempts.push({attempt,qualifiedCount:images.length});return images;
        } catch(error) {
          const publicError=api.classifyError(error);
          const failure={attempt,code:safe(error.code),publicError:safe(publicError.error),retryable:publicError.retryable===true,
            verifiedCount:error.verifiedCount??null,detectorPhase:safe(error.detectorPhase),reason:safe(error.reason??error.detectorReason),
            providerCode:safe(String(error.providerCode??'')),reviewStage:safe(error.reviewStage??error.reviewFailurePhase),
            requiredRequests:error.requiredRequests??null,remainingRequests:error.remainingRequests??null,
            issues:Array.isArray(error.imageReasons)?error.imageReasons.map(safe).filter(Boolean):[]};
          attempts.push(failure);event('attempt_failed',failure);
          throw Object.assign(error,{retryable:failure.retryable,retryAfterMs:publicError.retryAfterMs??error.retryAfterMs});
        }
      }}));
    accepted=next.currentScene.sceneImages;
    if(!hasCurrentImageCertificates(accepted,scene) || accepted.some(i=>i.finalTextDigest!==currentSceneTextDigest(scene))) throw fail('IMAGE_CERTIFICATE_MISMATCH');
    const retained=await approvals.sceneImageApprovalStore.read(game.imageSceneApprovalBinding(base.currentLevel,opts));
    if(retained?.operationHash!==sha(id) || retained.fullFinalTextHash!==fullTextSha
      || retained.assetHashes.some((h,i)=>h!==accepted[i].assetHash || previousPixels.has(h))) throw fail('DURABLE_IMAGE_PROOF_MISSING');
    report.jobId=retained.jobId; report.automaticImageGate=true;
  } catch(e) { report.endError={code:safe(e.code)||'IMAGE_CASE_UNCLASSIFIED',kind:safe(e.budgetKind),phase:safe(e.reviewFailurePhase??e.reviewStage),
    requiredRequests:e.requiredRequests??null,remainingRequests:e.remainingRequests??null}; }
  finally {
    for(const item of seen.values()) {
      const data=await provider.readGeneratedImageAsset(item.id,{localOnly:true});if(!data?.buffer)continue;
      const hash=sha(data.buffer);const info=await sharp(data.buffer).metadata();
      const qualified=accepted.some(i=>i.assetHash===hash) && report.automaticImageGate;
      const filename='slot-'+(item.slot+1)+'-'+hash.slice(0,12)+'.'+info.format;
      await writeFile(path.join(folder,filename),data.buffer,{flag:'wx'});
      report.originals.push({...item,sha256:hash,width:info.width,height:info.height,filename,jointlyQualified:qualified});
    }
    report.completedAt=stamp(); report.budget=budget.snapshot();report.transport=transport.snapshot();
    if(pairGate)report.authorizedPair=pairGate.snapshot();
    report.protectedFilesUnchanged=JSON.stringify(before)===JSON.stringify(await snap());
    await json(path.join(folder,'result.json'),report);
    console.log(JSON.stringify({id,automaticImageGate:report.automaticImageGate,originals:report.originals.length,used:report.budget.used,
      transport:report.transport,protectedFilesUnchanged:report.protectedFilesUnchanged,endError:report.endError}));
    if(!report.protectedFilesUnchanged || !report.automaticImageGate) process.exitCode=1;
  }
}
await main().catch(e=>{ console.error('Image decision stopped:',safe(e.code)||safe(e.name)||'ERROR');process.exitCode=1; });
