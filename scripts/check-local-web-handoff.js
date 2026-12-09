// Read-only handoff check: no player session and no generation endpoints.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { runtimeSourceId,checkWebRelease } from '../server/web-release.js';
const base='http://localhost:3001', dist=new URL('../dist/',import.meta.url);
const get=async pathname=>{
  const r=await fetch(base+pathname,{signal:AbortSignal.timeout(5000),redirect:'error'});
  assert.equal(r.status,200,pathname);return r;
};
const j=await (await get('/api/readiness')).json(),disk=checkWebRelease();
assert.equal(j.runtime.loaded,runtimeSourceId());assert.equal(j.runtime.matchesDisk,true);
assert.equal(j.configured,true);assert.equal(j.upstreamVerified,false);assert.deepEqual(j.web,disk);
const html=await (await get('/')).text();assert.equal(html,await readFile(new URL('index.html',dist),'utf8'));
const assets=[...new Set([...html.matchAll(/(?:href|src)="\/(assets\/[\w.-]+)"/gu)].map(m=>m[1]))];
assert.ok(assets.includes(disk.entry)&&assets.some(f=>f.endsWith('.css')));
const binary={};
for(const f of assets){const bytes=Buffer.from(await (await get('/'+f)).arrayBuffer());
  assert.deepEqual(bytes,await readFile(new URL(f,dist)));binary[f]=createHash('sha256').update(bytes).digest('hex');}
console.log(JSON.stringify({url:base,readiness:200,home:200,runtimeMatches:true,runtime:j.runtime.loaded,
  upstreamVerified:j.upstreamVerified,assets:binary}));
