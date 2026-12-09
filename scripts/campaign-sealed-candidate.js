// Test-harness bridge only: re-inspect one original from a sealed diagnostic.
// No replacement asset ID, old approval, old budget or remote URL is imported.
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createSourceOriginalAssetStore } from '../server/source-original-assets.js';
import { createGeneratedOriginalStore } from '../server/images/generated-original-store.js';
import { readOwnedGeneratedSlots } from '../server/cogview.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
const previous='campaign-images-only-20261121-v1';
const original='821e9f74c4cd64ca1e457a3bd994ce3edf0f2b12ee1864566f1b71de0e85091f';
const obsId='bc13d62a1b66986e93edf44d27a07fb5d3e3d614e7cbc872369362ae729d0d64';
const expectedProof='02d7197610a85594850853727581ccc1e18ad0f286e9b8bf83cd3a5cec225962';
export async function prepareSealedNearCandidate({root,specs,storyId,fullTextSha}) {
  const dir=path.join(root,'artifacts/gameplay-validation',previous);
  const parse=async p=>JSON.parse(await readFile(p,'utf8'));
  const once=await parse(path.join(dir,'once.json')), report=await parse(path.join(dir,'result.json'));
  assert.equal(once.id,previous);assert.equal(report.id,previous);
  assert.equal(once.storyId,storyId);assert.equal(once.fullTextSha,fullTextSha);assert.equal(report.fullTextSha,fullTextSha);
  assert.equal(report.automaticImageGate,false);assert.equal(report.protectedFilesUnchanged,true);
  assert.equal(once.privateStage.split(/[\\/]/u).join('/'),'.cache/campaign-image-workspaces/images-b7KDPS');
  const cache=path.join(root,once.privateStage,'.cache'), ownerHash=sha(previous);
  const locked=await parse(path.join(cache,'image-slot-operations-v1',ownerHash+'.json'));
  assert.equal(locked.sha256,sha(JSON.stringify(locked.record)));assert.equal(locked.record.operationHash,ownerHash);
  assert.equal(locked.record.startedAt,once.startedAt);assert.match(locked.record.sceneHash,/^[a-f0-9]{64}$/u);
  const delivered=report.originals.find(o=>o.slot===2 && o.sha256===original);
  assert.ok(delivered);assert.equal(delivered.jointlyQualified,false);
  assert.equal(once.shots[2].prompt,specs[2].prompt);assert.equal(sha(specs[2].prompt),once.shots[2].promptHash);
  assert.notEqual(once.shots[1].promptHash,sha(specs[1].prompt));assert.notEqual(once.shots[0].promptHash,sha(specs[0].prompt));
  const prior=createGeneratedOriginalStore({directory:path.join(cache,'generated-original-bindings-v1'),
    assetStore:createSourceOriginalAssetStore({assetDirectory:path.join(cache,'source-original-assets')})});
  const [candidate]=await readOwnedGeneratedSlots([{...specs[2],assetCacheKey:
    ['owned-shot-v1',ownerHash,locked.record.sceneHash,once.startedAt,0].join('|')}],{readOriginal:prior.read});
  assert.equal(candidate?.id,delivered.id);
  const asset=await prior.read(candidate.id);assert.equal(sha(asset.buffer),original);
  const receipt=await readFile(path.join(cache,'pixel-observations-v1',obsId+'.json'));
  assert.equal(sha(receipt),expectedProof);
  const obs=JSON.parse(receipt);assert.equal(obs.id,sha(JSON.stringify(obs.input)));assert.equal(obs.observation.assetHash,original);
  assert.equal(obs.grantsQualityApproval,false);assert.equal(obs.observation.termination.complete,true);
  return {candidate,hash:original,install:async (store,stage)=>{
    await store.retain({id:candidate.id,buffer:asset.buffer,meta:asset.meta});
    const dest=path.join(stage,'.cache/pixel-observations-v1',obsId+'.json');
    try{await writeFile(dest,receipt,{flag:'wx'});}catch(e){if(e.code!=='EEXIST'||sha(await readFile(dest))!==expectedProof)throw e;}
  },lookup:spec=>spec.slot===2 && spec.slotAcquisitionRevision===0 && spec.prompt===once.shots[2].prompt ? {...candidate,caption:spec.caption}:null};
}
