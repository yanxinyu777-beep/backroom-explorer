import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {selectStationarySourceShots,sourceShotHints} from './stationary-source-selection.js';
import {verifyImageCandidates} from './verified-candidates.js';
import {createPixelObservationStore} from './pixel-observation-store.js';
import {readRetainedSourceFraming,VISUAL_REVIEW_MODEL} from './scene-visual-review.js';
import {VISUAL_TERMINATION_VERSION} from './visual-termination.js';

const raw='https://backrooms-wiki.wdfiles.com/local--files/level-37/';
const rail='a9f4f9eaec9db3ea774250d7944aa53d428ea3691ffbfd24f1ed9d0beb75fc37';
const column='1dae05d6281b865336b76e68ef097b25a06c19ff0b2e68e3257379eddef97f36';
const door='3c85ba8c29f568b500167692ed5a9daa4fb57033522e272adfc6015957c2d4a4';
const retained=(h,w,height,name)=>({source:'wiki',assetHash:h,width:w,height,originalPixelsVerified:true,qualityVerified:false,
  semanticReviewRequired:true,url:'/api/images/source/'+h,rawUrl:raw+name});

test('按原像素取景和本回合所见排序；多个全景不占细节位，图库别名不捡回不符图',()=>{
  const a=retained(column,1748,2185,'1.jpg'), b=retained(rail,1731,2289,'2.jpg'), c=retained(door,1920,1080,'door');
  const alias={source:'wiki',rawUrl:c.rawUrl.replace('https:','http:'),url:'/gallery/alias',promptSlot:1};
  const case1=selectStationarySourceShots([a,b,c],[alias],{currentText:'水廊两侧有扶手，前面看见门框。',
    specs:[{slot:2,visualSpec:{focusObject:'门框'}}]});
  assert.deepEqual(case1.map(i=>[i.assetHash,i.promptSlot]),[[rail,0],[door,2],[column,0]]);
  assert.ok(case1.every(i=>i.qualityVerified===false && i.semanticReviewRequired===true));
  assert.deepEqual(selectStationarySourceShots([b,c,a],[alias],{currentText:'面前是一排圆柱。',
    specs:[{slot:2,visualSpec:{focusObject:'树干'}}]}).map(i=>[i.assetHash,i.promptSlot]),[[column,0],[rail,0]]);
  assert.ok(!Object.hasOwn(a,'promptSlot'));
  assert.deepEqual(selectStationarySourceShots([], [alias], {blockedCurated:[c.rawUrl]}),[]);
});

test('同一分配规则适用于任意新作品，未知身份不授证；优先覆盖可用镜头，不裁全景',()=>{
  const frames=['wide-A','wide-B','closeup','detail','unknown'].map(n=>({source:'wiki',rawUrl:raw+n,url:'/fixture/'+n,id:n}));
  const observe=i=>i.id==='unknown'?null:{framing:i.id.split('-')[0],terms:[]};
  const actual=selectStationarySourceShots(frames,[],{observe,limit:3});
  assert.deepEqual(actual.map(i=>[i.id,i.promptSlot]),[['wide-A',0],['detail',1],['closeup',2]]);
  assert.ok(actual.every(i=>!i.qualityVerified&&!i.finalTextDigest));
  const uncharted=selectStationarySourceShots([frames[4]],[],{observe});
  assert.equal(uncharted[0].id,'unknown');assert.ok(!uncharted[0].qualityVerified);
});

test('库外别名在读取实际原件后也不能把全景送入特写复核；正确镜头仍须走质检',async()=>{
  const buffer=await readFile(new URL('../../test/fixtures/source-original-resolution-v1/wikidot-poolrooms-original.img',import.meta.url));
  let checks=0,rejected=0;
  const deps={loadAsset:async()=>({buffer}),visualSpecs:[{semanticContract:{evidencePresent:true,digest:'test'}}],
    qualityCheck:async()=>{checks++;return {valid:true,score:100,metrics:{}};},onRejected:()=>{rejected++;}};
  const img={source:'wiki',rawUrl:raw+'unrecognized-alias',url:'/unused'};
  assert.deepEqual(await verifyImageCandidates([{...img,promptSlot:1}],deps),[]);assert.equal(checks,0);assert.equal(rejected,1);
  const [candidate]=await verifyImageCandidates([{...img,promptSlot:0}],deps);
  assert.equal(checks,1);assert.equal(candidate.assetHash,column);assert.equal(candidate.semanticReviewRequired,true);
});

test('全新层级从既有逐图盲读复用景别；错摘要、不同角标、不完整或有疑点的记录不借用',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'backroom-frame-hints-'));t.after(async()=>{
    assert.equal(path.dirname(dir),path.resolve(tmpdir()));assert.match(path.basename(dir),/^backroom-frame-hints-/u);
    await rm(dir,{recursive:true});
  });
  const store=createPixelObservationStore({directory:dir}), version='source-free-individual-frame-v1';
  const hash=b=>createHash('sha256').update(b).digest('hex'), closed={complete:true,version:VISUAL_TERMINATION_VERSION,finishReason:'stop'};
  async function make(id,patch={},labels=[null]){
    const b=Buffer.from(id),assetHash=hash(b);
    const image={index:0,observed:'暗色的方格表面铺满整个画幅，看不见整个房间。',framing:'detail',counts:{},issues:[],uncertain:false};
    await store.record({buffers:[b],labels,model:VISUAL_REVIEW_MODEL,version},{version,assetHash,image,termination:closed,...patch});
    return retained(assetHash,1600,1200,id);
  }
  const valid=await make('new-level-source'), unmarked=await make('marked',{},[{corner:'bottom'}]);
  const truncated=await make('truncated',{termination:{...closed,finishReason:'length'}});
  const mismatch=await make('other-pixels',{assetHash:'0'.repeat(64)});
  const unsure=await make('uncertain',{image:{index:0,observed:'无法判断取景。',framing:'detail',issues:['有疑点'],uncertain:true,counts:{}}});
  const marked=await make('visible letters',{image:{index:0,observed:'表面有其他文字。',framing:'detail',issues:[],uncertain:false,otherOverlaySeen:true}});
  const candidates=[valid,unmarked,truncated,mismatch,unsure,marked];
  const observe=await sourceShotHints(candidates,h=>readRetainedSourceFraming(h,store));
  assert.deepEqual(observe(valid),{framing:'detail',terms:[]});
  assert.deepEqual(candidates.slice(1).map(observe),[null,null,null,null,null]);
  assert.equal(selectStationarySourceShots([valid],[],{observe})[0].promptSlot,1);
  assert.equal(await readRetainedSourceFraming('not-a-hash',store),null);
});
