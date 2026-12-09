import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCurrentImageCertificates, sceneTextFingerprint, SCENE_IMAGE_QUALITY_VERSION } from '../src/content-contract.js';
import { layoutNarrativeImages } from '../src/image-credit.js';
import { prepareTurnCommit } from '../src/turn-commit.js';

const scene = { narrative: '砖路伸向海面。\n\n海水透过砖缝。\n\n路仍在脚下。' };
const frames = () => [0,1,2].map(i => ({ id: 'frame-' + i, promptSlot: i, source: 'generated',
  url: '/fixture/' + i, assetHash: String(i + 1).repeat(64),
  semanticContractDigest: 'scene', finalTextDigest: 'body', finalTextFingerprint: sceneTextFingerprint(scene),
  qualityVersion: SCENE_IMAGE_QUALITY_VERSION, qualityVerified: true, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed' }));

test('发布与实际排版一致：同一原件三次、2+1、别名、缺哈希、重复或乱序槽都不能成为一套', async () => {
  assert.equal(hasCurrentImageCertificates(frames(), scene), true);
  for (const change of [
    f => [f[0], f[0], f[0]], f => [f[0], f[1], f[1]],
    f => [f[0], f[1], { ...f[2], assetHash: f[0].assetHash }],
    f => [f[0], f[1], { ...f[2], url: f[1].url }],
    f => [f[0], f[1], { ...f[2], rawUrl: f[1].url }],
    f => [f[0], f[1], { ...f[2], promptSlot: 1 }], f => [f[2], f[0], f[1]],
    f => [f[0], f[1], { ...f[2], assetHash: '' }], f => [f[0], f[1], { ...f[2], url: '' }],
  ]) {
    const invalid = change(frames());
    assert.equal(hasCurrentImageCertificates(invalid, scene), false);
    let fetches = 0;
    const result = await prepareTurnCommit({currentLevel:{slug:'unit'},currentScene:{...scene,sceneImages:invalid}},
      { operationId:'fixture', fetchImages:async()=>{ fetches++; return frames(); } });
    assert.equal(fetches,1); assert.equal(layoutNarrativeImages(scene.narrative,result.currentScene.sceneImages)
      .flatMap(p=>p.imageIndices).length,3);
  }
});

test('行程目录必须与实际排版共用段落边界，三张的路线相同且不能混入原地镜头', () => {
  const paragraphs = scene.narrative.split('\n\n');
  const routes = frames().map((f,i)=>({ ...f, mode:'source-itinerary',routeDigest:'route',routeId:'route-id',nodeId:'n'+i,
    narrativeBinding:{nodeId:'n'+i,paragraphStart:i,paragraphEnd:i+1,start:scene.narrative.indexOf(paragraphs[i]),
      end:scene.narrative.indexOf(paragraphs[i])+paragraphs[i].length} }));
  assert.equal(hasCurrentImageCertificates(routes,scene), true);
  for (const patch of [{routeDigest:'another-route'},{mode:'ordinary'}, {nodeId:'different'},
    {narrativeBinding:{...routes[1].narrativeBinding,start:0}}]) {
    assert.equal(hasCurrentImageCertificates([routes[0],{...routes[1],...patch},routes[2]],scene),false);
  }
});
