import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {readCitedSourceRaster} from '../scripts/read-cited-source-raster.js';

test('归档附件以下载类型返回时仍逐字节留存；网页、伪装文件和格式不一致均不收', async () => {
  const bytes=await sharp({create:{width:64,height:64,channels:3,background:'#386486'}}).png().toBuffer();
  const response=(data,type,status=200)=>new Response(data,{status,headers:{'Content-Type':type}});
  for(const type of ['application/octet-stream','image/png; charset=binary']) {
    const result=await readCitedSourceRaster(response(bytes,type),2048);
    assert.equal(result.type,'image/png');assert.deepEqual(result.buffer,bytes);
  }
  for(const [body,type,status,reason] of [
    ['no photo','text/html',200,'not-native-image'],['no photo','application/octet-stream',200,'undecodable-source-raster'],
    [bytes,'image/jpeg',200,'not-a-single-matching-raster'],[bytes,'image/png',302,'redirect-not-followed']]) {
    assert.deepEqual(await readCitedSourceRaster(response(body,type,status),2048),{hold:reason});
  }
  assert.deepEqual(await readCitedSourceRaster(response(bytes,'image/png'),1),{hold:'outside-image-byte-limit'});
});
