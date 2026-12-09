// Full browser/HTTP/game/commit wiring, with controlled stand-ins ONLY for
// provider output & semantic verdicts. No credentials, external calls or
// player save/store. Actual native PNGs go through the real pixel pipeline.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {readPrimarySourceFixture} from '../test/fixtures/primary-source-fixture.js';
import {hasCurrentImageCertificates,SCENE_TEXT_VALIDATOR_VERSION} from '../src/content-contract.js';

const root=process.cwd(),sha=v=>createHash('sha256').update(v).digest('hex'),json=async f=>JSON.parse(await readFile(f,'utf8'));
const protectedNames=['.cache/generation-ledger.json','.cache/story-memory.json'];
const protectedData=()=>Promise.all(protectedNames.map(async f=>sha(await readFile(f))));
const before=await protectedData();
const resultDir=path.resolve('artifacts/gameplay-validation',new Date().toISOString().replace(/[:.]/gu,'-')+'-whole-local-flow');
const stages=path.resolve('.cache/whole-flow-workspaces');
await mkdir(stages,{recursive:true});await mkdir(resultDir);
const stage=await mkdtemp(path.join(stages,'isolated-'));
for(const dir of ['server','src','.cache/models/yolos-tiny']){
  await cp(path.join(root,dir),path.join(stage,dir),{recursive:true,filter:p=>!p.endsWith('.test.js')});
}
await writeFile(path.join(stage,'package.json'),'{"type":"module","private":true}',{flag:'wx'});
const importStage=f=>import(pathToFileURL(path.join(stage,f)).href);
let origin='',browser,server;
const realFetch=globalThis.fetch,denied=[];
globalThis.fetch=(input,opts)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.origin!==origin||!origin){denied.push(url.origin);throw Error('TEST_EXTERNAL_HTTP_BLOCKED');}
  return realFetch(input,opts);
};
const trace=[], report={passed:false,scope:'real app mechanics, stream, image assembly and native pixel gates, browser commit and recovery; injected text/gen/vision provider outcomes',
  realRemoteModels:0,externalRequests:0,productionIntegrated:false,trace};
try{
  const [api,story,game,budget,ledger,completions,config,normalizer,intro]=await Promise.all([
    'server/index.js','server/story.js','server/backrooms.js','server/generation-budget.js','server/generation-ledger.js',
    'server/retained-story-completions.js','server/config.js','server/level-enhancer.js','server/source-level-intro.js'].map(importStage));
  const pool=(await readPrimarySourceFixture()).entries;
  const levels=['level-c-770','level-0'].map(slug=>{
    const data=normalizer.normalizeRuntimeLevel(pool.find(row=>row.level?.slug===slug).level);
    return {...data,...intro.buildSourceLevelIntro(data),gallery:[]};
  });
  const actual=async from=>{
    const base=path.join('artifacts/local-scene-sample',from),m=await json(path.join(base,'manifest.json'));
    assert.equal(m.productionIntegrated,false);assert.equal(m.images.length,3);
    const rows=await Promise.all(m.images.map(async row=>{
      const buffer=await readFile(path.join(base,row.file));assert.equal(sha(buffer),row.sha256);
      assert.deepEqual([row.width,row.height],[1024,1024]);return {buffer,contentType:'image/png',hash:row.sha256};
    }));
    assert.equal(new Set(rows.map(r=>r.hash)).size,3);return rows;
  };
  const [opening,action1,action2,level0]=await Promise.all([
    '2026-11-27T06-32-35-784Z','2026-10-16T05-32-44-641Z','2026-10-14T01-40-43-080Z',
    '2026-10-13T21-06-36-794Z'].map(actual));
  const slots=new Map(),recipes=new Map(),sourcePins=[],writers=[],refused=new Set();
  const actions=['原地观察洗手台边的用品','原地观察墙面凝露'];
  const loadLevel=async slug=>{const level=levels.find(l=>l.slug===slug);assert.ok(level);return level;};
  const levelPicker=async()=>{
    const sample=sourcePins.length===0?.125:.875;
    return story.pickRandomReadyLevel(levels,[],()=>sample);
  };
  const makeWriter=(opts,turn)=>async ({level,actionText,context,signal})=>{
    const id=opts.generationOperationId;
    assert.ok(id&&!recipes.has(id),'same operation must never write twice');signal?.throwIfAborted();
    const isBath=level.slug===levels[0].slug;
    assert.equal(context.isContinuation,turn>0);
    if(turn)assert.equal(actionText,actions[turn-1]);
    const short=isBath?'白光照着狭小的卫生间。白瓷砖覆着凝露，洗手台和空浴缸边缘摆着无标签的白色洗护用品。'
      :'泛黄的墙纸和潮湿的地毯延伸到空荡的房间。荧光灯在天花板上发光，隔墙在拐角处分开。';
    // Explicit test payload: asserts length/binding/streaming, not prose artistry.
    const start=[short,'我把注意力移到洗手台，白色用品仍留在原位。','我从原处看向墙上的白瓷砖，细小水珠沿砖面泛光。'][turn];
    const body=[start,short.repeat(19)].join('\n\n');
    const plan=isBath?[opening,action1,action2][turn]:level0;
    recipes.set(id,{turn,plan,body,slug:level.slug,action:actionText});
    budget.spendGenerationBudget('textCalls',signal);budget.spendGenerationBudget('textHttp',signal);
    writers.push([id,level.slug,turn]); trace.push({event:'writer_fixture',turn,level:level.slug});
    return {narrative:body,situation:short,statusText:'本地工程验收夹具。',suggestedActions:actions,
      effects:{hp:0,sanity:0,hydration:0,energy:turn?-1:0},
      textQuality:{passed:true,validatorVersion:SCENE_TEXT_VALIDATOR_VERSION,sourceReview:{
        completed:true,progressReviewCompleted:true,narrativeSha256:sha(body),sourceSha256:sha(level.url+'-fixture-only')}}};
  };
  const runtimeConfig=config.loadConfig({LLM_PROVIDER:'spark-ultra',SPARK_API_PASSWORD:'fixture-not-a-credential',
    SPARK_HTTP_URL:'https://spark-api-open.xf-yun.com/v1/chat/completions',SPARK_MODEL:'4.0Ultra',
    STORY_RATE_LIMIT_MAX:'100',SSE_HEARTBEAT_MS:'1000'});
  const account=path.join(stage,'.cache','acceptance-ledger.json');
  const quiet={log(){},warn(){},error(scope,e){trace.push({event:'http_error',scope,code:e?.code??null});}};
  const app=api.createApp({serveWeb:false,runtimeConfig,logger:quiet,generationLedger:ledger.createGenerationLedger(account),
    storyCompletionStore:completions.createStoryCompletionStore({directory:path.join(stage,'.cache','acceptance-completions')}),
    services:{
      getLevelData:loadLevel,
      startRunStreaming:(emit,opts)=>story.startRunStreaming(emit,{...opts,recordMemory:false,levelLoader:loadLevel,
        openingLevelProvider:levelPicker,sceneGenerator:makeWriter(opts,0),onLevelSelected:async l=>{
          await opts.onLevelSelected(l);sourcePins.push(l.slug);
        }}),
      continueStoryStreaming:(state,emit,opts)=>story.continueStoryStreaming(state,emit,{...opts,levelLoader:loadLevel,
        refreshLevel:false,recordMemory:false,sceneGenerator:makeWriter(opts,state.turnCount+1)}),
      buildSceneImages:async (level,opts)=>{
        const binding=recipes.get(opts.operationId);
        assert.ok(binding&&binding.slug===level.slug&&binding.body===opts.narrative);
        trace.push({event:'image_route',turn:binding.turn,id:opts.operationId});
        if(binding.turn===2&&!refused.has(opts.operationId)){
          refused.add(opts.operationId);throw Object.assign(Error('isolated busy detector'),{code:'IMAGE_DETECTOR_BUSY'});
        }
        return game.buildSceneImages(level,opts,{
          sourceCandidates:async()=>({candidates:[],heldIdentities:[]}),
          generateImages:async ({promptSpecs,signal})=>promptSpecs.map(spec=>{
            const frame=binding.plan[spec.slot]; assert.ok(spec.prompt&&frame);
            budget.spendGenerationBudget('imageHttp',signal);
            const id=sha(opts.operationId+'|'+spec.slot+'|'+frame.hash).slice(0,40),url='/api/images/generated/'+id;
            slots.set(id,frame);
            return {id,url,rawUrl:url,source:'generated'};
          }),
          normalizeGenerated:(...args)=>{
            const more=args.pop();
            return game.normalizeVerifiedGeneratedImages(...args,{...more,loadAsset:async id=>slots.get(id)});
          },
          loadGeneratedOriginal:async id=>slots.get(id),
          completedReview:(images,key,evidence,signal,extras)=>game.reviewCompletedSceneImages(images,key,evidence,signal,{
            ...extras,jointReview:async (actualImages,input)=>{
              assert.ok(input.finalText.includes(binding.body.replace(/\s+/gu,' ')));
              assert.deepEqual(actualImages.map(i=>i.assetHash),binding.plan.map(i=>i.hash));
              assert.ok(actualImages.every(i=>i.qualityScope.includes('local-person')));
              budget.spendGenerationBudget('visionHttp',input.signal);
              return {valid:true}; // specimen semantic reviewer TEST verdict, never production
            }}),
        });
      },
      readGeneratedImageAsset:async(id,{localOnly})=>{assert.equal(localOnly,true);return slots.get(id);},
    }});
  server=app.listen(0,'127.0.0.1');await once(server,'listening');origin='http://127.0.0.1:'+server.address().port;
  try{browser=await chromium.launch({headless:true});}catch(e){
    if(!/Executable doesn't exist/u.test(e.message))throw e;
    browser=await chromium.launch({headless:true,channel:'msedge'});
  }
  const committed=[];
  async function verify(page,turn,slug){
    await page.waitForFunction(({n,l})=>{
      const save=JSON.parse(localStorage.getItem('backrooms-save-v1'));
      return save?.turnCount===n&&save.currentLevel?.slug===l&&save.currentScene?.sceneImages?.length===3;
    },{n:turn,l:slug},{timeout:205000});
    const save=await page.evaluate(()=>JSON.parse(localStorage.getItem('backrooms-save-v1')));
    assert.equal(save.levelTurn,turn);
    const scene=save.currentScene, id=scene.generationOperationId;
    assert.ok(hasCurrentImageCertificates(scene.sceneImages,scene));
    if(turn)assert.equal(scene.actionText,actions[turn-1]);
    assert.ok((scene.narrative.match(/\p{Script=Han}/gu)||[]).length>=500);
    const expected=recipes.get(id).plan.map(r=>r.hash);
    assert.deepEqual(scene.sceneImages.map(i=>i.assetHash),expected);
    await page.locator('.narrative-inline-image img').first().waitFor();
    for(const image of await page.locator('.narrative-inline-image img').all())await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelectorAll('.narrative-inline-image img').length===3
      && [...document.querySelectorAll('.narrative-inline-image img')].every(img=>img.complete&&img.naturalWidth===1024&&img.naturalHeight===1024));
    const bytes=await Promise.all(scene.sceneImages.map(async img=>{
      const response=await fetch(new URL(img.url,origin));assert.equal(response.status,200);return sha(Buffer.from(await response.arrayBuffer()));
    }));
    assert.deepEqual(bytes,expected);return save;
  }
  for(const level of levels){
    const context=await browser.newContext({viewport:{width:1280,height:900}});
    const page=await context.newPage();page.setDefaultTimeout(205000);
    const uiErrors=[];page.on('pageerror',e=>uiErrors.push(e.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin){denied.push(url.origin);return route.abort();}
      if(url.pathname==='/'||/^\/assets\/[\w.-]+$/u.test(url.pathname))return route.fulfill({
        path:path.join(root,'dist',url.pathname==='/'?'index.html':url.pathname.slice(1))});
      return route.continue();
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'开始新游戏',exact:true}).click();
    let saved=await verify(page,0,level.slug);
    const record=s=>({level:s.currentLevel.slug,turn:s.turnCount,id:s.currentScene.generationOperationId,
      hash:sha(s.currentScene.narrative),nativeOriginals:s.currentScene.sceneImages.length,energy:s.player.energy});
    committed.push(record(saved)); console.log('committed',level.slug,0);
    if(level===levels[0])for(const [index,action] of actions.entries()){
      await page.getByLabel('你准备做什么？').fill(action);
      await page.getByRole('button',{name:'确定',exact:true}).click();
      if(index===1){
        await page.getByRole('alert').filter({hasText:'本地图片检测正在处理其他原图'}).waitFor();
        assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('backrooms-save-v1'))),saved);
        await page.reload();
        await page.getByRole('button',{name:'继续游戏',exact:true}).click();
        await page.getByRole('button',{name:'继续完成本次行动',exact:true}).click();
      }
      const updated=await verify(page,index+1,level.slug);
      assert.equal(updated.runId,saved.runId);assert.equal(updated.player.energy,saved.player.energy-1);
      assert.ok(updated.elapsedMinutes>saved.elapsedMinutes);
      assert.notDeepEqual(updated.currentScene.sceneImages.map(x=>x.assetHash),saved.currentScene.sceneImages.map(x=>x.assetHash));
      saved=updated;committed.push(record(saved));console.log('committed',level.slug,index+1);
    }
    await page.reload();
    await page.getByRole('button',{name:'继续游戏',exact:true}).click();
    assert.equal((await verify(page,saved.turnCount,level.slug)).currentScene.narrative,saved.currentScene.narrative);
    await page.screenshot({path:path.join(resultDir,level.slug+'-last.png'),fullPage:true});
    assert.deepEqual(uiErrors,[]);await context.close();
  }
  assert.deepEqual(sourcePins,levels.map(l=>l.slug));
  assert.equal(writers.length,4);assert.equal(refused.size,1);
  const counts=ledger.createGenerationLedger(account).load();
  assert.equal(counts.length,4);
  for(const row of counts)assert.deepEqual(row.used,{textCalls:1,textHttp:1,imageHttp:3,visionHttp:1});
  assert.equal(trace.filter(x=>x.event==='image_route').length,5);
  report.committed=committed;report.randomFixtureCatalog=sourcePins;report.sameOperationRetried=[...refused];
  report.fixedSimulatedBudgetPerRound={textCalls:1,textHttp:1,imageHttp:3,visionHttp:1};
  report.passed=true;
}catch(e){
  report.failure={code:e.code??null,message:e.message};console.error(e.stack??e);
  process.exitCode=1;
}finally{
  await browser?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  globalThis.fetch=realFetch;
  report.protectedFilesUnchanged=JSON.stringify(await protectedData())===JSON.stringify(before);
  report.externalRequests=0;report.deniedExternalAttempts=denied;
  if(denied.length||!report.protectedFilesUnchanged){report.passed=false;process.exitCode=1;}
  await writeFile(path.join(resultDir,'verification.json'),JSON.stringify(report,null,2),{flag:'wx'});
  console.log(JSON.stringify({resultDir,passed:report.passed,commits:report.committed?.length,status:report.failure??null}));
}
