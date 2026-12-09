import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ceramicRimHeight, ceramicRimSurface, withCeramicRimStudy } from '../experiments/local-scene-sample/ceramic-rim.js';
import { compileRoomBlueprint } from '../experiments/local-scene-sample/room-blueprint.js';
import { buildRoomWorld } from '../experiments/local-scene-sample/room-builder.js';

test('closed rim meets the two original ceramic surfaces for every direction; crest and exterior are distinct',()=>{
  for(const [outer,inner] of [[[.528,.615,1.02],[.495,.570,.984]],[[.49,.218,.335],[.466,.194,.311]]]){
    const height=ceramicRimHeight(outer,inner);
    assert.ok(height>0&&height<=.006);
    for(let i=0;i<128;i++){
      const a=i*2*Math.PI/128, d=[Math.cos(a),Math.sin(a)];
      const radius=r=>1/Math.hypot(d[0]/r[0],d[1]/r[2]);
      const ri=radius(inner),ro=radius(outer),crest=2*ri*ro/(ri+ro);
      for(const edge of [ri,ro])assert.ok(ceramicRimSurface(d.map(x=>x*edge),outer,inner).rise<1e-8);
      const center=ceramicRimSurface(d.map(x=>x*crest),outer,inner);
      assert.ok(Math.abs(center.u-.5)<1e-10);assert.ok(Math.abs(center.rise-height)<1e-10);
      for(const q of [ri*.8,ro*1.2])assert.equal(ceramicRimSurface(d.map(x=>x*q),outer,inner),null);
    }
  }
  assert.throws(()=>ceramicRimHeight([.49,.218,.335],[.5,.194,.311]),/SHELL_INVALID/);
});

async function getWorld(slug){
  const d=new URL('../data/primary-source-archive-v1/'+slug+'/',import.meta.url);
  const load=async p=>JSON.parse(await readFile(new URL(p,d),'utf8'));
  const {sourceHash}=await load('current.json'),archive=await load(sourceHash+'.json');
  return buildRoomWorld(compileRoomBlueprint(archive),{archive});
}

test('source-bound three-shot study changes only the two lip profiles and the attached existing rim-mounted product',async()=>{
  const w=await getWorld('level-c-770'), t=withCeramicRimStudy(w);
  assert.deepEqual(t.recipe.light,w.recipe.light);
  assert.deepEqual(t.recipe.cameras,w.recipe.cameras);
  assert.deepEqual(t.recipe.source,w.recipe.source);
  assert.deepEqual(t.blueprint,w.blueprint);
  assert.equal(t.blueprint.binding.productionEligible,false);
  assert.equal(t.recipe.interpretation.ceramicRimStudy.bowls,2);
  assert.equal(t.recipe.interpretation.ceramicRimStudy.liftedExistingMounts,1);
  assert.deepEqual(t.objects.map(o=>o.name),w.objects.map(o=>o.name));
  for(let i=0;i<t.objects.length;i++){
    const a=t.objects[i],b=w.objects[i];
    if(!a.name.startsWith('bath-wash-'))assert.deepEqual(a,b);
    else assert.ok(a.a[1]>b.a[1] && a.a[1]-b.a[1]<=.00600001);
  }
  const original=w.objects.find(o=>o.name==='bath-wash-body');
  const lifted=t.objects.find(o=>o.name===original.name),bowl=w.objects.find(o=>o.name==='bath');
  assert.ok(Math.abs(lifted.a[1]-bowl.a[1]-ceramicRimHeight(bowl.b,bowl.c))<1e-10);
  assert.equal(w.recipe.interpretation.ceramicRimStudy,undefined);
  assert.throws(()=>withCeramicRimStudy(t),/CERAMIC_STUDY_REQUIRES_BOWLS/);
  assert.throws(()=>withCeramicRimStudy({ ...w, objects:w.objects.filter(o=>o.type!==3) }),/CERAMIC_STUDY_REQUIRES_BOWLS/);
});
