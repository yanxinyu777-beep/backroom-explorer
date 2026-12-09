import test from 'node:test';
import assert from 'node:assert/strict';
import { limitShotPairTransport } from '../scripts/campaign-shot-pair.js';
const images='https://open.bigmodel.cn/api/paas/v4/images/generations';
const vision='https://open.bigmodel.cn/api/paas/v4/chat/completions';
const specs=['wide','surface','existing near'].map((prompt,slot)=>({slot,prompt}));
const post=(prompt,other={})=>({method:'POST',body:JSON.stringify({model:'cogview-3-flash',quality:'standard',size:'1024x1024',prompt,...other})});
const reject={code:'CAMPAIGN_PAIR_HOLD'};
test('one authorized POST per exact new camera even on timeout; no third or paid request',async()=>{
  let calls=0,now=100;
  const g=limitShotPairTransport(specs,async()=>{calls++;if(calls===1)throw Error('offline timeout');return 200;},{now:()=>now,deadline:()=>420100});
  for(const [url,body] of [[images,post('existing near')],[images,post('wide',{model:'different-model'})],
    [images,post('surface',{n:2})],[images,post('surface changed')],[vision,post('wide')]])
    await assert.rejects(g.fetch(url,body),reject);
  await assert.rejects(g.fetch(images,post('wide')),/offline timeout/);
  await assert.rejects(g.fetch(images,post('wide')),reject);
  assert.equal(await g.fetch(images,post('surface')),200);
  for(let i=0;i<4;i++)assert.equal(await g.fetch(vision,post('',{model:'glm-4.1v-thinking-flash'})),200);
  await assert.rejects(g.fetch(vision,post('',{model:'glm-4.1v-thinking-flash'})),reject);
  assert.deepEqual(g.snapshot(),{newSlots:[0,1],reviewPosts:4,originalTransfers:0});
  now=420101;await assert.rejects(g.fetch('https://issued-test.invalid/a'),reject);
  assert.equal(calls,6);
});
