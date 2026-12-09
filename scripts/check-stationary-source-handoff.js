// Test the actual planner with real archived originals, stopping *before*
// any detector, model, story, save or publication. These short descriptions
// are camera-selection probes, not generated fiction or player turns.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {primarySourceArchive} from '../server/primary-source-archive.js';
import {buildSceneImages} from '../server/backrooms.js';
import {prepareSourceSceneCandidates,SOURCE_SCENE_CANDIDATE_VERSION} from '../server/images/source-scene-candidates.js';

assert.ok(process.permission && !['fs.write','net','child'].some(k=>process.permission.has(k)),'read-only offline process required');
let requests=0;globalThis.fetch=()=>{requests++;throw Error('offline inspection cannot fetch');};
const checks=[
  {slug:'level-37',selector:'我站在瓷砖走廊里，水面上方沿着墙壁伸过来一排金属扶手。',slots:[0],first:'a9f4f9ea'},
  {slug:'level-c-1870',selector:'一扇白门正对桥面。我从门框里看过去，几条白色长桥彼此交错。',slots:[0,2],first:'d5364453'},
];
const rows=[],sha=b=>createHash('sha256').update(b).digest('hex');
const print=console.log.bind(console);console.log=()=>{};
try {
  for(const sample of checks){
    const level=await primarySourceArchive.get(sample.slug), prepared=await prepareSourceSceneCandidates(level);
    assert.ok(prepared.candidates.length>=3);
    const sourceRows=[];
    const scene=await buildSceneImages(level,{sceneKey:'offline-camera-probe:'+sample.slug,narrative:sample.selector},{
      sourceCandidates:async()=>prepared,ensureDetector:async()=>{},verifyCandidates:async(items,{loadAsset,visualSpecs})=>{
        for(const [i,item] of items.entries()){
          if(item.sourceCandidateVersion!==SOURCE_SCENE_CANDIDATE_VERSION)continue;
          const asset=await loadAsset(item);assert.equal(sha(asset.buffer),item.assetHash);
          assert.equal(visualSpecs[i].shot,item.promptSlot);assert.equal(item.qualityVerified,false);
          sourceRows.push({slot:item.promptSlot,hash:item.assetHash,width:asset.width,height:asset.height});
        }
        return []; // Inspection ends here, before sending anything for approval.
      },
      completedReview:()=>assert.fail('no joint check in a planning probe'),generateImages:()=>assert.fail('no generation in a planning probe'),
    });
    assert.deepEqual(scene,[]);assert.deepEqual([...new Set(sourceRows.map(x=>x.slot))].sort(),sample.slots);
    assert.ok(sourceRows[0].hash.startsWith(sample.first),'the leading wide must actually fit the pictured object');
    rows.push({slug:sample.slug,selector:sample.selector,rawFiles:prepared.candidates.length,sourceRows,
      missingObservedSlots:[0,1,2].filter(s=>!sample.slots.includes(s))});
  }
}finally{console.log=print;}
assert.equal(requests,0);
print(JSON.stringify({passed:true,scope:'actual-source-planning-stage-only',sourceHttp:requests,modelHttp:0,
  touchedSave:false,approvedTurns:0,rows},null,2));
